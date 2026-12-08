// js/host/music-check.js (MUSIC) — "Проверка музыки" screen (key M).
//
//   renderMusicCheck(el, {music2, quiz, music, onClose}) -> {rerun(), destroy(), results()}
//     music2: content/music2.json (round 1 «Угадай мелодию»): every song in game order (blocks, spares last) with
//       its block, title, artist, start and, for «Продолжи строчку», the stop point and the two lines.
//       A muted check plays the clip the round plays (r1-music2 clipOf, other recordings as fallbacks) and shows
//       which recording plays. ▶ plays it like the game: from `start` (line: start → stopAt, then » plays on as the
//       answer screen does). Start −1 / −0,5 / +0,5 / +1 s; the line stop the same.
//     quiz (optional): audio questions of content/quiz.json — start −1 / −0,5 / +0,5 / +1 s, length ±1 s.
//     Corrections go to localStorage 'ng26.clipOverrides': round 1 under 'm2:<id>' as {yt, start, stopAt} (a start
//     correction moves every recording of the song by the same amount, so their stop points stay); quiz clips under
//     their yt id as {start, dur}. Idempotent: a repeat call with the same music2/quiz/music on the same el keeps the
//     running screen.
//   applyOverrides(content) -> copy of music2.json (or quiz.json) with the saved corrections applied. The shell loads
//     content through it and again when the screen closes; a round that already started keeps its songs.
// songs.json (round 1 v1) is not supported any more (music-fix 08.12).

import { checkClip, originWarning } from './music.js';
import { cleanItem, clipOf, init as r1Init, BLOCKS, OPEN_SECS } from '../rounds/r1-music2.js';

export const OVERRIDES_KEY = 'ng26.clipOverrides';
const STEPS = [-1, -0.5, 0.5, 1];
const DUR_STEP = 1;
const DUR_MIN = 3;
const DUR_MAX = 40;
const LISTEN = { chorus: 10, auction: OPEN_SECS, hum: 12, singalong: 15 }; // seconds ▶ plays (line: start → stopAt)
const MODE = { chorus: 'Первые ноты', line: 'Строчка', auction: 'Аукцион', hum: 'Напой (ответ)', singalong: 'Поём' };
export const m2Key = (id) => `m2:${id}`;
const r2 = (v) => Math.round(v * 100) / 100;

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

function store(all) {
  try { localStorage.setItem(OVERRIDES_KEY, JSON.stringify(all)); } catch { /* private mode: tuning lives for this session only */ }
  return all;
}

// patch: numbers (non-finite ones are dropped) and strings (the yt id of a round-1 correction); null removes the key
export function saveOverride(key, patch) {
  const all = loadOverrides();
  if (patch === null) { delete all[key]; return store(all); }
  const next = { ...(all[key] || {}), ...patch };
  for (const k of Object.keys(next)) if (typeof next[k] !== 'string' && !Number.isFinite(next[k])) delete next[k];
  all[key] = next;
  return store(all);
}

export function applyClipOverride(clip, ov = loadOverrides()) {
  if (!clip || !clip.yt || !ov[clip.yt]) return clip;
  const o = ov[clip.yt];
  const out = { ...clip };
  if (Number.isFinite(o.start)) out.start = Math.max(0, o.start);
  if (Number.isFinite(o.dur)) out.dur = Math.min(DUR_MAX, Math.max(DUR_MIN, o.dur));
  return out;
}

// one content/music2.json item with its saved correction (only while the main recording is the same)
export function applyItemOverride(x, ov = loadOverrides()) {
  const o = x && x.id != null ? ov[m2Key(x.id)] : null;
  if (!o || o.yt !== x.yt) return x;
  const out = { ...x };
  if (Number.isFinite(o.start)) {
    const start = Math.max(0, o.start);
    const d = start - Math.max(0, Number(x.start) || 0);
    out.start = start;
    if (x.altStarts && typeof x.altStarts === 'object') {
      out.altStarts = {};
      for (const [k, v] of Object.entries(x.altStarts)) out.altStarts[k] = Number.isFinite(Number(v)) ? Math.max(0, r2(Number(v) + d)) : v;
    }
  }
  if (Number.isFinite(o.stopAt) && o.stopAt > out.start) out.stopAt = o.stopAt;
  return out;
}

export function applyOverrides(content) {
  const ov = loadOverrides();
  if (content && Array.isArray(content.items)) return { ...content, items: content.items.map((x) => applyItemOverride(x, ov)) };
  if (content && Array.isArray(content.questions)) {
    return { ...content, questions: content.questions.map((q) => (q && q.clip ? { ...q, clip: applyClipOverride(q.clip, ov) } : q)) };
  }
  return content;
}

// the clip ▶ and the check play for a round-1 item (same clipOf as the round; other recordings are fallbacks)
export function itemClip(it) {
  if (it.mode === 'line') return clipOf(it, 0, it.start, it.stopAt - it.start);
  return clipOf(it, 0, it.start, LISTEN[it.mode] || 10);
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tm = (s) => { s = Math.max(0, Number(s) || 0); const m = Math.floor(s / 60); return m + ':' + (s - m * 60).toFixed(1).padStart(4, '0').replace('.', ','); };
const stepTxt = (d) => (d > 0 ? '+' : '−') + String(Math.abs(d)).replace('.', ',');

function buildRows(music2, quiz) {
  const rows = [];
  const raw = music2 && Array.isArray(music2.items) ? music2.items : [];
  const rs = r1Init({ ...(music2 || {}), items: raw.map((x) => applyItemOverride(x)) });
  for (const it of [...rs.items, ...rs.spares]) {
    const b = BLOCKS.find((x) => x.mode === it.mode);
    rows.push({ kind: 'm2', k: it.k, raw: raw[it.k], section: it.spare ? 'Запасные песни' : `Угадай мелодию · ${b ? b.title : it.mode}` });
  }
  for (const q of (quiz && quiz.questions) || []) {
    if (!q || !q.clip || !q.clip.yt) continue;
    const text = String(q.q || '').replace(/\s+/g, ' ');
    rows.push({ kind: 'quiz', base: q.clip, section: 'Вопросы со звуком', title: text.length > 70 ? text.slice(0, 68) + '…' : text, sub: q.id + (q.clip.timingUnverified ? ' · время на слух не проверено' : '') });
  }
  return rows.map((r, i) => ({ ...r, i, status: 'wait', error: null, usedId: null, stopT: null }));
}

function injectStyle() {
  if (document.getElementById('ng26-mc-style')) return;
  const st = document.createElement('style');
  st.id = 'ng26-mc-style';
  st.textContent = `
.mc{position:fixed;inset:0;z-index:20;display:flex;flex-direction:column;gap:14px;padding:24px 36px;box-sizing:border-box;
  background:var(--bg,#0f1115);color:var(--fg,#fff);font-size:36px;line-height:1.2;overflow:hidden}
.mc header{display:flex;align-items:center;gap:24px;flex-wrap:wrap}
.mc h1{font-size:52px;margin:0;flex:1 1 auto}
.mc .mc-sum{font-size:32px;opacity:.9}
.mc button{font:inherit;font-size:32px;line-height:1;color:#fff;background:#2a2f3a;border:2px solid #4a5160;border-radius:12px;
  padding:12px 18px;cursor:pointer;min-width:64px}
.mc button:hover{background:#3a4150}
.mc button:focus-visible{outline:4px solid #FFD54F;outline-offset:2px}
.mc .mc-warn{background:#E21B3C;color:#fff;padding:12px 20px;border-radius:12px;font-size:30px}
.mc .mc-bar{height:16px;background:#2a2f3a;border-radius:8px;overflow:hidden;flex:none}
.mc .mc-fill{height:100%;width:0;background:#2E9E4F;transition:width .2s}
.mc .mc-list{flex:1 1 auto;overflow-y:auto;padding-right:12px}
.mc h2{font-size:34px;margin:22px 0 6px;color:#FFD54F}
.mc .mc-row{display:grid;grid-template-columns:40px minmax(0,1fr) auto auto auto;align-items:center;gap:16px;
  padding:10px 0;border-bottom:2px solid #232733}
.mc .mc-dot{width:30px;height:30px;border-radius:50%;background:#5b6270}
.mc .mc-dot.run{background:#FFD54F;animation:mcpulse 1s infinite}
.mc .mc-dot.ok{background:#2E9E4F}
.mc .mc-dot.bad{background:#E21B3C}
@keyframes mcpulse{50%{opacity:.35}}
.mc .mc-name{min-width:0}
.mc .mc-name b{display:block;font-size:34px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mc .mc-name b i{font-style:normal;font-size:24px;font-weight:700;color:#0f1115;background:#FFD54F;border-radius:8px;padding:2px 8px;margin-right:10px;vertical-align:middle}
.mc .mc-name small{display:block;font-size:25px;opacity:.85;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mc .mc-name .mc-err{color:#FF8A80;opacity:1}
.mc .mc-name .mc-note{color:#FFD54F;opacity:1}
.mc .mc-name .mc-now{color:#7FD99A;opacity:1}
.mc .mc-name button{font-size:22px;padding:4px 10px;min-width:0;margin-left:10px;vertical-align:middle}
.mc .mc-tune{display:flex;align-items:center;gap:6px}
.mc .mc-tune button{font-size:24px;padding:8px 8px;min-width:54px}
.mc .mc-tune span{min-width:150px;text-align:center;font-variant-numeric:tabular-nums;font-size:28px}
.mc .mc-tune span small{display:block;font-size:20px;opacity:.75}
.mc .mc-btns{display:flex;gap:8px}
.mc .mc-play{min-width:80px;background:#1368CE;border-color:#3d86e0}
.mc .mc-play.on{background:#E21B3C;border-color:#ff5b73}
`;
  document.head.appendChild(st);
}

export function renderMusicCheck(el, { music2 = null, quiz = null, music, onClose } = {}) {
  const prev = el.__ng26mc;
  if (prev && prev.music2 === music2 && prev.quiz === quiz && prev.music === music) {
    prev.onClose = onClose;
    return prev.api;
  }
  if (prev) prev.api.destroy();

  injectStyle();
  const rows = buildRows(music2, quiz);
  const ctl = { music2, quiz, music, onClose, api: null };
  let runToken = 0;
  let running = null;      // promise of the check loop
  let playing = -1;        // row being listened to
  let lastPlayed = -1;     // row whose clip the player holds (» on a line plays on from its stop)
  let destroyed = false;

  const item = (row) => cleanItem(applyItemOverride(row.raw), row.k);
  const clipFor = (row) => (row.kind === 'm2' ? itemClip(item(row)) : applyClipOverride(row.base));

  function tuneHtml(what, label, value, note) {
    return `<div class="mc-tune">${STEPS.slice(0, 2).map((d) => `<button data-act="${what}" data-d="${d}" title="${label} ${stepTxt(d)} с">${stepTxt(d)}</button>`).join('')}`
      + `<span>${value}${note ? `<small>${note}</small>` : ''}</span>`
      + `${STEPS.slice(2).map((d) => `<button data-act="${what}" data-d="${d}" title="${label} ${stepTxt(d)} с">${stepTxt(d)}</button>`).join('')}</div>`;
  }

  function rowHtml(row) {
    const cls = row.status === 'ok' ? 'ok' : row.status === 'bad' ? 'bad' : row.status === 'run' ? 'run' : '';
    let head;
    let sub;
    let tunes;
    let alts = [];
    let note = '';
    let fixed = false;
    if (row.kind === 'm2') {
      const it = item(row);
      const o = loadOverrides()[m2Key(row.raw.id)];
      fixed = !!o && o.yt === row.raw.yt;
      alts = it.alts;
      head = `<i>${MODE[it.mode] || it.mode}</i>${esc(it.title)} — ${esc(it.artist)}`;
      sub = it.mode === 'line'
        ? `«${it.prevLine}…» → «${it.answerLine}»`
        : [it.year, it.lang, row.raw.timingUnverified ? 'время на слух не проверено' : ''].filter(Boolean).join(' · ');
      const was = (v, now) => (fixed && Number.isFinite(Number(v)) && Math.abs(Number(v) - now) > 0.001 ? `было ${tm(v)}` : '');
      tunes = tuneHtml('start', 'начало', `с ${tm(it.start)}`, was(row.raw.start, it.start))
        + (it.mode === 'line' ? tuneHtml('stop', 'стоп', `стоп ${tm(it.stopAt)}`, was(row.raw.stopAt, it.stopAt)) : '<div></div>');
      if (row.stopT != null && playing !== row.i) note = `<small class="mc-now">остановилось на ${tm(row.stopT)} (стоп ${tm(it.stopAt)})</small>`;
    } else {
      const c = applyClipOverride(row.base);
      alts = row.base.alts || [];
      head = esc(row.title);
      sub = row.sub;
      tunes = tuneHtml('start', 'начало', `с ${tm(c.start || 0)}`, '')
        + `<div class="mc-tune"><button data-act="dur" data-d="-${DUR_STEP}" title="длина −${DUR_STEP} с">−${DUR_STEP}</button><span>${c.dur || 12} с</span><button data-act="dur" data-d="${DUR_STEP}" title="длина +${DUR_STEP} с">+${DUR_STEP}</button></div>`;
    }
    if (row.status === 'bad') note = `<small class="mc-err">не играет: ${esc(errorText(row.error))}</small>`;
    else if (row.status === 'ok' && row.usedId && row.usedId !== (row.kind === 'm2' ? row.raw.yt : row.base.yt)) {
      note = `<small class="mc-note">основная запись не играет — играет запасная №${alts.indexOf(row.usedId) + 1}</small>`;
    }
    if (playing === row.i) note = `<small class="mc-now" data-now>▶</small>`;
    const line = row.kind === 'm2' && row.raw.mode === 'line';
    return `<div class="mc-dot ${cls}"></div>
      <div class="mc-name"><b>${head}</b><small>${esc(sub)}</small>${fixed ? '<small class="mc-note">время поправлено здесь<button data-act="reset" title="вернуть время из файла">сброс</button></small>' : ''}${note}</div>
      ${tunes}
      <div class="mc-btns"><button class="mc-play${playing === row.i ? ' on' : ''}" data-act="play" title="послушать">${playing === row.i ? '■' : '▶'}</button>${line ? '<button data-act="on" title="дальше — как на экране ответа">»</button>' : ''}</div>`;
  }

  let html = `<div class="mc"><header><h1>Проверка музыки</h1><div class="mc-sum"></div>
    <button data-act="rerun">Проверить снова</button><button data-act="close">Закрыть</button></header>
    ${originWarning() ? `<div class="mc-warn">${esc(originWarning())}</div>` : ''}
    <div class="mc-bar"><div class="mc-fill"></div></div><div class="mc-list">`;
  let sec = null;
  for (const row of rows) {
    if (row.section !== sec) { sec = row.section; html += `<h2>${esc(sec)}</h2>`; }
    html += `<div class="mc-row" data-i="${row.i}">${rowHtml(row)}</div>`;
  }
  if (!rows.length) html += '<h2>Нет песен: content/music2.json не загрузился</h2>';
  html += `</div></div>`;
  el.innerHTML = html;
  const root = el.querySelector('.mc');
  const sum = root.querySelector('.mc-sum');
  const fill = root.querySelector('.mc-fill');
  const rowEl = (i) => root.querySelector(`.mc-row[data-i="${i}"]`);

  function updRow(row) { const r = rowEl(row.i); if (r) r.innerHTML = rowHtml(row); }
  function updSum() {
    const done = rows.filter((x) => x.status === 'ok' || x.status === 'bad').length;
    const ok = rows.filter((x) => x.status === 'ok').length;
    const bad = rows.filter((x) => x.status === 'bad').length;
    fill.style.width = (rows.length ? (100 * done) / rows.length : 100) + '%';
    sum.textContent = `${done} / ${rows.length} · играют ${ok}${bad ? ' · не играют ' + bad : ''}${running ? ' · проверяю…' : ''}`;
  }

  // live position of the row being listened to
  const nowTimer = setInterval(() => {
    if (destroyed || playing < 0) return;
    const n = root.querySelector(`.mc-row[data-i="${playing}"] [data-now]`);
    if (!n) return;
    const st = typeof music.status === 'function' ? music.status().state : '';
    n.textContent = st === 'loading' ? '▶ загружается…' : `▶ ${tm(music.currentTime())}${st === 'paused' ? ' (пауза)' : ''}`;
  }, 200);

  async function runAll() {
    const my = ++runToken;
    for (const row of rows) { row.status = 'wait'; row.error = null; row.usedId = null; updRow(row); }
    const loop = (async () => {
      for (const row of rows) {
        if (my !== runToken || destroyed) return;
        row.status = 'run'; updRow(row); updSum();
        const r = await checkClip(music, clipFor(row));
        if (destroyed) return;
        if (my !== runToken) { row.status = 'wait'; updRow(row); return; }
        row.status = r.ok ? 'ok' : 'bad';
        row.error = r.ok ? null : r.error;
        row.usedId = r.usedId;
        updRow(row); updSum();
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
    await running;
  }

  function stopListening() {
    if (playing < 0) return;
    music.stop();
    const was = playing;
    playing = -1;
    lastPlayed = -1;
    updRow(rows[was]);
  }

  // on = false: ▶ from the start; on = true (line »): play on from the stop point, as the answer screen does
  async function listen(i, on = false) {
    const row = rows[i];
    if (playing === i && !on) { stopListening(); return; }
    await stopChecks();
    if (destroyed) return;
    let clip = clipFor(row);
    if (on) {
      const it = item(row);
      const st = typeof music.status === 'function' ? music.status().state : '';
      if (lastPlayed === i && (st === 'ended' || st === 'paused') && typeof music.continueFor === 'function') {
        playing = i; row.stopT = null; updRow(row);
        music.continueFor(it.resume * 1000);
        return;
      }
      clip = clipOf(it, 0, it.stopAt, it.resume);
    }
    const was = playing;
    playing = i;
    lastPlayed = i;
    row.stopT = null;
    if (was >= 0 && was !== i) updRow(rows[was]);
    updRow(row);
    music.play(clip, {
      onEnd: (r) => {
        if (!r.ok) { row.status = 'bad'; row.error = r.error; }
        else if (row.status !== 'ok') { row.status = 'ok'; row.usedId = r.usedId; row.error = null; }
        if (r.ok && row.kind === 'm2' && row.raw.mode === 'line' && !on) row.stopT = music.currentTime();
        if (playing === i) playing = -1;
        updRow(row); updSum();
      },
    });
  }

  function tune(i, act, d) {
    const row = rows[i];
    if (row.kind === 'm2') {
      const key = m2Key(row.raw.id);
      const it = item(row);
      const o = loadOverrides()[key];
      const base = o && o.yt === row.raw.yt ? { ...o } : {};
      base.yt = row.raw.yt;
      if (act === 'start') base.start = Math.max(0, r2(it.start + d));
      else base.stopAt = Math.max(r2(it.start + 1), r2(it.stopAt + d));
      saveOverride(key, null);
      saveOverride(key, base);
    } else {
      const c = applyClipOverride(row.base);
      if (act === 'start') saveOverride(row.base.yt, { start: Math.max(0, r2((c.start || 0) + d)) });
      else saveOverride(row.base.yt, { dur: Math.min(DUR_MAX, Math.max(DUR_MIN, (c.dur || 12) + d)) });
    }
    updRow(row);
    if (playing === i) { playing = -1; listen(i); }
  }

  function onClick(e) {
    const b = e.target.closest('button[data-act]');
    if (!b || !root.contains(b)) return;
    b.blur();
    const act = b.dataset.act;
    if (act === 'close') { const cb = ctl.onClose; api.destroy(); if (typeof cb === 'function') cb(); return; }
    if (act === 'rerun') { stopListening(); stopChecks().then(() => { if (!destroyed) runAll(); }); return; }
    const r = b.closest('.mc-row');
    if (!r) return;
    const i = Number(r.dataset.i);
    if (act === 'play') listen(i);
    else if (act === 'on') listen(i, true);
    else if (act === 'reset') { saveOverride(m2Key(rows[i].raw.id), null); updRow(rows[i]); if (playing === i) { playing = -1; listen(i); } }
    else tune(i, act, Number(b.dataset.d));
  }
  root.addEventListener('click', onClick);

  const api = {
    rerun() { return stopChecks().then(() => runAll()); },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      runToken++;
      clearInterval(nowTimer);
      root.removeEventListener('click', onClick);
      try { music.stop(); } catch { /* ignore */ }
      if (el.__ng26mc === ctl) delete el.__ng26mc;
      el.innerHTML = '';
    },
    results() {
      return rows.map((row) => ({ section: row.section, id: row.kind === 'm2' ? row.raw.id : null, title: row.kind === 'm2' ? row.raw.title : row.title,
        status: row.status, error: row.error, usedId: row.usedId, yt: row.kind === 'm2' ? row.raw.yt : row.base.yt }));
    },
  };
  ctl.api = api;
  el.__ng26mc = ctl;
  updSum();
  runAll();
  return api;
}
