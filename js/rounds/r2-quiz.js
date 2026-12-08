// Round 2 — «Битва поколений» (Kahoot-style quiz).
// intro («как отвечать») -> practice question (15 s, not counted; phones mode only, if content has `practice`)
// -> question (20 s, captains answer on phones) -> reveal -> ... -> done.
// The practice uses the normal phases with rs.p = true and rs.i = -1; cur(rs) is the question on screen.
// Pure part (init/reduce/done/publicPhone/phoneFor/publicHost/answered) runs in Node; render() needs a DOM.
import {
  esc, safeColor, emojiSplit, ringHtml, mount, patch, startTicker, teamsSig,
  chipHtml, optionsHtml, miniBadge, ensureStyle, musicTrouble, fitQuestion, phoneChoiceHtml, stepsHtml,
} from './ui-b.js';
import { syncBed } from './bed.js';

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
// Audio question: the 20 s start when the clip really plays (render reports r2/tick {clock}),
// at the latest LOAD_CAP_MS after the question opened (a dead clip never blocks the question).
export const LOAD_CAP_MS = 6000;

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
  };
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
    practice: content ? cleanPractice(content.practice) : null, p: false, bed: 0,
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

// question timer: an audio question waits for its clip (rs.wait) with the deadline of the loading cap
function timer(q, now) {
  return isAudio(q) ? { wait: true, deadline: now + LOAD_CAP_MS + QUESTION_MS } : { wait: false, deadline: now + QUESTION_MS };
}

function open(rs, i, ctx) {
  return {
    ...rs, phase: 'question', i, p: false, at: ctx.now, openedAt: ctx.now, ...timer(rs.qs[i], ctx.now),
    answers: {}, n: 0, mode: null, marks: [], fastest: null, alt: 0, plays: 0, failed: null,
  };
}

// tick: {clock:{tok, on:true}} from render = the clip of this play really sounds -> the 20 s start now
// (never later than the cap); a plain tick ends the wait at the cap and closes the question at the deadline
function tick(rs, a, ctx) {
  if (rs.phase !== 'question') return same(rs);
  let nrs = rs;
  if (rs.wait) {
    const c = a.clock;
    if (c && c.on && c.tok === runTok(rs)) nrs = { ...rs, wait: false, deadline: Math.min(rs.deadline, ctx.now + QUESTION_MS) };
    else if (ctx.now >= rs.deadline - QUESTION_MS) nrs = { ...rs, wait: false };
  }
  if (ctx.now >= nrs.deadline) return close(nrs, ctx);
  return nrs === rs ? same(rs) : { rs: nrs, score: [] };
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

function next(rs, ctx) {
  if (rs.phase === 'empty' || rs.phase === 'done') return same(rs);
  if (recent(ctx, rs.at, STEP_GUARD_MS)) return same(rs);
  if (rs.phase === 'intro') return { rs: rs.practice && !ctx.live ? openPractice(rs, ctx) : open(rs, 0, ctx), score: [] };
  if (rs.phase === 'question') return recent(ctx, rs.openedAt, EARLY_CLOSE_MS) ? same(rs) : close(rs, ctx);
  if (rs.phase === 'reveal') {
    return { rs: rs.i + 1 < rs.qs.length ? open(rs, rs.i + 1, ctx) : { ...rs, phase: 'done', at: ctx.now }, score: [] };
  }
  return same(rs);
}

function phone(rs, a, ctx) {
  if (ctx.live || rs.phase !== 'question' || a.kind !== 'answer') return same(rs);
  const q = cur(rs);
  const p = a.payload || {};
  if (p.qid !== q.id || !hasTeam(ctx, a.team) || rs.answers[a.team]) return same(rs);
  const choice = p.value ?? p.choice;
  if (!Number.isInteger(choice) || choice < 0 || choice >= q.options.length) return same(rs);
  const at = Number.isFinite(a.at) ? a.at : ctx.now;
  if (at > rs.deadline || ctx.now > rs.deadline) return same(rs);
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
    return { rs: { ...rs, alt: (rs.alt || 0) + 1, plays: (rs.plays || 0) + 1, at: ctx.now, openedAt: ctx.now, ...timer(cur(rs), ctx.now) }, score: [] };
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
  // B: background music on / off — the host page toggles it in render when this counter moves
  if (verb === 'bed') return { rs: { ...rs, bed: (rs.bed || 0) + 1 }, score: [] };
  if (verb === 'failed') {
    const ok = (rs.phase === 'question' || rs.phase === 'reveal') && isAudio(cur(rs)) && action.tok === runTok(rs) && rs.failed !== action.tok;
    return ok ? { rs: { ...rs, failed: action.tok }, score: [] } : same(rs);
  }
  if (verb === 'replay') {
    // R: play the clip again (question or answer screen); the timer is not touched
    return (rs.phase === 'question' || rs.phase === 'reveal') && isAudio(cur(rs)) ? { rs: { ...rs, plays: (rs.plays || 0) + 1 }, score: [] } : same(rs);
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
      return {
        view: 'choice', qid: q.id, n: 4, msLeft: Math.max(0, rs.deadline - (ctx.now || 0)),
        mine: team && rs.answers[team] ? rs.answers[team].choice : null,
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

export function publicHost(rs) {
  const q = cur(rs);
  return {
    round: 'r2', phase: rs.phase, n: rs.p ? 0 : rs.i + 1, total: rs.qs.length,
    topic: q && q.topic ? q.topic : null, practice: !!rs.p, q: q ? q.q : null,
    // goes to every phone: the answer only after the reveal
    answer: q && rs.phase === 'reveal' ? `${LETTERS[q.correct]} — ${q.options[q.correct]}` : null,
    answered: answered(rs), marks: rs.marks.slice(), spares: rs.spares.length,
  };
}

// ---------------------------------------------------------------- DOM

function promptHtml(q, small) {
  const s = small ? ' is-small' : '';
  if (q.type === 'emoji') {
    const { emoji, text } = emojiSplit(q.q);
    if (emoji) return `${text ? `<p class="rb-cap">${esc(text)}</p>` : ''}<div class="rb-emoji${s}">${esc(emoji)}</div>`;
  }
  // answer screen (small): no «Слушаем» row — the room it takes goes to the question text (R still replays)
  const audio = q.type === 'audio' && !small
    ? '<div class="rb-aud"><div class="rb-audio"><span class="rb-eq"><i></i><i></i><i></i><i></i></span><span>Слушаем · <span class="rb-dim">R — ещё раз</span></span></div><div class="rb-err" data-err></div></div>'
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
  const sub = `${n} вопросов обо всём — от мультиков до хитов. В конце — Ва-банк со ставками`;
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
  if (!rs.wait) return ringHtml(rs.deadline, qTotal(rs), now);
  return `<div class="rb-ring is-wait" data-wait="1" title="ждём музыку"><svg viewBox="0 0 120 120" aria-hidden="true"><circle class="rb-ring-bg" cx="60" cy="60" r="52"/><circle class="rb-ring-fg" cx="60" cy="60" r="52" style="animation:none"/></svg><span class="rb-ring-n">${Math.round(QUESTION_MS / 1000)}</span></div>`;
}

function questionHtml(rs, q, ctx, now) {
  const teams = ctx.teams || [];
  const foot = ctx.live
    ? '<div class="rb-note">Живой режим · отвечаем вслух</div>'
    : teams.map((t) => chipHtml(t)).join('');
  return `<div class="rb rb-r2">${topHtml(rs, q, qRingHtml(rs, now))}
<main class="rb-main">${promptHtml(q, false)}</main>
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

function doneHtml(rs, teams) {
  const rows = teams
    .map((t, k) => ({ t, p: rs.pts[t.id] || 0, k }))
    .sort((a, b) => b.p - a.p || a.k - b.k)
    .map(({ t, p }, k) => `<div class="rb-row is-new" style="--tc:${safeColor(t.color)};animation-delay:${k * 0.15}s"><span class="rb-place">${k + 1}</span><span>${esc(t.name)}</span><span class="rb-score">${p}</span></div>`)
    .join('');
  return `<div class="rb rb-r2"><div class="rb-center">
<div class="rb-eyebrow">Битва поколений</div><h1 class="rb-title is-mid">Итоги раунда</h1>
<div class="rb-table">${rows}</div></div><div class="rb-hint">Очки уже в общем счёте · Пробел — Ва-банк</div></div>`;
}

// one play request of the audio question on screen (render plays the clip once per token)
function audioTok(rs) {
  const q = cur(rs);
  return `${q.id}@${rs.openedAt}#${rs.alt || 0}#${rs.plays || 0}`;
}

function heard(music) {
  if (!music || typeof music.status !== 'function') return false;
  try { const st = music.status(); return !!st && st.state === 'playing'; } catch { return false; }
}

function syncAudio(el, rs, api) {
  const music = api && api.music;
  if (!music) return;
  const q = cur(rs);
  const on = isAudio(q) && (rs.phase === 'question' || rs.phase === 'reveal');
  // token changes on a new question / spare (openedAt), the next recording (alt) and R (plays)
  const want = on ? audioTok(rs) : null;
  if (want) {
    if (el.__r2audio === want) return;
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
    // the clip of this question really plays -> start the 20 s (once per play request)
    if (rs.wait && el.__r2clock !== tok && el.__r2audio === audioTok(rs) && heard(api && api.music) && api && typeof api.dispatch === 'function') {
      el.__r2clock = tok;
      win.setTimeout(() => api.dispatch({ type: 'r2/tick', clock: { tok, on: true } }), 0);
    }
    const html = tr ? troubleHtml(tr === 'failed' ? { ...rs, failed: tok } : rs) : '';
    if (html !== shown) { shown = html; node.innerHTML = html; node.classList.toggle('is-on', !!html); node.parentNode.classList.toggle('is-err', !!html); }
  };
  upd();
  const h = win.setInterval(() => { if (!root.isConnected) { win.clearInterval(h); return; } upd(); }, 250);
}

export function render(el, rs, ctx = {}, api = {}) {
  if (!el || !rs) return;
  ensureStyle(el.ownerDocument);
  const teams = ctx.teams || [];
  const now = api && typeof api.now === 'function' ? api.now() : ctx.now || Date.now();
  const tsig = teamsSig(teams);
  const q = cur(rs);
  el.__r2rs = rs;
  syncAudio(el, rs, api);
  if (rs.phase === 'empty') {
    mount(el, 'r2|empty', '<div class="rb rb-r2"><div class="rb-center"><h1 class="rb-title">Битва поколений</h1><p class="rb-sub">Вопросы не загружены — проверьте content/quiz.json</p></div></div>');
  } else if (rs.phase === 'intro') {
    mount(el, `r2|intro|${ctx.live ? 1 : 0}|${rs.qs.length}`, introHtml(rs, ctx));
  } else if (rs.phase === 'question') {
    const root = mount(el, `r2|q|${rs.i}|${q.id}|${rs.openedAt}|${ctx.live ? 1 : 0}|${tsig}`, questionHtml(rs, q, ctx, now));
    if (root) { startTicker(root, api); watchAudio(root, el, api, now); fitQuestion(root); }
    patch(el.firstElementChild, '.rb-top .rb-end', rs.wait ? 'wait' : String(rs.deadline), qRingHtml(rs, now)); // the clip started: the ring starts counting
    el.firstElementChild.querySelectorAll('[data-team]').forEach((n) => n.classList.toggle('is-on', !!rs.answers[n.getAttribute('data-team')]));
  } else if (rs.phase === 'reveal') {
    const rroot = mount(el, `r2|r|${rs.i}|${q.id}|${rs.mode}|${tsig}`, revealHtml(rs, q));
    patch(el.firstElementChild, '.rb-results', JSON.stringify([rs.marks, rs.fastest, rs.p ? Object.keys(rs.answers) : 0]), resultsHtml(rs, q, teams));
    if (rroot) fitQuestion(rroot);   // after the results: they take height from .rb-main
  } else {
    mount(el, `r2|done|${tsig}|${JSON.stringify(rs.pts)}`, doneHtml(rs, teams));
  }
  // bed only under the timer of a question without a clip (never together with YouTube); off on answers / intro / summary
  syncBed(el, rs, '__r2bed', rs.phase === 'question' && !isAudio(q) && now < rs.deadline);
}
