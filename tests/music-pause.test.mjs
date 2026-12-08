// tests/music-pause.test.mjs — music.js: pause() also holds a clip that is still loading (music-visual 08.12, review item).
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.document = globalThis.document || { createElement: () => ({ style: {}, setAttribute() {} }), activeElement: null };
const { createMusic } = await import('../js/host/music.js');

// fake IFrame player: loadVideoById -> BUFFERING (3), PLAYING (1) after `loadMs`; time runs 0.5 s per 10 ms while playing
function fakeYT(loadMs = 60) {
  const players = [];
  class Player {
    constructor(host, cfg) {
      this.cfg = cfg; this.state = -1; this.t = 0; this.vol = 100; this.calls = [];
      players.push(this);
      this.iv = setInterval(() => { if (this.state === 1) this.t += 0.5; }, 10); this.iv.unref?.();
      setTimeout(() => cfg.events.onReady({ target: this }), 5);
    }
    loadVideoById(o) { this.id = o.videoId; this.t = o.startSeconds; this.state = 3; setTimeout(() => { if (this.state === 3) this.state = 1; }, loadMs); }
    getPlayerState() { return this.state; } getCurrentTime() { return this.t; } getDuration() { return 300; } getVideoData() { return { title: 'T' }; }
    pauseVideo() { this.calls.push('pause'); if (this.state === 1) this.state = 2; } // like YouTube: a pause while buffering is lost
    playVideo() { this.calls.push('play'); this.state = 1; } stopVideo() { this.state = 5; }
    seekTo(t) { this.t = t; } mute() {} unMute() {} setVolume(v) { this.vol = v; } getVolume() { return this.vol; } getIframe() { return null; }
  }
  return { YT: { Player }, players };
}
const el = () => ({ style: {}, setAttribute() {}, appendChild() {} });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('pause() while the clip loads: the video is paused the moment it starts; resume() plays it; play() clears the pause', async () => {
  const { YT, players } = fakeYT(60);
  const m = createMusic(el(), { YT, pollMs: 10 });
  await m.ready;
  m.play({ yt: 'A', start: 10, dur: 30 });
  await wait(20);
  assert.equal(m.status().state, 'loading');
  assert.equal(m.canPause(), true);                 // loading counts: P can hold it
  m.pause();
  assert.equal(m.isPaused(), true);
  assert.equal(m.canPause(), false);
  await wait(150);
  const p = players[0];
  assert.equal(p.state, 2, 'paused as soon as it reached PLAYING');
  assert.equal(m.status().state, 'paused');
  const t0 = p.t;
  await wait(60);
  assert.equal(p.t, t0, 'time does not move while paused');
  m.resume();
  await wait(60);
  assert.equal(p.state, 1);
  assert.equal(m.status().state, 'playing');
  m.pause();
  m.play({ yt: 'B', start: 0, dur: 30 });           // a new play clears the pause
  assert.equal(m.isPaused(), false);
  await wait(150);
  assert.equal(m.status().state, 'playing');
  m.stop();
});
