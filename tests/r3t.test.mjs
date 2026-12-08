import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import * as r3t from '../js/rounds/r3-tableau.js';

const teams4 = [
  { id: 't1', name: 'Мандарины', color: '#FF8F00' },
  { id: 't2', name: 'Ёлки', color: '#2E9E4F' },
  { id: 't3', name: 'Снежинки', color: '#2F80ED' },
  { id: 't4', name: 'Звёзды', color: '#9B51E0' },
];
const content = { items: [1, 2, 3].map(i => ({ title: `Картина ${i}`, author: 'Автор', year: '1890', file: `img/paintings/p${i}.jpg`, src: 'x', licence: 'public domain' })) };

function deepFreeze(o) { if (o && typeof o === 'object') { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); } return o; }
const ctx = (now = 1000, teams = teams4) => ({ now, teams, live: false });
const go = (rs, type, extra = {}, now = 1000, teams = teams4) => r3t.reduce(deepFreeze(rs), { type, ...extra }, ctx(now, teams));

// intro -> pose (t=1000) -> freeze (tick at deadline) -> score (t+1000)
function scoring() {
  let rs = go(r3t.init(content), 'r3t/next', {}, 1000).rs;
  rs = go(rs, 'r3t/tick', {}, rs.deadline).rs;
  return go(rs, 'r3t/next', {}, rs.freezeAt + 1000).rs;
}

test('module exports follow the contract', () => {
  assert.equal(r3t.id, 'r3t');
  assert.equal(r3t.title, 'Живая картина');
  assert.equal(r3t.usesPhones, false);
  for (const f of ['init', 'reduce', 'publicPhone', 'publicHost', 'render', 'done']) assert.equal(typeof r3t[f], 'function', f);
  assert.equal(r3t.keys[' '], 'r3t/next');
  assert.equal(r3t.keys['1'], 'r3t/award1');
  assert.equal(r3t.keys['4'], 'r3t/award4');
  for (const k of ['Backspace', 'r', 'R', 'p', 'P', 's', 'S', 'l', 'L', 'm', 'M', 'Escape']) assert.equal(r3t.keys[k], undefined, k);
});

test('init: keeps valid items only, intro', () => {
  const rs = r3t.init({ items: [{ title: 'A', file: 'a.jpg' }, { title: '', file: 'b.jpg' }, { title: 'C' }, null] });
  assert.equal(rs.phase, 'intro');
  assert.equal(rs.items.length, 1);
  assert.equal(rs.items[0].title, 'A');
  const empty = r3t.init(undefined);
  assert.equal(go(empty, 'r3t/next').rs, empty, 'no paintings -> cannot start');
});

test('pose: 90 s timer; tick at the deadline -> freeze; early Space only after 1.5 s', () => {
  let rs = go(r3t.init(content), 'r3t/next', {}, 1000).rs;
  assert.equal(rs.phase, 'pose');
  assert.equal(rs.deadline, 1000 + r3t.POSE_MS);
  assert.equal(r3t.publicHost(rs, ctx(31000)).msLeft, 60000);
  assert.equal(go(rs, 'r3t/tick', {}, 90999).rs, rs);
  assert.equal(go(rs, 'r3t/next', {}, 2000).rs, rs, 'Space right after the start does not stop it');
  assert.equal(go(rs, 'r3t/award1', {}, 3000).rs, rs, 'no stars while posing');
  const early = go(rs, 'r3t/next', {}, 2600).rs;
  assert.equal(early.phase, 'freeze');
  rs = go(rs, 'r3t/tick', {}, 91000).rs;
  assert.equal(rs.phase, 'freeze');
  assert.equal(go(rs, 'r3t/next', {}, 91300).rs, rs, 'Space within 700 ms after «Замри» ignored');
  rs = go(rs, 'r3t/next', {}, 92000).rs;
  assert.equal(rs.phase, 'score');
});

test('score: keys 1–4 cycle a team 0→1→2→3→0; award {team} works too; unknown team ignored', () => {
  let rs = scoring();
  for (const want of [1, 2, 3, 0, 1]) { rs = go(rs, 'r3t/award2', {}, 99000).rs; assert.equal(rs.awards.t2 || 0, want); }
  rs = go(rs, 'r3t/award', { team: 't4' }, 99000).rs;
  assert.equal(rs.awards.t4, 1);
  assert.equal(go(rs, 'r3t/award', { team: 't9' }).rs, rs);
  assert.equal(go(rs, 'r3t/award4', {}, 99000, teams4.slice(0, 3)).rs, rs, 'key 4 with 3 teams does nothing');
  assert.deepEqual(r3t.publicHost(rs, ctx()).awards, { t2: 1, t4: 1 });
});

test('points are emitted when leaving the scoring screen, then the next painting starts', () => {
  let rs = scoring();
  rs = go(rs, 'r3t/award1', {}, 99000).rs;
  rs = go(rs, 'r3t/award1', {}, 99000).rs;
  rs = go(rs, 'r3t/award1', {}, 99000).rs;       // t1: 3
  rs = go(rs, 'r3t/award3', {}, 99000).rs;       // t3: 1
  rs = go(rs, 'r3t/award2', {}, 99000).rs;
  rs = go(rs, 'r3t/award2', {}, 99000).rs;
  rs = go(rs, 'r3t/award2', {}, 99000).rs;
  rs = go(rs, 'r3t/award2', {}, 99000).rs;       // t2: back to 0 -> no entry
  const r = go(rs, 'r3t/next', {}, 100000);
  assert.deepEqual(r.score, [
    { team: 't1', pts: 3, note: 'живая картина: «Картина 1»' },
    { team: 't3', pts: 1, note: 'живая картина: «Картина 1»' },
  ]);
  assert.equal(r.rs.phase, 'pose');
  assert.equal(r.rs.pi, 1);
  assert.deepEqual(r.rs.awards, {});
  assert.equal(r.rs.deadline, 100000 + r3t.POSE_MS);
  assert.deepEqual(r3t.tally(r.rs), { t1: 3, t3: 1 });
});

test('whole round -> final, done; publicHost and phone views', () => {
  let rs = r3t.init(content);
  assert.equal(r3t.publicPhone(rs).view, 'wait');
  let now = 1000;
  rs = go(rs, 'r3t/next', {}, now).rs;
  const total = {};
  for (let i = 0; i < 3; i++) {
    assert.equal(rs.phase, 'pose');
    const h = r3t.publicHost(rs, ctx(now));
    assert.equal(h.view, 'tableau'); assert.equal(h.idx, i + 1); assert.equal(h.count, 3); assert.equal(h.title, `Картина ${i + 1}`);
    assert.match(r3t.publicPhone(rs).text, /90 секунд/);
    now = rs.deadline; rs = go(rs, 'r3t/tick', {}, now).rs;
    assert.match(r3t.publicPhone(rs).text, /Замри/);
    now += 1000; rs = go(rs, 'r3t/next', {}, now).rs;
    rs = go(rs, `r3t/award${i + 1}`, {}, now).rs;
    assert.equal(r3t.done(rs), false);
    now += 1000;
    const r = go(rs, 'r3t/next', {}, now);
    for (const s of r.score) total[s.team] = (total[s.team] || 0) + s.pts;
    rs = r.rs;
  }
  assert.equal(rs.phase, 'final');
  assert.equal(r3t.done(rs), true);
  assert.deepEqual(total, { t1: 1, t2: 1, t3: 1 });
  assert.deepEqual(r3t.tally(rs), total);
  assert.equal(go(rs, 'r3t/next', {}, now + 5000).rs, rs);
  assert.equal(r3t.publicHost(rs, ctx(now)).title, null);
});

test('ignores other rounds\' actions and bad input', () => {
  const rs = deepFreeze(scoring());
  assert.equal(r3t.reduce(rs, { type: 'r3c/next' }, ctx()).rs, rs);
  assert.equal(r3t.reduce(rs, {}, ctx()).rs, rs);
  assert.equal(r3t.reduce(undefined, { type: 'r3t/next' }, ctx()).rs, undefined);
});

test('content/tableau.json: 4 public-domain paintings, files exist, JPEG ≤ 400 KB', () => {
  const c = JSON.parse(readFileSync(new URL('../content/tableau.json', import.meta.url), 'utf8'));
  assert.equal(c.items.length, 4);
  assert.equal(r3t.init(c).items.length, 4);
  for (const it of c.items) {
    assert.equal(it.licence, 'public domain', it.title);
    assert.match(it.src, /^https:\/\/commons\.wikimedia\.org\/wiki\/File:/, it.title);
    assert.match(it.file, /^img\/paintings\/[a-z0-9-]+\.jpg$/, it.title);
    const p = new URL(`../${it.file}`, import.meta.url);
    const size = statSync(p).size;
    assert.ok(size <= 400000, `${it.file}: ${size} bytes`);
    const b = readFileSync(p);
    assert.ok(b[0] === 0xFF && b[1] === 0xD8, `${it.file} is a JPEG`);
    assert.ok(it.title && it.author && it.year, it.file);
  }
});
