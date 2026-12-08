// Background music bed under the question timers of r2 / r5 (r2r5-v2, 08.12).
// Synthesized with WebAudio at play time: no audio files, nothing copyrighted.
// Sound: 110 BPM, 8-bar loop (~17.5 s) in D major pentatonic — a soft marimba arpeggio with a
// dotted-eighth echo, a round triangle bass, a quiet sine kick on beats 1 and 3, a faint shaker
// on the off-beats and a small bell motif every second bar. Master gain 0.12, fade in 1.2 s, out 0.6 s.
// Importable in Node: nothing touches window / AudioContext / localStorage until a function is called.

export const BED_KEY = 'ng26.bed';      // localStorage: 'off' = muted (key B), anything else = on
export const BED_GAIN = 0.12;
export const BPM = 110;
const EIGHTH = 60 / BPM / 2;           // 0.2727 s
const BARS = 8;
export const LOOP_STEPS = BARS * 8;    // eighth notes in the loop
export const LOOP_SEC = LOOP_STEPS * EIGHTH;
const FADE_IN = 1.2;
const FADE_OUT = 0.6;
const AHEAD = 0.3;                     // schedule this far ahead of the audio clock (s)
const TICK_MS = 60;

const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

// Tune notes: D major pentatonic only (D E F# A B), so every note fits every bar; bass roots D – Bm – G – A.
// bass = MIDI root, arp = 4 tones low -> high, bell = optional motif note on beat 3 of the bar.
const PROG = [
  { bass: 38, arp: [62, 66, 69, 74] },               // D
  { bass: 35, arp: [59, 62, 66, 71], bell: 78 },     // Bm
  { bass: 43, arp: [59, 62, 64, 71] },               // G (6/9)
  { bass: 45, arp: [57, 64, 66, 69], bell: 76 },     // A (6, no third)
  { bass: 38, arp: [62, 66, 69, 74] },               // D
  { bass: 35, arp: [59, 62, 66, 71], bell: 81 },     // Bm
  { bass: 43, arp: [59, 62, 64, 71] },               // G
  { bass: 45, arp: [57, 64, 69, 71], bell: 78 },     // A -> back to D
];
// arpeggio per bar (eighths); null = rest, so the line breathes
const ARP_A = [0, 2, 1, 3, 2, null, 1, 2];
const ARP_B = [1, 3, 2, null, 3, 2, 0, 2];
const VEL = [1, 0.62, 0.78, 0.6, 0.86, 0.6, 0.74, 0.62];

const S = {
  ac: null, out: null, master: null, bus: null, noise: null,
  want: false,       // a round asked for the bed (question timer running)
  running: false,    // scheduler active
  stopping: null,    // timeout handle of the fade-out
  timer: null, step: 0, next: 0, anchor: null,
  mem: null,         // mute chosen on this page (wins over storage, works when storage is off)
};

function store() {
  try { return globalThis.localStorage || null; } catch { return null; }
}

export function isBedMuted() {
  if (S.mem !== null) return S.mem;
  const s = store();
  try { return !!s && s.getItem(BED_KEY) === 'off'; } catch { return false; }
}

export function isBedOn() {
  return S.running && !S.stopping;
}

// still on the page and visible (the shell hides the game screen on the scoreboard / lobby)
function visible(a) {
  if (!a) return true;
  try {
    if (a.isConnected === false) return false;
    return typeof a.getClientRects !== 'function' || a.getClientRects().length > 0;
  } catch { return false; }
}

function ensureGraph() {
  if (S.ac) return true;
  const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (typeof AC !== 'function') return false;
  try {
    const ac = new AC();
    const master = ac.createGain();
    master.gain.value = 0;
    const soft = ac.createBiquadFilter();           // takes the edge off everything
    soft.type = 'lowpass'; soft.frequency.value = 6500; soft.Q.value = 0.4;
    master.connect(soft); soft.connect(ac.destination);
    const bus = ac.createGain();                     // plucks + bells -> dry + echo
    bus.gain.value = 1;
    bus.connect(master);
    const delay = ac.createDelay(1);
    delay.delayTime.value = EIGHTH * 1.5;            // dotted eighth
    const fb = ac.createGain(); fb.gain.value = 0.28;
    const damp = ac.createBiquadFilter(); damp.type = 'lowpass'; damp.frequency.value = 2400;
    const wet = ac.createGain(); wet.gain.value = 0.22;
    bus.connect(delay); delay.connect(damp); damp.connect(fb); fb.connect(delay); damp.connect(wet); wet.connect(master);
    // 0.5 s of white noise for the shaker
    const len = Math.max(1, Math.floor(ac.sampleRate * 0.5));
    const noise = ac.createBuffer(1, len, ac.sampleRate);
    const d = noise.getChannelData(0);
    let seed = 12345;
    for (let k = 0; k < len; k++) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; d[k] = seed / 0x3fffffff - 1; }
    Object.assign(S, { ac, master, bus, noise });
    return true;
  } catch (e) {
    S.ac = null;
    return false;
  }
}

function env(g, t, peak, attack, decay) {
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
}

function tone(type, freq, t, peak, attack, decay, dest) {
  const ac = S.ac;
  const o = ac.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  const g = ac.createGain();
  env(g, t, peak, attack, decay);
  o.connect(g); g.connect(dest);
  o.start(t); o.stop(t + attack + decay + 0.05);
  return o;
}

// marimba: sine body + a quiet 4th partial "knock" that dies fast
function pluck(m, t, v) {
  const f = mtof(m);
  tone('sine', f, t, 0.26 * v, 0.004, 0.55, S.bus);
  tone('sine', f * 4, t, 0.05 * v, 0.002, 0.07, S.bus);
}

function bell(m, t) {
  const f = mtof(m);
  tone('sine', f, t, 0.075, 0.003, 1.4, S.bus);
  tone('sine', f * 2.76, t, 0.018, 0.002, 0.35, S.bus);
}

function bass(m, t, len) {
  const ac = S.ac;
  const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 520;
  lp.connect(S.master);
  tone('triangle', mtof(m), t, 0.32, 0.012, len, lp);
}

function kick(t) {
  const ac = S.ac;
  const o = ac.createOscillator();
  o.type = 'sine';
  o.frequency.setValueAtTime(115, t);
  o.frequency.exponentialRampToValueAtTime(46, t + 0.13);
  const g = ac.createGain();
  env(g, t, 0.5, 0.004, 0.3);
  o.connect(g); g.connect(S.master);
  o.start(t); o.stop(t + 0.36);
}

function shaker(t, v) {
  const ac = S.ac;
  const src = ac.createBufferSource();
  src.buffer = S.noise;
  const bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 7200; bp.Q.value = 0.9;
  const g = ac.createGain();
  env(g, t, 0.045 * v, 0.003, 0.045);
  src.connect(bp); bp.connect(g); g.connect(S.master);
  src.start(t, Math.random() * 0.4); src.stop(t + 0.07);
}

function playStep(step, t) {
  const bar = Math.floor(step / 8) % BARS;
  const k = step % 8;
  const ch = PROG[bar];
  const pat = bar < 4 ? ARP_A : ARP_B;
  const idx = pat[k];
  if (idx !== null) pluck(ch.arp[idx] + (bar === 7 && k >= 4 ? 12 : 0), t, VEL[k]);
  if (k === 0) bass(ch.bass, t, EIGHTH * 2.6);
  if (k === 3) bass(ch.bass + 12, t, EIGHTH * 1.2);
  if (k === 0 || k === 4) kick(t);
  if (k % 2 === 1) shaker(t, k === 3 || k === 7 ? 1 : 0.7);
  if (k === 4 && ch.bell) bell(ch.bell, t);
}

function pump() {
  if (!S.running || !S.ac) return;
  if (S.anchor && !visible(S.anchor)) { stopBed(); return; }
  const until = S.ac.currentTime + AHEAD;
  let guard = 0;
  while (S.next < until && guard++ < 64) {
    try { playStep(S.step, S.next); } catch (e) { /* a node failed: skip the note */ }
    S.step = (S.step + 1) % LOOP_STEPS;
    S.next += EIGHTH;
  }
}

function fadeTo(value, sec) {
  const g = S.master.gain;
  const t = S.ac.currentTime;
  try {
    g.cancelScheduledValues(t);
    g.setValueAtTime(g.value, t);
    g.linearRampToValueAtTime(value, t + sec);
  } catch { g.value = value; }
}

function begin() {
  if (!ensureGraph()) return false;
  if (S.ac.state === 'suspended' && typeof S.ac.resume === 'function') {
    try { const p = S.ac.resume(); if (p && p.catch) p.catch(() => {}); } catch { /* needs a key press first */ }
  }
  if (S.stopping) { clearTimeout(S.stopping); S.stopping = null; fadeTo(BED_GAIN, FADE_IN / 2); return true; }
  if (S.running) return true;
  S.running = true;
  S.step = 0;
  S.next = S.ac.currentTime + 0.06;
  fadeTo(BED_GAIN, FADE_IN);
  const h = setInterval(pump, TICK_MS);
  if (h && typeof h.unref === 'function') h.unref();
  S.timer = h;
  pump();
  return true;
}

function end(now) {
  if (!S.running) return;
  if (now) {
    if (S.stopping) clearTimeout(S.stopping);
    S.stopping = null;
    clearInterval(S.timer); S.timer = null; S.running = false;
    if (S.master) { try { S.master.gain.cancelScheduledValues(0); } catch { /* ignore */ } S.master.gain.value = 0; }
    return;
  }
  if (S.stopping) return;
  fadeTo(0, FADE_OUT);
  const h = setTimeout(() => { S.stopping = null; if (S.timer) clearInterval(S.timer); S.timer = null; S.running = false; }, FADE_OUT * 1000 + 120);
  if (h && typeof h.unref === 'function') h.unref();
  S.stopping = h;
}

// A round's question timer is running. `anchor` = the round's DOM root: when it leaves the page or is
// hidden (scoreboard, lobby, next round) the bed stops by itself. Safe to call on every render.
export function startBed(anchor = null) {
  S.want = true;
  S.anchor = anchor;
  if (isBedMuted()) return false;
  return begin();
}

// Reveal, summaries, leaving the round. `now = true` cuts without the fade (tests, page unload).
export function stopBed(now = false) {
  S.want = false;
  S.anchor = null;
  end(!!now);
}

// Key B. Returns true when the bed is now muted (remembered in localStorage).
export function toggleBedMuted() {
  const muted = !isBedMuted();
  S.mem = muted;
  const s = store();
  try { if (s) s.setItem(BED_KEY, muted ? 'off' : 'on'); } catch { /* storage off: mute for this page only */ }
  if (muted) end(false);
  else if (S.want) begin();
  return muted;
}

// For round render(): key B moves rs.bed (a counter in the round state) -> mute / unmute here, on the host
// page, with a 2 s note on the TV; then start or stop the bed. `field` = per-round memo on el ('__r2bed').
export function syncBed(el, rs, field, want) {
  const seen = el[field];
  el[field] = rs.bed || 0;
  if (seen !== undefined && (rs.bed || 0) > seen) {   // moved forward (a round reset starts again at 0)
    const muted = toggleBedMuted();
    const root = el.firstElementChild;
    if (root && root.ownerDocument) {
      const old = root.querySelector(':scope > .rb-toast');
      if (old) old.remove();
      const t = root.ownerDocument.createElement('div');
      t.className = 'rb-toast';
      t.textContent = muted ? '♪ Фоновая музыка выключена · B — включить' : '♪ Фоновая музыка включена';
      root.appendChild(t);
      root.ownerDocument.defaultView.setTimeout(() => t.remove(), 2200);
    }
  }
  if (want) startBed(el.firstElementChild); else stopBed();
}

// test hook (Node): internal state and one scheduler pass
export const __bed = { S, pump, PROG, EIGHTH };
