// js/host/music-check.js (MUSIC) — "Проверка музыки" screen.
//
//   renderMusicCheck(el, {songs, quiz, music, onClose}) -> {rerun(), destroy(), results()}
//     songs: content/songs.json; quiz (optional): content/quiz.json — its questions with a clip are listed
//     under «Вопросы со звуком». Runs a muted check of every clip (progress bar), shows green/red status,
//     ▶ to listen, −2/+2 s for the start and −1/+1 s for the length. Tuning is saved to localStorage
//     'ng26.clipOverrides' as {[yt]: {start, dur}}. Idempotent: a repeat call with the same songs/quiz/music
//     objects on the same el keeps the running screen.
//   applyOverrides(content) -> copy of songs.json (or quiz.json) with the saved start/dur applied.
//     The host shell should load content as applyOverrides(songs) / applyOverrides(quiz).

import { checkClip, originWarning } from './music.js';

export const OVERRIDES_KEY = 'ng26.clipOverrides';
const START_STEP = 2;
const DUR_STEP = 1;
const DUR_MIN = 3;
const DUR_MAX = 40;

const ERRORS = {
  2: 'неверный id видео',
  5: 'ошибка плеера',
  100: 'видео удалено или скрыто',
  101: 'владелец запретил встраивание',
  150: 'владелец запретил встраивание',
  153: 'YouTube не видит адрес страницы',
  [-1]: 'не запустилось за 10 с',
  [-2]: 'YouTube не загрузился — интернет?',
  [-3]: 'видео не идёт',
  [-4]: 'нет id видео',
};
export const errorText = (code) => (code == null ? '' : (ERRORS[code] || 'ошибка') + ' (' + code + ')');

export function loadOverrides() {
  try {
    const v = JSON.parse(localStorage.getItem(OVERRIDES_KEY) || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch { return {}; }
}

export function saveOverride(yt, patch) {
  const all = loadOverrides();
  const next = { ...(all[yt] || {}), ...patch };
  for (const k of Object.keys(next)) if (!Number.isFinite(next[k])) delete next[k];
  all[yt] = next;
  try { localStorage.setItem(OVERRIDES_KEY, JSON.stringify(all)); } catch { /* private mode: tuning lives for this session only */ }
  return all;
}

export function applyClipOverride(clip, ov = loadOverrides()) {
  if (!clip || !clip.yt || !ov[clip.yt]) return clip;
  const o = ov[clip.yt];
  const out = { ...clip };
  if (Number.isFinite(o.start)) out.start = Math.max(0, o.start);
  if (Number.isFinite(o.dur)) out.dur = Math.min(DUR_MAX, Math.max(DUR_MIN, o.dur));
  return out;
}

export function applyOverrides(content) {
  const ov = loadOverrides();
  if (content && Array.isArray(content.sections)) {
    return { ...content, sections: content.sections.map((s) => ({ ...s, songs: (s.songs || []).map((x) => applyClipOverride(x, ov)) })) };
  }
  if (content && Array.isArray(content.questions)) {
    return { ...content, questions: content.questions.map((q) => (q && q.clip ? { ...q, clip: applyClipOverride(q.clip, ov) } : q)) };
  }
  return content;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const mmss = (s) => { s = Math.max(0, Math.round(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };

function buildItems(songs, quiz) {
  const items = [];
  for (const sec of (songs && songs.sections) || []) {
    for (const x of sec.songs || []) {
      items.push({ section: sec.title, base: x, title: x.title, sub: [x.artist, x.year ? (x.yearApprox ? '≈' : '') + x.year : '', x.spare ? 'запасная' : ''].filter(Boolean).join(' · ') });
    }
  }
  for (const q of (quiz && quiz.questions) || []) {
    if (!q || !q.clip || !q.clip.yt) continue;
    const text = String(q.q || '').replace(/\s+/g, ' ');
    items.push({ section: 'Вопросы со звуком', base: q.clip, title: text.length > 70 ? text.slice(0, 68) + '…' : text, sub: q.id + (q.clip.timingUnverified ? ' · время на слух не проверено' : '') });
  }
  return items.map((it, i) => ({ ...it, i, status: 'wait', error: null, usedId: null }));
}

function injectStyle() {
  if (document.getElementById('ng26-mc-style')) return;
  const st = document.createElement('style');
  st.id = 'ng26-mc-style';
  st.textContent = `
.mc{position:fixed;inset:0;z-index:20;display:flex;flex-direction:column;gap:16px;padding:28px 40px;box-sizing:border-box;
  background:var(--bg,#0f1115);color:var(--fg,#fff);font-size:40px;line-height:1.2;overflow:hidden}
.mc header{display:flex;align-items:center;gap:24px;flex-wrap:wrap}
.mc h1{font-size:56px;margin:0;flex:1 1 auto}
.mc .mc-sum{font-size:36px;opacity:.9}
.mc button{font:inherit;font-size:36px;line-height:1;color:#fff;background:#2a2f3a;border:2px solid #4a5160;border-radius:14px;
  padding:14px 22px;cursor:pointer;min-width:72px}
.mc button:hover{background:#3a4150}
.mc button:focus-visible{outline:4px solid #FFD54F;outline-offset:2px}
.mc .mc-warn{background:#E21B3C;color:#fff;padding:14px 20px;border-radius:12px;font-size:34px}
.mc .mc-bar{height:18px;background:#2a2f3a;border-radius:9px;overflow:hidden}
.mc .mc-fill{height:100%;width:0;background:#2E9E4F;transition:width .2s}
.mc .mc-list{flex:1 1 auto;overflow-y:auto;padding-right:12px}
.mc h2{font-size:40px;margin:26px 0 8px;color:#FFD54F}
.mc .mc-row{display:grid;grid-template-columns:44px minmax(0,1fr) auto auto auto;align-items:center;gap:20px;
  padding:12px 0;border-bottom:2px solid #232733}
.mc .mc-dot{width:34px;height:34px;border-radius:50%;background:#5b6270}
.mc .mc-dot.run{background:#FFD54F;animation:mcpulse 1s infinite}
.mc .mc-dot.ok{background:#2E9E4F}
.mc .mc-dot.bad{background:#E21B3C}
@keyframes mcpulse{50%{opacity:.35}}
.mc .mc-name b{display:block;font-size:40px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mc .mc-name small{display:block;font-size:28px;opacity:.85;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mc .mc-name .mc-err{color:#FF8A80;opacity:1}
.mc .mc-name .mc-note{color:#FFD54F;opacity:1}
.mc .mc-tune{display:flex;align-items:center;gap:10px}
.mc .mc-tune span{min-width:150px;text-align:center;font-variant-numeric:tabular-nums;font-size:34px}
.mc .mc-play{min-width:96px;background:#1368CE;border-color:#3d86e0}
.mc .mc-play.on{background:#E21B3C;border-color:#ff5b73}
`;
  document.head.appendChild(st);
}

export function renderMusicCheck(el, { songs, quiz = null, music, onClose } = {}) {
  const prev = el.__ng26mc;
  if (prev && prev.songs === songs && prev.quiz === quiz && prev.music === music) {
    prev.onClose = onClose;
    return prev.api;
  }
  if (prev) prev.api.destroy();

  injectStyle();
  const items = buildItems(songs, quiz);
  const ctl = { songs, quiz, music, onClose, api: null };
  let runToken = 0;
  let running = null;      // promise of the check loop
  let playing = -1;        // index of the row being listened to
  let destroyed = false;

  const eff = (it) => applyClipOverride(it.base);

  function rowHtml(it) {
    const c = eff(it);
    const cls = it.status === 'ok' ? 'ok' : it.status === 'bad' ? 'bad' : it.status === 'run' ? 'run' : '';
    let note = '';
    if (it.status === 'bad') note = `<small class="mc-err">не играет: ${esc(errorText(it.error))}</small>`;
    else if (it.status === 'ok' && it.usedId && it.usedId !== it.base.yt) {
      const n = (it.base.alts || []).indexOf(it.usedId) + 1;
      note = `<small class="mc-note">основное видео не играет — играет запасное №${n}</small>`;
    }
    return `<div class="mc-dot ${cls}"></div>
      <div class="mc-name"><b>${esc(it.title)}</b><small>${esc(it.sub)}</small>${note}</div>
      <div class="mc-tune"><button data-act="start-" title="начало −${START_STEP} с">−${START_STEP}</button><span>с ${mmss(c.start || 0)}</span><button data-act="start+" title="начало +${START_STEP} с">+${START_STEP}</button></div>
      <div class="mc-tune"><button data-act="dur-" title="длина −${DUR_STEP} с">−${DUR_STEP}</button><span>${c.dur || 12} с</span><button data-act="dur+" title="длина +${DUR_STEP} с">+${DUR_STEP}</button></div>
      <button class="mc-play${playing === it.i ? ' on' : ''}" data-act="play" title="послушать">${playing === it.i ? '■' : '▶'}</button>`;
  }

  let html = `<div class="mc"><header><h1>Проверка музыки</h1><div class="mc-sum"></div>
    <button data-act="rerun">Проверить снова</button><button data-act="close">Закрыть</button></header>
    ${originWarning() ? `<div class="mc-warn">${esc(originWarning())}</div>` : ''}
    <div class="mc-bar"><div class="mc-fill"></div></div><div class="mc-list">`;
  let sec = null;
  for (const it of items) {
    if (it.section !== sec) { sec = it.section; html += `<h2>${esc(sec)}</h2>`; }
    html += `<div class="mc-row" data-i="${it.i}">${rowHtml(it)}</div>`;
  }
  html += `</div></div>`;
  el.innerHTML = html;
  const root = el.querySelector('.mc');
  const sum = root.querySelector('.mc-sum');
  const fill = root.querySelector('.mc-fill');
  const rowEl = (i) => root.querySelector(`.mc-row[data-i="${i}"]`);

  function updRow(it) { const r = rowEl(it.i); if (r) r.innerHTML = rowHtml(it); }
  function updSum() {
    const done = items.filter((x) => x.status === 'ok' || x.status === 'bad').length;
    const ok = items.filter((x) => x.status === 'ok').length;
    const bad = items.filter((x) => x.status === 'bad').length;
    fill.style.width = (items.length ? (100 * done) / items.length : 100) + '%';
    sum.textContent = `${done} / ${items.length} · играют ${ok}${bad ? ' · не играют ' + bad : ''}${running ? ' · проверяю…' : ''}`;
  }

  async function runAll() {
    const my = ++runToken;
    for (const it of items) { it.status = 'wait'; it.error = null; it.usedId = null; updRow(it); }
    const loop = (async () => {
      for (const it of items) {
        if (my !== runToken || destroyed) return;
        it.status = 'run'; updRow(it); updSum();
        const r = await checkClip(music, eff(it));
        if (destroyed) return;
        if (my !== runToken) { it.status = 'wait'; updRow(it); return; }
        it.status = r.ok ? 'ok' : 'bad';
        it.error = r.ok ? null : r.error;
        it.usedId = r.usedId;
        updRow(it); updSum();
      }
    })();
    running = loop;
    updSum();
    await loop;
    if (running === loop) running = null;
    if (!destroyed) updSum();
  }

  async function stopChecks() {
    if (!running) return;
    runToken++;
    const r = running;
    await r;
  }

  async function listen(i) {
    const it = items[i];
    if (playing === i) { music.stop(); const was = playing; playing = -1; updRow(items[was]); return; }
    await stopChecks();
    if (destroyed) return;
    const was = playing;
    playing = i;
    if (was >= 0) updRow(items[was]);
    updRow(it);
    music.play(eff(it), {
      onEnd: (r) => {
        if (!r.ok) { it.status = 'bad'; it.error = r.error; }
        else if (it.status !== 'ok') { it.status = 'ok'; it.usedId = r.usedId; it.error = null; }
        if (playing === i) playing = -1;
        updRow(it); updSum();
      },
    });
  }

  function tune(i, act) {
    const it = items[i];
    const c = eff(it);
    if (act === 'start-' || act === 'start+') {
      const start = Math.max(0, (c.start || 0) + (act === 'start+' ? START_STEP : -START_STEP));
      saveOverride(it.base.yt, { start });
    } else {
      const dur = Math.min(DUR_MAX, Math.max(DUR_MIN, (c.dur || 12) + (act === 'dur+' ? DUR_STEP : -DUR_STEP)));
      saveOverride(it.base.yt, { dur });
    }
    updRow(it);
    if (playing === i) { playing = -1; listen(i); }
  }

  function onClick(e) {
    const b = e.target.closest('button[data-act]');
    if (!b || !root.contains(b)) return;
    b.blur();
    const act = b.dataset.act;
    if (act === 'close') { const cb = ctl.onClose; api.destroy(); if (typeof cb === 'function') cb(); return; }
    if (act === 'rerun') { if (playing >= 0) { music.stop(); const was = playing; playing = -1; updRow(items[was]); } stopChecks().then(() => { if (!destroyed) runAll(); }); return; }
    const row = b.closest('.mc-row');
    if (!row) return;
    const i = Number(row.dataset.i);
    if (act === 'play') listen(i);
    else tune(i, act);
  }
  root.addEventListener('click', onClick);

  const api = {
    rerun() { return stopChecks().then(() => runAll()); },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      runToken++;
      root.removeEventListener('click', onClick);
      try { music.stop(); } catch { /* ignore */ }
      if (el.__ng26mc === ctl) delete el.__ng26mc;
      el.innerHTML = '';
    },
    results() { return items.map(({ section, title, status, error, usedId, base }) => ({ section, title, status, error, usedId, yt: base.yt })); },
  };
  ctl.api = api;
  el.__ng26mc = ctl;
  updSum();
  runAll();
  return api;
}
