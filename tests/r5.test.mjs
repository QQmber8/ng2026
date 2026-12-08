import test from 'node:test';
import assert from 'node:assert/strict';
import * as R from '../js/rounds/r5-final.js';

const TEAMS = [
  { id: 't1', name: 'Мандарины', color: '#FF8F00' },
  { id: 't2', name: 'Ёлки', color: '#2E9E4F' },
  { id: 't3', name: 'Снежинки', color: '#2F80ED' },
];
const CONTENT = {
  questions: [
    { id: 'f1', topic: 'Тема 1', type: 'choice', q: 'Вопрос 1', options: ['a', 'b', 'c', 'd'], correct: 2, maxBet: 3 },
    { id: 'f2', topic: 'Тема 2', type: 'choice', q: 'Вопрос 2', options: ['a', 'b', 'c', 'd'], correct: 0, maxBet: 3 },
    { id: 'f3', topic: 'Тема 3', type: 'order', q: 'Порядок', options: ['w', 'x', 'y', 'z'], years: [2015, 1982, 2024, 1997], correct: [1, 3, 0, 2], maxBet: 5 },
  ],
  tiebreak: [{ id: 'tb1', q: 'Число?', answer: 372 }, { id: 'tb2', q: 'Ещё число?', answer: 1991 }],
};

function freeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); Object.values(o).forEach(freeze); }
  return o;
}

// Driver with a game-wide scoreboard: `base` = points from earlier rounds; ctx.scores = base + this round.
function game({ live = false, base = { t1: 0, t2: 0, t3: 0 }, content = CONTENT } = {}) {
  const g = { rs: R.init(content), now: 5_000_000, log: [], live, base: { ...base } };
  g.scores = () => {
    const s = { ...g.base };
    for (const e of g.log) s[e.team] = (s[e.team] || 0) + e.pts;
    return s;
  };
  g.ctx = () => ({ now: g.now, teams: TEAMS, live: g.live, scores: g.scores() });
  g.do = (action) => {
    const r = R.reduce(freeze(g.rs), action, g.ctx());
    g.rs = r.rs;
    g.log.push(...r.score);
    return r;
  };
  g.next = () => { g.now += 2000; return g.do({ type: 'r5/next' }); };
  g.phone = (team, kind, payload, at = g.now) => g.do({ type: 'r5/phone', team, kind, payload, at });
  g.bet = (team, bet, qid = R.cur(g.rs).id) => g.phone(team, 'bet', { qid, bet });
  g.ans = (team, choice, qid = R.cur(g.rs).id) => g.phone(team, 'answer', { qid, choice });
  g.ord = (team, order, qid = g.rs.qs[g.rs.i].id) => g.phone(team, 'order', { qid, order });
  g.num = (team, value, qid = g.rs.tbs[g.rs.tbi].id) => g.phone(team, 'number', { qid, value });
  g.closeByTick = () => { g.now = g.rs.deadline; return g.do({ type: 'r5/tick' }); };
  return g;
}

test('bets: first per team only, range 1..maxBet, wrong qid ignored, phone sees bet view', () => {
  const g = game();
  g.next();
  assert.equal(g.rs.phase, 'topic');
  assert.deepEqual(R.publicPhone(g.rs, g.ctx()), { view: 'bet', qid: 'f1', min: 1, max: 3, mine: null, topic: 'Тема 1' });
  g.bet('t1', 4);                  // above maxBet
  g.bet('t1', 0);
  g.bet('t1', 2, 'f2');            // wrong qid
  assert.deepEqual(R.answered(g.rs), []);
  g.bet('t1', 3);
  g.bet('t1', 1);                  // duplicate
  assert.equal(g.rs.bets.t1.bet, 3);
  assert.equal(R.phoneFor(g.rs, g.ctx(), 't1').mine, 3);
  assert.deepEqual(R.answered(g.rs), ['t1']);
  assert.deepEqual(g.log, []);
});

test('missing bet = 1; correct +bet, wrong -bet, no answer -bet', () => {
  const g = game();
  g.next();
  g.bet('t1', 3); g.bet('t2', 2);
  g.next();
  assert.equal(g.rs.phase, 'question');
  assert.deepEqual(g.rs.stakes, { t1: 3, t2: 2, t3: 1 });
  g.bet('t3', 3);                  // too late for a bet
  assert.equal(g.rs.stakes.t3, 1);
  g.ans('t1', 2);                  // correct
  g.ans('t2', 1);                  // wrong
  g.closeByTick();                 // t3 no answer
  assert.equal(g.rs.phase, 'reveal');
  assert.deepEqual(g.scores(), { t1: 3, t2: -2, t3: -1 });
  assert.equal(R.phoneFor(g.rs, g.ctx(), 't1').text, '+3 · правильно');
  assert.equal(R.phoneFor(g.rs, g.ctx(), 't3').text.startsWith('−1 · нет ответа'), true);
});

test('answers: first only, wrong qid / late ignored, all answered closes', () => {
  const g = game();
  g.next(); g.next();
  g.ans('t1', 2, 'f9');
  assert.deepEqual(R.answered(g.rs), []);
  g.ans('t1', 2); g.ans('t1', 1);
  assert.equal(g.rs.answers.t1.choice, 2);
  g.phone('t2', 'answer', { qid: 'f1', choice: 2 }, g.rs.deadline + 1);   // late
  assert.equal(g.rs.answers.t2, undefined);
  g.ans('t2', 0); g.ans('t3', 2);
  assert.equal(g.rs.phase, 'reveal');
  assert.deepEqual(g.rs.marks.sort(), ['t1', 't3']);
});

test('order question: correct only for the exact order', () => {
  const g = game();
  for (let k = 0; k < 2; k++) { g.next(); g.next(); g.closeByTick(); }
  g.next();
  assert.equal(g.rs.qs[g.rs.i].type, 'order');
  assert.deepEqual(R.publicPhone(g.rs, g.ctx()).max, 5);
  g.bet('t1', 5); g.bet('t2', 4); g.bet('t3', 2);
  g.next();
  assert.equal(R.publicPhone(g.rs, g.ctx()).view, 'order');
  assert.deepEqual(R.publicPhone(g.rs, g.ctx()).items, ['w', 'x', 'y', 'z']);
  g.ans('t1', 1);                          // a choice is not an order answer
  assert.equal(g.rs.answers.t1, undefined);
  g.ord('t1', [1, 3, 0, 0]);               // not a permutation
  assert.equal(g.rs.answers.t1, undefined);
  const before = g.scores();
  g.ord('t1', [1, 3, 0, 2]);               // exact
  g.ord('t2', [1, 3, 2, 0]);               // two swapped -> wrong
  g.ord('t3', [3, 1, 0, 2]);               // wrong
  assert.equal(g.rs.phase, 'reveal');
  const after = g.scores();
  assert.equal(after.t1 - before.t1, 5);
  assert.equal(after.t2 - before.t2, -4);
  assert.equal(after.t3 - before.t3, -2);
  assert.match(R.publicHost(g.rs).answer, /1\. x \(1982\) · 2\. z \(1997\)/);
});

test('live mode: bet 2 for all, phones ignored, host toggles correct teams', () => {
  const g = game({ live: true });
  g.next();
  assert.equal(R.publicPhone(g.rs, g.ctx()).view, 'wait');
  g.bet('t1', 3);
  assert.deepEqual(g.rs.bets, {});
  g.next();
  assert.deepEqual(g.rs.stakes, { t1: 2, t2: 2, t3: 2 });
  g.ans('t1', 2);
  assert.equal(g.rs.answers.t1, undefined);
  g.closeByTick();
  assert.deepEqual(g.scores(), { t1: -2, t2: -2, t3: -2 });
  g.do({ type: 'r5/award', team: 't1' });
  g.do({ type: 'r5/award', team: 't3' });
  assert.deepEqual(g.scores(), { t1: 2, t2: -2, t3: 2 });
  g.do({ type: 'r5/award', team: 't3' });   // toggle back
  assert.deepEqual(g.scores(), { t1: 2, t2: -2, t3: -2 });
  assert.deepEqual(g.rs.marks, ['t1']);
});

test('contract payloads {qid, value, alias}; publicHost hides the answer until reveal', () => {
  const g = game();
  g.next();
  g.phone('t1', 'bet', { qid: 'f1', value: 2, bet: 2 });
  g.phone('t2', 'bet', { qid: 'f1', value: 3 });
  assert.deepEqual([g.rs.bets.t1.bet, g.rs.bets.t2.bet], [2, 3]);
  assert.equal(R.publicHost(g.rs).answer, null);
  g.next();
  assert.equal(R.publicHost(g.rs).answer, null);
  g.phone('t1', 'answer', { qid: 'f1', value: 2, choice: 2 });
  assert.equal(g.rs.answers.t1.choice, 2);
  g.closeByTick();
  assert.equal(R.publicHost(g.rs).answer, 'C — c');
  g.next(); g.next(); g.closeByTick(); g.next(); g.next();
  g.phone('t1', 'order', { qid: 'f3', value: [1, 3, 0, 2], order: [1, 3, 0, 2] });
  assert.deepEqual(g.rs.answers.t1.order, [1, 3, 0, 2]);
});

test('award ignored in phone mode', () => {
  const g = game();
  g.next(); g.next(); g.closeByTick();
  assert.deepEqual(g.do({ type: 'r5/award', team: 't1' }).score, []);
});

function playToEnd(g, answers) {
  // answers: per question {team: choice|order}; no bets -> 1 each
  for (let k = 0; k < 3; k++) {
    g.next(); g.next();
    for (const [t, a] of Object.entries(answers[k] || {})) Array.isArray(a) ? g.ord(t, a) : g.ans(t, a);
    if (g.rs.phase === 'question') g.closeByTick();
    assert.equal(g.rs.phase, 'reveal');
  }
}

test('no tie for first -> final standings revealed last to first, then done', () => {
  const g = game({ base: { t1: 10, t2: 5, t3: 1 } });
  playToEnd(g, []);
  g.next();
  assert.equal(g.rs.phase, 'final');
  assert.deepEqual(R.standings(g.rs, g.ctx()).map((s) => s.team), ['t1', 't2', 't3']);
  for (let k = 1; k <= 3; k++) { g.next(); assert.equal(g.rs.shown, k); assert.equal(R.done(g.rs), false); }
  g.next();
  assert.equal(g.rs.phase, 'done');
  assert.equal(R.done(g.rs), true);
  assert.equal(R.phoneFor(g.rs, g.ctx(), 't1').text, '🏆 1 место — победа!');
  assert.equal(R.phoneFor(g.rs, g.ctx(), 't3').text, '3 место · −2');
});

test('tie for first -> tiebreak: only tied teams answer, closest +1, then final', () => {
  const g = game({ base: { t1: 10, t2: 10, t3: 2 } });
  playToEnd(g, [{ t1: 2, t2: 2 }, { t1: 0, t2: 0 }, { t1: [1, 3, 0, 2], t2: [1, 3, 0, 2] }]);
  assert.equal(g.scores().t1, g.scores().t2);
  g.next();
  assert.equal(g.rs.phase, 'tbintro');
  assert.deepEqual(g.rs.tbTeams, ['t1', 't2']);
  g.next();
  assert.equal(g.rs.phase, 'tbq');
  assert.equal(R.phoneFor(g.rs, g.ctx(), 't3').view, 'wait');
  assert.deepEqual(R.phoneFor(g.rs, g.ctx(), 't1'), { view: 'number', qid: 'tb1', msLeft: R.TIEBREAK_MS, mine: null });
  g.num('t3', 372);                 // not tied: ignored
  assert.equal(g.rs.answers.t3, undefined);
  g.num('t1', 'abc');               // not a number
  assert.equal(g.rs.answers.t1, undefined);
  g.num('t1', 350);
  g.num('t1', 372);                 // duplicate
  g.num('t2', '400');               // numeric string accepted
  assert.equal(g.rs.phase, 'tbreveal');
  assert.deepEqual(g.rs.marks, ['t1']);
  assert.equal(g.scores().t1 - g.scores().t2, 1);
  g.next();
  assert.equal(g.rs.phase, 'final');
  assert.equal(R.standings(g.rs, g.ctx())[0].team, 't1');
});

test('tiebreak still tied -> second tiebreak; no more -> final with shared first place', () => {
  const g = game({ base: { t1: 4, t2: 4, t3: 0 } });
  playToEnd(g, []);
  g.next(); g.next();
  g.num('t1', 360); g.num('t2', 384);     // both 12 away -> both +1, still tied
  assert.deepEqual(g.rs.marks.sort(), ['t1', 't2']);
  g.next();
  assert.equal(g.rs.phase, 'tbintro');
  assert.equal(g.rs.tbi, 1);
  g.next();
  g.closeByTick();                        // nobody answers
  assert.deepEqual(g.rs.marks, []);
  g.next();
  assert.equal(g.rs.phase, 'final');
  const st = R.standings(g.rs, g.ctx());
  assert.equal(st[0].place, 1);
  assert.equal(st[1].place, 1);
});

test('tie without tiebreak content goes straight to final', () => {
  const g = game({ base: { t1: 3, t2: 3, t3: 0 }, content: { questions: CONTENT.questions } });
  playToEnd(g, []);
  g.next();
  assert.equal(g.rs.phase, 'final');
});

test('double next is one step; early close guard', () => {
  const g = game();
  g.next();
  g.now += 100; g.do({ type: 'r5/next' });
  assert.equal(g.rs.phase, 'topic');
  g.next();
  g.now += 900; g.do({ type: 'r5/next' });
  assert.equal(g.rs.phase, 'question');
  g.now += 700; g.do({ type: 'r5/next' });
  assert.equal(g.rs.phase, 'reveal');
});

test('real content/final.json loads cleanly; empty content is done', async () => {
  const fs = await import('node:fs/promises');
  const raw = JSON.parse(await fs.readFile(new URL('../content/final.json', import.meta.url), 'utf8'));
  const rs = R.init(raw);
  assert.equal(rs.bad, 0);
  assert.equal(rs.qs.length, 3);
  assert.ok(rs.tbs.length >= 1);
  assert.equal(R.done(R.init(null)), true);
});

test('timeSec per question: f3 «по порядку» gets 30 s, others 20 s; ring and phones use it', () => {
  const content = { ...CONTENT, questions: CONTENT.questions.map((q) => (q.id === 'f3' ? { ...q, timeSec: 30 } : q)) };
  const g = game({ content });
  assert.equal(g.rs.qs[0].ms, R.QUESTION_MS);
  assert.equal(g.rs.qs[2].ms, 30000);
  g.next(); g.next();                            // f1 topic -> question
  assert.equal(g.rs.deadline - g.now, 20000);
  g.closeByTick(); g.next(); g.next();           // reveal -> f2 topic -> question
  g.closeByTick(); g.next(); g.next();           // f3 question
  assert.equal(g.rs.qs[g.rs.i].id, 'f3');
  assert.equal(g.rs.deadline - g.now, 30000);
  assert.equal(R.phoneFor(g.rs, g.ctx(), 't1').msLeft, 30000);
  g.now += 25000; g.do({ type: 'r5/tick' });
  assert.equal(g.rs.phase, 'question', 'still open after 25 s');
  g.ord('t1', [1, 3, 0, 2]);
  assert.ok(g.rs.answers.t1, 'answer at 25 s accepted');
  g.now += 5000; g.do({ type: 'r5/tick' });
  assert.equal(g.rs.phase, 'reveal');
  // bad values fall back to 20 s; a state saved before timeSec (no ms) also gets 20 s
  const bad = R.init({ questions: [{ ...CONTENT.questions[0], timeSec: 2 }, { ...CONTENT.questions[1], timeSec: 'x' }] });
  assert.deepEqual(bad.qs.map((q) => q.ms), [20000, 20000]);
  const old = game();
  delete old.rs.qs[0].ms;
  old.next(); old.next();
  assert.equal(old.rs.deadline - old.now, 20000);
});

test('real final.json: the order question has 30 s', async () => {
  const fs = await import('node:fs/promises');
  const raw = JSON.parse(await fs.readFile(new URL('../content/final.json', import.meta.url), 'utf8'));
  const rs = R.init(raw);
  for (const q of rs.qs) assert.equal(q.ms, q.type === 'order' ? 30000 : 20000, q.id);
});

// ---- r2r5-v2 08.12: «Ва-банк», practice bet, 3 questions, bed key
const PRACTICE = { topic: 'Тренировка', q: 'Сколько будет 2 + 2?', options: ['3', '4', '5', '22'], correct: 1, maxBet: 3, timeSec: 15 };

test('practice bet: topic «Тренировка» -> 15 s question -> answer screen; never touches the score', () => {
  const g = game({ content: { ...CONTENT, practice: PRACTICE }, base: { t1: 4, t2: 4, t3: 1 } });
  g.next();
  assert.equal(g.rs.phase, 'topic');
  assert.equal(g.rs.p, true);
  const bv = R.phoneFor(g.rs, g.ctx(), 't1');
  assert.deepEqual([bv.view, bv.qid, bv.topic, bv.max], ['bet', 'p0', 'Тренировка', 3]);
  g.bet('t1', 3); g.bet('t2', 2);
  assert.deepEqual(R.answered(g.rs).sort(), ['t1', 't2']);
  g.next();
  assert.equal(g.rs.phase, 'question');
  assert.equal(g.rs.deadline - g.now, 15000);
  assert.deepEqual(g.rs.stakes, { t1: 3, t2: 2, t3: 1 });
  assert.equal(R.publicHost(g.rs).answer, null);
  g.ans('t1', 1); g.ans('t2', 0);
  const r = g.ans('t3', 1);
  assert.equal(g.rs.phase, 'reveal');
  assert.deepEqual(r.score, []);
  assert.deepEqual(g.log, [], 'practice gives no points');
  assert.deepEqual(g.rs.pts, {});
  assert.deepEqual(g.scores(), { t1: 4, t2: 4, t3: 1 });
  assert.match(R.phoneFor(g.rs, g.ctx(), 't1').text, /Тренировка: было бы \+3/);
  assert.match(R.phoneFor(g.rs, g.ctx(), 't2').text, /было бы −2/);
  assert.equal(R.publicHost(g.rs).practice, true);
  g.next();
  assert.equal(g.rs.phase, 'topic');
  assert.equal(g.rs.p, false);
  assert.equal(g.rs.qs[g.rs.i].id, 'f1');
  assert.deepEqual(g.rs.bets, {}, 'practice bets do not carry over');
  g.next();
  assert.deepEqual(g.rs.stakes, { t1: 1, t2: 1, t3: 1 });
  g.closeByTick();
  assert.deepEqual(g.scores(), { t1: 3, t2: 3, t3: 0 });
});

test('practice: skipped in live mode and when content has none; award ignored on it', () => {
  const live = game({ live: true, content: { ...CONTENT, practice: PRACTICE } });
  live.next();
  assert.equal(live.rs.p, false);
  assert.equal(live.rs.qs[live.rs.i].id, 'f1');
  const none = game();
  none.next();
  assert.equal(none.rs.p, false);
  const g = game({ content: { ...CONTENT, practice: PRACTICE } });
  g.next(); g.next(); g.closeByTick();
  g.live = true;
  assert.deepEqual(g.do({ type: 'r5/award', team: 't1' }).score, []);
});

test('«Ва-банк»: title, B key, key hints; real final.json has 3 questions + practice + tiebreak', async () => {
  assert.equal(R.title, 'Ва-банк');
  assert.equal(R.keys.b, 'r5/bed');
  assert.equal(R.keys['И'], 'r5/bed');
  const g = game();
  g.do({ type: 'r5/bed' });
  assert.equal(g.rs.bed, 1);
  assert.ok(R.keyHints(g.rs, {}).includes('B — фоновая музыка'));
  const fs = await import('node:fs/promises');
  const raw = JSON.parse(await fs.readFile(new URL('../content/final.json', import.meta.url), 'utf8'));
  const rs = R.init(raw);
  assert.equal(rs.qs.length, 3);
  assert.equal(rs.practice.q, 'Сколько будет 2 + 2?');
  assert.equal(rs.practice.topic, 'Тренировка');
  assert.ok(rs.tbs.length >= 1);
  assert.match(R.phoneFor(rs, {}, null).text, /^Ва-банк/);
  const src = await fs.readFile(new URL('../js/rounds/r5-final.js', import.meta.url), 'utf8');
  assert.equal((src.match(/Финал со ставками/g) || []).length, 1, 'only in the header comment');
});
