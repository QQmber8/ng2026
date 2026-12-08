// Round 0 — «Разминка капитанов» (≈ 2 min, never any points): a guided tour before the game. Every captain
// tries every kind of phone control once: вход → выбор ответа → ставка → «ЗНАЕМ!» → секунды → ползунок → готово.
// Each step: title, one line, a phone drawn in CSS with what to press, team chips that tick ✓.
// Space = next step (even if someone is missing); 2 s after every captain is done the step moves on by itself.
// Pure part (init / reduce / done / publicPhone / phoneFor / answered / publicHost / keyHints / roundPoints)
// runs in Node; render() needs a DOM.
import {
  esc, safeColor, mount, patch, teamsSig, ensureStyle, optionsHtml, phoneChoiceHtml, phoneBetHtml, stepsHtml, confetti,
} from './ui-b.js';

export const id = 'r0';
export const title = 'Разминка капитанов';
export const usesPhones = true;
// Digits 1–4 are claimed (no-op): the warm-up gives no points, so they must not reach the shell's manual +1.
export const keys = { ' ': 'r0/next', 'Enter': 'r0/next', '1': 'r0/digit', '2': 'r0/digit', '3': 'r0/digit', '4': 'r0/digit' };

// PhoneView types the captain page (js/phone/captain.js) can draw — checked 08.12: choice, bet, buzz, bid, dial.
// A step whose view is not in this list is skipped (the round works with only 'choice' and 'bet').
// Coordinator: take a type out here if captain.js loses it; content `{views:[…]}` overrides the list per game.
export const PHONE_VIEWS = ['choice', 'bet', 'buzz', 'bid', 'dial'];

export const STEP_GUARD_MS = 700;  // a second "next" this soon after a step change is a double press: ignored
export const AUTO_MS = 2000;       // every captain done → next step after this
export const SHOW_MS = 3000;       // … or after this when the TV shows a result to read (snow answer, press order)
export const CAP_LOST_MS = 20000;  // a pinging captain not heard for longer is not "на связи" (same as the lobby)
export const BID_OPTIONS = [1, 2, 3, 5];
export const DIAL_LEFT = 'Холодно';
export const DIAL_RIGHT = 'Жарко';
export const SNOW = { q: 'Какого цвета снег?', options: ['Белый', 'Зелёный', 'Синий', 'В горошек'], correct: 0, reveal: 'Белый, конечно ❄️' };

// kind = what the phone sends for this view (captain.js KIND); hold = wait after everyone is done
export const STEP_DEFS = [
  { id: 'join', view: null, kind: null, label: 'Вход', title: 'Вход', line: 'Капитаны: камера на QR, если ещё не вошли' },
  { id: 'choice', view: 'choice', kind: 'answer', label: 'Ответ', title: 'Выбор ответа', line: 'Вопрос на экране — капитан жмёт цветную кнопку', hold: SHOW_MS },
  { id: 'bet', view: 'bet', kind: 'bet', label: 'Ставка', title: 'Ставка', line: 'Поставьте 1–3 очка (тренировка)' },
  { id: 'buzz', view: 'buzz', kind: 'answer', label: 'ЗНАЕМ!', title: 'Кнопка ЗНАЕМ!', line: 'Жмите большую кнопку — экран покажет, кто первый', hold: SHOW_MS },
  { id: 'bid', view: 'bid', kind: 'bet', label: 'Секунды', title: 'Сколько секунд нужно', line: 'За сколько секунд узнаете песню? Число или «Пас»' },
  { id: 'dial', view: 'dial', kind: 'number', label: 'Ползунок', title: 'Ползунок', line: 'Ведите стрелку пальцем по дуге и нажмите «Готово»' },
];
const DEF = Object.fromEntries(STEP_DEFS.map((s) => [s.id, s]));

const same = (rs) => ({ rs, score: [] });
const nowOf = (ctx) => Number(ctx && ctx.now) || 0;
const teamIds = (ctx) => ((ctx && ctx.teams) || []).map((t) => t.id);
const hasTeam = (ctx, t) => teamIds(ctx).includes(t);

export function init(content) {
  const views = content && Array.isArray(content.views) ? content.views : PHONE_VIEWS;
  const steps = STEP_DEFS.filter((s) => !s.view || views.includes(s.view)).map((s) => s.id);
  return { v: 1, phase: 'step', steps, k: 0, at: 0, openedAt: 0, doneAt: null, got: {}, needle: {} };
}

export function stepOf(rs) { return rs && rs.phase === 'step' ? DEF[rs.steps[rs.k]] || null : null; }
// unique per opening: a replayed step (round/reset) never meets an old pick on the phone
export function qidOf(rs) { const s = stepOf(rs); return s ? `${s.id}.${Math.floor(rs.openedAt).toString(36)}` : null; }
const gotOf = (rs, sid) => (rs.got && rs.got[sid]) || {};

function advance(rs, now) {
  if (rs.k + 1 < rs.steps.length) return { ...rs, k: rs.k + 1, at: now, openedAt: now, doneAt: null };
  return { ...rs, phase: 'done', at: now, doneAt: null };
}

function allDone(rs, ctx, sid) {
  const ids = teamIds(ctx);
  const g = gotOf(rs, sid);
  return ids.length > 0 && ids.every((t) => g[t]);
}

// Captains on air: a captain device of the team, heard within CAP_LOST_MS (a phone that never pinged counts).
export function presentTeams(devices, teams, now) {
  const out = new Set();
  const ids = new Set((teams || []).map((t) => t.id));
  for (const d of Object.values(devices && typeof devices === 'object' ? devices : {})) {
    if (!d || d.role !== 'cap' || !ids.has(d.team)) continue;
    if (d.beat && now - (Number(d.lastSeen) || 0) > CAP_LOST_MS) continue;
    out.add(d.team);
  }
  return out;
}

function next(rs, ctx) {
  if (rs.phase !== 'step') return same(rs);
  const now = nowOf(ctx);
  const d = now - rs.at;
  if (d >= 0 && d < STEP_GUARD_MS) return same(rs);
  return same(advance(rs, now));
}

function tick(rs, ctx) {
  const s = stepOf(rs);
  if (!s || ctx.live) return same(rs);
  const now = nowOf(ctx);
  let r = rs;
  // step 1: who is connected comes from ctx.devices (when the shell passes it); else only Space moves on
  if (s.id === 'join' && ctx.devices) {
    const g = gotOf(r, 'join');
    const fresh = [...presentTeams(ctx.devices, ctx.teams, now)].filter((t) => !g[t]);
    if (fresh.length) {
      const ng = { ...g };
      fresh.forEach((t, j) => { ng[t] = { v: 1, at: now, n: Object.keys(g).length + j }; });
      r = { ...r, got: { ...r.got, join: ng } };
    }
  }
  if (r.doneAt == null && allDone(r, ctx, s.id)) r = { ...r, doneAt: now };
  // flow-A 08.12: everyone done only lights the step up; the host moves on with Space (said aloud, then next)
  return same(r);
}

function valueOf(s, p) {
  if (s.view === 'choice') { const v = p.value ?? p.choice; return Number.isInteger(v) && v >= 0 && v < SNOW.options.length ? v : null; }
  if (s.view === 'bet') { const v = p.value ?? p.bet; return Number.isInteger(v) && v >= 1 && v <= 3 ? v : null; }
  if (s.view === 'buzz') return 1;
  if (s.view === 'bid') { const v = Number(p.value ?? p.bet); return v === 0 || BID_OPTIONS.includes(v) ? v : null; }
  if (s.view === 'dial') {
    const raw = p.value ?? p.number;
    const v = typeof raw === 'string' ? Number(raw.replace(',', '.')) : raw;
    return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : null;
  }
  return null;
}

function phone(rs, a, ctx) {
  const s = stepOf(rs);
  if (ctx.live || !s || !s.view || a.kind !== s.kind || !hasTeam(ctx, a.team)) return same(rs);
  const p = a.payload && typeof a.payload === 'object' ? a.payload : {};
  if (p.qid !== qidOf(rs)) return same(rs);
  const g = gotOf(rs, s.id);
  if (g[a.team]) return same(rs);
  const v = valueOf(s, p);
  if (v == null) return same(rs);
  if (s.view === 'dial' && p.live) return rs.needle[a.team] === v ? same(rs) : same({ ...rs, needle: { ...rs.needle, [a.team]: v } });
  const at = Number.isFinite(a.at) ? a.at : nowOf(ctx);
  let r = { ...rs, got: { ...rs.got, [s.id]: { ...g, [a.team]: { v, at, n: Object.keys(g).length } } } };
  if (s.view === 'dial') r = { ...r, needle: { ...r.needle, [a.team]: v } };
  if (r.doneAt == null && allDone(r, ctx, s.id)) r = { ...r, doneAt: nowOf(ctx) };
  return same(r);
}

export function reduce(rs, action, ctx = {}) {
  if (!rs || !action || typeof action.type !== 'string') return same(rs);
  const c = { ...ctx, now: nowOf(ctx) };
  const verb = action.type.slice(action.type.indexOf('/') + 1);
  if (verb === 'next') return next(rs, c);
  if (verb === 'tick') return tick(rs, c);
  if (verb === 'phone') return phone(rs, action, c);
  return same(rs);
}

export function done(rs) { return !!rs && rs.phase === 'done'; }

// teams that did the current step (phones stop resending on it)
export function answered(rs) {
  const s = stepOf(rs);
  return s && s.view ? Object.keys(gotOf(rs, s.id)) : [];
}

// Never any points: zeros for every team (same shape as r3k / r3w roundPoints).
export function roundPoints(rs, ctx = {}) {
  return Object.fromEntries(teamIds(ctx).map((t) => [t, 0]));
}

// press order of the «ЗНАЕМ!» step: [{team, at, gap}] (gap in ms after the first press)
export function pressOrder(rs) {
  const list = Object.entries(gotOf(rs, 'buzz')).map(([team, x]) => ({ team, at: x.at, n: x.n }));
  list.sort((a, b) => a.at - b.at || a.n - b.n);
  return list.map((x) => ({ team: x.team, at: x.at, gap: x.at - list[0].at }));
}

const placeWord = (k) => (k === 1 ? 'Вы первые!' : `Вы ${k}-е.`);

// Per-team phone view; team = null gives the generic one.
export function phoneFor(rs, ctx = {}, team = null) {
  const wait = (text) => ({ view: 'wait', text });
  if (!rs) return wait(title);
  if (rs.phase === 'done') return wait('Разминка окончена — все кнопки знаете. Начинаем игру! 🎄');
  if (ctx.live) return wait('Разминка: живой режим — телефоны не нужны, смотрите на экран');
  const s = stepOf(rs);
  if (!s) return wait(title);
  const qid = qidOf(rs);
  const g = gotOf(rs, s.id);
  const mine = team && g[team] ? g[team].v : null;
  switch (s.id) {
    case 'join': return wait('Разминка: вы на связи ✓ Сейчас попробуем все кнопки. Очки не считаются');
    case 'choice':
      if (mine != null && rs.doneAt != null) return { view: 'result', text: `${SNOW.reveal} Ответ дошёл ✓ Это тренировка`, tone: 'good' };
      return { view: 'choice', qid, n: SNOW.options.length, mine, hint: SNOW.q }; // hint: phone head line (CHANGES r3w 4)
    case 'bet': return { view: 'bet', qid, min: 1, max: 3, mine, topic: 'Тренировка' };
    case 'buzz': {
      const k = team ? pressOrder(rs).findIndex((x) => x.team === team) + 1 : 0;
      return { view: 'buzz', qid, practice: true, open: true, mine: k || null, text: k ? `${placeWord(k)} Это тренировка` : null };
    }
    case 'bid': return { view: 'bid', qid, options: BID_OPTIONS.slice(), pass: true, mine };
    case 'dial': {
      const val = team && rs.needle[team] != null ? rs.needle[team] : 50;
      return { view: 'dial', qid, mine, left: DIAL_LEFT, right: DIAL_RIGHT, value: val, practice: true };
    }
    default: return wait(title);
  }
}

export function publicPhone(rs, ctx = {}) { return phoneFor(rs, ctx, null); }

// Host remote (goes to every phone): nothing secret here — the snow answer is not sent before the reveal either.
export function publicHost(rs, ctx = {}) {
  if (!rs) return null;
  const s = stepOf(rs);
  return {
    round: 'r0', view: 'warmup', phase: rs.phase, step: s ? s.id : null, title: s ? s.title : 'Готово!',
    n: rs.phase === 'done' ? rs.steps.length : rs.k + 1, total: rs.steps.length,
    answered: answered(rs), all: !!(s && rs.doneAt != null), live: !!(ctx && ctx.live),
    ...hostLines(rs),
  };
}

// flow-A: what the TV shows now (≤ 60 chars) and what the host says aloud (≤ 160)
const SAY = {
  join: ['Разминка: капитаны входят', 'Капитаны, наведите камеру на QR-код и выберите свою команду. Остальные — помогаем!'],
  choice: ['Разминка: цветные кнопки ответа', 'Вопрос на экране — капитан жмёт цветную кнопку с ответом. Это тренировка, без очков.'],
  bet: ['Разминка: ставка 1–3 очка', 'Капитаны, поставьте от 1 до 3 очков — так будут ставки в игре. Без очков.'],
  buzz: ['Разминка: кнопка «ЗНАЕМ!»', 'Жмите большую кнопку «ЗНАЕМ!» — экран покажет, кто первый.'],
  bid: ['Разминка: ставка секундами', 'За сколько секунд узнаете песню? Выберите число или «Пас».'],
  dial: ['Разминка: ползунок', 'Ведите стрелку пальцем по дуге и нажмите «Готово».'],
};
export function hostLines(rs) {
  if (!rs || rs.phase === 'done') return { now: 'Разминка окончена', say: 'Все кнопки знаете — начинаем игру! Удачи командам!' };
  const s = stepOf(rs);
  const x = SAY[s ? s.id : ''] || ['Разминка капитанов', 'Капитаны, делайте, что на экране.'];
  return { now: x[0], say: rs.doneAt != null ? `${x[1].split('.')[0]}. Все справились — идём дальше!`.slice(0, 160) : x[1] };
}

export function keyHints(rs) {
  return rs && rs.phase === 'done' ? ['Пробел — первый раунд', 'Esc — лобби'] : [rs && rs.doneAt != null ? 'Пробел — дальше (все справились)' : 'Пробел — дальше'];
}

// ---------------------------------------------------------------- DOM

const px = (n) => `calc(${n} * var(--u))`;

// The captain link (p.html?r=ROOM#k=SECRET, the same as the lobby QR) comes from the shell: api.capUrl().
function capUrlOf(win, ctx, api) {
  try {
    if (api && typeof api.capUrl === 'function') return api.capUrl() || null;
    if (api && typeof api.capUrl === 'string') return api.capUrl;
    if (ctx && typeof ctx.capUrl === 'string') return ctx.capUrl;
    return null;
  } catch { return null; }
}

function devicesOf(win, ctx) {
  if (ctx && ctx.devices) return ctx.devices;
  const g = win && win.__ng;
  try { return g && g.state ? g.state.devices || null : null; } catch { return null; }
}

function qrHtml(win, url) {
  const q = win && win.qrcode;
  if (!url || typeof q !== 'function') return '';
  try {
    const qr = q(0, 'M');
    qr.addData(url);
    qr.make();
    return `<div class="r0-qr">${qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true })}</div>`;
  } catch { return ''; }
}

const DIAL_GEO = (() => {
  const p = (v, r) => { const a = Math.PI * (1 - v / 100); return [(100 + r * Math.cos(a)).toFixed(1), (102 - r * Math.sin(a)).toFixed(1)]; };
  let ticks = '';
  for (let v = 0; v <= 100; v += 10) {
    const [x1, y1] = p(v, 74);
    const [x2, y2] = p(v, v % 50 ? 68 : 62);
    ticks += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"${v % 50 ? '' : ' class="big"'}/>`;
  }
  return `<path d="M22 102A78 78 0 0 1 178 102Z" class="r0-dl-face"/><g class="r0-dl-ticks">${ticks}</g>
<path d="M6 102A94 94 0 0 1 194 102L178 102A78 78 0 0 0 22 102Z" fill="url(#r0-band)"/>`;
})();
const DIAL_DEFS = '<defs><linearGradient id="r0-band" x1="6" y1="0" x2="194" y2="0" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#3FC5F0"/><stop offset=".5" stop-color="#A48BFF"/><stop offset="1" stop-color="#FF6F7D"/></linearGradient></defs>';
const needleRot = (v) => `rotate(${((v - 50) * 1.8).toFixed(1)}deg)`;

// ---- phones drawn in CSS (decorative)
function phoneHtml(s, teams) {
  if (s.id === 'choice') return phoneChoiceHtml(SNOW.correct);
  if (s.id === 'bet') return phoneBetHtml('Тренировка', 3, 2);
  const shell = (cls, inner) => `<div class="rb-phone r0-ph ${cls}" aria-hidden="true">${inner}</div>`;
  if (s.id === 'join') {
    const list = (teams.length ? teams : [{ name: 'Мандарины', color: '#FF8F00' }, { name: 'Ёлки', color: '#2E9E4F' }, { name: 'Снежинки', color: '#2F80ED' }])
      .slice(0, 4).map((t, k) => `<span class="r0-ph-team${k === 0 ? ' r0-tap' : ''}" style="--tc:${safeColor(t.color)}">${esc(t.name)}</span>`).join('');
    return shell('is-join', `<div class="r0-ph-cam">📷 → QR</div><div class="rb-ph-head">Ваша команда?</div><div class="rb-ph-mute">Нажмите на название своей команды</div><div class="r0-ph-teams">${list}</div><div class="rb-ph-grow"></div>`);
  }
  if (s.id === 'buzz') {
    return shell('is-buzz', '<div class="r0-ph-k">Тренировка</div><div class="rb-ph-grow"></div><span class="r0-ph-buzz r0-tap">ЗНАЕМ!</span><div class="rb-ph-grow"></div><div class="rb-ph-mute">Нажмите — на экране будет видно, кто первый</div>');
  }
  if (s.id === 'bid') {
    const b = BID_OPTIONS.map((n, k) => `<span class="r0-ph-sec${k === 1 ? ' r0-tap' : ''}">${n} с</span>`).join('');
    return shell('is-bid', `<div class="r0-ph-k">Аукцион</div><div class="rb-ph-grow"></div><div class="r0-ph-q">С какой секунды угадаете?</div><div class="r0-ph-secs">${b}</div><span class="r0-ph-pass">Пас</span><div class="rb-ph-grow"></div>`);
  }
  if (s.id === 'dial') {
    const svg = `<svg viewBox="0 0 200 112">${DIAL_DEFS}${DIAL_GEO}<g class="r0-ph-nd"><path d="M96.6 102L99.1 31Q100 27 100.9 31L103.4 102Z"/></g><circle cx="100" cy="102" r="9.5" class="r0-dl-hub"/></svg>`;
    return shell('is-dial', `<div class="r0-ph-k">Пробный ход</div><div class="rb-ph-grow"></div><div class="r0-ph-dial">${svg}</div><div class="r0-ph-ends"><span>◀ ${DIAL_LEFT}</span><span>${DIAL_RIGHT} ▶</span></div><div class="rb-ph-mute">Ведите по дуге</div><div class="rb-ph-grow"></div><span class="r0-ph-done r0-tap">Готово ✓</span>`);
  }
  return '';
}

// ---- the left "stage" under the title (static part; dynamic parts are patched)
function stageHtml(s, rs, ctx, win, api) {
  if (s.id === 'join') {
    const qr = ctx.live ? '' : qrHtml(win, capUrlOf(win, ctx, api));
    const steps = stepsHtml(ctx.live
      ? ['Живой режим: <b>отвечаем вслух</b>', 'Телефоны не нужны — просто смотрим, <b>как это выглядит</b>']
      : ['Камера телефона — <b>на QR</b>', 'Нажмите <b>свою команду</b>', 'Дальше всё — <b>на экране</b>']);
    return `<div class="r0-join">${qr}${steps}</div>`;
  }
  if (s.id === 'choice') return `<div class="r0-quiz"><div class="r0-qrow"><h2 class="r0-q">${esc(SNOW.q)}</h2><div data-r></div></div><div class="r0-x" data-x></div></div>`;
  if (s.id === 'bet') {
    return `<div class="r0-coins">${[1, 2, 3].map((n) => `<span class="r0-coin">${n}</span>`).join('')}</div>
<p class="r0-cap">Угадали — <b>плюс</b> ставка, не угадали — <b>минус</b></p>`;
  }
  if (s.id === 'buzz') return `<div class="r0-ord" data-x>${WAIT_BUZZ}</div>`;
  if (s.id === 'bid') {
    return `<div class="r0-secs">${BID_OPTIONS.map((n) => `<span class="r0-sec">${n} с</span>`).join('')}<span class="r0-sec is-pass">Пас</span></div>
<p class="r0-cap">Ставки тайные. <b>Меньше всех</b> — слушает и отвечает</p>`;
  }
  if (s.id === 'dial') {
    const teams = ctx.teams || [];
    const nd = teams.map((t) => `<g class="r0-nd" data-team="${esc(t.id)}" style="--tc:${safeColor(t.color)}"><path d="M98 102L99.4 30Q100 26 100.6 30L102 102Z"/><circle cx="100" cy="28" r="4.5"/></g>`).join('');
    return `<div class="r0-dwrap"><div class="r0-dial"><svg viewBox="0 0 200 112" aria-hidden="true">${DIAL_DEFS}${DIAL_GEO}${nd}<circle cx="100" cy="102" r="8" class="r0-dl-hub"/></svg>
<div class="r0-ends"><span>◀ ${DIAL_LEFT}</span><span>${DIAL_RIGHT} ▶</span></div></div><div class="r0-dleg" data-x></div></div>`;
  }
  return '';
}

function choiceX(rs) {
  return optionsHtml(SNOW.options, { right: rs.doneAt != null ? SNOW.correct : null, cls: 'is-compact' });
}

const WAIT_BUZZ = '<div class="r0-wait">Кто нажмёт первым?<span class="r0-pulse"></span></div>';
function buzzRows(order, teams) {
  return order.map((x, k) => {
    const t = teams.find((y) => y.id === x.team) || { name: x.team, color: '#8892B0' };
    const gap = k === 0 ? 'первые!' : `+${(x.gap / 1000).toFixed(1).replace('.', ',')} с`;
    return `<div class="r0-or${k === 0 ? ' is-1' : ''}" style="--tc:${safeColor(t.color)}"><span class="r0-or-n">${k + 1}</span><span class="r0-or-t">${esc(t.name)}</span><span class="r0-or-g">${gap}</span></div>`;
  });
}

// idempotent: same order → nothing; the old order is a prefix of the new one → only the new rows are added
function paintBuzz(root, rs, teams) {
  const node = root.querySelector('[data-x]');
  if (!node) return;
  const order = pressOrder(rs);
  const sig = order.map((x) => x.team).join(',');
  const old = node.getAttribute('data-sig');
  if (old === sig) return;
  const rows = buzzRows(order, teams);
  const n = old ? old.split(',').length : 0;
  if (old && sig.startsWith(`${old},`) && node.querySelectorAll('.r0-or').length === n) node.insertAdjacentHTML('beforeend', rows.slice(n).join(''));
  else node.innerHTML = rows.length ? rows.join('') : WAIT_BUZZ;
  node.setAttribute('data-sig', sig);
}

function dialLegend(rs, teams) {
  return teams.map((t) => {
    const v = rs.needle[t.id];
    const ok = !!gotOf(rs, 'dial')[t.id];
    return `<div class="r0-dl${ok ? ' is-done' : v != null ? ' is-set' : ''}" style="--tc:${safeColor(t.color)}"><span class="rb-dot"></span><span class="r0-dl-t">${esc(t.name)}</span><b>${v == null ? '…' : v}</b><span class="r0-dl-ok">${ok ? '✓' : ''}</span></div>`;
  }).join('');
}

// chip value after the step (sealed bets / bids open when everyone is in; press place at once)
function chipVal(s, rs, team) {
  const g = gotOf(rs, s.id)[team];
  if (s.id === 'buzz') { const k = pressOrder(rs).findIndex((x) => x.team === team); return k >= 0 ? `${k + 1}-е` : ''; }
  if (!g || rs.doneAt == null) return '';
  if (s.id === 'bet') return String(g.v);
  if (s.id === 'bid') return g.v ? `${g.v} с` : 'пас';
  if (s.id === 'dial') return String(g.v);
  return '';
}

function chipsState(s, rs, ctx, present) {
  return (ctx.teams || []).map((t) => {
    const on = s.id === 'join' ? present.has(t.id) || !!gotOf(rs, 'join')[t.id] : !!gotOf(rs, s.id)[t.id];
    return [t.id, on ? 1 : 0, chipVal(s, rs, t.id)];
  });
}

function chipsHtml(s, ctx, state) {
  if (ctx.live) return '<div class="r0-live">Живой режим · телефоны не нужны — просто посмотрите, как это выглядит</div>';
  const teams = ctx.teams || [];
  return state.map(([tid, on, val]) => {
    const t = teams.find((x) => x.id === tid);
    return `<div class="rb-chip r0-chip${on ? ' is-on' : ''}" data-team="${esc(tid)}" style="--tc:${safeColor(t.color)}"><span class="rb-dot"></span><span class="rb-chip-name">${esc(t.name)}</span>${val ? `<b class="r0-val">${esc(val)}</b>` : ''}<span class="r0-ok" aria-hidden="true">${on ? '✓' : '…'}</span></div>`;
  }).join('');
}

function progressHtml(rs) {
  const items = rs.steps.map((sid, k) => {
    const cls = rs.phase === 'done' || k < rs.k ? ' is-done' : k === rs.k ? ' is-cur' : '';
    return `<li class="r0-pd${cls}"><i>${rs.phase === 'done' || k < rs.k ? '✓' : k + 1}</i><span>${esc(DEF[sid].label)}</span></li>`;
  }).join('<li class="r0-sep" aria-hidden="true"></li>');
  return `<ol class="r0-prog">${items}<li class="r0-sep" aria-hidden="true"></li><li class="r0-pd is-end${rs.phase === 'done' ? ' is-cur' : ''}"><i>★</i><span>Готово</span></li></ol>`;
}

function stepScreen(s, rs, ctx, win, api) {
  const teams = ctx.teams || [];
  const tag = rs.k === 0 ? 'перед игрой' : `шаг ${rs.k + 1} из ${rs.steps.length}`;
  return `<div class="rb r0" data-step="${s.id}">
<header class="r0-top">${progressHtml(rs)}</header>
<main class="r0-body"><section class="r0-l">
<div class="r0-eyebrow"><span class="r0-flake">❄</span>Разминка капитанов · ${esc(tag)}<span class="r0-free">очки не считаются</span></div>
<h1 class="r0-title">${esc(s.title)}</h1>
<p class="r0-line">${esc(s.line)}</p>
<div class="r0-stage">${stageHtml(s, rs, ctx, win, api)}</div>
</section><div class="r0-r">${phoneHtml(s, teams)}</div></main>
<footer class="r0-foot"></footer></div>`;
}

function doneScreen(rs, ctx) {
  const teams = ctx.teams || [];
  const cols = rs.steps;
  const head = `<span class="r0-th"></span>${cols.map((sid) => `<span class="r0-th">${esc(DEF[sid].label)}</span>`).join('')}`;
  const rows = teams.map((t, k) => {
    const st = `--tc:${safeColor(t.color)};animation-delay:${k * 0.12}s`;
    const cells = cols.map((sid) => `<span class="r0-td${gotOf(rs, sid)[t.id] ? ' is-on' : ''}" style="${st}">${gotOf(rs, sid)[t.id] ? '✓' : '—'}</span>`).join('');
    return `<span class="r0-tn" style="${st}"><span class="rb-dot"></span>${esc(t.name)}</span>${cells}`;
  }).join('');
  const table = ctx.live || !teams.length ? '' : `<div class="r0-sum" style="grid-template-columns:auto repeat(${cols.length}, minmax(${px(120)}, 1fr))">${head}${rows}</div>`;
  return `<div class="rb r0 is-done"><canvas class="rb-confetti"></canvas>
<header class="r0-top">${progressHtml(rs)}</header>
<div class="rb-center"><div class="rb-eyebrow">Разминка капитанов</div><h1 class="rb-title">Готово!</h1><div class="rb-orn">✦</div><p class="rb-sub">Все готовы — начинаем!</p>${table}</div>
<div class="rb-hint">Очки не считались · Пробел — первый раунд «Угадай мелодию»</div></div>`;
}

export function render(el, rs, ctx = {}, api = {}) {
  if (!el || !rs) return;
  const doc = el.ownerDocument;
  const win = doc.defaultView;
  ensureStyle(doc);
  if (!doc.getElementById('r0-style')) {
    const st = doc.createElement('style');
    st.id = 'r0-style';
    st.textContent = CSS;
    (doc.head || doc.documentElement).appendChild(st);
  }
  const teams = ctx.teams || [];
  const tsig = teamsSig(teams);
  const live = ctx.live ? 1 : 0;
  if (rs.phase === 'done') {
    const root = mount(el, `r0|done|${live}|${tsig}|${JSON.stringify(rs.got)}`, doneScreen(rs, ctx));
    if (root && !live) { const cv = root.querySelector('.rb-confetti'); if (cv) confetti(cv, teams.map((t) => safeColor(t.color)).concat(['#F2C14E', '#FFFFFF']), 5000); }
    return;
  }
  const s = stepOf(rs);
  if (!s) return;
  mount(el, `r0|${s.id}|${rs.openedAt}|${live}|${tsig}`, stepScreen(s, rs, ctx, win, api));
  const root = el.firstElementChild;
  const now = api && typeof api.now === 'function' ? api.now() : nowOf(ctx);
  const present = s.id === 'join' && !live ? presentTeams(devicesOf(win, ctx), teams, now) : new Set();
  const chips = chipsState(s, rs, ctx, present);
  patch(root, '.r0-foot', JSON.stringify([live, chips]), chipsHtml(s, ctx, chips));
  root.querySelector('.r0-foot').classList.toggle('is-4', teams.length >= 4);
  if (s.id === 'choice') {
    patch(root, '[data-x]', String(rs.doneAt != null), choiceX(rs));
    patch(root, '[data-r]', String(rs.doneAt != null), rs.doneAt != null ? `<div class="r0-reveal">${esc(SNOW.reveal)}</div>` : '');
  }
  if (s.id === 'buzz') paintBuzz(root, rs, teams);
  if (s.id === 'dial') {
    patch(root, '[data-x]', JSON.stringify([rs.needle, Object.keys(gotOf(rs, 'dial'))]), dialLegend(rs, teams));
    root.querySelectorAll('.r0-nd').forEach((n) => {
      const tid = n.getAttribute('data-team');
      const v = rs.needle[tid];
      n.classList.toggle('is-set', v != null);
      n.classList.toggle('is-done', !!gotOf(rs, 'dial')[tid]);
      const tr = needleRot(v == null ? 50 : v);
      if (n.style.transform !== tr) n.style.transform = tr;
    });
  }
  root.classList.toggle('is-all', !live && rs.doneAt != null);   // every captain did it: the step pill turns green
}

const CSS = `
.r0{gap:${px(22)};padding-top:${px(30)}}
.r0-top{flex:none;display:flex;align-items:center;justify-content:center;min-height:${px(64)}}
.r0-flake{color:var(--gold);letter-spacing:0;font-size:${px(36)}}
.r0-prog{list-style:none;margin:0;padding:0;display:flex;align-items:center;gap:${px(8)}}
.r0-pd{display:flex;align-items:center;gap:${px(10)};padding:${px(6)} ${px(20)} ${px(6)} ${px(6)};border-radius:999px;font-size:${px(28)};font-weight:700;color:var(--mute);white-space:nowrap;opacity:.6}
.r0-pd i{font-style:normal;flex:none;width:${px(40)};height:${px(40)};border-radius:50%;display:grid;place-items:center;border:${px(2)} solid rgba(255,255,255,.3);font-size:${px(22)};font-weight:800}
.r0-sep{width:${px(34)};height:${px(2)};background:rgba(255,255,255,.22)}
.r0-pd.is-done{opacity:1;color:var(--ink)}
.r0-pd.is-done i{background:#2E9E4F;border-color:#2E9E4F;color:#fff}
.r0-pd.is-cur{opacity:1;color:var(--deep);background:var(--gold)}
.r0-pd.is-cur i{background:var(--deep);border-color:var(--deep);color:var(--gold)}
.r0-body{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) ${px(420)};gap:${px(60)};align-items:center}
.r0-l{min-width:0;height:100%;display:flex;flex-direction:column;justify-content:center;gap:${px(18)}}
.r0-eyebrow{display:flex;align-items:center;gap:${px(18)};font-size:${px(30)};letter-spacing:.16em;text-transform:uppercase;color:var(--gold);font-weight:700}
.r0-free{letter-spacing:.02em;text-transform:none;font-size:${px(28)};color:var(--mute);border:${px(2)} dashed rgba(198,204,221,.55);border-radius:999px;padding:${px(4)} ${px(20)}}
.r0-title{margin:0;font-size:${px(96)};white-space:nowrap;font-weight:800;line-height:1;letter-spacing:-.015em}
.r0-line{margin:0;font-size:${px(44)};font-weight:600;color:var(--ink);text-wrap:balance;max-width:${px(1300)}}
.r0-stage{min-height:0;display:flex;flex-direction:column;justify-content:center;gap:${px(16)};margin-top:${px(6)}}
.r0-foot{flex:none;display:flex;justify-content:center;align-items:center;flex-wrap:nowrap;gap:${px(18)};min-height:${px(84)}}
.r0-chip{gap:${px(14)};padding-right:${px(14)};min-width:0;flex:0 1 auto}
.r0-chip .rb-chip-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.r0-foot.is-4 .r0-chip{font-size:${px(34)};padding-left:${px(18)}}
.r0-foot.is-4 .r0-val{font-size:${px(34)}}
.r0-val{font-size:${px(40)};font-weight:900;color:#fff;background:rgba(0,0,0,.28);border-radius:${px(12)};padding:0 ${px(14)}}
.r0-ok{flex:none;width:${px(46)};height:${px(46)};border-radius:50%;display:grid;place-items:center;font-size:${px(30)};font-weight:900;color:var(--mute)}
.r0-chip.is-on .r0-ok{background:#2E9E4F;color:#fff;box-shadow:0 0 0 ${px(3)} rgba(255,255,255,.85)}
.r0-live{font-size:${px(36)};font-weight:700;color:var(--gold);padding:${px(12)} ${px(28)};border:${px(2)} dashed var(--hair);border-radius:${px(20)}}
.r0-r{display:flex;align-items:center;justify-content:center;height:100%}
.r0 .rb-phone{width:${px(360)};height:${px(630)};padding-top:${px(54)}}
.r0 .rb-phone.is-bet{height:${px(600)}}
.r0-ph .rb-ph-head{font-size:${px(30)}}
.r0-tap{position:relative}
.r0-tap::after{content:"";position:absolute;left:50%;top:50%;width:${px(70)};height:${px(70)};margin:${px(-35)} 0 0 ${px(-35)};border-radius:50%;background:rgba(255,255,255,.55);box-shadow:0 0 0 ${px(4)} rgba(255,255,255,.8);animation:rb-tap 2.2s ease-out infinite;pointer-events:none}
.r0-ph-cam{align-self:center;font-size:${px(24)};font-weight:700;color:var(--gold);border:${px(2)} solid var(--hair);border-radius:999px;padding:${px(4)} ${px(18)}}
.r0-ph-teams{display:flex;flex-direction:column;gap:${px(14)};margin-top:${px(8)};min-width:0;max-width:100%}
.r0-ph-teams .r0-ph-team{padding:${px(12)} ${px(14)};font-size:${px(28)};min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.r0-ph-team{--tc:#888;display:block;padding:${px(20)} ${px(16)};border-radius:${px(20)};background:color-mix(in oklab,var(--tc) 30%,#0B1024);border:${px(3)} solid var(--tc);text-align:center;font-size:${px(32)};font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.r0-ph-k{align-self:center;white-space:nowrap;font-size:${px(26)};font-weight:800;text-align:center;color:#0B1024;background:#FF8A5B;border-radius:999px;padding:${px(6)} ${px(26)}}
.r0-ph-buzz{align-self:center;width:${px(270)};height:${px(270)};border-radius:50%;display:grid;place-items:center;font-size:${px(52)};font-weight:900;color:#fff;letter-spacing:.02em;
background:radial-gradient(circle at 35% 30%,#FF6B7F,#E21B3C 55%,#A50F28);box-shadow:0 ${px(12)} 0 #7A0A1D,0 ${px(24)} ${px(60)} rgba(226,27,60,.5),inset 0 ${px(-8)} ${px(20)} rgba(0,0,0,.25)}
.r0-ph-q{font-size:${px(30)};font-weight:800;text-align:center;line-height:1.1}
.r0-ph-secs{display:grid;grid-template-columns:1fr 1fr;gap:${px(14)};margin-top:${px(8)}}
.r0-ph-sec{height:${px(100)};border-radius:${px(20)};background:#1D2650;border:${px(3)} solid var(--gold);display:grid;place-items:center;font-size:${px(44)};font-weight:800}
.r0-ph-pass{display:grid;place-items:center;height:${px(70)};border-radius:${px(18)};border:${px(3)} solid rgba(198,204,221,.5);color:var(--mute);font-size:${px(32)};font-weight:800}
.r0-ph-dial svg{display:block;width:100%;height:auto}
.r0-ph-nd{transform-origin:100px 102px;animation:r0-swing 3.2s ease-in-out infinite}
.r0-ph-nd path{fill:#F7F3EA}
.r0-ph-ends{display:flex;justify-content:space-between;font-size:${px(24)};font-weight:700;color:var(--mute)}
.r0-ph-done{display:grid;place-items:center;height:${px(84)};border-radius:${px(22)};background:var(--gold);color:var(--deep);font-size:${px(36)};font-weight:900}
.r0-dl-face{fill:#121A3A}
.r0-dl-ticks line{stroke:rgba(247,243,234,.4);stroke-width:1.2}
.r0-dl-ticks line.big{stroke:rgba(247,243,234,.8);stroke-width:2}
.r0-dl-hub{fill:#F2C14E}
.r0-join{display:flex;align-items:center;gap:${px(44)}}
.r0-qr{flex:none;width:${px(280)};height:${px(280)};padding:${px(18)};background:#fff;border-radius:${px(26)};box-shadow:0 0 0 ${px(4)} var(--gold),0 0 ${px(60)} rgba(242,193,78,.35)}
.r0-qr svg{display:block;width:100%;height:100%}
.r0-quiz{display:flex;flex-direction:column;gap:${px(16)}}
.r0-q{margin:0;font-size:${px(56)};font-weight:800;line-height:1.1}
.r0 .rb-opts.is-compact .rb-opt{min-height:${px(96)};font-size:${px(42)}}
.r0 .rb-opts.is-compact .rb-badge{width:${px(70)};height:${px(70)}}
.r0-x{display:flex;flex-direction:column;gap:${px(16)}}
.r0-reveal{font-size:${px(46)};font-weight:800;color:var(--deep);background:linear-gradient(180deg,#FFF3CF,#F2C14E);border-radius:${px(22)};padding:${px(8)} ${px(34)};animation:rb-pop .55s ease-out}
.r0-coins{display:flex;gap:${px(26)}}
.r0-coin{width:${px(150)};height:${px(150)};border-radius:50%;display:grid;place-items:center;font-size:${px(84)};font-weight:900;color:var(--deep);
background:radial-gradient(circle at 35% 30%,#FFF3CF,#F2C14E 55%,#C98A1B);box-shadow:0 ${px(8)} 0 #8A5E12,0 ${px(20)} ${px(50)} rgba(242,193,78,.3)}
.r0-coin:nth-child(2){transform:translateY(${px(-14)})}
.r0-cap{margin:0;font-size:${px(40)};font-weight:600;color:var(--mute);max-width:${px(1150)}}
.r0-cap b{color:var(--gold)}
.r0-secs{display:flex;gap:${px(20)};flex-wrap:wrap}
.r0-sec{min-width:${px(150)};height:${px(120)};padding:0 ${px(24)};border-radius:${px(26)};border:${px(4)} solid var(--gold);background:#1D2650;display:grid;place-items:center;font-size:${px(56)};font-weight:900}
.r0-sec.is-pass{border-color:rgba(198,204,221,.5);color:var(--mute);background:transparent}
.r0-ord{display:flex;flex-direction:column;gap:${px(12)};min-height:${px(240)};justify-content:center}
.r0-wait{display:flex;align-items:center;gap:${px(24)};font-size:${px(52)};font-weight:800;color:var(--mute)}
.r0-pulse{width:${px(30)};height:${px(30)};border-radius:50%;background:#E21B3C;animation:r0-blink 1s ease-in-out infinite}
.r0-or{--tc:#888;display:grid;grid-template-columns:${px(84)} minmax(0,1fr) auto;align-items:center;gap:${px(22)};max-width:${px(1000)};min-height:${px(80)};padding:${px(8)} ${px(34)} ${px(8)} ${px(14)};border-radius:${px(24)};
background:color-mix(in oklab,var(--tc) 22%,var(--deep));border-left:${px(12)} solid var(--tc);font-size:${px(48)};font-weight:800;animation:rb-rise .45s both}
.r0-or-n{width:${px(70)};height:${px(70)};border-radius:50%;display:grid;place-items:center;background:rgba(255,255,255,.1);font-size:${px(40)}}
.r0-or-t{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.r0-or-g{color:var(--mute);font-size:${px(42)};font-variant-numeric:tabular-nums}
.r0-or.is-1{min-height:${px(104)};font-size:${px(56)};box-shadow:0 0 0 ${px(4)} var(--gold),0 0 ${px(60)} rgba(242,193,78,.35)}
.r0-or.is-1 .r0-or-n{background:var(--gold);color:var(--deep)}
.r0-or.is-1 .r0-or-g{color:var(--gold);font-weight:900}
.r0-dwrap{display:flex;align-items:center;gap:${px(56)}}
.r0-dleg{display:flex;flex-direction:column;gap:${px(14)};min-width:0}
.r0-dl{--tc:#888;display:grid;grid-template-columns:auto minmax(0,1fr) ${px(90)} ${px(40)};align-items:center;gap:${px(16)};min-width:${px(400)};padding:${px(10)} ${px(22)};border-radius:${px(18)};background:rgba(255,255,255,.04);border-left:${px(8)} solid color-mix(in oklab,var(--tc) 55%,transparent);font-size:${px(38)};font-weight:700;color:var(--mute)}
.r0-dl-t{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.r0-dl b{text-align:right;font-size:${px(44)};font-variant-numeric:tabular-nums}
.r0-dl.is-set{color:var(--ink)}
.r0-dl.is-done{color:var(--ink);background:color-mix(in oklab,var(--tc) 24%,var(--deep));border-left-color:var(--tc)}
.r0-dl-ok{color:#7BE495;font-weight:900}
.r0-dial{flex:none;width:${px(600)};display:flex;flex-direction:column;gap:${px(8)}}
.r0-dial svg{display:block;width:100%;height:auto;overflow:visible}
.r0-ends{display:flex;justify-content:space-between;font-size:${px(34)};font-weight:700;color:var(--mute)}
.r0-nd{transform-origin:100px 102px;transition:transform .25s ease-out,opacity .25s;opacity:0}
.r0-nd path{fill:var(--tc)}
.r0-nd circle{fill:var(--tc);stroke:#fff;stroke-width:1.4}
.r0-nd.is-set{opacity:.6}
.r0-nd.is-done{opacity:1}
.r0.is-all .r0-pd.is-cur{background:#2E9E4F;color:#fff;animation:rb-pop .45s ease-out}
.r0.is-all .r0-pd.is-cur i{background:#fff;border-color:#fff;color:#2E9E4F}
.r0-qrow{display:flex;align-items:center;gap:${px(30)};flex-wrap:wrap}
.r0.is-done .rb-center{gap:${px(26)}}
.r0-sum{display:grid;gap:${px(10)} ${px(14)};align-items:center;margin-top:${px(10)};font-size:${px(36)};font-weight:700}
.r0-th{font-size:${px(26)};color:var(--mute);font-weight:700;text-align:center;letter-spacing:.04em;padding:0 ${px(8)}}
.r0-tn{--tc:#888;display:flex;align-items:center;gap:${px(16)};padding:${px(10)} ${px(30)} ${px(10)} ${px(20)};border-radius:${px(18)};background:color-mix(in oklab,var(--tc) 20%,var(--deep));border-left:${px(10)} solid var(--tc);text-align:left;white-space:nowrap;font-size:${px(40)};animation:rb-rise .5s both}
.r0-td{--tc:#888;justify-self:center;width:${px(64)};height:${px(64)};border-radius:50%;display:grid;place-items:center;color:rgba(198,204,221,.45);font-size:${px(34)};font-weight:900;animation:rb-rise .5s both}
.r0-td.is-on{background:var(--tc);color:#fff;box-shadow:0 0 ${px(24)} color-mix(in oklab,var(--tc) 60%,transparent)}
@keyframes r0-swing{0%,100%{transform:rotate(-38deg)}50%{transform:rotate(34deg)}}
@keyframes r0-blink{0%,100%{opacity:.25;transform:scale(.8)}50%{opacity:1;transform:scale(1)}}
`;
