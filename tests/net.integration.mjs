// Live test against the public brokers: host + 20 phones.
// Run: node tests/net.integration.mjs   -> prints "OK 20/20" on success, exit code 1 on failure.
import mqtt from 'mqtt';
import { createLink, BROKERS } from '../js/core/net.js';
import { randomId } from '../js/core/ids.js';

const N = 20;
const room = 'TEST-' + randomId(6).toUpperCase();
const created = []; // every mqtt client the links open: {url, c, owner}
const tracking = (owner) => ({
  connect(url, opts) {
    const c = mqtt.connect(url, opts);
    created.push({ url, c, owner });
    return c;
  },
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, ms, label) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`timeout (${ms} ms): ${label}`);
    await sleep(100);
  }
  return Date.now() - t0;
}
const log = (...a) => console.log(...a);

const hostIn = [];
let rawIn = 0;
const host = createLink({ room, role: 'host', deviceId: 'host', onIn: (m) => hostIn.push(m), mqttLib: tracking('host') });
for (const x of created) {
  x.c.on('message', (topic) => {
    if (topic.endsWith('/in')) rawIn++;
  });
}

const phones = [];
for (let i = 0; i < N; i++) {
  const p = { i, team: `t${(i % 4) + 1}`, states: [], link: null };
  p.link = createLink({ room, role: 'phone', deviceId: `sim${i}`, onState: (s) => p.states.push(s), mqttLib: tracking(`p${i}`) });
  phones.push(p);
}
const last = (p) => p.states[p.states.length - 1];
const count = (kind) => hostIn.filter((m) => m.kind === kind).length;

async function main() {
  log(`room ${room}, brokers: ${BROKERS.join(', ')}`);

  // 1. connections
  try {
    await waitFor(() => host.status().connected === BROKERS.length && phones.every((p) => p.link.status().connected === BROKERS.length), 25000, 'all links on all brokers');
  } catch {
    /* tolerate a slow/refusing broker, checked below */
  }
  const perBroker = BROKERS.map((url) => created.filter((x) => x.url === url && x.c.connected).length);
  log('connected clients per broker:', BROKERS.map((u, k) => `${u.split('/')[2]}=${perBroker[k]}/${N + 1}`).join(' '));
  if (host.status().connected < 2) throw new Error('host is on fewer than 2 brokers');
  const weak = phones.filter((p) => p.link.status().connected < 2).length;
  if (weak) throw new Error(`${weak} phones are on fewer than 2 brokers`);

  // 2. state reaches every phone
  host.publishState({ seq: 1, room, screen: 'lobby' });
  const t2 = await waitFor(() => phones.every((p) => last(p) && last(p).seq === 1), 10000, 'state seq 1 on all phones');
  log(`state seq 1 -> ${N}/${N} phones in ${t2} ms`);

  // 3. hellos, each sent twice with the same mid (resend) over every broker
  for (const p of phones) {
    const msg = { mid: `hello-${p.i}-${randomId(4)}`, team: p.team, kind: 'hello', payload: {} };
    p.link.send(msg);
    p.link.send(msg);
  }
  const t3 = await waitFor(() => count('hello') >= N, 10000, 'all hellos at host');
  await sleep(1500); // late duplicates from slower brokers
  const helloFrom = new Set(hostIn.filter((m) => m.kind === 'hello').map((m) => m.from));
  if (count('hello') !== N || helloFrom.size !== N) throw new Error(`hello: got ${count('hello')} (unique devices ${helloFrom.size}), want ${N}`);
  log(`hello ${N}/${N} in ${t3} ms; raw arrivals ${rawIn}, duplicates dropped ${rawIn - N}`);
  if (rawIn <= N) throw new Error('no duplicates arrived, dedupe not exercised');

  // 4. stale state is not applied
  await sleep(300);
  host.publishState({ seq: 5, room, screen: 'round' });
  await sleep(400);
  host.publishState({ seq: 3, room, screen: 'stale' });
  await sleep(2000);
  for (const p of phones) {
    if (p.states.some((s) => s.seq === 3)) throw new Error(`phone ${p.i} applied stale seq 3`);
    if (last(p).seq !== 5) throw new Error(`phone ${p.i} last seq ${last(p).seq}, want 5`);
    for (let k = 1; k < p.states.length; k++) if (p.states[k].seq <= p.states[k - 1].seq) throw new Error(`phone ${p.i} seq not increasing`);
  }
  log(`stale seq 3 after seq 5: dropped on ${N}/${N} phones`);

  // 5. one broker goes away (close its clients everywhere) -> traffic continues on the rest
  const victim = BROKERS[perBroker.indexOf(Math.max(...perBroker))];
  for (const x of created) if (x.url === victim) x.c.end(true);
  await waitFor(() => host.status().connected === BROKERS.length - 1 || host.status().connected < 2, 5000, 'host notices closed broker');
  log(`closed broker ${victim.split('/')[2]}; host now on ${host.status().connected}/${BROKERS.length}`);
  if (host.status().connected < 1) throw new Error('host has no broker left');

  host.publishState({ seq: 10, room, screen: 'round', answered: [] });
  const t5 = await waitFor(() => phones.every((p) => last(p).seq === 10), 10000, 'state seq 10 on all phones after broker loss');
  log(`state seq 10 -> ${N}/${N} phones in ${t5} ms`);

  // answers with resend-until-acknowledged; host acks only after 3.5 s -> resends happen, host still sees each once
  const rawBefore = rawIn;
  for (const p of phones) {
    p.link.send({ team: p.team, kind: 'answer', payload: { qid: 'q1', value: p.i % 4 } }, (s) => Array.isArray(s.answered) && s.answered.includes(`sim${p.i}`));
  }
  await waitFor(() => count('answer') >= N, 10000, 'all answers at host');
  await sleep(3500);
  host.publishState({ seq: 11, room, screen: 'round', answered: phones.map((p) => `sim${p.i}`) });
  await waitFor(() => phones.every((p) => last(p).seq === 11), 10000, 'ack state on all phones');
  const rawAfterAck = rawIn;
  await sleep(3200); // no more resends after the ack
  const answers = hostIn.filter((m) => m.kind === 'answer');
  const answerFrom = new Set(answers.map((m) => m.from));
  if (answers.length !== N || answerFrom.size !== N) throw new Error(`answers: got ${answers.length} (unique ${answerFrom.size}), want ${N}`);
  const rawAnswers = rawAfterAck - rawBefore;
  log(`answers ${N}/${N}; raw arrivals ${rawAnswers} (resends + broker copies), after ack +${rawIn - rawAfterAck}`);
  if (rawAnswers < 2 * N) throw new Error('resend did not happen before the ack');
  if (rawIn - rawAfterAck > 0) throw new Error('phones kept resending after the ack');

  // 6. a phone loses its network (sockets killed), misses a state, reconnects by itself and catches up (retained state)
  const p0 = phones[0];
  for (const x of created) if (x.owner === 'p0' && x.c.stream) x.c.stream.destroy();
  await waitFor(() => p0.link.status().connected === 0, 5000, 'phone 0 offline');
  host.publishState({ seq: 12, room, screen: 'scores' });
  const t6 = await waitFor(() => last(p0).seq === 12 && phones.every((p) => last(p).seq === 12), 20000, 'phone 0 catches up after reconnect');
  log(`phone offline -> missed seq 12 -> reconnected and caught up in ${t6} ms (brokers ${p0.link.status().connected}/${BROKERS.length - 1})`);
  return answerFrom.size;
}

const watchdog = setTimeout(() => {
  console.error('FAIL: overall timeout 120 s');
  process.exit(1);
}, 120000);

main()
  .then((n) => {
    console.log(`OK ${n}/${N}`);
    finish(0);
  })
  .catch((e) => {
    console.error('FAIL:', e.message);
    finish(1);
  });

function finish(code) {
  clearTimeout(watchdog);
  // clear the retained test state on the public brokers
  for (const x of created) if (x.owner === 'host' && x.c.connected) x.c.publish(`ngg26/${room}/state`, '', { qos: 0, retain: true });
  setTimeout(() => {
    host.close();
    for (const p of phones) p.link.close();
    setTimeout(() => process.exit(code), 300);
  }, 300);
}
