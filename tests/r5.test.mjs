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
// oprac = true: stop on the ordering rules card; default: walk through the ordering practice (not counted)
function game({ live = false, base = { t1: 0, t2: 0, t3: 0 }, content = CONTENT, oprac = false } = {}) {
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
  g.next = () => {
    g.now += 2000;
    const r = g.do({ type: 'r5/next' });
    if (!oprac && g.rs.phase === 'oprac') for (let k = 0; k < 3; k++) { g.now += 2000; g.do({ type: 'r5/next' }); }
    return r;
  };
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
  assert.equal(R.phoneFor(g.rs, g.ctx(), 't1').text, '+3 · правильно (ставка 3)');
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

// battle 08.12: r5 is mid-game — no tiebreak, no game standings; the round ends on its own summary
test('after the last reveal -> done (round summary), even on a tie for first; phones get the round total', () => {
  const g = game({ base: { t1: 10, t2: 10, t3: 2 } });
  playToEnd(g, [{ t1: 2, t2: 2 }, { t1: 0, t2: 0 }, { t1: [1, 3, 0, 2], t2: [1, 3, 0, 2] }]);
  assert.equal(g.scores().t1, g.scores().t2);
  g.next();
  assert.equal(g.rs.phase, 'done');
  assert.equal(R.done(g.rs), true);
  assert.deepEqual(g.rs.pts, { t1: 3, t2: 3, t3: -3 });
  assert.equal(R.phoneFor(g.rs, g.ctx(), 't1').text, 'Ставки сыграны: +3 очка за этот раунд. Смотрите на экран');
  assert.equal(R.phoneFor(g.rs, g.ctx(), 't3').tone, 'bad');
  assert.match(R.publicHost(g.rs, g.ctx()).now, /Итоги ставок/);
});

test('old saves: final standings or a tiebreak in progress still end in done', () => {
  const g = game({ base: { t1: 4, t2: 4, t3: 0 } });
  playToEnd(g, []);
  g.rs = { ...g.rs, phase: 'final', shown: 1 };
  g.next();
  assert.equal(g.rs.phase, 'done');
  const t = game({ base: { t1: 4, t2: 4, t3: 0 } });
  playToEnd(t, []);
  t.rs = { ...t.rs, phase: 'tbintro', tbi: 0, tbTeams: ['t1', 't2'] };
  t.next();
  assert.equal(t.rs.phase, 'tbq');
  t.num('t1', 360); t.num('t2', 400);
  assert.equal(t.rs.phase, 'tbreveal');
  assert.deepEqual(t.rs.marks, ['t1']);
  t.next();
  assert.equal(t.rs.phase, 'done');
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
  assert.match(R.phoneFor(g.rs, g.ctx(), 't1').text, /Тренировка: ставка 3 → было бы \+3/);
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

test('«Битва поколений · ставки»: title, B key, key hints; real final.json has questions + practice', async () => {
  assert.equal(R.title, 'Битва поколений · ставки');
  assert.equal(R.keys.b, 'r5/bed');
  assert.equal(R.keys['И'], 'r5/bed');
  const g = game();
  g.do({ type: 'r5/bed' });
  assert.equal(g.rs.bed, 1);
  assert.ok(R.keyHints(g.rs, {}).includes('B — фоновая музыка'));
  const fs = await import('node:fs/promises');
  const raw = JSON.parse(await fs.readFile(new URL('../content/final.json', import.meta.url), 'utf8'));
  const rs = R.init(raw);
  assert.ok(rs.qs.length >= 3);
  assert.ok(rs.practice && rs.practice.topic === 'Тренировка');
  assert.match(R.phoneFor(rs, {}, null).text, /^Битва поколений · ставки/);
  const src = await fs.readFile(new URL('../js/rounds/r5-final.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /Финал|финал|Итоги игры|Финальный счёт|Ва-банк|Счёт перед/, 'the word «финал» never shows (owner 08.12)');
});

// ---- battle 08.12: ordering warning + practice right before the first order question
test('order practice: rules card -> practice ordering (not counted) -> topic of the order question; once', () => {
  const g = game({ oprac: true, content: { ...CONTENT, practice: PRACTICE }, base: { t1: 1, t2: 1, t3: 1 } });
  g.next(); g.next(); g.closeByTick();            // practice bet -> practice question -> reveal
  for (let k = 0; k < 2; k++) { g.next(); g.next(); g.closeByTick(); }
  const before = g.scores();
  g.next();
  assert.equal(g.rs.phase, 'oprac');
  assert.match(R.phoneFor(g.rs, g.ctx(), 't1').text, /по порядку/);
  assert.match(R.publicHost(g.rs, g.ctx()).say, /по порядку/);
  g.next();
  assert.equal(g.rs.phase, 'question');
  assert.equal(g.rs.p, 'order');
  assert.equal(R.cur(g.rs).id, 'po');
  assert.equal(g.rs.deadline - g.now, 30000);
  const v = R.phoneFor(g.rs, g.ctx(), 't1');
  assert.deepEqual([v.view, v.qid, v.items, v.practice], ['order', 'po', ['3', '1', '4', '2'], true]);
  assert.match(v.hint, /от меньшего к большему/);
  g.ord('t1', [1, 3, 0, 2], 'po'); g.ord('t2', [0, 1, 2, 3], 'po');
  g.closeByTick();
  assert.equal(g.rs.phase, 'reveal');
  assert.deepEqual(g.rs.marks, ['t1']);
  assert.deepEqual(g.scores(), before, 'ordering practice gives no points');
  assert.match(R.phoneFor(g.rs, g.ctx(), 't1').text, /порядок верный/);
  assert.match(R.phoneFor(g.rs, g.ctx(), 't3').text, /ответа не было/);
  g.next();
  assert.equal(g.rs.phase, 'topic');
  assert.equal(g.rs.p, false);
  assert.equal(R.cur(g.rs).id, 'f3');
  assert.equal(R.phoneFor(g.rs, g.ctx(), 't1').hint, 'Этот вопрос — расставить по порядку');
  g.next(); g.ord('t1', [1, 3, 0, 2]); g.closeByTick();
  assert.equal(g.scores().t1 - before.t1, 1, 'the real order question counts (default bet 1)');
  assert.equal(g.rs.odone, true);
});

test('order practice: none in live mode, none without an order question, none with practiceOrder:false; custom one', () => {
  const live = game({ live: true, oprac: true });
  for (let k = 0; k < 2; k++) { live.next(); live.next(); live.closeByTick(); }
  live.next();
  assert.equal(live.rs.phase, 'topic');
  assert.equal(R.init({ questions: CONTENT.questions.slice(0, 2) }).opractice, null);
  assert.equal(R.init({ ...CONTENT, practiceOrder: false }).opractice, null);
  const c = R.init({ ...CONTENT, practiceOrder: { q: 'По алфавиту', options: ['в', 'а', 'б'], correct: [1, 2, 0], timeSec: 20 } });
  assert.deepEqual([c.opractice.q, c.opractice.options.length, c.opractice.ms], ['По алфавиту', 3, 20000]);
  const first = game({ oprac: true, content: { questions: [CONTENT.questions[2], CONTENT.questions[0]] } });
  first.next();
  assert.equal(first.rs.phase, 'oprac', 'order question first: the card comes right after the rules');
  assert.equal(first.rs.i, -1);
});

test('hold: question timer frozen and shifted, no bets / answers while held, phones «Пауза»', () => {
  const g = game();
  g.next();
  g.do({ type: 'r5/hold', on: true });
  g.bet('t1', 3);
  assert.deepEqual(g.rs.bets, {}, 'no bet while held');
  assert.match(R.phoneFor(g.rs, g.ctx(), 't1').text, /Пауза/);
  g.do({ type: 'r5/hold', on: false });
  g.bet('t1', 3);
  assert.equal(g.rs.bets.t1.bet, 3);
  g.next();
  const d0 = g.rs.deadline;
  g.now += 4000; g.do({ type: 'r5/hold', on: true });
  g.ans('t1', 2);
  assert.equal(g.rs.answers.t1, undefined);
  g.now = d0 + 50000; g.do({ type: 'r5/tick' });
  assert.equal(g.rs.phase, 'question');
  g.do({ type: 'r5/hold', on: false });
  assert.equal(g.rs.deadline, g.now + 16000);
  g.ans('t1', 2);
  assert.ok(g.rs.answers.t1);
  g.now += 1000; g.do({ type: 'r5/hold', on: true });
  g.next();
  assert.equal(g.rs.phase, 'reveal', 'Space while held releases and closes');
  assert.equal(g.rs.hold, 0);
});

test('host lines: now ≤ 60, say ≤ 160 in every phase; never the answer before the reveal', () => {
  const g = game({ oprac: true, content: { ...CONTENT, practice: PRACTICE } });
  const look = () => {
    const h = R.publicHost(g.rs, g.ctx());
    assert.ok(typeof h.now === 'string' && h.now.length > 0 && h.now.length <= 60, h.now);
    assert.ok(typeof h.say === 'string' && h.say.length <= 160, h.say);
    if (g.rs.phase !== 'reveal') assert.equal(h.answer, null);
  };
  look();
  for (let k = 0; k < 30 && !R.done(g.rs); k++) {
    g.next(); look();
    if (g.rs.phase === 'question') { g.do({ type: 'r5/hold', on: true }); look(); g.do({ type: 'r5/hold', on: false }); }
  }
  assert.equal(R.done(g.rs), true);
  look();
  g.live = true; look();
});

