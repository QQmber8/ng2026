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

// ---------------------------------------------------------------- flow-A 08.12: now / say, scoreboard, back, lobby, pause, finale
function remoteSend(state) {
  let click = null;
  const main = { innerHTML: '', addEventListener(t, fn) { if (t === 'click') click = fn; }, querySelector() { return null; }, querySelectorAll() { return []; } };
  const els = { barL: fakeEl(), barR: fakeEl(), main, foot: fakeEl() };
  let s = state;
  const sent = [];
  const r = createRemote({ room: 'K7QX2P', hostKey: 'hk3m9q2x7a', els, send(m) { sent.push(m); }, getState: () => s, info: () => ({}) });
  const actionOf = (id) => {
    const m = new RegExp(`data-id="${id}" data-a="([^"]*)"`).exec(main.innerHTML);
    return m ? m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&') : null;
  };
  return {
    sent, set(v) { s = v; }, html() { r.render(); return main.innerHTML; }, actionOf,
    tap(id) { r.render(); const a = actionOf(id); assert.ok(a, `button ${id}`); click({ target: { closest: () => ({ disabled: false, getAttribute: (k) => (k === 'data-a' ? a : id) }) } }); },
  };
}

test('flow-A: now / say on top of the round panel; the scoreboard (table, ±1, back to where the host was)', async () => {
  const r = remoteSend(base({ roundId: 'r1', roundTitle: 'Угадай мелодию', hostRemote: { view: 'music2', phase: 'card', now: 'Правила: С первых нот', say: 'Играет песня с начала. Все поняли?' } }));
  let h = r.html();
  assert.ok(h.indexOf('class="say"') >= 0 && h.indexOf('class="say"') < h.indexOf('class="panel'), 'say block first');
  assert.match(h, /Правила: С первых нот/);
  assert.match(h, /Играет песня с начала\. Все поняли\?/);
  assert.match(h, /⏸ Пауза игры/);
  assert.equal(JSON.parse(r.actionOf('pause')).type, 'game/pause');
  // scoreboard opened from the lobby: table with ±1, the big button goes back to the lobby (never the round)
  r.set(base({ screen: 'scores', back: 'lobby', roundId: 'r1', roundTitle: 'Угадай мелодию', scores: { t1: 2, t2: 7, t3: 2 }, hostRemote: { view: 'music2', phase: 'end' } }));
  h = r.html();
  assert.match(textOnly(h), /Счёт на экране/);
  assert.ok(h.indexOf('Ёлки') < h.indexOf('Мандарины'), 'sorted by score');
  assert.match(h, /data-id="mt1"/);
  assert.match(h, /data-id="pt3"/);
  assert.deepEqual(JSON.parse(r.actionOf('toround')), { type: 'screen/back' });
  assert.match(h, /← В лобби/);
  assert.doesNotMatch(h, /data-id="pause"/, 'scoreboard over the lobby: no game pause');
  assert.doesNotMatch(h, /data-id="tolobby"/, 'the big button already goes to the lobby');
  assert.doesNotMatch(h, /r1\/next/, 'no round action off the round screen');
  assert.match(h, /Лидирует Ёлки — 7/);
  r.set(base({ screen: 'scores', back: 'round', roundId: 'r1', hostRemote: { view: 'music2', phase: 'play' } }));
  assert.match(r.html(), /← К раунду/);
});

test('flow-A: «В лобби» needs a second tap within 3 s; nothing in the lobby itself; finale panel shows only revealed places', async () => {
  const realNow = Date.now;
  let now = 5_000_000;
  Date.now = () => now;
  try {
    const r = remoteSend(base({ roundId: 'r2', roundTitle: 'Битва поколений', hostRemote: { view: 'quiz', phase: 'question' } }));
    r.tap('tolobby');
    assert.equal(r.sent.length, 0, 'first tap only arms');
    assert.match(r.html(), /Точно в лобби\?/);
    now += 200; r.tap('tolobby');
    assert.equal(r.sent.length, 0, 'a double tap is not a confirm');
    now += 4000; r.tap('tolobby');
    assert.equal(r.sent.length, 0, 'after 3 s it arms again');
    now += 1000; r.tap('tolobby');
    await tick(); await tick();
    assert.equal(r.sent.length, 1);
    assert.deepEqual(r.sent[0].payload.action, { type: 'screen/go', screen: 'lobby' });
    r.set(base({ screen: 'lobby', roundId: 'r2', hostRemote: { view: 'quiz', phase: 'done' } }));
    const h = r.html();
    assert.doesNotMatch(h, /data-id="tolobby"/);
    assert.doesNotMatch(h, /data-id="next"/);
    assert.doesNotMatch(h, /data-id="pause"/);
    assert.match(h, /Лобби: выбор раунда/);
    r.set(base({ roundId: 'fin', roundTitle: 'Итоги', hostRemote: { view: 'finale', phase: 'reveal', shown: 1, total: 3, nextPlace: 2, rows: [{ team: 't3', place: 3, score: 1 }], now: 'Открыто мест: 1 из 3', say: 'На 2-м месте…' } }));
    const f = r.html();
    assert.match(f, /открыто 1 из 3/);
    assert.match(f, /Снежинки/);
    assert.doesNotMatch(f, /Мандарины<\/span><b/, 'unrevealed teams not in the table');
    assert.match(f, /Следующее место ▶/);
    assert.doesNotMatch(f, /data-id="scores"/, '«Итоги»: no «Счёт» before the winner (spoiler)');
  } finally { Date.now = realNow; }
});

// ---------------------------------------------------------------- r4 «Бита» remote (CHANGES 08.12 r4 (C) item 8)
test('r4 remote: setup → rules (lives 1/2/3, Начать, ← К рассадке) → play (−жизнь · место N, −♥ per seat, hearts) through the real round', async () => {
  const r4 = await import('../js/rounds/r4-bat.js');
  const content = { questions: Array.from({ length: 12 }, (_, i) => ({ q: `Вопрос ${i + 1}?` })) };
  let now = 1_000_000;
  const c = () => ({ now: (now += 1000), teams: TEAMS, live: false });
  const go = (rs, type, extra = {}) => r4.reduce(rs, { type, ...extra }, c()).rs;
  const st = (rs) => base({ roundId: 'r4', roundTitle: r4.title, hostRemote: r4.publicHost(rs, c()) });
  let rs = r4.init(content);
  const r = remoteSend(st(rs));
  let h = r.html();
  assert.match(h, /Дальше: правила ▶/);
  assert.deepEqual(JSON.parse(r.actionOf('r4start')), { type: 'r4/next' });
  rs = go(rs, 'r4/next');
  assert.equal(rs.phase, 'rules');
  r.set(st(rs));
  h = r.html();
  assert.match(textOnly(h), /Бита · правила на экране/);
  for (const n of [1, 2, 3]) assert.deepEqual(JSON.parse(r.actionOf(`lives${n}`)), { type: 'r4/lives', n });
  assert.match(h, /class="btn btn-sm is-on"[^>]*data-id="lives2"/, 'default 2 lives highlighted');
  assert.deepEqual(JSON.parse(r.actionOf('r4go')), { type: 'r4/next' });
  assert.deepEqual(JSON.parse(r.actionOf('r4back')), { type: 'r4/undo' });
  assert.match(h, /← К рассадке/);
  assert.doesNotMatch(h, /Следующий вопрос|data-id="out\d/, 'no play panel on the rules screen');
  rs = go(rs, 'r4/lives', { n: 3 });
  r.set(st(rs));
  assert.match(r.html(), /class="btn btn-sm is-on"[^>]*data-id="lives3"/);
  rs = go(rs, 'r4/next');
  assert.equal(rs.phase, 'play');
  r.set(st(rs));
  h = r.html();
  const turn = rs.turn;
  assert.deepEqual(JSON.parse(r.actionOf('r4minus')), { type: 'r4/out', seat: turn });
  assert.match(h, new RegExp(`−жизнь · место ${turn}`));
  assert.deepEqual(JSON.parse(r.actionOf(`out${turn}`)), { type: 'r4/out', seat: turn });
  assert.match(h, />−♥</);
  assert.match(h, /aria-label="жизней: 3">♥♥♥<s><\/s>/);
  assert.match(h, /Вернуть жизнь/);
  assert.deepEqual(JSON.parse(r.actionOf('r4undo')), { type: 'r4/undo' });
  // three lives off the seat on turn: it is out → no big «−жизнь», no −♥ for it, the others keep theirs
  rs = go(rs, 'r4/out', { seat: turn });
  r.set(st(rs));
  assert.match(r.html(), /aria-label="жизней: 2">♥♥<s>♥<\/s>/);
  rs = go(rs, 'r4/out', { seat: turn });
  rs = go(rs, 'r4/out', { seat: turn });
  r.set(st(rs));
  h = r.html();
  assert.equal(r.actionOf('r4minus'), null, 'seat on turn is out: big button hidden');
  assert.equal(r.actionOf(`out${turn}`), null);
  assert.match(h, /aria-label="жизней: 0"><s>♥♥♥<\/s>/);
  assert.match(h, /seat-x">выбыл/);
});
