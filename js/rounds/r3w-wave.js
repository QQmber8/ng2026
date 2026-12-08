// Round 3, candidate D — «Длина волны» (mechanic of the board game Wavelength), ≈ 10 min, 2 turns per team.
// Turn of team T: the host's remote shows where the target sector hides on a half-dial between two ends of a
// spectrum («Холодное ↔ Горячее»); the host shows it to one player of T, who says ONE clue aloud (phase clue).
// T's captain moves the needle on the phone (PhoneView 'dial', live preview on the TV, «Готово» locks, 45 s);
// then the other teams guess on their phones: is the sector left or right of the needle (choice, 2 options,
// 10 s). Reveal: T gets 4 / 3 / 2 / 0 by zone, every other team +1 for the right side.
// Phases: intro -> practice turn (k = -1, not counted) -> [clue -> dial -> guess -> reveal] × turns -> done.
// Live mode: the host moves the needle with ← →, Space/Enter locks it; keys 1–4 set a team's side.
// The target never reaches the TV or a captain's PhoneView before the reveal. publicHost carries it only while
// the host shows it (clue, dial) and on the reveal — publicHost goes to every phone, like the croc word.
// Pure part (init/reduce/done/publicPhone/phoneFor/publicHost/answered/tvView) runs in Node; render() needs a DOM.
import { esc, safeColor, ringHtml, mount, patch, startTicker, teamsSig, ensureStyle, shapeSvg, OPT } from './ui-b.js';

export const id = 'r3w';
export const title = 'Длина волны';
export const usesPhones = true;
// Digits are claimed here (like r3k): 1–4 = that team's side in the guess phase; Shift+1–4 stays the shell's −1.
export const keys = {
  ' ': 'r3w/next', 'Enter': 'r3w/next',
  'ArrowLeft': 'r3w/left', 'ArrowRight': 'r3w/right',
  '1': 'r3w/side1', '2': 'r3w/side2', '3': 'r3w/side3', '4': 'r3w/side4',
};

export const CLUE_MS = 40000;        // «Подсказка вслух!»: then the dial opens by itself
export const DIAL_MS = 45000;        // captain moves the needle; locked where it is when time is up
export const GUESS_MS = 10000;       // other teams: left or right (phone mode; live mode has no timer)
export const STEP_GUARD_MS = 700;    // a second step this soon after the previous one is a double press
export const TURNS_PER_TEAM = 2;
export const ZONES = [[3, 4], [9, 3], [15, 2]]; // |needle − target| <= d -> points (dial is 0..100)
export const SIDE_PTS = 1;
export const KEY_STEP = 3;           // ← → on the laptop
export const TARGET_MIN = 10;
export const TARGET_MAX = 90;
export const START = 50;             // needle position when a turn opens
export const MAX_LABEL = 40;
export const LEFT = 0;               // choice A ▲
export const RIGHT = 1;              // choice B ◆
const DEFAULT_PRACTICE = { left: 'Маленькое', right: 'Большое', clue: 'кот', target: 22 };
const TURN_PHASES = new Set(['clue', 'dial', 'guess', 'reveal']);

const same = (rs) => ({ rs, score: [] });
const isStr = (s) => typeof s === 'string' && s.trim() !== '';
const clampV = (n) => Math.max(0, Math.min(100, Math.round(n)));

// ---- seeded shuffle (mulberry32 + Fisher–Yates), deterministic for a seed
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function shuffled(n, seed) {
  const a = Array.from({ length: n }, (_, i) => i);
  const r = rng(seed);
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

function cleanSpec(s, k) {
  if (!s || typeof s !== 'object' || !isStr(s.left) || !isStr(s.right)) return null;
  const left = s.left.trim();
  const right = s.right.trim();
  if (left.length > MAX_LABEL || right.length > MAX_LABEL || left === right) return null;
  return { id: isStr(s.id) ? s.id.trim() : `s${k + 1}`, left, right };
}

// seed: optional (tests); else content.seed; else random — the state is saved, so a reload keeps the order.
export function init(content, seed) {
  const raw = content && Array.isArray(content.spectrums) ? content.spectrums : [];
  const seen = new Set();
  const specs = [];
  let bad = 0;
  for (const s of raw) {
    const c = cleanSpec(s, specs.length);
    if (!c || seen.has(c.id)) { bad++; continue; }
    seen.add(c.id);
    specs.push(c);
  }
  const p = content && content.practice;
  const pc = cleanSpec(p, 0);
  const practice = pc && isStr(p.clue) && Number.isInteger(p.target) && p.target >= TARGET_MIN && p.target <= TARGET_MAX
    ? { left: pc.left, right: pc.right, clue: p.clue.trim(), target: p.target } : { ...DEFAULT_PRACTICE };
  const s0 = Number.isFinite(seed) ? seed : content && Number.isFinite(content.seed) ? content.seed : Math.floor(Math.random() * 4294967296);
  const s = s0 >>> 0;
  const r = rng(s ^ 0x5BD1E995);
  return {
    v: 1, phase: specs.length ? 'intro' : 'empty', seed: s, specs, bad, practice,
    deck: shuffled(specs.length, s),
    targets: specs.map(() => TARGET_MIN + Math.floor(r() * (TARGET_MAX - TARGET_MIN + 1))),
    plan: [], k: -1, at: 0, deadline: 0, needle: START, sides: {}, mode: 'phones', res: null, pts: {}, hist: [],
  };
}

// Turn k (-1 = practice): team, spectrum, target.
export function turnOf(rs, k = rs.k) {
  if (k < 0) {
    const p = rs.practice;
    return { k, id: 'practice', team: rs.plan[0] ?? null, left: p.left, right: p.right, target: p.target, clue: p.clue, practice: true };
  }
  const n = rs.deck.length;
  const sp = rs.specs[rs.deck[k % n]];
  return { k, id: sp.id, team: rs.plan[k] ?? null, left: sp.left, right: sp.right, target: rs.targets[k % n], clue: null, practice: false };
}

// Question ids for the phones: new per round start (seed) and per turn, so a reset never reuses an old answer.
export const qidOf = (rs) => `w${(rs.seed % 46656).toString(36)}-${rs.k < 0 ? 'p' : rs.k}`;
export const sideQid = (rs) => `${qidOf(rs)}s`;

export function zonePoints(needle, target) {
  const d = Math.abs(needle - target);
  for (const [w, p] of ZONES) if (d <= w) return p;
  return 0;
}

// Where the sector is, seen from the needle: LEFT / RIGHT, or null when the needle is exactly on its centre.
export function sideOf(needle, target) {
  return target < needle ? LEFT : target > needle ? RIGHT : null;
}

function recent(ctx, t, ms) {
  const d = ctx.now - t;
  return d >= 0 && d < ms;
}

function hasTeam(ctx, team) {
  return typeof team === 'string' && (ctx.teams || []).some((t) => t.id === team);
}

const activeTeam = (rs) => (TURN_PHASES.has(rs.phase) ? turnOf(rs).team : null);
const others = (rs, ctx) => {
  const t = activeTeam(rs);
  return (ctx.teams || []).map((x) => x.id).filter((x) => x !== t);
};

function openTurn(rs, k, ctx) {
  return { ...rs, phase: 'clue', k, at: ctx.now, deadline: ctx.now + CLUE_MS, needle: START, sides: {}, res: null, mode: ctx.live ? 'live' : 'phones' };
}

function openDial(rs, ctx) {
  return { ...rs, phase: 'dial', at: ctx.now, deadline: ctx.now + DIAL_MS, mode: ctx.live ? 'live' : 'phones' };
}

function reveal(rs, ctx) {
  const t = turnOf(rs);
  const zone = zonePoints(rs.needle, t.target);
  const side = sideOf(rs.needle, t.target);
  const pts = {};
  if (t.team) pts[t.team] = zone;
  for (const x of others(rs, ctx)) pts[x] = side != null && rs.sides[x] === side ? SIDE_PTS : 0;
  const nrs = { ...rs, phase: 'reveal', at: ctx.now, deadline: 0, res: { target: t.target, needle: rs.needle, zone, side, pts } };
  if (t.practice) return same(nrs);
  const score = Object.keys(pts).filter((x) => pts[x] > 0)
    .map((x) => ({ team: x, pts: pts[x], note: `${t.id} ${x === t.team ? 'сектор' : 'сторона'}` }));
  const tally = { ...rs.pts };
  for (const e of score) tally[e.team] = (tally[e.team] || 0) + e.pts;
  return { rs: { ...nrs, pts: tally, hist: [...rs.hist, { k: rs.k, team: t.team, zone }] }, score };
}

// Needle fixed (phone «Готово», Space, time up): other teams guess the side; nobody else -> reveal at once.
function lock(rs, ctx, value) {
  const mode = ctx.live ? 'live' : 'phones';
  const nrs = {
    ...rs, needle: value == null ? rs.needle : clampV(value), phase: 'guess', at: ctx.now,
    deadline: mode === 'live' ? 0 : ctx.now + GUESS_MS, mode, sides: {},
  };
  return others(nrs, ctx).length ? same(nrs) : reveal(nrs, ctx);
}

function next(rs, ctx) {
  if (rs.phase === 'empty' || rs.phase === 'done' || recent(ctx, rs.at, STEP_GUARD_MS)) return same(rs);
  switch (rs.phase) {
    case 'intro': {
      const ids = (ctx.teams || []).map((t) => t.id);
      if (!ids.length) return same(rs);
      const plan = [];
      for (let r = 0; r < TURNS_PER_TEAM; r++) plan.push(...ids);
      return same(openTurn({ ...rs, plan }, -1, ctx));
    }
    case 'clue': return same(openDial(rs, ctx));
    case 'dial': return lock(rs, ctx, null);
    case 'guess': return reveal(rs, ctx);
    case 'reveal':
      return same(rs.k + 1 < rs.plan.length ? openTurn(rs, rs.k + 1, ctx) : { ...rs, phase: 'done', at: ctx.now, deadline: 0 });
    default: return same(rs);
  }
}

function tick(rs, ctx) {
  if (!rs.deadline || ctx.now < rs.deadline) return same(rs);
  if (rs.phase === 'clue') return same(openDial(rs, ctx));
  if (rs.phase === 'dial') return lock(rs, ctx, null);
  if (rs.phase === 'guess' && rs.mode === 'phones') return reveal(rs, ctx);
  return same(rs);
}

function move(rs, d) {
  if (rs.phase !== 'dial' || !Number.isFinite(d)) return same(rs);
  const needle = clampV(rs.needle + Math.max(-50, Math.min(50, d)));
  return needle === rs.needle ? same(rs) : same({ ...rs, needle });
}

// Host sets a team's side (keys 1–4 cycle — → ◀ → ▶ → —; remote sends an explicit value, null clears).
function setSide(rs, team, value, ctx) {
  if (rs.phase !== 'guess' || !hasTeam(ctx, team) || team === activeTeam(rs)) return same(rs);
  const cur = rs.sides[team] ?? null;
  const v = value === LEFT || value === RIGHT ? value : null;
  if (v === cur) return same(rs);
  const sides = { ...rs.sides };
  if (v == null) delete sides[team]; else sides[team] = v;
  return same({ ...rs, sides });
}

function cycleSide(rs, n, ctx) {
  const t = (ctx.teams || [])[n - 1];
  if (!t) return same(rs);
  const cur = rs.sides[t.id] ?? null;
  return setSide(rs, t.id, cur == null ? LEFT : cur === LEFT ? RIGHT : null, ctx);
}

const numOf = (v) => {
  const n = typeof v === 'string' ? Number(v.replace(',', '.')) : v;
  return typeof n === 'number' && Number.isFinite(n) ? clampV(n) : null;
};

// Captains: dial (kind 'number', {qid, value, live:true} while dragging, {qid, value} = «Готово»)
// and side (kind 'answer', {qid, value: 0 left | 1 right}; first answer counts).
function phone(rs, a, ctx) {
  const p = a.payload && typeof a.payload === 'object' ? a.payload : {};
  const t = activeTeam(rs);
  if (rs.phase === 'dial' && a.kind === 'number' && a.team === t && p.qid === qidOf(rs)) {
    const n = numOf(p.value ?? p.number);
    if (n == null) return same(rs);
    if (p.live) return n === rs.needle ? same(rs) : same({ ...rs, needle: n });
    return lock(rs, ctx, n);
  }
  if (rs.phase === 'guess' && rs.mode === 'phones' && a.kind === 'answer' && p.qid === sideQid(rs) && hasTeam(ctx, a.team) && a.team !== t) {
    const v = p.value ?? p.choice;
    if (rs.sides[a.team] != null || (v !== LEFT && v !== RIGHT)) return same(rs);
    const nrs = { ...rs, sides: { ...rs.sides, [a.team]: v } };
    return others(nrs, ctx).every((x) => nrs.sides[x] != null) ? reveal(nrs, ctx) : same(nrs);
  }
  return same(rs);
}

export function reduce(rs, action, ctx = {}) {
  if (!rs || !action || typeof action.type !== 'string') return same(rs);
  const c = { ...ctx, now: Number(ctx && ctx.now) || 0 };
  const verb = action.type.slice(action.type.indexOf('/') + 1);
  if (verb === 'next') return next(rs, c);
  if (verb === 'tick') return tick(rs, c);
  if (verb === 'phone') return phone(rs, action, c);
  if (verb === 'left') return move(rs, -KEY_STEP);
  if (verb === 'right') return move(rs, KEY_STEP);
  if (verb === 'move') return move(rs, Number(action.d));
  if (verb === 'side') return setSide(rs, action.team, action.value, c);
  const m = /^side([1-4])$/.exec(verb);
  if (m) return cycleSide(rs, Number(m[1]), c);
  return same(rs);
}

export function done(rs) {
  return !!rs && (rs.phase === 'done' || rs.phase === 'empty');
}

// Teams whose side is in (guess phase).
export function answered(rs) {
  return rs && rs.phase === 'guess' ? Object.keys(rs.sides).filter((x) => x !== activeTeam(rs)) : [];
}

// Points this round gave as the game score sees them (after Backspace too), like r2 / r3k.
export function roundPoints(rs, ctx = {}) {
  const src = ctx && ctx.srcScores;
  if (src && typeof src === 'object') return { ...(src.r3w || {}) };
  return { ...rs.pts };
}

const teamName = (ctx, tid) => { const t = (ctx.teams || []).find((x) => x.id === tid); return t ? t.name : 'команды'; };
const sideWord = (s) => (s === LEFT ? 'левее' : 'правее');
export const ZONE_TEXT = { 4: 'в яблочко!', 3: 'очень близко', 2: 'близко', 0: 'мимо' };

// Per-team phone view; team = null gives the generic view.
export function phoneFor(rs, ctx = {}, team = null) {
  if (!rs) return { view: 'wait', text: title };
  const now = Number(ctx && ctx.now) || 0;
  if (!TURN_PHASES.has(rs.phase)) {
    if (rs.phase === 'intro') return { view: 'wait', text: 'Длина волны — правила на экране. Сначала пробный ход, он не в счёт' };
    if (rs.phase === 'done') return { view: 'wait', text: 'Длина волны окончена — итоги на экране' };
    return { view: 'wait', text: title };
  }
  const t = turnOf(rs);
  const mine = !!team && team === t.team;
  const tn = `«${teamName(ctx, t.team)}»`;
  const pre = t.practice ? 'Пробный ход · ' : '';
  switch (rs.phase) {
    case 'clue':
      return { view: 'wait', text: mine
        ? `${pre}Ваш ход! Ведущий покажет одному из вас, где спрятан сектор. Он скажет одну подсказку вслух`
        : `${pre}Ход команды ${tn}. Слушайте подсказку — потом угадаете: левее или правее` };
    case 'dial':
      if (mine && !ctx.live) {
        return { view: 'dial', qid: qidOf(rs), msLeft: Math.max(0, rs.deadline - now), mine: null, left: t.left, right: t.right, value: rs.needle, practice: t.practice };
      }
      if (mine) return { view: 'wait', text: 'Живой режим: стрелку двигает ведущий — говорите ему, куда' };
      return { view: 'wait', text: `${pre}Команда ${tn} ставит стрелку. Следите за экраном: сектор левее или правее?` };
    case 'guess':
      if (mine) return { view: 'wait', text: 'Другие команды гадают: сектор левее или правее вашей стрелки?' };
      if (rs.mode === 'live') return { view: 'wait', text: 'Кричите ведущему: левее или правее?' };
      return {
        view: 'choice', qid: sideQid(rs), n: 2, msLeft: Math.max(0, rs.deadline - now), mine: team ? rs.sides[team] ?? null : null,
        labels: ['Левее', 'Правее'], hint: 'Сектор левее или правее стрелки?',
      };
    default: { // reveal
      const r = rs.res;
      const where = r.side == null ? 'стрелка ровно в центре' : `сектор ${sideWord(r.side)}`;
      if (mine) {
        if (t.practice) return { view: 'result', text: `Пробный ход: было бы ${r.zone ? `+${r.zone}` : '0'} — не в счёт`, tone: 'neutral' };
        return { view: 'result', text: `${r.zone ? `+${r.zone}` : '0'} · ${ZONE_TEXT[r.zone]}`, tone: r.zone ? 'good' : 'bad' };
      }
      if (!team) return { view: 'result', text: `Команда ${tn}: ${r.zone ? `+${r.zone}` : '0'} · ${ZONE_TEXT[r.zone]}`, tone: 'neutral' };
      const got = r.side != null && rs.sides[team] === r.side;
      if (t.practice) return { view: 'result', text: `Пробный ход: ${got ? 'угадали' : 'не угадали'} — ${where}. Не в счёт`, tone: 'neutral' };
      if (r.side == null) return { view: 'result', text: 'Стрелка ровно в центре — очко за сторону никому', tone: 'neutral' };
      if (got) return { view: 'result', text: `+${SIDE_PTS} · верно, ${where}`, tone: 'good' };
      return { view: 'result', text: `0 · ${rs.sides[team] == null ? 'нет ответа' : 'не угадали'}: ${where}`, tone: 'bad' };
    }
  }
}

export function publicPhone(rs, ctx = {}) {
  return phoneFor(rs, ctx, null);
}

// Host remote. Goes to every phone: the target only while the host shows it (clue, dial) and on the reveal.
export function publicHost(rs, ctx = {}) {
  if (!rs) return null;
  const turn = TURN_PHASES.has(rs.phase);
  const t = turn ? turnOf(rs) : null;
  const now = Number(ctx && ctx.now) || 0;
  const show = rs.phase === 'clue' || rs.phase === 'dial';
  const rev = rs.phase === 'reveal';
  return {
    round: 'r3w', view: 'wave', phase: rs.phase, practice: !!(t && t.practice),
    turn: rs.k + 1, turns: rs.plan.length, team: t ? t.team : null,
    left: t ? t.left : null, right: t ? t.right : null,
    target: t && (show || rev) ? t.target : null,
    clue: t && t.practice && show ? t.clue : null,
    needle: turn ? rs.needle : null,
    msLeft: turn && rs.deadline ? Math.max(0, rs.deadline - now) : null,
    mode: rs.mode, live: !!(ctx && ctx.live),
    sides: rs.phase === 'guess' || rev ? { ...rs.sides } : {},
    answered: answered(rs),
    res: rev ? { ...rs.res, pts: { ...rs.res.pts } } : null,
    marks: rev && !t.practice ? Object.keys(rs.res.pts).filter((x) => rs.res.pts[x] > 0) : [],
    tally: { ...rs.pts },
    zones: ZONES.map((z) => z.slice()),
  };
}

// What the TV may show. The target is here only on the reveal (inside res); render() draws only from this.
export function tvView(rs, ctx = {}) {
  const turn = TURN_PHASES.has(rs.phase);
  const t = turn ? turnOf(rs) : null;
  return {
    phase: rs.phase, practice: !!(t && t.practice), k: rs.k, turns: rs.plan.length, at: rs.at,
    team: t ? (ctx.teams || []).find((x) => x.id === t.team) || null : null,
    left: t ? t.left : null, right: t ? t.right : null,
    clue: t && t.practice ? t.clue : null,
    needle: turn ? rs.needle : null,
    deadline: rs.deadline,
    total: rs.phase === 'clue' ? CLUE_MS : rs.phase === 'dial' ? DIAL_MS : rs.phase === 'guess' ? GUESS_MS : 0,
    mode: rs.mode, live: !!ctx.live,
    sides: rs.phase === 'reveal' || (rs.phase === 'guess' && rs.mode === 'live') ? { ...rs.sides } : {},
    answered: answered(rs),
    res: rs.phase === 'reveal' ? { ...rs.res, pts: { ...rs.res.pts } } : null,
    bad: rs.bad, nSpecs: rs.specs.length,
  };
}

export function keyHints(rs) {
  const p = rs && rs.phase;
  if (p === 'clue') return ['Пробел — подсказка сказана'];
  if (p === 'dial') return ['← → — стрелка', 'Пробел — зафиксировать'];
  if (p === 'guess') return ['1–4 — команда: левее / правее', 'Пробел — открыть сектор'];
  if (p === 'reveal') return ['Пробел — следующий ход'];
  return ['Пробел — дальше'];
}

// ---------------------------------------------------------------- DOM

const U = 'var(--u)';
const px = (n) => `calc(${n} * ${U})`;
// Dial geometry (SVG user units): hub at (CX, CY), radius R; value 0 = left end, 100 = right end.
const CX = 500, CY = 500, R = 460, BAND = 34, VBH = 548;
const ang = (v) => Math.PI * (1 - v / 100);
const pt = (v, r) => [CX + r * Math.cos(ang(v)), CY - r * Math.sin(ang(v))];
const f1 = (n) => n.toFixed(1);
export const rot = (v) => `rotate(${f1(((v ?? START) - 50) * 1.8)}deg)`;
const Z = { 2: '#5B8DEF', 3: '#FF8A5B', 4: '#F2C14E' };

function slice(v1, v2, r) {
  const a = Math.max(0, Math.min(100, v1));
  const b = Math.max(0, Math.min(100, v2));
  if (b - a < 0.05) return '';
  const [x1, y1] = pt(a, r);
  const [x2, y2] = pt(b, r);
  return `M${CX} ${CY}L${f1(x1)} ${f1(y1)}A${r} ${r} 0 0 1 ${f1(x2)} ${f1(y2)}Z`;
}

const half = (r) => `M${CX - r} ${CY}A${r} ${r} 0 0 1 ${CX + r} ${CY}Z`;
const band = (r1, r2) => `M${CX - r2} ${CY}A${r2} ${r2} 0 0 1 ${CX + r2} ${CY}L${CX + r1} ${CY}A${r1} ${r1} 0 0 0 ${CX - r1} ${CY}Z`;

// The five slices 2-3-4-3-2 around the target, with their numbers.
function wedgeSvg(target, r) {
  const edges = [-ZONES[2][0], -ZONES[1][0], -ZONES[0][0], ZONES[0][0], ZONES[1][0], ZONES[2][0]];
  const pts = [2, 3, 4, 3, 2];
  let out = '';
  for (let i = 0; i < 5; i++) {
    const a = target + edges[i];
    const b = target + edges[i + 1];
    const d = slice(a, b, r);
    if (!d) continue;
    out += `<path d="${d}" fill="${Z[pts[i]]}" stroke="#0B1024" stroke-opacity=".55" stroke-width="3"/>`;
    const mid = (Math.max(0, a) + Math.min(100, b)) / 2;
    if (Math.min(100, b) - Math.max(0, a) >= 3.5) {
      const [x, y] = pt(mid, r - 64);
      out += `<text x="${f1(x)}" y="${f1(y)}" class="w-zn${pts[i] === 4 ? ' is-4' : ''}">${pts[i]}</text>`;
    }
  }
  return out;
}

function ticksSvg(r) {
  let out = '';
  for (let v = 0; v <= 100; v += 5) {
    const big = v % 25 === 0;
    const [x1, y1] = pt(v, r);
    const [x2, y2] = pt(v, r - (big ? 30 : 16));
    out += `<line x1="${f1(x1)}" y1="${f1(y1)}" x2="${f1(x2)}" y2="${f1(y2)}" class="w-tick${big ? ' is-big' : ''}"/>`;
  }
  return out;
}

// One dial. o = {uid, needle, color, target (reveal / demo only), sides (guess: tint halves), cover, needleOn}
export function dialSvg(o) {
  const u = o.uid || 'w';
  const inner = R - BAND;
  const tint = o.tint
    ? `<path d="${slice(0, o.needle, inner)}" fill="${OPT[0].color}" fill-opacity=".2"/><path d="${slice(o.needle, 100, inner)}" fill="${OPT[1].color}" fill-opacity=".22"/>`
    : '';
  const wedge = o.target != null
    ? `<g clip-path="url(#${u}-clip)"><g class="w-wedge">${wedgeSvg(o.target, inner)}</g>${o.cover ? `<path class="w-cover" d="${half(inner)}" fill="url(#${u}-face)"/>` : ''}</g>`
    : '';
  const needle = `<g class="w-needle${o.needleOn === false ? ' is-off' : ''}" style="transform:${rot(o.needle)}">
<path d="M${CX - 13} ${CY}L${CX - 3} ${CY - inner + 26}Q${CX} ${CY - inner + 14} ${CX + 3} ${CY - inner + 26}L${CX + 13} ${CY}Z" class="w-nd"/></g>`;
  return `<svg viewBox="0 0 1000 ${VBH}" aria-hidden="true" class="w-svg">
<defs>
<radialGradient id="${u}-face" cx="${CX}" cy="${CY}" r="${R}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#1E2B5E"/><stop offset=".75" stop-color="#121A3A"/><stop offset="1" stop-color="#0C1230"/></radialGradient>
<linearGradient id="${u}-band" x1="${CX - R}" y1="0" x2="${CX + R}" y2="0" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#3FC5F0"/><stop offset=".5" stop-color="#A48BFF"/><stop offset="1" stop-color="#FF6F7D"/></linearGradient>
<clipPath id="${u}-clip"><path d="${half(inner)}"/></clipPath>
</defs>
<path d="${half(R + 16)}" class="w-halo"/>
<path d="${half(inner)}" fill="url(#${u}-face)"/>
${tint}${wedge}
<g class="w-ticks">${ticksSvg(inner - 10)}</g>
<path d="${band(inner, R)}" fill="url(#${u}-band)"/>
<path d="${band(inner, R)}" class="w-band-edge"/>
${needle}
<circle cx="${CX}" cy="${CY}" r="40" class="w-hub" style="fill:${safeColor(o.color)}"/><circle cx="${CX}" cy="${CY}" r="13" class="w-hub-in"/>
<rect x="${CX - R - 24}" y="${CY + 2}" width="${2 * R + 48}" height="10" rx="5" class="w-base"/>
</svg>`;
}

const WCSS = `
.rb-w{--wl:#3FC5F0;--wr:#FF6F7D;--tc:#F2C14E}
.rb-w .w-team{justify-self:center;display:flex;align-items:center;gap:${px(18)};padding:${px(10)} ${px(36)} ${px(10)} ${px(20)};border-radius:999px;border:${px(4)} solid var(--tc);background:color-mix(in oklab,var(--tc) 26%,var(--deep));font-size:${px(48)};font-weight:800;white-space:nowrap;box-shadow:0 0 ${px(50)} color-mix(in oklab,var(--tc) 35%,transparent)}
.rb-w .w-team small{font-size:${px(34)};font-weight:700;color:var(--mute)}
.rb-w .w-main{flex:1;min-height:0;container-type:size;display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);align-items:end;gap:${px(28)}}
.rb-w .w-dial{position:relative;height:min(100cqh,${px(640)});aspect-ratio:1000/${VBH};max-width:${px(960)}}
.rb-w .w-svg{display:block;width:100%;height:100%;overflow:visible}
.rb-w .w-end{display:flex;flex-direction:column;gap:${px(16)};padding-bottom:${px(24)};font-size:${px(58)};font-weight:800;line-height:1.06;min-width:0}
.rb-w .w-end span:last-child{text-wrap:balance;overflow-wrap:anywhere}
.rb-w .w-end.is-l{align-items:flex-end;text-align:right;color:#A9E9FF}
.rb-w .w-end.is-r{align-items:flex-start;text-align:left;color:#FFC2C8}
.rb-w .w-end.is-m{font-size:${px(48)}}
.rb-w .w-end.is-s{font-size:${px(40)}}
.rb-w .w-arr{flex:none;display:grid;place-items:center;width:${px(70)};height:${px(70)};border-radius:50%;font-size:${px(34)};color:#0B1024}
.rb-w .is-l .w-arr{background:var(--wl);box-shadow:0 0 ${px(30)} color-mix(in oklab,var(--wl) 60%,transparent)}
.rb-w .is-r .w-arr{background:var(--wr);box-shadow:0 0 ${px(30)} color-mix(in oklab,var(--wr) 60%,transparent)}
.rb-w .w-halo{fill:none;stroke:var(--gold);stroke-opacity:.28;stroke-width:3}
.rb-w .w-band-edge{fill:none;stroke:#0B1024;stroke-opacity:.6;stroke-width:3}
.rb-w .w-tick{stroke:#fff;stroke-opacity:.22;stroke-width:3;stroke-linecap:round}
.rb-w .w-tick.is-big{stroke-opacity:.42;stroke-width:5}
.rb-w .w-base{fill:#0B1024;stroke:var(--gold);stroke-opacity:.3;stroke-width:2}
.rb-w .w-hub{stroke:#F7F3EA;stroke-width:7}
.rb-w .w-hub-in{fill:#0B1024}
.rb-w .w-needle{transform-box:view-box;transform-origin:${CX}px ${CY}px;transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .3s}
.rb-w .w-needle.is-off{opacity:0}
.rb-w .w-nd{fill:#F7F3EA;filter:drop-shadow(0 0 10px color-mix(in oklab,var(--tc) 80%,transparent)) drop-shadow(0 4px 6px rgba(0,0,0,.5))}
.rb-w .w-zn{font-size:46px;font-weight:800;fill:#fff;text-anchor:middle;dominant-baseline:central;paint-order:stroke;stroke:#0B1024;stroke-opacity:.35;stroke-width:4}
.rb-w .w-zn.is-4{fill:#0B1024;stroke:none}
.rb-w .w-wedge{transform-box:view-box;transform-origin:${CX}px ${CY}px}
.rb-w .w-cover{transform-box:view-box;transform-origin:${CX}px ${CY}px;animation:w-sweep 1.3s cubic-bezier(.6,0,.25,1) .25s both}
.rb-w .w-reveal .w-wedge{filter:drop-shadow(0 0 18px rgba(242,193,78,.45))}
.rb-w .w-over{position:absolute;inset:0;pointer-events:none}
.rb-w .w-bubble{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);display:flex;flex-direction:column;align-items:center;gap:${px(6)};padding:${px(24)} ${px(54)};border-radius:${px(40)};background:color-mix(in oklab,var(--tc) 22%,#0B1024);border:${px(4)} solid var(--tc);box-shadow:0 0 ${px(80)} color-mix(in oklab,var(--tc) 40%,transparent);white-space:nowrap;animation:w-breathe 2.4s ease-in-out infinite}
.rb-w .w-bubble::after{content:"";position:absolute;left:50%;bottom:${px(-26)};width:${px(44)};height:${px(44)};background:inherit;border-right:${px(4)} solid var(--tc);border-bottom:${px(4)} solid var(--tc);transform:translateX(-50%) rotate(45deg)}
.rb-w .w-bubble b{font-size:${px(76)};font-weight:800;line-height:1.05}
.rb-w .w-bubble small{font-size:${px(38)};font-weight:700;color:var(--mute)}
.rb-w .w-score{position:absolute;left:50%;top:${f1((CY / VBH) * 100)}%;transform:translate(-50%,-50%);display:flex;flex-direction:column;align-items:center;justify-content:center;width:${px(210)};height:${px(210)};border-radius:50%;background:var(--gold);color:#0B1024;box-shadow:0 0 0 ${px(8)} #0B1024,0 0 ${px(90)} rgba(242,193,78,.6);animation:w-pop .6s cubic-bezier(.2,1.4,.4,1) 1.45s both}
.rb-w .w-score b{font-size:${px(96)};font-weight:900;line-height:.95}
.rb-w .w-score small{font-size:${px(24)};font-weight:800;text-transform:uppercase;letter-spacing:.02em;text-align:center;line-height:1.05;max-width:76%}
.rb-w .w-score.is-0{background:#3A4160;color:#E7EAF3;box-shadow:0 0 0 ${px(8)} #0B1024}
.rb-w .w-score.is-3{background:${Z[3]}}
.rb-w .w-score.is-2{background:${Z[2]};color:#fff}
.rb-w .w-lock{position:absolute;left:50%;top:${f1((CY / VBH) * 100)}%;transform:translate(-50%,-50%);font-size:${px(40)};line-height:1}
.rb-w .w-foot{flex:none;display:flex;align-items:center;justify-content:center;gap:${px(22)};min-height:${px(104)};flex-wrap:nowrap}
.rb-w .w-say{font-size:${px(44)};font-weight:700;color:var(--mute);text-align:center;text-wrap:balance;max-width:${px(1600)}}
.rb-w .w-say b{color:var(--gold)}
.rb-w .w-say .rb-key{margin:0 ${px(4)};color:var(--ink)}
.rb-w .w-side{--c:#888;flex:none;display:flex;align-items:center;gap:${px(16)};padding:${px(12)} ${px(30)};border-radius:${px(22)};border:${px(4)} solid var(--c);background:color-mix(in oklab,var(--c) 30%,var(--deep));font-size:${px(46)};font-weight:800;letter-spacing:.04em}
.rb-w .w-side .rb-mini{width:${px(58)};height:${px(58)}}
.rb-w .w-side.is-right{box-shadow:0 0 0 ${px(5)} #fff,0 0 ${px(60)} color-mix(in oklab,var(--c) 70%,transparent);animation:rb-pop .5s ease-out 1.5s both}
.rb-w .w-side.is-dim{opacity:.35}
.rb-w .w-mid{flex:1;min-width:0;display:flex;flex-direction:column;align-items:center;gap:${px(10)}}
.rb-w .w-q{font-size:${px(40)};font-weight:700;color:var(--mute);text-align:center;text-wrap:balance;line-height:1.15}
.rb-w .w-q b{color:var(--gold)}
.rb-w .w-chips{display:flex;gap:${px(14)};justify-content:center;flex-wrap:wrap}
.rb-w .w-chip{--tc:#888;display:inline-flex;align-items:center;gap:${px(12)};padding:${px(6)} ${px(22)} ${px(6)} ${px(10)};border-radius:999px;border:${px(3)} dashed color-mix(in oklab,var(--tc) 60%,transparent);font-size:${px(36)};font-weight:700;color:var(--mute);white-space:nowrap}
.rb-w .w-chip.is-on{border-style:solid;border-color:var(--tc);background:color-mix(in oklab,var(--tc) 30%,var(--deep));color:var(--ink)}
.rb-w .w-chip .rb-key{width:${px(40)};min-width:${px(40)};height:${px(40)};font-size:${px(26)}}
.rb-w .w-chip .rb-mini{width:${px(40)};height:${px(40)}}
.rb-w .w-res{--tc:#888;flex:1 1 0;min-width:0;max-width:${px(560)};display:flex;align-items:center;gap:${px(16)};padding:${px(14)} ${px(26)};border-radius:${px(22)};background:rgba(255,255,255,.04);border:${px(3)} solid color-mix(in oklab,var(--tc) 45%,transparent);font-size:${px(38)};font-weight:700;color:var(--mute);white-space:nowrap;animation:rb-rise .5s both}
.rb-w .w-res.is-good{background:color-mix(in oklab,var(--tc) 30%,var(--deep));border-color:var(--tc);color:var(--ink)}
.rb-w .w-res .w-rn{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;color:var(--ink)}
.rb-w .w-res .w-rw{flex:none}
.rb-w .w-res .rb-dot,.rb-w .w-res .rb-mini,.rb-w .w-res .w-rp{flex:none}
.rb-w .w-foot.is-4 .w-res{font-size:${px(32)};padding:${px(12)} ${px(20)};gap:${px(12)}}
.rb-w .w-foot.is-4 .w-res .w-rp{font-size:${px(42)}}
.rb-w .w-res .w-rp{margin-left:auto;font-size:${px(48)};font-weight:800;color:var(--gold)}
.rb-w .w-res .w-rp.is-0{color:var(--mute)}
.rb-w .w-res .rb-mini{width:${px(44)};height:${px(44)}}
.rb-w .w-intro{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:${px(60)}}
.rb-w .w-intro .rb-title{font-size:${px(120)}}
.rb-w .w-col{display:flex;flex-direction:column;gap:${px(26)};min-width:0}
.rb-w .w-rule1{font-size:${px(48)};font-weight:600;line-height:1.22;color:var(--ink);text-wrap:balance;margin:0}
.rb-w .w-steps{display:flex;flex-direction:column;gap:${px(14)}}
.rb-w .w-step{display:flex;align-items:center;gap:${px(20)};font-size:${px(40)};font-weight:700;color:var(--mute)}
.rb-w .w-step b{color:var(--ink)}
.rb-w .w-step i{flex:none;display:grid;place-items:center;width:${px(60)};height:${px(60)};border-radius:50%;background:var(--gold);color:#0B1024;font-style:normal;font-weight:800}
.rb-w .w-zones{display:flex;gap:${px(14)};flex-wrap:wrap}
.rb-w .w-zone{--c:#888;display:inline-flex;align-items:center;gap:${px(12)};padding:${px(8)} ${px(24)} ${px(8)} ${px(10)};border-radius:999px;background:color-mix(in oklab,var(--c) 22%,var(--deep));border:${px(3)} solid var(--c);font-size:${px(36)};font-weight:700}
.rb-w .w-zone b{display:grid;place-items:center;width:${px(52)};height:${px(52)};border-radius:50%;background:var(--c);color:#0B1024;font-weight:900}
.rb-w .w-demo{display:flex;flex-direction:column;align-items:center;gap:${px(12)}}
.rb-w .w-demo .w-dial{height:${px(390)}}
.rb-w .w-demo-ends{display:flex;justify-content:space-between;width:100%;font-size:${px(40)};font-weight:800}
.rb-w .w-demo-ends span:first-child{color:#A9E9FF}
.rb-w .w-demo-ends span:last-child{color:#FFC2C8}
.rb-w .w-demo .w-bubble{left:71%;top:34%;padding:${px(12)} ${px(34)};animation:w-demo-bubble 7s ease-in-out infinite}
.rb-w .w-demo .w-bubble b{font-size:${px(60)}}
.rb-w .w-demo .w-bubble small{font-size:${px(28)}}
.rb-w .w-demo .w-needle{transition:none;animation:w-demo-needle 7s cubic-bezier(.45,0,.25,1) infinite}
.rb-w .w-demo .w-wedge{animation:w-demo-wedge 7s ease-out infinite}
.rb-w .w-demo .w-score{top:66%;width:${px(140)};height:${px(140)};animation:w-demo-score 7s ease-out infinite}
.rb-w .w-demo .w-score b{font-size:${px(66)}}
.rb-w .w-demo .w-score small{font-size:${px(20)}}
.rb-w .w-demo-cap{font-size:${px(32)};color:var(--mute);font-weight:700}
.rb-w .w-practice{display:inline-flex;align-items:center;gap:${px(12)};padding:${px(6)} ${px(22)};border-radius:999px;background:#FF8A5B;color:#0B1024;font-size:${px(34)};font-weight:800;letter-spacing:.02em}
@keyframes w-sweep{from{transform:rotate(0)}to{transform:rotate(180deg)}}
@keyframes w-pop{from{opacity:0;transform:translate(-50%,-50%) scale(.4)}to{opacity:1;transform:translate(-50%,-50%) scale(1)}}
@keyframes w-breathe{0%,100%{transform:translate(-50%,-50%) scale(1)}50%{transform:translate(-50%,-50%) scale(1.035)}}
@keyframes w-demo-needle{0%,14%{transform:rotate(0)}38%,90%{transform:rotate(-55.8deg)}100%{transform:rotate(0)}}
@keyframes w-demo-wedge{0%,44%{opacity:0;transform:scale(.2)}56%,90%{opacity:1;transform:scale(1)}100%{opacity:0;transform:scale(1)}}
@keyframes w-demo-score{0%,58%{opacity:0;transform:translate(-50%,-50%) scale(.5)}64%,90%{opacity:1;transform:translate(-50%,-50%) scale(1)}100%{opacity:0;transform:translate(-50%,-50%) scale(1)}}
@keyframes w-demo-bubble{0%,3%{opacity:0}9%,92%{opacity:1}100%{opacity:0}}
@media (prefers-reduced-motion:reduce){.rb-w .w-cover{animation-duration:.01s}.rb-w .w-bubble{animation:none;transform:translate(-50%,-50%)}}
`;

function ensureWStyle(doc) {
  if (!doc || doc.getElementById('r3w-style')) return;
  const st = doc.createElement('style');
  st.id = 'r3w-style';
  st.textContent = WCSS;
  (doc.head || doc.documentElement).appendChild(st);
}

const sizeCls = (s) => {
  const word = Math.max(...s.split(/\s+/).map((x) => x.length));
  return word > 10 || s.length > 22 ? ' is-s' : word > 8 || s.length > 13 ? ' is-m' : '';
};
const endHtml = (side, text) => `<div class="w-end is-${side}${sizeCls(text)}"><span class="w-arr">${side === 'l' ? '◀' : '▶'}</span><span>${esc(text)}</span></div>`;

function introHtml(v, teams) {
  const zones = [4, 3, 2].map((p) => `<span class="w-zone" style="--c:${Z[p]}"><b>${p}</b>${p === 4 ? 'в центр' : p === 3 ? 'рядом' : 'по краю'}</span>`).join('');
  const demo = dialSvg({ uid: 'wd', needle: 50, color: '#F2C14E', target: DEFAULT_PRACTICE.target });
  return `<div class="rb rb-w"><div class="w-intro">
<div class="w-col">
<div class="rb-eyebrow">По ${TURNS_PER_TEAM} хода на команду</div>
<h1 class="rb-title">Длина волны</h1>
<p class="w-rule1">Один игрок видит, где спрятан сектор, и говорит <b>одно слово</b>. Команда ставит стрелку туда же</p>
<div class="w-steps">
<div class="w-step"><i>1</i><span><b>Подсказка вслух</b> — слово или имя</span></div>
<div class="w-step"><i>2</i><span><b>Капитан крутит стрелку</b> на телефоне — обсуждаем вслух</span></div>
<div class="w-step"><i>3</i><span><b>Остальные:</b> сектор левее или правее стрелки? Угадали — +1</span></div>
</div>
<div class="w-zones">${zones}</div>
</div>
<div class="w-demo">
<div class="w-dial">${demo}<div class="w-over"><div class="w-bubble"><b>«кот»</b><small>подсказка</small></div><div class="w-score"><b>+4</b><small>в яблочко</small></div></div></div>
<div class="w-demo-ends"><span>◀ Маленькое</span><span>Большое ▶</span></div>
<div class="w-demo-cap">Пример: кот — скорее маленькое</div>
</div></div>
<div class="rb-hint">Пробел — пробный ход (не в счёт)${v.bad ? ` · пропущено ошибочных шкал: ${v.bad}` : ''}</div></div>`;
}

function topHtml(v, now) {
  const kick = v.practice
    ? '<div class="rb-kicker"><span class="w-practice">Пробный ход · не в счёт</span></div>'
    : `<div class="rb-kicker">Ход ${v.k + 1} <span class="rb-of">/ ${v.turns}</span></div>`;
  const team = v.team ? `<div class="w-team"><span class="rb-dot"></span><span>${esc(v.team.name)}</span></div>` : '<div></div>';
  const ring = v.deadline && v.total ? ringHtml(v.deadline, v.total, now) : '';
  return `<header class="rb-top is-3">${kick}${team}<div class="rb-end">${ring}</div></header>`;
}

function overHtml(v) {
  if (v.phase === 'clue') {
    return v.practice
      ? `<div class="w-bubble"><b>«${esc(v.clue)}»</b><small>пример подсказки — одно слово</small></div>`
      : '<div class="w-bubble"><b>Подсказка вслух!</b><small>одно слово или имя</small></div>';
  }
  if (v.phase === 'guess') return '<div class="w-lock" aria-hidden="true">🔒</div>';
  if (v.phase === 'reveal') {
    const z = v.res.zone;
    // the badge sits in the half of the face away from the sector, so it never covers it
    const [x, y] = pt(v.res.target < 50 ? 77 : 23, R * 0.5);
    return `<div class="w-score is-${z}" style="left:${f1(x / 10)}%;top:${f1((y / VBH) * 100)}%"><b>${z ? `+${z}` : '0'}</b><small>${v.practice ? 'не в счёт' : ZONE_TEXT[z]}</small></div>`;
  }
  return '';
}

const chip = (t, k, inner, on) => `<span class="w-chip${on ? ' is-on' : ''}" style="--tc:${safeColor(t.color)}"><span class="rb-dot"></span>${inner}<span>${esc(t.name)}</span></span>`;
const mini = (s) => `<span class="rb-mini" style="--c:${OPT[s].color}">${shapeSvg(s)}</span>`;

function footHtml(v, teams) {
  const tn = v.team ? esc(v.team.name) : '';
  if (v.phase === 'clue') return `<div class="w-say">Ведущий показывает сектор одному игроку команды «${tn}» — он говорит <b>одну подсказку</b>, остальные молчат</div>`;
  if (v.phase === 'dial') {
    return v.live
      ? `<div class="w-say">Команда «${tn}» говорит ведущему, куда: <span class="rb-key">←</span><span class="rb-key">→</span> стрелка · <span class="rb-key">Enter</span> — зафиксировать</div>`
      : `<div class="w-say">Капитан «${tn}» двигает стрелку на телефоне — спорьте вслух! <b>Готово</b> — зафиксировать</div>`;
  }
  const act = v.team ? v.team.id : null;
  const oth = teams.map((t, k) => ({ t, k })).filter((x) => x.t.id !== act);
  if (v.phase === 'guess') {
    const live = v.mode === 'live';
    const chips = oth.map(({ t, k }) => {
      const s = v.sides[t.id];
      if (live) return chip(t, k, `<span class="rb-key">${k + 1}</span>${s != null ? mini(s) : ''}`, s != null);
      return chip(t, k, '', v.answered.includes(t.id)).replace('</span></span>', '</span><b>✓</b></span>');
    }).join('');
    const q = live ? 'Кричите: левее или правее? Угадали — <b>+1</b>' : 'Сектор левее или правее? Угадали — <b>+1</b>';
    return `<div class="w-side" style="--c:${OPT[0].color}">${mini(0)}ЛЕВЕЕ</div><div class="w-mid"><div class="w-q">${q}</div><div class="w-chips">${chips}</div></div><div class="w-side" style="--c:${OPT[1].color}">ПРАВЕЕ${mini(1)}</div>`;
  }
  // reveal: one card per team
  const r = v.res;
  return teams.map((t, k) => {
    const p = r.pts[t.id] ?? 0;
    const good = p > 0;
    let what;
    if (t.id === act) what = '<span class="w-rw" aria-label="стрелка">🎯</span>';
    else if (v.sides[t.id] == null) what = '<span class="w-rw">нет ответа</span>';
    else what = `${mini(v.sides[t.id])}<span class="w-rw">${r.side != null && v.sides[t.id] === r.side ? '✓' : '✗'}</span>`;
    const pts = v.practice
      ? `<span class="w-rp is-0">${good ? `(+${p})` : '0'}</span>`
      : `<span class="w-rp${good ? '' : ' is-0'}">${good ? `+${p}` : '0'}</span>`;
    return `<div class="w-res${good && !v.practice ? ' is-good' : ''}" style="--tc:${safeColor(t.color)};animation-delay:${1.6 + k * 0.12}s"><span class="rb-dot"></span><span class="w-rn">${esc(t.name)}</span>${what}${pts}</div>`;
  }).join('');
}

function turnHtml(v, teams, now) {
  const dial = dialSvg({
    uid: 'wt', needle: v.needle, color: v.team ? v.team.color : '#F2C14E',
    target: v.phase === 'reveal' ? v.res.target : null, cover: v.phase === 'reveal',
    tint: v.phase === 'guess', needleOn: v.phase !== 'clue',
  });
  const sideCls = v.phase === 'reveal' && v.res.side != null ? ` data-side="${v.res.side}"` : '';
  return `<div class="rb rb-w" style="--tc:${safeColor(v.team ? v.team.color : '')}">${topHtml(v, now)}
<main class="w-main">${endHtml('l', v.left)}<div class="w-dial${v.phase === 'reveal' ? ' w-reveal' : ''}"${sideCls}>${dial}<div class="w-over">${overHtml(v)}</div></div>${endHtml('r', v.right)}</main>
<footer class="w-foot${teams.length > 3 ? ' is-4' : ''}" data-foot>${footHtml(v, teams)}</footer></div>`;
}

// TV markup of the current phase without a DOM (tests: the target never shows before the reveal).
export function tvHtml(rs, ctx = {}, now = 0) {
  const v = tvView(rs, ctx);
  if (v.phase === 'intro') return introHtml(v, ctx.teams || []);
  return TURN_PHASES.has(v.phase) ? turnHtml(v, ctx.teams || [], now) : '';
}

function tableHtml(teams, pts) {
  const rows = teams.map((t, k) => ({ t, p: pts[t.id] || 0, k })).sort((a, b) => b.p - a.p || a.k - b.k);
  const top = rows.length ? rows[0].p : 0;
  return rows.map(({ t, p }, k) => {
    const win = p === top && top > 0;
    return `<div class="rb-row is-new${win ? ' is-winner' : ''}" style="--tc:${safeColor(t.color)};animation-delay:${k * 0.15}s"><span class="rb-place">${win ? '👑' : k + 1}</span><span>${esc(t.name)}</span><span class="rb-score">${p}</span></div>`;
  }).join('');
}

function doneHtml(rs, teams, ctx) {
  return `<div class="rb rb-w"><div class="rb-center">
<div class="rb-eyebrow">Длина волны</div><h1 class="rb-title is-mid">Итоги раунда</h1>
<div class="rb-table">${tableHtml(teams, roundPoints(rs, ctx))}</div></div>
<div class="rb-hint">Очки уже в общем счёте · Esc — в меню</div></div>`;
}

export function render(el, rs, ctx = {}, api = {}) {
  if (!el || !rs) return;
  const doc = el.ownerDocument;
  ensureStyle(doc);
  ensureWStyle(doc);
  const teams = ctx.teams || [];
  const now = api && typeof api.now === 'function' ? api.now() : ctx.now || Date.now();
  const tsig = teamsSig(teams);
  const v = tvView(rs, ctx);
  if (v.phase === 'empty') {
    mount(el, 'r3w|empty', '<div class="rb rb-w"><div class="rb-center"><h1 class="rb-title">Длина волны</h1><p class="rb-sub">Шкалы не загружены — проверьте content/wave.json</p></div></div>');
  } else if (v.phase === 'intro') {
    mount(el, `r3w|intro|${tsig}|${v.bad}`, introHtml(v, teams));
  } else if (v.phase === 'done') {
    mount(el, `r3w|done|${tsig}|${JSON.stringify(roundPoints(rs, ctx))}`, doneHtml(rs, teams, ctx));
  } else {
    const root = mount(el, `r3w|${v.phase}|${v.k}|${v.at}|${v.live ? 1 : 0}|${v.mode}|${tsig}`, turnHtml(v, teams, now));
    if (root) startTicker(root, api);
    const r = el.firstElementChild;
    const nd = r && r.querySelector('.w-needle');
    const tr = rot(v.needle);
    if (nd && nd.style.transform !== tr) nd.style.transform = tr;
    if (v.phase === 'guess') patch(r, '[data-foot]', JSON.stringify([v.answered, v.sides, v.mode]), footHtml(v, teams));
  }
}
