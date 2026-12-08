// flow-A 08.12 (state.js): screen/back, game/pause + '<rid>/hold' to the current round, auto-unpause on a round
// command, «Итоги» (js/host/finale.js) through the real reducer, Space on a finished round -> lobby.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../js/core/state.js';
import * as F from '../js/host/finale.js';

const TEAMS = [{ id: 't1', name: 'Мандарины', color: '#FF8F00', members: [] }, { id: 't2', name: 'Ёлки', color: '#2E9E4F', members: [] }, { id: 't3', name: 'Снежинки', color: '#2F80ED', members: [] }];
// a round that records every action it gets (holds included) and moves on 'next'
const fake = {
  id: 'rx', title: 'X',
  init: () => ({ phase: 'q', i: 0, log: [] }),
  reduce: (rs, a) => ({ rs: { ...rs, log: [...rs.log, a.type.endsWith('/hold') ? `hold:${a.on}` : a.type.slice(3)], i: a.type === 'rx/next' ? rs.i + 1 : rs.i }, score: [] }),
  publicPhone: () => null, publicHost: (rs) => ({ i: rs.i }), render() {}, done: () => false,
};
function game() {
  let now = 1000;
  const C = () => ({ now, rounds: { rx: fake, fin: F }, content: {} });
  let s = { ...S.initialState({ room: 'FLOWA', hostKey: 'k', secret: 'x'.repeat(22) }), teams: TEAMS, screen: 'lobby' };
  return {
    get s() { return s; }, set s(v) { s = v; },
    do(a) { now += 1000; s = S.reduce(s, a, C()); return s; },
    remote(action) { now += 1000; s = S.reduce(s, { type: 'phone/in', msg: { mid: `m${now}`, kind: 'host', key: 'k', payload: { action, seq: s.seq } } }, C()); return s; },
    log() { return s.rounds.rx ? s.rounds.rx.log : []; },
  };
}

test('screen/back: the scoreboard returns to where it was opened (lobby stays lobby; round -> round); remote too', () => {
  const g = game();
  g.do({ type: 'round/start', id: 'rx' });
  g.do({ type: 'screen/go', screen: 'lobby' });                 // Esc
  g.remote({ type: 'screen/go', screen: 'scores' });            // remote «Счёт» from the lobby
  assert.equal(g.s.screen, 'scores');
  assert.equal(S.publicView(g.s, { now: 1, rounds: { rx: fake } }).back, 'lobby');
  g.remote({ type: 'screen/back' });
  assert.equal(g.s.screen, 'lobby', 'never the round end screen');
  g.do({ type: 'round/start', id: 'rx' });
  g.do({ type: 'screen/go', screen: 'scores' });
  g.do({ type: 'screen/back' });
  assert.equal(g.s.screen, 'round');
  const s0 = g.s;
  g.do({ type: 'screen/back' });
  assert.equal(g.s, s0, 'back off the scoreboard changes nothing');
  g.remote({ type: 'screen/go', screen: 'lobby' });             // remote «В лобби»
  assert.equal(g.s.screen, 'lobby');
});

test('hold: scoreboard / lobby / P each send <rid>/hold once; released only when every reason is off', () => {
  const g = game();
  g.do({ type: 'round/start', id: 'rx' });
  g.do({ type: 'screen/go', screen: 'scores' });
  assert.deepEqual(g.log(), ['hold:true']);
  g.do({ type: 'game/pause' });                                  // P on the scoreboard
  assert.equal(g.s.paused, true);
  g.do({ type: 'screen/back' });
  assert.deepEqual(g.log(), ['hold:true'], 'still paused: no release');
  g.do({ type: 'game/pause' });
  assert.deepEqual(g.log(), ['hold:true', 'hold:false']);
  g.remote({ type: 'game/pause', on: true });                    // remote «Пауза игры»
  assert.deepEqual(g.log().slice(-1), ['hold:true']);
  g.do({ type: 'rx/next' });                                     // final-fix2 3: the first round command only lifts the pause
  assert.deepEqual(g.log().slice(-1), ['hold:false']);
  assert.equal(g.s.paused, false);
  g.do({ type: 'rx/next' });                                     // the next one moves
  assert.deepEqual(g.log().slice(-1), ['next']);
  g.do({ type: 'game/pause' });
  g.do({ type: 'screen/go', screen: 'lobby' });                  // leaving to the lobby ends the pause, the hold stays
  assert.equal(g.s.paused, false);
  assert.deepEqual(g.log().slice(-1), ['hold:true']);
  g.do({ type: 'round/start', id: 'rx' });
  assert.deepEqual(g.log().slice(-1), ['hold:false']);
  g.do({ type: 'screen/go', screen: 'lobby' });
  const n = g.log().length;
  g.do({ type: 'game/pause' });
  assert.ok(!g.s.paused, 'no pause in the lobby');
  assert.equal(g.log().length, n);
  g.remote({ type: 'rx/hold', on: false });                      // the remote can never release a hold
  assert.equal(g.log().length, n);
});

test('«Итоги»: last place first, totals hidden for phones until the winner, Space on the end -> lobby', () => {
  const g = game();
  g.do({ type: 'score/add', team: 't2', pts: 4 });
  g.do({ type: 'score/add', team: 't1', pts: 2 });
  g.do({ type: 'round/start', id: 'fin' });
  const C = { now: 1, rounds: { rx: fake, fin: F } };
  assert.equal(S.publicView(g.s, C).scoresHidden, true);
  assert.deepEqual(S.publicView(g.s, C).hostRemote.rows, []);
  g.do({ type: 'fin/next' });
  assert.deepEqual(g.s.rounds.fin.rows.map((r) => [r.team, r.place]), [['t2', 1], ['t1', 2], ['t3', 3]]);
  assert.deepEqual(S.publicView(g.s, C).hostRemote.rows.map((r) => r.team), ['t3']);
  g.do({ type: 'fin/next' });
  g.do({ type: 'fin/next' });
  assert.equal(g.s.rounds.fin.phase, 'done');
  assert.equal(S.publicView(g.s, C).scoresHidden, false);
  assert.equal(S.publicView(g.s, C).phones.t2.tone, 'good');
  assert.deepEqual(S.scores(g.s), { t1: 2, t2: 4, t3: 0 }, 'no points from the finale');
  g.do({ type: 'fin/next' });
  assert.equal(g.s.screen, 'lobby');
});

test('game/pause: not on a scoreboard opened from the lobby (nothing to pause there); fine over the round', () => {
  const g = game();
  g.do({ type: 'round/start', id: 'rx' });
  g.do({ type: 'screen/go', screen: 'lobby' });
  g.remote({ type: 'screen/go', screen: 'scores' });
  g.remote({ type: 'game/pause' });
  assert.equal(g.s.paused, false, 'scoreboard over the lobby: no pause');
  g.do({ type: 'screen/back' });
  g.do({ type: 'round/start', id: 'rx' });
  g.do({ type: 'screen/go', screen: 'scores' });
  g.do({ type: 'game/pause' });
  assert.equal(g.s.paused, true, 'scoreboard over the round: pause works');
});
