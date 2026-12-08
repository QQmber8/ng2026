import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as r4 from '../js/rounds/r4-bat.js';

const teams3 = [
  { id: 't1', name: 'Мандарины', color: '#FF8F00' },
  { id: 't2', name: 'Ёлки', color: '#2E9E4F' },
  { id: 't3', name: 'Снежинки', color: '#2F80ED' },
];
const content = { questions: Array.from({ length: 30 }, (_, i) => ({ q: `Вопрос номер ${i + 1}?`, lang: i % 3 ? 'ru' : 'kz' })) };

function deepFreeze(o) { if (o && typeof o === 'object') { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); } return o; }
const ctx = (now = 1000, teams = teams3) => ({ now, teams, live: false });
const go = (rs, type, extra = {}, c = ctx()) => r4.reduce(deepFreeze(rs), { type, ...extra }, c);

function started(teams = teams3, counts = {}) {
  let rs = r4.init(content);
  for (const [team, n] of Object.entries(counts)) rs = go(rs, 'r4/count', { team, n }, ctx(1, teams)).rs;
  return go(rs, 'r4/next', {}, ctx(777, teams)).rs;
}

test('module exports follow the contract', () => {
  assert.equal(r4.id, 'r4');
  assert.equal(r4.title, 'Только неправильные ответы');
  assert.equal(r4.usesPhones, false);
  for (const f of ['init', 'reduce', 'publicPhone', 'publicHost', 'render', 'done']) assert.equal(typeof r4[f], 'function', f);
  assert.equal(r4.keys[' '], 'r4/next');
});

test('init: setup phase, question order is a seeded permutation', () => {
  const a = r4.init(content), b = r4.init(content);
  assert.equal(a.phase, 'setup');
  assert.deepEqual(a.order, b.order, 'same content -> same order');
  assert.deepEqual([...a.order].sort((x, y) => x - y), [...Array(30).keys()]);
  assert.notDeepEqual(r4.init(content, 1).order, r4.init(content, 2).order);
  assert.equal(r4.init({ questions: [{ q: '  ' }, null, { q: 'ok' }] }).questions.length, 1);
});

test('setup: 2 seats per team by default, order alternates teams, +/- per team', () => {
  let rs = r4.init(content);
  assert.deepEqual(r4.seatsView(rs, ctx()).map(s => s.team), ['t1', 't2', 't3', 't1', 't2', 't3']);
  rs = go(rs, 'r4/count', { team: 't1', delta: 1 }).rs;
  rs = go(rs, 'r4/count', { team: 't2', delta: -1 }).rs;
  assert.deepEqual(r4.seatsView(rs, ctx()).map(s => s.team), ['t1', 't2', 't3', 't1', 't3', 't1']);
  assert.deepEqual(r4.seatsView(rs, ctx()).map(s => s.seat), [1, 2, 3, 4, 5, 6]);
  assert.equal(go(rs, 'r4/count', { team: 't9', delta: 1 }).rs, rs, 'unknown team');
  rs = go(rs, 'r4/count', { team: 't3', n: 99 }).rs;
  assert.equal(r4.seatCount(rs, 't3'), r4.MAX_SEATS, 'clamped');
  rs = go(rs, 'r4/count', { team: 't3', n: -5 }).rs;
  assert.equal(r4.seatCount(rs, 't3'), 0);
});

test('start needs at least 2 seats', () => {
  let rs = r4.init(content);
  for (const t of ['t1', 't2', 't3']) rs = go(rs, 'r4/count', { team: t, n: 0 }).rs;
  rs = go(rs, 'r4/count', { team: 't2', n: 1 }).rs;
  assert.equal(go(rs, 'r4/next').rs, rs);
  rs = go(rs, 'r4/count', { team: 't3', n: 1 }).rs;
  const s = go(rs, 'r4/next').rs;
  assert.equal(s.phase, 'play');
  assert.deepEqual(s.seats, [{ seat: 1, team: 't2' }, { seat: 2, team: 't3' }]);
  assert.equal(s.turn, 1);
});

test('next: question advances, turn goes to the next remaining seat, wraps around', () => {
  let rs = started();
  assert.equal(rs.turn, 1); assert.equal(rs.qi, 0);
  rs = go(rs, 'r4/next').rs;
  assert.equal(rs.turn, 2); assert.equal(rs.qi, 1);
  rs = go(rs, 'r4/out', { seat: 3 }).rs;      // seat 3 out (not current)
  assert.equal(rs.turn, 2, 'out of another seat does not move the turn');
  rs = go(rs, 'r4/next').rs;
  assert.equal(rs.turn, 4, 'skips the eliminated seat 3');
  rs = go(rs, 'r4/next').rs; rs = go(rs, 'r4/next').rs;
  assert.equal(rs.turn, 6);
  rs = go(rs, 'r4/next').rs;
  assert.equal(rs.turn, 1, 'wraps');
});

test('out defaults to the current seat and does not advance; next then moves on', () => {
  let rs = started();
  rs = go(rs, 'r4/next').rs;                  // turn 2
  const before = rs.qi;
  rs = go(rs, 'r4/out').rs;
  assert.deepEqual(rs.outs, [2]);
  assert.equal(rs.turn, 2); assert.equal(rs.qi, before);
  assert.equal(go(rs, 'r4/out').rs, rs, 'already out -> ignored');
  assert.equal(go(rs, 'r4/out', { seat: 99 }).rs, rs, 'unknown seat -> ignored');
  rs = go(rs, 'r4/next').rs;
  assert.equal(rs.turn, 3);
  const h = r4.publicHost(rs, ctx());
  assert.equal(h.seats.find(s => s.seat === 2).out, true);
});

test('no repeated questions across the whole list (shuffled)', () => {
  let rs = started();
  const asked = [];
  for (let i = 0; i < content.questions.length; i++) { asked.push(r4.questionAt(rs, rs.qi).q); rs = go(rs, 'r4/next').rs; }
  assert.equal(new Set(asked).size, content.questions.length);
  assert.notDeepEqual(asked, content.questions.map(q => q.q), 'not in file order');
});

test('elimination order and points 3/2/1, emitted once; done()', () => {
  let rs = started();                          // seats 1..6: t1 t2 t3 t1 t2 t3
  const score = [];
  const out = seat => { const r = go(rs, 'r4/out', { seat }); score.push(...r.score); rs = r.rs; };
  out(1); out(5); out(3); out(2);
  assert.equal(score.length, 0, 'no points before the end');
  assert.equal(r4.done(rs), false);
  out(4);                                      // seat 6 (t3) wins; last out 4 (t1); before that 2 (t2)
  assert.equal(rs.phase, 'final');
  assert.equal(r4.done(rs), true);
  assert.deepEqual(score.map(s => [s.team, s.pts]), [['t3', 3], ['t1', 2], ['t2', 1]]);
  assert.deepEqual(rs.result.winner, 6);
  for (const t of ['r4/next', 'r4/out', 'r4/tick', 'r4/count']) {
    const r = go(rs, t, { seat: 6, team: 't1', n: 3 });
    assert.deepEqual(r.score, [], `${t} after final gives no points`);
  }
});

test('same team in top places adds up', () => {
  let rs = started(teams3.slice(0, 2));       // seats 1..4: t1 t2 t1 t2
  const score = [];
  for (const seat of [2, 3]) { const r = go(rs, 'r4/out', { seat }, ctx(1, teams3.slice(0, 2))); score.push(...r.score); rs = r.rs; }
  // remaining: 1 (t1), 4 (t2); eliminate 4 -> winner 1 (t1) +3, last out 4 (t2) +2, before 3 (t1) +1
  const r = go(rs, 'r4/out', { seat: 4 }, ctx(1, teams3.slice(0, 2)));
  score.push(...r.score);
  const sum = {}; for (const s of score) sum[s.team] = (sum[s.team] || 0) + s.pts;
  assert.deepEqual(sum, { t1: 4, t2: 2 });
});

test('two seats only: +3 and +2', () => {
  let rs = r4.init(content);
  rs = go(rs, 'r4/count', { team: 't3', n: 0 }).rs;
  rs = go(rs, 'r4/count', { team: 't1', n: 1 }).rs;
  rs = go(rs, 'r4/count', { team: 't2', n: 1 }).rs;
  rs = go(rs, 'r4/next').rs;
  const r = go(rs, 'r4/out');
  assert.deepEqual(r.score.map(s => [s.team, s.pts]), [['t2', 3], ['t1', 2]]);
});

test('undo: steps back next and out; from final it takes the points back', () => {
  let rs = started();
  rs = go(rs, 'r4/next').rs;                   // turn 2, q 1
  rs = go(rs, 'r4/out').rs;                    // 2 out
  rs = go(rs, 'r4/undo').rs;
  assert.deepEqual(rs.outs, []); assert.equal(rs.turn, 2); assert.equal(rs.qi, 1);
  rs = go(rs, 'r4/undo').rs;
  assert.equal(rs.turn, 1); assert.equal(rs.qi, 0);
  // play to the end, then undo the final elimination
  for (const seat of [1, 2, 3, 4]) rs = go(rs, 'r4/out', { seat }).rs;
  const fin = go(rs, 'r4/out', { seat: 5 });
  assert.equal(fin.rs.phase, 'final');
  const un = go(fin.rs, 'r4/undo');
  assert.equal(un.rs.phase, 'play');
  assert.deepEqual(un.rs.outs, [1, 2, 3, 4]);
  assert.equal(r4.done(un.rs), false);
  const net = {}; for (const s of [...fin.score, ...un.score]) net[s.team] = (net[s.team] || 0) + s.pts;
  assert.ok(Object.values(net).every(v => v === 0), 'points fully taken back');
  // finish again differently: points given again exactly once
  const fin2 = go(un.rs, 'r4/out', { seat: 6 });
  assert.equal(fin2.rs.result.winner, 5);
  assert.equal(fin2.score.length, 3);
});

test('undo with no history returns to setup; setup keeps the seat counts', () => {
  let rs = r4.init(content);
  rs = go(rs, 'r4/count', { team: 't1', n: 3 }).rs;
  rs = go(rs, 'r4/next').rs;
  rs = go(rs, 'r4/undo').rs;
  assert.equal(rs.phase, 'setup');
  assert.equal(r4.seatCount(rs, 't1'), 3);
  assert.equal(go(rs, 'r4/undo').rs, rs, 'undo in setup is a no-op');
});

test('publicHost: current question, next two, seats, turn; phone gets a wait view', () => {
  let rs = started();
  const h = r4.publicHost(rs, ctx());
  assert.equal(h.view, 'bat');
  assert.equal(h.q, r4.questionAt(rs, 0).q);
  assert.deepEqual(h.next, [r4.questionAt(rs, 1).q, r4.questionAt(rs, 2).q]);
  assert.equal(h.turn, 1);
  assert.deepEqual(h.seats[0], { seat: 1, team: 't1', out: false });
  assert.equal(h.seats.length, 6);
  rs = go(rs, 'r4/next').rs;
  assert.equal(r4.publicHost(rs, ctx()).q, h.next[0], 'next question is the one previewed');
  assert.deepEqual(r4.publicPhone(rs, ctx()), { view: 'wait', text: 'Только неправильные ответы — смотрите на экран' });
  const setup = r4.publicHost(r4.init(content), ctx());
  assert.equal(setup.phase, 'setup'); assert.equal(setup.q, null); assert.equal(setup.seats.length, 6);
});

test('reduce never mutates; JSON round trip gives the same next state', () => {
  let rs = started();
  rs = go(rs, 'r4/next').rs; rs = go(rs, 'r4/out').rs;
  const back = JSON.parse(JSON.stringify(rs));
  assert.deepEqual(back, rs);
  assert.deepEqual(r4.reduce(back, { type: 'r4/next' }, ctx()), go(rs, 'r4/next'));
  assert.equal(r4.reduce(deepFreeze(rs), { type: 'r1/next' }, ctx()).rs, rs);
});
