// fix-B 08.12 (review warning 12), through the real reducer js/core/state.js:
// Backspace (score/undo — since fix-A1 only manual points) and a round's own undo / toggles never remove the
// same points twice, and the rounds' own totals («Итоги раунда» r2, final table r5) match the game score.
import test from 'node:test';
import assert from 'node:assert/strict';
import { initialState, reduce, scores, roundContext } from '../js/core/state.js';
import * as r2 from '../js/rounds/r2-quiz.js';
import * as r4 from '../js/rounds/r4-bat.js';
import * as r5 from '../js/rounds/r5-final.js';

const TEAMS = [
  { id: 't1', name: 'Мандарины', color: '#FF8F00', members: [] },
  { id: 't2', name: 'Ёлки', color: '#2E9E4F', members: [] },
  { id: 't3', name: 'Снежинки', color: '#2F80ED', members: [] },
];
const Q = (id, correct) => ({ id, for: 'all', type: 'text', lang: 'ru', q: id, options: ['a', 'b', 'c', 'd'], correct });
const content = {
  r2: { questions: [Q('q1', 1), Q('q2', 2)] },
  r4: { questions: Array.from({ length: 10 }, (_, i) => ({ q: `Вопрос ${i + 1}?`, lang: 'ru' })) },
  r5: {
    questions: [
      { id: 'f1', topic: 'Т1', type: 'choice', q: 'В1', options: ['a', 'b', 'c', 'd'], correct: 0, maxBet: 3 },
      { id: 'f2', topic: 'Т2', type: 'choice', q: 'В2', options: ['a', 'b', 'c', 'd'], correct: 1, maxBet: 3 },
    ],
    tiebreak: [{ id: 'tb1', q: 'Число?', answer: 10 }],
  },
};
const ROUNDS = { r2, r4, r5 };

function game() {
  let now = 1_000_000;
  const ctx = () => ({ now: (now += 2000), rounds: ROUNDS, content });
  let s = initialState({ room: 'TESTRM', hostKey: 'k' });
  const g = {
    d: (a) => { s = reduce(s, a, ctx()); return s; },
    phone: (rid, team, kind, payload) => g.d({ type: 'phone/in', msg: { mid: `${team}${now}`, from: `dev-${team}`, team, kind, payload } }),
    get s() { return s; },
    ctx,
    src: (id) => { const o = {}; for (const e of s.scoreLog) if (e.src === id) o[e.team] = (o[e.team] || 0) + e.pts; return o; },
  };
  g.d({ type: 'teams/set', teams: TEAMS });
  return g;
}

test('r4: final awards, Backspace, then Z -> each point removed once; manual point handled by Backspace only', () => {
  const g = game();
  g.d({ type: 'score/add', team: 't1', pts: 1, note: 'вручную' });
  g.d({ type: 'round/start', id: 'r4' });
  g.d({ type: 'r4/next' });                                            // setup -> rules (2 seats per team)
  assert.equal(g.s.rounds.r4.phase, 'rules');
  g.d({ type: 'r4/lives1' });                                          // one life each (key 1)
  g.d({ type: 'r4/hold', on: true });                                  // host pause: ignored, nothing breaks
  g.d({ type: 'r4/next' });                                            // rules -> play
  assert.equal(g.s.rounds.r4.phase, 'play');
  for (const seat of [1, 2, 3, 4, 5]) g.d({ type: 'r4/out', seat });  // 6 (t3) +3, 5 (t2) +2, 4 (t1) +1
  assert.equal(g.s.rounds.r4.phase, 'final');
  assert.deepEqual(scores(g.s), { t1: 2, t2: 2, t3: 3 });
  g.d({ type: 'score/undo' });                                         // Backspace: the manual +1
  assert.deepEqual(scores(g.s), { t1: 1, t2: 2, t3: 3 });
  assert.deepEqual(g.src('r4'), { t1: 1, t2: 2, t3: 3 }, 'Backspace does not touch round points');
  g.d({ type: 'score/undo' });                                         // nothing manual left: no change
  assert.deepEqual(scores(g.s), { t1: 1, t2: 2, t3: 3 });
  g.d({ type: 'r4/undo' });                                            // Z: back to play, awards taken back
  assert.equal(g.s.rounds.r4.phase, 'play');
  assert.deepEqual(scores(g.s), { t1: 0, t2: 0, t3: 0 }, 'nothing removed twice');
  g.d({ type: 'r4/out', seat: 6 });                                    // finish again: 5 (t2) +3, 6 (t3) +2, 4 (t1) +1
  assert.deepEqual(scores(g.s), { t1: 1, t2: 3, t3: 2 });
});

test('r2: «Итоги раунда» (rs.pts) match the game score of r2 after Backspace', () => {
  const g = game();
  g.d({ type: 'round/start', id: 'r2' });
  g.d({ type: 'r2/next' });
  for (const [t, c] of [['t1', 1], ['t2', 0], ['t3', 1]]) g.phone('r2', t, 'answer', { qid: 'q1', value: c });
  assert.equal(g.s.rounds.r2.phase, 'reveal');
  g.d({ type: 'score/add', team: 't2', pts: 1, note: 'вручную' });
  g.d({ type: 'score/undo' });
  g.d({ type: 'score/undo' });                                         // a second Backspace: no manual entry left
  assert.deepEqual(g.s.rounds.r2.pts, g.src('r2'));
  assert.deepEqual(scores(g.s), { t1: 3, t2: 0, t3: 2 });
});

test('r5: final table (ctx.scores) follows the game score after Backspace', () => {
  const g = game();
  g.d({ type: 'score/add', team: 't1', pts: 5, note: 'вручную' });
  g.d({ type: 'round/start', id: 'r5' });
  for (let i = 0; i < 2; i++) {
    g.d({ type: 'r5/next' });                                          // topic
    g.d({ type: 'r5/next' });                                          // question
    const qid = g.s.rounds.r5.qs[g.s.rounds.r5.i].id;
    for (const t of ['t1', 't2', 't3']) g.phone('r5', t, 'answer', { qid, value: t === 't2' ? 0 : 1 });
    assert.equal(g.s.rounds.r5.phase, 'reveal');
  }
  g.d({ type: 'score/undo' });                                         // the manual +5 goes
  const table = r5.standings(g.s.rounds.r5, roundContext(g.s, g.ctx()));
  const tot = scores(g.s);
  for (const row of table) assert.equal(row.score, tot[row.team], row.team);
});
