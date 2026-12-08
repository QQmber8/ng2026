// Round 2 — «Битва поколений» (Kahoot-style quiz).
// intro -> question (20 s, captains answer on phones) -> reveal -> ... -> done.
// Pure part (init/reduce/done/publicPhone/phoneFor/publicHost/answered) runs in Node; render() needs a DOM.
import {
  esc, safeColor, emojiSplit, ringHtml, mount, patch, startTicker, teamsSig,
  chipHtml, optionsHtml, miniBadge, ensureStyle, musicTrouble, fitQuestion,
} from './ui-b.js';

export const id = 'r2';
export const title = 'Битва поколений';
export const usesPhones = true;
export const keys = {
  ' ': 'r2/next', 'Enter': 'r2/next',
  'x': 'r2/spare', 'X': 'r2/spare', 'ч': 'r2/spare', 'Ч': 'r2/spare',
  'r': 'r2/replay', 'R': 'r2/replay', 'к': 'r2/replay', 'К': 'r2/replay',
};

export const QUESTION_MS = 20000;
export const STEP_GUARD_MS = 700;    // a second "next" this soon after a step is a double press: ignored
export const EARLY_CLOSE_MS = 1500;  // "next" may close an open question only after this
export const PTS_CORRECT = 2;
export const PTS_FASTEST = 1;

export const FOR_LABEL = { old: 'для старших', adult: 'для взрослых', young: 'для молодёжи', kid: 'для детей', all: 'для всех' };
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
    id: qid, for: FOR_LABEL[q.for] ? q.for : 'all', type, lang: q.lang === 'kz' ? 'kz' : 'ru',
    q: q.q, options: q.options.map((o) => String(o)), correct: q.correct, clip,
  };
}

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
  const q = rs.qs[rs.i];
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

function open(rs, i, ctx) {
  return {
    ...rs, phase: 'question', i, at: ctx.now, openedAt: ctx.now, deadline: ctx.now + QUESTION_MS,
    answers: {}, n: 0, mode: null, marks: [], fastest: null, alt: 0, plays: 0, failed: null,
  };
}

function close(rs, ctx) {
  const q = rs.qs[rs.i];
  const right = Object.entries(rs.answers)
    .filter(([, a]) => a.choice === q.correct)
    .sort((a, b) => a[1].at - b[1].at || a[1].n - b[1].n)
    .map(([t]) => t);
  const live = !!ctx.live;
  const fastest = !live && right.length ? right[0] : null;
  const score = right.map((team) => ({ team, pts: PTS_CORRECT, note: q.id }));
  if (fastest) score.push({ team: fastest, pts: PTS_FASTEST, note: `${q.id} ⚡` });
  const nrs = { ...rs, phase: 'reveal', at: ctx.now, mode: live ? 'live' : 'phones', marks: right, fastest };
  return { rs: tally(nrs, score), score };
}

function next(rs, ctx) {
  if (rs.phase === 'empty' || rs.phase === 'done') return same(rs);
  if (recent(ctx, rs.at, STEP_GUARD_MS)) return same(rs);
  if (rs.phase === 'intro') return { rs: open(rs, 0, ctx), score: [] };
  if (rs.phase === 'question') return recent(ctx, rs.openedAt, EARLY_CLOSE_MS) ? same(rs) : close(rs, ctx);
  if (rs.phase === 'reveal') {
    return { rs: rs.i + 1 < rs.qs.length ? open(rs, rs.i + 1, ctx) : { ...rs, phase: 'done', at: ctx.now }, score: [] };
  }
  return same(rs);
}

function phone(rs, a, ctx) {
  if (ctx.live || rs.phase !== 'question' || a.kind !== 'answer') return same(rs);
  const q = rs.qs[rs.i];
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
  if (rs.phase !== 'reveal' || !(rs.mode === 'live' || ctx.live) || !hasTeam(ctx, a.team)) return same(rs);
  const q = rs.qs[rs.i];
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
  if (rs.phase !== 'question') return same(rs);
  if (altsLeft(rs) > 0) {
    return { rs: { ...rs, alt: (rs.alt || 0) + 1, plays: (rs.plays || 0) + 1, at: ctx.now, openedAt: ctx.now, deadline: ctx.now + QUESTION_MS }, score: [] };
  }
  if (!rs.spares.length) return same(rs);
  const cur = rs.qs[rs.i];
  let k = rs.spares.findIndex((s) => s.for === cur.for);
  if (k < 0) k = 0;
  const qs = rs.qs.slice();
  qs[rs.i] = rs.spares[k];
  return { rs: open({ ...rs, qs, spares: rs.spares.filter((_, j) => j !== k) }, rs.i, ctx), score: [] };
}

export function reduce(rs, action, ctx = {}) {
  const type = String((action && action.type) || '');
  const verb = type.slice(type.indexOf('/') + 1);
  if (verb === 'next') return next(rs, ctx);
  if (verb === 'tick') return rs.phase === 'question' && ctx.now >= rs.deadline ? close(rs, ctx) : same(rs);
  if (verb === 'phone') return phone(rs, action, ctx);
  if (verb === 'award') return award(rs, action, ctx);
  if (verb === 'spare') return spare(rs, ctx);
  if (verb === 'failed') {
    const ok = (rs.phase === 'question' || rs.phase === 'reveal') && isAudio(rs.qs[rs.i]) && action.tok === runTok(rs) && rs.failed !== action.tok;
    return ok ? { rs: { ...rs, failed: action.tok }, score: [] } : same(rs);
  }
  if (verb === 'replay') {
    // R: play the clip again (question or answer screen); the timer is not touched
    return (rs.phase === 'question' || rs.phase === 'reveal') && isAudio(rs.qs[rs.i]) ? { rs: { ...rs, plays: (rs.plays || 0) + 1 }, score: [] } : same(rs);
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
  const q = rs.qs[rs.i];
  switch (rs.phase) {
    case 'intro': return { view: 'wait', text: 'Битва поколений — скоро первый вопрос' };
    case 'question':
      if (ctx.live) return { view: 'wait', text: 'Отвечаем вслух — смотрите на экран' };
      return {
        view: 'choice', qid: q.id, n: 4, msLeft: Math.max(0, rs.deadline - (ctx.now || 0)),
        mine: team && rs.answers[team] ? rs.answers[team].choice : null,
      };
    case 'reveal': {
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
  const q = rs.qs[rs.i];
  return {
    round: 'r2', phase: rs.phase, n: rs.i + 1, total: rs.qs.length,
    for: q ? FOR_LABEL[q.for] : null, q: q ? q.q : null,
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
  const audio = q.type === 'audio'
    ? `<div class="rb-aud"><div class="rb-audio"><span class="rb-eq"><i></i><i></i><i></i><i></i></span><span>Слушаем${small ? '' : ' · <span class="rb-dim">R — ещё раз</span>'}</span></div>${small ? '' : '<div class="rb-err" data-err></div>'}</div>`
    : '';
  return `${audio}<h2 class="rb-q${s}" lang="${q.lang === 'kz' ? 'kk' : 'ru'}">${esc(q.q)}</h2>`;
}

function topHtml(rs, q, right) {
  return `<header class="rb-top is-3"><div class="rb-kicker">Вопрос ${rs.i + 1} <span class="rb-of">/ ${rs.qs.length}</span></div>
<div class="rb-pill">${esc(FOR_LABEL[q.for])}</div><div class="rb-end">${right}</div></header>`;
}

function introHtml(rs, ctx) {
  const rules = ctx.live
    ? '<div class="rb-rule">Живой режим: <b>отвечаем вслух</b></div><div class="rb-rule">Правильно — <b>+2</b></div>'
    : '<div class="rb-rule">4 варианта · <b>20 секунд</b></div><div class="rb-rule">Правильно — <b>+2</b></div><div class="rb-rule">Быстрее всех — <b>+1 ⚡</b></div>';
  return `<div class="rb rb-r2"><div class="rb-center">
<div class="rb-eyebrow">Раунд · ${rs.qs.length} вопросов</div>
<h1 class="rb-title">Битва поколений</h1>
<div class="rb-orn">✦</div>
<p class="rb-sub">Вопросы для старших, для молодёжи и для детей — отвечает капитан с телефона</p>
<div class="rb-rules">${rules}</div></div>
<div class="rb-hint">Пробел — первый вопрос${rs.bad ? ` · пропущено ошибочных вопросов: ${rs.bad}` : ''}</div></div>`;
}

function questionHtml(rs, q, ctx, now) {
  const teams = ctx.teams || [];
  const foot = ctx.live
    ? '<div class="rb-note">Живой режим · отвечаем вслух</div>'
    : teams.map((t) => chipHtml(t)).join('');
  return `<div class="rb rb-r2">${topHtml(rs, q, ringHtml(rs.deadline, QUESTION_MS, now))}
<main class="rb-main">${promptHtml(q, false)}</main>
${optionsHtml(q.options)}
<footer class="rb-foot">${foot}</footer></div>`;
}

function resultsHtml(rs, q, teams) {
  const live = rs.mode === 'live';
  return teams.map((t, k) => {
    const a = rs.answers[t.id];
    const good = rs.marks.includes(t.id);
    const fast = rs.fastest === t.id;
    let line;
    if (live) {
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
  const live = rs.mode === 'live' ? ' · 1–4 — отметить правильные команды' : '';
  return `<div class="rb rb-r2">${topHtml(rs, q, '')}
<main class="rb-main">${promptHtml(q, true)}</main>
${optionsHtml(q.options, { right: q.correct, cls: 'is-compact' })}
<section class="rb-results"></section>
<div class="rb-hint">Пробел — ${rs.i + 1 < rs.qs.length ? 'следующий вопрос' : 'итоги раунда'}${live}</div></div>`;
}

function doneHtml(rs, teams) {
  const rows = teams
    .map((t, k) => ({ t, p: rs.pts[t.id] || 0, k }))
    .sort((a, b) => b.p - a.p || a.k - b.k)
    .map(({ t, p }, k) => `<div class="rb-row is-new" style="--tc:${safeColor(t.color)};animation-delay:${k * 0.15}s"><span class="rb-place">${k + 1}</span><span>${esc(t.name)}</span><span class="rb-score">${p}</span></div>`)
    .join('');
  return `<div class="rb rb-r2"><div class="rb-center">
<div class="rb-eyebrow">Битва поколений</div><h1 class="rb-title is-mid">Итоги раунда</h1>
<div class="rb-table">${rows}</div></div><div class="rb-hint">Очки уже в общем счёте · Esc — в меню</div></div>`;
}

function syncAudio(el, rs, api) {
  const music = api && api.music;
  if (!music) return;
  const q = rs.qs[rs.i];
  const on = isAudio(q) && (rs.phase === 'question' || rs.phase === 'reveal');
  // token changes on a new question / spare (openedAt), the next recording (alt) and R (plays)
  const want = on ? `${q.id}@${rs.openedAt}#${rs.alt || 0}#${rs.plays || 0}` : null;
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
  const q = rs.qs[rs.i];
  el.__r2rs = rs;
  syncAudio(el, rs, api);
  if (rs.phase === 'empty') {
    mount(el, 'r2|empty', '<div class="rb rb-r2"><div class="rb-center"><h1 class="rb-title">Битва поколений</h1><p class="rb-sub">Вопросы не загружены — проверьте content/quiz.json</p></div></div>');
  } else if (rs.phase === 'intro') {
    mount(el, `r2|intro|${ctx.live ? 1 : 0}|${rs.qs.length}`, introHtml(rs, ctx));
  } else if (rs.phase === 'question') {
    const root = mount(el, `r2|q|${rs.i}|${q.id}|${rs.openedAt}|${ctx.live ? 1 : 0}|${tsig}`, questionHtml(rs, q, ctx, now));
    if (root) { startTicker(root, api); watchAudio(root, el, api, now); fitQuestion(root); }
    el.firstElementChild.querySelectorAll('[data-team]').forEach((n) => n.classList.toggle('is-on', !!rs.answers[n.getAttribute('data-team')]));
  } else if (rs.phase === 'reveal') {
    const rroot = mount(el, `r2|r|${rs.i}|${q.id}|${rs.mode}|${tsig}`, revealHtml(rs, q));
    if (rroot) fitQuestion(rroot);
    patch(el.firstElementChild, '.rb-results', JSON.stringify([rs.marks, rs.fastest]), resultsHtml(rs, q, teams));
  } else {
    mount(el, `r2|done|${tsig}|${JSON.stringify(rs.pts)}`, doneHtml(rs, teams));
  }
}

