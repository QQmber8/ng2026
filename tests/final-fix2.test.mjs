// final-fix2 08.12 (CONTRACT «CHANGES 08.12 final-fix2»): «Итоги» reopened after new points, r4 winner screen vs the
// habitual Space, the first round press under the pause only lifts it, «Напой» Enter just after the 30 s, hidden
// round 3 in an old save, r1 thaw after a Space before away:false, auction «Кто знает?» vs the «стоп» Space,
// «сменить команду» hidden during a «Напой» turn. All through the real reducer and the real content.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as S from '../js/core/state.js';
import { ROUND_MAP } from '../js/rounds/index.js';
import * as R1 from '../js/rounds/r1-music2.js';
import * as R4 from '../js/rounds/r4-bat.js';
import * as R3K from '../js/rounds/r3k-kino.js';
import { dropHiddenRound, keyHints } from '../js/host/screens.js';

const J = (f) => JSON.parse(readFileSync(new URL(`../content/${f}.json`, import.meta.url), 'utf8'));
const content = { r1: J('music2'), r2: J('quiz'), r4: J('bat'), r5: J('final'), r3k: J('kino') };
const ROUNDS = { ...ROUND_MAP, r3k: R3K };
const TEAMS = [['t1', 'Мандарины', '#FF8F00'], ['t2', 'Ёлки', '#2E9E4F'], ['t3', 'Снежинки', '#2F80ED'], ['t4', 'Звёзды', '#9B51E0']];
const mkTeams = (n) => TEAMS.slice(0, n).map(([id, name, color]) => ({ id, name, color, members: [] }));

globalThis.document = { body: { style: { setProperty() {} } } };
globalThis.window = { addEventListener() {}, confirm: () => true };
const fakeEl = () => ({ innerHTML: '', addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; } });
const { createCaptain, teamSwitchOpen } = await import('../js/phone/captain.js');
const { createRemote } = await import('../js/phone/remote.js');

function game(n = 3) {
  let now = 1_000_000;
  const C = () => ({ now, rounds: ROUNDS, content });
  let s = { ...S.initialState({ room: 'FF2', hostKey: 'k', secret: 'x'.repeat(22) }), teams: mkTeams(n), screen: 'lobby' };
  const g = {
    get s() { return s; }, set s(v) { s = v; }, get now() { return now; },
    wait(ms) { now += ms; return g; },
    do(a, dt = 1000) { now += dt; s = S.reduce(s, a, C()); return s; },
    remote(action, dt = 1000) { now += dt; s = S.reduce(s, { type: 'phone/in', msg: { mid: `m${now}`, kind: 'host', key: 'k', payload: { action, seq: s.ctlSeq } } }, C()); return s; },
    view() { return S.publicView(s, C()); },
    rs(id) { return s.rounds[id || s.roundId]; },
    // jump r1 to the rules screen of a block (like tools/e2e.sh section 7)
    toBlock(mode) {
      const rs = g.rs('r1');
      const b = rs.blocks.findIndex((x) => x.mode === mode);
      s = { ...s, rounds: { ...s.rounds, r1: { ...rs, phase: 'card', i: rs.blocks[b].from, b, at: 0, phaseAt: 0, pracDone: true, bpracDone: true } } };
    },
  };
  return g;
}

test('1 «Итоги»: points after an earlier reveal -> opening the card again starts a new reveal with the new order (phones too)', () => {
  const g = game(3);
  g.do({ type: 'score/add', team: 't1', pts: 5 }); g.do({ type: 'score/add', team: 't2', pts: 3 }); g.do({ type: 'score/add', team: 't3', pts: 1 });
  g.do({ type: 'round/start', id: 'fin' });
  for (let k = 0; k < 3; k++) g.do({ type: 'fin/next' });
  assert.equal(g.rs().phase, 'done');
  assert.equal(g.view().hostRemote.now, 'Победа — Мандарины');
  g.do({ type: 'fin/next' }, 2000);
  assert.equal(g.s.screen, 'lobby');
  g.do({ type: 'score/add', team: 't3', pts: 10 });
  g.do({ type: 'round/start', id: 'fin' });
  assert.deepEqual([g.rs().phase, g.rs().shown, g.rs().rows], ['reveal', 0, null], 'a fresh reveal');
  assert.equal(g.view().phones.t3.view, 'wait', 'phones wait for the new reveal');
  assert.equal(g.view().scoresHidden, true);
  for (let k = 0; k < 3; k++) g.do({ type: 'fin/next' });
  assert.deepEqual(g.rs().rows.map((r) => [r.team, r.score]), [['t3', 11], ['t1', 5], ['t2', 3]]);
  assert.equal(g.view().hostRemote.now, 'Победа — Снежинки');
  assert.match(g.view().phones.t3.text, /Вы победили/);
  // the scoreboard over «Итоги» and back keeps the reveal where it was
  g.do({ type: 'screen/go', screen: 'scores' }); g.do({ type: 'screen/back' });
  assert.equal(g.rs().phase, 'done');
});

function r4ToLastX() {
  const g = game(3);
  g.do({ type: 'round/start', id: 'r4' });
  for (const t of ['t1', 't2', 't3']) g.do({ type: 'r4/count', team: t, n: 1 });
  g.do({ type: 'r4/next' }); g.do({ type: 'r4/lives1' }); g.do({ type: 'r4/next' });
  g.do({ type: 'r4/out' }); g.do({ type: 'r4/next' }, 5000);
  g.do({ type: 'r4/out' }, 3000);                                 // the last life: the winner screen
  assert.equal(g.rs().phase, 'final');
  return g;
}

test('2 r4: X (last life) then the habitual Space after 0.4 s / 2 s stays on the winner screen; after 3 s Space -> lobby', () => {
  const g = r4ToLastX();
  const sc = S.scores(g.s);
  g.do({ type: 'r4/next' }, 400);
  assert.deepEqual([g.s.screen, g.rs().phase], ['round', 'final'], 'Space 0.4 s after X');
  g.do({ type: 'r4/next' }, 1600);
  assert.deepEqual([g.s.screen, g.rs().phase], ['round', 'final'], 'Space 2 s after X');
  assert.deepEqual(S.scores(g.s), sc, 'no points from the absorbed presses');
  g.do({ type: 'r4/next' }, 1100);                                // 3.1 s after X
  assert.equal(g.s.screen, 'lobby');
  // an old save in 'final' without `at`: Space leaves at once, as before
  const h = r4ToLastX();
  h.s = { ...h.s, rounds: { ...h.s.rounds, r4: { ...h.rs(), at: null } } };
  h.do({ type: 'r4/next' }, 400);
  assert.equal(h.s.screen, 'lobby');
  assert.equal(R4.FINAL_GUARD_MS, 3000);
});

test('3 pause: the first Space / Enter / remote «Дальше» only lifts it; the open step stays; the next press moves', () => {
  const g = game(3);
  g.do({ type: 'round/start', id: 'r1' });
  g.toBlock('chorus');
  g.do({ type: 'r1/next' });                                      // rules -> the first song plays
  const ph = g.rs().phase;
  const i = g.rs().i;
  assert.ok(['play', 'practice'].includes(ph), ph);
  for (const press of [(a) => g.do(a), (a) => g.remote(a), (a) => g.do(a)]) {
    for (const type of ['r1/next', 'r1/right', 'r1/wrong', 'r1/d2']) {
      g.do({ type: 'game/pause', on: true });
      assert.equal(g.s.paused, true);
      assert.ok(g.rs().away != null, 'frozen');
      const c0 = g.s.ctlSeq;
      press({ type });
      assert.equal(g.s.paused, false, `${type} lifts the pause`);
      assert.equal(g.rs().away, null, 'thawed');
      assert.deepEqual([g.rs().phase, g.rs().i], [ph, i], `${type} under the pause: no step`);
      assert.ok(g.s.ctlSeq > c0, 'acknowledged (the remote unlocks, older presses are stale)');
    }
  }
  // a double Space: the second one within RESUME_GUARD_MS is the same reflex
  g.do({ type: 'game/pause', on: true });
  const hints = keyHints({ state: g.s, rounds: ROUNDS });
  assert.equal(hints[0], 'P / Пробел / Enter — продолжить', 'key strip under the pause');
  assert.ok(!hints.some((h) => /^(Пробел|Enter|N|X|1–4) — /.test(h)), `no round hints under the pause: ${hints}`);
  g.do({ type: 'r1/next' });
  g.do({ type: 'r1/next' }, 300);
  assert.deepEqual([g.rs().phase, g.rs().i], [ph, i], 'second Space 0.3 s after the resume');
  g.do({ type: 'r1/next' }, 2000);
  assert.notEqual(g.rs().phase + g.rs().i, ph + i, 'a later Space moves');
  // B is no round command: it never lifts the pause (review-fix2 5)
  g.do({ type: 'game/pause', on: true });
  g.do({ type: 'r1/bed' });
  assert.equal(g.s.paused, true);
  // a stale remote press (seq older than the last control action) changes nothing
  const s0 = g.s;
  g.s = S.reduce(g.s, { type: 'phone/in', msg: { mid: 'old', kind: 'host', key: 'k', payload: { action: { type: 'r1/next' }, seq: 0 } } }, { now: g.now + 5000, rounds: ROUNDS, content });
  assert.equal(g.s, s0);
});

test('3 remote: under the pause the big button is «▶ Продолжить игру» (game/pause off) with the rule; no second pause button', () => {
  const g = game(3);
  g.do({ type: 'round/start', id: 'r1' });
  g.do({ type: 'game/pause', on: true });
  const els = { barL: fakeEl(), barR: fakeEl(), main: fakeEl(), foot: fakeEl() };
  let s = { ...g.view(), boot: 1 };
  const r = createRemote({ room: 'FF2', hostKey: 'k', els, send() {}, getState: () => s, info: () => ({}) });
  r.render();
  let h = els.main.innerHTML;
  assert.match(h, /▶ Продолжить игру/);
  assert.match(h, /Первое нажатие любой кнопки раунда только снимает паузу/);
  assert.doesNotMatch(h, /⏸ Пауза игры/);
  assert.equal((h.match(/Продолжить игру/g) || []).length, 1, 'one resume button');
  g.do({ type: 'game/pause', on: false });
  s = { ...g.view(), boot: 1 };
  r.render();
  h = els.main.innerHTML;
  assert.match(h, /⏸ Пауза игры/);
  assert.doesNotMatch(h, /Первое нажатие/);
});

function humGo(n = 3) {
  const g = game(n);
  g.do({ type: 'round/start', id: 'r1' });
  g.toBlock('hum');
  g.do({ type: 'r1/next' });                                      // rules -> hum
  assert.equal(g.rs().phase, 'hum');
  g.do({ type: 'r1/next' });                                      // ready -> 30 s
  assert.equal(g.rs().phase, 'humGo');
  return g;
}

test('5 «Напой»: Enter right after the 30 s ran out = the own team guessed (+2); N / digits as before', () => {
  for (const dt of [300, 1000]) {
    const g = humGo();
    const team = g.view().hostRemote.humTeam;
    g.wait(R1.HUM_MS + 100);
    g.do({ type: 'r1/tick' }, 0);
    assert.deepEqual([g.rs().phase, g.rs().verdict], ['humSteal', 'time']);
    const sc = S.scores(g.s)[team];
    g.do({ type: 'r1/right' }, dt);
    assert.deepEqual([g.rs().phase, g.rs().verdict], ['reveal', 'right'], `Enter ${dt} ms after the time`);
    assert.equal(S.scores(g.s)[team], sc + R1.HUM_PTS);
  }
  // a digit of another team still steals (+1); Enter after N (verdict 'wrong') still does nothing
  const g = humGo();
  const team = g.view().hostRemote.humTeam;
  const other = ['t1', 't2', 't3'].find((t) => t !== team);
  g.wait(R1.HUM_MS + 100); g.do({ type: 'r1/tick' }, 0);
  g.do({ type: `r1/d${Number(other.slice(1))}` });
  assert.deepEqual([g.rs().phase, g.rs().verdict, S.scores(g.s)[other]], ['reveal', 'steal', R1.STEAL_PTS]);
  const w = humGo();
  w.do({ type: 'r1/wrong' });
  w.do({ type: 'r1/right' });
  assert.deepEqual([w.rs().phase, w.rs().verdict], ['humSteal', 'wrong']);
});

test('6 an old save with a hidden round 3 left in the lobby: begin forgets it as the current round; S + ticks touch nothing', () => {
  const g = game(3);
  g.do({ type: 'round/start', id: 'r3k' });
  g.do({ type: 'r3k/next' }); g.do({ type: 'r3k/next' }, 3000);
  g.do({ type: 'screen/go', screen: 'lobby' });
  const rs0 = g.rs('r3k');
  g.s = dropHiddenRound(g.s);                                     // what app.js begin does with the saved game
  assert.deepEqual([g.s.roundId, g.s.screen], [null, 'lobby']);
  g.wait(3_600_000);
  g.do({ type: 'screen/go', screen: 'scores' });
  for (let k = 0; k < 8; k++) g.do({ type: 'r3k/tick' }, 250);   // the shell would not even send them (no roundId)
  assert.equal(g.s.rounds.r3k, rs0, 'the hidden round never moves');
  assert.equal(g.s.scoreLog.length, 0);
  // saved on its round screen: lobby, no current round; a visible round is left alone
  const h = game(3);
  h.do({ type: 'round/start', id: 'r3k' });
  assert.deepEqual([dropHiddenRound(h.s).roundId, dropHiddenRound(h.s).screen], [null, 'lobby']);
  h.do({ type: 'round/start', id: 'r1' });
  assert.equal(dropHiddenRound(h.s), h.s);
});

test('7 r1: Space on the round before render reports away:false keeps the fresh 30 s (no scoreboard time added)', () => {
  const g = game(3);
  g.do({ type: 'round/start', id: 'r1' });
  g.toBlock('hum');
  g.do({ type: 'r1/next' });                                      // hum (the 30 s not started)
  g.do({ type: 'screen/go', screen: 'scores' });
  g.do({ type: 'r1/tick', away: true }, 150);
  g.wait(60000);
  g.do({ type: 'screen/back' });
  g.do({ type: 'r1/next' }, 100);                                 // Space before the render's away:false
  assert.equal(g.rs().phase, 'humGo');
  const left = g.rs().deadline - g.now;
  g.do({ type: 'r1/tick', away: false }, 50);
  assert.equal(g.rs().away, null);
  assert.equal(g.rs().deadline - g.now, left - 50, 'only the real 50 ms passed');
  assert.ok(g.rs().deadline - g.now <= R1.HUM_MS);
  // a 30 s that began before the scoreboard still moves by the time away
  const h = humGo();
  const before = h.rs().deadline - h.now;
  h.do({ type: 'screen/go', screen: 'scores' });
  h.do({ type: 'r1/tick', away: true }, 0);
  h.wait(60000);
  h.do({ type: 'screen/back' });
  h.do({ type: 'r1/tick', away: false }, 0);
  assert.equal(h.rs().deadline - h.now, before - 1000, 'frozen for the whole scoreboard (1 s before it ran)');
});

function auPlay() {
  const g = game(3);
  g.do({ type: 'round/start', id: 'r1' });
  g.toBlock('auction');
  g.do({ type: 'r1/next' });                                      // rules -> bids open
  assert.equal(g.rs().phase, 'bid');
  g.do({ type: 'r1/next' }, R1.EARLY_MS + 100);                   // nobody bid -> everybody hears OPEN_SECS
  assert.deepEqual([g.rs().phase, g.rs().winner], ['bids', null]);
  g.do({ type: 'r1/next' });
  assert.equal(g.rs().phase, 'auPlay');
  return g;
}

test('8 auction: the «стоп» Space right after the music ended by itself (or a double «стоп») never skips «Кто знает?»', () => {
  const g = auPlay();
  g.do({ type: 'r1/stopped', tok: R1.runTok(g.rs()) }, R1.OPEN_SECS * 1000);   // the music ended by itself
  assert.equal(g.rs().phase, 'auSteal');
  g.do({ type: 'r1/next' }, 300);
  assert.equal(g.rs().phase, 'auSteal', 'Space 0.3 s after the natural end');
  g.do({ type: 'r1/next' }, 900);
  assert.equal(g.rs().phase, 'auSteal', 'Space 1.2 s after');
  g.do({ type: 'r1/next' }, 400);
  assert.equal(g.rs().phase, 'reveal', 'Space after AU_STEAL_GUARD_MS: the answer');
  const h = auPlay();
  h.do({ type: 'r1/next' }, 2000);                                // «стоп»
  assert.equal(h.rs().phase, 'auSteal');
  h.do({ type: 'r1/next' }, 250);                                 // double press
  assert.equal(h.rs().phase, 'auSteal');
  h.do({ type: 'r1/d2' }, 100);                                   // a digit (who shouted first) is never held back
  assert.equal(S.scores(h.s).t2, R1.STEAL_PTS);
});

test('9 captain: «сменить команду» hidden during a «Напой» turn (rules, hum, 30 s, steal); back on the reveal', () => {
  const store = new Map([['ng26.team.FF2', 't2']]);
  globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  const g = game(3);
  g.do({ type: 'round/start', id: 'r1' });
  const els = { barL: fakeEl(), main: fakeEl(), foot: fakeEl() };
  let s = { ...g.view(), boot: 1 };
  const cap = createCaptain({ room: 'FF2', els, send() {}, getState: () => s, info: () => ({}) });
  const foot = () => { s = { ...g.view(), boot: 1 }; cap.render(); return els.foot.innerHTML; };
  try {
    assert.match(foot(), /сменить команду/, 'r1 intro');
    g.toBlock('hum');
    assert.doesNotMatch(foot(), /сменить команду/, 'hum rules screen');
    g.do({ type: 'r1/next' });
    assert.doesNotMatch(foot(), /сменить команду/, 'hum');
    g.do({ type: 'r1/next' });
    assert.doesNotMatch(foot(), /сменить команду/, 'humGo');
    g.do({ type: 'r1/wrong' });
    assert.equal(g.rs().phase, 'humSteal');
    assert.doesNotMatch(foot(), /сменить команду/, 'humSteal');
    g.do({ type: 'r1/next' });
    assert.equal(g.rs().phase, 'reveal');
    assert.match(foot(), /сменить команду/, 'reveal: the song is out');
    assert.equal(teamSwitchOpen(null), true);
    assert.equal(teamSwitchOpen({ roundId: 'r2', hostRemote: { view: 'quiz', phase: 'hum', mode: 'hum' } }), true);
  } finally {
    delete globalThis.localStorage;
  }
});

test('final-fix3: a double tap on the remote «▶ Продолжить игру» (game/pause off, then «Дальше» in place) does not step', () => {
  const g = game(3);
  g.do({ type: 'round/start', id: 'r1' });
  g.toBlock('chorus');
  g.do({ type: 'r1/next' });
  const ph = g.rs().phase; const i = g.rs().i;
  g.do({ type: 'game/pause', on: true });
  g.remote({ type: 'game/pause', on: false });
  assert.equal(g.s.paused, false);
  assert.equal(g.s.resumeAt, g.now, 'unpausing on the round screen arms the 0.7 s guard (r1 also has its own step guard)');
  g.remote({ type: 'r1/next' }, 300);
  assert.deepEqual([g.rs().phase, g.rs().i], [ph, i], 'the second tap 0.3 s later is the same reflex');
  g.remote({ type: 'r1/next' }, 2000);
  assert.notEqual(g.rs().phase + g.rs().i, ph + i, 'a later «Дальше» moves');
  // unpausing on the scoreboard does not arm the guard (the round is not on the TV)
  g.do({ type: 'game/pause', on: true });
  g.do({ type: 'screen/go', screen: 'scores' });
  const before = g.s.resumeAt;
  g.do({ type: 'game/pause', on: false });
  assert.equal(g.s.paused, false);
  assert.equal(g.s.resumeAt, before, 'no guard armed from the scoreboard');
});
