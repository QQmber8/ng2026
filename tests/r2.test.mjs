import test from 'node:test';
import assert from 'node:assert/strict';
import * as R from '../js/rounds/r2-quiz.js';

const TEAMS = [
  { id: 't1', name: 'Мандарины', color: '#FF8F00' },
  { id: 't2', name: 'Ёлки', color: '#2E9E4F' },
  { id: 't3', name: 'Снежинки', color: '#2F80ED' },
];
const Q = (id, fr, correct = 1, extra = {}) => ({ id, for: fr, type: 'text', lang: 'ru', q: `Вопрос ${id}`, options: ['a', 'b', 'c', 'd'], correct, ...extra });
const CONTENT = { questions: [Q('q1', 'old'), Q('q2', 'old'), Q('q3', 'young', 2), Q('q4', 'kid', 0), Q('sp1', 'old', 3, { spare: true })] };

function freeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); Object.values(o).forEach(freeze); }
  return o;
}

// Small driver: pure reduce + a running scoreboard, input frozen to prove purity.
function game(content = CONTENT, { live = false, teams = TEAMS } = {}) {
  const g = { rs: R.init(content), now: 1_000_000, log: [], live, teams };
  g.ctx = () => ({ now: g.now, teams: g.teams, live: g.live });
  g.do = (action) => {
    const r = R.reduce(freeze(g.rs), action, g.ctx());
    g.rs = r.rs;
    g.log.push(...r.score);
    return r;
  };
  g.next = () => { g.now += 1000; return g.do({ type: 'r2/next' }); };
  g.ans = (team, choice, qid = g.rs.qs[g.rs.i].id, at = g.now) => g.do({ type: 'r2/phone', team, kind: 'answer', payload: { qid, choice }, at });
  g.pts = (team) => g.log.filter((e) => e.team === team).reduce((s, e) => s + e.pts, 0);
  return g;
}

test('intro -> question with a 20 s deadline; audiences alternate', () => {
  const g = game();
  assert.equal(g.rs.phase, 'intro');
  assert.deepEqual(g.rs.qs.map((q) => q.id), ['q1', 'q3', 'q4', 'q2']);
  assert.equal(g.rs.spares.length, 1);
  g.next();
  assert.equal(g.rs.phase, 'question');
  assert.equal(g.rs.deadline, g.now + R.QUESTION_MS);
});

test('first answer of a team wins, duplicates ignored', () => {
  const g = game();
  g.next();
  g.ans('t1', 1);
  const before = g.rs;
  const r = g.ans('t1', 2);
  assert.equal(r.rs, before);
  assert.deepEqual(r.score, []);
  assert.equal(g.rs.answers.t1.choice, 1);
  assert.deepEqual(R.answered(g.rs), ['t1']);
});

test('wrong qid, unknown team, bad choice and late answers are ignored', () => {
  const g = game();
  g.next();
  assert.equal(g.ans('t1', 1, 'q99').rs.answers.t1, undefined);
  assert.equal(g.ans('t9', 1).rs.answers.t9, undefined);
  assert.equal(g.ans('t1', 7).rs.answers.t1, undefined);
  assert.equal(g.ans('t1', '1').rs.answers.t1, undefined);
  assert.equal(g.do({ type: 'r2/phone', team: 't1', kind: 'bet', payload: { qid: 'q1', choice: 1 }, at: g.now }).rs.answers.t1, undefined);
  const late = g.rs.deadline + 1;
  assert.equal(g.ans('t1', 1, 'q1', late).rs.answers.t1, undefined);
  g.now = g.rs.deadline + 5;                       // past deadline, tick not yet arrived
  assert.equal(g.ans('t2', 1, 'q1', g.now).rs.answers.t2, undefined);
  g.do({ type: 'r2/tick' });
  assert.equal(g.rs.phase, 'reveal');
  assert.equal(g.ans('t3', 1, 'q1', g.now).rs.answers.t3, undefined);   // after close
  assert.deepEqual(g.log, []);
});

test('closes when all teams answered; +2 each correct, fastest correct +1', () => {
  const g = game();
  g.next();
  g.now += 3000; g.ans('t2', 0);       // wrong, fastest overall
  g.now += 1000; g.ans('t3', 1);       // correct, fastest correct
  g.now += 1000;
  const r = g.ans('t1', 1);            // correct, last -> closes
  assert.equal(g.rs.phase, 'reveal');
  assert.deepEqual(r.score, [
    { team: 't3', pts: 2, note: 'q1' }, { team: 't1', pts: 2, note: 'q1' }, { team: 't3', pts: 1, note: 'q1 ⚡' },
  ]);
  assert.equal(g.rs.fastest, 't3');
  assert.deepEqual(R.phoneFor(g.rs, g.ctx(), 't3'), { view: 'result', text: '+3 · правильно ⚡ быстрее всех', tone: 'good' });
  assert.equal(R.phoneFor(g.rs, g.ctx(), 't1').text, '+2 · правильно');
  assert.equal(R.phoneFor(g.rs, g.ctx(), 't2').tone, 'bad');
  assert.equal(R.publicPhone(g.rs, g.ctx()).tone, 'neutral');
});

test('tick before the deadline does nothing; after it closes with partial answers', () => {
  const g = game();
  g.next();
  g.ans('t1', 1);
  g.now += 5000;
  const r = g.do({ type: 'r2/tick' });
  assert.equal(g.rs.phase, 'question');
  assert.deepEqual(r.score, []);
  g.now = g.rs.deadline;
  g.do({ type: 'r2/tick' });
  assert.equal(g.rs.phase, 'reveal');
  assert.equal(g.pts('t1'), 3);
  assert.equal(R.phoneFor(g.rs, g.ctx(), 't2').text.startsWith('Нет ответа'), true);
});

test('contract payload {qid, value, choice} is read via value first', () => {
  const g = game();
  g.next();
  g.do({ type: 'r2/phone', team: 't1', kind: 'answer', payload: { qid: 'q1', value: 2, choice: 2 }, at: g.now });
  g.do({ type: 'r2/phone', team: 't2', kind: 'answer', payload: { qid: 'q1', value: 1 }, at: g.now });
  assert.equal(g.rs.answers.t1.choice, 2);
  assert.equal(g.rs.answers.t2.choice, 1);
});

test('equal times: earlier received answer gets the speed bonus', () => {
  const g = game();
  g.next();
  g.ans('t2', 1); g.ans('t1', 1); g.ans('t3', 1);   // same `at`
  assert.equal(g.rs.fastest, 't2');
});

test('double "next" is one step; next closes a question only after 1.5 s', () => {
  const g = game();
  g.next();
  const i = g.rs.i;
  g.now += 100; g.do({ type: 'r2/next' });
  assert.equal(g.rs.phase, 'question');
  assert.equal(g.rs.i, i);
  g.now += 1000; g.do({ type: 'r2/next' });            // 1.1 s after opening: still open
  assert.equal(g.rs.phase, 'question');
  g.now += 500; g.do({ type: 'r2/next' });             // 1.6 s: host closes early
  assert.equal(g.rs.phase, 'reveal');
  g.now += 200; g.do({ type: 'r2/next' });             // double press right after close
  assert.equal(g.rs.phase, 'reveal');
});

test('live mode: phones ignored, host toggles +2 / -2, no speed bonus', () => {
  const g = game(CONTENT, { live: true });
  g.next();
  assert.equal(R.publicPhone(g.rs, g.ctx()).view, 'wait');
  assert.equal(g.ans('t1', 1).rs.answers.t1, undefined);
  g.now = g.rs.deadline; g.do({ type: 'r2/tick' });
  assert.equal(g.rs.phase, 'reveal');
  assert.equal(g.rs.mode, 'live');
  assert.deepEqual(g.log, []);
  g.do({ type: 'r2/award', team: 't2' });
  g.do({ type: 'r2/award', team: 't3' });
  g.do({ type: 'r2/award', team: 't3' });              // undo
  g.do({ type: 'r2/award', team: 'zz' });              // unknown
  assert.deepEqual(g.rs.marks, ['t2']);
  assert.equal(g.pts('t2'), 2);
  assert.equal(g.pts('t3'), 0);
  assert.equal(g.log.some((e) => e.pts === 1), false);
});

test('award is ignored in phone mode and outside the reveal', () => {
  const g = game();
  g.next();
  assert.deepEqual(g.do({ type: 'r2/award', team: 't1' }).score, []);
  g.now += 2000; g.next();
  assert.deepEqual(g.do({ type: 'r2/award', team: 't1' }).score, []);
});

test('switch to live after phone answers: phone-correct teams stay marked, host can fix', () => {
  const g = game();
  g.next();
  g.ans('t1', 1);
  g.live = true;
  g.now = g.rs.deadline; g.do({ type: 'r2/tick' });
  assert.equal(g.rs.mode, 'live');
  assert.deepEqual(g.rs.marks, ['t1']);
  assert.equal(g.pts('t1'), 2);
  g.do({ type: 'r2/award', team: 't1' });
  assert.equal(g.pts('t1'), 0);
});

test('spare replaces the open question and restarts the timer; old qid ignored', () => {
  const g = game();
  g.next();
  g.ans('t1', 1);
  g.now += 4000;
  g.do({ type: 'r2/spare' });
  assert.equal(g.rs.qs[0].id, 'sp1');
  assert.deepEqual(g.rs.answers, {});
  assert.equal(g.rs.deadline, g.now + R.QUESTION_MS);
  assert.equal(g.rs.spares.length, 0);
  assert.equal(g.ans('t2', 1, 'q1').rs.answers.t2, undefined);
  assert.equal(g.do({ type: 'r2/spare' }).rs.qs[0].id, 'sp1');   // no more spares
});

test('done() after the last reveal; phone views and host view', () => {
  const g = game();
  g.next();
  assert.deepEqual(R.phoneFor(g.rs, g.ctx(), 't1'), { view: 'choice', qid: 'q1', n: 4, msLeft: R.QUESTION_MS, mine: null });
  g.ans('t1', 3);
  assert.equal(R.phoneFor(g.rs, g.ctx(), 't1').mine, 3);
  assert.equal(R.publicPhone(g.rs, g.ctx()).mine, null);
  assert.equal(R.publicHost(g.rs).answer, null);           // host view reaches every phone
  g.now += 2000; g.next();
  assert.equal(R.publicHost(g.rs).answer, 'B — b');
  g.next();
  for (let k = 0; k < 3; k++) {
    g.now += 2000; g.next();
    assert.equal(g.rs.phase, 'reveal');
    assert.equal(R.done(g.rs), false);
    g.next();
  }
  assert.equal(g.rs.phase, 'done');
  assert.equal(R.done(g.rs), true);
  assert.equal(g.next().rs.phase, 'done');
});

test('content: invalid questions skipped, audio without clip becomes text, empty content is done', () => {
  const rs = R.init({ questions: [
    Q('q1', 'old'), { id: 'bad', q: 'x', options: ['a'], correct: 0 },
    Q('a1', 'kid', 0, { type: 'audio', clip: null }), Q('a2', 'kid', 0, { type: 'audio', clip: { yt: 'abc', start: 1, dur: 12 } }),
    Q('q1', 'all'),
  ] });
  assert.equal(rs.bad, 1);
  assert.equal(rs.qs.find((q) => q.id === 'a1').type, 'text');
  assert.equal(rs.qs.find((q) => q.id === 'a2').type, 'audio');
  assert.equal(new Set(rs.qs.map((q) => q.id)).size, rs.qs.length);
  const empty = R.init(undefined);
  assert.equal(empty.phase, 'empty');
  assert.equal(R.done(empty), true);
});

test('real content/quiz.json loads cleanly', async () => {
  const fs = await import('node:fs/promises');
  const raw = JSON.parse(await fs.readFile(new URL('../content/quiz.json', import.meta.url), 'utf8'));
  const rs = R.init(raw);
  assert.equal(rs.bad, 0);
  assert.ok(rs.qs.length >= 10);
  assert.ok(rs.qs.every((q) => !raw.questions.find((x) => x.id === q.id).spare));
});

// ---- fix-B 08.12: audio question that does not play, round totals after Backspace
const AUDIO = { questions: [
  Q('a1', 'old', 1, { type: 'audio', clip: { yt: 'MAIN', start: 5, dur: 10, alts: ['ALT1', 'ALT2'] } }),
  Q('t2', 'young'),
  Q('sp', 'old', 0, { spare: true }),
] };

test('audio: X plays the next recording (fresh 20 s, answers kept), then the spare question', () => {
  const g = game(AUDIO);
  g.next();
  assert.equal(g.rs.qs[g.rs.i].id, 'a1');
  assert.equal(R.altsLeft(g.rs), 2);
  g.ans('t1', 1);
  g.now += 5000;
  g.do({ type: 'r2/spare' });
  assert.equal(g.rs.phase, 'question');
  assert.equal(g.rs.qs[g.rs.i].id, 'a1', 'same question');
  assert.equal(g.rs.alt, 1);
  assert.equal(g.rs.deadline, g.now + R.QUESTION_MS, 'fresh timer');
  assert.equal(g.rs.answers.t1.choice, 1, 'answer given before the switch is kept');
  assert.deepEqual(R.clipFrom(g.rs.qs[g.rs.i].clip, g.rs.alt), { yt: 'ALT1', start: 5, dur: 10, alts: ['ALT2'] });
  g.now += 1000; g.do({ type: 'r2/spare' });
  assert.equal(g.rs.alt, 2);
  assert.equal(R.altsLeft(g.rs), 0);
  g.now += 1000; g.do({ type: 'r2/spare' });
  assert.equal(g.rs.qs[g.rs.i].id, 'sp', 'no recording left: spare question');
  assert.equal(g.rs.alt, 0);
  assert.deepEqual(g.rs.answers, {});
  assert.equal(R.altsLeft(g.rs), 0, 'text question has no recordings');
});

test('audio: R is a round key; replay bumps the music token on question and answer, ignored elsewhere', () => {
  for (const k of ['r', 'R', 'к', 'К']) assert.equal(R.keys[k], 'r2/replay');
  const g = game(AUDIO);
  assert.equal(g.do({ type: 'r2/replay' }).rs, g.rs, 'intro: no-op');
  g.next();
  const d = g.rs.deadline;
  g.do({ type: 'r2/replay' });
  assert.equal(g.rs.plays, 1);
  assert.equal(g.rs.deadline, d, 'replay does not touch the timer');
  g.now += 3000; g.next();                       // close
  assert.equal(g.rs.phase, 'reveal');
  g.do({ type: 'r2/replay' });
  assert.equal(g.rs.plays, 2, 'R on the answer screen');
  g.now += 1000; g.next();                       // text question
  const rs = g.rs;
  assert.equal(g.do({ type: 'r2/replay' }).rs, rs, 'text question: no-op');
});

test('audio: r2/failed (from render) makes X skip dead recordings and give the spare question', () => {
  const g = game(AUDIO);
  g.next();
  const tok = R.runTok(g.rs);
  assert.equal(g.do({ type: 'r2/failed', tok: 'x' }).rs, g.rs, 'stale token ignored');
  g.do({ type: 'r2/failed', tok });
  assert.equal(R.altsLeft(g.rs), 0);
  g.now += 1000; g.do({ type: 'r2/spare' });
  assert.equal(g.rs.qs[g.rs.i].id, 'sp');
  assert.equal(g.rs.failed, null);
});
