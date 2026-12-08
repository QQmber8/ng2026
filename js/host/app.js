// Host shell (SHELL): boot, state + persistence, network wiring, keys, render loop.
// Rule of the house: nothing a round, the network or YouTube does may take the screen down —
// every outside call is wrapped, errors are logged and shown as a small toast.
import { initialState, reduce, publicView, roundContext } from '../core/state.js';
import * as store from '../core/store.js';
import { createLink, makeSecret, verifyIn } from '../core/net.js';
import { randomId, roomCode } from '../core/ids.js';
import { ROUND_MAP, ROUND_ERRORS } from '../rounds/index.js';
import { stopBed } from '../rounds/bed.js';
import * as screens from './screens.js';

// ---------- optional modules (a broken file must not stop the game) ----------
async function optional(path) {
  try { return await import(path); } catch (e) { console.error(`[app] ${path} failed to load:`, e); return null; }
}
const [musicMod, checkMod] = await Promise.all([optional('./music.js'), optional('./music-check.js')]);

const noop = () => {};
const MUSIC_STUB = {
  ready: Promise.resolve(false), lastError: null, stub: true,
  play: noop, replay: noop, extend: noop, stop: noop, fadeOut: () => Promise.resolve(), pause: noop, resume: noop,
  togglePause: noop, setVisible: noop, isPlaying: () => false, currentTime: () => 0,
};

// ---------- DOM ----------
const $ = (id) => document.getElementById(id);
const shellEl = $('shell');
const gameEl = $('game');
const topEl = $('topbar');
const stageEl = $('stage');
const boardEl = $('board');
const toastEl = $('toast');

function toast(text, bad = false) {
  const d = document.createElement('div');
  d.textContent = text;
  if (bad) d.className = 'bad';
  toastEl.appendChild(d);
  while (toastEl.children.length > 2) toastEl.firstChild.remove(); // 3 stacked toasts in the bottom-right corner reach the answer D box in r2
  setTimeout(() => d.remove(), 2800);
}
let lastErrToast = 0;
function reportError(where, e) {
  console.error(`[app] ${where}:`, e);
  const now = Date.now();
  if (now - lastErrToast > 4000) { lastErrToast = now; toast(`Сбой: ${where} — игра продолжается`, true); }
}
window.addEventListener('error', (e) => reportError('скрипт', e.error || e.message));
window.addEventListener('unhandledrejection', (e) => reportError('скрипт', e.reason));

// ---------- music ----------
let music = MUSIC_STUB;
try { if (musicMod) music = musicMod.createMusic($('music')); } catch (e) { reportError('музыка', e); }

// ---------- content ----------
const FILES = [['r1', 'music2', 'Песни'], ['r2', 'quiz', 'Вопросы'], ['r3c', 'croc', 'Крокодил'], ['r3t', 'tableau', 'Картины'], ['r3k', 'kino', 'Кино'], ['r3w', 'wave', 'Волна'], ['r4', 'bat', 'Бита'], ['r5', 'final', 'Финал']];
const raw = {};
const content = {};
const contentErrors = [];
const contentInfo = [];
await Promise.all(FILES.map(async ([rid, file, label]) => {
  try {
    const r = await fetch(`content/${file}.json`, { cache: 'no-cache' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    raw[file] = await r.json();
  } catch (e) {
    contentErrors.push(`content/${file}.json — ${e && e.message ? e.message : e}`);
    raw[file] = null;
  }
  const c = raw[file];
  const n = !c ? 0 : Array.isArray(c.questions) ? c.questions.length : Array.isArray(c.sections) ? c.sections.reduce((a, s) => a + ((s.songs || []).length), 0) : Array.isArray(c.words) ? c.words.length : Array.isArray(c.items) ? c.items.length : 0;
  contentInfo.push({ rid, label, ok: !!c, n });
}));
contentInfo.sort((a, b) => FILES.findIndex((f) => f[0] === a.rid) - FILES.findIndex((f) => f[0] === b.rid));
function applyContent() {
  for (const [rid, file] of FILES) {
    let c = raw[file];
    try { if (c && checkMod && checkMod.applyOverrides && (file === 'music2' || file === 'quiz')) c = checkMod.applyOverrides(c); } catch (e) { reportError('правки музыки', e); }
    content[rid] = c || undefined;
  }
}
applyContent();

// ---------- state ----------
const P = new URLSearchParams(location.search);
const urlRoom = (P.get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12) || null;
const SAVED_AT = 'ng26.savedAt.';
function savedAt(room) { try { return Number(localStorage.getItem(SAVED_AT + room)) || 0; } catch { return 0; } }
const saved = urlRoom ? store.load(urlRoom) : store.load();

let state = null; // null = start screen, no game chosen yet
// Per-game signing secret (never published; reaches phones only inside the QR link #k=…) and
// the boot stamp of this page's game start: phones take a newer boot even with a lower seq.
let gameSecret = null;
let bootAt = 0;
const boot = { saved, savedAt: saved ? savedAt(saved.room) : 0, contentErrors, ignoreErrors: false };
let net = { connected: 0, total: 3, seen: false, brokers: [] };
let link = null;
let linkRoom = null;
let standby = false; // another tab took over this game

const now = () => Date.now();
const ctx = () => ({ now: now(), rounds: ROUND_MAP, content });
// ctx for round.render: built by state.js so it matches what the reducer gives rounds (teams, live, now, scores)
const rctx = () => roundContext(state, ctx());
function scoresNow() {
  const out = {};
  for (const t of state.teams) out[t.id] = 0;
  for (const e of state.scoreLog) out[e.team] = (out[e.team] || 0) + e.pts;
  return out;
}

let warnedSave = false;
function persist() {
  if (!state) return;
  const keep = state.secret === gameSecret && state.boot === bootAt ? state : { ...state, secret: gameSecret, boot: bootAt };
  if (store.save(keep)) {
    try { localStorage.setItem(SAVED_AT + state.room, String(now())); } catch { /* ignore */ }
  } else if (!warnedSave) {
    warnedSave = true;
    toast('Браузер не сохраняет игру — нажми «Сохранить копию» в настройке', true);
  }
}
function publish() {
  if (!link) return;
  try { link.publishState({ ...publicView(state, ctx()), boot: bootAt }); } catch (e) { reportError('отправка на телефоны', e); }
}

function dispatch(action) {
  if (!state || standby || !action || typeof action.type !== 'string') return false;
  let next;
  try { next = reduce(state, action, ctx()); } catch (e) { reportError('ход игры', e); return false; }
  if (next === state) return false;
  const moved = roundMoved(state, next);
  if (moved) pausedByHost = false; // the round drives the player again: a phase / step change or a new music command (P must not resume over it); other round actions (e.g. a point) keep the host's pause
  const from = state.screen;
  const prev = state;
  state = next;
  if (!!next.paused !== !!prev.paused) onPauseChange(!!next.paused, moved);
  if (next.screen !== from) musicOnScreen(from, next.screen);
  else if (from === 'round' && next.roundId !== prev.roundId) musicOnScreen('round', 'lobby'); // chain r2 -> r5: stop r2's clip
  if (action.type === 'phone/in' && next.teams !== prev.teams) renamedToast(prev, next);
  persist();
  publish();
  scheduleRender();
  return true;
}

// A captain renamed the team from the phone (team/rename via phone/in): tell the room on the TV.
function renamedToast(prev, next) {
  next.teams.forEach((t, i) => {
    const o = prev.teams.find((x) => x.id === t.id);
    if (o && o.name !== t.name) toast(`Команда ${i + 1} теперь — «${t.name}»`);
  });
}

// Leaving the round: the scoreboard pauses the clip (and resumes it on the way back), any
// other screen (lobby, setup, teams, music check) stops it.
let boardPaused = false;
// P paused the clip itself: only P resumes it. A round command (keyboard or host remote, not a tick /
// phone / player report) clears it, so P never un-pauses a pause the round made (ЗНАЕМ! → answer).
let pausedByHost = false;
const AUTO_VERBS = new Set(['tick', 'clock', 'phone', 'failed', 'stopped']);
function isRoundCmd(a, s) {
  let t = a.type;
  if (t === 'phone/in' && a.msg && a.msg.kind === 'host' && a.msg.payload && a.msg.payload.action) t = String(a.msg.payload.action.type || '');
  const i = t.indexOf('/');
  return !!(s && s.roundId) && i > 0 && t.slice(0, i) === s.roundId && !AUTO_VERBS.has(t.slice(i + 1));
}
// a phase change or a new music command of the round on screen (also from a phone or a timer)
function roundMoved(a, b) {
  const id = a.roundId;
  const x = id && a.rounds ? a.rounds[id] : null;
  const y = id && b.rounds ? b.rounds[id] : null;
  return !!x && !!y && (x.phase !== y.phase || x.mtok !== y.mtok || x.i !== y.i);
}
// P / remote «Пауза игры» (flow-A): state.paused via 'game/pause' (the reducer sends '<rid>/hold' to the round);
// the player side effect follows the state change in onPauseChange, whoever pressed.
function hostPause(src) {
  if (!state) return;
  const can = !!state.roundId && (state.screen === 'round' || state.screen === 'scores');
  if (!state.paused && !can) { toast(`${src}: пауза — только в раунде`); return; }
  dispatch({ type: 'game/pause', on: !state.paused });
}
function onPauseChange(on, moved) {
  try {
    if (on) {
      pausedByHost = false;
      if (state.screen === 'round' && music.isPlaying()) { music.pause(); pausedByHost = true; }
      toast('⏸ Пауза · P — продолжить');
      return;
    }
    let st = null;
    try { st = typeof music.status === 'function' ? music.status().state : null; } catch { /* ignore */ }
    // resume only our own pause, and not when the round just issued its own music command
    if (pausedByHost && !moved && st === 'paused' && state.screen === 'round') music.resume();
    pausedByHost = false;
    toast('▶ Игра продолжается');
  } catch (e) { reportError('музыка', e); }
}
function musicOnScreen(from, to) {
  try {
    if (from === 'round' && to === 'scores') {
      boardPaused = !!music.isPlaying();
      music.pause();
      stopBed(); // background bed (r2 / r5): belt and braces next to its own watchdog
    } else if (from === 'scores' && to === 'round') {
      if (boardPaused && !state.paused) music.resume(); // P pressed meanwhile: the music waits for P
      else if (boardPaused) pausedByHost = true;         // … and P resumes it
      boardPaused = false;
    } else if (from === 'round' || from === 'scores') {
      boardPaused = false;
      pausedByHost = false;
      music.stop();
      stopBed();
    }
  } catch (e) { reportError('музыка', e); }
}

// ---------- network ----------
const tabId = randomId(8);
const bc = typeof BroadcastChannel === 'function' ? new BroadcastChannel('ng26-host') : null;
if (bc) {
  bc.onmessage = (e) => {
    const m = e.data || {};
    if (m.type === 'claim' && state && m.room === state.room && m.tab !== tabId && !standby) {
      standby = true;
      if (link) { try { link.close(); } catch { /* ignore */ } link = null; linkRoom = null; }
      $('standby').hidden = false;
    }
  };
}
let linkSecret = null;
function connect() {
  if (link && linkRoom === state.room && linkSecret === gameSecret) { publish(); return; }
  if (link) { try { link.close(); } catch { /* ignore */ } }
  link = null;
  net = { connected: 0, total: 3, seen: false, brokers: [] };
  try {
    link = createLink({
      room: state.room, role: 'host', deviceId: `host-${tabId}`, secret: gameSecret,
      // ?net=off: no brokers at all — rehearse the "phones not connected" / live-mode path
      ...(P.get('net') === 'off' ? { brokers: [] } : {}),
      onIn: onPhoneIn,
      onStatus: (s) => {
        net = { ...s, seen: true, brokers: link ? link.status().brokers : [] };
        if (s.connected > 0) publish();
        scheduleRender();
      },
    });
    net.brokers = link.status().brokers;
  } catch (e) {
    net = { connected: 0, total: 0, seen: true, error: String(e && e.message ? e.message : e), brokers: [] };
    reportError('связь', e);
  }
  linkRoom = state.room;
  linkSecret = gameSecret;
  if (bc) bc.postMessage({ type: 'claim', room: state.room, tab: tabId });
  publish();
}

// Host-remote music buttons (music/pause, music/replay) are side effects of this screen, not state.
// They are acknowledged with a no-op control action (remote/ack in state.js): that bumps seq so the
// remote unlocks at once, and the same ctlSeq check drops a stale or repeated press.
const REMOTE_MUSIC = { 'music/replay': ['replay', 'Пульт: музыка повтор'] };
// old remote pages send 'music/pause': it is the game pause now (flow-A); hk was checked on the original action
// Every phone message is already signed with the game secret (net.js). A host-remote message
// must also prove the host key (hk, net.js verifyIn); only then it reaches the reducer with
// `key: state.hostKey` filled in — the reducer interface stays as it was.
async function onPhoneIn(raw) {
  if (!state) return;
  const room = state.room;
  let msg = null;
  try { msg = await verifyIn(raw, state.hostKey); } catch (e) { reportError('проверка пульта', e); }
  if (!msg || !state || state.room !== room) return;
  let a = msg.kind === 'host' && msg.payload && msg.payload.action;
  if (a && a.type === 'music/pause') {
    if (!state.paused && !(state.roundId && (state.screen === 'round' || state.screen === 'scores'))) a = { type: 'remote/ack' };
    else a = { type: 'game/pause', on: !state.paused };
    msg = { ...msg, payload: { ...msg.payload, action: a } };
  }
  if (!a || typeof a.type !== 'string' || !a.type.startsWith('music/')) { dispatch({ type: 'phone/in', msg }); return; }
  if (!state || msg.key == null || msg.key !== state.hostKey) return;
  const acked = dispatch({ type: 'phone/in', msg: { ...msg, payload: { ...msg.payload, action: { type: 'remote/ack' } } } });
  const m = REMOTE_MUSIC[a.type];
  if (acked && m) musicCall(m[0], m[1]);
}

// ---------- start / load ----------
function begin(s) {
  gameSecret = typeof s.secret === 'string' && s.secret.length >= 16 ? s.secret : makeSecret();
  bootAt = Math.max(Date.now(), (Number(s.boot) || 0) + 1); // newer than any boot this game had, whatever the clock
  state = { ...s, secret: gameSecret, boot: bootAt };
  if (state.screen === 'start' || state.screen === 'music-check') {
    state = reduce(state, { type: 'screen/go', screen: state.teams.length ? 'lobby' : 'setup' }, ctx());
  }
  if (state.screen === 'round' && !(state.roundId && ROUND_MAP[state.roundId] && state.rounds[state.roundId] !== undefined)) {
    state = reduce(state, { type: 'screen/go', screen: 'lobby' }, ctx());
  }
  persist();
  connect();
  // F5 reopens this game; keep the rehearsal switch ?net=off if it was there
  try { history.replaceState(null, '', `?room=${encodeURIComponent(state.room)}${P.get('net') === 'off' ? '&net=off' : ''}`); } catch { /* file:// etc. */ }
  remount();
}
// re-read the save at click time: another tab may have played on since this page loaded
function continueSaved() {
  if (!boot.saved) return;
  const s = store.load(boot.saved.room) || boot.saved;
  begin(s);
}
function startNew() {
  const room = urlRoom && !store.load(urlRoom) ? urlRoom : roomCode();
  const s = initialState({ room, hostKey: randomId(10), secret: makeSecret() });
  begin(reduce(s, { type: 'screen/go', screen: 'setup' }, ctx()));
}
async function importCopy(file) {
  try {
    const s = await store.importFile(file);
    const ok = window.confirm(`Загрузить игру ${s.room} из файла? Текущее состояние на экране заменится (оно останется в браузере под своим кодом).`);
    if (!ok) return;
    if (state) persist();
    begin(s);
    toast(`Загружено: игра ${s.room}`);
  } catch (e) {
    toast(e && e.message ? e.message : 'Файл не загрузился', true);
  }
}

// Captain: p.html?r=ROOM#k=SECRET; remote: p.html?r=ROOM#k=SECRET&h=HOSTKEY. The fragment
// never goes to a server or a broker; phones keep it to sign and check messages.
function urls() {
  const base = new URL('p.html', location.href);
  base.search = '';
  base.hash = '';
  base.searchParams.set('r', state.room);
  const k = `k=${encodeURIComponent(gameSecret || '')}`;
  return { cap: `${base.href}#${k}`, host: `${base.href}#${k}&h=${encodeURIComponent(state.hostKey)}` };
}

// ---------- screen navigation ----------
function go(screen) {
  if (!state) return;
  dispatch({ type: 'screen/go', screen });
}
function back() {
  // from the scoreboard / music check to where the host was (state.back, the same rule as the remote's «назад»)
  if (!dispatch({ type: 'screen/back' })) dispatch({ type: 'screen/go', screen: state.teams.length ? 'lobby' : 'setup' });
}

// ---------- rendering ----------
const S = {
  get state() { return state; },
  get net() { return net; },
  boot, contentInfo, rounds: ROUND_MAP, roundErrors: ROUND_ERRORS,
  dispatch, toast, go, urls, continueSaved, startNew, importCopy,
  exportCopy() { try { store.exportFile(state); toast('Копия сохранена в «Загрузки»'); } catch (e) { reportError('сохранение копии', e); } },
  remount,
};
// capUrl(): the captain link (same as the lobby QR) for rounds that draw it (r0 «Вход»)
const api = { dispatch, music, now, capUrl: () => (state ? urls().cap : null) };

let mounted = null; // shell screen currently built in #shell
let mc = null; // music-check controller
let stageRound = null;
let queued = false;
function scheduleRender() {
  if (queued) return;
  queued = true;
  queueMicrotask(() => { queued = false; render(); });
}
function remount() { mounted = null; scheduleRender(); }

let renderedScr = null;
function render() {
  const scr = state ? state.screen : 'start';
  if (scr !== renderedScr || standby) { renderedScr = scr; try { screens.closeOverlay(); } catch { /* ignore */ } } // remote QR overlay: only on the screen it was opened on
  const roundOk = !!state && !!state.roundId && !!ROUND_MAP[state.roundId] && state.rounds[state.roundId] !== undefined;
  const showGame = scr === 'round' && roundOk;
  const showBoard = scr === 'scores' && !!state;
  document.body.classList.toggle('is-round', showGame);
  document.body.classList.toggle('is-paused', showGame && !!state.paused); // flow-A: «⏸ Пауза» over the round
  gameEl.hidden = !showGame;
  if (!showBoard && !boardEl.hidden) boardEl.__sig = null;
  boardEl.hidden = !showBoard;
  shellEl.hidden = showGame || showBoard;
  if (showGame) renderGame();
  if (showBoard) { try { screens.renderBoard(boardEl, S); } catch (e) { reportError('счёт', e); } }
  if (!showGame && !showBoard) renderShell(scr === 'round' ? 'lobby' : scr);
}

function renderGame() {
  try { screens.renderTopbar(topEl, S); } catch (e) { reportError('верхняя строка', e); }
  const id = state.roundId;
  const round = ROUND_MAP[id];
  if (stageRound !== id) {
    stageEl.innerHTML = '';
    stageRound = id;
  }
  try {
    const err = stageEl.querySelector(':scope > .stage-err');
    if (err) err.remove();
    round.render(stageEl, state.rounds[id], rctx(), api);
  } catch (e) {
    reportError(`раунд ${id}`, e);
    if (!stageEl.querySelector(':scope > .stage-err')) {
      const d = document.createElement('div');
      d.className = 'stage-err';
      d.innerHTML = '<h2>Экран раунда не нарисовался</h2><div class="mute">Счёт и ход игры целы. Пробел — дальше, Esc — лобби.</div>';
      stageEl.appendChild(d);
    }
  }
}

function renderShell(scr) {
  if (mounted !== scr) {
    if (mc) { try { mc.destroy(); } catch { /* ignore */ } mc = null; }
    shellEl.innerHTML = '';
    shellEl.onclick = null;
    const el = document.createElement('div');
    el.className = 'scrwrap';
    shellEl.appendChild(el);
    mounted = scr;
    try {
      if (scr === 'music-check') mountMusicCheck(el);
      else (screens[scr] || screens.start).mount(el, S);
    } catch (e) { reportError(`экран ${scr}`, e); }
  }
  const el = shellEl.firstChild;
  if (scr === 'music-check' || !el) return;
  try { (screens[scr] || screens.start).update(el, S); } catch (e) { reportError(`экран ${scr}`, e); }
}

function mountMusicCheck(el) {
  const close = () => { mc = null; applyContent(); back(); };
  if (!checkMod || typeof checkMod.renderMusicCheck !== 'function') {
    el.innerHTML = '<div class="scr start"><h1>Проверка музыки не загрузилась</h1><div class="mute">Файл js/host/music-check.js не открылся. Игра работает, музыка — по ходу раундов.</div><button class="btn big" data-act="back">Назад (Esc)</button></div>';
    el.onclick = (e) => { if (e.target.closest('[data-act="back"]')) back(); };
    return;
  }
  el.className = 'mc-wrap';
  mc = checkMod.renderMusicCheck(el, { music2: raw.music2, quiz: raw.quiz, music, onClose: close });
}

// ---------- ticks ----------
setInterval(() => {
  if (state && !standby && state.roundId && (state.screen === 'round' || state.screen === 'scores')) dispatch({ type: `${state.roundId}/tick` });
}, 250);

// ---------- keys ----------
const RU = { KeyR: 'к', KeyX: 'ч', KeyZ: 'я', KeyS: 'ы', KeyL: 'д', KeyM: 'ь', KeyP: 'з', KeyN: 'т' };
function roundKey(round, e) {
  const keys = round && round.keys;
  if (!keys || typeof keys !== 'object') return null;
  if (Object.prototype.hasOwnProperty.call(keys, e.key)) return keys[e.key];
  if (/^Key[A-Z]$/.test(e.code)) {
    const lat = e.code.slice(3).toLowerCase();
    const ru = RU[e.code];
    for (const k of [lat, lat.toUpperCase(), ru, ru && ru.toUpperCase()]) if (k && Object.prototype.hasOwnProperty.call(keys, k)) return keys[k];
  }
  return null;
}
function isTyping(t) {
  return !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
}
function musicCall(fn, label) {
  if (fn === 'replay') pausedByHost = false;
  try { if (typeof music[fn] === 'function') music[fn](); toast(label); } catch (e) { reportError('музыка', e); }
}
function teamKey(e) {
  const m = /^(?:Digit|Numpad)([1-4])$/.exec(e.code);
  return m ? Number(m[1]) - 1 : -1;
}
function points(ti, shift) {
  const t = state.teams[ti];
  if (!t) return;
  const id = state.screen === 'round' ? state.roundId : null;
  if (id === 'r4') { toast('В этом раунде очки ставит сам раунд'); return; }
  if (shift) {
    if (dispatch({ type: 'score/add', team: t.id, pts: -1, note: 'вручную' })) toast(`${t.name}: −1`);
    return;
  }
  const rs = id ? state.rounds[id] : null;
  const toggles = id === 'r1' || ((id === 'r2' || id === 'r5') && (state.live || (rs && rs.mode === 'live')));
  if (toggles) {
    if (!dispatch({ type: `${id}/award`, team: t.id })) toast(id === 'r1' ? 'Очки — во время песни или ответа' : 'Очки ставятся на экране с ответом');
    return;
  }
  if (dispatch({ type: 'score/add', team: t.id, pts: 1, note: 'вручную' })) toast(`${t.name}: +1`);
}

document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  if (isTyping(e.target)) { if (e.key === 'Escape') e.target.blur(); return; }
  if (e.key === ' ' || e.key === 'Backspace' || e.key === 'Enter') e.preventDefault(); // no scroll / no button re-click / no history back
  if (e.repeat || standby) return;
  try { onKey(e); } catch (err) { reportError('клавиша', err); }
});
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('button, [role="button"]');
  if (b) setTimeout(() => b.blur(), 0); // a focused button must not catch the next Space
});

function onKey(e) {
  const code = e.code;
  if (!state) {
    if (boot.contentErrors.length && !boot.ignoreErrors) return;
    if (e.key === ' ' || e.key === 'Enter') { if (boot.saved) continueSaved(); else startNew(); }
    else if (code === 'KeyN' && boot.saved) { const b = shellEl.querySelector('[data-act="new"]'); if (b) b.click(); }
    return;
  }
  const scr = state.screen;
  const inRound = scr === 'round' && state.roundId && ROUND_MAP[state.roundId];

  if (inRound) {
    const act = roundKey(ROUND_MAP[state.roundId], e);
    if (act) { dispatch({ type: act }); return; }
    if (e.key === ' ' || e.key === 'Enter') { dispatch({ type: `${state.roundId}/next` }); return; }
  }
  if (scr === 'music-check') {
    if (code === 'Escape' || code === 'KeyM') { if (mc) { try { mc.destroy(); } catch { /* ignore */ } mc = null; } applyContent(); back(); }
    return;
  }
  const ti = teamKey(e);
  if (ti >= 0) { if (scr === 'round' || scr === 'lobby' || scr === 'scores') points(ti, e.shiftKey); return; }
  switch (code) {
    case 'Backspace':
      if (scr === 'round' || scr === 'lobby' || scr === 'scores') {
        const last = [...state.scoreLog].reverse().find((e) => e.src === 'host'); // score/undo removes only manual points
        if (last && dispatch({ type: 'score/undo' })) {
          const t = state.teams.find((x) => x.id === last.team);
          toast(`Отменено: ${t ? t.name : last.team} ${last.pts > 0 ? '+' : '−'}${Math.abs(last.pts)}`);
        }
      }
      return;
    case 'KeyR': musicCall('replay', 'Музыка: повтор'); return;
    case 'KeyP': hostPause('P'); return;
    case 'KeyS':
      if (scr === 'scores') back();
      else if (scr === 'round' || scr === 'lobby') go('scores');
      return;
    case 'KeyL':
      if (scr === 'round' || scr === 'lobby' || scr === 'scores') {
        if (dispatch({ type: 'live/toggle' })) toast(state.live ? 'Живой режим: ВКЛ — ответы ставит ведущий' : 'Живой режим: выкл — отвечают телефоны');
      }
      return;
    case 'KeyM': // music check only before / between rounds: in a round it would stop the song (N «неверно» is next to M)
      if (scr === 'lobby' || scr === 'setup') go('music-check');
      return;
    case 'Escape':
      if (scr === 'scores') back();
      else if (scr === 'round') go('lobby');
      else if ((scr === 'setup' || scr === 'teams') && state.teams.length) go('lobby');
      return;
    default:
  }
}

// ---------- keep the laptop awake (Screen Wake Lock) ----------
// Browsers grant it only after a user gesture and drop it when the tab is hidden: ask on the first
// key / click, ask again when the page is visible again. Unsupported or refused: nothing is shown.
let wakeLock = null;
let wakeWanted = false;
let waking = false;
async function wake() {
  if (!wakeWanted || waking || !navigator.wakeLock || document.visibilityState !== 'visible') return;
  if (wakeLock && !wakeLock.released) return;
  waking = true;
  try { wakeLock = await navigator.wakeLock.request('screen'); } catch { /* not allowed / not supported */ } finally { waking = false; }
}
const wantWake = () => { wakeWanted = true; wake(); };
document.addEventListener('keydown', wantWake, true);
document.addEventListener('pointerdown', wantWake, { capture: true, passive: true });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') wake(); });

// ---------- decorations: snow + garland (shell screens only) ----------
(function fx() {
  const fxEl = $('fx');
  const bulbs = [];
  const colors = ['#FFD36B', '#FF8F5A', '#9BE38A', '#7FB8FF', '#F2C14E'];
  for (let i = 0; i < 26; i++) {
    const x = 20 + i * 76;
    const y = 18 + 14 * Math.sin((i / 25) * Math.PI * 4) ** 2;
    bulbs.push(`<circle class="bulb" cx="${x}" cy="${y + 10}" r="7" fill="${colors[i % colors.length]}" style="animation-delay:${(i % 7) * 0.45}s;filter:drop-shadow(0 0 6px ${colors[i % colors.length]})"/>`);
  }
  let path = 'M0 18';
  for (let i = 0; i <= 26; i++) path += ` Q${i * 76 - 18} 40 ${i * 76 + 20} ${18 + 14 * Math.sin((i / 25) * Math.PI * 4) ** 2}`;
  let html = `<div class="garland"><svg viewBox="0 0 1920 70" preserveAspectRatio="none"><path d="${path}" stroke="rgba(242,193,78,.35)" stroke-width="2" fill="none"/>${bulbs.join('')}</svg></div>`;
  for (let i = 0; i < 38; i++) {
    const size = 2 + Math.random() * 5;
    html += `<span class="flake" style="left:${(Math.random() * 100).toFixed(2)}vw;width:${size.toFixed(1)}px;height:${size.toFixed(1)}px;opacity:${(0.18 + Math.random() * 0.4).toFixed(2)};--dx:${(Math.random() * 80 - 40).toFixed(0)}px;animation-duration:${(14 + Math.random() * 16).toFixed(1)}s;animation-delay:-${(Math.random() * 30).toFixed(1)}s"></span>`;
  }
  fxEl.innerHTML = html;
})();

// ---------- debug / e2e hook (local only, no names leave the page) ----------
window.__ng = {
  get state() { return state; },
  get net() { return net; },
  get music() { return music; },
  get wakeLock() { return wakeLock; }, // e2e: the host's screen wake lock (null until the first key / click) // e2e: isPlaying(), currentTime(), usedId, lastError
  get secret() { return gameSecret; }, // e2e / sims: the game secret (local page only)
  get boot() { return bootAt; },
  scores: () => (state ? scoresNow() : null),
  view: () => (state ? publicView(state, ctx()) : null),
  // on-screen check for e2e: numbers in the top bar / scoreboard vs state
  screenScores() {
    const out = {};
    const host = !boardEl.hidden ? boardEl : topEl;
    const sel = host === boardEl ? '.brow' : '.chip';
    host.querySelectorAll(sel).forEach((n) => { out[n.querySelector('.nm').textContent] = Number((n.querySelector('.sc,.pt') || {}).dataset?.v ?? n.querySelector('.sc,.pt').textContent); });
    return out;
  },
  dispatch,
};

render();
