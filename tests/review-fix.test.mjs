// Review fixes 08.12 (CONTRACT «CHANGES 08.12 review-fix»): chain start guard, ctlSeq on phase changes
// from phones / timers, host-made actions (failed / stopped) are not control, r0 digits, preset names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initialState, reduce, publicView, CHAIN_START_GUARD_MS } from '../js/core/state.js';
import { presetTeams, TEAM_PRESETS } from '../js/core/teams.js';
import * as r0 from '../js/rounds/r0-warmup.js';
import * as r1 from '../js/rounds/r1-music2.js';
import * as r2 from '../js/rounds/r2-quiz.js';
import * as r5 from '../js/rounds/r5-final.js';

const KEY = 'hk3m9q2x7a';
const json = (f) => JSON.parse(readFileSync(new URL(`../content/${f}.json`, import.meta.url), 'utf8'));
const CONTENT = { r1: json('music2'), r2: json('quiz'), r5: json('final') };

function game(rounds = { r0, r1, r2, r5 }) {
  let now = 100000;
  let mid = 0;
  const ctx = () => ({ now, rounds, content: CONTENT });
  let s = initialState({ room: 'K7QX2P', hostKey: KEY, secret: 'sEcR3tVaLuE9xq' });
  s = reduce(s, { type: 'teams/set', teams: presetTeams(3) }, ctx());
  s = reduce(s, { type: 'screen/go', screen: 'lobby' }, ctx());
  const g = {
    get s() { return s; },
    set s(v) { s = v; },
    get now() { return now; },
    advance(ms) { now += ms; },
    do(a) { s = reduce(s, a, ctx()); return s; },
    phone(team, kind, payload) { s = reduce(s, { type: 'phone/in', msg: { mid: `m${++mid}`, from: `dev${team}`, team, kind, payload } }, ctx()); return s; },
    remote(action, seq) { s = reduce(s, { type: 'phone/in', msg: { mid: `r${++mid}`, from: 'remote1', team: null, kind: 'host', key: KEY, payload: { action, seq } } }, ctx()); return s; },
  };
  return g;
}

// ---------------------------------------------------------------- 1. chain start guard
test('r0 -> r1: a double Space right after the chain keeps the r1 intro; after 1 s Space moves on', () => {
  const g = game();
  g.do({ type: 'round/start', id: 'r0' });
  for (let i = 0; i < 20 && !r0.done(g.s.rounds.r0); i++) { g.advance(1000); g.do({ type: 'r0/next' }); }
  assert.ok(r0.done(g.s.rounds.r0), 'warm-up played to its end');
  g.advance(1500);
  g.do({ type: 'r0/next' });
  assert.equal(g.s.roundId, 'r1', 'chain r0 -> r1');
  assert.equal(g.s.rounds.r1.phase, 'intro');
  const at = g.s.chainAt;
  assert.equal(at, g.now);
  g.advance(150);
  const before = g.s;
  g.do({ type: 'r1/next' });
  g.do({ type: 'r1/right' });
  g.do({ type: 'r1/d1' });
  assert.equal(g.s, before, 'second Space / Enter / digit within the guard: nothing changes');
  // the host remote within the guard: acknowledged, but the intro stays
  g.remote({ type: 'r1/next' }, g.s.seq);
  assert.equal(g.s.rounds.r1.phase, 'intro');
  assert.equal(g.s.ctlSeq, g.s.seq, 'ignored remote press is still acked');
  // ticks still reach the round
  g.do({ type: 'r1/tick' });
  g.advance(CHAIN_START_GUARD_MS);
  g.do({ type: 'r1/next' });
  assert.notEqual(g.s.rounds.r1.phase, 'intro', 'after the guard Space leaves the intro');
});

test('r2 -> r5: a double Space right after the chain keeps the «Ва-банк» rules screen', () => {
  const g = game();
  g.do({ type: 'round/start', id: 'r2' });
  g.s = { ...g.s, rounds: { ...g.s.rounds, r2: { ...g.s.rounds.r2, phase: 'done', at: g.now } } };
  g.advance(1500);
  g.do({ type: 'r2/next' });
  assert.equal(g.s.roundId, 'r5');
  assert.equal(g.s.rounds.r5.phase, 'intro');
  g.advance(200);
  g.do({ type: 'r5/next' });
  assert.equal(g.s.rounds.r5.phase, 'intro', 'double Space does not skip the rules');
  g.advance(900);
  g.do({ type: 'r5/next' });
  assert.equal(g.s.rounds.r5.phase, 'topic', 'Space after the guard opens the (practice) topic');
});

test('a round started from the lobby has no chain guard', () => {
  const g = game();
  g.do({ type: 'round/start', id: 'r5' });
  g.advance(50);
  g.do({ type: 'r5/next' });
  assert.equal(g.s.rounds.r5.phase, 'topic');
});

// ---------------------------------------------------------------- 2. ctlSeq on phase changes
function r2Practice() {
  const g = game();
  g.do({ type: 'round/start', id: 'r2' });
  g.advance(1000);
  g.do({ type: 'r2/next' });
  const rs = g.s.rounds.r2;
  assert.equal(rs.phase, 'question');
  return g;
}

test('the last phone answer closes the question: ctlSeq moves, a remote «next» sent on the question screen is stale', () => {
  const g = r2Practice();
  const qid = r2.cur(g.s.rounds.r2).id;
  g.phone('t1', 'answer', { qid, value: 0 });
  const ctl = g.s.ctlSeq;
  assert.equal(g.s.rounds.r2.phase, 'question');
  assert.ok(g.s.seq > ctl, 'an answer that changes no phase does not raise ctlSeq');
  g.phone('t2', 'answer', { qid, value: 1 });
  const pressedOn = g.s.seq; // the remote still shows the question
  g.phone('t3', 'answer', { qid, value: 2 });
  assert.equal(g.s.rounds.r2.phase, 'reveal', 'all answered -> reveal');
  assert.equal(g.s.ctlSeq, g.s.seq, 'phase change from a phone bumps ctlSeq');
  assert.ok(publicView(g.s, {}).ctlSeq > pressedOn, 'the remote unlocks (ctlSeq > its press)');
  g.advance(800);
  const rev = g.s;
  g.remote({ type: 'r2/next' }, pressedOn);
  assert.equal(g.s, rev, 'the press made on the question screen is dropped, the reveal stays');
  g.remote({ type: 'r2/next' }, g.s.seq);
  assert.notEqual(g.s.rounds.r2.phase, 'reveal', 'a fresh press works');
});

test('a timer tick that closes the question bumps ctlSeq; keyboard is unaffected', () => {
  const g = r2Practice();
  const pressedOn = g.s.seq;
  g.advance(60000);
  g.do({ type: 'r2/tick' });
  assert.equal(g.s.rounds.r2.phase, 'reveal');
  assert.equal(g.s.ctlSeq, g.s.seq);
  const rev = g.s;
  g.remote({ type: 'r2/next' }, pressedOn);
  assert.equal(g.s, rev, 'stale');
  g.advance(1000);
  g.do({ type: 'r2/next' });
  assert.notEqual(g.s.rounds.r2.phase, 'reveal', 'keyboard Space still works');
});

// ---------------------------------------------------------------- 3. host-made actions are not control
function reportRound() {
  return {
    id: 'r1', title: 'x',
    init() { return { phase: 'play', fails: 0, stops: 0, n: 0 }; },
    reduce(rs, a) {
      if (a.type === 'r1/failed') return { rs: { ...rs, fails: rs.fails + 1 }, score: [] };
      if (a.type === 'r1/stopped') return { rs: { ...rs, stops: rs.stops + 1 }, score: [] };
      if (a.type === 'r1/next') return { rs: { ...rs, n: rs.n + 1 }, score: [] };
      return { rs, score: [] };
    },
    publicPhone() { return null; }, publicHost() { return null; }, render() {}, done() { return false; },
  };
}

test('r1/failed, r2/failed and */stopped do not raise ctlSeq: a remote press sent before them still applies', () => {
  const g = game({ r1: reportRound() });
  g.do({ type: 'round/start', id: 'r1' });
  const pressedOn = g.s.seq;
  const ctl = g.s.ctlSeq;
  g.do({ type: 'r1/failed', tok: 1 });
  g.do({ type: 'r1/stopped', tok: 1 });
  assert.equal(g.s.rounds.r1.fails, 1);
  assert.equal(g.s.rounds.r1.stops, 1);
  assert.equal(g.s.ctlSeq, ctl, 'not control actions');
  g.remote({ type: 'r1/next' }, pressedOn);
  assert.equal(g.s.rounds.r1.n, 1, 'the concurrent remote press is not lost');
  const s = g.s;
  g.remote({ type: 'r1/failed', tok: 2 }, g.s.seq);
  g.remote({ type: 'r1/stopped', tok: 2 }, g.s.seq);
  assert.equal(g.s, s, 'the remote may not send failed / stopped (no ack either)');
});

// ---------------------------------------------------------------- 7. r0 digits
test('r0 claims digits 1–4 as a no-op (no manual +1 during the warm-up)', () => {
  for (const d of ['1', '2', '3', '4']) assert.ok(typeof r0.keys[d] === 'string' && r0.keys[d].startsWith('r0/'), d);
  const g = game();
  g.do({ type: 'round/start', id: 'r0' });
  const s = g.s;
  for (const d of ['1', '2', '3', '4']) g.do({ type: r0.keys[d] });
  assert.equal(g.s, s, 'digit keys change nothing');
  assert.deepEqual(g.s.scoreLog, []);
});

// ---------------------------------------------------------------- 8. preset names
test('presetTeams: a new team skips a preset name another team already uses (case-insensitive)', () => {
  const two = presetTeams(2).map((t) => (t.id === 't1' ? { ...t, name: 'снежинки' } : t));
  const three = presetTeams(3, two);
  assert.deepEqual(three.map((t) => t.name), ['снежинки', 'Ёлки', 'Звёзды']);
  const low = three.map((t) => t.name.toLowerCase());
  assert.equal(new Set(low).size, low.length, 'no duplicates');
  const four = presetTeams(4, [{ id: 't1', name: 'Звёзды' }, { id: 't2', name: 'Мандарины' }, { id: 't3', name: 'ёлки' }]);
  assert.deepEqual(four.map((t) => t.name), ['Звёзды', 'Мандарины', 'ёлки', 'Снежинки']);
  assert.deepEqual(four.map((t) => t.color), TEAM_PRESETS.map((p) => p.color), 'colours stay by position');
  assert.deepEqual(presetTeams(3).map((t) => t.name), TEAM_PRESETS.slice(0, 3).map((p) => p.name), 'defaults unchanged');
});
