import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as r1 from '../js/rounds/r1-melody.js';

const teams = [
  { id: 't1', name: 'Мандарины', color: '#FF8F00' },
  { id: 't2', name: 'Ёлки', color: '#2E9E4F' },
  { id: 't3', name: 'Снежинки', color: '#2F80ED' },
];
const song = (t, extra = {}) => ({ title: t, artist: 'A ' + t, year: 1980, lang: 'ru', yt: 'id' + t, start: 5, dur: 12, alts: ['alt' + t], ...extra });
const content = {
  sections: [
    { title: '70-е', songs: [song('a'), song('b'), song('s1', { spare: true })] },
    { title: 'Пусто', songs: [song('only-spare', { spare: true })] },
    { title: '80-е', songs: [song('c', { dur: 10 })] },
  ],
};

function deepFreeze(o) { if (o && typeof o === 'object') { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); } return o; }
const ctx = (now = 1000) => ({ now, teams, live: false });
function step(rs, action, now) { return r1.reduce(deepFreeze(rs), action, ctx(now)); }
const go = (rs, type, now, extra = {}) => step(rs, { type, ...extra }, now);

test('module exports follow the contract', () => {
  assert.equal(r1.id, 'r1');
  assert.equal(r1.title, 'Угадай мелодию');
  assert.equal(r1.usesPhones, false);
  for (const f of ['init', 'reduce', 'publicPhone', 'publicHost', 'render', 'done']) assert.equal(typeof r1[f], 'function', f);
  assert.equal(r1.keys[' '], 'r1/next');
  assert.equal(r1.keys.Enter, 'r1/next');
});

test('init skips spare songs and empty sections', () => {
  const rs = r1.init(content);
  assert.deepEqual(rs.sections.map(s => s.title), ['70-е', '80-е']);
  assert.deepEqual(rs.sections[0].songs.map(s => s.title), ['a', 'b']);
  assert.deepEqual(rs.sections[0].spares.map(s => s.title), ['s1']);
  assert.equal(rs.phase, 'section');
  assert.equal(r1.done(rs), false);
  assert.equal(r1.init({ sections: [] }).phase, 'end');
  assert.equal(r1.init(undefined).phase, 'end');
});

test('phases: section -> ready -> playing -> reveal -> ready / section -> end', () => {
  let rs = r1.init(content);
  const seen = [rs.phase];
  let t = 0;
  for (let i = 0; i < 12 && !r1.done(rs); i++) { rs = go(rs, 'r1/next', (t += 1000)).rs; seen.push(rs.phase); }
  assert.deepEqual(seen, ['section', 'ready', 'playing', 'reveal', 'ready', 'playing', 'reveal',
    'section', 'ready', 'playing', 'reveal', 'end']);
  assert.equal(r1.done(rs), true);
  assert.equal(go(rs, 'r1/next', 99999).rs, rs, 'next after end is a no-op');
});

test('playing sets a deadline from the clip length; tick marks time up only after it', () => {
  let rs = r1.init(content);
  rs = go(rs, 'r1/next', 0).rs;               // ready
  rs = go(rs, 'r1/next', 5000).rs;            // playing
  assert.equal(rs.phase, 'playing');
  assert.equal(rs.playAt, 5000);
  assert.equal(rs.deadline, 5000 + 12000);
  assert.equal(rs.plays, 1, 'play counter (music token) increments');
  const same = go(rs, 'r1/tick', 16999);
  assert.equal(same.rs, rs, 'tick before deadline returns the same object');
  rs = go(rs, 'r1/tick', 17000).rs;
  assert.equal(rs.timeUp, true);
  assert.equal(rs.phase, 'playing', 'time up does not auto-reveal');
  // replay resets the countdown
  rs = go(rs, 'r1/replay', 20000).rs;
  assert.equal(rs.timeUp, false);
  assert.equal(rs.deadline, 32000);
  assert.equal(rs.playAt, 20000);
  assert.equal(rs.plays, 2);
  // two plays in the same millisecond still differ by the counter
  const again = go(rs, 'r1/replay', 20000).rs;
  assert.notEqual(`${again.playAt}|${again.plays}`, `${rs.playAt}|${rs.plays}`);
});

test('award toggles, several teams allowed, only during playing/reveal, unknown team ignored', () => {
  let rs = r1.init(content);
  assert.equal(go(rs, 'r1/award', 1000, { team: 't1' }).rs, rs, 'no award on section card');
  rs = go(rs, 'r1/next', 1000).rs;
  assert.equal(go(rs, 'r1/award', 2000, { team: 't1' }).rs, rs, 'no award on ready card');
  rs = go(rs, 'r1/next', 3000).rs;               // playing
  rs = go(rs, 'r1/award', 4000, { team: 't1' }).rs;
  rs = go(rs, 'r1/award', 5000, { team: 't3' }).rs;
  assert.deepEqual(rs.awarded, ['t1', 't3']);
  rs = go(rs, 'r1/award', 6000, { team: 't1' }).rs;
  assert.deepEqual(rs.awarded, ['t3'], 'second press removes');
  assert.equal(go(rs, 'r1/award', 7000, { team: 't9' }).rs, rs, 'unknown team');
  assert.equal(go(rs, 'r1/award', 7000, {}).rs, rs, 'missing team');
  rs = go(rs, 'r1/next', 8000).rs;               // reveal
  rs = go(rs, 'r1/award', 9000, { team: 't2' }).rs;
  assert.deepEqual(rs.awarded, ['t3', 't2'], 'award still possible on reveal');
});

test('points: +1 per awarded team, emitted once when leaving reveal', () => {
  let rs = r1.init(content);
  const all = [];
  let clock = 0;
  const run = (type, extra) => { const r = go(rs, type, (clock += 1000), extra); all.push(...r.score); rs = r.rs; return r.score; };
  run('r1/next'); run('r1/next');            // ready, playing
  run('r1/award', { team: 't1' }); run('r1/award', { team: 't2' });
  assert.equal(all.length, 0, 'no points while playing');
  assert.deepEqual(run('r1/next'), [], 'no points on entering reveal');
  const sc = run('r1/next');                 // leave reveal
  assert.deepEqual(sc.map(s => [s.team, s.pts]), [['t1', 1], ['t2', 1]]);
  assert.ok(sc.every(s => typeof s.note === 'string' && s.note.includes('a')));
  assert.equal(rs.phase, 'ready');
  assert.deepEqual(rs.awarded, [], 'awards reset for the next song');
  // next song: nobody guessed
  run('r1/next'); run('r1/next');
  assert.deepEqual(run('r1/next'), [], 'nobody awarded -> no points');
  assert.equal(all.length, 2);
  assert.equal(rs.results.length, 2);
  assert.deepEqual(rs.results[0].teams, ['t1', 't2']);
});

test('spare key: first the next recording of the song, then the section spare song, once', () => {
  let rs = r1.init(content);
  rs = go(rs, 'r1/next', 1000).rs;               // ready, song a
  assert.equal(r1.altsLeft(rs), 1);
  rs = go(rs, 'r1/next', 2000).rs;               // playing
  rs = go(rs, 'r1/award', 3000, { team: 't1' }).rs;
  rs = go(rs, 'r1/spare', 3500).rs;              // X while playing: alt recording, fresh countdown
  assert.equal(rs.phase, 'playing');
  assert.equal(rs.alt, 1);
  assert.equal(rs.deadline, 3500 + 12000);
  assert.equal(rs.playAt, 3500);
  assert.equal(rs.plays, 2, 'music token changes');
  assert.deepEqual(r1.clipOf(r1.currentSong(rs), rs.alt), { yt: 'alta', start: 5, dur: 12, alts: [] });
  assert.equal(r1.altsLeft(rs), 0);
  assert.equal(r1.publicHost(rs, ctx()).altLeft, 0);
  rs = go(rs, 'r1/spare', 4000).rs;              // no recording left: spare song
  assert.equal(rs.phase, 'ready');
  assert.equal(r1.currentSong(rs).title, 's1');
  assert.equal(rs.alt, 0, 'spare song starts from its main recording');
  assert.deepEqual(rs.awarded, []);
  assert.equal(rs.sections[0].spares.length, 0);
  assert.equal(go(rs, 'r1/spare', 5000).rs, rs, 'no spare left');
});

test('reduce never mutates and ignores foreign actions', () => {
  const rs = deepFreeze(r1.init(content));
  assert.equal(r1.reduce(rs, { type: 'r2/next' }, ctx()).rs, rs);
  assert.equal(r1.reduce(rs, { type: 'r1/phone', team: 't1', kind: 'answer' }, ctx()).rs, rs);
  assert.equal(r1.reduce(rs, null, ctx()).rs, rs);
  assert.doesNotThrow(() => { let s = rs; for (let i = 0; i < 20; i++) s = r1.reduce(deepFreeze(s), { type: 'r1/next' }, ctx(i)).rs; });
});

test('state survives JSON round trip (localStorage)', () => {
  let rs = r1.init(content);
  rs = go(rs, 'r1/next', 1000).rs; rs = go(rs, 'r1/next', 2000).rs; rs = go(rs, 'r1/award', 3000, { team: 't2' }).rs;
  const back = JSON.parse(JSON.stringify(rs));
  assert.deepEqual(back, rs);
  const a = go(rs, 'r1/next', 4000), b = r1.reduce(back, { type: 'r1/next' }, ctx(4000));
  assert.deepEqual(b, a);
});

test('publicPhone is a wait view; publicHost never leaks the answer before reveal', () => {
  let rs = r1.init(content);
  assert.deepEqual(r1.publicPhone(rs, ctx()), { view: 'wait', text: 'Угадай мелодию — отвечайте вслух' });
  const leaks = h => /"(title|artist|year)"/.test(JSON.stringify(h)) || JSON.stringify(h).includes('A a');
  assert.equal(leaks(r1.publicHost(rs, ctx())), false, 'section card');
  rs = go(rs, 'r1/next', 1000).rs;
  assert.equal(leaks(r1.publicHost(rs, ctx())), false, 'ready card');
  rs = go(rs, 'r1/next', 2000).rs;
  const h = r1.publicHost(rs, ctx());
  assert.equal(h.view, 'melody');
  assert.equal(h.phase, 'playing');
  assert.equal(leaks(h), false, 'playing');
  assert.equal(h.n, 1); assert.equal(h.m, 2); assert.equal(h.section, '70-е');
  rs = go(rs, 'r1/next', 3000).rs;
  const rv = r1.publicHost(rs, ctx());
  assert.equal(rv.phase, 'reveal');
  assert.equal(rv.title, 'a'); assert.equal(rv.artist, 'A a'); assert.equal(rv.year, 1980);
});

test('clipOf passes yt/start/dur/alts to music', () => {
  const rs = r1.init(content);
  assert.deepEqual(r1.clipOf(r1.currentSong(rs)), { yt: 'ida', start: 5, dur: 12, alts: ['alta'] });
  const noDur = r1.init({ sections: [{ title: 'x', songs: [{ title: 'q', yt: 'y' }] }] });
  assert.equal(r1.currentSong(noDur).dur, 12, 'default clip length 12 s');
});

test('double Space: a second next within 700 ms is ignored (time from ctx.now)', () => {
  let rs = r1.init(content);
  rs = go(rs, 'r1/next', 10000).rs;              // ready
  assert.equal(go(rs, 'r1/next', 10300).rs, rs, '300 ms later: ignored');
  assert.equal(go(rs, 'r1/next', 10699).rs, rs, '699 ms later: ignored');
  rs = go(rs, 'r1/next', 10700).rs;              // playing
  assert.equal(rs.phase, 'playing');
  assert.equal(go(rs, 'r1/next', 10900).rs, rs, 'double Space does not skip the song to the answer');
  rs = go(rs, 'r1/award', 11000, { team: 't1' }).rs;
  rs = go(rs, 'r1/next', 15000).rs;              // reveal
  assert.equal(rs.phase, 'reveal');
  const dbl = go(rs, 'r1/next', 15200);
  assert.equal(dbl.rs, rs, 'double Space on the answer does not jump to the next song');
  assert.deepEqual(dbl.score, []);
  const out = go(rs, 'r1/next', 16000);
  assert.deepEqual(out.score.map(e => [e.team, e.pts]), [['t1', 1]], 'points once');
  assert.equal(out.rs.phase, 'ready');
  // other keys are not slowed down by the guard
  rs = go(out.rs, 'r1/next', 17000).rs;          // playing song b
  assert.equal(go(rs, 'r1/award', 17100, { team: 't2' }).rs.awarded.length, 1);
  assert.equal(go(rs, 'r1/replay', 17100).rs.plays, rs.plays + 1);
  // a state saved before the guard existed (no "at") still steps
  const old = { ...r1.init(content) }; delete old.at;
  assert.equal(go(old, 'r1/next', 5).rs.phase, 'ready');
});

test('musicTrouble: failed at once, loading / stalled / idle only after 3 s, fine while playing or paused', () => {
  const m = (st) => ({ status: () => st });
  assert.equal(r1.musicTrouble(null, 0, 99999), null, 'no music module');
  assert.equal(r1.musicTrouble({}, 0, 99999), null, 'music without status()');
  assert.equal(r1.musicTrouble(m({ state: 'failed', error: 150 }), 1000, 1001), 'failed');
  assert.equal(r1.musicTrouble(m({ state: 'loading', since: 1000 }), 1000, 3999), null);
  assert.equal(r1.musicTrouble(m({ state: 'loading', since: 1000 }), 1000, 4001), 'silent');
  assert.equal(r1.musicTrouble(m({ state: 'idle' }), 1000, 4001), 'silent', 'nothing playing (page reloaded)');
  assert.equal(r1.musicTrouble(m({ state: 'stalled', since: 5000 }), 1000, 7000), null, 'stalled less than 3 s');
  assert.equal(r1.musicTrouble(m({ state: 'stalled', since: 5000 }), 1000, 8001), 'silent');
  for (const state of ['playing', 'paused', 'ended']) assert.equal(r1.musicTrouble(m({ state }), 0, 99999), null, state);
  assert.equal(r1.musicTrouble({ status() { throw new Error('x'); } }, 0, 99999), null);
});

test('r1/failed (from render): X then skips recordings that already failed and goes to the spare song', () => {
  let rs = r1.init(content);
  rs = go(rs, 'r1/next', 1000).rs; rs = go(rs, 'r1/next', 2000).rs;            // playing song a (1 alt)
  const tok = r1.runTok(rs);
  assert.equal(go(rs, 'r1/failed', 2500, { tok: 'old|0' }).rs, rs, 'stale token ignored');
  rs = go(rs, 'r1/failed', 2500, { tok }).rs;
  assert.equal(rs.failed, tok);
  assert.equal(r1.altsLeft(rs), 0);
  assert.equal(r1.publicHost(rs, ctx()).altLeft, 0);
  assert.equal(go(rs, 'r1/failed', 2600, { tok }).rs, rs, 'reported once');
  const sp = go(rs, 'r1/spare', 3000).rs;
  assert.equal(sp.phase, 'ready');
  assert.equal(r1.currentSong(sp).title, 's1', 'straight to the spare song');
  // R after the failure: a new play, so X tries the alternative recording again
  const again = go(rs, 'r1/replay', 3000).rs;
  assert.equal(r1.altsLeft(again), 1);
  assert.equal(go(again, 'r1/spare', 3100).rs.alt, 1);
});
