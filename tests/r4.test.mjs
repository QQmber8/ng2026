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
let clock = 1_000_000;
const ctx = (teams = teams3, now = (clock += 1000)) => ({ now, teams, live: false });
const go = (rs, type, extra = {}, c = ctx()) => r4.reduce(deepFreeze(rs), { type, ...extra }, c);

// setup -> rules -> play with `lives` per player (1 = the old one-hit game)
function started(teams = teams3, counts = {}, lives = 1) {
  let rs = r4.init(content);
  for (const [team, n] of Object.entries(counts)) rs = go(rs, 'r4/count', { team, n }, ctx(teams)).rs;
  rs = go(rs, 'r4/next', {}, ctx(teams)).rs;
  assert.equal(rs.phase, 'rules');
  if (lives !== rs.lives) rs = go(rs, 'r4/lives', { n: lives }, ctx(teams)).rs;
  return go(rs, 'r4/next', {}, ctx(teams)).rs;
}
const hit = (rs, seat, c) => go(rs, 'r4/out', seat == null ? {} : { seat }, c);

test('module exports follow the contract', () => {
  assert.equal(r4.id, 'r4');
  assert.equal(r4.title, 'Только неправильные ответы');
  assert.equal(r4.usesPhones, false);
  for (const f of ['init', 'reduce', 'publicPhone', 'publicHost', 'render', 'done', 'keyHints']) assert.equal(typeof r4[f], 'function', f);
  assert.equal(r4.keys[' '], 'r4/next');
  assert.equal(r4.keys.x, 'r4/out');
  assert.equal(r4.keys['я'], 'r4/undo');
  assert.deepEqual(['1', '2', '3'].map(k => r4.keys[k]), ['r4/lives1', 'r4/lives2', 'r4/lives3']);
  assert.equal(r4.DEFAULT_LIVES, 2);
});

test('init: setup phase, 2 lives, question order is a seeded permutation', () => {
  const a = r4.init(content), b = r4.init(content);
  assert.equal(a.phase, 'setup');
  assert.equal(a.lives, 2);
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

test('rules screen: Space from setup shows the rules; it waits for Space; lives 1/2/3 by key or remote', () => {
  let rs = r4.init(content);
  rs = go(rs, 'r4/next').rs;
  assert.equal(rs.phase, 'rules');
  assert.equal(rs.seats.length, 6);
  assert.equal(go(rs, 'r4/tick').rs, rs, 'no timer moves the rules screen');
  assert.equal(go(rs, 'r4/out').rs, rs, 'X does nothing on the rules screen');
  rs = go(rs, 'r4/lives3').rs;
  assert.equal(rs.lives, 3);
  rs = go(rs, 'r4/lives', { n: 1 }).rs;
  assert.equal(rs.lives, 1);
  for (const n of [0, 4, 2.5, 'x', null]) assert.equal(go(rs, 'r4/lives', { n }).rs, rs, `lives ${n} ignored`);
  assert.equal(go(rs, 'r4/lives1').rs, rs, 'same value -> no change');
  assert.ok(r4.seatsView(rs, ctx()).every(s => s.lives === 1 && !s.out));
  rs = go(rs, 'r4/undo').rs;
  assert.equal(rs.phase, 'setup', 'Z on the rules screen -> back to the seats');
  assert.equal(rs.lives, 1, 'lives kept');
  rs = go(rs, 'r4/lives2').rs;
  assert.equal(rs.lives, 2, 'lives can be set in setup too (remote)');
  rs = go(rs, 'r4/next').rs;
  rs = go(rs, 'r4/next').rs;
  assert.equal(rs.phase, 'play');
  assert.deepEqual(Object.values(rs.life), [2, 2, 2, 2, 2, 2]);
  assert.equal(go(rs, 'r4/lives3').rs, rs, 'lives are fixed once the game runs');
});

test('double Space: within 700 ms the second press is ignored (rules screen is not skipped)', () => {
  let rs = r4.init(content);
  const t0 = 5_000_000;
  rs = go(rs, 'r4/next', {}, ctx(teams3, t0)).rs;
  assert.equal(rs.phase, 'rules');
  assert.equal(go(rs, 'r4/next', {}, ctx(teams3, t0 + 300)).rs, rs);
  rs = go(rs, 'r4/next', {}, ctx(teams3, t0 + 900)).rs;
  assert.equal(rs.phase, 'play');
  assert.equal(go(rs, 'r4/next', {}, ctx(teams3, t0 + 1200)).rs, rs, 'first question not skipped');
  assert.equal(go(rs, 'r4/next', {}, ctx(teams3, t0 + 1700)).rs.turn, 2);
});

test('start needs at least 2 seats', () => {
  let rs = r4.init(content);
  for (const t of ['t1', 't2', 't3']) rs = go(rs, 'r4/count', { team: t, n: 0 }).rs;
  rs = go(rs, 'r4/count', { team: 't2', n: 1 }).rs;
  assert.equal(go(rs, 'r4/next').rs, rs);
  rs = go(rs, 'r4/count', { team: 't3', n: 1 }).rs;
  const s = go(go(rs, 'r4/next').rs, 'r4/next').rs;
  assert.equal(s.phase, 'play');
  assert.deepEqual(s.seats, [{ seat: 1, team: 't2' }, { seat: 2, team: 't3' }]);
  assert.equal(s.turn, 1);
});

test('next: question advances, turn goes to the next remaining seat, wraps around', () => {
  let rs = started();
  assert.equal(rs.turn, 1); assert.equal(rs.qi, 0);
  rs = go(rs, 'r4/next').rs;
  assert.equal(rs.turn, 2); assert.equal(rs.qi, 1);
  rs = hit(rs, 3).rs;                         // seat 3 out (not current)
  assert.equal(rs.turn, 2, 'out of another seat does not move the turn');
  rs = go(rs, 'r4/next').rs;
  assert.equal(rs.turn, 4, 'skips the eliminated seat 3');
  rs = go(rs, 'r4/next').rs; rs = go(rs, 'r4/next').rs;
  assert.equal(rs.turn, 6);
  rs = go(rs, 'r4/next').rs;
  assert.equal(rs.turn, 1, 'wraps');
});

test('lives: X takes one life from the seat on turn, out at 0; any seat by number (remote)', () => {
  let rs = started(teams3, {}, 2);
  rs = go(rs, 'r4/next').rs;                  // turn 2
  const qi = rs.qi;
  rs = hit(rs).rs;
  assert.equal(r4.livesLeft(rs, 2), 1);
  assert.deepEqual(rs.outs, [], 'one life left -> still in');
  assert.equal(rs.turn, 2); assert.equal(rs.qi, qi, 'X does not move the turn');
  rs = hit(rs).rs;
  assert.equal(r4.livesLeft(rs, 2), 0);
  assert.deepEqual(rs.outs, [2]);
  assert.equal(hit(rs).rs, rs, 'already out -> ignored');
  assert.equal(hit(rs, 99).rs, rs, 'unknown seat -> ignored');
  rs = hit(rs, 5).rs;                         // not on turn
  assert.equal(r4.livesLeft(rs, 5), 1);
  const h = r4.publicHost(rs, ctx());
  assert.deepEqual(h.seats.find(s => s.seat === 2), { seat: 2, team: 't2', out: true, lives: 0 });
  assert.deepEqual(h.seats.find(s => s.seat === 5), { seat: 5, team: 't2', out: false, lives: 1 });
  assert.equal(h.seats.find(s => s.seat === 1).lives, 2);
  rs = go(rs, 'r4/next').rs;
  assert.equal(rs.turn, 3);
});

test('lives 3: a seat survives two wrong answers', () => {
  let rs = started(teams3, {}, 3);
  for (let i = 0; i < 2; i++) rs = hit(rs, 4).rs;
  assert.equal(r4.livesLeft(rs, 4), 1);
  assert.deepEqual(rs.outs, []);
  rs = hit(rs, 4).rs;
  assert.deepEqual(rs.outs, [4]);
});

test('no repeated questions across the whole list (shuffled)', () => {
  let rs = started();
  const asked = [];
  for (let i = 0; i < content.questions.length; i++) { asked.push(r4.questionAt(rs, rs.qi).q); rs = go(rs, 'r4/next').rs; }
  assert.equal(new Set(asked).size, content.questions.length);
  assert.notDeepEqual(asked, content.questions.map(q => q.q), 'not in file order');
});

test('elimination order and points 3/2/1 (by order of elimination, lives 2), emitted once; done()', () => {
  let rs = started(teams3, {}, 2);            // seats 1..6: t1 t2 t3 t1 t2 t3
  const score = [];
  const x = seat => { const r = hit(rs, seat); score.push(...r.score); rs = r.rs; };
  x(4); x(6);                                  // one life off 4 and 6 — they are not out
  x(1); x(1); x(5); x(5); x(3); x(3); x(2); x(2);
  assert.deepEqual(rs.outs, [1, 5, 3, 2]);
  assert.equal(score.length, 0, 'no points before the end');
  assert.equal(r4.done(rs), false);
  x(4);                                        // 4 loses its last life: 6 (t3) wins; last out 4 (t1); before that 2 (t2)
  assert.equal(rs.phase, 'final');
  assert.equal(r4.done(rs), true);
  assert.deepEqual(score.map(s => [s.team, s.pts]), [['t3', 3], ['t1', 2], ['t2', 1]]);
  assert.deepEqual(rs.result.winner, 6);
  // past FINAL_GUARD_MS (a Space within it only bumps `taps`: tests/final-fix2.test.mjs)
  for (const t of ['r4/next', 'r4/out', 'r4/tick', 'r4/count', 'r4/lives', 'r4/hold']) {
    const r = go(rs, t, { seat: 6, team: 't1', n: 3, on: true }, ctx(teams3, rs.at + r4.FINAL_GUARD_MS));
    assert.deepEqual(r.score, [], `${t} after final gives no points`);
    assert.equal(r.rs, rs, `${t} after final changes nothing`);
  }
});

test('same team in top places adds up', () => {
  const two = teams3.slice(0, 2);
  let rs = started(two);                       // seats 1..4: t1 t2 t1 t2
  const score = [];
  for (const seat of [2, 3]) { const r = hit(rs, seat, ctx(two)); score.push(...r.score); rs = r.rs; }
  // remaining: 1 (t1), 4 (t2); eliminate 4 -> winner 1 (t1) +3, last out 4 (t2) +2, before 3 (t1) +1
  const r = hit(rs, 4, ctx(two));
  score.push(...r.score);
  const sum = {}; for (const s of score) sum[s.team] = (sum[s.team] || 0) + s.pts;
  assert.deepEqual(sum, { t1: 4, t2: 2 });
});

test('two seats only: +3 and +2', () => {
  let rs = r4.init(content);
  rs = go(rs, 'r4/count', { team: 't3', n: 0 }).rs;
  rs = go(rs, 'r4/count', { team: 't1', n: 1 }).rs;
  rs = go(rs, 'r4/count', { team: 't2', n: 1 }).rs;
  rs = go(go(rs, 'r4/next').rs, 'r4/next').rs;  // default 2 lives
  rs = hit(rs).rs;
  const r = hit(rs);
  assert.deepEqual(r.score.map(s => [s.team, s.pts]), [['t2', 3], ['t1', 2]]);
});

test('undo: gives back the last life / elimination, not the turn; from final it takes the points back', () => {
  let rs = started(teams3, {}, 2);
  rs = go(rs, 'r4/next').rs;                   // turn 2, q 1
  rs = hit(rs).rs; rs = hit(rs).rs;            // 2 out
  rs = go(rs, 'r4/next').rs;                   // turn 3
  rs = go(rs, 'r4/undo').rs;
  assert.deepEqual(rs.outs, [], 'seat 2 is back');
  assert.equal(r4.livesLeft(rs, 2), 1, 'with the life it had before the last X');
  assert.equal(rs.turn, 3); assert.equal(rs.qi, 2, 'turn and question stay');
  rs = go(rs, 'r4/undo').rs;
  assert.equal(r4.livesLeft(rs, 2), 2);
  assert.equal(go(rs, 'r4/undo').rs, rs, 'nothing to undo after the first question -> no change');
  // play to the end, then undo the final elimination
  for (const seat of [1, 2, 3, 4]) { rs = hit(rs, seat).rs; rs = hit(rs, seat).rs; }
  rs = hit(rs, 5).rs;
  const fin = hit(rs, 5);
  assert.equal(fin.rs.phase, 'final');
  const un = go(fin.rs, 'r4/undo');
  assert.equal(un.rs.phase, 'play');
  assert.deepEqual(un.rs.outs, [1, 2, 3, 4]);
  assert.equal(r4.livesLeft(un.rs, 5), 1);
  assert.equal(r4.done(un.rs), false);
  const net = {}; for (const s of [...fin.score, ...un.score]) net[s.team] = (net[s.team] || 0) + s.pts;
  assert.ok(Object.values(net).every(v => v === 0), 'points fully taken back');
  // finish again differently: points given again exactly once
  let r = hit(un.rs, 6);
  assert.deepEqual(r.score, []);
  r = hit(r.rs, 6);
  assert.equal(r.rs.result.winner, 5);
  assert.equal(r.score.length, 3);
});

test('undo on the first question with no X returns to the rules; rules -> setup keeps the seat counts', () => {
  let rs = r4.init(content);
  rs = go(rs, 'r4/count', { team: 't1', n: 3 }).rs;
  rs = go(go(rs, 'r4/next').rs, 'r4/next').rs;
  rs = go(rs, 'r4/undo').rs;
  assert.equal(rs.phase, 'rules');
  rs = go(rs, 'r4/undo').rs;
  assert.equal(rs.phase, 'setup');
  assert.equal(r4.seatCount(rs, 't1'), 3);
  assert.equal(go(rs, 'r4/undo').rs, rs, 'undo in setup is a no-op');
});

test('hold (host pause / scoreboard) and tick are ignored in every phase', () => {
  let rs = r4.init(content);
  for (const step of ['setup', 'rules', 'play']) {
    for (const on of [true, false]) assert.equal(go(rs, 'r4/hold', { on }).rs, rs, `${step} hold ${on}`);
    assert.equal(go(rs, 'r4/tick').rs, rs, `${step} tick`);
    rs = go(rs, 'r4/next').rs;
  }
});

test('old save (v1, no lives): one X still eliminates, undo of an old snapshot still works', () => {
  const old = { v: 1, questions: content.questions, seed: 1, order: [...Array(30).keys()], phase: 'play', counts: {},
    seats: [{ seat: 1, team: 't1' }, { seat: 2, team: 't2' }, { seat: 3, team: 't3' }], turn: 2, qi: 1, outs: [],
    hist: [{ turn: 1, qi: 0, outs: [] }], result: null };
  let rs = hit(old).rs;
  assert.deepEqual(rs.outs, [2]);
  rs = go(rs, 'r4/undo').rs;
  assert.deepEqual(rs.outs, []);
  rs = go(rs, 'r4/undo').rs;
  assert.equal(rs.turn, 1, 'old snapshot restored');
});

test('publicHost: question, next two, seats with lives, turn; now/say for every phase; phone gets a wait view', () => {
  const S = r4.init(content);
  const setup = r4.publicHost(S, ctx());
  assert.equal(setup.phase, 'setup'); assert.equal(setup.q, null); assert.equal(setup.seats.length, 6);
  assert.equal(setup.lives, 2);
  const rules = r4.publicHost(go(S, 'r4/next').rs, ctx());
  assert.equal(rules.phase, 'rules');
  assert.equal(rules.say, 'Отвечаете сразу и НЕПРАВИЛЬНО. Правильный ответ, заминка больше 3 секунд или повтор — минус жизнь. Жизней у каждого: 2');
  let rs = started(teams3, {}, 2);
  const h = r4.publicHost(rs, ctx());
  assert.equal(h.view, 'bat');
  assert.equal(h.q, r4.questionAt(rs, 0).q);
  assert.deepEqual(h.next, [r4.questionAt(rs, 1).q, r4.questionAt(rs, 2).q]);
  assert.equal(h.turn, 1);
  assert.deepEqual(h.seats[0], { seat: 1, team: 't1', out: false, lives: 2 });
  assert.equal(h.seats.length, 6);
  assert.equal(h.now, 'Отвечает место 1 · Мандарины · 2 жизни');
  assert.equal(h.say, `Место 1: ${h.q}`);
  rs = go(rs, 'r4/next').rs;
  assert.equal(r4.publicHost(rs, ctx()).q, h.next[0], 'next question is the one previewed');
  rs = hit(hit(rs).rs).rs;
  const out = r4.publicHost(rs, ctx());
  assert.match(out.now, /^Место 2 выбыло/);
  assert.equal(out.say, 'Место 2 выбывает! Следующий вопрос — месту 3.');
  assert.deepEqual(r4.publicPhone(rs, ctx()), { view: 'wait', text: 'Только неправильные ответы — смотрите на экран' });
  // final, with the longest team names: limits hold
  const longT = teams3.map((t, i) => ({ ...t, name: ['Супермегамандарины', 'Весёлые снеговички', 'Шоколадные зайчики'][i] }));
  let f = started(longT, { t1: 4, t2: 4, t3: 4 }, 1);
  const lines = [r4.publicHost(f, ctx(longT))];
  for (let s = 1; s < 12; s++) { f = hit(f, s, ctx(longT)).rs; lines.push(r4.publicHost(f, ctx(longT))); }
  assert.equal(f.phase, 'final');
  assert.match(lines.at(-1).now, /^Победило место 12/);
  for (const x of [setup, rules, ...lines]) {
    assert.ok(typeof x.now === 'string' && x.now.length > 0 && x.now.length <= 60, `now ${x.now.length}: ${x.now}`);
    assert.ok(typeof x.say === 'string' && x.say.length > 0 && x.say.length <= 160, `say ${x.say.length}: ${x.say}`);
  }
});

test('keyHints per phase', () => {
  let rs = r4.init(content);
  assert.deepEqual(r4.keyHints(rs), ['Пробел — к правилам']);
  rs = go(rs, 'r4/next').rs;
  assert.ok(r4.keyHints(rs).includes('Пробел — начать'));
  rs = go(rs, 'r4/next').rs;
  assert.deepEqual(r4.keyHints(rs), ['Пробел — следующий вопрос', 'X — минус жизнь', 'Z — вернуть жизнь']);
});

test('reduce never mutates; JSON round trip gives the same next state', () => {
  let rs = started(teams3, {}, 2);
  rs = go(rs, 'r4/next').rs; rs = hit(rs).rs;
  const back = JSON.parse(JSON.stringify(rs));
  assert.deepEqual(back, rs);
  const c = ctx();
  assert.deepEqual(r4.reduce(back, { type: 'r4/out' }, c), go(rs, 'r4/out', {}, c));
  assert.deepEqual(r4.reduce(back, { type: 'r4/next' }, c), go(rs, 'r4/next', {}, c));
  assert.equal(r4.reduce(deepFreeze(rs), { type: 'r1/next' }, ctx()).rs, rs);
});

test('TV markup has no «қазақша» badge', async () => {
  const src = await import('node:fs').then(fs => fs.readFileSync(new URL('../js/rounds/r4-bat.js', import.meta.url), 'utf8'));
  assert.ok(!src.includes('қазақша'));
});
