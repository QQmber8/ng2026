#!/usr/bin/env node
// Simulated captain phones (and an optional host remote) over the real brokers.
//
//   node tools/sim-phones.mjs --room K7QX2P --secret S --phones 4 --auto
//   node tools/sim-phones.mjs --room K7QX2P --secret S --phones 0 --host-key a8f3k2m9q1
//       then type actions on stdin, one per line: r2/next | live/toggle | {"type":"score/add","team":"t1","pts":1}
//
// Options:
//   --room X            room code (required)
//   --secret S          game secret (required): the #k=… part of the QR link, or __ng.secret on the host page
//   --phones N          captains joining teams t1..tN (default 4)
//   --auto              answer choice/bet/order/number views automatically
//   --delay MIN-MAX     answer delay in ms (default 300-1500)
//   --host-key K        also start a host remote with this key (actions from stdin; sends hk, never the key)
//   --host-action T     with --host-every: action type the remote presses repeatedly
//   --host-every MS     interval for --host-action
//   --brokers 0,2       use only these entries of BROKERS (default all)
//   --quiet             log only answers and errors
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline';
import mqtt from 'mqtt';
import { createLink, BROKERS, hostProof } from '../js/core/net.js';
import { randomId } from '../js/core/ids.js';

const { values: opt } = parseArgs({
  options: {
    room: { type: 'string' },
    secret: { type: 'string' },
    phones: { type: 'string', default: '4' },
    auto: { type: 'boolean', default: false },
    delay: { type: 'string', default: '300-1500' },
    'host-key': { type: 'string' },
    'host-action': { type: 'string' },
    'host-every': { type: 'string' },
    brokers: { type: 'string' },
    quiet: { type: 'boolean', default: false },
  },
});

if (!opt.room || !opt.secret) {
  console.error('usage: node tools/sim-phones.mjs --room X --secret S [--phones 4] [--auto] [--host-key K]');
  process.exit(2);
}
const room = opt.room;
const secret = opt.secret;
const nPhones = Math.max(0, parseInt(opt.phones, 10) || 0);
const [dMin, dMax] = opt.delay.split('-').map((x) => parseInt(x, 10));
const brokers = opt.brokers ? opt.brokers.split(',').map((i) => BROKERS[+i]).filter(Boolean) : BROKERS;
const rand = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const say = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);
const links = [];

// Phone message payloads: {qid, value} (value has the type of PhoneView.mine);
// the kind-named alias (choice/bet/order) is sent too, so a round reading either works.
function autoAnswer(view) {
  const qid = view.qid;
  switch (view.view) {
    case 'choice': {
      const v = rand(0, (view.n || 4) - 1);
      return { kind: 'answer', payload: { qid, value: v, choice: v }, label: 'ABCD'[v] || v };
    }
    case 'bet': {
      const v = rand(view.min ?? 1, view.max ?? 3);
      return { kind: 'bet', payload: { qid, value: v, bet: v }, label: `bet ${v}` };
    }
    case 'order': {
      const perm = (view.items || []).map((_, i) => i);
      for (let i = perm.length - 1; i > 0; i--) {
        const j = rand(0, i);
        [perm[i], perm[j]] = [perm[j], perm[i]];
      }
      return { kind: 'order', payload: { qid, value: perm, order: perm }, label: `order ${perm.join('')}` };
    }
    case 'number': {
      const v = rand(1, 100);
      return { kind: 'number', payload: { qid, value: v }, label: `number ${v}` };
    }
    default:
      return null;
  }
}

function startCaptain(i) {
  const team = `t${i + 1}`;
  const deviceId = `sim-${team}-${randomId(4)}`;
  const done = new Set(); // view:qid already answered
  let lastShown = '';
  let wasUp = false;
  // like a real phone (js/phone/app.js pings every 10 s): a lost hello heals; 4 s here to keep e2e fast
  setInterval(() => { if (wasUp) link.send({ team, kind: 'ping', payload: {} }); }, 4000);
  const link = createLink({
    room, role: 'phone', deviceId, secret, brokers, mqttLib: mqtt,
    onStatus: ({ connected, total }) => {
      if (!opt.quiet) say(`[${team}] brokers ${connected}/${total}`);
      if (connected > 0 && !wasUp) link.send({ team, kind: 'hello', payload: {} });
      wasUp = connected > 0;
    },
    onState: (s) => {
      const v = s.phone;
      const shown = `${s.screen}|${s.roundId}|${v ? `${v.view}:${v.qid || ''}` : '-'}`;
      if (shown !== lastShown && !opt.quiet) say(`[${team}] seq ${s.seq} ${shown}`);
      lastShown = shown;
      if (!opt.auto || !v || s.screen !== 'round' || !['choice', 'bet', 'order', 'number'].includes(v.view)) return;
      const key = `${v.view}:${v.qid}`;
      if (done.has(key)) return;
      done.add(key);
      if (Array.isArray(s.answered) && s.answered.includes(team)) return;
      const a = autoAnswer(v);
      setTimeout(() => {
        const acked = (st) => (Array.isArray(st.answered) && st.answered.includes(team)) || !st.phone || st.phone.qid !== v.qid || st.phone.view !== v.view;
        link.send({ team, kind: a.kind, payload: a.payload }, acked);
        say(`[${team}] ${v.view} ${v.qid} -> ${a.label}`);
      }, rand(dMin, dMax));
    },
  });
  links.push(link);
}

function startRemote(key) {
  const deviceId = `sim-host-${randomId(4)}`;
  let last = null;
  let wasUp = false;
  const link = createLink({
    room, role: 'phone', deviceId, secret, brokers, mqttLib: mqtt,
    onStatus: ({ connected, total }) => {
      say(`[remote] brokers ${connected}/${total}`);
      if (connected > 0 && !wasUp) {
        const mid = randomId(10);
        hostProof(key, mid, 'hello', null).then((hk) => link.send({ mid, team: null, kind: 'hello', hk, payload: {} }));
      }
      wasUp = connected > 0;
    },
    onState: (s) => {
      last = s;
      if (!opt.quiet) say(`[remote] seq ${s.seq} screen ${s.screen} round ${s.roundId}${s.hostRemote ? ' ' + JSON.stringify(s.hostRemote).slice(0, 120) : ''}`);
    },
  });
  links.push(link);
  const press = async (action) => {
    const seq = last ? last.seq : 0;
    const boot = last ? last.boot ?? 0 : 0;
    const mid = randomId(10);
    const hk = await hostProof(key, mid, seq, action);
    link.send({ mid, team: null, kind: 'host', hk, payload: { action, seq } }, (st) => (st.boot ?? 0) !== boot || st.seq > seq);
    say(`[remote] -> ${JSON.stringify(action)} (seen seq ${seq})`);
  };
  const rl = createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    const t = line.trim();
    if (!t) return;
    try {
      press(t.startsWith('{') ? JSON.parse(t) : { type: t });
    } catch (e) {
      say(`[remote] bad line: ${e.message}`);
    }
  });
  if (opt['host-action'] && opt['host-every']) {
    setInterval(() => press({ type: opt['host-action'] }), Math.max(500, parseInt(opt['host-every'], 10)));
  }
}

say(`room ${room}: ${nPhones} captains${opt['host-key'] ? ' + host remote' : ''}, auto=${opt.auto}, brokers ${brokers.length}`);
for (let i = 0; i < nPhones; i++) startCaptain(i);
if (opt['host-key']) startRemote(opt['host-key']);

const stop = () => {
  for (const l of links) l.close();
  setTimeout(() => process.exit(0), 200);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
