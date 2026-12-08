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
  g.ans = (team, choice, qid = R.cur(g.rs).id, at = g.now) => g.do({ type: 'r2/phone', team, kind: 'answer', payload: { qid, choice }, at });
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
  assert.equal(g.rs.deadline, g.now + R.LOAD_CAP_MS + R.QUESTION_MS, 'fresh timer (waits for the new recording again)');
  assert.equal(g.rs.wait, true);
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

// ---- r2r5-v2 08.12: topics instead of audience labels, 12 + spares, practice question, bed key
const PRACTICE = { q: 'Какого цвета снег?', options: ['Белый', 'Зелёный', 'Синий', 'Оранжевый'], correct: 0, timeSec: 15 };
const WITH_P = { ...CONTENT, practice: PRACTICE };
const LABELS = /для старших|для взрослых|для молодёжи|для детей|для всех/i;

// Minimal DOM stand-in: render() writes HTML strings; we collect them.
function fakeEl() {
  const html = [];
  const win = { setInterval: () => 0, clearInterval() {}, setTimeout: () => 0 };
  const doc = { defaultView: win, getElementById: () => ({}), createElement: () => ({}), head: { appendChild() {} } };
  const el = {
    ownerDocument: doc, html, childElementCount: 0, firstElementChild: null,
    set innerHTML(h) {
      html.push(h);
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

test('practice: intro -> 15 s practice -> answer screen -> q1; practice answers never score', () => {
  const g = game(WITH_P);
  assert.equal(R.phoneFor(g.rs, g.ctx(), 't1').view, 'wait');
  g.next();
  assert.equal(g.rs.phase, 'question');
  assert.equal(g.rs.p, true);
  assert.equal(g.rs.i, -1);
  assert.equal(g.rs.deadline - g.now, 15000);
  const v = R.phoneFor(g.rs, g.ctx(), 't1');
  assert.equal(v.view, 'choice');
  assert.equal(v.qid, 'p0');
  assert.equal(R.publicHost(g.rs).practice, true);
  assert.equal(R.publicHost(g.rs).topic, 'Тренировка');
  assert.equal(R.publicHost(g.rs).answer, null);
  g.ans('t1', 0);
  g.ans('t2', 3);
  assert.deepEqual(R.answered(g.rs).sort(), ['t1', 't2']);
  const r = g.ans('t3', 0);                                   // all answered -> closes
  assert.equal(g.rs.phase, 'reveal');
  assert.deepEqual(r.score, []);
  assert.deepEqual(g.log, [], 'no points from the practice');
  assert.deepEqual(g.rs.pts, {});
  assert.equal(R.phoneFor(g.rs, g.ctx(), 't1').tone, 'good');
  assert.match(R.phoneFor(g.rs, g.ctx(), 't2').text, /Тренировка/);
  assert.equal(g.do({ type: 'r2/spare' }).rs, g.rs);          // X / award do nothing in the practice
  g.live = true;
  assert.deepEqual(g.do({ type: 'r2/award', team: 't2' }).score, []);
  g.live = false;
  g.next();
  assert.equal(g.rs.phase, 'question');
  assert.equal(g.rs.p, false);
  assert.equal(g.rs.i, 0);
  assert.equal(g.rs.qs[0].id, 'q1');
  assert.deepEqual(g.rs.answers, {});
  assert.equal(g.rs.deadline - g.now, R.QUESTION_MS);
  g.ans('t1', 1); g.ans('t2', 1); g.ans('t3', 0);
  assert.equal(g.pts('t1'), 3);
  assert.deepEqual(g.rs.pts, { t1: 3, t2: 2 });
});

test('practice: closes on its own 15 s deadline with no points; skipped in live mode and without content', () => {
  const g = game(WITH_P);
  g.next();
  g.ans('t1', 0);
  g.now = g.rs.deadline;
  assert.deepEqual(g.do({ type: 'r2/tick' }).score, []);
  assert.equal(g.rs.phase, 'reveal');
  assert.deepEqual(g.log, []);
  const live = game(WITH_P, { live: true });
  live.next();
  assert.equal(live.rs.p, false);
  assert.equal(live.rs.qs[live.rs.i].id, 'q1');
  const none = game();
  none.next();
  assert.equal(none.rs.p, false);
  assert.equal(none.rs.i, 0);
});

test('B key: r2/bed only bumps rs.bed (host page toggles the music); keyHints names it', () => {
  assert.equal(R.keys.b, 'r2/bed');
  assert.equal(R.keys['и'], 'r2/bed');
  const g = game();
  const r = g.do({ type: 'r2/bed' });
  assert.equal(g.rs.bed, 1);
  assert.deepEqual(r.score, []);
  assert.ok(R.keyHints(g.rs, {}).includes('B — фоновая музыка'));
});

test('real content/quiz.json: 12 counted questions, 6 spares not played, a topic on every question, practice', async () => {
  const fs = await import('node:fs/promises');
  const raw = JSON.parse(await fs.readFile(new URL('../content/quiz.json', import.meta.url), 'utf8'));
  for (const q of raw.questions) assert.ok(typeof q.topic === 'string' && q.topic.trim(), `topic of ${q.id}`);
  const g = game(raw, { teams: TEAMS });
  assert.equal(g.rs.qs.length, 12);
  assert.equal(g.rs.spares.length, 6);
  assert.ok(g.rs.practice);
  const spareIds = new Set(raw.questions.filter((q) => q.spare).map((q) => q.id));
  const played = [];
  g.next();                                            // practice
  assert.equal(g.rs.p, true);
  g.now += 2000; g.next();                             // practice answer
  for (let k = 0; k < 12; k++) {
    g.next();
    played.push(g.rs.qs[g.rs.i].id);
    g.now += 2000; g.next();
  }
  g.next();
  assert.equal(g.rs.phase, 'done');
  assert.equal(played.length, 12);
  assert.ok(played.every((id) => !spareIds.has(id)), 'spares are never played without X');
  for (let k = 1; k < 12; k++) assert.ok(!(g.rs.qs[k].type === 'audio' && g.rs.qs[k - 1].type === 'audio'), 'no two clips in a row');
});

test('no audience label anywhere: TV screens, phone views, host remote; topic chip on every question', async () => {
  const fs = await import('node:fs/promises');
  const raw = JSON.parse(await fs.readFile(new URL('../content/quiz.json', import.meta.url), 'utf8'));
  for (const live of [false, true]) {
    const g = game(raw, { live });
    const el = fakeEl();
    const texts = [];
    const look = () => {
      R.render(el, g.rs, g.ctx(), { now: () => g.now });
      texts.push(JSON.stringify(R.publicHost(g.rs)), JSON.stringify(R.phoneFor(g.rs, g.ctx(), 't1')), JSON.stringify(R.publicPhone(g.rs, g.ctx())));
    };
    look();
    for (let k = 0; k < 30 && g.rs.phase !== 'done'; k++) {
      g.now += 2000; g.next(); look();
      if (g.rs.phase === 'question' && !g.rs.p) {
        const q = g.rs.qs[g.rs.i];
        assert.ok(el.html[el.html.length - 1].includes(`<div class="rb-pill">${q.topic}</div>`), `topic chip on ${q.id}`);
      }
    }
    g.do({ type: 'r2/spare' }); look();
    texts.push(...el.html, ...R.keyHints(g.rs, g.ctx()));
    for (const t of texts) assert.doesNotMatch(t, LABELS);
    assert.ok(!texts.some((t) => /"for"/.test(t)), 'no `for` field leaves the round');
  }
  const src = await fs.readFile(new URL('../js/rounds/r2-quiz.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, LABELS);
});

// ---- final-fix 08.12: the 20 s of an audio question start when the clip really plays (or at a 6-s loading cap)
test('audio: the timer waits for the clip; r2/tick {clock on} of this play starts the 20 s', () => {
  const g = game(AUDIO);
  g.next();
  const t0 = g.now;
  assert.equal(R.cur(g.rs).id, 'a1');
  assert.equal(g.rs.wait, true, 'audio question opens waiting for its clip');
  assert.equal(g.rs.deadline, t0 + R.LOAD_CAP_MS + R.QUESTION_MS);
  g.now = t0 + 2000; g.do({ type: 'r2/tick' });
  assert.equal(g.rs.wait, true, 'a plain tick before the cap changes nothing');
  assert.equal(g.do({ type: 'r2/tick', clock: { tok: 'old|0|0', on: true } }).rs.wait, true, 'clock of another play is ignored');
  g.now = t0 + 2500; g.do({ type: 'r2/tick', clock: { tok: R.runTok(g.rs), on: true } });
  assert.equal(g.rs.wait, false);
  assert.equal(g.rs.deadline, t0 + 2500 + R.QUESTION_MS, '20 s from the moment the music plays');
  const d = g.rs.deadline;
  g.now += 3000; g.do({ type: 'r2/tick', clock: { tok: R.runTok(g.rs), on: true } });
  assert.equal(g.rs.deadline, d, 'a later clock report does not move the timer');
  g.ans('t1', 1);
  g.now = d - 1; g.do({ type: 'r2/tick' });
  assert.equal(g.rs.phase, 'question');
  g.now = d; g.do({ type: 'r2/tick' });
  assert.equal(g.rs.phase, 'reveal', 'closes 20 s after the music started');
  assert.deepEqual(g.rs.marks, ['t1']);
});

test('audio: a dead clip never blocks — the 20 s start at the 6-s cap; a late clock does not extend them', () => {
  const g = game(AUDIO);
  g.next();
  const t0 = g.now;
  g.do({ type: 'r2/failed', tok: R.runTok(g.rs) });
  assert.equal(g.rs.failed, R.runTok(g.rs), 'the «не играет» report is still taken while waiting');
  g.now = t0 + R.LOAD_CAP_MS - 1; g.do({ type: 'r2/tick' });
  assert.equal(g.rs.wait, true);
  g.now = t0 + R.LOAD_CAP_MS; g.do({ type: 'r2/tick' });
  assert.equal(g.rs.wait, false, 'cap reached: the timer runs');
  assert.equal(g.rs.deadline, t0 + R.LOAD_CAP_MS + R.QUESTION_MS);
  g.now += 4000; g.do({ type: 'r2/tick', clock: { tok: R.runTok(g.rs), on: true } });
  assert.equal(g.rs.deadline, t0 + R.LOAD_CAP_MS + R.QUESTION_MS, 'clip started after the cap: no extra time');
  g.now = g.rs.deadline; g.do({ type: 'r2/tick' });
  assert.equal(g.rs.phase, 'reveal');
});

test('audio: no tick at all — the deadline still holds (cap + 20 s); X / R keep working while waiting', () => {
  const g = game(AUDIO);
  g.next();
  const t0 = g.now;
  g.do({ type: 'r2/replay' });
  assert.equal(g.rs.plays, 1);
  assert.equal(g.rs.wait, true, 'R does not touch the timer');
  assert.equal(g.rs.deadline, t0 + R.LOAD_CAP_MS + R.QUESTION_MS);
  const tokR = R.runTok(g.rs);
  g.now += 1000; g.do({ type: 'r2/spare' });
  assert.equal(g.rs.alt, 1);
  assert.equal(g.rs.wait, true, 'next recording: waits for it again');
  g.do({ type: 'r2/tick', clock: { tok: tokR, on: true } });
  assert.equal(g.rs.wait, true, 'the clock of the replaced recording is stale');
  g.do({ type: 'r2/tick', clock: { tok: R.runTok(g.rs), on: true } });
  assert.equal(g.rs.wait, false);
  assert.equal(g.rs.deadline, g.now + R.QUESTION_MS);
  g.now += 1000; g.do({ type: 'r2/spare' }); g.now += 1000; g.do({ type: 'r2/spare' });
  assert.equal(R.cur(g.rs).id, 'sp', 'spare text question');
  assert.equal(g.rs.wait, false, 'a text question never waits');
  assert.equal(g.rs.deadline, g.now + R.QUESTION_MS);
});

test('text questions and the practice are unchanged: no wait, 20 s / 15 s from the opening', () => {
  const g = game();
  g.next();
  assert.equal(g.rs.wait, false);
  assert.equal(g.rs.deadline, g.now + R.QUESTION_MS);
  assert.equal(R.reduce(g.rs, { type: 'r2/tick', clock: { tok: R.runTok(g.rs), on: true } }, g.ctx()).rs, g.rs, 'clock on a text question: no-op');
  const P = game({ ...CONTENT, practice: { q: 'Тренировка', options: ['a', 'b', 'c', 'd'], correct: 0 } });
  P.next();
  assert.equal(P.rs.p, true);
  assert.equal(P.rs.wait, false);
});

test('audio: the phone countdown never runs out before the host (msLeft = deadline − now, shrinks when the clip starts)', () => {
  const g = game(AUDIO);
  g.next();
  const a = R.phoneFor(g.rs, g.ctx(), 't1').msLeft;
  assert.equal(a, R.LOAD_CAP_MS + R.QUESTION_MS);
  g.now += 1500; g.do({ type: 'r2/tick', clock: { tok: R.runTok(g.rs), on: true } });
  assert.equal(R.phoneFor(g.rs, g.ctx(), 't1').msLeft, R.QUESTION_MS);
});
