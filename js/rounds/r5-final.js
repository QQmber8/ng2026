// Round 5 — «Битва поколений · ставки»: the second half of round 2 (ROUND_CHAIN r2 -> r5), the same game with a bet.
// intro (how to bet + drawn phone) -> practice bet (topic «Тренировка», bets shown on the TV, not counted; phones mode,
// if content has `practice`) -> practice question -> its result «было бы ±ставка»
// -> [topic (bets) -> question (20 s) -> reveal (±bet)] × N -> done (this round's own summary).
// Before the first `order` question (phones mode): rules card 'oprac' -> practice ordering (rs.p = 'order', not counted).
// Practices use the normal phases with rs.p set (true = bet practice, i = -1; 'order' = ordering, i = k - 1);
// cur(rs) = question on screen. No tiebreak / final standings any more (battle 08.12: r5 is not the end of the
// game); old saves in those phases still render and lead to 'done'. Pure part runs in Node; render() needs a DOM.
// ctx.scores ({teamId: total}) feeds the reveal table; without it the round counts its own points only.
import {
  esc, safeColor, fmt, signed, ringHtml, mount, patch, startTicker, teamsSig, chipHtml,
  optionsHtml, shapeSvg, OPT, countUp, ensureStyle, phoneBetHtml, phoneOrderHtml, stepsHtml, heldRingHtml,
} from './ui-b.js';
import { syncBed } from './bed.js';

export const id = 'r5';
export const title = 'Битва поколений · ставки';
export const usesPhones = true;
export const keys = { ' ': 'r5/next', 'Enter': 'r5/next', 'b': 'r5/bed', 'B': 'r5/bed', 'и': 'r5/bed', 'И': 'r5/bed' };
export function keyHints(rs, c = {}) {
  return ['Пробел — дальше', ...(c.live ? ['1–4 — очко команде'] : []), 'B — фоновая музыка'];
}

export const QUESTION_MS = 20000;          // default; a question may set timeSec (5..120) in final.json
export const TIEBREAK_MS = 30000;
export const STEP_GUARD_MS = 700;
export const EARLY_CLOSE_MS = 1500;
export const DEFAULT_BET = 1;
export const LIVE_BET = 2;
export const TIEBREAK_PTS = 1;
export const PRACTICE_MS = 15000;
export const PAUSE_TEXT = 'Пауза — время стоит. Ведущий скоро продолжит';
const LETTERS = 'ABCD';
// ordering practice when final.json has no `practiceOrder` (`practiceOrder: false` = none)
export const DEFAULT_ORDER_PRACTICE = { id: 'po', q: 'Расставьте числа от меньшего к большему', options: ['3', '1', '4', '2'], correct: [1, 3, 0, 2], timeSec: 30 };

const same = (rs) => ({ rs, score: [] });

function isPerm(a, n) {
  return Array.isArray(a) && a.length === n && a.every((x) => Number.isInteger(x) && x >= 0 && x < n) && new Set(a).size === n;
}

function cleanQ(q, k, seen) {
  if (!q || typeof q.q !== 'string' || !Array.isArray(q.options)) return null;
  const type = q.type === 'order' ? 'order' : 'choice';
  const n = q.options.length;
  if (type === 'choice' && (n !== 4 || !Number.isInteger(q.correct) || q.correct < 0 || q.correct > 3)) return null;
  if (type === 'order' && (n < 2 || n > 4 || !isPerm(q.correct, n))) return null;
  let qid = String(q.id || `f${k + 1}`);
  while (seen.has(qid)) qid += '_';
  seen.add(qid);
  const maxBet = Number.isInteger(q.maxBet) && q.maxBet >= 1 && q.maxBet <= 10 ? q.maxBet : 3;
  const years = Array.isArray(q.years) && q.years.length === n ? q.years.map((y) => String(y)) : null;
  const sec = Number(q.timeSec);
  const ms = Number.isFinite(sec) && sec >= 5 && sec <= 120 ? Math.round(sec * 1000) : QUESTION_MS;
  return {
    id: qid, topic: String(q.topic || ''), type, q: q.q, options: q.options.map((o) => String(o)),
    correct: type === 'order' ? q.correct.slice() : q.correct, maxBet, years, ms,
  };
}

// content.practice: {q, options[4], correct, maxBet?, timeSec?} -> warm-up bet + question (never scored)
function cleanPractice(p) {
  const q = cleanQ(p && { ...p, type: 'choice', id: p.id || 'p0' }, 0, new Set());
  if (!q) return null;
  const sec = Number(p.timeSec);
  return { ...q, topic: 'Тренировка', years: null, ms: Number.isFinite(sec) && sec >= 5 && sec <= 60 ? Math.round(sec * 1000) : PRACTICE_MS };
}

function cleanOrderPractice(p) {
  if (p === false) return null;
  const src = p && typeof p === 'object' ? p : DEFAULT_ORDER_PRACTICE;
  const q = cleanQ({ ...src, type: 'order', id: src.id || 'po' }, 0, new Set()) || cleanQ(DEFAULT_ORDER_PRACTICE, 0, new Set());
  return { ...q, topic: 'Тренировка', years: null };
}

// the question on screen: a practice one or qs[i]
export function cur(rs) { return rs.p === 'order' ? rs.opractice : rs.p ? rs.practice : rs.qs[rs.i]; }

export function init(content) {
  const c = content || {};
  const seen = new Set();
  let bad = 0;
  const qs = [];
  (Array.isArray(c.questions) ? c.questions : []).forEach((q, k) => {
    const x = cleanQ(q, k, seen);
    if (x) qs.push(x); else bad++;
  });
  const tbs = [];
  (Array.isArray(c.tiebreak) ? c.tiebreak : []).forEach((t, k) => {
    if (!t || typeof t.q !== 'string' || !Number.isFinite(Number(t.answer))) { bad++; return; }
    let tid = String(t.id || `tb${k + 1}`);
    while (seen.has(tid)) tid += '_';
    seen.add(tid);
    tbs.push({ id: tid, q: t.q, answer: Number(t.answer) });
  });
  return {
    phase: qs.length ? 'intro' : 'empty', i: -1, qs, tbs, tbi: -1, bad,
    at: 0, openedAt: 0, deadline: 0, bets: {}, stakes: {}, answers: {}, n: 0,
    mode: null, marks: [], tbTeams: [], shown: 0, pts: {},
    practice: cleanPractice(c.practice), p: false, bed: 0, hold: 0,
    opractice: qs.some((q) => q.type === 'order') ? cleanOrderPractice(c.practiceOrder) : null, odone: false,
  };
}

function tally(rs, score) {
  if (!score.length) return rs;
  const pts = { ...rs.pts };
  for (const e of score) pts[e.team] = (pts[e.team] || 0) + e.pts;
  return { ...rs, pts };
}

function hasTeam(ctx, team) {
  return (ctx.teams || []).some((t) => t.id === team);
}

function recent(ctx, t, ms) {
  const d = ctx.now - t;
  return d >= 0 && d < ms;
}

// Totals for the tie check / standings: game scores if the shell passes them, else this round only.
export function totals(rs, ctx = {}) {
  const out = {};
  const base = ctx.scores && typeof ctx.scores === 'object' ? ctx.scores : rs.pts;
  for (const t of ctx.teams || []) out[t.id] = Number(base[t.id]) || 0;
  return out;
}

export function leaders(rs, ctx) {
  const tot = totals(rs, ctx);
  const ids = Object.keys(tot);
  if (!ids.length) return [];
  const max = Math.max(...ids.map((t) => tot[t]));
  return ids.filter((t) => tot[t] === max);
}

export function isCorrect(q, a) {
  if (!a) return false;
  if (q.type === 'order') return Array.isArray(a.order) && a.order.length === q.correct.length && a.order.every((x, k) => x === q.correct[k]);
  return a.choice === q.correct;
}

const base = { bets: {}, stakes: {}, answers: {}, n: 0, mode: null, marks: [] };

function topic(rs, i, ctx) {
  return { ...rs, ...base, phase: 'topic', i, p: false, at: ctx.now };
}

const qMs = (q) => (q && Number.isFinite(q.ms) ? q.ms : QUESTION_MS);   // states saved before timeSec: 20 s

// the next counted question k: its topic — or first the ordering rules + practice before the first order question
function goTo(rs, k, ctx) {
  if (k >= rs.qs.length) return { ...rs, ...base, phase: 'done', p: false, at: ctx.now };
  if (rs.qs[k].type === 'order' && rs.opractice && !rs.odone && !ctx.live) return { ...rs, ...base, phase: 'oprac', i: k - 1, p: false, at: ctx.now };
  return topic(rs, k, ctx);
}

function openOrderPractice(rs, ctx) {
  const stakes = {};
  for (const t of ctx.teams || []) stakes[t.id] = 0;   // no bet: only the ordering is practised
  return { ...rs, ...base, phase: 'question', p: 'order', odone: true, stakes, at: ctx.now, openedAt: ctx.now, deadline: ctx.now + qMs(rs.opractice) };
}

// Host hold (shell: P pause, scoreboard): {type:'r5/hold', on}. The question timer freezes and is shifted by the
// held time on release; no bet / answer is taken while held; phones show «Пауза».
function unhold(rs, ctx) {
  const d = Math.max(0, (ctx.now || 0) - rs.hold);
  return { ...rs, hold: 0, deadline: Number(rs.deadline) > 0 ? rs.deadline + d : rs.deadline };
}

function hold(rs, a, ctx) {
  if (a && a.on) return rs.hold ? same(rs) : { rs: { ...rs, hold: ctx.now || 1 }, score: [] };
  return rs.hold ? { rs: unhold(rs, ctx), score: [] } : same(rs);
}

function openQuestion(rs, ctx) {
  const q = cur(rs);
  const stakes = {};
  for (const t of ctx.teams || []) {
    stakes[t.id] = ctx.live ? Math.min(LIVE_BET, q.maxBet) : (rs.bets[t.id] ? rs.bets[t.id].bet : DEFAULT_BET);
  }
  return { ...rs, phase: 'question', stakes, answers: {}, n: 0, at: ctx.now, openedAt: ctx.now, deadline: ctx.now + qMs(q) };
}

function close(rs, ctx) {
  const q = cur(rs);
  const marks = Object.keys(rs.stakes).filter((t) => isCorrect(q, rs.answers[t]));
  if (rs.p) return { rs: { ...rs, phase: 'reveal', at: ctx.now, mode: ctx.live ? 'live' : 'phones', marks }, score: [] };
  const score = Object.keys(rs.stakes).map((team) => {
    const b = rs.stakes[team];
    return { team, pts: marks.includes(team) ? b : -b, note: `${q.id} ставка ${b}` };
  });
  const nrs = { ...rs, phase: 'reveal', at: ctx.now, mode: ctx.live ? 'live' : 'phones', marks };
  return { rs: tally(nrs, score), score };
}

function openTb(rs, ctx) {
  return { ...rs, phase: 'tbq', answers: {}, n: 0, at: ctx.now, openedAt: ctx.now, deadline: ctx.now + TIEBREAK_MS };
}

function closeTb(rs, ctx) {
  const tb = rs.tbs[rs.tbi];
  const got = rs.tbTeams.filter((t) => rs.answers[t]);
  let marks = [];
  if (got.length) {
    const d = (t) => Math.abs(rs.answers[t].value - tb.answer);
    const best = Math.min(...got.map(d));
    marks = got.filter((t) => d(t) === best);
  }
  const score = marks.map((team) => ({ team, pts: TIEBREAK_PTS, note: `${tb.id} ближе всех` }));
  const nrs = { ...rs, phase: 'tbreveal', at: ctx.now, mode: ctx.live ? 'live' : 'phones', marks };
  return { rs: tally(nrs, score), score };
}

function next(rs0, ctx) {
  if (rs0.phase === 'empty' || rs0.phase === 'done') return same(rs0);
  if (recent(ctx, rs0.at, STEP_GUARD_MS)) return same(rs0);
  const rs = rs0.hold ? unhold(rs0, ctx) : rs0;   // the host goes on from a hold: release it first
  switch (rs.phase) {
    case 'intro': return { rs: rs.practice && !ctx.live ? { ...topic(rs, -1, ctx), p: true } : goTo(rs, 0, ctx), score: [] };
    case 'topic': return { rs: openQuestion(rs, ctx), score: [] };
    case 'question': return recent(ctx, rs.openedAt, EARLY_CLOSE_MS) ? same(rs0) : close(rs, ctx);
    case 'reveal': return { rs: goTo(rs, rs.i + 1, ctx), score: [] };
    case 'oprac': return { rs: openOrderPractice(rs, ctx), score: [] };
    // saves from before 08.12 battle: a running tiebreak still finishes; final standings -> the summary
    case 'tbintro': return { rs: openTb(rs, ctx), score: [] };
    case 'tbq': return recent(ctx, rs.openedAt, EARLY_CLOSE_MS) ? same(rs0) : closeTb(rs, ctx);
    case 'tbreveal': case 'final': return { rs: { ...rs, ...base, phase: 'done', p: false, at: ctx.now }, score: [] };
    default: return same(rs0);
  }
}

function inTime(rs, a, ctx) {
  const at = Number.isFinite(a.at) ? a.at : ctx.now;
  return { ok: at <= rs.deadline && ctx.now <= rs.deadline, at };
}

function phone(rs, a, ctx) {
  if (ctx.live || rs.hold || !hasTeam(ctx, a.team)) return same(rs);
  const p = a.payload || {};
  const team = a.team;
  if (rs.phase === 'topic') {
    const q = cur(rs);
    if (a.kind !== 'bet' || p.qid !== q.id || rs.bets[team]) return same(rs);
    const bet = p.value ?? p.bet;
    if (!Number.isInteger(bet) || bet < 1 || bet > q.maxBet) return same(rs);
    return { rs: { ...rs, bets: { ...rs.bets, [team]: { bet, at: Number.isFinite(a.at) ? a.at : ctx.now } } }, score: [] };
  }
  if (rs.phase === 'question') {
    const q = cur(rs);
    if (p.qid !== q.id || rs.answers[team] || !(team in rs.stakes)) return same(rs);
    let ans;
    if (q.type === 'order') {
      const order = p.value ?? p.order;
      if (a.kind !== 'order' || !isPerm(order, q.options.length)) return same(rs);
      ans = { order: order.slice() };
    } else {
      const choice = p.value ?? p.choice;
      if (a.kind !== 'answer' || !Number.isInteger(choice) || choice < 0 || choice > 3) return same(rs);
      ans = { choice };
    }
    const t = inTime(rs, a, ctx);
    if (!t.ok) return same(rs);
    const answers = { ...rs.answers, [team]: { ...ans, at: t.at, n: rs.n } };
    const nrs = { ...rs, answers, n: rs.n + 1 };
    return Object.keys(rs.stakes).every((x) => answers[x]) ? close(nrs, ctx) : { rs: nrs, score: [] };
  }
  if (rs.phase === 'tbq') {
    const tb = rs.tbs[rs.tbi];
    if (a.kind !== 'number' || p.qid !== tb.id || !rs.tbTeams.includes(team) || rs.answers[team]) return same(rs);
    const raw = p.value ?? p.number;
    const value = typeof raw === 'string' && raw.trim() !== '' ? Number(raw.replace(',', '.')) : raw;
    if (typeof value !== 'number' || !Number.isFinite(value)) return same(rs);
    const t = inTime(rs, a, ctx);
    if (!t.ok) return same(rs);
    const answers = { ...rs.answers, [team]: { value, at: t.at, n: rs.n } };
    const nrs = { ...rs, answers, n: rs.n + 1 };
    return rs.tbTeams.every((x) => answers[x]) ? closeTb(nrs, ctx) : { rs: nrs, score: [] };
  }
  return same(rs);
}

// Live mode (or host switched to live): toggle a team as correct on the reveal. The team's
// running sum for the question stays exactly +bet (marked) or −bet (not marked).
function award(rs, a, ctx) {
  if (rs.p || !(rs.mode === 'live' || ctx.live) || !hasTeam(ctx, a.team)) return same(rs);
  const team = a.team;
  const on = rs.marks.includes(team);
  const marks = on ? rs.marks.filter((t) => t !== team) : [...rs.marks, team];
  if (rs.phase === 'reveal' && team in rs.stakes) {
    const q = rs.qs[rs.i];
    const score = [{ team, pts: (on ? -2 : 2) * rs.stakes[team], note: `${q.id} исправлено` }];
    return { rs: tally({ ...rs, marks }, score), score };
  }
  if (rs.phase === 'tbreveal' && rs.tbTeams.includes(team)) {
    const tb = rs.tbs[rs.tbi];
    const score = [{ team, pts: on ? -TIEBREAK_PTS : TIEBREAK_PTS, note: `${tb.id} ${on ? 'снято' : 'ближе всех'}` }];
    return { rs: tally({ ...rs, marks }, score), score };
  }
  return same(rs);
}

export function reduce(rs, action, ctx = {}) {
  const type = String((action && action.type) || '');
  const verb = type.slice(type.indexOf('/') + 1);
  if (verb === 'next') return next(rs, ctx);
  if (verb === 'hold') return hold(rs, action, ctx);
  if (verb === 'tick') {
    if (rs.hold) return same(rs);
    if (rs.phase === 'question' && ctx.now >= rs.deadline) return close(rs, ctx);
    if (rs.phase === 'tbq' && ctx.now >= rs.deadline) return closeTb(rs, ctx);
    return same(rs);
  }
  if (verb === 'phone') return phone(rs, action, ctx);
  if (verb === 'award') return award(rs, action, ctx);
  // B: background music on / off — the host page toggles it in render when this counter moves
  if (verb === 'bed') return { rs: { ...rs, bed: (rs.bed || 0) + 1 }, score: [] };
  return same(rs);
}

export function done(rs) {
  return !!rs && (rs.phase === 'done' || rs.phase === 'empty');
}

export function answered(rs) {
  if (!rs) return [];
  if (rs.phase === 'topic') return Object.keys(rs.bets);
  if (rs.phase === 'question' || rs.phase === 'tbq') return Object.keys(rs.answers);
  return [];
}

function answerText(q) {
  if (q.type === 'order') return q.correct.map((k, j) => `${j + 1}. ${q.options[k]}${q.years ? ` (${q.years[k]})` : ''}`).join(' · ');
  return `${LETTERS[q.correct]} — ${q.options[q.correct]}`;
}

// Standings: [{team, score, place}] best first; equal scores share a place.
export function standings(rs, ctx = {}) {
  const tot = totals(rs, ctx);
  const rows = (ctx.teams || []).map((t, k) => ({ team: t.id, score: tot[t.id], k }))
    .sort((a, b) => b.score - a.score || a.k - b.k);
  rows.forEach((r, j) => { r.place = j > 0 && r.score === rows[j - 1].score ? rows[j - 1].place : j + 1; });
  return rows.map(({ team, score, place }) => ({ team, score, place }));
}

const plural = (n, one, few, many) => {
  const a = Math.abs(n) % 100, b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  return b >= 2 && b <= 4 ? few : many;
};
const firstOrder = (rs) => rs.qs.findIndex((q) => q.type === 'order');
const orderWhere = (rs, k) => (k === rs.qs.length - 1 ? 'Последний вопрос' : `Вопрос ${k + 1}`);
const betWord = (n) => plural(n, 'очко', 'очка', 'очков');
const betRange = (max) => (max === 3 ? '1, 2 или 3' : `от 1 до ${max}`);

export function phoneFor(rs, ctx = {}, team = null) {
  const now = ctx.now || 0;
  const q = cur(rs);
  const held = !!rs.hold && ['topic', 'question', 'tbq'].includes(rs.phase);
  if (held && !ctx.live) return { view: 'wait', text: PAUSE_TEXT };
  switch (rs.phase) {
    case 'intro': return { view: 'wait', text: rs.practice && !ctx.live ? 'Битва поколений · ставки. Сначала тренировочная ставка — она не в счёт' : 'Битва поколений · ставки. Скоро тема первого вопроса' };
    case 'topic':
      if (ctx.live) return { view: 'wait', text: `Тема: ${q.topic}. Живой режим — ставка ${Math.min(LIVE_BET, q.maxBet)} у всех` };
      return {
        view: 'bet', qid: q.id, min: 1, max: q.maxBet, mine: team && rs.bets[team] ? rs.bets[team].bet : null, topic: q.topic,
        ...(rs.p ? { practice: true } : {}), ...(q.type === 'order' ? { hint: 'Этот вопрос — расставить по порядку' } : {}),
      };
    case 'oprac': return { view: 'wait', text: 'Следующий вопрос — расставить по порядку. Сначала тренировка, она не в счёт' };
    case 'question': {
      if (ctx.live) return { view: 'wait', text: 'Отвечаем вслух — смотрите на экран' };
      const a = team ? rs.answers[team] : null;
      const msLeft = Math.max(0, rs.deadline - now);
      const pr = rs.p ? { practice: true } : {};
      if (q.type === 'order') return { view: 'order', qid: q.id, items: q.options.slice(), msLeft, mine: a ? a.order.slice() : null, hint: q.q.slice(0, 120), ...pr };
      return { view: 'choice', qid: q.id, n: 4, msLeft, mine: a ? a.choice : null, ...pr };
    }
    case 'reveal': {
      const right = q.type === 'order' ? 'Правильный порядок на экране' : `Правильный ответ: ${answerText(q)}`;
      if (rs.p === 'order') {
        const how = !team || !rs.answers[team] ? 'ответа не было' : rs.marks.includes(team) ? 'порядок верный ✓' : 'порядок не тот';
        return { view: 'result', text: `Тренировка: ${how}. ${right}. Не в счёт — дальше по-настоящему`, tone: team && rs.marks.includes(team) ? 'good' : 'neutral' };
      }
      if (!team || !(team in rs.stakes)) return { view: 'result', text: rs.p ? `Тренировка (не в счёт). ${right}` : right, tone: 'neutral' };
      const b = rs.stakes[team];
      if (rs.p) {
        const ok = rs.marks.includes(team);
        return { view: 'result', text: `Тренировка: ставка ${b} → было бы ${ok ? `+${b}` : fmt(-b)} · ${ok ? 'правильно' : rs.answers[team] ? 'неправильно' : 'нет ответа'}. Не в счёт — сейчас по-настоящему`, tone: ok ? 'good' : 'neutral' };
      }
      if (rs.marks.includes(team)) return { view: 'result', text: `+${b} · правильно (ставка ${b})`, tone: 'good' };
      const why = rs.mode === 'live' ? 'не засчитано' : rs.answers[team] ? 'неправильно' : 'нет ответа';
      return { view: 'result', text: `${fmt(-b)} · ${why} (ставка ${b}). ${right}`, tone: 'bad' };
    }
    case 'tbintro': return { view: 'wait', text: 'Ничья! Сейчас вопрос на точность' };
    case 'tbq': {
      const tb = rs.tbs[rs.tbi];
      if (team && !rs.tbTeams.includes(team)) return { view: 'wait', text: 'Отвечают команды с ничьей — смотрите на экран' };
      if (ctx.live) return { view: 'wait', text: 'Отвечаем вслух — смотрите на экран' };
      return { view: 'number', qid: tb.id, msLeft: Math.max(0, rs.deadline - now), mine: team && rs.answers[team] ? rs.answers[team].value : null };
    }
    case 'tbreveal': {
      const tb = rs.tbs[rs.tbi];
      if (team && rs.marks.includes(team)) return { view: 'result', text: `+${TIEBREAK_PTS} · ближе всех! Ответ: ${tb.answer}`, tone: 'good' };
      if (team && rs.tbTeams.includes(team)) return { view: 'result', text: `Ответ: ${tb.answer} · не ближе всех`, tone: 'bad' };
      return { view: 'result', text: `Ответ: ${tb.answer}`, tone: 'neutral' };
    }
    case 'final': case 'done': {
      if (!team) return { view: 'wait', text: 'Ставки сыграны — итоги на экране' };
      const p = rs.pts[team] || 0;
      return { view: 'result', text: `Ставки сыграны: ${signed(p)} ${betWord(p)} за этот раунд. Смотрите на экран`, tone: p > 0 ? 'good' : p < 0 ? 'bad' : 'neutral' };
    }
    default: return { view: 'wait', text: 'Смотрите на экран' };
  }
}

export function publicPhone(rs, ctx = {}) {
  return phoneFor(rs, ctx, null);
}

// For the host remote (battle 08.12): now = what is on the TV (≤ 60), say = what the host says aloud (≤ 160).
// Goes to every phone: never the answer.
export function hostLines(rs, ctx = {}) {
  const live = !!ctx.live;
  const q = cur(rs);
  const n = rs.qs.length;
  if (rs.hold && ['topic', 'question', 'tbq'].includes(rs.phase)) return { now: 'Пауза', say: 'Пауза: время стоит, ставки и ответы не принимаются.' };
  switch (rs.phase) {
    case 'intro': return { now: 'Правила: ставки', say: live ? 'Та же игра, но со ставкой: у всех 2 очка. Угадали — плюс 2, нет — минус 2.' : 'Та же игра, но перед вопросом капитан ставит 1–3 очка. Угадали — плюс ставка, нет — минус. Сначала тренировка.' };
    case 'topic':
      if (rs.p) return { now: 'Тренировочная ставка · не в счёт', say: 'Капитаны, нажмите на телефоне 1, 2 или 3 — это ставка. Ставки видно внизу экрана. Это тренировка.' };
      if (live) return { now: `Тема ${rs.i + 1} из ${n}: ${q.topic}`.slice(0, 60), say: `Ставка у всех ${Math.min(LIVE_BET, q.maxBet)}. Пробел — вопрос.` };
      return { now: `Тема ${rs.i + 1} из ${n}: ${q.topic}`.slice(0, 60), say: `Капитаны, ставка на телефоне: ${betRange(q.maxBet)}. Кто не поставит — ставка 1.${q.type === 'order' ? ' Вопрос — по порядку.' : ''}` };
    case 'oprac': return { now: 'Правила: расставить по порядку', say: 'Следующий вопрос — не выбрать, а расставить по порядку. Сначала тренировка: нажимайте по очереди, потом «Готово».' };
    case 'question':
      if (rs.p === 'order') return { now: 'Тренировка: по порядку', say: 'Нажимайте варианты по очереди — первый, второй, третий, четвёртый, — потом «Готово». Не в счёт.' };
      if (rs.p) return { now: 'Тренировочный вопрос · не в счёт', say: 'Отвечаем как раньше. Потом покажем, что было бы со ставкой.' };
      if (live) return { now: `Вопрос ${rs.i + 1} из ${n}`, say: 'Отвечаем вслух. Потом отметьте клавишами 1–4, кто ответил верно.' };
      return { now: `Вопрос ${rs.i + 1} из ${n}`, say: q.type === 'order' ? 'Капитаны, нажимайте варианты по порядку, потом «Готово». Верно — плюс ставка.' : 'Отвечаем на телефоне. Верно — плюс ставка, неверно или нет ответа — минус.' };
    case 'reveal':
      if (rs.p) return { now: 'Итог тренировки', say: rs.p === 'order' ? 'Вот правильный порядок. Теперь по-настоящему — сначала ставка.' : 'Угадали — ставка прибавилась бы, нет — отнялась бы. Теперь по-настоящему!' };
      if (rs.mode === 'live') return { now: 'Ответ на экране', say: 'Отметьте клавишами 1–4 команды, которые ответили верно.' };
      return { now: 'Ответ на экране', say: 'Кто угадал — плюс ставка, кто нет — минус. Очки уже в счёте.' };
    case 'tbintro': case 'tbq': case 'tbreveal': return { now: 'Вопрос на точность', say: 'Ответ — число. Ближе всех — плюс 1.' };
    default: return { now: 'Итоги ставок', say: 'Очки уже в общем счёте. Пробел — в лобби.' };
  }
}

export function publicHost(rs, ctx = {}) {
  const q = cur(rs);
  const tb = rs.tbs[rs.tbi];
  const tbPhase = rs.phase === 'tbintro' || rs.phase === 'tbq' || rs.phase === 'tbreveal';
  return {
    round: 'r5', phase: rs.phase, n: rs.p ? 0 : rs.i + 1, total: rs.qs.length, practice: !!rs.p,
    ...hostLines(rs, ctx), hold: !!rs.hold,
    topic: q && !tbPhase ? q.topic : null,
    q: tbPhase ? (tb ? tb.q : null) : q ? q.q : null,
    // goes to every phone: the answer only after the reveal
    answer: rs.phase === 'tbreveal' && tb ? String(tb.answer) : rs.phase === 'reveal' && q ? answerText(q) : null,
    stakes: { ...rs.stakes }, answered: answered(rs), marks: rs.marks.slice(), tbTeams: rs.tbTeams.slice(),
  };
}

// ---------------------------------------------------------------- DOM

function teamMap(teams) {
  const m = {};
  for (const t of teams) m[t.id] = t;
  return m;
}

// rules screen: how to bet (+ the ordering warning when the content has an order question)
function introHtml(rs, ctx) {
  const n = rs.qs.length;
  const maxes = rs.qs.map((q) => q.maxBet);
  const lo = Math.min(...maxes);
  const ko = firstOrder(rs);
  const last = maxes[maxes.length - 1];
  const more = ko < 0 && last > lo ? ` · в последнем вопросе — до <b>${last}</b>` : '';
  const warn = ko >= 0
    ? `<div class="rb-warn"><span aria-hidden="true">⚠</span><span>${orderWhere(rs, ko)} — <b>расставить по порядку</b>${rs.qs[ko].maxBet > lo ? `, ставка до <b>${rs.qs[ko].maxBet}</b>` : ''}.${ctx.live ? '' : ' Перед ним потренируемся'}</span></div>`
    : '';
  const eyebrow = `Продолжение · ещё ${n} ${plural(n, 'вопрос', 'вопроса', 'вопросов')}`;
  if (ctx.live) {
    return `<div class="rb rb-r5"><div class="rb-center">
<div class="rb-eyebrow">${eyebrow}</div>
<h1 class="rb-title">Битва поколений · ставки</h1>
<p class="rb-sub">Та же игра, но каждый вопрос со ставкой</p>
<div class="rb-rules"><div class="rb-rule">Сначала только тема</div><div class="rb-rule">Живой режим: ставка <b>${LIVE_BET}</b> у всех</div><div class="rb-rule">Верно <b>+ставка</b>, неверно <b>−ставка</b></div></div>
${warn}</div>
<div class="rb-hint">Пробел — первая тема${rs.bad ? ` · пропущено ошибочных вопросов: ${rs.bad}` : ''}</div></div>`;
  }
  const steps = stepsHtml([
    'Сначала на экране только <b>тема</b> — вопроса ещё нет',
    `Капитан ставит на телефоне <b>${betRange(lo)}</b> ${betWord(lo === 3 ? 3 : lo)}${more}`,
    'Потом вопрос — <b>как раньше</b>, 4 варианта',
    'Верно — <b>плюс ставка</b>, неверно или нет ответа — <b>минус ставка</b>',
  ]);
  return `<div class="rb rb-r5"><div class="rb-howto"><div class="rb-howto-l">
<div class="rb-eyebrow">${eyebrow}</div>
<h1 class="rb-title">Битва поколений · ставки</h1>
<p class="rb-sub">Та же игра — новое только ставка перед вопросом</p>
<div class="rb-label">Как ставить</div>${steps}${warn}</div>
${phoneBetHtml('Тема вопроса', Math.min(3, lo), 2)}</div>
<div class="rb-hint">Пробел — ${rs.practice ? 'тренировочная ставка (не в счёт)' : 'первая тема'}${rs.bad ? ` · пропущено ошибочных вопросов: ${rs.bad}` : ''}</div></div>`;
}

// top-right / centre chip: the topic, or «не в счёт» on a practice
function topicPill(rs, q) {
  return rs.p ? '<div class="rb-pill is-soft">не в счёт</div>' : `<div class="rb-pill">${esc(q.topic)}</div>`;
}

function kicker(rs) {
  if (rs.p === 'order') return '<div class="rb-kicker">Тренировка · по порядку</div>';
  if (rs.p) return '<div class="rb-kicker">Тренировка</div>';
  return `<div class="rb-kicker">Ставки · вопрос ${rs.i + 1} <span class="rb-of">/ ${rs.qs.length}</span></div>`;
}

const betChips = (teams) => teams.map((t) => chipHtml(t, '<b class="rb-chip-bet"></b>')).join('');

function topicHtml(rs, q, ctx) {
  const teams = ctx.teams || [];
  if (rs.p) {   // practice bet: show how, and the bets as they arrive
    return `<div class="rb rb-r5">
<div class="rb-howto is-pbet"><div class="rb-howto-l">
<div class="rb-eyebrow">Тренировочная ставка · не в счёт</div>
<h1 class="rb-title">Капитаны, ставка!</h1>
${stepsHtml([
    `Возьмите телефон — там кнопки <b>${betRange(q.maxBet)}</b>`,
    'Нажмите одну — это <b>ставка</b> вашей команды',
    'Ставка появится внизу, у названия команды',
  ])}</div>
${phoneBetHtml('Тренировка', Math.min(3, q.maxBet), 2)}</div>
<footer class="rb-foot">${betChips(teams)}</footer>
<div class="rb-hint">Пробел — тренировочный вопрос · кто не поставил — ставка 1</div></div>`;
  }
  const foot = ctx.live
    ? `<div class="rb-note">Живой режим · ставка ${Math.min(LIVE_BET, q.maxBet)} у всех</div>`
    : teams.map((t) => chipHtml(t)).join('');
  const sub = ctx.live ? 'Вопрос откроется после темы' : `Капитаны, ставка на телефоне: <b>${betRange(q.maxBet)}</b>`;
  const ord = q.type === 'order' ? '<div class="rb-warn"><span aria-hidden="true">⚠</span><span>Этот вопрос — <b>расставить по порядку</b></span></div>' : '';
  return `<div class="rb rb-r5"><header class="rb-top is-slim">${kicker(rs)}</header>
<div class="rb-center"><div class="rb-eyebrow">Тема</div><h1 class="rb-title">${esc(q.topic)}</h1>
<div class="rb-orn">✦</div>
<p class="rb-sub">${sub}</p>${ord}<p class="rb-sub">Верно — <b>плюс ставка</b>, неверно — <b>минус ставка</b></p></div>
<footer class="rb-foot">${foot}</footer>
<div class="rb-hint">Пробел — показать вопрос${ctx.live ? '' : ' · кто не поставил — ставка 1'}</div></div>`;
}

// rules card before the first order question: what changes, drawn phone with the ordering
function opracHtml(rs) {
  const k = rs.i + 1;
  const q = rs.qs[k];
  return `<div class="rb rb-r5"><div class="rb-howto"><div class="rb-howto-l">
<div class="rb-eyebrow">Внимание · другой вопрос</div>
<h1 class="rb-title">Расставить по порядку</h1>
<p class="rb-sub">${orderWhere(rs, k)} — не выбрать один ответ, а расставить все ${q ? q.options.length : 4} по порядку</p>
${stepsHtml([
    'Нажмите на телефоне <b>первый</b> вариант, потом <b>второй</b>… — цифры появятся сами',
    'Ошиблись — <b>«Сбросить»</b>. Нажали все — <b>«Готово»</b>',
    'Засчитывается, только если <b>весь порядок</b> верный',
  ])}</div>
${phoneOrderHtml()}</div>
<div class="rb-hint">Пробел — тренировка по порядку (не в счёт)</div></div>`;
}

// ring: counting, or standing at the time left while held
function qRing(rs, q, now) {
  return rs.hold ? heldRingHtml(rs.deadline - rs.hold, qMs(q)) : ringHtml(rs.deadline, qMs(q), now);
}

function questionHtml(rs, q, ctx) {
  const teams = ctx.teams || [];
  const foot = ctx.live ? '<div class="rb-note">Живой режим · отвечаем вслух</div>' : teams.map((t) => chipHtml(t)).join('');
  return `<div class="rb rb-r5"><header class="rb-top is-3">${kicker(rs)}${topicPill(rs, q)}<div class="rb-end"></div></header>
<main class="rb-main"><h2 class="rb-q">${esc(q.q)}</h2>${q.type === 'order' ? `<p class="rb-cap">${ctx.live ? 'Расставьте по порядку — вслух' : 'Капитан нажимает варианты по порядку на телефоне, потом «Готово»'}</p>` : ''}</main>
${optionsHtml(q.options)}
<footer class="rb-foot">${foot}</footer></div>`;
}

function correctHtml(q) {
  if (q.type === 'order') {
    return `<div class="rb-order">${q.correct.map((k, j) => `<div class="rb-order-row" style="--c:${OPT[k].color};animation-delay:${0.2 + j * 0.35}s"><span class="rb-order-n">${j + 1}</span><span class="rb-mini" style="--c:${OPT[k].color}">${shapeSvg(k)}</span><span class="rb-order-t">${esc(q.options[k])}</span>${q.years ? `<span class="rb-year">${esc(q.years[k])}</span>` : ''}</div>`).join('')}</div>`;
  }
  return `<div class="rb-answer" style="--c:${OPT[q.correct].color}"><span class="rb-badge" style="--c:${OPT[q.correct].color}">${shapeSvg(q.correct)}</span><span>${esc(q.options[q.correct])}</span></div>`;
}

function betRowsHtml(rs, q, ctx) {
  const tot = totals(rs, ctx);
  if (rs.p === 'order') {   // ordering practice: no bets, only right / wrong / none
    return `<div class="rb-table">${(ctx.teams || []).filter((t) => t.id in rs.stakes).map((t, k) => {
      const a = rs.answers[t.id];
      const ok = rs.marks.includes(t.id);
      return `<div class="rb-row is-small is-new" style="--tc:${safeColor(t.color)};animation-delay:${0.25 + k * 0.15}s"><span class="rb-place">${ok ? '✓' : a ? '✗' : '—'}</span><span>${esc(t.name)}</span><span class="rb-score" style="font-size:inherit">${ok ? 'верно' : a ? 'не тот порядок' : 'нет ответа'}</span></div>`;
    }).join('')}</div>`;
  }
  const head = `<div class="rb-th">Команда</div><div class="rb-th">Ставка</div><div class="rb-th">Ответ</div><div class="rb-th">${rs.p ? 'было бы' : '±'}</div><div class="rb-th">Счёт</div>`;
  const rows = (ctx.teams || []).filter((t) => t.id in rs.stakes).map((t, k) => {
    const b = rs.stakes[t.id];
    const ok = rs.marks.includes(t.id);
    const d = ok ? b : -b;
    const st = `--tc:${safeColor(t.color)};animation-delay:${0.25 + k * 0.15}s`;
    const mark = ok ? '✓' : rs.mode !== 'live' && !rs.answers[t.id] ? '—' : '✗';
    return `<div class="rb-cell is-team" style="${st}"><span class="rb-dot"></span><span>${esc(t.name)}</span></div>
<div class="rb-cell" style="${st}">${b}</div><div class="rb-cell ${ok ? 'is-good' : 'is-bad'}" style="${st}">${mark}</div>
<div class="rb-cell ${ok ? 'is-good' : 'is-bad'}" style="${st}">${signed(d)}</div>
<div class="rb-cell is-last" style="${st}"><span class="rb-count" data-from="${tot[t.id] - (rs.p ? 0 : d)}" data-to="${tot[t.id]}">${fmt(tot[t.id])}</span></div>`;
  }).join('');
  return `<div class="rb-bets">${head + rows}</div>`;
}

function revealHtml(rs, q) {
  const live = rs.mode === 'live' && !rs.p ? ' · 1–4 — отметить правильные команды' : '';
  const go = rs.p === 'order' ? 'следующая тема' : 'первая тема';
  return `<div class="rb rb-r5"><header class="rb-top is-slim">${kicker(rs)}<div class="rb-grow"></div>${topicPill(rs, q)}</header>
<div class="rb-cols"><div class="rb-col"><h2 class="rb-q is-small" style="text-align:left">${esc(q.q)}</h2>
<div class="rb-label">${q.type === 'order' ? 'Правильный порядок' : 'Правильный ответ'}</div>${correctHtml(q)}</div>
<div class="rb-col rb-betcol"></div></div>
${rs.p ? `<div class="rb-go">Тренировка не в счёт — теперь по-настоящему! <span class="rb-dim">Пробел — ${go}</span></div>`
    : `<div class="rb-hint">Пробел — ${rs.i + 1 < rs.qs.length ? 'следующая тема' : 'итоги ставок'}${live}</div>`}</div>`;
}

function tbTeamsChips(rs, ctx) {
  const tm = teamMap(ctx.teams || []);
  return rs.tbTeams.filter((t) => tm[t]).map((t) => chipHtml(tm[t])).join('');
}

function tbIntroHtml(rs, ctx) {
  return `<div class="rb rb-r5"><div class="rb-center"><div class="rb-eyebrow">Ничья</div>
<h1 class="rb-title">Вопрос на точность</h1><div class="rb-orn">✦</div>
<p class="rb-sub">Ответ — число. Чья команда ближе всех — <b style="color:var(--gold)">+1</b> очко</p>
<div class="rb-foot">${tbTeamsChips(rs, ctx)}</div></div><div class="rb-hint">Пробел — вопрос</div></div>`;
}

function tbqHtml(rs, ctx, now) {
  const tb = rs.tbs[rs.tbi];
  return `<div class="rb rb-r5"><header class="rb-top is-3"><div class="rb-kicker">Решающий вопрос</div><div class="rb-pill">ближе всех +1</div><div class="rb-end">${ringHtml(rs.deadline, TIEBREAK_MS, now)}</div></header>
<main class="rb-main"><h2 class="rb-q">${esc(tb.q)}</h2><p class="rb-cap">${ctx.live ? 'Капитаны называют число вслух' : 'Капитаны вводят число на телефоне'}</p></main>
<footer class="rb-foot">${tbTeamsChips(rs, ctx)}</footer></div>`;
}

function tbRowsHtml(rs, ctx) {
  const tb = rs.tbs[rs.tbi];
  const tm = teamMap(ctx.teams || []);
  const head = '<div class="rb-th">Команда</div><div class="rb-th">Ответ</div><div class="rb-th"></div><div class="rb-th">Разница</div><div class="rb-th">Очко</div>';
  return head + rs.tbTeams.filter((t) => tm[t]).map((t, k) => {
    const a = rs.answers[t];
    const ok = rs.marks.includes(t);
    const st = `--tc:${safeColor(tm[t].color)};animation-delay:${0.25 + k * 0.15}s`;
    return `<div class="rb-cell is-team" style="${st}"><span class="rb-dot"></span><span>${esc(tm[t].name)}</span></div>
<div class="rb-cell" style="${st}">${a ? esc(a.value) : '—'}</div><div class="rb-cell ${ok ? 'is-good' : 'is-bad'}" style="${st}">${ok ? '✓' : ''}</div>
<div class="rb-cell" style="${st}">${a ? esc(Math.abs(a.value - tb.answer)) : '—'}</div><div class="rb-cell is-last ${ok ? 'is-good' : ''}" style="${st}">${ok ? `+${TIEBREAK_PTS}` : ''}</div>`;
  }).join('');
}

function tbRevealHtml(rs) {
  const tb = rs.tbs[rs.tbi];
  const live = rs.mode === 'live' ? ' · 1–4 — отметить, кто ближе' : '';
  return `<div class="rb rb-r5"><header class="rb-top is-slim"><div class="rb-kicker">Решающий вопрос</div></header>
<div class="rb-cols"><div class="rb-col"><h2 class="rb-q is-small" style="text-align:left">${esc(tb.q)}</h2><div class="rb-label">Ответ</div>
<div class="rb-answer is-num">${esc(tb.answer)}</div></div><div class="rb-col"><div class="rb-bets"></div></div></div>
<div class="rb-hint">Пробел — дальше${live}</div></div>`;
}

// the round's own summary (battle 08.12: no game standings here — the lobby has «Итоги»)
// ctx.manual (flow A 5): manual points given while this round was on — part of «за раунд»
function doneHtml(rs, teams, manual = {}) {
  const rows = teams
    .map((t, k) => ({ t, p: (rs.pts[t.id] || 0) + (Number(manual[t.id]) || 0), k }))
    .sort((a, b) => b.p - a.p || a.k - b.k)
    .map(({ t, p }, k) => `<div class="rb-row is-new" style="--tc:${safeColor(t.color)};animation-delay:${k * 0.15}s"><span class="rb-place">${k + 1}</span><span>${esc(t.name)}</span><span class="rb-score">${signed(p)}</span></div>`)
    .join('');
  return `<div class="rb rb-r5"><div class="rb-center">
<div class="rb-eyebrow">Битва поколений · ставки</div><h1 class="rb-title is-mid">Итоги ставок</h1>
<div class="rb-table">${rows}</div></div><div class="rb-hint">Очки уже в общем счёте · Пробел — в лобби</div></div>`;
}

function animateCounts(node) {
  node.querySelectorAll('.rb-count').forEach((c) => {
    countUp(c, Number(c.getAttribute('data-from')), Number(c.getAttribute('data-to')));
  });
}

export function render(el, rs, ctx = {}, api = {}) {
  if (!el || !rs) return;
  ensureStyle(el.ownerDocument);
  const teams = ctx.teams || [];
  const now = api && typeof api.now === 'function' ? api.now() : ctx.now || Date.now();
  const tsig = teamsSig(teams);
  const ssig = JSON.stringify(totals(rs, ctx));
  const q = cur(rs);
  // bed under the question timers (main, practices, tiebreak); off on hold, topics, answers, intro, summary
  const timed = (rs.phase === 'question' || rs.phase === 'tbq') && !rs.hold && now < rs.deadline;
  switch (rs.phase) {
    case 'empty':
      mount(el, 'r5|empty', '<div class="rb rb-r5"><div class="rb-center"><h1 class="rb-title">Битва поколений · ставки</h1><p class="rb-sub">Вопросы не загружены — проверьте content/final.json</p></div></div>');
      break;
    case 'intro':
      mount(el, `r5|intro|${ctx.live ? 1 : 0}|${rs.qs.length}`, introHtml(rs, ctx));
      break;
    case 'topic':
      mount(el, `r5|topic|${rs.i}|${rs.p ? 'p' : ''}|${ctx.live ? 1 : 0}|${tsig}`, topicHtml(rs, q, ctx));
      el.firstElementChild.querySelectorAll('[data-team]').forEach((n) => {
        const b = rs.bets[n.getAttribute('data-team')];
        n.classList.toggle('is-on', !!b);
        const v = n.querySelector('.rb-chip-bet');   // practice: the bet itself is shown
        if (v && v.textContent !== (b ? String(b.bet) : '')) v.textContent = b ? String(b.bet) : '';
      });
      break;
    case 'oprac':
      mount(el, `r5|oprac|${rs.i}`, opracHtml(rs));
      break;
    case 'question': {
      const root = mount(el, `r5|q|${rs.i}|${rs.p || ''}|${rs.openedAt}|${ctx.live ? 1 : 0}|${tsig}`, questionHtml(rs, q, ctx));
      patch(el.firstElementChild, '.rb-top .rb-end', rs.hold ? `hold${rs.deadline - rs.hold}` : String(rs.deadline), qRing(rs, q, now));
      if (root) startTicker(root, api);
      el.firstElementChild.querySelectorAll('[data-team]').forEach((n) => n.classList.toggle('is-on', !!rs.answers[n.getAttribute('data-team')]));
      break;
    }
    case 'reveal': {
      mount(el, `r5|r|${rs.i}|${rs.p || ''}|${rs.mode}|${tsig}`, revealHtml(rs, q));
      const node = patch(el.firstElementChild, '.rb-betcol', JSON.stringify([rs.marks, ssig]), betRowsHtml(rs, q, ctx));
      if (node) animateCounts(node);
      break;
    }
    case 'tbintro':
      mount(el, `r5|tbi|${rs.tbi}|${tsig}|${rs.tbTeams}`, tbIntroHtml(rs, ctx));
      break;
    case 'tbq': {
      const root = mount(el, `r5|tbq|${rs.tbi}|${rs.openedAt}|${ctx.live ? 1 : 0}|${tsig}`, tbqHtml(rs, ctx, now));
      if (root) startTicker(root, api);
      el.firstElementChild.querySelectorAll('[data-team]').forEach((n) => n.classList.toggle('is-on', !!rs.answers[n.getAttribute('data-team')]));
      break;
    }
    case 'tbreveal':
      mount(el, `r5|tbr|${rs.tbi}|${rs.mode}|${tsig}`, tbRevealHtml(rs));
      patch(el.firstElementChild, '.rb-bets', JSON.stringify(rs.marks), tbRowsHtml(rs, ctx));
      break;
    default:   // done (and 'final' of an old save)
      mount(el, `r5|done|${tsig}|${JSON.stringify([rs.pts, ctx.manual || {}])}`, doneHtml(rs, teams, ctx.manual || {}));
  }
  syncBed(el, rs, '__r5bed', timed);
}
