// tests/music.test.mjs (MUSIC) — music.js logic against a fake YouTube player; overrides in music-check.js.
import test from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
globalThis.document = { createElement: () => ({ style: {}, setAttribute() {} }), activeElement: null };

const { createMusic, checkClip, ERR_TIMEOUT } = await import('../js/host/music.js');
const { applyOverrides, saveOverride, OVERRIDES_KEY, m2Key, itemClip } = await import('../js/host/music-check.js');
const { cleanItem } = await import('../js/rounds/r1-music2.js');

// behavior per video id: 'play' (default), an error code number, 'stall' (never starts)
function fakeYT(behavior = {}) {
  const players = [];
  class Player {
    constructor(host, cfg) {
      this.cfg = cfg; this.state = -1; this.t = 0; this.loads = []; this.vol = 100;
      players.push(this);
      this.iv = setInterval(() => this.advance(0.5), 10); // 50x speed
      this.iv.unref?.();
      setTimeout(() => cfg.events.onReady({ target: this }), 5);
    }
    loadVideoById(o) {
      this.loads.push(o); this.id = o.videoId; this.t = o.startSeconds; this.end = o.endSeconds; this.state = 3;
      const b = behavior[o.videoId] ?? 'play';
      if (typeof b === 'number') setTimeout(() => { this.state = -1; this.cfg.events.onError({ data: b }); }, 5);
      else if (b === 'play') setTimeout(() => { if (this.id === o.videoId && this.state === 3) this.state = 1; }, 5);
    }
    advance(sec) {
      if (this.state !== 1) return;
      this.t += sec;
      if (this.end != null && this.t >= this.end) { this.t = this.end; this.state = 0; this.cfg.events.onStateChange({ data: 0 }); }
    }
    getPlayerState() { return this.state; }
    getCurrentTime() { return this.t; }
    getDuration() { return 300; }
    getVideoData() { return { title: 'T-' + this.id }; }
    pauseVideo() { if (this.state === 1 || this.state === 3) this.state = 2; }
    playVideo() { this.state = 1; }
    stopVideo() { this.state = 5; }
    seekTo(t) { this.t = t; }
    mute() { this.muted = true; } unMute() { this.muted = false; }
    setVolume(v) { this.vol = v; } getVolume() { return this.vol; }
    getIframe() { return null; }
  }
  return { YT: { Player }, players };
}

const el = () => ({ style: {}, setAttribute() {}, appendChild() {} });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 3000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timeout'); await wait(10); } };

test('ready resolves true and player vars are set', async () => {
  const f = fakeYT();
  const m = createMusic(el(), { YT: f.YT, pollMs: 10 });
  assert.equal(await m.ready, true);
  const pv = f.players[0].cfg.playerVars;
  assert.equal(pv.controls, 0); assert.equal(pv.disablekb, 1); assert.equal(pv.rel, 0); assert.equal(pv.playsinline, 1);
});

test('plays start..start+dur and calls onEnd once', async () => {
  const f = fakeYT();
  const m = createMusic(el(), { YT: f.YT, pollMs: 10 });
  const ends = []; let started = null;
  m.play({ yt: 'A', start: 30, dur: 12, alts: ['B'] }, { onStart: (id) => (started = id), onEnd: (r) => ends.push(r) });
  await until(() => ends.length === 1);
  await wait(100);
  assert.equal(started, 'A');
  assert.deepEqual(ends, [{ ok: true, usedId: 'A', error: null }]);
  assert.deepEqual(f.players[0].loads[0], { videoId: 'A', startSeconds: 30, endSeconds: 42 });
  assert.ok(f.players[0].t >= 42 - 0.01 && f.players[0].t < 43);
});

test('player error 150 switches to the next alt automatically', async () => {
  const f = fakeYT({ A: 150, B: 101 });
  const m = createMusic(el(), { YT: f.YT, pollMs: 10 });
  const ends = [];
  m.play({ yt: 'A', start: 0, dur: 5, alts: ['B', 'C'] }, { onEnd: (r) => ends.push(r) });
  await until(() => ends.length === 1);
  assert.deepEqual(f.players[0].loads.map((l) => l.videoId), ['A', 'B', 'C']);
  assert.deepEqual(ends[0], { ok: true, usedId: 'C', error: null });
});

test('every id fails -> onEnd ok:false and lastError', async () => {
  const f = fakeYT({ A: 153, B: 100 });
  const m = createMusic(el(), { YT: f.YT, pollMs: 10 });
  const ends = [];
  m.play({ yt: 'A', start: 0, dur: 5, alts: ['B'] }, { onEnd: (r) => ends.push(r) });
  await until(() => ends.length === 1);
  assert.deepEqual(ends[0], { ok: false, usedId: null, error: 100 });
  assert.equal(m.lastError, 100);
});

test('video that never starts -> next alt after the start timeout', async () => {
  const f = fakeYT({ A: 'stall' });
  const m = createMusic(el(), { YT: f.YT, pollMs: 10, startTimeoutMs: 150 });
  const ends = [];
  m.play({ yt: 'A', start: 0, dur: 3, alts: ['B'] }, { onEnd: (r) => ends.push(r) });
  await until(() => ends.length === 1);
  assert.equal(ends[0].usedId, 'B');
  assert.equal(m.lastError, ERR_TIMEOUT);
});

test('stop cancels without onEnd', async () => {
  const f = fakeYT();
  const m = createMusic(el(), { YT: f.YT, pollMs: 10 });
  const ends = [];
  m.play({ yt: 'A', start: 0, dur: 12, alts: [] }, { onEnd: (r) => ends.push(r) });
  await until(() => f.players[0].state === 1);
  m.stop();
  await wait(400);
  assert.equal(ends.length, 0);
  assert.equal(f.players[0].state, 5);
});

test('extend continues past the end (endSeconds sticks -> reload from the end)', async () => {
  const f = fakeYT();
  const m = createMusic(el(), { YT: f.YT, pollMs: 10 });
  const ends = [];
  m.play({ yt: 'A', start: 10, dur: 4, alts: [] }, { onEnd: (r) => ends.push(r) });
  await until(() => ends.length === 1);
  m.extend(3000);
  await until(() => f.players[0].t >= 16.9, 4000);
  await wait(200);
  const p = f.players[0];
  assert.notEqual(p.state, 1, 'stops again after the extension');
  assert.ok(p.t >= 17 - 0.01 && p.t < 18.6, 't=' + p.t);
  assert.equal(ends.length, 1);
  assert.equal(p.loads.at(-1).videoId, 'A');
});

test('replay keeps the id that worked', async () => {
  const f = fakeYT({ A: 150 });
  const m = createMusic(el(), { YT: f.YT, pollMs: 10 });
  const ends = [];
  m.play({ yt: 'A', start: 0, dur: 2, alts: ['B'] }, { onEnd: (r) => ends.push(r) });
  await until(() => ends.length === 1);
  m.replay();
  await until(() => ends.length === 2);
  assert.deepEqual(f.players[0].loads.map((l) => l.videoId), ['A', 'B', 'B']);
});

test('checkClip: ok with used id, error when nothing plays', async () => {
  const f = fakeYT({ X: 150 });
  const m = createMusic(el(), { YT: f.YT, pollMs: 10 });
  const r1 = await checkClip(m, { yt: 'X', start: 0, dur: 12, alts: ['Y'] });
  assert.equal(r1.ok, true); assert.equal(r1.usedId, 'Y'); assert.equal(r1.error, null);
  assert.equal(f.players[0].muted, true);
  const r2 = await checkClip(m, { yt: 'X', start: 0, dur: 12, alts: [] });
  assert.deepEqual({ ok: r2.ok, usedId: r2.usedId, error: r2.error }, { ok: false, usedId: null, error: 150 });
});

test('applyOverrides: round-1 items (music2) by id, quiz clips by yt; a stale correction is ignored', () => {
  store.delete(OVERRIDES_KEY);
  saveOverride(m2Key('l1'), { yt: 'YL', start: 49, stopAt: 62.5 });
  saveOverride(m2Key('c1'), { yt: 'OLD', start: 1 });               // main recording changed since: ignored
  saveOverride('Q', { start: 4, dur: 9 });
  const music2 = { items: [
    { id: 'l1', mode: 'line', yt: 'YL', alts: ['A1', 'A2'], altStarts: { A1: 55 }, start: 50, stopAt: 62, title: 'L' },
    { id: 'c1', mode: 'chorus', yt: 'YC', start: 30, title: 'C' },
  ] };
  const out = applyOverrides(music2);
  assert.deepEqual([out.items[0].start, out.items[0].stopAt, out.items[0].altStarts.A1], [49, 62.5, 54]);
  assert.equal(out.items[1].start, 30);
  assert.equal(music2.items[0].start, 50, 'input not mutated');
  // the round plays the corrected clip; the measured alt keeps its stop point (start moved, length grew by 1.5 s)
  const it = cleanItem(out.items[0], 0);
  const clip = itemClip(it);
  assert.deepEqual([clip.yt, clip.start, clip.dur, clip.starts.A1], ['YL', 49, 13.5, 54]);
  const quiz = { questions: [{ id: 'q6', clip: { yt: 'Q', start: 0, dur: 12, alts: [] } }, { id: 'q1' }] };
  const oq = applyOverrides(quiz);
  assert.deepEqual([oq.questions[0].clip.start, oq.questions[0].clip.dur], [4, 9]);
  saveOverride(m2Key('l1'), null);
  assert.equal(applyOverrides(music2).items[0].start, 50, 'reset');
});

// ---- fix-B 08.12: status() for the red "не играет" line; replay after a total failure
test('status(): idle -> loading -> playing -> paused -> playing -> ended; stop -> idle', async () => {
  const f = fakeYT({ A: 'stall' });
  const m = createMusic(el(), { YT: f.YT, pollMs: 10, startTimeoutMs: 60000 });
  await m.ready;
  assert.equal(m.status().state, 'idle');
  const t0 = Date.now();
  m.play({ yt: 'A', start: 0, dur: 2 });
  await wait(40);
  const ld = m.status();
  assert.equal(ld.state, 'loading');
  assert.ok(ld.since >= t0 && ld.since <= Date.now(), 'since = when play was asked');
  m.stop();
  assert.equal(m.status().state, 'idle');
  const ends = [];
  m.play({ yt: 'B', start: 0, dur: 2 }, { onEnd: (r) => ends.push(r) });
  await until(() => m.status().state === 'playing');
  m.pause();
  assert.equal(m.status().state, 'paused');
  m.resume();
  await until(() => m.status().state === 'playing');
  await until(() => ends.length === 1);
  await wait(30);
  assert.equal(m.status().state, 'ended');
  m.stop();
});

test('status(): every id fails -> failed with the code; replay then tries all ids again', async () => {
  const f = fakeYT({ A: 150, B: 101 });
  const m = createMusic(el(), { YT: f.YT, pollMs: 10 });
  const ends = [];
  m.play({ yt: 'A', start: 0, dur: 2, alts: ['B'] }, { onEnd: (r) => ends.push(r) });
  await until(() => ends.length === 1);
  const st = m.status();
  assert.equal(st.state, 'failed');
  assert.equal(st.error, 101);
  assert.equal(st.n, 2);
  const before = f.players[0].loads.length;
  m.replay();
  await until(() => f.players[0].loads.length >= before + 2);
  assert.deepEqual(f.players[0].loads.slice(before).map((l) => l.videoId), ['A', 'B'], 'replay after failure starts from the first id');
  await until(() => ends.length === 2);
  m.stop();
});

test('status(): started but the player stopped before the end -> stalled with since', async () => {
  const f = fakeYT();
  const m = createMusic(el(), { YT: f.YT, pollMs: 10 });
  m.play({ yt: 'A', start: 0, dur: 60 });
  await until(() => m.status().state === 'playing');
  f.players[0].state = 3;                     // buffering forever
  f.players[0].playVideo = () => {};          // and the resume attempt does nothing
  const t = Date.now();
  await until(() => m.status().state === 'stalled');
  const st = m.status();
  assert.ok(st.since >= t - 20, 'since = when it stopped playing');
  m.stop();
});
