// Round 3, candidate C — «Кино и мемы» (≈ 8–10 min). Blocks from content/kino.json, in order:
//   «Фильм по эмодзи» (type choice): captains answer on phones — r2 quiz logic, reused (state in rs.quiz);
//   «Фильм в трёх словах» (words), «Чья фраза?» (quote), «Қазақ киносы» (words, lang kz): teams shout,
//   the host gives points with keys 1–4. Words: 2 points in the first 10 s, 1 after; quote: 1 point.
// Phases: intro -> title (block card, 3 s) -> item -> reveal -> … -> bsum (block summary) -> … -> done.
// Shout items: digit during the item = that team was right (points at the current price) and the answer
// opens; Space = open the answer (price fixed at that moment); digits on the answer toggle teams (±price at once).
// Pure part (init/reduce/done/publicPhone/phoneFor/publicHost/answered) runs in Node; render() needs a DOM.
import {
  esc, safeColor, ringHtml, mount, patch, startTicker, teamsSig, chipHtml, optionsHtml, miniBadge, ensureStyle,
} from './ui-b.js';
import * as quiz from './r2-quiz.js';

export const id = 'r3k';
export const title = 'Кино и мемы';
export const usesPhones = true;
// Digits are claimed here (like r3t): 1–4 = this round's award; Shift+1–4 stays the shell's −1.
export const keys = {
  ' ': 'r3k/next', 'Enter': 'r3k/next',
  '1': 'r3k/award1', '2': 'r3k/award2', '3': 'r3k/award3', '4': 'r3k/award4',
};

export const TITLE_MS = 3000;        // block title card, then the first item opens by itself
export const SHOUT_MS = 20000;       // words / quote item: answer opens by itself after this
export const DROP_MS = 10000;        // words: price 2 before this, 1 after
export const STEP_GUARD_MS = 700;    // a second step this soon after the previous one is a double press
export const PRICE_HIGH = 2;
export const PRICE_LOW = 1;
export const PRICE_QUOTE = 1;
export const MAX_QUOTE_WORDS = 15;
export const TYPES = ['choice', 'words', 'quote'];
const DEFAULT_TITLE = { choice: 'Фильм по эмодзи', words: 'Фильм в трёх словах', quote: 'Чья фраза?' };

const same = (rs) => ({ rs, score: [] });
const isStr = (s) => typeof s === 'string' && s.trim() !== '';
const PICTO = /\p{Extended_Pictographic}/u;
const LETTER = /[\p{L}\p{N}]/u;

// One content item -> clean item, or null if it cannot be played.
export function cleanItem(type, it, blockLang = 'ru') {
  if (!it || typeof it !== 'object' || !TYPES.includes(type)) return null;
  if (!isStr(it.id) || !isStr(it.film) || !isStr(it.src)) return null;
  if (!Number.isInteger(it.year) || it.year < 1900 || it.year > 2100) return null;
  const lang = (it.lang ?? blockLang) === 'kz' ? 'kz' : 'ru';
  const base = {
    id: it.id.trim(), type, lang, film: it.film.trim(), filmKz: isStr(it.filmKz) ? it.filmKz.trim() : '',
    year: it.year, check: !!it.needsOwnerCheck,
  };
  if (type === 'choice') {
    const emoji = isStr(it.emoji) ? it.emoji.trim() : '';
    if (!PICTO.test(emoji) || LETTER.test(emoji)) return null;
    if (!Array.isArray(it.options) || it.options.length !== 4 || !it.options.every(isStr)) return null;
    if (new Set(it.options.map((o) => o.trim())).size !== 4) return null;
    if (!Number.isInteger(it.correct) || it.correct < 0 || it.correct > 3) return null;
    return { ...base, emoji, options: it.options.map((o) => o.trim()), correct: it.correct };
  }
  if (type === 'words') {
    if (!Array.isArray(it.words) || it.words.length !== 3 || !it.words.every(isStr)) return null;
    let ru = null;
    if (lang === 'kz') {
      if (!Array.isArray(it.ru) || it.ru.length !== 3 || !it.ru.every(isStr)) return null;
      ru = it.ru.map((w) => w.trim());
    }
    return { ...base, words: it.words.map((w) => w.trim()), ru };
  }
  // quote
  if (!isStr(it.quote) || it.quote.trim().split(/\s+/).length > MAX_QUOTE_WORDS) return null;
  if (lang === 'kz' && !isStr(it.ru)) return null;
  return { ...base, quote: it.quote.trim(), ru: lang === 'kz' ? it.ru.trim() : null };
}

export function init(content) {
  const raw = content && Array.isArray(content.blocks) ? content.blocks : [];
  const seen = new Set();
  const blocks = [];
  let bad = 0;
  let spares = 0;
  for (const b of raw) {
    if (!b || !TYPES.includes(b.type) || !Array.isArray(b.items)) { bad++; continue; }
    const items = [];
    for (const it of b.items) {
      if (it && it.spare) { spares++; continue; }        // kept aside in the file, not played
      const c = cleanItem(b.type, it, b.lang);
      if (!c || seen.has(c.id)) { bad++; continue; }
      seen.add(c.id);
      items.push(c);
    }
    if (!items.length) continue;
    blocks.push({
      id: isStr(b.id) ? b.id.trim() : `b${blocks.length + 1}`, type: b.type,
      title: isStr(b.title) ? b.title.trim() : DEFAULT_TITLE[b.type], titleRu: isStr(b.titleRu) ? b.titleRu.trim() : '',
      lang: b.lang === 'kz' ? 'kz' : 'ru', items,
    });
  }
  return {
    phase: blocks.length ? 'intro' : 'empty', blocks, bad, spares,
    b: -1, i: -1, at: 0, openedAt: 0, deadline: 0,
    quiz: null,               // r2 round state while a choice block plays
    marks: [], price: 0,      // shout answer: teams marked right, price fixed when the answer opened
    pts: {}, bpts: blocks.map(() => ({})),
  };
}

const blockOf = (rs) => (rs && rs.blocks[rs.b]) || null;
const isChoice = (rs) => { const bl = blockOf(rs); return !!(bl && bl.type === 'choice' && rs.quiz); };
const onItem = (rs) => rs.phase === 'item' || rs.phase === 'reveal';

export function itemOf(rs) {
  const bl = blockOf(rs);
  return bl && onItem(rs) ? bl.items[rs.i] || null : null;
}

// Price of a shout item at time `now` (words 2 -> 1 after DROP_MS; quote 1).
export function priceAt(rs, now) {
  const bl = blockOf(rs);
  if (!bl || bl.type === 'choice') return 0;
  if (bl.type === 'quote') return PRICE_QUOTE;
  return now - rs.openedAt < DROP_MS ? PRICE_HIGH : PRICE_LOW;
}

function recent(ctx, t, ms) {
  const d = ctx.now - t;
  return d >= 0 && d < ms;
}

function hasTeam(ctx, team) {
  return typeof team === 'string' && (ctx.teams || []).some((t) => t.id === team);
}

function tally(rs, score) {
  if (!score.length) return rs;
  const pts = { ...rs.pts };
  const bpts = rs.bpts.slice();
  const cur = { ...(bpts[rs.b] || {}) };
  for (const e of score) {
    pts[e.team] = (pts[e.team] || 0) + e.pts;
    cur[e.team] = (cur[e.team] || 0) + e.pts;
  }
  bpts[rs.b] = cur;
  return { ...rs, pts, bpts };
}

// Points this round gave as the game score sees them (after Backspace too), like r2.
export function roundPoints(rs, ctx = {}) {
  const src = ctx && ctx.srcScores;
  if (src && typeof src === 'object') return { ...(src.r3k || {}) };
  return { ...rs.pts };
}

function quizContent(bl) {
  return {
    questions: bl.items.map((it) => ({
      id: it.id, for: 'all', type: 'emoji', lang: it.lang, q: it.emoji, options: it.options, correct: it.correct,
    })),
  };
}

// Apply an r2 result to our state: phase follows the quiz; quiz finished -> block summary.
function fromQuiz(rs, r, ctx) {
  if (r.rs === rs.quiz && !r.score.length) return same(rs);
  const q = r.rs;
  const phase = q.phase === 'question' ? 'item' : q.phase === 'reveal' ? 'reveal' : 'bsum';
  const nrs = { ...rs, quiz: q, i: phase === 'bsum' ? rs.i : q.i, phase, at: phase !== rs.phase ? ctx.now : rs.at };
  return { rs: tally(nrs, r.score), score: r.score };
}

function startBlock(rs, b, ctx) {
  return { ...rs, phase: 'title', b, i: -1, at: ctx.now, openedAt: 0, deadline: ctx.now + TITLE_MS, quiz: null, marks: [], price: 0 };
}

function openShout(rs, i, ctx) {
  return { ...rs, phase: 'item', i, at: ctx.now, openedAt: ctx.now, deadline: ctx.now + SHOUT_MS, marks: [], price: 0 };
}

function openFirst(rs, ctx) {
  const bl = blockOf(rs);
  if (bl.type === 'choice') {
    const q0 = quiz.init(quizContent(bl));
    return fromQuiz({ ...rs, quiz: q0 }, quiz.reduce(q0, { type: 'r2/next' }, ctx), ctx);
  }
  return { rs: openShout(rs, 0, ctx), score: [] };
}

function reveal(rs, ctx, marks) {
  return { ...rs, phase: 'reveal', at: ctx.now, price: priceAt(rs, ctx.now), marks };
}

function next(rs, ctx) {
  if (isChoice(rs) && onItem(rs)) return fromQuiz(rs, quiz.reduce(rs.quiz, { type: 'r2/next' }, ctx), ctx);
  if (rs.phase === 'empty' || rs.phase === 'done' || recent(ctx, rs.at, STEP_GUARD_MS)) return same(rs);
  const bl = blockOf(rs);
  switch (rs.phase) {
    case 'intro': return { rs: startBlock(rs, 0, ctx), score: [] };
    case 'title': return openFirst(rs, ctx);
    case 'item': return { rs: reveal(rs, ctx, []), score: [] };
    case 'reveal':
      return { rs: rs.i + 1 < bl.items.length ? openShout(rs, rs.i + 1, ctx) : { ...rs, phase: 'bsum', at: ctx.now }, score: [] };
    case 'bsum':
      return { rs: rs.b + 1 < rs.blocks.length ? startBlock(rs, rs.b + 1, ctx) : { ...rs, phase: 'done', at: ctx.now }, score: [] };
    default: return same(rs);
  }
}

function tick(rs, ctx) {
  if (rs.phase === 'title') return ctx.now >= rs.deadline ? openFirst(rs, ctx) : same(rs);
  if (isChoice(rs) && rs.phase === 'item') return fromQuiz(rs, quiz.reduce(rs.quiz, { type: 'r2/tick' }, ctx), ctx);
  if (rs.phase === 'item' && !isChoice(rs) && ctx.now >= rs.deadline) return { rs: reveal(rs, ctx, []), score: [] };
  return same(rs);
}

function teamOf(action, ctx) {
  const m = /award([1-4])$/.exec(String(action.type));
  if (m) { const t = (ctx.teams || [])[Number(m[1]) - 1]; return t ? t.id : null; }
  return hasTeam(ctx, action.team) ? action.team : null;
}

function award(rs, action, ctx) {
  const team = teamOf(action, ctx);
  if (!team || !onItem(rs)) return same(rs);
  // emoji block: r2 rules — toggles only on the answer screen in live mode (ignored in phone mode)
  if (isChoice(rs)) return rs.phase === 'reveal' ? fromQuiz(rs, quiz.reduce(rs.quiz, { type: 'r2/award', team }, ctx), ctx) : same(rs);
  const it = itemOf(rs);
  if (rs.phase === 'item') {
    if (recent(ctx, rs.at, STEP_GUARD_MS)) return same(rs);
    const nrs = reveal(rs, ctx, [team]);
    const score = [{ team, pts: nrs.price, note: it.id }];
    return { rs: tally(nrs, score), score };
  }
  if (rs.marks.includes(team)) {
    // the same digit again right after it opened the answer = double press (keyboard + remote)
    if (recent(ctx, rs.at, STEP_GUARD_MS)) return same(rs);
    const score = [{ team, pts: -rs.price, note: `${it.id} снято` }];
    return { rs: tally({ ...rs, marks: rs.marks.filter((t) => t !== team) }, score), score };
  }
  const score = [{ team, pts: rs.price, note: it.id }];
  return { rs: tally({ ...rs, marks: [...rs.marks, team] }, score), score };
}

function phone(rs, action, ctx) {
  if (!isChoice(rs) || rs.phase !== 'item') return same(rs);
  return fromQuiz(rs, quiz.reduce(rs.quiz, { ...action, type: 'r2/phone' }, ctx), ctx);
}

export function reduce(rs, action, ctx = {}) {
  if (!rs || !action || typeof action.type !== 'string') return same(rs);
  const c = { ...ctx, now: Number(ctx && ctx.now) || 0 };
  const verb = action.type.slice(action.type.indexOf('/') + 1);
  if (verb === 'next') return next(rs, c);
  if (verb === 'tick') return tick(rs, c);
  if (verb === 'phone') return phone(rs, action, c);
  if (/^award[1-4]?$/.test(verb)) return award(rs, action, c);
  return same(rs);
}

export function done(rs) {
  return !!rs && (rs.phase === 'done' || rs.phase === 'empty');
}

export function answered(rs, ctx = {}) {
  return rs && isChoice(rs) && rs.phase === 'item' ? quiz.answered(rs.quiz, ctx) : [];
}

// What the item shows on the TV, as one line (host remote).
export function promptText(it) {
  if (!it) return null;
  if (it.type === 'choice') return it.emoji;
  if (it.type === 'words') return `${it.words.join('. ')}.${it.ru ? ` (${it.ru.join('. ')}.)` : ''}`;
  return `«${it.quote}»${it.ru ? ` (${it.ru})` : ''}`;
}

const answerText = (it) => `${it.film}${it.filmKz ? ` (${it.filmKz})` : ''}, ${it.year}`;
const priceLabel = (p) => (p === 1 ? '1 очко' : `${p} очка`);

// Per-team phone view; team=null gives the generic view.
export function phoneFor(rs, ctx = {}, team = null) {
  if (!rs) return { view: 'wait', text: title };
  const bl = blockOf(rs);
  if (isChoice(rs) && onItem(rs)) return quiz.phoneFor(rs.quiz, ctx, team);
  switch (rs.phase) {
    case 'intro': return { view: 'wait', text: 'Кино и мемы — скоро начинаем. Смотрите на экран' };
    case 'title':
      return { view: 'wait', text: bl.type === 'choice' && !ctx.live ? `${bl.title}: отвечает капитан с этого телефона — приготовьтесь` : `${bl.title}: отвечаем вслух — кричите!` };
    case 'item': return { view: 'wait', text: 'Кричите ответ вслух! Очки ставит ведущий' };
    case 'reveal': {
      const it = itemOf(rs);
      if (team && rs.marks.includes(team)) return { view: 'result', text: `+${rs.price} · правильно! ${answerText(it)}`, tone: 'good' };
      return { view: 'result', text: `Ответ: ${answerText(it)}`, tone: 'neutral' };
    }
    case 'bsum': return { view: 'wait', text: 'Итоги блока — на экране' };
    case 'done': return { view: 'wait', text: 'Кино и мемы окончен — итоги на экране' };
    default: return { view: 'wait', text: title };
  }
}

export function publicPhone(rs, ctx = {}) {
  return phoneFor(rs, ctx, null);
}

// Host remote. Goes to every phone: the film only after the reveal.
export function publicHost(rs, ctx = {}) {
  if (!rs) return null;
  const bl = blockOf(rs);
  const it = itemOf(rs);
  const rev = rs.phase === 'reveal';
  const now = Number(ctx && ctx.now) || 0;
  const shout = !!(bl && bl.type !== 'choice');
  return {
    round: 'r3k', view: 'kino', phase: rs.phase,
    block: bl ? bl.title : null, blockN: rs.b + 1, blocks: rs.blocks.length, type: bl ? bl.type : null,
    n: it ? rs.i + 1 : 0, total: bl ? bl.items.length : 0,
    // item id: the host remote looks the film up in content/kino.json itself (never sent to the phones' views)
    id: it ? it.id : null,
    q: it ? promptText(it) : bl ? bl.title : title,
    answer: it && rev ? answerText(it) : null,
    price: shout && it ? (rev ? rs.price : priceAt(rs, now)) : null,
    marks: !it ? [] : isChoice(rs) ? rs.quiz.marks.slice() : rs.marks.slice(),
    answered: answered(rs, ctx),
  };
}

// ---------------------------------------------------------------- DOM

const U = 'var(--u)';
const px = (n) => `calc(${n} * ${U})`;
// Auto-fit: font steps (design px at 1920×1080); never below MIN_FONT.
export const FIT_STEPS = [170, 150, 132, 116, 104, 92, 82, 74, 66, 58, 52, 46, 44];
export const MIN_FONT = 44;

const KCSS = `
.rb-k .k-emoji{font-size:${px(210)};letter-spacing:.08em;line-height:1.1}
.rb-k .rb-emoji.is-small{font-size:${px(96)}}
.rb-k .k-fit{max-width:${px(1720)};margin:0 auto}
.rb-k .k-words{margin:0;font-weight:800;line-height:1.08;text-wrap:balance}
.rb-k .k-words span{display:inline-block;margin:0 .16em}
.rb-k .k-words i{font-style:normal;color:var(--gold)}
.rb-k .k-ru{font-size:${px(54)};line-height:1.2;color:var(--mute);font-weight:700;margin-top:${px(14)};text-wrap:balance}
.rb-k .k-quote{margin:0;font-weight:800;line-height:1.14;text-wrap:balance}
.rb-k .k-quote i{font-style:normal;color:var(--gold)}
.rb-k .k-prompt{color:var(--mute);font-weight:700;line-height:1.15;text-wrap:balance}
.rb-k .k-price{flex:none;display:flex;align-items:center;gap:${px(30)};width:min(100%,${px(1500)});align-self:center}
.rb-k .k-badge{flex:none;min-width:${px(260)};text-align:center;padding:${px(10)} ${px(30)};border-radius:999px;background:var(--gold);color:#0B1024;font-size:${px(54)};font-weight:800;transition:background .3s}
.rb-k .k-price.is-low .k-badge{background:#FF8A5B;animation:rb-pop .5s ease-out}
.rb-k .k-scale{flex:1;display:flex;flex-direction:column;gap:${px(6)}}
.rb-k .k-bar{position:relative;height:${px(54)};border-radius:999px;background:rgba(255,255,255,.07);border:${px(3)} solid var(--hair);overflow:hidden}
.rb-k .k-fill{position:absolute;inset:0;transform-origin:left center;background:linear-gradient(90deg,#FF8A5B 0%,#F2C14E 55%,#FFD978 100%);animation-name:k-drain;animation-timing-function:linear;animation-fill-mode:forwards}
.rb-k .k-mid{position:absolute;left:50%;top:0;bottom:0;width:${px(5)};margin-left:${px(-2)};background:#0B1024}
.rb-k .k-segs{display:grid;grid-template-columns:1fr 1fr;font-size:${px(34)};font-weight:800;color:var(--mute);text-align:center}
.rb-k .k-segs .is-2{color:var(--gold)}
.rb-k .k-price.is-low .k-segs .is-2{color:rgba(198,204,221,.45);text-decoration:line-through}
.rb-k .k-price.is-low .k-segs .is-1{color:#FF8A5B}
.rb-k .k-flat{flex:none;align-self:center;font-size:${px(44)};font-weight:700;color:var(--mute)}
.rb-k .k-flat b{color:var(--gold)}
.rb-k .k-tk{--tc:#888;display:inline-flex;align-items:center;gap:${px(14)};padding:${px(8)} ${px(28)} ${px(8)} ${px(12)};border-radius:999px;border:${px(3)} solid color-mix(in oklab,var(--tc) 55%,transparent);background:rgba(255,255,255,.03);font-size:${px(40)};font-weight:700;color:var(--mute);transition:background .25s,border-color .25s,color .25s}
.rb-k .k-tk .rb-key{color:var(--ink)}
.rb-k .k-tk b{color:var(--gold);font-weight:800}
.rb-k .k-tk.is-on{border-color:var(--tc);background:color-mix(in oklab,var(--tc) 34%,var(--deep));color:var(--ink);animation:rb-pop .35s ease-out}
.rb-k .k-answer{display:flex;flex-direction:column;align-items:center;gap:${px(6)};padding:${px(24)} ${px(64)};border-radius:${px(30)};max-width:${px(1720)};background:color-mix(in oklab,var(--gold) 16%,var(--deep));box-shadow:0 0 0 ${px(4)} var(--gold),0 0 ${px(90)} rgba(242,193,78,.35);animation:rb-pop .55s ease-out}
.rb-k .k-film{font-size:${px(88)};font-weight:800;line-height:1.08;color:#fff;text-wrap:balance}
.rb-k .k-film-kz{font-size:${px(56)};font-weight:700;color:var(--mute)}
.rb-k .k-year{font-size:${px(56)};font-weight:800;color:var(--gold)}
.rb-k .k-blocks{display:flex;gap:${px(20)};flex-wrap:wrap;justify-content:center;max-width:${px(1700)}}
.rb-k .k-bchip{display:flex;align-items:center;gap:${px(16)};padding:${px(14)} ${px(30)} ${px(14)} ${px(14)};border-radius:999px;background:rgba(255,255,255,.05);border:${px(2)} solid var(--hair);font-size:${px(40)};font-weight:700}
.rb-k .k-bn{display:inline-grid;place-items:center;width:${px(56)};height:${px(56)};border-radius:50%;background:var(--gold);color:#0B1024;font-weight:800}
.rb-k .k-load{width:${px(620)};height:${px(12)};border-radius:999px;background:rgba(255,255,255,.1);overflow:hidden}
.rb-k .k-load i{display:block;height:100%;background:var(--gold);transform-origin:left center;animation-name:k-grow;animation-timing-function:linear;animation-fill-mode:forwards}
.rb-k .k-title-ru{font-size:${px(60)};font-weight:700;color:var(--mute);margin-top:${px(-10)}}
.rb-k .k-check{font-size:${px(30)};color:#FFB4A0}
@keyframes k-drain{from{transform:scaleX(1)}to{transform:scaleX(0)}}
@keyframes k-grow{from{transform:scaleX(0)}to{transform:scaleX(1)}}
`;

function ensureKStyle(doc) {
  if (!doc || doc.getElementById('r3k-style')) return;
  const st = doc.createElement('style');
  st.id = 'r3k-style';
  st.textContent = KCSS;
  (doc.head || doc.documentElement).appendChild(st);
}

const langAttr = (it) => (it.lang === 'kz' ? 'kk' : 'ru');

function blockRule(bl, ctx) {
  if (bl.type === 'choice') {
    return ctx.live
      ? 'Живой режим: отвечаем вслух · верно — <b>+2</b>'
      : '4 варианта · капитан отвечает с телефона · <b>20 секунд</b><br>Верно — <b>+2</b> · быстрее всех — <b>+1 ⚡</b>';
  }
  if (bl.type === 'quote') return 'Ведущий читает фразу — кричите, из какого фильма · верно — <b>+1</b>';
  const kz = bl.lang === 'kz' ? '<span lang="kk">Үш сөз — қай фильм?</span><br>' : '';
  return `${kz}Три слова — кричите фильм! Первые <b>10 секунд — 2 очка</b>, потом — <b>1</b>`;
}

function introHtml(rs, ctx) {
  const n = rs.blocks.reduce((s, b) => s + b.items.length, 0);
  const rule = ctx.live
    ? 'Всё вслух — кричите ответ, очки ставит ведущий клавишами 1–4'
    : 'Эмодзи — капитаны отвечают с телефона, остальное — кричим вслух, очки ставит ведущий';
  const chips = rs.blocks.map((b, k) => `<div class="k-bchip"><span class="k-bn">${k + 1}</span><span>${esc(b.title)}</span><span class="rb-dim">×${b.items.length}</span></div>`).join('');
  return `<div class="rb rb-k"><div class="rb-center">
<div class="rb-eyebrow">Раунд · ${n} заданий</div>
<h1 class="rb-title">🎬 Кино и мемы</h1>
<div class="rb-orn">✦</div>
<p class="rb-sub">${esc(rule)}</p>
<div class="k-blocks">${chips}</div></div>
<div class="rb-hint">Пробел — начать${rs.bad ? ` · пропущено ошибочных заданий: ${rs.bad}` : ''}</div></div>`;
}

function titleHtml(rs, bl, ctx, now) {
  const el = Math.min(TITLE_MS, Math.max(0, now - rs.at));
  return `<div class="rb rb-k"><div class="rb-center">
<div class="rb-eyebrow">Блок ${rs.b + 1} из ${rs.blocks.length}</div>
<h1 class="rb-title"${bl.lang === 'kz' ? ' lang="kk"' : ''}>${esc(bl.title)}</h1>${bl.titleRu ? `<div class="k-title-ru">${esc(bl.titleRu)}</div>` : ''}
<div class="rb-orn">✦</div>
<div class="rb-rule">${blockRule(bl, ctx)}</div>
<div class="k-load"><i style="animation-duration:${TITLE_MS}ms;animation-delay:-${el}ms"></i></div></div>
<div class="rb-hint">Пробел — начать сразу</div></div>`;
}

function topHtml(rs, bl, right) {
  return `<header class="rb-top is-3"><div class="rb-kicker">Кадр ${rs.i + 1} <span class="rb-of">/ ${bl.items.length}</span></div>
<div class="rb-pill"${bl.lang === 'kz' ? ' lang="kk"' : ''}>${esc(bl.title)}${bl.titleRu ? ` · ${esc(bl.titleRu)}` : ''}</div><div class="rb-end">${right}</div></header>`;
}

function choiceItemHtml(rs, bl, it, ctx, now) {
  const q = rs.quiz;
  const foot = ctx.live ? '<div class="rb-note">Живой режим · отвечаем вслух</div>' : (ctx.teams || []).map((t) => chipHtml(t)).join('');
  return `<div class="rb rb-k">${topHtml(rs, bl, ringHtml(q.deadline, quiz.QUESTION_MS, now))}
<main class="rb-main"><p class="rb-cap">Угадай фильм</p><div class="rb-emoji k-emoji">${esc(it.emoji)}</div></main>
${optionsHtml(it.options)}
<footer class="rb-foot">${foot}</footer></div>`;
}

function choiceResults(q, teams) {
  const live = q.mode === 'live';
  return teams.map((t, k) => {
    const a = q.answers[t.id];
    const good = q.marks.includes(t.id);
    const fast = q.fastest === t.id;
    let line;
    if (live) line = `<span class="rb-key">${k + 1}</span><span>${good ? '✓ верно' : 'не отмечено'}</span>${good ? `<span class="rb-pts">+${quiz.PTS_CORRECT}</span>` : ''}`;
    else if (!a) line = '<span>нет ответа</span><span class="rb-pts rb-dim">0</span>';
    else {
      line = `${miniBadge(a.choice)}<span>${good ? '✓' : '✗'}</span>${good
        ? `<span class="rb-pts">+${quiz.PTS_CORRECT}${fast ? ` <span class="rb-bolt">⚡+${quiz.PTS_FASTEST}</span>` : ''}</span>`
        : '<span class="rb-pts rb-dim">0</span>'}`;
    }
    return `<div class="rb-res${good ? ' is-good' : ''}" style="--tc:${safeColor(t.color)};animation-delay:${k * 0.12}s">
<div class="rb-res-name"><span class="rb-dot"></span><span>${esc(t.name)}</span></div><div class="rb-res-line">${line}</div></div>`;
  }).join('');
}

function choiceRevealHtml(rs, bl, it, teams, ctx) {
  const q = rs.quiz;
  const sig = JSON.stringify([q.marks, q.fastest]);
  const live = q.mode === 'live' ? ' · 1–4 — отметить правильные команды' : '';
  const last = rs.i + 1 >= bl.items.length;
  return `<div class="rb rb-k">${topHtml(rs, bl, '')}
<main class="rb-main"><div class="rb-emoji is-small">${esc(it.emoji)}</div><div class="k-year">${it.year}</div></main>
${optionsHtml(it.options, { right: it.correct, cls: 'is-compact' })}
<section class="rb-results" data-sig="${esc(sig)}">${choiceResults(q, teams)}</section>
<div class="rb-hint">Пробел — ${last ? 'итоги блока' : 'следующий кадр'}${live}</div></div>`;
}

function keyChips(teams, marks, price) {
  return teams.map((t, k) => {
    const on = marks.includes(t.id);
    return `<div class="k-tk${on ? ' is-on' : ''}" style="--tc:${safeColor(t.color)}"><span class="rb-key">${k + 1}</span><span class="rb-dot"></span><span>${esc(t.name)}</span>${on ? `<b>+${price}</b>` : ''}</div>`;
  }).join('');
}

function promptHtml(it, size, cls) {
  if (it.type === 'words') {
    const words = it.words.map((w) => `<span>${esc(w)}<i>.</i></span>`).join(' ');
    return `<div class="k-fit"><p class="${cls} k-words" lang="${langAttr(it)}" data-fit="${size}">${words}</p>${it.ru ? `<div class="k-ru">${esc(it.ru.join('. '))}.</div>` : ''}</div>`;
  }
  return `<div class="k-fit"><blockquote class="${cls} k-quote" lang="${langAttr(it)}" data-fit="${size}"><i>«</i>${esc(it.quote)}<i>»</i></blockquote>${it.ru ? `<div class="k-ru">${esc(it.ru)}</div>` : ''}</div>`;
}

function shoutItemHtml(rs, bl, it, teams, now) {
  const el = Math.min(SHOUT_MS, Math.max(0, now - rs.openedAt));
  const p = priceAt(rs, now);
  const price = bl.type === 'words'
    ? `<div class="k-price${p === PRICE_LOW ? ' is-low' : ''}"><div class="k-badge" data-price>${priceLabel(p)}</div>
<div class="k-scale"><div class="k-bar"><i class="k-fill" style="animation-duration:${SHOUT_MS}ms;animation-delay:-${el}ms"></i><b class="k-mid"></b></div>
<div class="k-segs"><span class="is-1">потом — 1 очко</span><span class="is-2">первые 10 с — 2 очка</span></div></div></div>`
    : `<div class="k-flat">Верный ответ — <b>+${PRICE_QUOTE}</b> · 1–4 — кто угадал</div>`;
  const cap = it.type === 'quote' ? '<p class="rb-cap">🎬 Из какого фильма?</p>' : '';
  return `<div class="rb rb-k">${topHtml(rs, bl, ringHtml(rs.deadline, SHOUT_MS, now))}
<main class="rb-main">${cap}${promptHtml(it, it.type === 'quote' ? 104 : 150, '')}</main>
${price}
<footer class="rb-foot">${keyChips(teams, [], 0)}</footer></div>`;
}

function shoutRevealHtml(rs, bl, it, teams) {
  const last = rs.i + 1 >= bl.items.length;
  const sig = JSON.stringify(rs.marks);
  return `<div class="rb rb-k">${topHtml(rs, bl, '')}
<main class="rb-main">${promptHtml(it, 66, 'k-prompt')}
<div class="k-answer"><div class="k-film">${esc(it.film)}</div>${it.filmKz ? `<div class="k-film-kz" lang="kk">${esc(it.filmKz)}</div>` : ''}<div class="k-year">${it.year}</div></div></main>
<footer class="rb-foot" data-marks data-sig="${esc(sig)}">${keyChips(teams, rs.marks, rs.price)}</footer>
<div class="rb-hint">1–4 — отметить команду (+${rs.price}) · Пробел — ${last ? 'итоги блока' : 'следующий кадр'}</div></div>`;
}

function tableHtml(teams, pts, plus) {
  const rows = teams.map((t, k) => ({ t, p: pts[t.id] || 0, k })).sort((a, b) => b.p - a.p || a.k - b.k);
  const top = rows.length ? rows[0].p : 0;
  return rows.map(({ t, p }, k) => {
    const win = !plus && p === top && top > 0;
    const val = plus && p > 0 ? `+${p}` : String(p);
    return `<div class="rb-row is-new${win ? ' is-winner' : ''}" style="--tc:${safeColor(t.color)};animation-delay:${k * 0.15}s"><span class="rb-place">${win ? '👑' : k + 1}</span><span>${esc(t.name)}</span><span class="rb-score">${val}</span></div>`;
  }).join('');
}

function bsumHtml(rs, bl, teams) {
  const nb = rs.blocks[rs.b + 1];
  return `<div class="rb rb-k"><div class="rb-center">
<div class="rb-eyebrow">Блок ${rs.b + 1} из ${rs.blocks.length} · ${esc(bl.title)}</div><h1 class="rb-title is-mid">Итоги блока</h1>
<div class="rb-table">${tableHtml(teams, rs.bpts[rs.b] || {}, true)}</div></div>
<div class="rb-hint">Пробел — ${nb ? `блок «${esc(nb.title)}»` : 'итоги раунда'}</div></div>`;
}

function doneHtml(rs, teams, ctx) {
  return `<div class="rb rb-k"><div class="rb-center">
<div class="rb-eyebrow">🎬 Кино и мемы</div><h1 class="rb-title is-mid">Итоги раунда</h1>
<div class="rb-table">${tableHtml(teams, roundPoints(rs, ctx), false)}</div></div>
<div class="rb-hint">Очки уже в общем счёте · Esc — в меню</div></div>`;
}

// Shrink [data-fit] text in steps until .rb-main holds all its children (never below MIN_FONT).
function fitMain(root) {
  const main = root.querySelector('.rb-main');
  const nodes = [...root.querySelectorAll('[data-fit]')];
  if (!main || !nodes.length) return;
  const win = root.ownerDocument.defaultView;
  const fits = () => {
    const kids = [...main.children];
    const gap = parseFloat(win.getComputedStyle(main).rowGap) || 0;
    const h = kids.reduce((s, c) => s + c.offsetHeight, 0) + gap * Math.max(0, kids.length - 1);
    return h <= main.clientHeight + 1 && nodes.every((n) => n.scrollWidth <= n.clientWidth + 1);
  };
  let k = 0;
  const apply = () => nodes.forEach((n) => {
    const s = Math.max(MIN_FONT, Math.min(Number(n.getAttribute('data-fit')) || MIN_FONT, FIT_STEPS[k]));
    n.style.fontSize = px(s);
    n.setAttribute('data-px', String(s));
  });
  apply();
  while (!fits() && k < FIT_STEPS.length - 1) { k++; apply(); }
}

function fitLater(root) {
  fitMain(root);
  const doc = root.ownerDocument;
  if (doc.fonts && doc.fonts.ready) doc.fonts.ready.then(() => { if (root.isConnected) fitMain(root); }).catch(() => {});
}

// Price badge and bar state follow the clock (2 -> 1 at DROP_MS); stops when root leaves the page.
function priceTicker(root, api, openedAt) {
  const node = root.querySelector('[data-price]');
  const box = root.querySelector('.k-price');
  if (!node || !box) return;
  const win = root.ownerDocument.defaultView;
  const now = () => (api && typeof api.now === 'function' ? api.now() : Date.now());
  const upd = () => {
    const p = now() - openedAt < DROP_MS ? PRICE_HIGH : PRICE_LOW;
    const txt = priceLabel(p);
    if (node.textContent !== txt) node.textContent = txt;
    box.classList.toggle('is-low', p === PRICE_LOW);
  };
  upd();
  const h = win.setInterval(() => { if (!root.isConnected) { win.clearInterval(h); return; } upd(); }, 200);
}

export function render(el, rs, ctx = {}, api = {}) {
  if (!el || !rs) return;
  const doc = el.ownerDocument;
  ensureStyle(doc);
  ensureKStyle(doc);
  const teams = ctx.teams || [];
  const now = api && typeof api.now === 'function' ? api.now() : ctx.now || Date.now();
  const tsig = teamsSig(teams);
  const live = ctx.live ? 1 : 0;
  const bl = blockOf(rs);
  const it = itemOf(rs);
  if (rs.phase === 'empty') {
    mount(el, 'r3k|empty', '<div class="rb rb-k"><div class="rb-center"><h1 class="rb-title">🎬 Кино и мемы</h1><p class="rb-sub">Задания не загружены — проверьте content/kino.json</p></div></div>');
  } else if (rs.phase === 'intro') {
    mount(el, `r3k|intro|${live}|${rs.blocks.length}|${rs.bad}`, introHtml(rs, ctx));
  } else if (rs.phase === 'title') {
    mount(el, `r3k|title|${rs.b}|${rs.at}|${live}`, titleHtml(rs, bl, ctx, now));
  } else if (it && isChoice(rs)) {
    const q = rs.quiz;
    if (rs.phase === 'item') {
      const root = mount(el, `r3k|q|${rs.b}|${rs.i}|${q.openedAt}|${live}|${tsig}`, choiceItemHtml(rs, bl, it, ctx, now));
      if (root) startTicker(root, api);
      el.firstElementChild.querySelectorAll('[data-team]').forEach((n) => n.classList.toggle('is-on', !!q.answers[n.getAttribute('data-team')]));
    } else {
      mount(el, `r3k|qr|${rs.b}|${rs.i}|${q.mode}|${tsig}`, choiceRevealHtml(rs, bl, it, teams, ctx));
      patch(el.firstElementChild, '.rb-results', JSON.stringify([q.marks, q.fastest]), choiceResults(q, teams));
    }
  } else if (it && rs.phase === 'item') {
    const root = mount(el, `r3k|s|${rs.b}|${rs.i}|${rs.openedAt}|${tsig}`, shoutItemHtml(rs, bl, it, teams, now));
    if (root) { startTicker(root, api); priceTicker(root, api, rs.openedAt); fitLater(root); }
  } else if (it && rs.phase === 'reveal') {
    const root = mount(el, `r3k|sr|${rs.b}|${rs.i}|${rs.at}|${tsig}`, shoutRevealHtml(rs, bl, it, teams));
    if (root) fitLater(root);
    patch(el.firstElementChild, '[data-marks]', JSON.stringify(rs.marks), keyChips(teams, rs.marks, rs.price));
  } else if (rs.phase === 'bsum') {
    mount(el, `r3k|bsum|${rs.b}|${tsig}|${JSON.stringify(rs.bpts[rs.b] || {})}`, bsumHtml(rs, bl, teams));
  } else {
    mount(el, `r3k|done|${tsig}|${JSON.stringify(roundPoints(rs, ctx))}`, doneHtml(rs, teams, ctx));
  }
}
