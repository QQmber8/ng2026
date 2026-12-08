// «Итоги» (flow-A 08.12, SHELL): the final standings, revealed from the last place to the first, as a lobby card of
// its own — so rounds can be played in any order and the tally comes when the host wants it. Same interface as a
// round (id 'fin', registered in js/rounds/index.js) so it gets the shell's keys, render loop, remote «Дальше»,
// scoreboard and «заново». No points. Reimplemented from r5's old 'final' phase (r5 no longer has it).
// Standings are fixed at the first Space (ctx.scores at that moment): manual ± during the reveal do not reshuffle it.
import { ensureStyle, mount, confetti, esc, safeColor, fmt } from '../rounds/ui-b.js';

export const id = 'fin';
export const title = 'Итоги';
export const usesPhones = false;
export const keys = { ' ': 'fin/next', 'Enter': 'fin/next' };
export const STEP_GUARD_MS = 700;
// state.js round/start: opened from the lobby (or anywhere but its own screen) it starts over — standings are taken
// again at the first Space, so points given after an earlier reveal count (final-fix2 1)
export const freshOnOpen = true;

export function init() {
  return { v: 1, phase: 'reveal', rows: null, shown: 0, at: null };
}

// [{team, score, place}] best first; equal scores share a place; equal scores keep the team order
export function standings(teams, scores) {
  const sc = scores && typeof scores === 'object' ? scores : {};
  const rows = (teams || []).map((t, k) => ({ team: t.id, score: Number(sc[t.id]) || 0, k }));
  rows.sort((a, b) => b.score - a.score || a.k - b.k);
  return rows.map((r) => ({ team: r.team, score: r.score, place: 1 + rows.filter((x) => x.score > r.score).length }));
}
const rowsOf = (rs, ctx) => rs.rows || standings(ctx.teams, ctx.scores);
// Teams that share a place open together (review-fix2 8): how many rows the next Space reveals — every hidden row
// with the place of the next one from the bottom (rows are sorted, so equal places are neighbours).
function groupSize(rows, shown) {
  const n = rows.length;
  if (shown >= n) return 0;
  const p = rows[n - 1 - shown].place;
  return rows.slice(0, n - shown).filter((r) => r.place === p).length;
}

export function reduce(rs, action, ctx = {}) {
  const same = { rs, score: [] };
  if (!rs || !action || action.type !== 'fin/next') return same;
  const now = Number(ctx.now) || 0;
  if (rs.at != null && now - rs.at >= 0 && now - rs.at < STEP_GUARD_MS) return same;
  if (rs.phase === 'done') return same; // the shell: Space on a finished round -> lobby
  const rows = rs.rows || standings(ctx.teams, ctx.scores);
  const shown = Math.min(rows.length, rs.shown + Math.max(1, groupSize(rows, rs.shown)));
  return { rs: { ...rs, rows, shown, phase: shown >= rows.length ? 'done' : 'reveal', at: now }, score: [] };
}

export function done(rs) { return !!rs && rs.phase === 'done'; }

const teamOf = (ctx, tid) => (ctx.teams || []).find((t) => t.id === tid) || { id: tid, name: tid, color: '#888' };
const winners = (rows, ctx) => rows.filter((r) => r.place === 1).map((r) => teamOf(ctx, r.team).name);

export function publicPhone(rs, ctx = {}) { return phoneFor(rs, ctx, null); }
export function phoneFor(rs, ctx = {}, team = null) {
  if (!rs || rs.phase !== 'done') return { view: 'wait', text: 'Итоги игры — смотрите на экран! 🏆' };
  const rows = rowsOf(rs, ctx);
  const me = team ? rows.find((r) => r.team === team) : null;
  const w = winners(rows, ctx);
  if (me && me.place === 1) return { view: 'result', text: `🏆 Вы победили! ${fmt(me.score)} · С Новым годом!`, tone: 'good' };
  if (me) return { view: 'result', text: `Ваше место — ${me.place} · ${fmt(me.score)}. С Новым годом!`, tone: 'neutral' };
  return { view: 'result', text: `${w.length > 1 ? 'Победили' : 'Победа'} — ${w.join(' и ')}! С Новым годом!`, tone: 'good' };
}

// The remote goes to every phone: only places already on the TV.
export function publicHost(rs, ctx = {}) {
  if (!rs) return null;
  const rows = rowsOf(rs, ctx);
  const n = rows.length;
  const shownRows = rows.slice(n - rs.shown).map((r) => ({ team: r.team, place: r.place, score: r.score }));
  const nextPlace = rs.shown < n ? rows[n - 1 - rs.shown].place : null;
  const tied = groupSize(rows, rs.shown) > 1; // the next Space opens several teams on one place
  let now; let say;
  if (rs.phase === 'done') {
    const w = winners(rows, ctx);
    now = `Победа — ${w.join(' и ')}`.slice(0, 60);
    say = `${w.length > 1 ? 'Победили' : 'Победила команда'} ${w.join(' и ')}! Поздравляем всех — с Новым годом!`.slice(0, 160);
  } else if (rs.shown === 0) {
    now = 'Итоги игры: места скрыты';
    say = 'Итоги игры! Открываем места — с последнего до первого. Барабанная дробь…';
  } else {
    now = `Открыто команд: ${rs.shown} из ${n}`;
    if (nextPlace === 1) say = tied ? 'А теперь — победители! На первом месте сразу несколько команд…' : 'А теперь — победитель! На первом месте…';
    else say = tied ? `На ${nextPlace}-м месте — сразу несколько команд… Барабанная дробь!` : `На ${nextPlace}-м месте… Барабанная дробь!`;
  }
  return { view: 'finale', phase: rs.phase, shown: rs.shown, total: n, rows: shownRows, nextPlace, tied, now, say };
}

export function keyHints(rs) {
  if (!rs) return [];
  if (rs.phase === 'done') return ['Пробел — в лобби'];
  return [`Пробел — ${rs.shown === 0 ? 'последнее место' : 'следующее место'}`]; // a shared place opens as one step
}

// ---------------------------------------------------------------- DOM (ui-b's .rb styles: the same look as r2 / r5)
function rowsHtml(rs, ctx, celebrate) {
  const rows = rowsOf(rs, ctx);
  const n = rows.length;
  const lastPlace = rs.shown > 0 ? rows[n - rs.shown].place : null; // the group the last Space opened
  return rows.map((r, j) => {
    const t = teamOf(ctx, r.team);
    const fromBottom = n - 1 - j;
    if (fromBottom >= rs.shown) return `<div class="rb-row is-hidden"><span class="rb-place">${r.place}</span><span>?</span><span class="rb-score">?</span></div>`;
    const cls = `${r.place === lastPlace ? ' is-new' : ''}${celebrate && r.place === 1 ? ' is-winner' : ''}`;
    return `<div class="rb-row${cls}" style="--tc:${safeColor(t.color)}"><span class="rb-place">${r.place === 1 && celebrate ? '<span class="rb-crown">🏆</span>' : r.place}</span><span>${esc(t.name)}</span><span class="rb-score">${fmt(r.score)}</span></div>`;
  }).join('');
}

export function render(el, rs, ctx = {}, api = {}) {
  if (!el || !rs) return;
  ensureStyle(el.ownerDocument);
  const n = rowsOf(rs, ctx).length;
  const celebrate = rs.phase === 'done' && n > 0;
  const w = winners(rowsOf(rs, ctx), ctx);
  const banner = celebrate
    ? `<p class="rb-sub" style="color:var(--gold);font-weight:800">${w.length > 1 ? 'Победили' : 'Победа'} — ${esc(w.join(' и '))}! С Новым годом!</p>`
    : '<p class="rb-sub">С последнего места — к первому</p>';
  const html = `<div class="rb rb-fin"><div class="rb-center"><div class="rb-eyebrow">Итоги игры</div>
<h1 class="rb-title is-mid">Финальный счёт</h1><div class="rb-table">${rowsHtml(rs, ctx, celebrate)}</div>${banner}</div>
${celebrate ? '<canvas class="rb-confetti"></canvas>' : `<div class="rb-hint">Пробел — ${rs.shown === 0 ? 'показать последнее место' : 'следующее место'}</div>`}</div>`;
  const sig = JSON.stringify([rs.shown, rs.phase, rowsOf(rs, ctx), (ctx.teams || []).map((t) => [t.id, t.name, t.color])]);
  const root = mount(el, `fin|${sig}`, html);
  if (root && celebrate) {
    const cv = root.querySelector('.rb-confetti');
    const lead = rowsOf(rs, ctx).filter((r) => r.place === 1).map((r) => safeColor(teamOf(ctx, r.team).color));
    if (cv) { try { confetti(cv, [...lead, '#F2C14E', '#F7F3EA', '#F2C14E']); } catch (e) { console.warn('[fin] confetti', e); } }
  }
}
