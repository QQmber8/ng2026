// Round 2 — «Битва поколений» (Kahoot-style quiz).
// intro («как отвечать») -> practice question (15 s, not counted; phones mode only, if content has `practice`)
// -> question (20 s, captains answer on phones) -> reveal -> ... -> done.
// The practice uses the normal phases with rs.p = true and rs.i = -1; cur(rs) is the question on screen.
// Pure part (init/reduce/done/publicPhone/phoneFor/publicHost/answered) runs in Node; render() needs a DOM.
import {
  esc, safeColor, emojiSplit, ringHtml, mount, patch, startTicker, teamsSig,
  chipHtml, optionsHtml, miniBadge, ensureStyle, musicTrouble, fitQuestion, phoneChoiceHtml, stepsHtml,
  heldRingHtml, SILENT_MS, ytVolume,
} from './ui-b.js';
import { syncBed, startBed, isBedMuted } from './bed.js';

export const id = 'r2';
export const title = 'Битва поколений';
export const usesPhones = true;
export const keys = {
  ' ': 'r2/next', 'Enter': 'r2/next',
  'x': 'r2/spare', 'X': 'r2/spare', 'ч': 'r2/spare', 'Ч': 'r2/spare',
  'r': 'r2/replay', 'R': 'r2/replay', 'к': 'r2/replay', 'К': 'r2/replay',
  'b': 'r2/bed', 'B': 'r2/bed', 'и': 'r2/bed', 'И': 'r2/bed',
};
// bottom key strip (CHANGES fix-A1 8); the shell adds P / R / S / Esc / H
export function keyHints(rs, c = {}) {
  return ['Пробел — дальше', ...(c.live ? ['1–4 — очко команде'] : []), 'X — запасная запись / вопрос', 'B — фоновая музыка'];
}

export const QUESTION_MS = 20000;
export const STEP_GUARD_MS = 700;    // a second "next" this soon after a step is a double press: ignored
export const EARLY_CLOSE_MS = 1500;  // "next" may close an open question only after this
export const PTS_CORRECT = 2;
export const PTS_FASTEST = 1;
export const PRACTICE_MS = 15000;
// Audio question (battle 08.12): the clip plays to its end first, the 20 s start when it ends (render reports
// r2/tick {clock:{tok,on:true}} when it sounds and {on:false} when it is over). A clip that has not started
// LOAD_CAP_MS after the opening never blocks: the 20 s start then. Answers are taken during the clip too.
export const LOAD_CAP_MS = 6000;
export const CLIP_SLACK_MS = 6000;   // the clip sounded but its end was never reported: start the 20 s after dur + this
// Background song (optional quiz.json `bgm` on a non-audio question): quiet, under the open question only.
export const BGM_VOLUME = 35;
export const BGM_DUR_S = 240;
export const PAUSE_TEXT = 'Пауза — время стоит. Ведущий скоро продолжит';

// Audience (`for` in quiz.json) only balances the order and picks a spare of the same group; it is never shown.
const AUD = new Set(['old', 'adult', 'young', 'kid', 'all']);
const LETTERS = 'ABCD';

const same = (rs) => ({ rs, score: [] });

function cleanQ(q, k, seen) {
  if (!q || typeof q.q !== 'string' || !Array.isArray(q.options) || q.options.length !== 4) return null;
  if (!Number.isInteger(q.correct) || q.correct < 0 || q.correct > 3) return null;
  let qid = String(q.id || `q${k + 1}`);
  while (seen.has(qid)) qid += '_';
  seen.add(qid);
  const clip = q.clip && typeof q.clip.yt === 'string' && q.clip.yt ? q.clip : null;
  let type = ['text', 'emoji', 'audio'].includes(q.type) ? q.type : 'text';
  if (type === 'audio' && !clip) type = 'text';   // clip not filled yet -> plain text question
  return {
    id: qid, for: AUD.has(q.for) ? q.for : 'all', topic: String(q.topic || '').trim().slice(0, 40), type, lang: q.lang === 'kz' ? 'kz' : 'ru',
    q: q.q, options: q.options.map((o) => String(o)), correct: q.correct, clip,
    bgm: type === 'audio' ? null : cleanBgm(q.bgm),
  };
}

// quiz.json `bgm`: {yt, start?, alts?:[id], altStarts?:[sec]} -> {yt, start, alts, starts:{id:sec}} | null
export function cleanBgm(b) {
  const okId = (x) => typeof x === 'string' && /^[A-Za-z0-9_-]{6,20}$/.test(x);
  if (!b || !okId(b.yt)) return null;
  const alts = (Array.isArray(b.alts) ? b.alts : []).filter(okId);
  const starts = {};
  alts.forEach((x) => {
    const k = b.alts.indexOf(x);
    const v = Array.isArray(b.altStarts) ? Number(b.altStarts[k]) : NaN;
    if (Number.isFinite(v) && v >= 0) starts[x] = v;
  });
  const st = Number(b.start);
  return { yt: b.yt, start: Number.isFinite(st) && st >= 0 ? st : 0, alts, starts };
}

// content.practice: {q, options[4], correct, timeSec?} -> warm-up question (never scored)
function cleanPractice(p) {
  if (!p || typeof p.q !== 'string' || !Array.isArray(p.options) || p.options.length !== 4) return null;
  if (!Number.isInteger(p.correct) || p.correct < 0 || p.correct > 3) return null;
  const sec = Number(p.timeSec);
  return {
    id: String(p.id || 'p0'), for: 'all', topic: 'Тренировка', type: 'text', lang: p.lang === 'kz' ? 'kz' : 'ru',
    q: p.q, options: p.options.map((o) => String(o)), correct: p.correct, clip: null,
    ms: Number.isFinite(sec) && sec >= 5 && sec <= 60 ? Math.round(sec * 1000) : PRACTICE_MS,
  };
}

// the question on screen: the practice one or qs[i]
export function cur(rs) { return rs.p ? rs.practice : rs.qs[rs.i]; }
const qTotal = (rs) => (rs.p && rs.practice ? rs.practice.ms : QUESTION_MS);

// Alternate audiences (старшие / молодёжь / дети …), keeping order inside each group.
export function interleave(qs) {
  const groups = new Map();
  for (const q of qs) {
    if (!groups.has(q.for)) groups.set(q.for, []);
    groups.get(q.for).push(q);
  }
  const lists = [...groups.values()];
  const out = [];
  for (let k = 0; out.length < qs.length; k++) for (const l of lists) if (k < l.length) out.push(l[k]);
  return out;
}

export function init(content) {
  const raw = content && Array.isArray(content.questions) ? content.questions : [];
  const seen = new Set();
  const main = [];
  const spares = [];
  let bad = 0;
  raw.forEach((q, k) => {
    const c = cleanQ(q, k, seen);
    if (!c) { bad++; return; }
    (q.spare ? spares : main).push(c);
  });
  const qs = interleave(main);
  return {
    phase: qs.length ? 'intro' : 'empty', i: -1, qs, spares, bad,
    at: 0, openedAt: 0, deadline: 0, answers: {}, n: 0,
    mode: null, marks: [], fastest: null, pts: {}, alt: 0, plays: 0, failed: null,
    practice: content ? cleanPractice(content.practice) : null, p: false, bed: 0, hold: 0,
  };
}

// one play request (question opened / X / R); "every recording failed" is reported for it by render
export function runTok(rs) { return `${rs.openedAt}|${rs.alt || 0}|${rs.plays || 0}`; }

// Audio question: which recording plays ([yt, ...alts][alt]); later ones stay automatic fallbacks.
export function clipFrom(clip, alt = 0) {
  const ids = [clip.yt, ...(Array.isArray(clip.alts) ? clip.alts : [])];
  const k = Math.max(0, Math.min(Number(alt) || 0, ids.length - 1));
  return { ...clip, yt: ids[k], alts: ids.slice(k + 1) };
}

function isAudio(q) { return !!(q && q.type === 'audio' && q.clip); }

export function altsLeft(rs) {
  const q = cur(rs);
  if (rs.failed === runTok(rs)) return 0;
  return isAudio(q) ? Math.max(0, (Array.isArray(q.clip.alts) ? q.clip.alts.length : 0) - (rs.alt || 0)) : 0;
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

// question timer: an audio question waits for its clip (rs.wait) — capAt = the loading cap; deadline is
// provisional while waiting (cap + 20 s) and becomes "end of the clip + 20 s" when the clip is over
function timer(q, now) {
  return isAudio(q)
    ? { wait: true, capAt: now + LOAD_CAP_MS, heard: null, heardAt: 0, deadline: now + LOAD_CAP_MS + QUESTION_MS }
    : { wait: false, capAt: 0, heard: null, heardAt: 0, deadline: now + QUESTION_MS };
}

function open(rs, i, ctx) {
  return {
    ...rs, phase: 'question', i, p: false, hold: 0, at: ctx.now, openedAt: ctx.now, ...timer(rs.qs[i], ctx.now),
    answers: {}, n: 0, mode: null, marks: [], fastest: null, alt: 0, plays: 0, failed: null,
  };
}

const clipMs = (q) => Math.max(1, Number(q && q.clip && q.clip.dur) || 12) * 1000;   // music.js default dur 12 s
const capOf = (rs) => (Number(rs.capAt) > 0 ? rs.capAt : rs.deadline - QUESTION_MS);   // saves before 08.12 battle
const runTimer = (rs, ctx) => ({ ...rs, wait: false, deadline: ctx.now + QUESTION_MS });

// tick: {clock:{tok, on}} from render for this play: on = the clip sounds, off = it is over -> the 20 s start.
// No clip by the cap, or a clip whose end never came (dur + CLIP_SLACK_MS after it started) -> the 20 s start too.
// While the host holds the game (pause / scoreboard) nothing moves.
function tick(rs, a, ctx) {
  if (rs.phase !== 'question' || rs.hold) return same(rs);
  let nrs = rs;
  if (rs.wait) {
    const c = a.clock;
    const mine = !!c && c.tok === runTok(rs);
    if (mine && c.on && rs.heard !== c.tok) nrs = { ...rs, heard: c.tok, heardAt: ctx.now };
    else if (mine && !c.on && rs.heard === c.tok) nrs = runTimer(rs, ctx);
    else if (!rs.heard && ctx.now >= capOf(rs)) nrs = runTimer(rs, ctx);
    else if (rs.heard && ctx.now >= (rs.heardAt || 0) + clipMs(cur(rs)) + CLIP_SLACK_MS) nrs = runTimer(rs, ctx);
    if (nrs.wait) return nrs === rs ? same(rs) : { rs: nrs, score: [] };
  }
  if (ctx.now >= nrs.deadline) return close(nrs, ctx);
  return nrs === rs ? same(rs) : { rs: nrs, score: [] };
}

// Host hold (shell: P pause, scoreboard): {type:'r2/hold', on}. Timers freeze; on release every running
// time is shifted by the held time. Phones show «Пауза» and no answer is taken while held.
function unhold(rs, ctx) {
  const d = Math.max(0, (ctx.now || 0) - rs.hold);
  const sh = (t) => (Number(t) > 0 ? t + d : t);
  return { ...rs, hold: 0, deadline: sh(rs.deadline), capAt: sh(rs.capAt), heardAt: sh(rs.heardAt) };
}

function hold(rs, a, ctx) {
  if (a && a.on) return rs.hold ? same(rs) : { rs: { ...rs, hold: ctx.now || 1 }, score: [] };
  return rs.hold ? { rs: unhold(rs, ctx), score: [] } : same(rs);
}

function openPractice(rs, ctx) {
  return { ...open(rs, -1, ctx), p: true, wait: false, deadline: ctx.now + rs.practice.ms };
}

function close(rs, ctx) {
  const q = cur(rs);
  const right = Object.entries(rs.answers)
    .filter(([, a]) => a.choice === q.correct)
    .sort((a, b) => a[1].at - b[1].at || a[1].n - b[1].n)
    .map(([t]) => t);
  const live = !!ctx.live;
  if (rs.p) return { rs: { ...rs, phase: 'reveal', at: ctx.now, mode: live ? 'live' : 'phones', marks: right, fastest: null }, score: [] };
  const fastest = !live && right.length ? right[0] : null;
  const score = right.map((team) => ({ team, pts: PTS_CORRECT, note: q.id }));
  if (fastest) score.push({ team: fastest, pts: PTS_FASTEST, note: `${q.id} ⚡` });
  const nrs = { ...rs, phase: 'reveal', at: ctx.now, mode: live ? 'live' : 'phones', marks: right, fastest };
  return { rs: tally(nrs, score), score };
}

function next(rs0, ctx) {
  if (rs0.phase === 'empty' || rs0.phase === 'done') return same(rs0);
  if (recent(ctx, rs0.at, STEP_GUARD_MS)) return same(rs0);
  const rs = rs0.hold ? unhold(rs0, ctx) : rs0;   // the host goes on from a hold: release it first
  if (rs.phase === 'intro') return { rs: rs.practice && !ctx.live ? openPractice(rs, ctx) : open(rs, 0, ctx), score: [] };
  if (rs.phase === 'question') return recent(ctx, rs.openedAt, EARLY_CLOSE_MS) ? same(rs0) : close(rs, ctx);
  if (rs.phase === 'reveal') {
    return { rs: rs.i + 1 < rs.qs.length ? open(rs, rs.i + 1, ctx) : { ...rs, phase: 'done', at: ctx.now }, score: [] };
  }
  return same(rs0);
}

function phone(rs, a, ctx) {
  if (ctx.live || rs.phase !== 'question' || rs.hold || a.kind !== 'answer') return same(rs);
  const q = cur(rs);
  const p = a.payload || {};
  if (p.qid !== q.id || !hasTeam(ctx, a.team) || rs.answers[a.team]) return same(rs);
  const choice = p.value ?? p.choice;
  if (!Number.isInteger(choice) || choice < 0 || choice >= q.options.length) return same(rs);
  const at = Number.isFinite(a.at) ? a.at : ctx.now;
  if (!rs.wait && (at > rs.deadline || ctx.now > rs.deadline)) return same(rs);   // during the clip: always open
  const answers = { ...rs.answers, [a.team]: { choice, at, n: rs.n } };
  const nrs = { ...rs, answers, n: rs.n + 1 };
  if ((ctx.teams || []).every((t) => answers[t.id])) return close(nrs, ctx);
  return { rs: nrs, score: [] };
}

// Live mode (or host switched to live): toggle a team as correct on the reveal, ±2 at once.
function award(rs, a, ctx) {
  if (rs.p || rs.phase !== 'reveal' || !(rs.mode === 'live' || ctx.live) || !hasTeam(ctx, a.team)) return same(rs);
  const q = cur(rs);
  const team = a.team;
  if (rs.marks.includes(team)) {
    const score = [{ team, pts: -PTS_CORRECT, note: `${q.id} снято` }];
    let fastest = rs.fastest;
    if (fastest === team) { score.push({ team, pts: -PTS_FASTEST, note: `${q.id} ⚡ снято` }); fastest = null; }
    return { rs: tally({ ...rs, marks: rs.marks.filter((t) => t !== team), fastest }, score), score };
  }
  const score = [{ team, pts: PTS_CORRECT, note: q.id }];
  return { rs: tally({ ...rs, marks: [...rs.marks, team] }, score), score };
}

// Host replaces the open question with a spare one (bad clip, everyone knows it…): fresh 20 s.
// Audio question first: X = the next recording of the clip (fresh 20 s, answers kept).
function spare(rs, ctx) {
  if (rs.phase !== 'question' || rs.p) return same(rs);
  if (altsLeft(rs) > 0) {
    return { rs: { ...rs, hold: 0, alt: (rs.alt || 0) + 1, plays: (rs.plays || 0) + 1, at: ctx.now, openedAt: ctx.now, ...timer(cur(rs), ctx.now) }, score: [] };
  }
  if (!rs.spares.length) return same(rs);
  const now = rs.qs[rs.i];
  let k = rs.spares.findIndex((s) => s.for === now.for);
  if (k < 0) k = 0;
  const qs = rs.qs.slice();
  qs[rs.i] = rs.spares[k];
  return { rs: open({ ...rs, qs, spares: rs.spares.filter((_, j) => j !== k) }, rs.i, ctx), score: [] };
}

export function reduce(rs, action, ctx = {}) {
  const type = String((action && action.type) || '');
  const verb = type.slice(type.indexOf('/') + 1);
  if (verb === 'next') return next(rs, ctx);
  if (verb === 'tick' || verb === 'clock') return tick(rs, action || {}, ctx);
  if (verb === 'phone') return phone(rs, action, ctx);
  if (verb === 'award') return award(rs, action, ctx);
  if (verb === 'spare') return spare(rs, ctx);
  if (verb === 'hold') return hold(rs, action, ctx);
  // B: background music on / off — the host page toggles it in render when this counter moves
  if (verb === 'bed') return { rs: { ...rs, bed: (rs.bed || 0) + 1 }, score: [] };
  if (verb === 'failed') {
    const ok = (rs.phase === 'question' || rs.phase === 'reveal') && isAudio(cur(rs)) && action.tok === runTok(rs) && rs.failed !== action.tok;
    if (!ok) return same(rs);
    const nrs = { ...rs, failed: action.tok };
    // the clip broke after it had started: the 20 s start now (before it started: the loading cap decides)
    return { rs: rs.phase === 'question' && rs.wait && !rs.hold && rs.heard === action.tok ? runTimer(nrs, ctx) : nrs, score: [] };
  }
  if (verb === 'replay') {
    // R: play the clip again (question or answer screen). A running timer is not touched; while the question
    // still waits for the clip, the wait starts again (the 20 s start after the replayed clip, cap 6 s).
    if (!((rs.phase === 'question' || rs.phase === 'reveal') && isAudio(cur(rs)))) return same(rs);
    const nrs = { ...rs, plays: (rs.plays || 0) + 1 };
    if (rs.phase === 'question' && rs.wait) Object.assign(nrs, { heard: null, heardAt: 0, capAt: ctx.now + LOAD_CAP_MS, deadline: ctx.now + LOAD_CAP_MS + QUESTION_MS });
    return { rs: nrs, score: [] };
  }
  return same(rs);
}

export function done(rs) {
  return !!rs && (rs.phase === 'done' || rs.phase === 'empty');
}

export function answered(rs) {
  return rs && rs.phase === 'question' ? Object.keys(rs.answers) : [];
}

function rightText(q) {
  return `Правильный ответ: ${LETTERS[q.correct]} — ${q.options[q.correct]}`;
}

// Per-team phone view. team=null gives the generic view (same for every phone).
export function phoneFor(rs, ctx = {}, team = null) {
  const q = cur(rs);
  switch (rs.phase) {
    case 'intro': return { view: 'wait', text: rs.practice && !ctx.live ? 'Битва поколений — сначала тренировочный вопрос, он не в счёт' : 'Битва поколений — скоро первый вопрос' };
    case 'question':
      if (ctx.live) return { view: 'wait', text: 'Отвечаем вслух — смотрите на экран' };
      if (rs.hold) return { view: 'wait', text: PAUSE_TEXT };
      // while the clip plays: no countdown on the phone (msLeft null), the buttons already work
      return {
        view: 'choice', qid: q.id, n: 4, msLeft: rs.wait ? null : Math.max(0, rs.deadline - (ctx.now || 0)),
        mine: team && rs.answers[team] ? rs.answers[team].choice : null,
        ...(rs.wait ? { hint: 'Слушаем песню — отвечать можно уже сейчас' } : {}),
      };
    case 'reveal': {
      if (rs.p) {
        if (team && rs.answers[team]) return { view: 'result', text: 'Тренировка: ответ дошёл ✓ Сейчас начнём по-настоящему', tone: 'good' };
        return { view: 'result', text: `Тренировка (не в счёт). ${rightText(q)}. Сейчас начнём`, tone: 'neutral' };
      }
      if (!team) return { view: 'result', text: rightText(q), tone: 'neutral' };
      if (rs.marks.includes(team)) {
        const fast = rs.fastest === team;
        return { view: 'result', text: `+${PTS_CORRECT + (fast ? PTS_FASTEST : 0)} · правильно${fast ? ' ⚡ быстрее всех' : ''}`, tone: 'good' };
      }
      if (rs.mode === 'live') return { view: 'result', text: rightText(q), tone: 'neutral' };
      if (rs.answers[team]) return { view: 'result', text: `0 · неправильно. ${rightText(q)}`, tone: 'bad' };
      return { view: 'result', text: `Нет ответа. ${rightText(q)}`, tone: 'neutral' };
    }
    case 'done': return { view: 'wait', text: 'Раунд окончен' };
    default: return { view: 'wait', text: 'Битва поколений' };
  }
}

export function publicPhone(rs, ctx = {}) {
  return phoneFor(rs, ctx, null);
}

// For the host remote (battle 08.12): now = what is on the TV (≤ 60), say = what the host says aloud (≤ 160).
// Goes to every phone: never the answer.
export function hostLines(rs, ctx = {}) {
  const live = !!ctx.live;
  const n = rs.qs.length;
  if (rs.phase === 'intro') {
    return { now: 'Правила раунда «Битва поколений»', say: live ? 'Отвечаем вслух. Верно — 2 очка. Пробел — первый вопрос.' : `${n} вопросов. Капитан отвечает на телефоне: 20 секунд, верно — 2 очка, самые быстрые — ещё 1. Сначала тренировка.` };
  }
  if (rs.phase === 'question') {
    if (rs.hold) return { now: 'Пауза', say: 'Пауза: время стоит, ответы не принимаются.' };
    if (rs.p) return { now: 'Тренировочный вопрос · не в счёт', say: 'Тренировка: капитаны, нажмите любой ответ на телефоне — проверим, что всё работает.' };
    const head = `Вопрос ${rs.i + 1} из ${n}`;
    if (rs.wait) return { now: `${head} · играет песня`, say: 'Слушаем песню. Отвечать можно уже сейчас — 20 секунд пойдут, когда песня закончится.' };
    if (live) return { now: head, say: 'Отвечаем вслух. Потом отметьте клавишами 1–4, кто ответил верно.' };
    return { now: head, say: 'Капитаны, ответ на телефоне — 20 секунд. Нажали — поменять нельзя.' };
  }
  if (rs.phase === 'reveal') {
    if (rs.p) return { now: 'Тренировка · кто ответил', say: 'Все ответы дошли? Тогда по-настоящему! Пробел — первый вопрос.' };
    if (rs.mode === 'live') return { now: 'Ответ на экране', say: 'Отметьте клавишами 1–4 команды, которые ответили верно: +2 каждой.' };
    return { now: 'Ответ на экране', say: 'Кто угадал — +2, самые быстрые — ещё +1.' };
  }
  if (rs.phase === 'done') return { now: 'Итоги раунда', say: 'Дальше — та же игра, но со ставками. Пробел — правила ставок.' };
  return { now: 'Битва поколений', say: '' };
}

export function publicHost(rs, ctx = {}) {
  const q = cur(rs);
  return {
    round: 'r2', phase: rs.phase, n: rs.p ? 0 : rs.i + 1, total: rs.qs.length,
    ...hostLines(rs, ctx), hold: !!rs.hold, wait: !!(rs.phase === 'question' && rs.wait),
    topic: q && q.topic ? q.topic : null, practice: !!rs.p, q: q ? q.q : null,
    // goes to every phone: the answer only after the reveal
    answer: q && rs.phase === 'reveal' ? `${LETTERS[q.correct]} — ${q.options[q.correct]}` : null,
    answered: answered(rs), marks: rs.marks.slice(), spares: rs.spares.length,
  };
}

// ---------------------------------------------------------------- DOM

// audio row: while the clip plays the timer waits; then the 20 s run
function audText(wait) {
  return wait ? 'Слушаем · <span class="rb-dim">отвечать можно уже сейчас · R — ещё раз</span>' : 'Время пошло · <span class="rb-dim">R — ещё раз</span>';
}

function promptHtml(q, small, wait = false) {
  const s = small ? ' is-small' : '';
  if (q.type === 'emoji') {
    const { emoji, text } = emojiSplit(q.q);
    if (emoji) return `${text ? `<p class="rb-cap">${esc(text)}</p>` : ''}<div class="rb-emoji${s}">${esc(emoji)}</div>`;
  }
  // answer screen (small): no «Слушаем» row — the room it takes goes to the question text (R still replays)
  const audio = q.type === 'audio' && !small
    ? `<div class="rb-aud"><div class="rb-audio"><span class="rb-eq"><i></i><i></i><i></i><i></i></span><span data-aud-t>${audText(wait)}</span></div><div class="rb-err" data-err></div></div>`
    : '';
  return `${audio}<h2 class="rb-q${s}" lang="${q.lang === 'kz' ? 'kk' : 'ru'}">${esc(q.q)}</h2>`;
}

function topHtml(rs, q, right) {
  const kick = rs.p
    ? '<div class="rb-kicker">Тренировка</div>'
    : `<div class="rb-kicker">Вопрос ${rs.i + 1} <span class="rb-of">/ ${rs.qs.length}</span></div>`;
  const pill = rs.p ? '<div class="rb-pill is-soft">не в счёт</div>' : q.topic ? `<div class="rb-pill">${esc(q.topic)}</div>` : '<div></div>';
  return `<header class="rb-top is-3">${kick}${pill}<div class="rb-end">${right}</div></header>`;
}

function introHtml(rs, ctx) {
  const n = rs.qs.length;
  const sub = `${n} вопросов обо всём — от мультиков до хитов. В конце — ещё несколько вопросов, но со ставками`;
  if (ctx.live) {
    return `<div class="rb rb-r2"><div class="rb-center">
<div class="rb-eyebrow">Раунд · ${n} вопросов</div>
<h1 class="rb-title">Битва поколений</h1>
<div class="rb-orn">✦</div>
<p class="rb-sub">${esc(sub)}</p>
<div class="rb-rules"><div class="rb-rule">Живой режим: <b>отвечаем вслух</b></div><div class="rb-rule">Правильно — <b>+2</b></div></div></div>
<div class="rb-hint">Пробел — первый вопрос${rs.bad ? ` · пропущено ошибочных вопросов: ${rs.bad}` : ''}</div></div>`;
  }
  const steps = stepsHtml([
    'Капитан жмёт ответ на телефоне — <b>20 секунд</b>',
    'Верно — <b>2 очка</b>, самые быстрые — ещё <b>+1</b>',
    'Нажали — ответ принят, <b>поменять нельзя</b>',
  ]);
  return `<div class="rb rb-r2"><div class="rb-howto"><div class="rb-howto-l">
<div class="rb-eyebrow">Раунд · ${n} вопросов</div>
<h1 class="rb-title">Битва поколений</h1>
<p class="rb-sub">${esc(sub)}</p>
<div class="rb-label">Как отвечать</div>${steps}</div>
${phoneChoiceHtml()}</div>
<div class="rb-hint">Пробел — ${rs.practice ? 'тренировочный вопрос (не в счёт)' : 'первый вопрос'}${rs.bad ? ` · пропущено ошибочных вопросов: ${rs.bad}` : ''}</div></div>`;
}

// the ring of the question: counting, or full and pulsing while an audio question waits for its clip
function qRingHtml(rs, now) {
  if (rs.hold) return heldRingHtml(rs.wait ? QUESTION_MS : rs.deadline - rs.hold, qTotal(rs));
  if (!rs.wait) return ringHtml(rs.deadline, qTotal(rs), now);
  return `<div class="rb-ring is-wait" data-wait="1" title="ждём музыку"><svg viewBox="0 0 120 120" aria-hidden="true"><circle class="rb-ring-bg" cx="60" cy="60" r="52"/><circle class="rb-ring-fg" cx="60" cy="60" r="52" style="animation:none"/></svg><span class="rb-ring-n">${Math.round(QUESTION_MS / 1000)}</span></div>`;
}

function questionHtml(rs, q, ctx, now) {
  const teams = ctx.teams || [];
  const foot = ctx.live
    ? '<div class="rb-note">Живой режим · отвечаем вслух</div>'
    : teams.map((t) => chipHtml(t)).join('');
  return `<div class="rb rb-r2">${topHtml(rs, q, qRingHtml(rs, now))}
<main class="rb-main">${promptHtml(q, false, !!rs.wait)}</main>
${optionsHtml(q.options)}
<footer class="rb-foot">${foot}</footer></div>`;
}

function resultsHtml(rs, q, teams) {
  const live = rs.mode === 'live';
  return teams.map((t, k) => {
    const a = rs.answers[t.id];
    const good = rs.p ? !!a : rs.marks.includes(t.id);
    const fast = rs.fastest === t.id;
    let line;
    if (rs.p) {
      line = a ? `${miniBadge(a.choice)}<span>ответ дошёл ✓</span>` : '<span>нет ответа</span>';
    } else if (live) {
      line = `<span class="rb-key">${k + 1}</span><span>${good ? '✓ верно' : 'не отмечено'}</span>${good ? `<span class="rb-pts">+${PTS_CORRECT}</span>` : ''}`;
    } else if (!a) {
      line = '<span>нет ответа</span><span class="rb-pts rb-dim">0</span>';
    } else {
      line = `${miniBadge(a.choice)}<span>${good ? '✓' : '✗'}</span>${good
        ? `<span class="rb-pts">+${PTS_CORRECT}${fast ? ` <span class="rb-bolt">⚡+${PTS_FASTEST}</span>` : ''}</span>`
        : '<span class="rb-pts rb-dim">0</span>'}`;
    }
    return `<div class="rb-res${good ? ' is-good' : ''}" style="--tc:${safeColor(t.color)};animation-delay:${k * 0.12}s">
<div class="rb-res-name"><span class="rb-dot"></span><span>${esc(t.name)}</span></div><div class="rb-res-line">${line}</div></div>`;
  }).join('');
}

function revealHtml(rs, q) {
  const live = rs.mode === 'live' && !rs.p ? ' · 1–4 — отметить правильные команды' : '';
  const hint = rs.p
    ? '<div class="rb-go">Все готовы — поехали! <span class="rb-dim">Пробел — первый вопрос</span></div>'
    : `<div class="rb-hint">Пробел — ${rs.i + 1 < rs.qs.length ? 'следующий вопрос' : 'итоги раунда'}${live}</div>`;
  return `<div class="rb rb-r2">${topHtml(rs, q, '')}
<main class="rb-main">${promptHtml(q, true)}</main>
${optionsHtml(q.options, { right: q.correct, cls: 'is-compact' })}
<section class="rb-results"></section>
${hint}</div>`;
}

// ctx.manual (flow A 5): manual points given while this round was on — part of «за раунд»
function doneHtml(rs, teams, manual = {}) {
  const rows = teams
    .map((t, k) => ({ t, p: (rs.pts[t.id] || 0) + (Number(manual[t.id]) || 0), k }))
    .sort((a, b) => b.p - a.p || a.k - b.k)
    .map(({ t, p }, k) => `<div class="rb-row is-new" style="--tc:${safeColor(t.color)};animation-delay:${k * 0.15}s"><span class="rb-place">${k + 1}</span><span>${esc(t.name)}</span><span class="rb-score">${p}</span></div>`)
    .join('');
  return `<div class="rb rb-r2"><div class="rb-center">
<div class="rb-eyebrow">Битва поколений</div><h1 class="rb-title is-mid">Итоги раунда</h1>
<div class="rb-table">${rows}</div></div><div class="rb-hint">Очки уже в общем счёте · Пробел — вопросы со ставками</div></div>`;
}

// one play request of the audio question on screen (render plays the clip once per token)
function audioTok(rs) {
  const q = cur(rs);
  return `${q.id}@${rs.openedAt}#${rs.alt || 0}#${rs.plays || 0}`;
}

function playerState(music) {
  if (!music || typeof music.status !== 'function') return null;
  try { const st = music.status(); return st ? st.state : null; } catch { return null; }
}
const heard = (music) => playerState(music) === 'playing';

function syncAudio(el, rs, api) {
  const music = api && api.music;
  if (!music) return;
  const q = cur(rs);
  const on = isAudio(q) && (rs.phase === 'question' || rs.phase === 'reveal');
  // token changes on a new question / spare (openedAt), the next recording (alt) and R (plays)
  const want = on ? audioTok(rs) : null;
  if (want) {
    if (el.__r2audio === want) return;
    // held (P / scoreboard, also a page reload under the pause): no new clip — it starts on the render after the release
    if (rs.hold) return;
    const prev = el.__r2audio;
    el.__r2audio = want;
    // answer screen: play only for R pressed there, not after a page reload
    if (rs.phase === 'reveal' && !(typeof prev === 'string' && prev.startsWith(`${q.id}@${rs.openedAt}#`))) return;
    el.__r2req = Date.now();
    try { const p = music.play(clipFrom(q.clip, rs.alt)); if (p && p.catch) p.catch(() => {}); } catch (e) { /* music module reports its own errors */ }
  } else if (el.__r2audio && (rs.phase === 'question' || rs.phase === 'done' || rs.phase === 'intro')) {
    el.__r2audio = null;   // a new non-audio question: silence the previous clip
    try { if (music.stop) music.stop(); } catch (e) { /* ignore */ }
  }
}

function troubleHtml(rs) {
  const x = altsLeft(rs) > 0 ? 'запасная запись' : rs.spares.length ? 'запасной вопрос' : '';
  return `Не играет — ${x ? `<kbd>X</kbd>: ${x} · ` : ''}<kbd>R</kbd>: ещё раз`;
}

// Red "не играет" line on an audio question (fix-B): checked every 250 ms while this question is on screen.
// Reads the latest state from el.__r2rs (R does not rebuild the node).
function watchAudio(root, el, api, now0) {
  const node = root.querySelector('[data-err]');
  if (!node) return;
  const win = root.ownerDocument.defaultView;
  const skew = now0 - Date.now();                 // round clock (api.now) vs wall clock
  let shown = '';
  const upd = () => {
    const rs = el.__r2rs;
    if (!rs || rs.phase !== 'question') return;
    const tok = runTok(rs);
    const tr = Date.now() + skew < rs.deadline ? musicTrouble(api && api.music, el.__r2req || 0) : null;
    if (tr === 'failed' && rs.failed !== tok && el.__r2sent !== tok && api && typeof api.dispatch === 'function') {
      el.__r2sent = tok;                           // once per play: X then skips the recordings that already failed
      win.setTimeout(() => api.dispatch({ type: 'r2/failed', tok }), 0);
    }
    // the clip of this question sounds -> report it once per play request; when it is over (fragment end,
    // or stopped / nothing loaded after it played) -> report the end: the 20 s start then
    const mine = el.__r2audio === audioTok(rs) && api && typeof api.dispatch === 'function';
    if (mine && rs.wait && !rs.hold && el.__r2clock !== tok && heard(api.music)) {
      el.__r2clock = tok;
      win.setTimeout(() => api.dispatch({ type: 'r2/tick', clock: { tok, on: true } }), 0);
    }
    const ps = mine && rs.wait && !rs.hold && rs.heard === tok ? playerState(api.music) : null;
    if ((ps === 'ended' || ps === 'idle') && el.__r2end !== tok) {
      el.__r2end = tok;
      win.setTimeout(() => api.dispatch({ type: 'r2/tick', clock: { tok, on: false } }), 0);
    }
    const at = root.querySelector('[data-aud-t]');
    const want = audText(!!rs.wait);
    if (at && at.__t !== want) { at.__t = want; at.innerHTML = want; }
    const html = tr ? troubleHtml(tr === 'failed' ? { ...rs, failed: tok } : rs) : '';
    if (html !== shown) { shown = html; node.innerHTML = html; node.classList.toggle('is-on', !!html); node.parentNode.classList.toggle('is-err', !!html); }
  };
  upd();
  const h = win.setInterval(() => { if (!root.isConnected) { win.clearInterval(h); return; } upd(); }, 250);
}

// ---- background song (quiz.json `bgm`, battle 08.12): quiet YouTube under an open non-audio question.
// Started muted; once it plays, volume BGM_VOLUME and unmute (ui-b ytVolume: music.js has no volume option).
// Not playing within LOAD_CAP_MS (or failed) -> the synthesized bed instead. B mutes both (bed.js mute flag).
function bgmKey(rs) {
  const q = cur(rs);
  return rs.phase === 'question' && !rs.p && q && q.bgm && !isAudio(q) ? `${q.id}@${rs.openedAt}` : null;
}

export function bgmClip(b) {
  return { yt: b.yt, start: b.start || 0, dur: BGM_DUR_S, alts: (b.alts || []).slice(), starts: { ...(b.starts || {}) } };
}

function stopBgm(el, music) {
  el.__r2bgm = null;
  try {
    if (music && typeof music.fadeOut === 'function') { const p = music.fadeOut(700); if (p && p.catch) p.catch(() => {}); } else if (music && music.stop) music.stop();
  } catch { /* ignore */ }
}

function playBgm(el, rs, key, api) {
  const music = api.music;
  const root = el.firstElementChild;
  const doc = el.ownerDocument;
  const win = doc.defaultView;
  el.__r2bgm = key;
  const reqAt = Date.now();
  try { const p = music.play(bgmClip(cur(rs).bgm), { muted: true }); if (p && p.catch) p.catch(() => {}); } catch { /* status() reports it */ }
  let vol = 0;
  const h = win.setInterval(() => {
    if (el.__r2bgm !== key || !root || !root.isConnected) { win.clearInterval(h); return; }
    const ps = playerState(music);
    if (ps === 'playing') {
      if (Date.now() - vol > 1000) { vol = Date.now(); ytVolume(doc, music, BGM_VOLUME); }
      return;
    }
    // ~6 s without sound (musicTrouble counts SILENT_MS from its reqAt) or every recording failed -> the bed
    if (musicTrouble(music, reqAt + LOAD_CAP_MS - SILENT_MS)) {
      win.clearInterval(h);
      el.__r2bgmFail = key;
      el.__r2bgm = null;
      try { if (music.stop) music.stop(); } catch { /* ignore */ }
      const now = el.__r2rs;
      if (now && bgmKey(now) === key && !now.hold) startBed(root);
    }
  }, 250);
}

export function render(el, rs, ctx = {}, api = {}) {
  if (!el || !rs) return;
  ensureStyle(el.ownerDocument);
  const teams = ctx.teams || [];
  const now = api && typeof api.now === 'function' ? api.now() : ctx.now || Date.now();
  const tsig = teamsSig(teams);
  const q = cur(rs);
  el.__r2rs = rs;
  let qroot = null;
  if (rs.phase === 'empty') {
    mount(el, 'r2|empty', '<div class="rb rb-r2"><div class="rb-center"><h1 class="rb-title">Битва поколений</h1><p class="rb-sub">Вопросы не загружены — проверьте content/quiz.json</p></div></div>');
  } else if (rs.phase === 'intro') {
    mount(el, `r2|intro|${ctx.live ? 1 : 0}|${rs.qs.length}`, introHtml(rs, ctx));
  } else if (rs.phase === 'question') {
    qroot = mount(el, `r2|q|${rs.i}|${q.id}|${rs.openedAt}|${ctx.live ? 1 : 0}|${tsig}`, questionHtml(rs, q, ctx, now));
    // the clip is over: the ring starts counting; hold: the ring stands at the time left
    patch(el.firstElementChild, '.rb-top .rb-end', rs.hold ? `hold${rs.wait ? 'w' : rs.deadline - rs.hold}` : rs.wait ? 'wait' : String(rs.deadline), qRingHtml(rs, now));
    el.firstElementChild.querySelectorAll('[data-team]').forEach((n) => n.classList.toggle('is-on', !!rs.answers[n.getAttribute('data-team')]));
  } else if (rs.phase === 'reveal') {
    const rroot = mount(el, `r2|r|${rs.i}|${q.id}|${rs.mode}|${tsig}`, revealHtml(rs, q));
    patch(el.firstElementChild, '.rb-results', JSON.stringify([rs.marks, rs.fastest, rs.p ? Object.keys(rs.answers) : 0]), resultsHtml(rs, q, teams));
    if (rroot) fitQuestion(rroot);   // after the results: they take height from .rb-main
  } else {
    mount(el, `r2|done|${tsig}|${JSON.stringify([rs.pts, ctx.manual || {}])}`, doneHtml(rs, teams, ctx.manual || {}));
  }
  // music, in this order: B toggle + bed (bed only under the timer of a question without a clip and without a
  // working background song; never with YouTube; off on hold, answers, intro, summary) -> stop an old background
  // song -> the audio clip -> start this question's background song
  const music = api && api.music;
  const open = rs.phase === 'question' && (rs.hold || now) < rs.deadline;   // time stands while held
  const bk = bgmKey(rs);
  const bgmOk = !!bk && !!music && el.__r2bgmFail !== bk;
  syncBed(el, rs, '__r2bed', open && !rs.hold && !isAudio(q) && !bgmOk);
  const wantBgm = bgmOk && open && !isBedMuted() ? bk : null;
  if (el.__r2bgm && el.__r2bgm !== wantBgm) stopBgm(el, music);
  syncAudio(el, rs, api);
  // held: a background song that plays stays (the shell pauses it); a new one waits for the release (review-fix2 4)
  if (wantBgm && el.__r2bgm !== wantBgm && !rs.hold) playBgm(el, rs, wantBgm, api);
  if (qroot) { startTicker(qroot, api); watchAudio(qroot, el, api, now); fitQuestion(qroot); }
}
