// review-fix2 08.12: hidden round-3 candidates, the player after an unpause on the scoreboard, manual points from a
// lobby scoreboard, no clip / background song started while r2 is held, B and ignored remote presses keep the pause,
// tied places in «Итоги» open together.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../js/core/state.js';
import * as F from '../js/host/finale.js';
import * as R2 from '../js/rounds/r2-quiz.js';
import { HIDDEN_ROUNDS, SHOW_R3_OLD, SHOW_CROC } from '../js/host/screens.js';
import { createPauseMusic } from '../js/host/pause-music.js';

const TEAMS = [{ id: 't1', name: 'Мандарины', color: '#FF8F00', members: [] }, { id: 't2', name: 'Ёлки', color: '#2E9E4F', members: [] }, { id: 't3', name: 'Снежинки', color: '#2F80ED', members: [] }];
// a round that moves on 'next' only in phase 'q' (ignores it in 'end'), records holds
const fake = {
  id: 'rx', title: 'X',
  init: () => ({ phase: 'q', i: 0, log: [] }),
  reduce: (rs, a) => {
    if (a.type === 'rx/next' && rs.phase === 'end') return { rs, score: [] };
    if (a.type === 'rx/next') return { rs: { ...rs, i: rs.i + 1, phase: rs.i >= 1 ? 'end' : 'q' }, score: [] };
    if (a.type.endsWith('/hold')) return { rs: { ...rs, log: [...rs.log, `hold:${a.on}`] }, score: [] };
    return { rs, score: [] };
  },
  publicPhone: () => null, publicHost: () => ({}), render() {}, done: () => false,
};
const Q = (id, extra = {}) => ({ id, for: 'old', type: 'text', lang: 'ru', q: `Вопрос ${id}`, options: ['a', 'b', 'c', 'd'], correct: 1, ...extra });
function game(rounds = { rx: fake, fin: F }, content = {}) {
  let now = 1000;
  const C = () => ({ now, rounds, content });
  let s = { ...S.initialState({ room: 'RF2', hostKey: 'k', secret: 'x'.repeat(22) }), teams: TEAMS, screen: 'lobby' };
  return {
    get s() { return s; }, set s(v) { s = v; },
    do(a) { now += 1000; s = S.reduce(s, a, C()); return s; },
    remote(action) { now += 1000; s = S.reduce(s, { type: 'phone/in', msg: { mid: `m${now}`, kind: 'host', key: 'k', payload: { action, seq: s.ctlSeq } } }, C()); return s; },
  };
}

test('lobby: «Живая картина», «Кино и мемы», «Длина волны» hidden like «Крокодил» (one flag each)', () => {
  assert.equal(SHOW_R3_OLD, false);
  assert.equal(SHOW_CROC, false);
  for (const id of ['r3c', 'r3t', 'r3k', 'r3w']) assert.ok(HIDDEN_ROUNDS.has(id), id);
  for (const id of ['r0', 'r1', 'r2', 'r4', 'r5', 'fin']) assert.ok(!HIDDEN_ROUNDS.has(id), id);
  assert.ok(!Object.keys(S.ROUND_CHAIN).some((k) => HIDDEN_ROUNDS.has(k) || HIDDEN_ROUNDS.has(S.ROUND_CHAIN[k])), 'no chain into a hidden round');
  // the remote cannot start a round at all
  const g = game();
  g.remote({ type: 'round/start', id: 'rx' });
  assert.equal(g.s.roundId, null);
  assert.equal(g.s.screen, 'lobby');
});

// ---- the player: fake YouTube wrapper with the same surface app.js uses
function fakeMusic(state = 'playing') {
  const calls = [];
  const m = {
    st: state, calls,
    isPlaying: () => m.st === 'playing',
    status: () => ({ state: m.st }),
    pause() { calls.push('pause'); if (m.st !== 'idle') m.st = 'paused'; },
    resume() { calls.push('resume'); m.st = 'playing'; },
    stop() { calls.push('stop'); m.st = 'idle'; },
  };
  return m;
}

test('player: song → P → S → P on the scoreboard → back: the song plays again', () => {
  const mu = fakeMusic('playing');
  const pm = createPauseMusic(() => mu);
  pm.pauseChange(true, false, 'round');            // P
  assert.equal(mu.st, 'paused');
  pm.screenChange('round', 'scores', true);        // S
  pm.pauseChange(false, false, 'scores');          // P on the scoreboard: unpause
  assert.equal(mu.st, 'paused', 'still paused under the scoreboard');
  pm.screenChange('scores', 'round', false);       // S back
  assert.equal(mu.st, 'playing');
  assert.equal(mu.calls.filter((c) => c === 'resume').length, 1);
});

test('player: the other orders still work (S → P → back → P; S → back; S → lobby stops)', () => {
  let mu = fakeMusic('playing'); let pm = createPauseMusic(() => mu);
  pm.screenChange('round', 'scores', false);
  pm.pauseChange(true, false, 'scores');
  pm.screenChange('scores', 'round', true);
  assert.equal(mu.st, 'paused', 'P pressed meanwhile: waits for P');
  pm.pauseChange(false, false, 'round');
  assert.equal(mu.st, 'playing');
  mu = fakeMusic('playing'); pm = createPauseMusic(() => mu);
  pm.screenChange('round', 'scores', false); pm.screenChange('scores', 'round', false);
  assert.equal(mu.st, 'playing');
  mu = fakeMusic('playing'); pm = createPauseMusic(() => mu);
  pm.pauseChange(true, false, 'round'); pm.screenChange('round', 'scores', true); pm.pauseChange(false, false, 'scores');
  pm.screenChange('scores', 'lobby', false);
  assert.equal(mu.st, 'idle');
  // the round moved while paused (new question): P off never resumes the old clip
  mu = fakeMusic('playing'); pm = createPauseMusic(() => mu);
  pm.pauseChange(true, false, 'round'); pm.roundDrives(); pm.pauseChange(false, true, 'round');
  assert.equal(mu.st, 'paused');
});

test('player: P while the clip is still loading (or buffering) pauses it too, and P resumes it', () => {
  for (const st of ['loading', 'stalled']) {
    const mu = fakeMusic(st);
    const pm = createPauseMusic(() => mu);
    pm.pauseChange(true, false, 'round');
    assert.deepEqual(mu.calls, ['pause'], st);
    pm.pauseChange(false, false, 'round');
    assert.deepEqual(mu.calls, ['pause', 'resume'], st);
    const m2 = fakeMusic(st); const p2 = createPauseMusic(() => m2);
    p2.screenChange('round', 'scores', false); p2.screenChange('scores', 'round', false);
    assert.deepEqual(m2.calls, ['pause', 'resume'], `${st}: the scoreboard resumes a loading clip too`);
  }
  // music.js canPause() (music-visual): used when the player has it
  const cp = { ...fakeMusic('idle'), canPause: () => true }; cp.calls = [];
  cp.pause = () => cp.calls.push('pause');
  createPauseMusic(() => cp).pauseChange(true, false, 'round');
  assert.deepEqual(cp.calls, ['pause'], 'canPause() true -> paused');
  const idle = fakeMusic('idle'); const pi = createPauseMusic(() => idle);
  pi.pauseChange(true, false, 'round'); pi.pauseChange(false, false, 'round');
  assert.deepEqual(idle.calls, [], 'nothing to pause');
});

test('manual point: tagged with the round only on its screen or the scoreboard over it, not the lobby scoreboard', () => {
  const g = game();
  g.do({ type: 'round/start', id: 'rx' });
  g.do({ type: 'score/add', team: 't1', pts: 1 });
  g.do({ type: 'screen/go', screen: 'scores' });
  g.do({ type: 'score/add', team: 't1', pts: 1 });
  g.do({ type: 'screen/back' });
  g.do({ type: 'screen/go', screen: 'lobby' });
  g.do({ type: 'screen/go', screen: 'scores' });               // S in the lobby
  g.do({ type: 'score/add', team: 't2', pts: 1 });
  g.do({ type: 'score/add', team: 't3', pts: 1 });             // also in the lobby itself (back)
  assert.deepEqual(g.s.scoreLog.map((e) => e.rid || null), ['rx', 'rx', null, null]);
  assert.deepEqual(S.manualFor(g.s, 'rx'), { t1: 2 });
});

test('B (<rid>/bed) does not lift the game pause; keyboard and remote alike', () => {
  const g = game({ r2: R2 }, { r2: { questions: [Q('q1'), Q('q2'), Q('q3')] } });
  g.do({ type: 'round/start', id: 'r2' });
  g.do({ type: 'r2/next' });
  g.do({ type: 'game/pause' });
  assert.equal(g.s.paused, true);
  g.do({ type: 'r2/bed' });
  assert.equal(g.s.paused, true, 'keyboard B');
  assert.ok(g.s.rounds.r2.hold > 0);
  assert.equal(g.s.rounds.r2.bed, 1, 'B still toggles the music');
  g.remote({ type: 'r2/bed' });
  assert.equal(g.s.paused, true, 'remote B');
  assert.equal(g.s.rounds.r2.bed, 2);
  g.do({ type: 'r2/next' });
  assert.equal(g.s.paused, false, 'a real step still un-pauses');
});

// final-fix2 3 replaces review-fix2 7: under the pause the first round press (keyboard or remote, one the round
// would take or not) only lifts the pause; it is acknowledged
test('paused: the first round press only lifts the pause (keyboard and remote, taken or ignored by the round)', () => {
  const g = game();
  g.do({ type: 'round/start', id: 'rx' });
  g.do({ type: 'rx/next' }); g.do({ type: 'rx/next' });
  assert.equal(g.s.rounds.rx.phase, 'end');
  for (const press of [(a) => g.do(a), (a) => g.remote(a)]) {
    g.do({ type: 'game/pause' });
    const log0 = g.s.rounds.rx.log.slice();
    const c0 = g.s.ctlSeq;
    press({ type: 'rx/next' });
    assert.equal(g.s.paused, false);
    assert.deepEqual(g.s.rounds.rx.log.slice(log0.length), ['hold:false'], 'only the hold release, no step');
    assert.ok(g.s.ctlSeq > c0, 'acknowledged: the remote unlocks');
  }
  g.do({ type: 'game/pause' });
  g.remote({ type: 'rx/zzz' });                                // a press the round knows nothing about: same
  assert.equal(g.s.paused, false);
});

test('«Итоги»: tied places open together (3 / 3 / 1 → last, then both winners); «победители» on the remote', () => {
  const teams = TEAMS.map(({ id, name, color }) => ({ id, name, color }));
  const ctx = (now) => ({ now, teams, scores: { t1: 3, t2: 3, t3: 1 } });
  let rs = F.init();
  rs = F.reduce(rs, { type: 'fin/next' }, ctx(1000)).rs;
  assert.equal(rs.shown, 1);
  const h = F.publicHost(rs, ctx(1000));
  assert.equal(h.nextPlace, 1);
  assert.equal(h.tied, true);
  assert.match(h.say, /победители/);
  assert.doesNotMatch(h.say, /победитель!/);
  rs = F.reduce(rs, { type: 'fin/next' }, ctx(2000)).rs;
  assert.equal(rs.shown, 3, 'both winners at once');
  assert.equal(rs.phase, 'done');
  assert.match(F.publicHost(rs, ctx(2000)).now, /Мандарины и Ёлки/);
  // a shared middle place: 5 / 3 / 3 / 1 → 1, 2 (both), 1
  const t4 = [...teams, { id: 't4', name: 'Олени', color: '#999' }];
  const c4 = (now) => ({ now, teams: t4, scores: { t1: 5, t2: 3, t3: 3, t4: 1 } });
  rs = F.init();
  const steps = [];
  for (let k = 1; k <= 4 && rs.phase !== 'done'; k++) {
    const say = F.publicHost(rs, c4(k * 1000)).say;
    rs = F.reduce(rs, { type: 'fin/next' }, c4(k * 1000)).rs;
    steps.push([rs.shown, say]);
  }
  assert.deepEqual(steps.map((x) => x[0]), [1, 3, 4]);
  assert.match(steps[1][1], /2-м месте — сразу несколько команд/);
  assert.match(steps[2][1], /победитель!/);
  // no ties: one team per Space, as before
  const c3 = (now) => ({ now, teams, scores: { t1: 2, t2: 4, t3: 0 } });
  rs = F.init();
  for (let k = 1; k <= 3; k++) rs = F.reduce(rs, { type: 'fin/next' }, c3(k * 1000)).rs;
  assert.equal(rs.phase, 'done');
});

// ---- r2 render under the hold: no new clip / background song (also after a reload while paused)
function fakeEl() {
  const win = { setInterval: () => 0, clearInterval() {}, setTimeout: () => 0 };
  const doc = { defaultView: win, getElementById: () => ({}), createElement: () => ({}), head: { appendChild() {} } };
  const el = {
    ownerDocument: doc, childElementCount: 0, firstElementChild: null,
    set innerHTML(h) {
      const attrs = {};
      el.childElementCount = 1;
      el.firstElementChild = {
        ownerDocument: doc, isConnected: true, getClientRects: () => [1],
        setAttribute: (k, v) => { attrs[k] = v; }, getAttribute: (k) => attrs[k] ?? null,
        querySelector: () => null, querySelectorAll: () => [], appendChild() {},
      };
    },
  };
  return el;
}
function r2game(content) {
  const g = { rs: R2.init(content), now: 1_000_000 };
  g.ctx = () => ({ now: g.now, teams: TEAMS, live: false });
  g.do = (a) => { g.rs = R2.reduce(g.rs, a, g.ctx()).rs; };
  return g;
}

test('r2 held: an audio clip and a background song do not start (reload under the pause too); they start on release', () => {
  const plays = [];
  const music = { play: (clip, o) => { plays.push([clip.yt, !!(o && o.muted)]); return Promise.resolve(); }, status: () => ({ state: 'loading' }), stop() {}, fadeOut: () => Promise.resolve() };
  const api = (g) => ({ now: () => g.now, music, dispatch() {} });
  // audio question
  const a = r2game({ questions: [Q('a1', { type: 'audio', clip: { yt: 'MAIN0000001', start: 5, dur: 10 } }), Q('t2')] });
  a.do({ type: 'r2/next' });
  assert.equal(R2.cur(a.rs).type, 'audio');
  a.do({ type: 'r2/hold', on: true });
  const el = fakeEl();                                         // a fresh page: reload while paused
  R2.render(el, a.rs, a.ctx(), api(a));
  assert.deepEqual(plays, [], 'no clip while held');
  a.now += 5000; a.do({ type: 'r2/hold', on: false });
  R2.render(el, a.rs, a.ctx(), api(a));
  assert.deepEqual(plays, [['MAIN0000001', false]], 'the clip starts after the release');
  // background song
  plays.length = 0;
  const b = r2game({ questions: [Q('b1', { bgm: { yt: 'BGM00000001' } }), Q('b2')] });
  b.do({ type: 'r2/next' });
  b.do({ type: 'r2/hold', on: true });
  const el2 = fakeEl();
  R2.render(el2, b.rs, b.ctx(), api(b));
  assert.deepEqual(plays, [], 'no background song while held');
  b.now += 5000; b.do({ type: 'r2/hold', on: false });
  R2.render(el2, b.rs, b.ctx(), api(b));
  assert.deepEqual(plays, [['BGM00000001', true]], 'the background song starts after the release');
});
