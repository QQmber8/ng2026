import test from 'node:test';
import assert from 'node:assert/strict';
import * as B from '../js/rounds/bed.js';

// Fake WebAudio: records oscillators and gain automation.
class P {
  constructor(v = 0) { this.value = v; this.ev = []; }
  setValueAtTime(v, t) { this.ev.push(['set', v, t]); this.value = v; }
  linearRampToValueAtTime(v, t) { this.ev.push(['lin', v, t]); }
  exponentialRampToValueAtTime(v, t) { this.ev.push(['exp', v, t]); }
  cancelScheduledValues() {}
}
class N { connect() {} }
class FakeAC {
  constructor() { this.currentTime = 0; this.state = 'running'; this.sampleRate = 8000; this.destination = new N(); this.oscs = []; FakeAC.last = this; }
  createGain() { const n = new N(); n.gain = new P(1); return n; }
  createBiquadFilter() { const n = new N(); n.frequency = new P(); n.Q = new P(); return n; }
  createDelay() { const n = new N(); n.delayTime = new P(); return n; }
  createOscillator() { const n = new N(); n.type = 'sine'; n.frequency = new P(); n.start = (t) => { n.t = t; }; n.stop = () => {}; this.oscs.push(n); return n; }
  createBuffer(ch, len) { const d = new Float32Array(len); return { getChannelData: () => d }; }
  createBufferSource() { const n = new N(); n.start = () => {}; n.stop = () => {}; return n; }
  resume() { return Promise.resolve(); }
}
const mem = {};
const fakeStorage = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); } };

test('no WebAudio (Node, old browser): start / stop are harmless no-ops', () => {
  assert.equal(B.startBed(), false);
  assert.equal(B.isBedOn(), false);
  B.stopBed();
  B.stopBed(true);
});

test('plays a quiet loop: master gain 0.12 with a fade-in, soft waveforms only, 8 bars at 110 BPM', () => {
  globalThis.AudioContext = FakeAC;
  globalThis.localStorage = fakeStorage;
  assert.equal(B.startBed(), true);
  assert.equal(B.isBedOn(), true);
  const ac = FakeAC.last;
  const S = B.__bed.S;
  const ramp = S.master.gain.ev.find((e) => e[0] === 'lin');
  assert.equal(ramp[1], B.BED_GAIN);
  assert.ok(ramp[2] >= 1, 'fade-in, not a jump');
  assert.ok(B.BED_GAIN <= 0.12);
  assert.ok(Math.abs(B.LOOP_SEC - 8 * 4 * 60 / 110) < 1e-9);
  for (let t = 0; t <= B.LOOP_SEC + 0.5; t += 0.1) { ac.currentTime = t; B.__bed.pump(); }
  assert.ok(ac.oscs.length > 100, `notes scheduled: ${ac.oscs.length}`);
  assert.ok(ac.oscs.every((o) => o.type === 'sine' || o.type === 'triangle'), 'no square / sawtooth');
  assert.ok(ac.oscs.every((o, k) => k === 0 || o.t >= ac.oscs[k - 1].t - 1e-9), 'notes in time order');
  // tune: D major pentatonic only (D E F# A B); bass roots D, B, G, A (D major scale)
  const PENTA = new Set([2, 4, 6, 9, 11]);
  for (const bar of B.__bed.PROG) {
    for (const m of [...bar.arp, ...(bar.bell ? [bar.bell] : [])]) assert.ok(PENTA.has(m % 12), `midi ${m}`);
    assert.ok([2, 11, 7, 9].includes(bar.bass % 12), `bass ${bar.bass}`);
  }
  B.stopBed(true);
  assert.equal(B.isBedOn(), false);
});

test('key B: mute is remembered in localStorage ng26.bed and wins over startBed; unmute resumes a wanted bed', () => {
  globalThis.AudioContext = FakeAC;
  globalThis.localStorage = fakeStorage;
  B.startBed();
  assert.equal(B.isBedOn(), true);
  assert.equal(B.toggleBedMuted(), true);
  assert.equal(mem['ng26.bed'], 'off');
  assert.equal(B.isBedMuted(), true);
  assert.equal(B.isBedOn(), false, 'fading out');
  assert.equal(B.startBed(), false, 'muted: next question stays silent');
  assert.equal(B.toggleBedMuted(), false);
  assert.equal(mem['ng26.bed'], 'on');
  assert.equal(B.isBedOn(), true, 'unmuted while a question runs: plays again');
  B.stopBed(true);
});

test('stops by itself when its screen is gone or hidden (scoreboard, lobby, next round)', () => {
  globalThis.AudioContext = FakeAC;
  globalThis.localStorage = fakeStorage;
  const anchor = { isConnected: true, getClientRects: () => [1] };
  B.startBed(anchor);
  assert.equal(B.isBedOn(), true);
  anchor.getClientRects = () => [];
  B.__bed.pump();
  assert.equal(B.isBedOn(), false);
  B.stopBed(true);
  const gone = { isConnected: false };
  B.startBed(gone);
  B.__bed.pump();
  assert.equal(B.isBedOn(), false);
  B.stopBed(true);
});

test('syncBed: a forward move of rs.bed toggles mute once; first render and round reset do not', () => {
  globalThis.AudioContext = FakeAC;
  globalThis.localStorage = fakeStorage;
  const el = { firstElementChild: null };
  const m0 = B.isBedMuted();
  B.syncBed(el, { bed: 3 }, '__t', true);              // page (re)load: remember, no toggle
  assert.equal(B.isBedMuted(), m0);
  assert.equal(B.isBedOn(), !m0);
  B.syncBed(el, { bed: 4 }, '__t', true);              // B pressed
  assert.equal(B.isBedMuted(), !m0);
  B.syncBed(el, { bed: 0 }, '__t', false);             // round reset: counter back to 0
  assert.equal(B.isBedMuted(), !m0);
  assert.equal(B.isBedOn(), false);
  if (B.isBedMuted()) B.toggleBedMuted();
  B.stopBed(true);
});
