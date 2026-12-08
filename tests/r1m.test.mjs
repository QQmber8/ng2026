// tests/r1m.test.mjs — round 1 v2 «Угадай мелодию» (js/rounds/r1-music2.js) + the music.js additions it uses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
globalThis.document = globalThis.document || { createElement: () => ({ style: {}, setAttribute() {} }), activeElement: null };

const R = await import('../js/rounds/r1-music2.js');
const { createMusic } = await import('../js/host/music.js');
const S = await import('../js/core/state.js');

// test fixture (not game content): deliberately out of block order
const FIX = {
  items: [
    { id: 's1', mode: 'singalong', title: 'S', artist: 'SA', yt: 'YS', start: 30, dur: 50, lrclib: { track_name: 'S', artist_name: 'SA', duration: 120 } },
    { id: 'a1', mode: 'auction', title: 'A', artist: 'AA', yt: 'YA', alts: ['YA2'], start: 5, dur: 5, after: 12 },
    { id: 'c1', mode: 'chorus', title: 'C1', artist: 'X', yt: 'Y1', alts: ['Y1b', 'Y1c'], altStarts: { Y1b: 62 }, start: 60, dur: 10, after: 12 },
    { id: 'l1', mode: 'line', title: 'L', artist: 'LA', yt: 'YL', alts: ['U1', 'M1', 'P1'], altStarts: { M1: 55 }, altTimingUnverified: ['U1'], start: 50, stopAt: 62, prevLine: 'prev', answerLine: 'ans', resume: 8 },
    { id: 'c2', mode: 'chorus', title: 'C2', artist: 'X', yt: 'Y2', start: 40, dur: 10, after: 12 },
  ],
  seed: 0,
};
const TEAMS = [{ id: 't1', name: 'Мандарины', color: '#FF8F00' }, { id: 't2', name: 'Ёлки', color: '#2E9E4F' }, { id: 't3', name: 'Снежинки', color: '#2F80ED' }];
const ctx = (now, extra = {}) => ({ now, teams: TEAMS, live: false, ...extra });

function run(rs, list) {
  const score = [];
  for (const [a, now, extra] of list) {
    const r = R.reduce(rs, a, ctx(now, extra));
    rs = r.rs;
    score.push(...r.score);
  }
  return { rs, score };
}
const buzz = (team, qid, at) => ({ type: 'r1/phone', team, kind: 'answer', payload: { qid, value: 1 }, at });
const bid = (team, qid, v, at) => ({ type: 'r1/phone', team, kind: 'bet', payload: { qid, value: v, bet: v }, at });

// render's report "the player of this play really plays now" (on) / "stopped playing" (off)
const clock = (rs, at, on = true, extra) => R.reduce(rs, { type: 'r1/clock', tok: R.runTok(rs), on }, ctx(at, extra)).rs;
// to the first chorus song playing (intro → rules card → practice → play, all on Space); the song starts (and is heard) at 5100
function toChorus(content = FIX, extra, heard = true) {
  let rs = R.init(content);
  ({ rs } = run(rs, [[{ type: 'r1/next' }, -7000, extra], [{ type: 'r1/next' }, -6000, extra], [{ type: 'r1/next' }, 5100, extra]]));
  assert.equal(rs.phase, 'play');
  return heard ? clock(rs, 5100, true, extra) : rs;
}
// Space every second until stop(rs) (rules cards and the joker card wait for Space, flow-A)
function drive(rs, t, stop, extra) {
  for (let k = 0; k < 200 && !stop(rs); k++) {
    t += 1000;
    rs = R.reduce(rs, { type: 'r1/next' }, ctx(t, extra)).rs;
  }
  return { rs, t };
}
const atCard = (mode) => (x) => R.current(x) && R.current(x).mode === mode && x.phase === 'card';

test('init: blocks in fixed order, joker on a chorus, line alts ordered by timing quality', () => {
  const rs = R.init(FIX);
  assert.deepEqual(rs.items.map((x) => x.id), ['c1', 'c2', 'l1', 'a1', 's1']);
  assert.deepEqual(rs.blocks.map((b) => [b.mode, b.from, b.to]), [['chorus', 0, 1], ['line', 2, 2], ['auction', 3, 3], ['singalong', 4, 4]]);
  assert.equal(rs.joker, 1);                                   // never the first song
  assert.equal(R.init({ ...FIX, seed: 7 }).joker, 1);
  const three = { seed: 1, items: [...FIX.items, { id: 'c3', mode: 'chorus', title: 'C3', yt: 'Y3', start: 1 }] };
  assert.equal(R.init(three).joker, 2);
  assert.equal(R.init({ ...three, seed: 2 }).joker, 1);
  const noSeed = { items: FIX.items };
  assert.equal(R.init(noSeed).joker, R.init(noSeed).joker);    // deterministic without a seed
  assert.deepEqual(rs.items[2].alts, ['M1', 'P1', 'U1']);      // measured first, unverified last
  assert.deepEqual(rs.items[0].alts, ['Y1b', 'Y1c']);          // chorus keeps content order
  assert.equal(rs.phase, 'intro');
  assert.equal(R.init({ items: [] }).phase, 'empty');
});

test('clipOf: alt start shifts start and the line stop point by the same delta', () => {
  const rs = R.init(FIX);
  const line = rs.items[2];
  const c = R.clipOf(line, 0, line.start, line.stopAt - line.start);
  assert.deepEqual(c, { yt: 'YL', alts: ['M1', 'P1', 'U1'], start: 50, dur: 12, starts: { M1: 55 } });
  const rev = R.clipOf(line, 1, line.stopAt, 8);               // reveal from stopAt on the measured alt
  assert.equal(rev.yt, 'M1');
  assert.equal(rev.starts.M1, 67);                             // 55 + (62 - 50)
});

test('practice: buzz order shown, nothing counted, R = again', () => {
  let rs = R.init(FIX);
  let score;
  ({ rs, score } = run(rs, [[{ type: 'r1/next' }, 0], [{ type: 'r1/next' }, 1000], [buzz('t2', `p.${rs.nonce}.1`, 1500), 1500], [buzz('t1', `p.${rs.nonce}.1`, 1620), 1620], [buzz('t2', `p.${rs.nonce}.1`, 1700), 1700]]));
  assert.equal(rs.phase, 'practice');
  assert.deepEqual(rs.prac.presses.map((p) => p.team), ['t2', 't1']);
  assert.deepEqual(R.answered(rs, ctx(1700)), ['t2', 't1']);
  assert.equal(R.phoneFor(rs, ctx(1700), 't2').mine, 1);
  assert.equal(R.phoneFor(rs, ctx(1700), 't1').mine, 2);
  assert.equal(R.phoneFor(rs, ctx(1700), 't3').open, true);
  assert.deepEqual(score, []);
  ({ rs } = run(rs, [[{ type: 'r1/replay' }, 2000]]));
  assert.equal(rs.prac.win, 2);
  assert.deepEqual(rs.prac.presses, []);
  assert.equal(R.phoneFor(rs, ctx(2000), 't2').qid, `p.${rs.nonce}.2`);
  ({ rs, score } = run(rs, [[{ type: 'r1/next' }, 3000]]));
  assert.equal(rs.phase, 'play');                               // the rules card came before the practice
  assert.equal(rs.pracDone, true);
  assert.deepEqual(score, []);
  assert.deepEqual(rs.pts, {});
});

test('rules cards and the joker card wait for Space (flow-A); ЗНАЕМ! practice right after the first rules', () => {
  let rs = R.init({ ...FIX, seed: 1 });                         // joker = c2
  ({ rs } = run(rs, [[{ type: 'r1/next' }, 0], [{ type: 'r1/tick' }, 600000]]));
  assert.deepEqual([rs.phase, rs.b, rs.i], ['card', 0, 0]);    // ten minutes later: still the rules
  assert.equal(R.rulesOf('chorus', false).length, 3);
  assert.deepEqual(R.keyHints(rs, ctx(1)), ['Пробел — тренировка']);
  ({ rs } = run(rs, [[{ type: 'r1/next' }, 600000]]));
  assert.equal(rs.phase, 'practice');
  ({ rs } = run(rs, [[{ type: 'r1/next' }, 601000]]));
  assert.equal(rs.phase, 'play');
  assert.equal(rs.i, 0);
  assert.equal(rs.mcmd.op, 'play');
  assert.equal(rs.mcmd.clip.yt, 'Y1');
  ({ rs } = run(rs, [[{ type: 'r1/next' }, 603000], [{ type: 'r1/next' }, 604000]]));   // skip -> reveal -> next song
  assert.equal(rs.phase, 'joker');
  assert.equal(rs.i, 1);
  ({ rs } = run(rs, [[{ type: 'r1/tick' }, 900000]]));
  assert.equal(rs.phase, 'joker');
  ({ rs } = run(rs, [[{ type: 'r1/next' }, 900000]]));
  assert.equal(rs.phase, 'play');
  assert.equal(R.isJoker(rs), true);
});

test('chorus: first press wins, presses within 300 ms are shown, music pauses', () => {
  let rs = toChorus();                                         // play started at 5100
  const qid = R.buzzQid(rs);
  ({ rs } = run(rs, [[buzz('t2', qid, 6100), 6100], [buzz('t1', qid, 6350), 6350], [buzz('t3', qid, 6500), 6500]]));
  assert.equal(rs.phase, 'buzz');
  assert.equal(rs.first, 't2');
  assert.equal(rs.mcmd.op, 'pause');
  assert.deepEqual(rs.presses.map((p) => p.team), ['t2', 't1', 't3']);  // all recorded (phones stop resending)
  assert.deepEqual(R.ties(rs).map((p) => p.team), ['t1']);              // t3 came 400 ms later
  assert.equal(R.phoneFor(rs, ctx(6500), 't2').first, true);
  assert.equal(R.phoneFor(rs, ctx(6500), 't1').mine, 2);
  assert.equal(R.phoneFor(rs, ctx(6500), 't1').open, false);
  // host override: 1–4 picks another answering team (not a locked one)
  ({ rs } = run(rs, [[{ type: 'r1/d1' }, 6600]]));
  assert.equal(rs.first, 't1');
});

test('chorus price: 3 → 2 → 1 by heard time; the clock stops while a team answers', () => {
  assert.deepEqual([0, 4999, 5000, 9999, 10000, 19000].map(R.priceAt), [3, 3, 2, 2, 1, 1]);
  let rs = toChorus();                                          // runFrom 5100
  ({ rs } = run(rs, [[buzz('t1', R.buzzQid(rs), 11100), 11100]])); // 6 s heard
  assert.equal(rs.buzzPrice, 2);
  assert.equal(rs.playedMs, 6000);
  ({ rs } = run(rs, [[{ type: 'r1/wrong' }, 21100]]));         // 10 s of answering do not count
  assert.equal(rs.phase, 'play');
  assert.equal(rs.mcmd.op, 'resume');
  rs = clock(rs, 21100);                                        // the player plays again
  ({ rs } = run(rs, [[buzz('t2', R.buzzQid(rs), 23100), 23100]])); // 8 s heard
  assert.equal(rs.buzzPrice, 2);
});

test('chorus: wrong locks the team for this song, new button for the others; all wrong -> reveal', () => {
  let rs = toChorus();
  const q1 = R.buzzQid(rs);
  ({ rs } = run(rs, [[buzz('t1', q1, 6000), 6000], [{ type: 'r1/wrong' }, 8000]]));
  assert.deepEqual(rs.locked, ['t1']);
  const q2 = R.buzzQid(rs);
  assert.notEqual(q1, q2);
  assert.equal(R.phoneFor(rs, ctx(8000), 't1').locked, true);
  assert.equal(R.phoneFor(rs, ctx(8000), 't2').qid, q2);
  let r = R.reduce(rs, buzz('t1', q2, 8500), ctx(8500));
  assert.equal(r.rs, rs);                                      // locked team ignored
  r = R.reduce(rs, { type: 'r1/d1' }, ctx(8500));
  assert.equal(r.rs, rs);                                      // host digit for a locked team ignored too
  r = R.reduce(rs, buzz('t2', q1, 8500), ctx(8500));
  assert.equal(r.rs, rs);                                      // old window qid ignored
  ({ rs } = run(rs, [[buzz('t2', q2, 9000), 9000], [{ type: 'r1/wrong' }, 10000], [buzz('t3', `c1.${rs.nonce}.${rs.win + 1}`, 11000), 11000]]));
  assert.equal(rs.first, 't3');
  let score;
  ({ rs, score } = run(rs, [[{ type: 'r1/wrong' }, 12000]]));
  assert.equal(rs.phase, 'reveal');
  assert.equal(rs.verdict, 'wrong');
  assert.deepEqual(score, []);
});

test('chorus: right gives the price; joker doubles; reveal keeps the song playing `after` s', () => {
  let rs = toChorus();                                          // c1: not the joker
  assert.equal(R.isJoker(rs), false);
  let score;
  ({ rs, score } = run(rs, [[buzz('t3', R.buzzQid(rs), 6000), 6000], [{ type: 'r1/right' }, 9000]]));
  assert.deepEqual(score.map((e) => [e.team, e.pts]), [['t3', 3]]);
  assert.equal(rs.phase, 'reveal');
  assert.deepEqual(rs.mcmd, { op: 'more', sec: 12 });
  assert.equal(rs.pts.t3, 3);
  assert.equal(R.phoneFor(rs, ctx(9000), 't3').tone, 'good');
  ({ rs } = run(rs, [[{ type: 'r1/next' }, 11000]]));
  assert.equal(rs.phase, 'joker');                              // the joker card before c2
  ({ rs, score } = run(rs, [[{ type: 'r1/next' }, 14000], [buzz('t1', `c2.${rs.nonce}.${rs.win + 1}`, 15000), 15000], [{ type: 'r1/right' }, 16000]]));
  assert.equal(R.phoneFor(rs, ctx(16000), 't1').tone, 'good');
  assert.deepEqual(score.map((e) => [e.team, e.pts]), [['t1', 6]]); // joker: 3 × 2
});

test('chorus: 20 s heard without a right answer -> reveal, no points; Space skips only after 1.5 s', () => {
  let rs = toChorus();
  let r = R.reduce(rs, { type: 'r1/next' }, ctx(5100 + 1400));
  assert.equal(r.rs.phase, 'play');                            // 1.4 s after start: ignored
  ({ rs } = run(rs, [[{ type: 'r1/tick' }, 5100 + 19900]]));
  assert.equal(rs.phase, 'play');
  let score;
  ({ rs, score } = run(rs, [[{ type: 'r1/tick' }, 5100 + 20000]]));
  assert.equal(rs.phase, 'reveal');
  assert.equal(rs.verdict, 'none');
  assert.deepEqual(score, []);
});

test('clock: price and the 20-s limit run only while the player really plays (loading, P pause, reload)', () => {
  let rs = toChorus(FIX, undefined, false);                    // Space at 5100, YouTube still loading
  assert.equal(rs.runFrom, null);
  ({ rs } = run(rs, [[{ type: 'r1/tick' }, 5100 + 30000]]));
  assert.equal(rs.phase, 'play');                               // 30 s of loading: no 20-s reveal
  assert.equal(R.played(rs, 35100), 0);
  let b = R.reduce(rs, buzz('t1', R.buzzQid(rs), 35100), ctx(35100)).rs;
  assert.equal(b.buzzPrice, 3);                                 // nothing heard yet -> price 3
  rs = clock(rs, 36000);                                        // plays from 36000
  assert.equal(R.reduce(rs, { type: 'r1/clock', tok: R.runTok(rs), on: true }, ctx(36500)).rs, rs, 'repeated report: no-op');
  assert.equal(R.reduce(rs, { type: 'r1/clock', tok: '0|999', on: false }, ctx(37000)).rs, rs, 'other play: ignored');
  rs = clock(rs, 39000, false);                                 // host pressed P after 3 s
  assert.equal(rs.playedMs, 3000);
  ({ rs } = run(rs, [[{ type: 'r1/tick' }, 80000]]));
  assert.equal(rs.phase, 'play');                               // paused: no limit, price frozen
  assert.equal(R.priceAt(R.played(rs, 80000)), 3);
  rs = clock(rs, 80000);                                        // P again
  b = R.reduce(rs, buzz('t2', R.buzzQid(rs), 83000), ctx(83000)).rs;
  assert.equal(b.buzzPrice, 2);                                 // 3 + 3 s heard
  assert.equal(b.playedMs, 6000);
  assert.equal(R.reduce(b, { type: 'r1/clock', tok: R.runTok(b), on: true }, ctx(83100)).rs, b, 'no clock while a team answers');
  ({ rs } = run(rs, [[{ type: 'r1/tick' }, 80000 + 16999]]));
  assert.equal(rs.phase, 'play');
  ({ rs } = run(rs, [[{ type: 'r1/tick' }, 80000 + 17000]]));
  assert.equal(rs.phase, 'reveal');                             // 3 + 17 = 20 s heard
  // reload mid-song: the page reports "not playing" until R; R starts the clock from zero again
  let r = toChorus();
  r = JSON.parse(JSON.stringify(clock(r, 7100, false)));
  assert.equal(r.playedMs, 2000);
  ({ rs: r } = run(r, [[{ type: 'r1/replay' }, 9000]]));
  assert.equal(r.mcmd.op, 'play');
  assert.deepEqual([r.playedMs, r.runFrom], [0, null]);
  // line: the 2.5-s fallback counts heard music too
  let l = R.init(FIX);
  ({ rs: l } = drive(l, 0, atCard('line')));
  ({ rs: l } = run(l, [[{ type: 'r1/next' }, l.at + 3000]]));
  const T = l.phaseAt;
  ({ rs: l } = run(l, [[{ type: 'r1/tick' }, T + 12000 + 2500]]));
  assert.equal(l.phase, 'play');                                // never played: no «Продолжите»
  l = clock(l, T + 3000);
  ({ rs: l } = run(l, [[{ type: 'r1/tick' }, T + 3000 + 14499]]));
  assert.equal(l.phase, 'play');
  ({ rs: l } = run(l, [[{ type: 'r1/tick' }, T + 3000 + 14500]]));
  assert.equal(l.phase, 'cont');
});

test('off screen (scoreboard / lobby): nothing moves by itself, phones pause; deadlines move by the time away', () => {
  const away = (rs, at, on) => R.reduce(rs, { type: 'r1/tick', away: on }, ctx(at)).rs;
  // a rules card: frozen while away (phones pause), never moves by itself
  let rs = R.init(FIX);
  ({ rs } = run(rs, [[{ type: 'r1/next' }, 0]]));
  assert.equal(rs.phase, 'card');
  rs = away(rs, 3000, true);
  ({ rs } = run(rs, [[{ type: 'r1/tick' }, 60000]]));
  assert.equal(rs.phase, 'card');
  assert.deepEqual(R.phoneFor(rs, ctx(60000), 't1'), { view: 'wait', text: 'Пауза — на экране счёт' });
  rs = away(rs, 13000, false);
  ({ rs } = run(rs, [[{ type: 'r1/tick' }, 900000]]));
  assert.equal(rs.phase, 'card');
  // a chorus: the clock stops, no 20-s reveal, ЗНАЕМ! closed and ignored; back -> clock again once the music plays
  let c = toChorus();                                           // heard from 5100
  c = away(c, 9100, true);
  assert.deepEqual([c.playedMs, c.runFrom], [4000, null]);
  ({ rs: c } = run(c, [[{ type: 'r1/tick' }, 60000]]));
  assert.equal(c.phase, 'play');
  assert.equal(R.phoneFor(c, ctx(60000), 't1').view, 'wait');
  assert.equal(R.reduce(c, buzz('t1', R.buzzQid(c), 60000), ctx(60000)).rs, c, 'press while away ignored');
  assert.equal(R.reduce(c, { type: 'r1/tick', clock: { tok: R.runTok(c), on: true } }, ctx(60000)).rs, c, 'no clock while away');
  c = away(c, 70000, false);
  c = R.reduce(c, { type: 'r1/tick', clock: { tok: R.runTok(c), on: true } }, ctx(70500)).rs;  // the shell resumed the music
  assert.equal(R.phoneFor(c, ctx(70500), 't1').open, true);
  const b = R.reduce(c, buzz('t2', R.buzzQid(c), 71500), ctx(71500)).rs;
  assert.deepEqual([b.phase, b.playedMs, b.buzzPrice], ['buzz', 5000, 2]);
  ({ rs: c } = run(c, [[{ type: 'r1/tick' }, 70500 + 15999]]));
  assert.equal(c.phase, 'play');
  ({ rs: c } = run(c, [[{ type: 'r1/tick' }, 70500 + 16000]]));
  assert.equal(c.phase, 'reveal');                              // 4 + 16 = 20 s heard
  // sealed bids: the 10-s window is frozen while away
  let a = toAuction();
  const dl = a.deadline;                                        // 33000
  a = away(a, 25000, true);
  ({ rs: a } = run(a, [[{ type: 'r1/tick' }, dl + 30000]]));
  assert.equal(a.phase, 'bid');
  a = away(a, 45000, false);
  assert.equal(a.deadline, dl + 20000);
  ({ rs: a } = run(a, [[bid('t1', R.bidQid(a), 2, 46000), 46000], [{ type: 'r1/tick' }, dl + 19999]]));
  assert.deepEqual([a.phase, a.bids.t1.n], ['bid', 2]);
  ({ rs: a } = run(a, [[{ type: 'r1/tick' }, dl + 20000]]));
  assert.equal(a.phase, 'bids');
  // the summary is never frozen
  const end = { ...R.init(FIX), phase: 'end' };
  assert.equal(R.reduce(end, { type: 'r1/tick', away: true }, ctx(1)).rs, end);
});

test('buzz and bid codes carry a random part per round init: an old press never matches after «заново»', () => {
  const a = R.init(FIX);
  const b = R.init(FIX);
  assert.match(a.nonce, /^[0-9a-z]+$/);
  assert.notEqual(a.nonce, b.nonce);
  let pa = R.reduce(R.reduce(a, { type: 'r1/next' }, ctx(0)).rs, { type: 'r1/next' }, ctx(1000)).rs;
  let pb = R.reduce(R.reduce(b, { type: 'r1/next' }, ctx(0)).rs, { type: 'r1/next' }, ctx(1000)).rs;
  const old = R.phoneFor(pa, ctx(1000), 't1').qid;
  assert.notEqual(old, R.phoneFor(pb, ctx(1000), 't1').qid);
  assert.equal(R.reduce(pb, buzz('t1', old, 1500), ctx(1500)).rs, pb, 'old practice press ignored');
  assert.equal(R.reduce(pa, buzz('t1', old, 1500), ctx(1500)).rs.prac.presses.length, 1);
  // chorus and bids too; the same game keeps its codes over a reload (JSON)
  const ca = toChorus();
  const cb = toChorus();
  assert.equal(R.reduce(cb, buzz('t1', R.buzzQid(ca), 6000), ctx(6000)).rs, cb);
  assert.equal(R.buzzQid(JSON.parse(JSON.stringify(ca))), R.buzzQid(ca));
  const aa = toAuction();
  const ab = toAuction();
  assert.equal(R.reduce(ab, bid('t1', R.bidQid(aa), 2, 24000), ctx(24000)).rs, ab);
  // through the real reducer: «Заново с этими командами» re-inits r1 with a new code
  const C = { rounds: { r1: R }, content: { r1: FIX } };
  let st = S.initialState({ room: 'ROOM1' });
  st = { ...st, teams: TEAMS.map((t) => ({ ...t })), screen: 'lobby' };
  st = S.reduce(st, { type: 'round/start', id: 'r1' }, { ...C, now: 1 });
  const n1 = st.rounds.r1.nonce;
  st = S.reduce(st, { type: 'game/restart-keep-teams' }, { ...C, now: 2 });
  st = S.reduce(st, { type: 'round/start', id: 'r1' }, { ...C, now: 3 });
  assert.notEqual(st.rounds.r1.nonce, n1);
});

test('guard: a second next / right within 700 ms is a double press', () => {
  let rs = R.init(FIX);
  ({ rs } = run(rs, [[{ type: 'r1/next' }, 1000]]));
  const r = R.reduce(rs, { type: 'r1/next' }, ctx(1600));
  assert.equal(r.rs, rs);
  assert.equal(R.reduce(rs, { type: 'r1/next' }, ctx(1700)).rs.phase, 'practice');
  // Enter does not skip a playing song (a buzz that did not arrive must not lose the song)
  let c = toChorus();
  assert.equal(R.reduce(c, { type: 'r1/right' }, ctx(9000)).rs, c);
  ({ rs: c } = run(c, [[buzz('t1', R.buzzQid(c), 9000), 9000], [{ type: 'r1/right' }, 9300], [{ type: 'r1/right' }, 9800]]));
  assert.equal(c.phase, 'reveal');
  const again = R.reduce(c, { type: 'r1/right' }, ctx(9900));   // 600 ms after the right: ignored (not the next song)
  assert.equal(again.rs, c);
});

test('reload mid-song: state survives JSON and continues identically', () => {
  let rs = toChorus();
  ({ rs } = run(rs, [[buzz('t2', R.buzzQid(rs), 7000), 7000], [buzz('t1', R.buzzQid(rs), 7100), 7100]]));
  const copy = JSON.parse(JSON.stringify(rs));
  const steps = [[{ type: 'r1/wrong' }, 9000], [buzz('t1', `c1.${rs.nonce}.${rs.win + 1}`, 10000), 10000], [{ type: 'r1/right' }, 12000]];
  const a = run(rs, steps);
  const b = run(copy, steps);
  assert.deepEqual(b.rs, a.rs);
  assert.deepEqual(b.score, a.score);
  assert.equal(b.score[0].pts, 3);                             // 1.9 s heard before t2's buzz + 1 s after it -> price 3
});

test('line: plays to stopAt, then «Продолжите»; 1–4 toggle +1 for several teams; reveal resumes', () => {
  let rs = R.init(FIX);
  ({ rs } = drive(rs, 0, atCard('line')));
  const T = rs.at - 8000;                                       // the rules card showed at "8000"; Space at "11000"
  ({ rs } = run(rs, [[{ type: 'r1/next' }, T + 11000]]));
  assert.equal(rs.phase, 'play');
  assert.deepEqual(rs.mcmd.clip, { yt: 'YL', alts: ['M1', 'P1', 'U1'], start: 50, dur: 12, starts: { M1: 55 } });
  ({ rs } = run(rs, [[{ type: 'r1/stopped', tok: R.runTok(rs) }, T + 23500]]));
  assert.equal(rs.phase, 'cont');
  assert.equal(rs.natural, true);
  let score;
  ({ rs, score } = run(rs, [[{ type: 'r1/d1' }, T + 24000], [{ type: 'r1/d3' }, T + 24100], [{ type: 'r1/d1' }, T + 24200], [{ type: 'r1/d1' }, T + 24300]]));
  assert.deepEqual(score.map((e) => [e.team, e.pts]), [['t1', 1], ['t3', 1], ['t1', -1], ['t1', 1]]);
  assert.deepEqual(rs.awarded.sort(), ['t1', 't3']);
  ({ rs } = run(rs, [[{ type: 'r1/next' }, T + 26000]]));
  assert.equal(rs.phase, 'reveal');
  assert.deepEqual(rs.mcmd, { op: 'more', sec: 8 });
  ({ rs, score } = run(rs, [[{ type: 'r1/d2' }, T + 26500]]));      // awards still possible on the answer
  assert.deepEqual(score.map((e) => [e.team, e.pts]), [['t2', 1]]);
  assert.equal(rs.pts.t1 + rs.pts.t2 + rs.pts.t3, 3);
  // fallback when the player never says "ended": tick after stopAt + slack; reveal then plays from stopAt
  let l = R.init(FIX);
  ({ rs: l } = drive(l, 0, atCard('line')));
  ({ rs: l } = run(l, [[{ type: 'r1/next' }, l.at + 3000]]));
  const T2 = l.phaseAt;
  ({ rs: l } = run(l, [[{ type: 'r1/next' }, T2 + 4000]]));        // Space while playing = stop now
  assert.equal(l.phase, 'cont');
  assert.equal(l.natural, false);
  ({ rs: l } = run(l, [[{ type: 'r1/next' }, T2 + 5000]]));
  assert.equal(l.mcmd.op, 'play');
  assert.equal(l.mcmd.clip.start, 62);
  assert.equal(l.mcmd.clip.starts.M1, 67);
});

// to the auction bid phase; it opens at 23000 (bids close at 33000)
function toAuction(extra) {
  let rs = R.init(FIX);
  ({ rs } = drive(rs, -100000, atCard('auction'), extra));
  if (!(extra && extra.live)) ({ rs } = run(rs, [[{ type: 'r1/next' }, 21000, extra], [{ type: 'r1/next' }, 22000, extra]])); // practice bid -> shown
  ({ rs } = run(rs, [[{ type: 'r1/next' }, 23000, extra]]));
  return rs;
}

test('auction: sealed bids, lowest wins, tie -> earlier, pass excluded; points 3 / 2; steal +1', () => {
  let rs = toAuction();
  assert.equal(rs.phase, 'bid');
  assert.equal(R.current(rs).id, 'a1');
  const q = R.bidQid(rs);
  ({ rs } = run(rs, [[bid('t1', q, 2, 23500), 23500], [bid('t3', q, 0, 23600), 23600]]));
  assert.deepEqual(R.publicHost(rs, ctx(23600)).bidded, ['t1', 't3']);
  assert.equal(R.publicHost(rs, ctx(23600)).bids, undefined);  // sealed: no values on the remote / phones
  assert.equal(R.phoneFor(rs, ctx(23600), 't1').mine, 2);
  ({ rs } = run(rs, [[bid('t2', q, 2, 23700), 23700]]));       // all three bid -> closes at once
  assert.equal(rs.phase, 'bids');
  assert.equal(rs.winner, 't1');                               // 2 s tie: t1 was earlier
  assert.equal(rs.secs, 2);
  ({ rs } = run(rs, [[{ type: 'r1/next' }, 25000]]));
  assert.equal(rs.phase, 'auPlay');
  assert.equal(rs.mcmd.clip.dur, 2);
  ({ rs } = run(rs, [[{ type: 'r1/stopped', tok: R.runTok(rs) }, 27500]]));
  assert.equal(rs.phase, 'auAnswer');
  let score;
  ({ rs, score } = run(rs, [[{ type: 'r1/right' }, 29000]]));
  assert.deepEqual(score.map((e) => [e.team, e.pts]), [['t1', 3]]);
  // wrong -> others shout for +1 (not the winner)
  let w = toAuction();
  ({ rs: w } = run(w, [[bid('t2', R.bidQid(w), 5, 23500), 23500], [{ type: 'r1/tick' }, 33600]]));
  assert.equal(w.phase, 'bids');
  assert.equal(w.winner, 't2');
  ({ rs: w } = run(w, [[{ type: 'r1/next' }, 34400]]));
  w = clock(w, 35400);                                          // YouTube needed 1 s to start
  ({ rs: w } = run(w, [[{ type: 'r1/tick' }, 34400 + 5000 + 2500]]));
  assert.equal(w.phase, 'auPlay');                             // 6.5 s heard < 5 s + 2.5 s slack
  ({ rs: w } = run(w, [[{ type: 'r1/tick' }, 35400 + 5000 + 2500]]));
  assert.equal(w.phase, 'auAnswer');                           // fallback without the player's "ended"
  ({ rs: w, score } = run(w, [[{ type: 'r1/wrong' }, 42000], [{ type: 'r1/d2' }, 42500], [{ type: 'r1/d3' }, 42600]]));
  assert.equal(w.phase, 'auSteal');
  assert.deepEqual(score.map((e) => [e.team, e.pts]), [['t3', 1]]);
  ({ rs: w } = run(w, [[{ type: 'r1/next' }, 44000]]));
  assert.equal(w.phase, 'reveal');
  // right with N ≥ 3 -> 2 points
  let r3 = toAuction();
  ({ rs: r3 } = run(r3, [[bid('t3', R.bidQid(r3), 3, 23500), 23500], [{ type: 'r1/next' }, 25100], [{ type: 'r1/next' }, 26000]]));
  ({ rs: r3, score } = run(r3, [[{ type: 'r1/right' }, 27000]]));  // right while it plays
  assert.deepEqual(score.map((e) => [e.team, e.pts]), [['t3', 2]]);
  // nobody bids -> everybody hears 5 s, then anyone shouts
  let none = toAuction();
  ({ rs: none } = run(none, [[{ type: 'r1/tick' }, 33600]]));
  assert.equal(none.winner, null);
  assert.equal(none.secs, 5);
  ({ rs: none } = run(none, [[{ type: 'r1/next' }, 34400]]));
  ({ rs: none } = run(none, [[{ type: 'r1/stopped', tok: R.runTok(none) }, 39500]]));
  assert.equal(none.phase, 'auSteal');
});

test('live mode: digits mark the first team (chorus) and the winning team + seconds (auction); phones ignored', () => {
  const L = { live: true };
  let rs = toChorus(FIX, L);
  assert.equal(R.phoneFor(rs, ctx(5200, L), 't1').view, 'wait');
  assert.equal(R.reduce(rs, buzz('t1', R.buzzQid(rs), 6000), ctx(6000, L)).rs, rs);
  ({ rs } = run(rs, [[{ type: 'r1/d2' }, 6000, L]]));
  assert.equal(rs.phase, 'buzz');
  assert.equal(rs.first, 't2');
  let a = toAuction(L);
  assert.equal(a.phase, 'bid');
  ({ rs: a } = run(a, [[{ type: 'r1/d3' }, 24000, L], [{ type: 'r1/d1' }, 24200, L]]));
  assert.deepEqual([a.liveTeam, a.liveN], ['t3', 1]);
  ({ rs: a } = run(a, [[{ type: 'r1/d2' }, 24400, L]]));       // both set: a digit starts again with a team
  assert.deepEqual([a.liveTeam, a.liveN], ['t2', null]);
  ({ rs: a } = run(a, [[{ type: 'r1/d5' }, 24600, L], [{ type: 'r1/next' }, 25000, L]]));
  assert.deepEqual([a.phase, a.winner, a.secs], ['bids', 't2', 5]);
  assert.equal(R.reduce(a, { type: 'r1/tick' }, ctx(40000, L)).rs, a);  // no auto-close or timers on bids
});

test('singalong: no points, Space ends the round; summary state', () => {
  let rs = toAuction();
  ({ rs } = run(rs, [[{ type: 'r1/tick' }, 33600], [{ type: 'r1/next' }, 34400]]));
  ({ rs } = run(rs, [[{ type: 'r1/stopped', tok: R.runTok(rs) }, 40000]]));
  // «Кто знает?» holds Space for AU_STEAL_GUARD_MS after the music stopped (final-fix2 8)
  ({ rs } = run(rs, [[{ type: 'r1/next' }, 41600], [{ type: 'r1/next' }, 42400], [{ type: 'r1/tick' }, 45100]]));
  assert.equal(rs.phase, 'card');                               // «Поём все» rules: the song starts only on Space
  assert.equal(rs.mcmd.op, 'fade');
  ({ rs } = run(rs, [[{ type: 'r1/next' }, 45100]]));
  assert.equal(rs.phase, 'sing');
  assert.equal(rs.mcmd.op, 'play');
  assert.deepEqual([rs.mcmd.clip.start, rs.mcmd.clip.dur], [30, 50]);
  let score;
  ({ rs, score } = run(rs, [[{ type: 'r1/d1' }, 46000], [{ type: 'r1/right' }, 47000]]));
  assert.deepEqual(score, []);
  assert.equal(rs.phase, 'end');
  assert.equal(R.done(rs), true);
  assert.equal(rs.mcmd.op, 'fade');
});

test('X: next recording restarts the part; failed play leaves no alts; R replays', () => {
  let rs = toChorus();
  ({ rs } = run(rs, [[{ type: 'r1/spare' }, 7000]]));
  assert.equal(rs.alt, 1);
  assert.deepEqual([rs.mcmd.clip.yt, rs.mcmd.clip.start, rs.mcmd.clip.starts.Y1b], ['Y1b', 60, 62]);
  ({ rs } = run(rs, [[{ type: 'r1/failed', tok: R.runTok(rs) }, 8000]]));
  assert.equal(R.altsLeft(rs), 0);
  assert.equal(R.reduce(rs, { type: 'r1/spare' }, ctx(8100)).rs, rs);   // no spare songs in the fixture
  const tok = R.runTok(rs);
  ({ rs } = run(rs, [[{ type: 'r1/replay' }, 9000]]));
  assert.notEqual(R.runTok(rs), tok);
  assert.equal(rs.playedMs, 0);
});

test('publicHost never carries the answer before the reveal; keyHints per phase', () => {
  let rs = toChorus();
  const hasAnswer = (o) => /C1|"title"|artist/.test(JSON.stringify(o));
  assert.equal(hasAnswer(R.publicHost(rs, ctx(6000))), false);
  assert.equal(hasAnswer(R.phoneFor(rs, ctx(6000), 't1')), false);
  ({ rs } = run(rs, [[buzz('t1', R.buzzQid(rs), 6000), 6000]]));
  assert.equal(hasAnswer(R.publicHost(rs, ctx(6000))), false);
  assert.ok(R.keyHints(rs, ctx(6000)).includes('Enter — верно'));
  ({ rs } = run(rs, [[{ type: 'r1/right' }, 7000]]));
  assert.equal(R.publicHost(rs, ctx(7000)).title, 'C1');
});

test('lyrics: LRC parsing and current line', () => {
  const L = R.parseLrc('[00:35.51] И уносят меня\n[00:39.20]\n[01:21.34][02:00.00] Декабрь\nno stamp');
  assert.deepEqual(L.map((x) => [x.t, x.text]), [[35.51, 'И уносят меня'], [39.2, ''], [81.34, 'Декабрь'], [120, 'Декабрь']]);
  assert.equal(R.lineAt(L, 10), -1);
  assert.equal(R.lineAt(L, 36), 0);
  assert.equal(R.lineAt(L, 90), 2);
  assert.equal(R.LYRICS_KEY('s1'), 'ng26.lyrics.s1');
  assert.match(R.lyricsUrl({ track_name: 'Три белых коня', artist_name: 'Лариса Долина', duration: 137 }), /^https:\/\/lrclib\.net\/api\/get\?track_name=.+&artist_name=.+&duration=137$/);
});

test('through the real host reducer: buzz and bid arrive as answer / bet kinds (no state.js change)', () => {
  let st = S.initialState({ room: 'TEST01', hostKey: 'k', secret: 's' });
  const c = (now) => ({ now, rounds: { r1: R }, content: { r1: FIX } });
  st = S.reduce(st, { type: 'teams/set', teams: TEAMS.map((t) => ({ ...t, members: [] })) }, c(0));
  st = S.reduce(st, { type: 'round/start', id: 'r1' }, c(0));
  for (const [a, now] of [[{ type: 'r1/next' }, 1000], [{ type: 'r1/next' }, 2000], [{ type: 'r1/next' }, 8000]]) st = S.reduce(st, a, c(now));
  const rs = st.rounds.r1;
  const pv = S.publicView(st, c(5200));
  assert.equal(pv.phones.t2.view, 'buzz');
  const qid = pv.phones.t2.qid;
  st = S.reduce(st, { type: 'phone/in', msg: { mid: 'm1', from: 'd2', team: 't2', kind: 'answer', payload: { qid, value: 1 } } }, c(9000));
  assert.equal(st.rounds.r1.first, 't2');
  assert.deepEqual(S.publicView(st, c(9000)).answered, ['t2']);
  st = S.reduce(st, { type: 'r1/right' }, c(10000));
  assert.equal(S.scores(st).t2, 3);                             // price 3 (1 s heard)
  assert.equal(rs.i, 0);
});

test('real content/music2.json: blocks in order (4, + «Напой» when it has hum songs), joker on a chorus, the whole round runs to the end', () => {
  const content = JSON.parse(readFileSync(new URL('../content/music2.json', import.meta.url), 'utf8'));
  let rs = R.init(content);
  assert.equal(rs.bad, 0);
  const want = ['chorus', 'line', 'auction', ...(content.items.some((x) => x && x.mode === 'hum' && !x.spare) ? ['hum'] : []), 'singalong'];
  assert.deepEqual(rs.blocks.map((b) => b.mode), want);
  assert.equal(rs.items[rs.joker].mode, 'chorus');
  let t = 0;
  for (let k = 0; k < 200 && rs.phase !== 'end'; k++) {
    t += 3000;
    const a = rs.phase === 'buzz' || rs.phase === 'lbuzz' || rs.phase === 'humGo' ? { type: 'r1/right' } : rs.phase === 'auAnswer' ? { type: 'r1/wrong' } : { type: 'r1/next' };
    rs = R.reduce(rs, a, ctx(t)).rs;
    rs = R.reduce(rs, { type: 'r1/tick' }, ctx(t + 10)).rs;
  }
  assert.equal(rs.phase, 'end');
});

// ---------------------------------------------------------------- music.js additions (fake player, as tests/music.test.mjs)
function fakeYT() {
  const players = [];
  class Player {
    constructor(host, cfg) {
      this.cfg = cfg; this.state = -1; this.t = 0; this.loads = []; this.vol = 100;
      players.push(this);
      this.iv = setInterval(() => this.advance(0.5), 10); this.iv.unref?.();
      setTimeout(() => cfg.events.onReady({ target: this }), 5);
    }
    loadVideoById(o) { this.loads.push(o); this.id = o.videoId; this.t = o.startSeconds; this.end = o.endSeconds; this.state = 3; setTimeout(() => { if (this.state === 3) this.state = 1; }, 5); }
    advance(sec) { if (this.state !== 1) return; this.t += sec; if (this.end != null && this.t >= this.end) { this.t = this.end; this.state = 0; this.cfg.events.onStateChange({ data: 0 }); } }
    getPlayerState() { return this.state; } getCurrentTime() { return this.t; } getDuration() { return 300; } getVideoData() { return { title: 'T' }; }
    pauseVideo() { if (this.state === 1 || this.state === 3) this.state = 2; } playVideo() { this.state = 1; } stopVideo() { this.state = 5; }
    seekTo(t) { this.t = t; this.end = null; } mute() {} unMute() {} setVolume(v) { this.vol = v; } getVolume() { return this.vol; } getIframe() { return null; }
  }
  return { YT: { Player }, players };
}
const el = () => ({ style: {}, setAttribute() {}, appendChild() {} });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 3000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timeout'); await wait(10); } };

test('music.js: clip.starts gives a recording its own start and end; clipTime counts from it', async () => {
  const f = fakeYT();
  const m = createMusic(el(), { YT: f.YT, pollMs: 10 });
  await m.ready;
  m.play({ yt: 'A', alts: [], start: 50, dur: 12, starts: { A: 55 } }, {});
  await until(() => f.players[0].loads.length === 1);
  assert.deepEqual(f.players[0].loads[0], { videoId: 'A', startSeconds: 55, endSeconds: 67 });
  await until(() => m.status().state === 'playing');
  assert.ok(m.clipTime() >= 0 && m.clipTime() < 12);
  await until(() => m.status().state === 'ended', 3000);
  assert.ok(Math.abs(f.players[0].t - 67) < 0.6);
  m.stop();
});

test('music.js: continueFor plays on from the paused point for the given time', async () => {
  const f = fakeYT();
  const m = createMusic(el(), { YT: f.YT, pollMs: 10 });
  await m.ready;
  m.play({ yt: 'B', start: 10, dur: 21 }, {});
  await until(() => m.status().state === 'playing');
  await until(() => f.players[0].t >= 14);
  m.pause();
  const t = f.players[0].t;
  assert.equal(m.status().state, 'paused');
  m.continueFor(3000);
  await until(() => m.status().state === 'playing');
  await until(() => m.status().state === 'ended', 3000);
  assert.ok(Math.abs(f.players[0].t - (t + 3)) < 0.8, `stopped at ${f.players[0].t}, paused at ${t}`);
  m.continueFor(2000);                                          // after the end: on again from there
  await until(() => m.status().state === 'playing');
  await until(() => m.status().state === 'ended', 3000);
  assert.ok(f.players[0].t > t + 4);
  m.stop();
});

// ---------------------------------------------------------------- flow-A 08.12: host-paced rules, practice bid, ЗНАЕМ! in the line block, hold, now/say
test('flow-A auction: rules card -> practice bid (not counted) -> bids shown -> first auction song; live mode skips it', () => {
  let rs = R.init(FIX);
  ({ rs } = drive(rs, -100000, atCard('auction')));
  assert.deepEqual(R.keyHints(rs, ctx(1)), ['Пробел — пробная ставка']);
  ({ rs } = run(rs, [[{ type: 'r1/next' }, 1000]]));
  assert.equal(rs.phase, 'bprac');
  const v = R.phoneFor(rs, ctx(1000), 't1');
  assert.deepEqual([v.view, v.practice, v.qid], ['bid', true, R.pbidQid(rs)]);
  assert.equal(R.reduce(rs, { type: 'r1/tick' }, ctx(900000)).rs, rs, 'no timer on the practice bid');
  let score;
  ({ rs, score } = run(rs, [[bid('t1', R.pbidQid(rs), 3, 1500), 1500], [bid('t2', R.pbidQid(rs), 2, 1600), 1600], [bid('t2', R.pbidQid(rs), 1, 1650), 1650]]));
  assert.deepEqual(R.answered(rs, ctx(1700)).sort(), ['t1', 't2']);
  ({ rs } = run(rs, [[bid('t3', R.pbidQid(rs), 0, 1700), 1700]]));   // everyone bid -> shown
  assert.equal(rs.phase, 'bpshow');
  assert.deepEqual(R.pracWinner(rs), { team: 't2', secs: 2 });
  assert.deepEqual(R.publicHost(rs, ctx(1700)).bids, { t1: 3, t2: 2, t3: 0 });
  ({ rs, score } = run(rs, [[{ type: 'r1/next' }, 3000]]));
  assert.deepEqual([rs.phase, rs.bpracDone, score.length], ['bid', true, 0]);
  assert.deepEqual(rs.pts, {});
  let l = R.init(FIX);
  ({ rs: l } = drive(l, -100000, atCard('auction'), { live: true }));
  ({ rs: l } = run(l, [[{ type: 'r1/next' }, 1000, { live: true }]]));
  assert.equal(l.phase, 'bid');
});

test('flow-A line: music stops -> ЗНАЕМ! opens; first press sings; right +1, wrong locks and reopens', () => {
  let rs = R.init(FIX);
  ({ rs } = drive(rs, 0, atCard('line')));
  assert.equal(R.rulesOf('line', false).some((x) => /ЗНАЕМ/.test(x)), true);
  ({ rs } = run(rs, [[{ type: 'r1/next' }, rs.at + 1000]]));
  assert.equal(rs.phase, 'play');
  assert.equal(R.phoneFor(rs, ctx(rs.at), 't1').view, 'wait');             // no button while it plays
  ({ rs } = run(rs, [[{ type: 'r1/stopped', tok: R.runTok(rs) }, rs.at + 13000]]));
  assert.equal(rs.phase, 'cont');
  const t0 = rs.at;
  const q1 = R.buzzQid(rs);
  assert.deepEqual([R.phoneFor(rs, ctx(t0), 't1').view, R.phoneFor(rs, ctx(t0), 't1').open], ['buzz', true]);
  ({ rs } = run(rs, [[buzz('t2', q1, t0 + 500), t0 + 500], [buzz('t1', q1, t0 + 650), t0 + 650]]));
  assert.deepEqual([rs.phase, rs.first], ['lbuzz', 't2']);
  assert.equal(R.reduce(rs, { type: 'r1/next' }, ctx(t0 + 5000)).rs, rs, 'Space needs a verdict');
  ({ rs } = run(rs, [[{ type: 'r1/wrong' }, t0 + 5000]]));
  assert.deepEqual([rs.phase, rs.locked], ['cont', ['t2']]);
  assert.notEqual(R.buzzQid(rs), q1);
  assert.equal(R.phoneFor(rs, ctx(t0 + 5000), 't2').locked, true);
  let score;
  ({ rs, score } = run(rs, [[buzz('t3', R.buzzQid(rs), t0 + 6000), t0 + 6000], [{ type: 'r1/right' }, t0 + 7000]]));
  assert.deepEqual(score.map((e) => [e.team, e.pts]), [['t3', 1]]);
  assert.deepEqual([rs.phase, rs.verdict, rs.awarded], ['reveal', 'right', ['t3']]);
  ({ rs, score } = run(rs, [[{ type: 'r1/d3' }, t0 + 8000]]));            // 3 on the answer screen takes it back
  assert.deepEqual(score.map((e) => [e.team, e.pts]), [['t3', -1]]);
});

test('flow-A hold: the shell hold freezes the round like the scoreboard; both reasons must be off', () => {
  let a = toAuction();                                          // bids close at 33000
  const dl = a.deadline;
  a = R.reduce(a, { type: 'r1/hold', on: true }, ctx(25000)).rs;
  assert.notEqual(a.away, null);
  assert.equal(R.phoneFor(a, ctx(25000), 't1').text, '⏸ Пауза — ждём ведущего');
  assert.match(R.publicHost(a, ctx(25000)).now, /Пауза/);
  ({ rs: a } = run(a, [[{ type: 'r1/tick' }, dl + 30000]]));
  assert.equal(a.phase, 'bid');
  a = R.reduce(a, { type: 'r1/tick', away: true }, ctx(30000)).rs;          // and the scoreboard on top
  a = R.reduce(a, { type: 'r1/hold', on: false }, ctx(40000)).rs;
  assert.notEqual(a.away, null, 'still away (screen)');
  a = R.reduce(a, { type: 'r1/tick', away: false }, ctx(45000)).rs;
  assert.equal(a.away, null);
  assert.equal(a.deadline, dl + 20000);
});

test('flow-A now/say: every phase of the real content has both, short enough, never the song before the reveal', () => {
  const content = JSON.parse(readFileSync(new URL('../content/music2.json', import.meta.url), 'utf8'));
  let rs = R.init(content);
  let t = 0;
  const phases = new Set();
  for (let k = 0; k < 400 && rs.phase !== 'end'; k++) {
    t += 3000;
    const h = R.publicHost(rs, ctx(t));
    phases.add(rs.phase);
    assert.ok(h.now && h.now.length <= 60 && h.say && h.say.length <= 160, `${rs.phase}: ${h.now} / ${h.say}`);
    const it = R.current(rs);
    if (it && rs.phase !== 'reveal') {
      for (const x of [it.title, it.answerLine].filter((x) => x && x.length > 3)) assert.ok(!(h.now + h.say).includes(x), `${rs.phase} leaks ${x}`);
    }
    if (rs.phase === 'cont') rs = R.reduce(rs, buzz('t1', R.buzzQid(rs), t), ctx(t)).rs;
    else rs = R.reduce(rs, rs.phase === 'buzz' || rs.phase === 'lbuzz' ? { type: 'r1/right' } : rs.phase === 'auAnswer' ? { type: 'r1/wrong' } : { type: 'r1/next' }, ctx(t)).rs;
    rs = R.reduce(rs, { type: 'r1/tick' }, ctx(t + 10)).rs;
  }
  for (const p of ['intro', 'card', 'practice', 'play', 'cont', 'lbuzz', 'reveal', 'joker', 'bprac', 'bpshow', 'bid', 'bids', 'sing']) assert.ok(phases.has(p), p);
  assert.ok(R.publicHost(rs, ctx(t)).say.length > 0);
});

test('flow-A summary: manual ± while r1 is current counts into the round table (ctx.manual)', () => {
  const C = { rounds: { r1: R }, content: { r1: FIX } };
  let st = S.initialState({ room: 'ROOMM' });
  st = { ...st, teams: TEAMS.map((t) => ({ ...t })), screen: 'lobby' };
  st = S.reduce(st, { type: 'score/add', team: 't1', pts: 5 }, { ...C, now: 1 });   // lobby, before r1: not r1's
  st = S.reduce(st, { type: 'round/start', id: 'r1' }, { ...C, now: 2 });
  st = S.reduce(st, { type: 'score/add', team: 't2', pts: 1 }, { ...C, now: 3 });
  st = S.reduce(st, { type: 'screen/go', screen: 'scores' }, { ...C, now: 4 });
  st = S.reduce(st, { type: 'score/add', team: 't2', pts: -2 }, { ...C, now: 5 });
  assert.deepEqual(S.roundContext(st, { now: 6 }).manual, { t2: -1 });
  st = S.reduce(st, { type: 'round/reset', id: 'r1' }, { ...C, now: 7 });
  assert.deepEqual(S.roundContext(st, { now: 8 }).manual, {}, 'a reset round starts its table from zero');
  assert.deepEqual(S.scores(st), { t1: 5, t2: -1, t3: 0 }, 'manual points stay in the game');
});
