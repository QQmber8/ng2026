// Offline tests of js/core/net.js on an in-memory fake broker (no network):
// signing, dropped forgeries, boot + seq ordering, host-remote proof, resend constants.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLink, makeSecret, canonical, hmac, hostProof, verifyIn, RESEND_MS, RESEND_MAX } from '../js/core/net.js';

// --- fake mqtt: one broker per url, topics matched exactly, delivery async like a socket
function fakeMqtt() {
  const subs = new Map(); // topic -> Set(client)
  const retained = new Map();
  const lib = {
    connect() {
      const handlers = {};
      const c = {
        on(ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); return c; },
        emit(ev, ...a) { for (const fn of handlers[ev] || []) fn(...a); },
        subscribe(topic, opts, cb) {
          if (!subs.has(topic)) subs.set(topic, new Set());
          subs.get(topic).add(c);
          if (cb) cb(null);
          if (retained.has(topic)) setTimeout(() => c.emit('message', topic, Buffer.from(retained.get(topic))), 0);
        },
        publish(topic, str, opts) {
          if (opts && opts.retain) retained.set(topic, str);
          for (const d of subs.get(topic) || []) setTimeout(() => d.emit('message', topic, Buffer.from(str)), 0);
        },
        end() { for (const s of subs.values()) s.delete(c); },
      };
      setTimeout(() => c.emit('connect'), 0);
      return c;
    },
    // a raw client outside any link (an attacker on the public broker)
    raw(topic, str) { for (const d of subs.get(topic) || []) setTimeout(() => d.emit('message', topic, Buffer.from(str)), 0); },
  };
  return lib;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ROOM = 'TROOM1';
function pair(secret, phoneSecret = secret) {
  const lib = fakeMqtt();
  const inbox = [];
  const states = [];
  const host = createLink({ room: ROOM, role: 'host', deviceId: 'h', secret, brokers: ['fake://a'], mqttLib: lib, onIn: (m) => inbox.push(m) });
  const phone = createLink({ room: ROOM, role: 'phone', deviceId: 'p1', secret: phoneSecret, brokers: ['fake://a'], mqttLib: lib, onState: (s) => states.push(s) });
  const close = () => { host.close(); phone.close(); };
  return { lib, host, phone, inbox, states, close };
}

test('makeSecret: 16 random bytes as base64url', () => {
  const a = makeSecret();
  assert.match(a, /^[A-Za-z0-9_-]{22}$/);
  assert.notEqual(a, makeSecret());
});

test('canonical: same text whatever the key order (also integer-like keys)', () => {
  const a = { b: 1, a: [1, { y: 2, x: null }], 2: 'x', 10: 'y' };
  const b = JSON.parse(JSON.stringify({ 10: 'y', 2: 'x', a: [1, { x: null, y: 2 }], b: 1 }));
  assert.equal(canonical(a), canonical(b));
  assert.equal(canonical({ u: undefined, n: 1 }), '{"n":1}');
});

test('hmac: known HMAC-SHA256 vector (RFC 4231 case 2)', async () => {
  // key "Jefe", data "what do ya want for nothing?" -> 5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843
  const hex = '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843';
  const b64 = Buffer.from(hex, 'hex').toString('base64url');
  assert.equal(await hmac('Jefe', 'what do ya want for nothing?'), b64);
});

test('signed traffic passes both ways; createLink needs a secret', async () => {
  assert.throws(() => createLink({ room: ROOM, role: 'phone', deviceId: 'x', brokers: [], mqttLib: fakeMqtt() }), /secret/);
  const s = makeSecret();
  const t = pair(s);
  await sleep(20);
  t.host.publishState({ seq: 1, room: ROOM, screen: 'lobby', boot: 100 });
  t.phone.send({ team: 't1', kind: 'hello', payload: {} });
  await sleep(250);
  assert.equal(t.states.length, 1);
  assert.equal(t.states[0].seq, 1);
  assert.equal(t.states[0].sig, undefined, 'sig is removed before onState');
  assert.equal(t.inbox.length, 1);
  assert.equal(t.inbox[0].kind, 'hello');
  assert.equal(t.inbox[0].from, 'p1');
  t.close();
});

test('unsigned, wrongly signed and tampered messages are dropped and counted', async () => {
  const s = makeSecret();
  const t = pair(s);
  await sleep(20);
  // unsigned state and answer from a raw client
  t.lib.raw(`ngg26/${ROOM}/state`, JSON.stringify({ seq: 999999, room: ROOM, screen: 'round', boot: 9e15 }));
  t.lib.raw(`ngg26/${ROOM}/in`, JSON.stringify({ mid: 'm1', from: 'x', team: 't1', kind: 'answer', payload: { qid: 'q1', value: 0 } }));
  // signed with a wrong secret
  const other = makeSecret();
  const bad = { mid: 'm2', from: 'x', team: 't1', kind: 'answer', payload: { qid: 'q1', value: 1 } };
  bad.sig = await hmac(other, canonical(bad));
  t.lib.raw(`ngg26/${ROOM}/in`, JSON.stringify(bad));
  // correctly signed, then one field changed
  const good = { mid: 'm3', from: 'x', team: 't1', kind: 'answer', payload: { qid: 'q1', value: 2 } };
  good.sig = await hmac(s, canonical(good));
  t.lib.raw(`ngg26/${ROOM}/in`, JSON.stringify({ ...good, team: 't2' }));
  await sleep(100);
  assert.equal(t.states.length, 0, 'no forged state');
  assert.equal(t.inbox.length, 0, 'no forged phone message');
  assert.equal(t.phone.status().dropped, 1);
  assert.equal(t.host.status().dropped, 3);
  // the same signed message untouched passes
  t.lib.raw(`ngg26/${ROOM}/in`, JSON.stringify(good));
  await sleep(50);
  assert.equal(t.inbox.length, 1);
  t.close();
});

test('a phone with another secret (old QR) hears nothing', async () => {
  const t = pair(makeSecret(), makeSecret());
  await sleep(20);
  t.host.publishState({ seq: 5, room: ROOM, screen: 'lobby', boot: 1 });
  await sleep(250);
  assert.equal(t.states.length, 0);
  assert.ok(t.phone.status().dropped >= 1);
  t.close();
});

test('boot ordering: newer boot wins with a lower seq, older boot is dropped', async () => {
  const s = makeSecret();
  const lib = fakeMqtt();
  const states = [];
  const phone = createLink({ room: ROOM, role: 'phone', deviceId: 'p', secret: s, brokers: ['fake://a'], mqttLib: lib, onState: (x) => states.push(x) });
  const h1 = createLink({ room: ROOM, role: 'host', deviceId: 'h1', secret: s, brokers: ['fake://a'], mqttLib: lib });
  await sleep(20);
  h1.publishState({ seq: 2400, room: ROOM, boot: 1000 });
  await sleep(250);
  h1.publishState({ seq: 2399, room: ROOM, boot: 1000 }); // same boot, lower seq: dropped
  await sleep(250);
  assert.deepEqual(states.map((x) => x.seq), [2400]);
  // the host page restarts from an older save: new boot, seq 1900 -> accepted
  const h2 = createLink({ room: ROOM, role: 'host', deviceId: 'h2', secret: s, brokers: ['fake://a'], mqttLib: lib });
  await sleep(20);
  h2.publishState({ seq: 1900, room: ROOM, boot: 2000 });
  await sleep(250);
  assert.deepEqual(states.map((x) => [x.boot, x.seq]), [[1000, 2400], [2000, 1900]]);
  // the old page is still open and publishes again: older boot -> dropped, even with a big seq
  h1.publishState({ seq: 5000, room: ROOM, boot: 1000 });
  await sleep(250);
  assert.equal(states.length, 2);
  // the new host goes on
  h2.publishState({ seq: 1901, room: ROOM, boot: 2000 });
  await sleep(250);
  assert.deepEqual(states.map((x) => x.seq), [2400, 1900, 1901]);
  for (const l of [phone, h1, h2]) l.close();
});

test('verifyIn: remote press needs hk; plaintext key is never trusted', async () => {
  const hostKey = 'a8f3k2m9q1';
  const action = { type: 'score/add', team: 't1', pts: 1, note: 'пульт' };
  const press = { mid: 'm1', from: 'r', team: null, kind: 'host', payload: { action, seq: 7 } };
  const hk = await hostProof(hostKey, 'm1', 7, action);
  const ok = await verifyIn({ ...press, hk }, hostKey);
  assert.equal(ok.key, hostKey);
  assert.equal(ok.hk, undefined);
  // no proof, plaintext key, wrong proof, proof for another action / seq / mid
  assert.equal(await verifyIn(press, hostKey), null);
  assert.equal(await verifyIn({ ...press, key: hostKey }, hostKey), null);
  assert.equal(await verifyIn({ ...press, hk: 'x' + hk.slice(1) }, hostKey), null);
  assert.equal(await verifyIn({ ...press, payload: { action: { ...action, pts: 5 }, seq: 7 }, hk }, hostKey), null);
  assert.equal(await verifyIn({ ...press, payload: { action, seq: 8 }, hk }, hostKey), null);
  assert.equal(await verifyIn({ ...press, mid: 'm2', hk }, hostKey), null);
  assert.equal(await verifyIn({ ...press, hk: await hostProof('otherkey00', 'm1', 7, action) }, hostKey), null);
  // the proof survives JSON round trip with reordered keys
  const back = JSON.parse(JSON.stringify({ ...press, payload: { seq: 7, action: { note: 'пульт', pts: 1, team: 't1', type: 'score/add' } }, hk }));
  assert.equal((await verifyIn(back, hostKey)).key, hostKey);
  // hello: valid proof -> key set (role host); bad proof -> ordinary hello without key
  const hello = { mid: 'h1', from: 'r', team: null, kind: 'hello', payload: {} };
  assert.equal((await verifyIn({ ...hello, hk: await hostProof(hostKey, 'h1', 'hello', null) }, hostKey)).key, hostKey);
  const plain = await verifyIn({ ...hello, key: hostKey, hk: 'nope' }, hostKey);
  assert.equal(plain.key, undefined);
  assert.equal(plain.kind, 'hello');
  // captain messages pass untouched (minus any key)
  const ans = await verifyIn({ mid: 'a', from: 'c', team: 't1', kind: 'answer', payload: { qid: 'q1', value: 0 }, key: hostKey }, hostKey);
  assert.equal(ans.key, undefined);
  assert.equal(ans.kind, 'answer');
});

test('resend: about 12 tries over about 18 s', () => {
  assert.equal(RESEND_MAX, 12);
  assert.ok((RESEND_MAX - 1) * RESEND_MS >= 15000 && (RESEND_MAX - 1) * RESEND_MS <= 19000);
});
