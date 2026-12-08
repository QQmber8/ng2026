// Host remote (js/phone/remote.js) panels, CHANGES 08.12 review-fix 4, 5, 12: r0 / r3k panels in Russian,
// r3k shout answer for the host at once (from content/kino.json by id), content fetch retried after a
// failure, «↻ Повтор музыки» only in a round with music. Tiny fake DOM: the remote only writes innerHTML.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as r0 from '../js/rounds/r0-warmup.js';
import * as r3k from '../js/rounds/r3k-kino.js';

const KINO = JSON.parse(readFileSync(new URL('../content/kino.json', import.meta.url), 'utf8'));
const TEAMS = [{ id: 't1', name: 'Мандарины', color: '#FF8F00' }, { id: 't2', name: 'Ёлки', color: '#2E9E4F' }, { id: 't3', name: 'Снежинки', color: '#2F80ED' }];

globalThis.document = { body: { style: { setProperty() {} } } };
globalThis.window = { addEventListener() {}, confirm: () => true };
const fakeEl = () => ({ innerHTML: '', addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; } });
const { createRemote } = await import('../js/phone/remote.js');

function remote(state) {
  const els = { barL: fakeEl(), barR: fakeEl(), main: fakeEl(), foot: fakeEl() };
  let s = state;
  const r = createRemote({ room: 'K7QX2P', hostKey: 'hk3m9q2x7a', els, send() {}, getState: () => s, info: () => ({}) });
  return { els, set(v) { s = v; }, html() { r.render(); return els.main.innerHTML; } };
}
const base = (extra) => ({ seq: 5, ctlSeq: 5, room: 'K7QX2P', screen: 'round', live: false, teams: TEAMS, scores: { t1: 0, t2: 0, t3: 0 }, ...extra });
const tick = () => new Promise((res) => setTimeout(res, 0));
const ENGLISH = /\b(step|title|item|bsum|reveal|intro|done)\b/;
const textOnly = (h) => h.replace(/<[^>]*>/g, ' ');

test('r0 warm-up has its own panel in Russian; no music replay button', () => {
  let rs = r0.init({});
  const ctx = { now: 5000, teams: TEAMS };
  const r = remote(base({ roundId: 'r0', roundTitle: r0.title, hostRemote: r0.publicHost(rs, ctx) }));
  let h = r.html();
  assert.match(h, /шаг 1 из \d/);
  assert.match(h, /без очков/);
  assert.doesNotMatch(textOnly(h), ENGLISH);
  assert.doesNotMatch(h, /Повтор музыки/);
  rs = { ...rs, phase: 'done' };
  r.set(base({ roundId: 'r0', roundTitle: r0.title, hostRemote: r0.publicHost(rs, ctx) }));
  h = r.html();
  assert.match(h, /Разминка окончена/);
  assert.doesNotMatch(textOnly(h), ENGLISH);
});

test('r3k shout block: the host sees film + year at once (kino.json by id, retried after a failed fetch); Russian phases', async () => {
  const realFetch = globalThis.fetch;
  const realNow = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    if (calls === 1) throw new Error('offline');
    return { ok: true, json: async () => KINO };
  };
  try {
    let rs = r3k.init(KINO);
    const ctx = { now: 1000, teams: TEAMS };
    const wb = rs.blocks.findIndex((b) => b.type === 'words');
    assert.ok(wb >= 0, 'kino.json has a words block');
    rs = { ...rs, phase: 'title', b: wb, i: -1, at: 0, deadline: 0, quiz: null, marks: [], price: 0 };
    rs = r3k.reduce(rs, { type: 'r3k/tick' }, ctx).rs;
    assert.equal(rs.phase, 'item');
    const hr = r3k.publicHost(rs, ctx);
    assert.equal(hr.answer, null, 'hostRemote itself carries no answer before the reveal');
    const it = KINO.blocks.find((b) => b.type === 'words').items.find((x) => x.id === hr.id);
    assert.ok(it, 'publicHost carries the item id');
    const r = remote(base({ roundId: 'r3k', roundTitle: r3k.title, hostRemote: hr }));
    let h = r.html();
    await tick(); await tick();
    assert.equal(calls, 1);
    h = r.html();
    assert.doesNotMatch(h, new RegExp(it.film), 'first fetch failed: no answer yet');
    now += 3000; h = r.html(); await tick();
    assert.equal(calls, 1, 'no retry before CONTENT_RETRY_MS');
    now += 5000; h = r.html(); await tick(); await tick();
    assert.equal(calls, 2, 'retried');
    h = r.html();
    assert.ok(h.includes(it.film) && h.includes(String(it.year)), 'film + year shown to the host');
    assert.match(h, /Вопрос на экране/);
    assert.match(h, /r3k\/award/, 'team buttons award the round');
    assert.doesNotMatch(textOnly(h), ENGLISH);
    assert.doesNotMatch(h, /Повтор музыки/);
  } finally {
    globalThis.fetch = realFetch;
    Date.now = realNow;
  }
});

test('«↻ Повтор музыки» only while r1 / r2 is on the round screen', () => {
  const r = remote(base({ screen: 'lobby', roundId: 'r1', roundTitle: 'Угадай мелодию', hostRemote: null }));
  assert.doesNotMatch(r.html(), /Повтор музыки/, 'lobby after r1: no replay');
  r.set(base({ screen: 'round', roundId: 'r1', roundTitle: 'Угадай мелодию', hostRemote: { view: 'music2', phase: 'intro' } }));
  assert.match(r.html(), /Повтор музыки/);
  r.set(base({ screen: 'round', roundId: 'r2', roundTitle: 'Битва поколений', hostRemote: { view: 'quiz', phase: 'question', n: 1, total: 12, q: 'Q?' } }));
  assert.match(r.html(), /Повтор музыки/);
  r.set(base({ screen: 'round', roundId: 'r5', roundTitle: 'Ва-банк', hostRemote: { view: 'quiz', phase: 'topic' } }));
  assert.doesNotMatch(r.html(), /Повтор музыки/);
  r.set(base({ screen: 'scores', roundId: 'r1', roundTitle: 'Угадай мелодию', hostRemote: { view: 'music2', phase: 'play' } }));
  assert.doesNotMatch(r.html(), /Повтор музыки/, 'scoreboard: no replay');
});
