import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as r3c from '../js/rounds/r3-croc.js';

const teams3 = [
  { id: 't1', name: 'Мандарины', color: '#FF8F00' },
  { id: 't2', name: 'Ёлки', color: '#2E9E4F' },
  { id: 't3', name: 'Снежинки', color: '#2F80ED' },
];
const content = { words: Array.from({ length: 20 }, (_, i) => ({ w: `слово${i + 1}`, lang: i % 5 ? 'ru' : 'kz', level: i % 2 ? 'all' : 'kid', ru: i % 5 ? undefined : `перевод${i + 1}` })) };

function deepFreeze(o) { if (o && typeof o === 'object') { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); } return o; }
const ctx = (now = 1000, teams = teams3) => ({ now, teams, live: false });
const go = (rs, type, extra = {}, now = 1000, teams = teams3) => r3c.reduce(deepFreeze(rs), { type, ...extra }, ctx(now, teams));

// intro -> ready (t=1000) -> show (t=2000)
function showing(c = content, turns) {
  let rs = r3c.init(c);
  if (turns) rs = go(rs, 'r3c/turns', { n: turns }).rs;
  rs = go(rs, 'r3c/next', {}, 1000).rs;
  return go(rs, 'r3c/next', {}, 2000).rs;
}

test('module exports follow the contract', () => {
  assert.equal(r3c.id, 'r3c');
  assert.equal(r3c.title, 'Крокодил');
  assert.equal(r3c.usesPhones, false);
  for (const f of ['init', 'reduce', 'publicPhone', 'publicHost', 'render', 'done']) assert.equal(typeof r3c[f], 'function', f);
  assert.equal(r3c.keys[' '], 'r3c/next');
  assert.equal(r3c.keys.Enter, 'r3c/got');
  assert.equal(r3c.keys.x, 'r3c/skip'); assert.equal(r3c.keys['ч'], 'r3c/skip');
  for (const k of ['1', '2', '3', '4', 'Backspace', 'r', 'R', 'p', 'P', 's', 'S', 'l', 'L', 'm', 'M', 'Escape', 'к', 'з', 'ы', 'д', 'ь']) {
    assert.equal(r3c.keys[k], undefined, `shell global key ${k} must stay free`);
  }
});

test('init: cleans words, keeps lang/level/ru, intro with 2 turns per team', () => {
  const rs = r3c.init({ words: [{ w: '  пингвин ' }, null, { w: '' }, { w: 'аю', lang: 'kz', level: 'kid', ru: 'медведь' }] });
  assert.equal(rs.phase, 'intro');
  assert.equal(rs.turns, r3c.DEFAULT_TURNS);
  assert.deepEqual(rs.words, [{ w: 'пингвин', lang: 'ru', level: 'all', ru: '' }, { w: 'аю', lang: 'kz', level: 'kid', ru: 'медведь' }]);
  assert.deepEqual(r3c.init(content).deck, r3c.init(content).deck, 'deterministic');
  assert.equal(r3c.init(undefined).words.length, 0);
});

test('intro: turns per team setting is clamped 1..5', () => {
  let rs = r3c.init(content);
  rs = go(rs, 'r3c/more').rs; assert.equal(rs.turns, 3);
  rs = go(rs, 'r3c/less').rs; rs = go(rs, 'r3c/less').rs; assert.equal(rs.turns, 1);
  assert.equal(go(rs, 'r3c/less').rs, rs, 'no change below 1 returns the same object');
  rs = go(rs, 'r3c/turns', { n: 99 }).rs; assert.equal(rs.turns, r3c.MAX_TURNS);
  rs = go(rs, 'r3c/turns', { delta: -2 }).rs; assert.equal(rs.turns, 3);
});

test('start: needs teams; plan = teams in order, turns times; word hidden until show', () => {
  const rs0 = r3c.init(content);
  assert.equal(go(rs0, 'r3c/next', {}, 1000, []).rs, rs0, 'no teams -> nothing');
  const rs = go(rs0, 'r3c/next').rs;
  assert.equal(rs.phase, 'ready');
  assert.deepEqual(rs.plan, ['t1', 't2', 't3', 't1', 't2', 't3']);
  const h = r3c.publicHost(rs, ctx());
  assert.equal(h.view, 'croc'); assert.equal(h.team, 't1');
  assert.equal(h.word, null); assert.equal(h.q, null);
  assert.equal(go(rs, 'r3c/got').rs, rs, 'got before the turn starts does nothing');
  assert.equal(go(rs, 'r3c/next', {}, 1200).rs, rs, 'second Space within 700 ms ignored');
});

test('show: word only on the host remote, timer 60 s, phone gets a wait view', () => {
  const rs = showing();
  assert.equal(rs.phase, 'show');
  assert.equal(rs.deadline, 2000 + r3c.TURN_MS);
  const h = r3c.publicHost(rs, ctx(12000));
  assert.equal(h.word, rs.words[rs.deck[0]].w);
  assert.equal(h.q, h.word);
  assert.equal(h.msLeft, 50000);
  assert.equal(h.skipsLeft, 2); assert.equal(h.got, 0);
  const p = r3c.publicPhone(rs, ctx());
  assert.equal(p.view, 'wait');
  assert.match(p.text, /Мандарины/);
  assert.ok(!p.text.includes(h.word), 'captain phones never get the word');
});

test('kz word: remote gets the Russian hint', () => {
  const c = { words: [{ w: 'аю', lang: 'kz', level: 'kid', ru: 'медведь' }] };
  const h = r3c.publicHost(showing(c), ctx(2500));
  assert.equal(h.word, 'аю'); assert.equal(h.hint, 'медведь'); assert.equal(h.lang, 'kz');
});

test('got: +1 to the current team at once, next word, timer keeps running; double press ignored', () => {
  let rs = showing();
  const w0 = rs.cur;
  let r = go(rs, 'r3c/got', {}, 5000);
  assert.deepEqual(r.score, [{ team: 't1', pts: 1, note: `крокодил: «${rs.words[w0].w}»` }]);
  rs = r.rs;
  assert.notEqual(rs.cur, w0);
  assert.equal(rs.deadline, 2000 + r3c.TURN_MS);
  assert.equal(rs.tally.t1, 1);
  r = go(rs, 'r3c/got', {}, 5300);
  assert.equal(r.rs, rs, 'second got within 600 ms (keyboard + remote) ignored');
  assert.deepEqual(r.score, []);
  rs = go(rs, 'r3c/got', {}, 6000).rs;
  assert.equal(r3c.publicHost(rs, ctx(6000)).got, 2);
  assert.equal(go(rs, 'r3c/next', {}, 9000).rs, rs, 'Space during a turn does nothing');
});

test('skip: no points, max 2 per turn', () => {
  let rs = showing();
  let r = go(rs, 'r3c/skip', {}, 3000);
  assert.deepEqual(r.score, []);
  rs = r.rs; assert.equal(rs.skips, 1);
  rs = go(rs, 'r3c/skip', {}, 4000).rs; assert.equal(rs.skips, 2);
  assert.equal(go(rs, 'r3c/skip', {}, 5000).rs, rs, 'third skip ignored');
  assert.equal(r3c.publicHost(rs, ctx(5000)).skipsLeft, 0);
  assert.deepEqual(rs.log.map(x => x.ok), [false, false]);
});

test('tick ends the turn at the deadline; the word is gone from the remote; words shown on TV', () => {
  let rs = showing();
  rs = go(rs, 'r3c/got', {}, 3000).rs;
  rs = go(rs, 'r3c/skip', {}, 4000).rs;
  assert.equal(go(rs, 'r3c/tick', {}, 61999).rs, rs, 'tick before the deadline: same object');
  rs = go(rs, 'r3c/tick', {}, 62000).rs;
  assert.equal(rs.phase, 'end');
  assert.deepEqual(rs.log.map(x => x.ok), [true, false, false], 'got, skipped, not finished');
  const h = r3c.publicHost(rs, ctx(62000));
  assert.equal(h.word, null); assert.equal(h.q, null); assert.equal(h.msLeft, null);
  assert.equal(h.got, 1);
  assert.equal(go(rs, 'r3c/got', {}, 62100).rs, rs, 'got after time-up ignored');
  assert.equal(go(rs, 'r3c/next', {}, 62500).rs, rs, 'Space within 1 s after time-up ignored');
  rs = go(rs, 'r3c/next', {}, 64000).rs;
  assert.equal(rs.phase, 'ready');
  assert.equal(r3c.teamOfTurn(rs), 't2');
  assert.equal(rs.history.length, 1);
  assert.deepEqual(rs.history[0].team, 't1');
});

test('undo takes back the last guessed word of the turn', () => {
  let rs = showing();
  rs = go(rs, 'r3c/got', {}, 3000).rs;
  rs = go(rs, 'r3c/got', {}, 4000).rs;
  let r = go(rs, 'r3c/undo', {}, 5000);
  assert.equal(r.score.length, 1); assert.equal(r.score[0].pts, -1); assert.equal(r.score[0].team, 't1');
  rs = r.rs;
  assert.equal(rs.tally.t1, 1);
  assert.deepEqual(rs.log.map(x => x.ok), [true, false]);
  rs = go(rs, 'r3c/tick', {}, 70000).rs;
  r = go(rs, 'r3c/undo', {}, 70100);            // also on the end screen
  assert.equal(r.rs.tally.t1, 0);
  assert.deepEqual(go(r.rs, 'r3c/undo', {}, 70200).score, [], 'nothing left to undo');
});

test('whole round: every team plays its turns, points add up, final + done', () => {
  let rs = r3c.init(content);
  rs = go(rs, 'r3c/turns', { n: 1 }).rs;
  rs = go(rs, 'r3c/next', {}, 1000).rs;
  let now = 1000;
  const sum = {};
  for (let turn = 0; turn < 3; turn++) {
    now += 1000; rs = go(rs, 'r3c/next', {}, now).rs;
    assert.equal(rs.phase, 'show');
    for (let k = 0; k <= turn; k++) {
      now += 1000;
      const r = go(rs, 'r3c/got', {}, now);
      for (const s of r.score) sum[s.team] = (sum[s.team] || 0) + s.pts;
      rs = r.rs;
    }
    now = rs.deadline; rs = go(rs, 'r3c/tick', {}, now).rs;
    assert.equal(rs.phase, 'end');
    assert.equal(r3c.done(rs), false);
    now += 2000; rs = go(rs, 'r3c/next', {}, now).rs;
  }
  assert.equal(rs.phase, 'final');
  assert.equal(r3c.done(rs), true);
  assert.deepEqual(sum, { t1: 1, t2: 2, t3: 3 });
  assert.deepEqual(rs.tally, sum);
  assert.equal(rs.history.length, 3);
  assert.equal(go(rs, 'r3c/next', {}, now + 5000).rs, rs, 'final is the end');
  assert.match(r3c.publicPhone(rs, ctx()).text, /окончен/);
});

test('deck runs out: remote says so, got still counts (host makes a word up), skip does not', () => {
  const c = { words: [{ w: 'пингвин' }] };
  let rs = showing(c);
  rs = go(rs, 'r3c/got', {}, 3000).rs;
  assert.equal(rs.cur, null);
  const h = r3c.publicHost(rs, ctx(3000));
  assert.match(h.word, /закончились/);
  assert.equal(go(rs, 'r3c/skip', {}, 4000).rs, rs);
  const r = go(rs, 'r3c/got', {}, 5000);
  assert.equal(r.score[0].pts, 1);
  assert.match(r.score[0].note, /своё слово/);
});

test('ignores other rounds\' actions and bad input; never mutates', () => {
  const rs = deepFreeze(showing());
  assert.equal(r3c.reduce(rs, { type: 'r4/next' }, ctx()).rs, rs);
  assert.equal(r3c.reduce(rs, null, ctx()).rs, rs);
  assert.equal(r3c.reduce(null, { type: 'r3c/next' }, ctx()).rs, null);
  assert.doesNotThrow(() => r3c.reduce(rs, { type: 'r3c/got' }, ctx(9000)));
});

test('content/croc.json: 60 words, ~10 Kazakh with Russian hints, levels kid|all, no duplicates', () => {
  const c = JSON.parse(readFileSync(new URL('../content/croc.json', import.meta.url), 'utf8'));
  const rs = r3c.init(c);
  assert.equal(c.words.length, 60);
  assert.equal(rs.words.length, 60);
  const kz = c.words.filter(x => x.lang === 'kz');
  assert.ok(kz.length >= 8 && kz.length <= 12, `kz words: ${kz.length}`);
  for (const x of kz) assert.ok(x.ru, `${x.w} needs a Russian hint`);
  for (const x of c.words) {
    assert.ok(['kid', 'all'].includes(x.level), `${x.w}: level`);
    assert.ok(['ru', 'kz'].includes(x.lang), `${x.w}: lang`);
  }
  assert.ok(c.words.filter(x => x.level === 'kid').length >= 25, 'enough words for 7-year-olds');
  assert.equal(new Set(c.words.map(x => x.w.toLowerCase())).size, 60, 'no duplicates');
});
