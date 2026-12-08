#!/usr/bin/env node
// Tiny fake host for testing p.html: publishes PublicState scenes over the real
// brokers and logs every message from the phones (captains and host remote).
//
//   node tools/sim-host.mjs --room T123 [--key K] [--secret S] [--teams 4] [--generic] [--scene lobby] [--ctl FILE]
// Without --secret a new one is made; the captain / remote links with #k=… are printed at start.
//
// Scenes: lobby choice reveal bet order number good bad melody bat-setup bat scores
// Commands (stdin, or lines appended to --ctl FILE): scene NAME | next | live | pub | quit
// A remote `<round>/next` also moves to the next scene (in "bat" it moves the turn).
// Answers: the first one per team and question is ACCEPTED (goes into `answered`
// and `phones[team].mine`); later ones are logged as IGNORED. Remote presses follow
// the ctlSeq rule (docs/CONTRACT.md, CHANGES 1): payload.seq < ctlSeq -> STALE.
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline';
import { existsSync, readFileSync } from 'node:fs';
import mqtt from 'mqtt';
import { createLink, makeSecret, verifyIn } from '../js/core/net.js';
import { TEAM_PRESETS } from '../js/core/teams.js';

const { values: opt } = parseArgs({
  options: {
    room: { type: 'string' },
    key: { type: 'string', default: 'testkey123' },
    secret: { type: 'string' },
    teams: { type: 'string', default: '4' },
    generic: { type: 'boolean', default: false }, // no per-team `phones`, only the generic `phone`
    scene: { type: 'string', default: 'lobby' },
    ctl: { type: 'string' },
  },
});
if (!opt.room) {
  console.error('usage: node tools/sim-host.mjs --room X [--key K] [--secret S] [--teams 4] [--generic] [--scene lobby] [--ctl FILE]');
  process.exit(2);
}
const secret = opt.secret || makeSecret();
const BOOT = Date.now(); // every start of this tool is a newer host boot: phones take its states even with a lower seq

const say = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);
const teams = TEAM_PRESETS.slice(0, Math.max(2, Math.min(4, parseInt(opt.teams, 10) || 4))).map((t, i) => ({ id: `t${i + 1}`, ...t }));
const ORDER = ['lobby', 'choice', 'reveal', 'bet', 'order', 'number', 'good', 'bad', 'melody', 'bat-setup', 'bat', 'scores'];
const QIDS = { choice: 'q1', bet: 'f1', order: 'f3', number: 'tb1' };
const MS = { choice: 20000, order: 20000, number: 30000 };
const ORDER_ITEMS = ['Ёлка у дома', 'Қаңтар әні (каз.)', 'Мандарины на столе', 'Салют в полночь'];

const g = {
  // seq grows across restarts of this tool (phones drop states with seq <= the last one seen)
  seq: Math.floor(Date.now() / 100) % 1e9, ctlSeq: 0, live: false, scene: null, deadline: 0,
  answers: {}, // `${view}:${qid}` -> {team: value}
  marks: [], awarded: [], scoreLog: [],
  bat: null,
};

function batInit(phase) {
  const seats = [];
  for (let k = 0; k < 2; k++) for (const t of teams) seats.push({ seat: seats.length + 1, team: t.id });
  return { phase, seats, outs: [], turn: 1, qi: 0, hist: [] };
}
const BAT_Q = ['Какого цвета снег?', 'Сколько месяцев в году?', 'Қазақстанның астанасы қай қала?', 'Кто приносит подарки?', 'Что едят ложкой?'];

function setScene(name) {
  if (!ORDER.includes(name)) return say(`unknown scene ${name}`);
  g.scene = name;
  g.marks = [];
  if (MS[name]) g.deadline = Date.now() + MS[name];
  if (name === 'reveal') g.marks = Object.entries(g.answers['choice:q1'] || {}).filter(([, v]) => v === 1).map(([t]) => t);
  if (name === 'melody') g.awarded = [];
  if (name === 'bat-setup') g.bat = batInit('setup');
  if (name === 'bat') g.bat = batInit('play');
}

function scores() {
  const out = {};
  for (const t of teams) out[t.id] = 0;
  for (const e of g.scoreLog) out[e.team] += e.pts;
  return out;
}

function inputView(name, team) {
  const qid = QIDS[name];
  const mine = team && g.answers[`${name}:${qid}`] ? g.answers[`${name}:${qid}`][team] ?? null : null;
  const msLeft = Math.max(0, g.deadline - Date.now());
  if (name === 'choice') return { view: 'choice', qid, n: 4, msLeft, mine };
  if (name === 'bet') return { view: 'bet', qid, min: 1, max: 3, mine, topic: 'Новогодние фильмы' };
  if (name === 'order') return { view: 'order', qid, items: ORDER_ITEMS.slice(), msLeft, mine };
  return { view: 'number', qid, msLeft, mine };
}

function phoneFor(team) {
  const s = g.scene;
  if (g.live && QIDS[s]) return { view: 'wait', text: 'Отвечаем вслух — смотрите на экран' };
  if (QIDS[s]) return inputView(s, team);
  if (s === 'reveal') {
    if (!team) return { view: 'result', text: 'Правильный ответ: B — Четыре', tone: 'neutral' };
    if (g.marks.includes(team)) return { view: 'result', text: '+2 · правильно', tone: 'good' };
    return { view: 'result', text: 'Правильный ответ: B — Четыре', tone: 'neutral' };
  }
  if (s === 'good') return { view: 'result', text: '+3 · правильно ⚡ быстрее всех', tone: 'good' };
  if (s === 'bad') return { view: 'result', text: '−2 · неправильно. Правильный ответ: C — Алматы', tone: 'bad' };
  if (s === 'melody') return { view: 'wait', text: 'Угадай мелодию — отвечайте вслух' };
  if (s === 'bat' || s === 'bat-setup') return { view: 'wait', text: 'Только неправильные ответы — смотрите на экран' };
  return null;
}

function hostRemote() {
  const s = g.scene;
  if (s === 'melody') {
    return { view: 'melody', phase: 'reveal', section: '80-е', n: 2, m: 3, awarded: g.awarded.slice(), spareLeft: 1, title: 'Тестовая песня', artist: 'Тестовый исполнитель', year: 1985 };
  }
  if (s === 'bat' || s === 'bat-setup') {
    const b = g.bat;
    const play = b.phase === 'play';
    const left = b.seats.filter((x) => !b.outs.includes(x.seat));
    return {
      view: 'bat', phase: b.phase, q: play ? BAT_Q[b.qi % BAT_Q.length] : null,
      next: play ? [BAT_Q[(b.qi + 1) % BAT_Q.length], BAT_Q[(b.qi + 2) % BAT_Q.length]] : [],
      seats: b.seats.map((x) => ({ ...x, out: b.outs.includes(x.seat) })),
      turn: play ? b.turn : null, winner: b.phase === 'final' && left[0] ? left[0].seat : null,
    };
  }
  if (s === 'choice' || s === 'reveal') {
    return { round: 'r2', phase: s === 'choice' ? 'question' : 'reveal', n: 1, total: 12, for: 'для всех', q: 'Тестовый вопрос: сколько будет 2 + 2?', answer: s === 'reveal' ? 'B — Четыре' : null, answered: answeredList(), marks: g.marks.slice(), spares: 0 };
  }
  if (['bet', 'order', 'number', 'good', 'bad'].includes(s)) {
    return { round: 'r5', phase: s === 'bet' ? 'topic' : s === 'number' ? 'tbq' : s === 'order' ? 'question' : 'reveal', n: 2, total: 3, topic: 'Новогодние фильмы', q: s === 'bet' ? null : 'Тестовый вопрос финала', answer: null, stakes: {}, answered: answeredList(), marks: g.marks.slice(), tbTeams: [] };
  }
  return null;
}

function roundOf(s) {
  if (s === 'choice' || s === 'reveal') return ['r2', 'Битва поколений'];
  if (['bet', 'order', 'number', 'good', 'bad'].includes(s)) return ['r5', 'Финал со ставками'];
  if (s === 'melody') return ['r1', 'Угадай мелодию'];
  if (s === 'bat' || s === 'bat-setup') return ['r4', 'Только неправильные ответы'];
  return [null, null];
}

function answeredList() {
  const qid = QIDS[g.scene];
  return qid ? Object.keys(g.answers[`${g.scene}:${qid}`] || {}) : [];
}

function publicState() {
  const [roundId, roundTitle] = roundOf(g.scene);
  const screen = g.scene === 'lobby' ? 'lobby' : g.scene === 'scores' ? 'scores' : 'round';
  const inRound = screen === 'round';
  const phones = {};
  for (const t of teams) phones[t.id] = phoneFor(t.id);
  return {
    seq: g.seq, boot: BOOT, room: opt.room, screen, live: g.live,
    teams: teams.map(({ id, name, color }) => ({ id, name, color })),
    scores: scores(), roundId, roundTitle,
    phone: inRound ? phoneFor(null) : null,
    phones: inRound && !opt.generic ? phones : null,
    answered: answeredList(), hostRemote: roundId ? hostRemote() : null,
  };
}

let link = null;
function publish(why) {
  g.seq++;
  const st = publicState();
  link.publishState(st);
  say(`STATE seq ${st.seq} scene ${g.scene}${why ? ` (${why})` : ''} answered [${st.answered}] scores ${JSON.stringify(st.scores)}`);
}

function nextScene() {
  const i = ORDER.indexOf(g.scene);
  setScene(ORDER[(i + 1) % ORDER.length]);
}

// --- remote actions; returns true when the state changed
function applyHost(a) {
  const t = a.type;
  if (t === 'score/add' && teams.some((x) => x.id === a.team) && Number.isFinite(a.pts)) {
    g.scoreLog.push({ team: a.team, pts: a.pts, src: 'host' });
    return true;
  }
  if (t === 'score/undo') {
    // like state.js since 08.12: only the last manual entry (src 'host') is removed
    for (let k = g.scoreLog.length - 1; k >= 0; k--) if (g.scoreLog[k].src === 'host') return g.scoreLog.splice(k, 1).length > 0;
    return false;
  }
  if (t === 'live/toggle') {
    g.live = !g.live;
    return true;
  }
  if (t === 'screen/go') {
    if (a.screen === 'scores' && g.scene !== 'scores') {
      g.prev = g.scene;
      setScene('scores');
      return true;
    }
    if (a.screen !== 'scores' && g.scene === 'scores') {
      setScene(g.prev || 'lobby');
      return true;
    }
    return false;
  }
  if (t === 'r1/award' && g.scene === 'melody') {
    g.awarded = g.awarded.includes(a.team) ? g.awarded.filter((x) => x !== a.team) : g.awarded.concat([a.team]);
    return true;
  }
  if ((t === 'r2/award' || t === 'r5/award') && teams.some((x) => x.id === a.team)) {
    g.marks = g.marks.includes(a.team) ? g.marks.filter((x) => x !== a.team) : g.marks.concat([a.team]);
    return true;
  }
  if (t.startsWith('r4/') && g.bat) {
    const b = g.bat;
    const v = t.slice(3);
    if (b.phase === 'setup' && v === 'next') {
      g.bat = batInit('play');
      g.scene = 'bat';
      return true;
    }
    if (b.phase === 'setup' && v === 'count') return false;
    const left = () => b.seats.filter((x) => !b.outs.includes(x.seat));
    const nextSeat = () => {
      const i0 = b.seats.findIndex((x) => x.seat === b.turn);
      for (let k = 1; k <= b.seats.length; k++) {
        const x = b.seats[(i0 + k) % b.seats.length];
        if (!b.outs.includes(x.seat)) return x.seat;
      }
      return b.turn;
    };
    if (v === 'next' && b.phase === 'play') {
      b.hist.push({ turn: b.turn, qi: b.qi, outs: b.outs.slice() });
      b.turn = nextSeat();
      b.qi++;
      return true;
    }
    if (v === 'out' && b.phase === 'play' && !b.outs.includes(a.seat) && b.seats.some((x) => x.seat === a.seat)) {
      b.hist.push({ turn: b.turn, qi: b.qi, outs: b.outs.slice() });
      b.outs.push(a.seat);
      if (left().length === 1) b.phase = 'final';
      return true;
    }
    if (v === 'undo' && b.hist.length) {
      Object.assign(b, b.hist.pop(), { phase: 'play' });
      return true;
    }
    return false;
  }
  if (/^r[1-5]\/next$/.test(t)) {
    nextScene();
    return true;
  }
  return false; // music/replay, music/pause, r1/replay...: logged only
}

const accepted = { answers: 0, ignored: 0, host: 0, stale: 0 };

// same check as the host shell: the remote proves the key with hk (net.js verifyIn)
async function onIn(raw) {
  const m = await verifyIn(raw, opt.key);
  const tag = `mid ${raw.mid} from ${raw.from}`;
  if (!m) return say(`IN host NO VALID HK (dropped) ${JSON.stringify((raw.payload || {}).action || {})} ${tag}`);
  if (m.kind === 'hello') return say(`IN hello team=${m.team} ${raw.hk ? (m.key === opt.key ? 'hk=OK' : 'hk=WRONG') : ''} ${tag}`);
  if (m.kind === 'ping') return say(`IN ping team=${m.team} ${tag}`);
  if (m.kind === 'host') {
    const p = m.payload || {};
    const a = p.action || {};
    if (typeof p.seq !== 'number' || p.seq < g.ctlSeq) {
      accepted.stale++;
      return say(`IN host STALE ${JSON.stringify(a)} seen seq ${p.seq} < ctlSeq ${g.ctlSeq} ${tag}`);
    }
    const changed = applyHost(a);
    accepted.host++;
    say(`IN host APPLIED ${JSON.stringify(a)} seen seq ${p.seq} ${changed ? '-> state changed' : '-> no change (log only)'} ${tag}`);
    if (changed) {
      publish(a.type);
      g.ctlSeq = g.seq;
    }
    return;
  }
  const p = m.payload || {};
  const view = { answer: 'choice', bet: 'bet', order: 'order', number: 'number' }[m.kind];
  const qid = QIDS[g.scene];
  const value = p.value ?? p.choice ?? p.bet ?? p.order;
  const what = `${m.kind} team=${m.team} qid=${p.qid} value=${JSON.stringify(value)} alias=${JSON.stringify(p.choice ?? p.bet ?? p.order ?? null)}`;
  if (!view || view !== g.scene || p.qid !== qid || !teams.some((t) => t.id === m.team)) {
    accepted.ignored++;
    return say(`IN IGNORED (not the open question) ${what} ${tag}`);
  }
  if (g.live) {
    accepted.ignored++;
    return say(`IN IGNORED (live mode) ${what} ${tag}`);
  }
  if (MS[g.scene] && Date.now() > g.deadline) {
    accepted.ignored++;
    return say(`IN IGNORED (time is up) ${what} ${tag}`);
  }
  const k = `${view}:${qid}`;
  g.answers[k] = g.answers[k] || {};
  if (m.team in g.answers[k]) {
    accepted.ignored++;
    return say(`IN IGNORED (repeat, team already answered) ${what} ${tag}`);
  }
  g.answers[k][m.team] = view === 'number' ? Number(String(value).replace(',', '.')) : value;
  accepted.answers++;
  say(`IN ACCEPTED ${what} ${tag}`);
  publish(`answer ${m.team}`);
}

function command(line) {
  const [cmd, arg] = line.trim().split(/\s+/);
  if (!cmd) return;
  if (cmd === 'scene') {
    setScene(arg);
    publish(`scene ${arg}`);
  } else if (cmd === 'next') {
    nextScene();
    publish('next');
  } else if (cmd === 'live') {
    g.live = !g.live;
    publish('live');
  } else if (cmd === 'reset') {
    g.answers = {};
    setScene(g.scene);
    publish('reset answers');
  } else if (cmd === 'pub') publish('republish');
  else if (cmd === 'quit') stop();
  else say(`unknown command: ${line}`);
  g.ctlSeq = g.seq;
}

link = createLink({
  room: opt.room, role: 'host', deviceId: 'sim-host', secret, mqttLib: mqtt,
  onIn,
  onStatus: ({ connected, total }) => say(`brokers ${connected}/${total}`),
});
setScene(opt.scene);
publish('start');
say(`room ${opt.room} key ${opt.key} teams ${teams.map((t) => t.id).join(',')} ${opt.generic ? 'generic phone only' : 'per-team phones'}`);
say(`secret ${secret}`);
say(`captain: p.html?r=${opt.room}#k=${secret}   remote: p.html?r=${opt.room}#k=${secret}&h=${opt.key}`);

createInterface({ input: process.stdin }).on('line', command);
if (opt.ctl) {
  let done = 0;
  setInterval(() => {
    if (!existsSync(opt.ctl)) return;
    const lines = readFileSync(opt.ctl, 'utf8').split(/\r?\n/).filter((x) => x.trim());
    for (; done < lines.length; done++) command(lines[done]);
  }, 300);
}

function stop() {
  say(`SUMMARY answers accepted ${accepted.answers}, ignored ${accepted.ignored}, host applied ${accepted.host}, stale ${accepted.stale}`);
  link.close();
  setTimeout(() => process.exit(0), 200);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
