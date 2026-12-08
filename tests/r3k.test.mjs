// Round r3k «Кино и мемы»: content, phases, guard, scoring (emoji via r2 logic, shout blocks own).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as k from '../js/rounds/r3k-kino.js';

const content = JSON.parse(readFileSync(new URL('../content/kino.json', import.meta.url), 'utf8'));
const TEAMS = [{ id: 't1', name: 'Мандарины', color: '#FF8F00' }, { id: 't2', name: 'Ёлки', color: '#2E9E4F' }, { id: 't3', name: 'Снежинки', color: '#2F80ED' }];
const T0 = 1_000_000;

function game(c = content, live = false) {
  let rs = k.init(c);
  let now = T0;
  const log = [];
  const ctx = () => ({ now, teams: TEAMS, live });
  const go = (action, dt = 0) => {
    now += dt;
    const r = k.reduce(rs, typeof action === 'string' ? { type: `r3k/${action}` } : action, ctx());
    log.push(...r.score);
    rs = r.rs;
    return r;
  };
  const sum = () => { const s = {}; for (const e of log) s[e.team] = (s[e.team] || 0) + e.pts; return s; };
  return { go, get rs() { return rs; }, get now() { return now; }, ctx, log, sum };
}
const answer = (team, value, qid) => ({ type: 'r3k/phone', team, kind: 'answer', payload: { qid, value }, at: undefined });

// ---------------------------------------------------------------- content

test('content: every item valid, blocks and counts as designed', () => {
  const rs = k.init(content);
  assert.equal(rs.bad, 0, 'no invalid items');
  assert.deepEqual(rs.blocks.map((b) => [b.type, b.items.length]), [['choice', 4], ['words', 4], ['quote', 3], ['words', 2]]);
  assert.equal(rs.blocks[3].lang, 'kz');
  assert.equal(rs.spares, 1);
  assert.equal(rs.phase, 'intro');
});

test('content: sources, years, quote length, Kazakh items flagged with Russian under', () => {
  const ids = new Set();
  for (const b of content.blocks) {
    for (const it of b.items) {
      assert.ok(!ids.has(it.id), `unique id ${it.id}`);
      ids.add(it.id);
      assert.match(it.src, /^https:\/\/ru\.wiki(pedia|quote)\.org\/wiki\/\S+$/, `${it.id} src`);
      assert.ok(it.year >= 1960 && it.year <= 2026, `${it.id} year`);
      assert.ok(k.cleanItem(b.type, it, b.lang), `${it.id} passes cleanItem`);
      if (b.type === 'quote') assert.ok(it.quote.split(/\s+/).length <= 15, `${it.id} ≤ 15 words`);
      if (b.type === 'choice') {
        assert.equal(it.options[it.correct], it.film, `${it.id}: correct option is the film`);
        assert.doesNotMatch(it.emoji, /[\p{L}\p{N}]/u);
      }
      if (b.lang === 'kz' || it.lang === 'kz') {
        assert.equal(it.lang, 'kz');
        assert.equal(it.needsOwnerCheck, true, `${it.id} needsOwnerCheck`);
        assert.equal(it.ru.length, 3, `${it.id} Russian under Kazakh`);
      }
    }
  }
  // correct answers spread over A–D
  const corr = content.blocks[0].items.map((it) => it.correct).sort();
  assert.deepEqual(corr, [0, 1, 2, 3]);
});

test('content: no emoji film repeats r2 quiz emoji questions', () => {
  const qz = JSON.parse(readFileSync(new URL('../content/quiz.json', import.meta.url), 'utf8'));
  const r2emoji = qz.questions.filter((q) => q.type === 'emoji').map((q) => q.options[q.correct]);
  for (const it of content.blocks[0].items) assert.ok(!r2emoji.includes(it.film), `${it.film} already in r2`);
});

test('init: invalid items skipped and counted; empty content -> empty, done', () => {
  const c = {
    blocks: [
      { type: 'choice', items: [{ id: 'a', emoji: 'abc', options: ['1', '2', '3', '4'], correct: 0, film: 'X', year: 2000, src: 'x' }] },
      { type: 'words', items: [{ id: 'b', words: ['a', 'b'], film: 'X', year: 2000, src: 'x' }, { id: 'c', words: ['a', 'b', 'c'], film: 'Y', year: 2001, src: 'y' }] },
      { type: 'quote', items: [{ id: 'd', quote: 'один два три четыре пять шесть семь восемь девять десять одиннадцать двенадцать тринадцать четырнадцать пятнадцать шестнадцать', film: 'Z', year: 2002, src: 'z' }] },
      { type: 'nope', items: [] },
    ],
  };
  const rs = k.init(c);
  assert.equal(rs.bad, 4);
  assert.equal(rs.blocks.length, 1);
  assert.equal(rs.blocks[0].items[0].id, 'c');
  const e = k.init({});
  assert.equal(e.phase, 'empty');
  assert.ok(k.done(e));
  assert.equal(k.reduce(e, { type: 'r3k/next' }, { now: T0, teams: TEAMS }).rs, e);
});

test('keys: Space/Enter next, digits claimed as award', () => {
  assert.equal(k.keys[' '], 'r3k/next');
  assert.equal(k.keys.Enter, 'r3k/next');
  for (const d of ['1', '2', '3', '4']) assert.equal(k.keys[d], `r3k/award${d}`);
  assert.equal(k.id, 'r3k');
  assert.equal(k.usesPhones, true);
});

// ---------------------------------------------------------------- phases and guard

test('phases: intro -> title -> (3 s) item -> reveal -> ... -> bsum -> ... -> done', () => {
  const g = game();
  g.go('next');
  assert.equal(g.rs.phase, 'title');
  assert.equal(g.rs.b, 0);
  g.go('tick', 2000);
  assert.equal(g.rs.phase, 'title', 'card stays 3 s');
  g.go('tick', 1000);
  assert.equal(g.rs.phase, 'item', 'card closes itself after 3 s');
  assert.equal(g.rs.quiz.phase, 'question');
  const seen = new Set();
  for (let n = 0; n < 400 && !k.done(g.rs); n++) {
    seen.add(g.rs.phase);
    g.go('next', 2000);
  }
  assert.equal(g.rs.phase, 'done');
  for (const p of ['title', 'item', 'reveal', 'bsum']) assert.ok(seen.has(p), p);
  assert.ok(k.done(g.rs));
});

test('guard: a second next within 700 ms is ignored, after 700 ms it steps', () => {
  const g = game();
  g.go('next');
  const a = g.rs;
  assert.equal(g.go('next', 300).rs, a, 'title: double press ignored');
  g.go('next', 400);                       // 700 ms after the title opened
  assert.equal(g.rs.phase, 'item');
  const q = g.rs;
  assert.equal(g.go('next', 200).rs, q, 'choice item: r2 guard');
  // shout block: walk to words item
  while (!(g.rs.phase === 'item' && g.rs.blocks[g.rs.b].type === 'words')) g.go('next', 2000);
  const w = g.rs;
  assert.equal(g.go('next', 100).rs, w, 'shout item: guard right after opening');
  assert.equal(g.go('award1', 100).rs, g.rs, 'award right after opening ignored');
  assert.equal(g.rs.phase, 'item');
  g.go('next', 600);
  assert.equal(g.rs.phase, 'reveal');
  const r = g.rs;
  assert.equal(g.go('next', 699).rs, r, 'reveal guard');
  g.go('next', 1);
  assert.equal(g.rs.phase, 'item');
});

// ---------------------------------------------------------------- emoji block (r2 logic)

function toEmoji(live = false) {
  const g = game(content, live);
  g.go('next');
  g.go('tick', 3000);
  return g;
}

test('emoji: correct +2, fastest correct +1 ⚡, wrong 0; all answered closes', () => {
  const g = toEmoji();
  const it = g.rs.blocks[0].items[0];
  const qid = g.rs.quiz.qs[0].id;
  assert.equal(qid, it.id);
  const v = k.phoneFor(g.rs, g.ctx(), 't1');
  assert.equal(v.view, 'choice');
  assert.equal(v.qid, qid);
  assert.equal(v.n, 4);
  g.go(answer('t2', it.correct, qid), 1000);
  assert.deepEqual(k.answered(g.rs), ['t2']);
  g.go(answer('t1', it.correct, qid), 1000);
  g.go(answer('t3', (it.correct + 1) % 4, qid), 1000);
  assert.equal(g.rs.phase, 'reveal', 'all teams answered -> answer screen');
  assert.deepEqual(g.sum(), { t2: 3, t1: 2 });
  assert.deepEqual(g.rs.bpts[0], { t2: 3, t1: 2 });
  assert.equal(k.phoneFor(g.rs, g.ctx(), 't2').tone, 'good');
  assert.equal(k.phoneFor(g.rs, g.ctx(), 't3').tone, 'bad');
  assert.equal(k.publicHost(g.rs, g.ctx()).answer, `${it.film}, ${it.year}`);
});

test('emoji: deadline tick closes; late and wrong-qid answers ignored; digits ignored in phone mode', () => {
  const g = toEmoji();
  const it = g.rs.blocks[0].items[0];
  g.go(answer('t1', it.correct, 'zzz'), 500);
  assert.deepEqual(k.answered(g.rs), []);
  g.go('tick', 20000);
  assert.equal(g.rs.phase, 'reveal');
  g.go(answer('t1', it.correct, it.id), 100);
  assert.deepEqual(g.sum(), {});
  g.go('award1', 1000);
  assert.deepEqual(g.sum(), {}, 'phone mode: no toggles');
});

test('emoji live mode: phones wait, digits on the answer toggle ±2', () => {
  const g = toEmoji(true);
  assert.equal(k.phoneFor(g.rs, g.ctx(), 't1').view, 'wait');
  g.go('next', 2000);
  assert.equal(g.rs.phase, 'reveal');
  g.go('award2', 100);
  assert.deepEqual(g.sum(), { t2: 2 });
  g.go('award2', 100);
  assert.deepEqual(g.sum(), { t2: 0 });
});

// ---------------------------------------------------------------- shout blocks

function toBlock(type, lang = 'ru') {
  const g = game();
  for (let n = 0; n < 200; n++) {
    const bl = g.rs.blocks[g.rs.b];
    if (g.rs.phase === 'item' && bl && bl.type === type && bl.lang === lang) return g;
    g.go('next', 2000);
  }
  throw new Error('block not reached');
}

test('words: digit in the first 10 s = +2 and the answer opens', () => {
  const g = toBlock('words');
  const it = k.itemOf(g.rs);
  assert.equal(k.publicHost(g.rs, g.ctx()).answer, null, 'no answer before reveal');
  assert.ok(!JSON.stringify(k.publicHost(g.rs, g.ctx())).includes(it.film), 'film not in publicHost before reveal');
  assert.equal(k.priceAt(g.rs, g.now + 5000), 2);
  const r = g.go('award2', 5000);
  assert.deepEqual(r.score, [{ team: 't2', pts: 2, note: it.id }]);
  assert.equal(g.rs.phase, 'reveal');
  assert.equal(g.rs.price, 2);
  assert.match(k.publicHost(g.rs, g.ctx()).answer, new RegExp(it.film.replace(/[!?(),.]/g, '.')));
  // same digit again at once = double press, ignored; later = take back
  g.go('award2', 300);
  assert.deepEqual(g.sum(), { t2: 2 });
  g.go('award3', 100);
  assert.deepEqual(g.sum(), { t2: 2, t3: 2 }, 'another team at the same price');
  g.go('award2', 1000);
  assert.deepEqual(g.sum(), { t2: 0, t3: 2 }, 'toggle off');
  assert.deepEqual(g.rs.marks, ['t3']);
  assert.equal(k.phoneFor(g.rs, g.ctx(), 't3').tone, 'good');
});

test('words: after 10 s the price is 1; Space reveal fixes the price; timeout reveals with price 1', () => {
  let g = toBlock('words');
  g.go('award1', 10000);
  assert.deepEqual(g.sum(), { t1: 1 });
  assert.equal(g.rs.price, 1);

  g = toBlock('words');
  g.go('next', 4000);                       // host opens the answer at 4 s
  assert.equal(g.rs.price, 2);
  g.go('award3', 8000);                     // marks later on the answer screen: still 2
  assert.deepEqual(g.sum(), { t3: 2 });

  g = toBlock('words');
  g.go('tick', 19000);
  assert.equal(g.rs.phase, 'item');
  g.go('tick', 1000);
  assert.equal(g.rs.phase, 'reveal');
  assert.equal(g.rs.price, 1);
  assert.deepEqual(g.rs.marks, []);
});

test('quote: +1 flat; phones wait during the item', () => {
  const g = toBlock('quote');
  assert.equal(k.phoneFor(g.rs, g.ctx(), 't1').view, 'wait');
  assert.deepEqual(k.answered(g.rs), []);
  g.go('award1', 2000);
  assert.deepEqual(g.sum(), { t1: 1 });
  assert.equal(g.rs.price, 1);
});

test('kazakh block: kz words with Russian under, answer with year', () => {
  const g = toBlock('words', 'kz');
  const it = k.itemOf(g.rs);
  assert.equal(it.lang, 'kz');
  assert.equal(it.ru.length, 3);
  assert.ok(it.check);
  assert.ok(k.publicHost(g.rs, g.ctx()).q.includes(it.ru[0]));
  g.go('award1', 1000);
  assert.ok(k.publicHost(g.rs, g.ctx()).answer.includes(String(it.year)));
});

test('award ignored outside items, for unknown teams and digits above team count', () => {
  const g = game();
  assert.equal(g.go('award1').rs.phase, 'intro');
  const g2 = toBlock('words');
  const before = g2.rs;
  assert.equal(g2.go('award4', 2000).rs, before, '3 teams: digit 4 does nothing');
  assert.equal(g2.go({ type: 'r3k/award', team: 'tx' }, 10).rs, before);
  g2.go({ type: 'r3k/award', team: 't2' }, 10);
  assert.deepEqual(g2.sum(), { t2: 2 }, 'remote-style award with team id');
});

test('full game: block sums and round points add up; summary order', () => {
  const g = game();
  g.go('next');
  g.go('tick', 3000);
  // emoji: t1 right on every question
  for (let q = 0; q < 4; q++) {
    const it = k.itemOf(g.rs);
    g.go(answer('t1', it.correct, it.id), 1600);
    g.go('next', 1600);                     // close (≥1.5 s)
    g.go('next', 800);                      // next question / block summary
  }
  assert.equal(g.rs.phase, 'bsum');
  assert.deepEqual(g.rs.bpts[0], { t1: 12 });
  g.go('next', 800);                        // words title
  g.go('tick', 3000);
  g.go('award2', 1000);                     // +2
  assert.deepEqual(g.rs.bpts[1], { t2: 2 });
  while (g.rs.phase !== 'done') g.go('next', 800);
  assert.deepEqual(g.rs.pts, { t1: 12, t2: 2 });
  assert.deepEqual(k.roundPoints(g.rs, {}), { t1: 12, t2: 2 });
  assert.deepEqual(k.roundPoints(g.rs, { srcScores: { r3k: { t1: 10 } } }), { t1: 10 }, 'shell totals win (after Backspace)');
  assert.equal(k.phoneFor(g.rs, g.ctx(), 't1').view, 'wait');
});

test('publicHost never carries the film before the reveal', () => {
  const g = game();
  for (let n = 0; n < 300 && !k.done(g.rs); n++) {
    const h = k.publicHost(g.rs, g.ctx());
    const it = k.itemOf(g.rs);
    if (g.rs.phase !== 'reveal') {
      assert.equal(h.answer, null);
      if (it && it.type !== 'choice') assert.ok(!JSON.stringify(h).includes(it.film), `${it.id} leaks`);
    } else assert.ok(h.answer);
    g.go('next', 2000);
  }
});

test('reduce is pure: input state not mutated', () => {
  const g = toBlock('words');
  const snap = JSON.stringify(g.rs);
  const rs = g.rs;
  k.reduce(rs, { type: 'r3k/award1' }, { now: g.now + 2000, teams: TEAMS });
  k.reduce(rs, { type: 'r3k/next' }, { now: g.now + 2000, teams: TEAMS });
  assert.equal(JSON.stringify(rs), snap);
});
