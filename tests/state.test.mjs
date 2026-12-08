import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialState, reduce, scores, publicView, hostView } from '../js/core/state.js';
import { createFakeRound } from './fake-round.mjs';

const KEY = 'hk3m9q2x7a';

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

function setup() {
  const r2 = createFakeRound('r2');
  const ctx = { now: 1000, rounds: { r2 }, content: { r2: { correct: 1 } } };
  let s = initialState({ room: 'K7QX2P', hostKey: KEY });
  s = reduce(s, { type: 'people/set', people: [
    { name: 'Тест Один', gen: 'old' }, { name: 'Тест Два', gen: 'young' },
    { name: 'Тест Три', gen: 'kid' }, { name: 'Тест Четыре', gen: 'adult' },
  ] }, ctx);
  s = reduce(s, { type: 'teams/set', teams: [
    { id: 't1', name: 'Мандарины', color: '#FF8F00', members: [0, 2] },
    { id: 't2', name: 'Ёлки', color: '#2E9E4F', members: [1, 3] },
  ] }, ctx);
  return { s, ctx, r2 };
}

const hostMsg = (action, seq, extra = {}) => ({ type: 'phone/in', msg: { mid: extra.mid || 'm' + Math.random(), from: 'remote1', team: null, kind: 'host', key: 'key' in extra ? extra.key : KEY, payload: { action, seq } } });
const answer = (team, value, mid = 'a' + Math.random()) => ({ type: 'phone/in', msg: { mid, from: 'dev-' + team, team, kind: 'answer', payload: { qid: 'q0', value } } });

test('initialState has the contract shape', () => {
  const s = initialState({ room: 'K7QX2P', hostKey: KEY });
  assert.equal(s.v, 1);
  assert.equal(s.seq, 0);
  assert.equal(s.screen, 'start');
  assert.deepEqual(s.people, []);
  assert.deepEqual(s.teams, []);
  assert.deepEqual(s.scoreLog, []);
  assert.equal(s.roundId, null);
  assert.deepEqual(s.rounds, {});
  assert.equal(s.live, false);
  assert.deepEqual(s.devices, {});
});

test('reduce never mutates its input (deep-frozen state, every action kind)', () => {
  const { s: s0, ctx } = setup();
  const before = JSON.stringify(s0);
  deepFreeze(s0);
  let s = s0;
  const actions = [
    { type: 'screen/go', screen: 'lobby' },
    { type: 'round/start', id: 'r2' },
    answer('t1', 1),
    { type: 'phone/in', msg: { mid: 'h1', from: 'devA', team: 't2', kind: 'hello', payload: {} } },
    { type: 'r2/tick' },
    { type: 'r2/next' },
    { type: 'score/add', team: 't2', pts: 1, note: 'x' },
    { type: 'score/undo' },
    { type: 'live/toggle' },
    { type: 'r2/mutate' },
    { type: 'round/reset', id: 'r2' },
  ];
  for (const a of actions) {
    const snap = JSON.stringify(s);
    deepFreeze(s);
    const n = reduce(s, a, ctx);
    assert.equal(JSON.stringify(s), snap, `input changed by ${a.type}`);
    s = n;
  }
  assert.equal(JSON.stringify(s0), before);
});

test('seq grows on every change; no-op returns the same object', () => {
  const { s, ctx } = setup();
  const a = reduce(s, { type: 'screen/go', screen: 'lobby' }, ctx);
  assert.equal(a.seq, s.seq + 1);
  const b = reduce(a, { type: 'screen/go', screen: 'lobby' }, ctx); // same screen
  assert.equal(b, a);
  assert.equal(reduce(a, { type: 'nope/x' }, ctx), a);
  assert.equal(reduce(a, { type: 'score/undo' }, ctx), a); // empty log
  assert.equal(reduce(a, { type: 'screen/go', screen: 'bogus' }, ctx), a);
  const c = reduce(a, { type: 'live/toggle' }, ctx);
  assert.equal(c.seq, a.seq + 1);
  assert.equal(c.live, true);
});

test('score/add + score/undo; scores() sums scoreLog', () => {
  const { s, ctx } = setup();
  assert.deepEqual(scores(s), { t1: 0, t2: 0 });
  let x = reduce(s, { type: 'score/add', team: 't1', pts: 2, note: 'q1' }, ctx);
  x = reduce(x, { type: 'score/add', team: 't1', pts: 1 }, ctx);
  x = reduce(x, { type: 'score/add', team: 't2', pts: -1 }, ctx);
  assert.deepEqual(scores(x), { t1: 3, t2: -1 });
  assert.deepEqual(x.scoreLog[0], { team: 't1', pts: 2, src: 'host', note: 'q1', seq: s.seq + 1 });
  x = reduce(x, { type: 'score/undo' }, ctx);
  assert.deepEqual(scores(x), { t1: 3, t2: 0 });
  assert.equal(reduce(x, { type: 'score/add', team: 't9', pts: 1 }, ctx), x, 'unknown team ignored');
  assert.equal(reduce(x, { type: 'score/add', team: 't1', pts: NaN }, ctx), x, 'bad pts ignored');
});

test('publicView has no people, members, hostKey or devices', () => {
  let { s, ctx } = setup();
  s = reduce(s, { type: 'phone/in', msg: { mid: 'h1', from: 'devA', team: 't1', kind: 'hello', payload: {} } }, ctx);
  s = reduce(s, { type: 'round/start', id: 'r2' }, ctx);
  const v = publicView(s, ctx);
  const json = JSON.stringify(v);
  for (const bad of ['Тест', 'people', 'members', KEY, 'hostKey', 'devices', 'devA']) {
    assert.ok(!json.includes(bad), `publicView leaks "${bad}"`);
  }
  assert.deepEqual(Object.keys(v).sort(), ['answered', 'hostRemote', 'live', 'phone', 'phones', 'room', 'roundId', 'roundTitle', 'scores', 'scoresHidden', 'screen', 'seq', 'teams'].sort());
  assert.equal(v.scoresHidden, false);
  assert.deepEqual(v.teams, [{ id: 't1', name: 'Мандарины', color: '#FF8F00' }, { id: 't2', name: 'Ёлки', color: '#2E9E4F' }]);
  assert.equal(v.roundTitle, 'Fake round');
  assert.equal(v.phone.view, 'choice');
  assert.deepEqual(v.hostRemote, { phase: 'question', qi: 0, teams: 2 });
  assert.deepEqual(hostView(s, ctx), v.hostRemote);
});

test('round/start calls init once; going back and starting again keeps the state', () => {
  let { s, ctx, r2 } = setup();
  s = reduce(s, { type: 'round/start', id: 'r2' }, ctx);
  assert.equal(r2.calls.init, 1);
  assert.equal(s.screen, 'round');
  assert.equal(s.roundId, 'r2');
  s = reduce(s, answer('t1', 3), ctx);
  s = reduce(s, { type: 'screen/go', screen: 'lobby' }, ctx);
  assert.equal(publicView(s, ctx).phone, null, 'no phone view outside the round screen');
  s = reduce(s, { type: 'round/start', id: 'r2' }, ctx);
  assert.equal(r2.calls.init, 1, 'init not called again');
  assert.equal(s.rounds.r2.answers.t1.value, 3);
  assert.equal(reduce(s, { type: 'round/start', id: 'r9' }, ctx), s, 'unknown round ignored');
});

test('phone answers go to the current round; first answer counts; unknown team / no round ignored', () => {
  let { s, ctx } = setup();
  assert.equal(reduce(s, answer('t1', 1), ctx), s, 'no current round');
  s = reduce(s, { type: 'round/start', id: 'r2' }, ctx);
  const ctx2 = { ...ctx, now: 4242 };
  const a = reduce(s, answer('t1', 1), ctx2);
  assert.equal(a.seq, s.seq + 1);
  assert.deepEqual(a.rounds.r2.answers.t1, { value: 1, at: 4242 });
  assert.equal(a.ctlSeq, s.ctlSeq, 'phone answer is not a control action');
  const dup = reduce(a, answer('t1', 2), ctx2); // second tap / second captain phone
  assert.equal(dup, a, 'repeat answer of the same team changes nothing');
  assert.equal(reduce(a, answer('t7', 1), ctx2), a, 'unknown team');
  assert.deepEqual(publicView(a, ctx).answered, ['t1']);
  // reveal: correct=1 -> t1 +2 from the round, src = round id
  const r = reduce(a, { type: 'r2/next' }, ctx);
  assert.deepEqual(r.scoreLog, [{ team: 't1', pts: 2, src: 'r2', note: 'q0', seq: a.seq + 1 }]);
  assert.deepEqual(scores(r), { t1: 2, t2: 0 });
});

test('hello upserts devices; host key gives role host', () => {
  let { s, ctx } = setup();
  s = reduce(s, { type: 'phone/in', msg: { mid: 'h1', from: 'devA', team: 't2', kind: 'hello', payload: {} } }, { ...ctx, now: 5 });
  s = reduce(s, { type: 'phone/in', msg: { mid: 'h2', from: 'devR', team: null, kind: 'hello', key: KEY, payload: {} } }, { ...ctx, now: 6 });
  s = reduce(s, { type: 'phone/in', msg: { mid: 'h3', from: 'devB', team: 'zz', kind: 'hello', payload: {} } }, { ...ctx, now: 7 });
  assert.deepEqual(s.devices, {
    devA: { team: 't2', role: 'cap', lastSeen: 5 },
    devR: { team: null, role: 'host', lastSeen: 6 },
    devB: { team: null, role: 'cap', lastSeen: 7 },
  });
});

test('host remote: wrong key ignored, whitelist enforced', () => {
  let { s, ctx } = setup();
  s = reduce(s, { type: 'round/start', id: 'r2' }, ctx);
  assert.equal(reduce(s, hostMsg({ type: 'live/toggle' }, s.seq, { key: 'wrong' }), ctx), s);
  assert.equal(reduce(s, hostMsg({ type: 'live/toggle' }, s.seq, { key: null }), ctx), s);
  assert.equal(reduce(s, hostMsg({ type: 'people/set', people: [] }, s.seq), ctx), s);
  assert.equal(reduce(s, hostMsg({ type: 'round/reset', id: 'r2' }, s.seq), ctx), s);
  assert.equal(reduce(s, hostMsg({ type: 'r2/phone', team: 't1', kind: 'answer', payload: { value: 1 } }, s.seq), ctx), s, 'remote cannot forge answers');
  assert.equal(reduce(s, hostMsg({ type: 'live/toggle' }), ctx), s, 'missing seq is stale');
  const ok = reduce(s, hostMsg({ type: 'score/add', team: 't1', pts: 1 }, s.seq), ctx);
  assert.deepEqual(scores(ok), { t1: 1, t2: 0 });
  assert.equal(ok.ctlSeq, ok.seq);
  const nx = reduce(s, hostMsg({ type: 'r2/next' }, s.seq), ctx);
  assert.equal(nx.rounds.r2.phase, 'reveal');
});

test('host remote: duplicate mid and stale seq are applied once (keyboard + remote double "next")', () => {
  let { s, ctx } = setup();
  s = reduce(s, { type: 'round/start', id: 'r2' }, ctx);
  const seen = s.seq; // state the remote is showing
  // keyboard "next" first
  const k = reduce(s, { type: 'r2/next' }, ctx);
  assert.equal(k.rounds.r2.phase, 'reveal');
  // remote "next" based on the old state arrives after -> dropped
  const late = reduce(k, hostMsg({ type: 'r2/next' }, seen, { mid: 'X1' }), ctx);
  assert.equal(late, k);
  // the same remote message delivered twice (two brokers / resend after reload)
  const msg = hostMsg({ type: 'score/add', team: 't2', pts: 1 }, k.seq, { mid: 'X2' });
  const once = reduce(k, msg, ctx);
  const twice = reduce(once, msg, ctx);
  assert.equal(twice, once);
  assert.deepEqual(scores(twice), { t1: 0, t2: 1 });
});

test('remote/ack: only bumps seq and ctlSeq; stale or repeated ack is dropped', () => {
  let { s, ctx } = setup();
  s = reduce(s, { type: 'round/start', id: 'r2' }, ctx);
  s = reduce(s, answer('t1', 1), ctx);
  const msg = hostMsg({ type: 'remote/ack' }, s.seq, { mid: 'ACK1' });
  const a = reduce(s, msg, ctx);
  assert.notEqual(a, s);
  assert.equal(a.seq, s.seq + 1);
  assert.equal(a.ctlSeq, a.seq);
  const { seq: _1, ctlSeq: _2, ...restA } = a;
  const { seq: _3, ctlSeq: _4, ...restS } = s;
  assert.deepEqual(restA, restS, 'nothing else changes');
  assert.equal(reduce(a, msg, ctx), a, 'same press delivered twice is applied once');
  const k = reduce(s, { type: 'score/add', team: 't2', pts: 1 }, ctx); // keyboard first
  assert.equal(reduce(k, hostMsg({ type: 'remote/ack' }, s.seq), ctx), k, 'press older than the last control action is stale');
  assert.equal(reduce(s, hostMsg({ type: 'remote/ack' }, s.seq, { key: 'wrong' }), ctx), s, 'wrong key ignored');
});

test('host remote is not made stale by phone answers, hellos or ticks', () => {
  let { s, ctx } = setup();
  s = reduce(s, { type: 'round/start', id: 'r2' }, ctx);
  const seen = s.seq;
  s = reduce(s, answer('t1', 1), ctx);
  s = reduce(s, { type: 'phone/in', msg: { mid: 'h9', from: 'devQ', team: 't2', kind: 'hello', payload: {} } }, ctx);
  s = reduce(s, answer('t2', 0), ctx);
  assert.ok(s.seq > seen);
  const n = reduce(s, hostMsg({ type: 'r2/next' }, seen), ctx);
  assert.equal(n.rounds.r2.phase, 'reveal');
  assert.deepEqual(scores(n), { t1: 2, t2: 0 });
});

test('tick that changes nothing keeps seq; round mutating its input cannot corrupt state; round error is contained', () => {
  let { s, ctx } = setup();
  s = reduce(s, { type: 'round/start', id: 'r2' }, ctx);
  assert.equal(reduce(s, { type: 'r2/tick' }, ctx), s);
  const snap = JSON.stringify(s);
  const m = reduce(s, { type: 'r2/mutate' }, ctx);
  assert.equal(JSON.stringify(s), snap, 'old state intact');
  assert.equal(m.rounds.r2.phase, 'mutated');
  assert.equal(m.seq, s.seq + 1);
  const orig = console.error;
  console.error = () => {};
  try {
    assert.equal(reduce(s, { type: 'r2/boom' }, ctx), s);
  } finally {
    console.error = orig;
  }
  assert.equal(reduce(s, { type: 'r4/next' }, ctx), s, 'action of a round that is not current is ignored');
});

test('round/reset drops the round state and its points, keeps manual points', () => {
  let { s, ctx, r2 } = setup();
  s = reduce(s, { type: 'round/start', id: 'r2' }, ctx);
  s = reduce(s, { type: 'r2/give', team: 't1', pts: 3 }, ctx);
  s = reduce(s, { type: 'score/add', team: 't2', pts: 1 }, ctx);
  s = reduce(s, answer('t1', 1), ctx);
  const r = reduce(s, { type: 'round/reset', id: 'r2' }, ctx);
  assert.deepEqual(scores(r), { t1: 0, t2: 1 });
  assert.deepEqual(r.rounds.r2.answers, {}, 'current round re-initialised');
  assert.equal(r2.calls.init, 2);
});

test('host page reload mid-question: JSON round-trip gives the same place, scores and next steps', () => {
  let { s, ctx } = setup();
  s = reduce(s, { type: 'round/start', id: 'r2' }, ctx);
  s = reduce(s, { type: 'score/add', team: 't2', pts: 1 }, ctx);
  s = reduce(s, answer('t1', 1), ctx);
  const restored = JSON.parse(JSON.stringify(s)); // what localStorage gives back
  assert.deepEqual(publicView(restored, ctx), publicView(s, ctx));
  const a = reduce(reduce(s, answer('t2', 1), ctx), { type: 'r2/next' }, ctx);
  const b = reduce(reduce(restored, answer('t2', 1), ctx), { type: 'r2/next' }, ctx);
  assert.deepEqual(b, a);
  assert.deepEqual(scores(b), { t1: 2, t2: 3 });
  // a remote press that was already applied before the reload is still dropped after it
  const press = hostMsg({ type: 'score/add', team: 't1', pts: 1 }, s.seq, { mid: 'R1' });
  const applied = reduce(s, press, ctx);
  const reloaded = JSON.parse(JSON.stringify(applied));
  assert.equal(reduce(reloaded, press, ctx), reloaded);
});
