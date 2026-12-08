// Round 1 v2 — «Угадай мелодию» (music-v2, 08.12): intro → тренировка → «С первых нот» (mode 'chorus') → «Продолжи строчку»
// → «Аукцион» → «Поём все» → итоги. Content: content/music2.json {items:[{mode:'chorus'|'line'|'auction'|'singalong', …}]}.
// Pure part (init / reduce / done / publicPhone / phoneFor / answered / publicHost / keyHints) runs in Node;
// render() needs a DOM. Music: the reducer never touches the player. It writes a command `rs.mcmd`
// ({op:'play'|'pause'|'resume'|'more'|'fade'|'stop'}) with a new token `rs.mtok`; render() runs each new
// command once. After a page reload the current command is NOT run again (R replays), so a reload never
// blasts music by itself.
// Clocks (music-fix 08.12): the chorus price / 20-s limit and the line / auction fallbacks count heard music only:
// `playedMs` + (now − `runFrom`) while `runFrom` is set. render() reports the player status as `r1/clock {tok, on}`
// (on = the player really plays): nothing runs while YouTube loads, while the host paused (P / remote) or after a
// reload until R. A music object without status() counts as playing (old wall-clock behaviour).
// Off screen (scoreboard / lobby): render reports `r1/tick {away:true}` once the stage is hidden and `{away:false}`
// when it shows again. While away nothing moves by itself (cards, bids, 20 s, fallbacks), phones show a pause and
// presses are ignored; on return the card / bid deadlines are moved by the time away. Reports ride on r1/tick so they
// never count as a control step (state.js ctlSeq: a host-remote press is not made stale by them).
// Buzz / bid codes carry `rs.nonce` (random per init): a press a phone kept from before «заново» never matches.
// music-visual (08.12): (1) on the answer the song's own video fills the TV behind the answer card (`videoMode`,
// render moves the existing #music player with CSS only — never re-created or re-parented); «Поём все» dims it
// behind the lyrics. (2) Block «Напой» (mode 'hum', after «Аукцион»): one turn per team in team order; the song is
// on that team's captain phone only (view 'hum' carries the item id, captain.js looks the title up in
// content/music2.json — the same way the remote does), 30 s for the own team (+2), then the others shout (+1).
import { musicTrouble, esc, safeColor, mount } from './ui-b.js';

export const id = 'r1';
export const title = 'Угадай мелодию';
export const usesPhones = true;

const many = (list, act) => Object.fromEntries(list.map((k) => [k, act]));
export const keys = {
  ' ': 'r1/next', 'Enter': 'r1/right',
  ...many(['n', 'N', 'т', 'Т'], 'r1/wrong'),
  ...many(['r', 'R', 'к', 'К'], 'r1/replay'),
  ...many(['x', 'X', 'ч', 'Ч'], 'r1/spare'),
  '1': 'r1/d1', '2': 'r1/d2', '3': 'r1/d3', '4': 'r1/d4', '5': 'r1/d5',
};

export const STEP_GUARD_MS = 700;      // next / right / wrong this soon after the previous step: a double press, ignored
export const AU_STEAL_GUARD_MS = 1500; // auction «Кто знает?»: Space this soon after the music stopped is the «стоп» reflex
export const EARLY_MS = 1500;          // Space may skip a playing chorus / close the bids only after this
export const CARD_MS = 3000;           // block title card and joker card
export const TIE_MS = 300;             // presses within this of the first one are shown as 2nd / 3rd
export const PRICE_STEP_MS = 5000;     // chorus price 3 (0–5 s of playing) → 2 (5–10 s) → 1 (after 10 s)
export const CHORUS_MAX_MS = 20000;    // 20 s of playing without a right answer → reveal
export const BID_MS = 10000;
export const BID_OPTIONS = [1, 2, 3, 5];
export const OPEN_SECS = 5;            // auction without bids: everybody hears 5 s
export const LIVE_SECS = 3;            // live auction: seconds when the host picked a team but no seconds
export const STOP_SLACK_MS = 2500;     // line / auction: fallback when the player never reports 'ended'
export const AU_PTS_FAST = 3;          // auction right with N ≤ 2 s
export const AU_PTS = 2;               // auction right with N ≥ 3 s
export const STEAL_PTS = 1;
export const LINE_PTS = 1;
export const JOKER_MULT = 2;
export const HUM_MS = 30000;           // «Напой»: the own team guesses within 30 s
export const HUM_PTS = 2;              // own team guessed
export const HUM_REVEAL_S = 12;        // the reveal plays the song from `start` this long (with the video)
const AFTER_S = 12, RESUME_S = 8, SING_S = 55, LINE_DUR_S = 15, CHORUS_DUR_S = 10;

const MODES = ['chorus', 'line', 'auction', 'hum', 'singalong'];
export const BLOCKS = [
  { mode: 'chorus', title: 'С первых нот', rule: 'Капитан жмёт «ЗНАЕМ!» — первые отвечают. Раньше — дороже: 3 → 2 → 1' },
  { mode: 'line', title: 'Продолжи строчку', rule: 'Музыка оборвётся — первый «ЗНАЕМ!» поёт, что дальше. Верно — +1' },
  { mode: 'auction', title: 'Аукцион', rule: 'Тайная ставка: с какой секунды угадаете? Меньше всех — слушает и отвечает' },
  { mode: 'hum', title: 'Напой', rule: 'Один игрок напевает песню без слов — своя команда угадывает за 30 секунд' },
  { mode: 'singalong', title: 'Поём все', rule: 'Без очков — просто поём вместе!' },
];
// accent colour per block (TV): header, rules title, equalizer, timers
export const ACCENT = { chorus: '#F2C14E', line: '#2ED3C0', auction: '#FF5FA2', hum: '#A884FF', singalong: '#FF6B57' };
// Rules screen of each block (flow-A 08.12: host-paced, Space goes on): what happens, how to answer, points.
// [phones mode, live mode]; the host reads them aloud (the remote gets `say`).
export const RULES = {
  chorus: [
    ['Играет песня с самого начала', 'Знаете — капитан жмёт «ЗНАЕМ!» на телефоне. Кто первый — отвечает вслух', 'Верно: первые 5 с — 3 очка, потом 2, потом 1. Неверно — ждёте следующую песню'],
    ['Играет песня с самого начала', 'Знаете — кричите «Знаем!». Ведущий отметит, кто первый', 'Верно: первые 5 с — 3 очка, потом 2, потом 1. Неверно — ждёте следующую песню'],
  ],
  line: [
    ['Играет песня — и вдруг музыка обрывается', 'Кто знает, как дальше, — капитан жмёт «ЗНАЕМ!», и команда поёт следующую строчку', 'Спели верно — 1 очко. Неверно — отвечают другие'],
    ['Играет песня — и вдруг музыка обрывается', 'Знаете, как дальше, — пойте следующую строчку!', 'Спели верно — 1 очко (может получить и не одна команда)'],
  ],
  auction: [
    ['Тайная ставка на телефоне: за сколько секунд узнаете песню — 1, 2, 3 или 5. Или «Пас»', 'Меньше всех — слушает столько секунд и отвечает вслух', 'Верно: за 1–2 с — 3 очка, за 3–5 с — 2. Неверно — другие кричат ответ за 1 очко'],
    ['Ставки вслух: за сколько секунд узнаете песню — 1, 2, 3 или 5', 'Меньше всех — слушает столько секунд и отвечает', 'Верно: за 1–2 с — 3 очка, за 3–5 с — 2. Неверно — другие кричат ответ за 1 очко'],
  ],
  hum: [
    ['Один игрок вашей команды видит песню на телефоне капитана и напевает её БЕЗ СЛОВ: мычать, «на-на-на» — можно, слова и жесты — нельзя', 'Своя команда угадывает за 30 секунд — +2', 'Не угадали — другие команды могут крикнуть ответ: первый верный +1'],
    ['Ведущий тихо покажет песню одному игроку команды — он напевает её БЕЗ СЛОВ: мычать, «на-на-на» — можно, слова и жесты — нельзя', 'Своя команда угадывает за 30 секунд — +2', 'Не угадали — другие команды могут крикнуть ответ: первый верный +1'],
  ],
  singalong: [
    ['Последняя песня — без очков', 'Слова на экране — поём все вместе!', 'Песня начнётся, когда ведущий нажмёт «Дальше»'],
    ['Последняя песня — без очков', 'Слова на экране — поём все вместе!', 'Песня начнётся, когда ведущий нажмёт «Дальше»'],
  ],
};
export const rulesOf = (mode, live) => (RULES[mode] || [[], []])[live ? 1 : 0];

const NONE = (rs) => ({ rs, score: [] });
const num = (v, d) => (v === null || v === '' || v === undefined || !Number.isFinite(Number(v)) ? d : Number(v));
const posNum = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };
const str = (v) => (v == null ? '' : String(v));

// one content item -> the item the round plays (defaults filled in); null = unusable. Also used by the music check.
export function cleanItem(x, k) {
  if (!x || typeof x !== 'object' || !MODES.includes(x.mode)) return null;
  const yt = str(x.yt).trim();
  if (!yt) return null;
  const start = Math.max(0, num(x.start, 0));
  let alts = (Array.isArray(x.alts) ? x.alts : []).filter((a) => typeof a === 'string' && a.trim()).map((a) => a.trim());
  const altStarts = {};
  if (x.altStarts && typeof x.altStarts === 'object') {
    for (const [a, v] of Object.entries(x.altStarts)) if (Number.isFinite(Number(v))) altStarts[a] = Math.max(0, Number(v));
  }
  // «Продолжи строчку» needs the exact moment: alts with a measured offset first, alts whose offset was not
  // measured reliably (content `altTimingUnverified`) last — they play only when nothing else does
  const unv = new Set(Array.isArray(x.altTimingUnverified) ? x.altTimingUnverified : []);
  if (x.mode === 'line') {
    const rank = (a) => (unv.has(a) ? 2 : a in altStarts ? 0 : 1);
    alts = alts.map((a, j) => [a, j]).sort((p, q) => rank(p[0]) - rank(q[0]) || p[1] - q[1]).map((p) => p[0]);
  }
  const it = {
    id: str(x.id) || `m${k + 1}`, k, mode: x.mode, title: str(x.title), artist: str(x.artist), year: x.year ?? '',
    lang: str(x.lang), yt, alts, altStarts, start, spare: !!x.spare,
  };
  if (x.mode === 'chorus') { it.dur = posNum(x.dur, CHORUS_DUR_S); it.after = posNum(x.after, AFTER_S); }
  else if (x.mode === 'line') {
    const stop = num(x.stopAt, NaN);
    it.stopAt = stop > start ? stop : start + LINE_DUR_S;
    it.prevLine = str(x.prevLine); it.answerLine = str(x.answerLine); it.resume = posNum(x.resume, RESUME_S);
  } else if (x.mode === 'auction') it.after = posNum(x.after, AFTER_S);
  else if (x.mode === 'hum') it.after = posNum(x.after ?? x.dur, HUM_REVEAL_S);   // `start` = the reveal clip (after the guess)
  else {
    it.dur = posNum(x.dur, SING_S);
    const l = x.lrclib;
    it.lrclib = l && l.track_name ? { track_name: str(l.track_name), artist_name: str(l.artist_name), duration: num(l.duration, 0) } : null;
    it.lrcOffset = num(x.lrcOffset, 0);
  }
  return it;
}

// Deterministic "random": content.seed if given, else a hash of the items -> the joker survives reloads and resets.
export function seedOf(content, items) {
  if (content && Number.isFinite(content.seed)) return Math.abs(Math.trunc(content.seed));
  let h = 2166136261;
  const s = items.map((x) => `${x.id}|${x.title}`).join(';');
  for (let k = 0; k < s.length; k++) { h ^= s.charCodeAt(k); h = Math.imul(h, 16777619) >>> 0; }
  return h;
}

export function init(content) {
  const raw = content && Array.isArray(content.items) ? content.items : [];
  const seen = new Set();
  const all = [];
  let bad = 0;
  raw.forEach((x, k) => {
    const it = cleanItem(x, k);
    if (!it) { bad++; return; }
    while (seen.has(it.id)) it.id += '_';
    seen.add(it.id);
    all.push(it);
  });
  const items = [];
  const spares = [];
  for (const b of BLOCKS) for (const it of all) if (it.mode === b.mode) (it.spare ? spares : items).push(it);
  const blocks = [];
  for (const b of BLOCKS) {
    const from = items.findIndex((x) => x.mode === b.mode);
    if (from < 0) continue;
    let to = from;
    while (to + 1 < items.length && items[to + 1].mode === b.mode) to++;
    blocks.push({ mode: b.mode, title: b.title, rule: b.rule, from, to });
  }
  const seed = seedOf(content, items);
  // the joker is never the first song (that one teaches the button)
  const ch = items.map((x, i) => (x.mode === 'chorus' ? i : -1)).filter((i) => i >= 0);
  const pool = ch.length > 1 ? ch.slice(1) : ch;
  return {
    v: 2, items, spares, blocks, bad, seed, joker: pool.length ? pool[seed % pool.length] : -1,
    nonce: Math.floor(Math.random() * 2176782336).toString(36), away: null,
    phase: items.length ? 'intro' : 'empty', i: -1, b: -1, at: null, phaseAt: 0, cardUntil: 0,
    mtok: 0, mcmd: null, ptok: 0, alt: 0, failed: null,
    win: 0, presses: [], locked: [], first: null, buzzPrice: 0, playedMs: 0, runFrom: null,
    playAt: 0, natural: false, awarded: [],
    bids: {}, bidSeq: 0, deadline: 0, winner: null, secs: 0, liveTeam: null, liveN: null, bidMode: null,
    verdict: null, got: {}, pts: {}, prac: { win: 0, presses: [] },
    // flow-A: the ЗНАЕМ! practice runs once, before the first block that uses the button; the auction gets a
    // practice bid before its first song (phones mode). `awayBy`: why the round is frozen (screen / hold).
    pracDone: false, bprac: null, bpracDone: false, awayBy: {},
  };
}

// ---------------------------------------------------------------- helpers (exported for tests / harness)
export function current(rs) { return rs && rs.i >= 0 ? rs.items[rs.i] || null : null; }
export function blockOf(rs, i) { return rs.blocks.findIndex((b) => i >= b.from && i <= b.to); }
export function isJoker(rs) { return !!rs && rs.i >= 0 && rs.i === rs.joker; }
// one play command; "every recording failed" (r1/failed) and "fragment over" (r1/stopped) are reported for it
export function runTok(rs) { return `${rs.i}|${rs.ptok}`; }
// phone codes: practice window, chorus buzz window, auction bids (random part per round init)
export function pracQid(rs) { return `p.${rs.nonce || ''}.${rs.prac.win}`; }
export function buzzQid(rs) { const it = current(rs); return it ? `${it.id}.${rs.nonce || ''}.${rs.win}` : null; }
export function bidQid(rs) { const it = current(rs); return it ? `${it.id}.${rs.nonce || ''}.bid` : null; }
export function altsLeft(rs) {
  const it = current(rs);
  if (!it || rs.failed === runTok(rs)) return 0;
  return Math.max(0, it.alts.length - (rs.alt || 0));
}
export function sparesLeft(rs) { const it = current(rs); return it ? rs.spares.filter((s) => s.mode === it.mode).length : 0; }
// ms of music heard so far in this play (the clock runs only while render reports the player playing; it stops while a team answers)
export function played(rs, now) { return Math.max(0, (rs.playedMs || 0) + (rs.runFrom != null ? Math.max(0, now - rs.runFrom) : 0)); }
export function priceAt(ms) { return ms < PRICE_STEP_MS ? 3 : ms < 2 * PRICE_STEP_MS ? 2 : 1; }
// presses shown next to the first team: within TIE_MS of the earliest press (the host may override with 1–4)
export function ties(rs) {
  const lead = rs.presses[0];
  return lead ? rs.presses.filter((p) => p.team !== rs.first && p.at - lead.at <= TIE_MS) : [];
}
export function auctionPts(secs) { return secs <= 2 ? AU_PTS_FAST : AU_PTS; }

// «Напой»: one turn per team, teams in order; fewer hum songs than teams -> the songs there are
export function humTurns(rs, ctx = {}, blk = rs.blocks.find((b) => b.mode === 'hum')) {
  if (!blk) return 0;
  const len = blk.to - blk.from + 1;
  const n = Array.isArray(ctx.teams) ? ctx.teams.length : 0;
  return n ? Math.min(len, n) : len;
}
// the team whose turn it is (null outside the block or without teams)
export function humTeamOf(rs, ctx = {}) {
  const it = current(rs);
  const blk = rs.blocks[rs.b];
  if (!it || it.mode !== 'hum' || !blk || blk.mode !== 'hum') return null;
  const t = (Array.isArray(ctx.teams) ? ctx.teams : [])[rs.i - blk.from];
  return t ? t.id : null;
}
export function humQid(rs) { const it = current(rs); return it ? `${it.id}.${rs.nonce || ''}.hum.${rs.win}` : null; }
// hum songs past the number of turns are not played: position / total as the players see them
function skippedHum(rs, ctx) { const b = rs.blocks.find((x) => x.mode === 'hum'); return b ? b.to - b.from + 1 - humTurns(rs, ctx, b) : 0; }
export function shownTotal(rs, ctx = {}) { return rs.items.length - skippedHum(rs, ctx); }
function shownIndex(rs, ctx) {
  const b = rs.blocks.find((x) => x.mode === 'hum');
  return rs.i + 1 - (b && rs.i > b.to ? skippedHum(rs, ctx) : 0);
}
function blockLen(rs, ctx, blk) { return blk.mode === 'hum' ? humTurns(rs, ctx, blk) : blk.to - blk.from + 1; }

// Video on the TV (music-visual): 'full' — the song's video fills the TV behind the answer card;
// 'dim' — dimmed behind the lyrics («Поём все»); 'off' — hidden (it often shows the title, so never before the answer).
// render shows it only once the play of this answer really started (a failed player keeps the plain card).
const VIDEO_MODES = ['chorus', 'line', 'auction', 'hum'];
export function videoMode(rs) {
  const it = rs ? current(rs) : null;
  if (!it) return 'off';
  if (rs.phase === 'reveal' && VIDEO_MODES.includes(it.mode)) return 'full';
  if (rs.phase === 'sing' && it.mode === 'singalong') return 'dim';
  return 'off';
}

// Clip for js/host/music.js. alt = which recording to start from; later ones stay automatic fallbacks.
// altStarts {id: sec} (an upload where the song starts later) shifts the start of that recording.
export function clipOf(item, alt = 0, start = item.start, dur = CHORUS_DUR_S) {
  const ids = [item.yt, ...item.alts];
  const k = Math.max(0, Math.min(Number(alt) || 0, ids.length - 1));
  const shift = start - item.start;
  const starts = {};
  for (const x of ids.slice(k)) if (item.altStarts && Number.isFinite(item.altStarts[x])) starts[x] = Math.max(0, item.altStarts[x] + shift);
  const clip = { yt: ids[k], alts: ids.slice(k + 1), start: Math.max(0, start), dur: Math.max(1, dur) };
  if (Object.keys(starts).length) clip.starts = starts;
  return clip;
}

function cmd(rs, c) {
  const mtok = (rs.mtok || 0) + 1;
  return { ...rs, mtok, mcmd: c, ptok: c.op === 'play' ? mtok : rs.ptok };
}
function playCmd(rs, start, dur) { return cmd(rs, { op: 'play', clip: clipOf(current(rs), rs.alt, start, dur) }); }

const teamIds = (ctx) => (ctx && Array.isArray(ctx.teams) ? ctx.teams.map((t) => t.id) : []);
function teamOk(ctx, t) {
  if (typeof t !== 'string' || !t) return false;
  const ids = teamIds(ctx);
  return !ids.length || ids.includes(t);
}
function give(rs, team, pts) {
  return { ...rs, pts: { ...rs.pts, [team]: (rs.pts[team] || 0) + pts }, got: { ...rs.got, [team]: (rs.got[team] || 0) + pts } };
}
function note(rs, extra = '') { const it = current(rs); return `${it ? `${it.id} · ${it.title}` : ''}${extra}`; }
function toggle(rs, team, pts) {
  if (rs.awarded.includes(team)) {
    return { rs: give({ ...rs, awarded: rs.awarded.filter((t) => t !== team) }, team, -pts), score: [{ team, pts: -pts, note: note(rs, ' снято') }] };
  }
  return { rs: give({ ...rs, awarded: [...rs.awarded, team] }, team, pts), score: [{ team, pts, note: note(rs) }] };
}

// ---------------------------------------------------------------- phases
const FRESH = {
  alt: 0, failed: null, presses: [], locked: [], first: null, buzzPrice: 0, playedMs: 0, runFrom: null, natural: false,
  awarded: [], bids: {}, bidSeq: 0, deadline: 0, winner: null, secs: 0, liveTeam: null, liveN: null, bidMode: null, verdict: null, got: {},
};

function startItem(rs, i, now) {
  const it = rs.items[i];
  const base = { ...rs, ...FRESH, i, b: blockOf(rs, i), at: now, phaseAt: now, playAt: now, win: rs.win + 1 };
  if (it.mode === 'chorus') return playCmd({ ...base, phase: 'play' }, it.start, CHORUS_MAX_MS / 1000 + 1);
  if (it.mode === 'line') return playCmd({ ...base, phase: 'play' }, it.start, it.stopAt - it.start);
  if (it.mode === 'auction') return cmd({ ...base, phase: 'bid', deadline: now + BID_MS }, { op: 'fade' });
  if (it.mode === 'hum') return cmd({ ...base, phase: 'hum' }, { op: 'fade' });   // waits for the hummer: Space starts 30 s
  return playCmd({ ...base, phase: 'sing' }, it.start, it.dur);
}

// go to item i: the block's rules screen first when the block changes, the joker card before the joker song.
// Both wait for the host (Space / remote «Дальше»): nothing moves by itself (flow-A 08.12).
function enter(rs, i, now) {
  if (i >= rs.items.length) return cmd({ ...rs, ...FRESH, phase: 'end', i: rs.items.length, at: now, phaseAt: now }, { op: 'fade' });
  const b = blockOf(rs, i);
  if (b !== rs.b) return cmd({ ...rs, ...FRESH, phase: 'card', i, b, at: now, phaseAt: now, cardUntil: 0 }, { op: 'fade' });
  if (i === rs.joker && rs.phase !== 'joker') return cmd({ ...rs, ...FRESH, phase: 'joker', i, at: now, phaseAt: now, cardUntil: 0 }, { op: 'fade' });
  return startItem(rs, i, now);
}
const BUZZ_MODES = ['chorus', 'line'];
// after a block's rules screen: the practice that block needs (once), else its first song
function afterCard(rs, now, ctx) {
  const it = current(rs);
  const mode = it ? it.mode : null;
  if (BUZZ_MODES.includes(mode) && !rs.pracDone) return { ...rs, phase: 'practice', at: now, phaseAt: now, prac: { win: rs.prac.win + 1, presses: [] } };
  if (mode === 'auction' && !rs.bpracDone && !ctx.live) return { ...rs, phase: 'bprac', at: now, phaseAt: now, bprac: { bids: {}, n: 0 } };
  return enter(rs, rs.i, now);
}
export function pbidQid(rs) { return `pb.${rs.nonce || ''}`; }
// practice bid: lowest wins, a tie goes to the earlier one (same rule as the real bids)
export function pracWinner(rs) {
  const list = Object.entries((rs.bprac && rs.bprac.bids) || {}).filter(([, b]) => b.n > 0).sort((a, b) => a[1].n - b[1].n || a[1].k - b[1].k);
  return list.length ? { team: list[0][0], secs: list[0][1].n } : null;
}

function reveal(rs, now, verdict) {
  const it = current(rs);
  const r = { ...rs, phase: 'reveal', at: now, phaseAt: now, verdict: verdict || rs.verdict, playedMs: played(rs, now), runFrom: null };
  if (it.mode === 'hum') return playCmd(r, it.start, it.after || HUM_REVEAL_S);   // nothing played yet: the song now, with its video
  if (it.mode === 'line') return rs.natural ? cmd(r, { op: 'more', sec: it.resume }) : playCmd(r, it.stopAt, it.resume);
  return cmd(r, { op: 'more', sec: it.after || AFTER_S });
}

function closeBids(rs, now, ctx) {
  const live = !!ctx.live;
  let winner = null;
  let secs = 0;
  if (live) {
    winner = rs.liveTeam;
    secs = rs.liveN || LIVE_SECS;
  } else {
    const list = Object.entries(rs.bids).filter(([, b]) => b.n > 0).sort((a, b) => a[1].n - b[1].n || a[1].at - b[1].at || a[1].k - b[1].k);
    if (list.length) { winner = list[0][0]; secs = list[0][1].n; }
  }
  if (!winner) secs = OPEN_SECS;
  return { ...rs, phase: 'bids', at: now, phaseAt: now, winner, secs, bidMode: live ? 'live' : 'phones' };
}

// not a guarded step: the host may give the verdict the moment the music stops (Enter / N in auAnswer); Space in
// auSteal waits AU_STEAL_GUARD_MS (from phaseAt) so the «стоп» Space that met a natural end never skips «Кто знает?»
function auStop(rs, now, natural) {
  return { ...rs, phase: rs.winner ? 'auAnswer' : 'auSteal', phaseAt: now, natural };
}

function press(rs, team, at, byHost) {
  if (rs.phase === 'practice') {
    if (rs.prac.presses.some((p) => p.team === team)) return NONE(rs);
    return { rs: { ...rs, prac: { ...rs.prac, presses: [...rs.prac.presses, { team, at, host: !!byHost }] } }, score: [] };
  }
  const it = current(rs);
  if (!it || !BUZZ_MODES.includes(it.mode) || rs.locked.includes(team) || rs.presses.some((p) => p.team === team)) return NONE(rs);
  const presses = [...rs.presses, { team, at, host: !!byHost }];
  if (it.mode === 'line') {
    // «Продолжи строчку»: the button opens when the music stopped (cont); the first press sings
    if (rs.phase === 'cont') return { rs: { ...rs, phase: 'lbuzz', presses, first: team, buzzPrice: LINE_PTS }, score: [] };
    if (rs.phase === 'lbuzz') return { rs: { ...rs, presses }, score: [] };
    return NONE(rs);
  }
  if (rs.phase === 'play') {
    const ms = played(rs, at);
    return { rs: cmd({ ...rs, phase: 'buzz', presses, first: team, buzzPrice: priceAt(ms), playedMs: ms, runFrom: null }, { op: 'pause' }), score: [] };
  }
  if (rs.phase === 'buzz') return { rs: { ...rs, presses }, score: [] };
  return NONE(rs);
}

function next(rs, now, ctx) {
  const it = current(rs);
  switch (rs.phase) {
    case 'intro': return { rs: enter(rs, 0, now), score: [] };   // → the first block's rules
    case 'practice': return { rs: enter({ ...rs, pracDone: true }, rs.i < 0 ? 0 : rs.i, now), score: [] };
    case 'card': return { rs: afterCard(rs, now, ctx), score: [] };
    case 'joker': return { rs: enter(rs, rs.i, now), score: [] };
    case 'bprac': return { rs: { ...rs, phase: 'bpshow', at: now, phaseAt: now }, score: [] };
    case 'bpshow': return { rs: enter({ ...rs, bpracDone: true }, rs.i, now), score: [] };
    case 'lbuzz': return NONE(rs);                                // a verdict is needed: Enter / N
    case 'play':
      if (it.mode === 'chorus') return now - rs.phaseAt >= EARLY_MS ? { rs: reveal(rs, now, 'none'), score: [] } : NONE(rs);
      return { rs: cmd({ ...rs, phase: 'cont', at: now, natural: false }, { op: 'pause' }), score: [] };
    case 'cont': return { rs: reveal(rs, now), score: [] };
    case 'bid': return ctx.live || now - rs.phaseAt >= EARLY_MS ? { rs: closeBids(rs, now, ctx), score: [] } : NONE(rs);
    case 'bids': return { rs: playCmd({ ...rs, phase: 'auPlay', at: now, phaseAt: now, playAt: now, natural: false, playedMs: 0, runFrom: null }, it.start, rs.secs), score: [] };
    case 'auPlay': return { rs: cmd(auStop(rs, now, false), { op: 'pause' }), score: [] };
    case 'auSteal':
      if (now - (rs.phaseAt || 0) >= 0 && now - (rs.phaseAt || 0) < AU_STEAL_GUARD_MS) return NONE(rs);   // final-fix2 8
      return { rs: reveal(rs, now, rs.verdict || 'wrong'), score: [] };
    case 'hum': return { rs: { ...rs, phase: 'humGo', at: now, phaseAt: now, deadline: now + HUM_MS }, score: [] };  // the hummer is ready
    case 'humGo': return NONE(rs);                                // a verdict is needed: Enter / N (or the time runs out)
    case 'humSteal': return { rs: reveal(rs, now, 'none'), score: [] };   // nobody shouted the right answer
    case 'reveal': case 'sing': return { rs: enter(rs, nextIndex(rs, ctx), now), score: [] };
    default: return NONE(rs);
  }
}
// after a song: the next one; after the last «Напой» turn (one per team) the next block
function nextIndex(rs, ctx) {
  const it = current(rs);
  const blk = rs.blocks[rs.b];
  if (it && it.mode === 'hum' && blk && blk.mode === 'hum' && rs.i - blk.from + 1 >= humTurns(rs, ctx, blk)) return blk.to + 1;
  return rs.i + 1;
}

function right(rs, now, ctx) {
  if (rs.phase === 'buzz' && rs.first) {
    const pts = rs.buzzPrice * (isJoker(rs) ? JOKER_MULT : 1);
    const r = reveal(give(rs, rs.first, pts), now, 'right');
    return { rs: r, score: [{ team: rs.first, pts, note: note(rs, isJoker(rs) ? ' 🃏×2' : '') }] };
  }
  if ((rs.phase === 'auPlay' || rs.phase === 'auAnswer') && rs.winner) {
    const pts = auctionPts(rs.secs);
    return { rs: reveal(give(rs, rs.winner, pts), now, 'right'), score: [{ team: rs.winner, pts, note: note(rs, ` · ${rs.secs} с`) }] };
  }
  if (rs.phase === 'lbuzz' && rs.first) {
    // the team that pressed sang the line right: +1 (as a toggle, so 1–4 on the answer screen can take it back)
    if (rs.awarded.includes(rs.first)) return { rs: reveal(rs, now, 'right'), score: [] };
    const r = give({ ...rs, awarded: [...rs.awarded, rs.first] }, rs.first, LINE_PTS);
    return { rs: reveal(r, now, 'right'), score: [{ team: rs.first, pts: LINE_PTS, note: note(rs) }] };
  }
  if (rs.phase === 'humGo' || (rs.phase === 'humSteal' && rs.verdict === 'time')) {
    // «Напой»: the own team guessed within 30 s — or just as the time ran out (final-fix2 5: Enter on humSteal 'time')
    const team = humTeamOf(rs, ctx);
    if (!team) return { rs: reveal(rs, now, 'right'), score: [] };
    return { rs: reveal(give(rs, team, HUM_PTS), now, 'right'), score: [{ team, pts: HUM_PTS, note: note(rs, ' · напели') }] };
  }
  // Enter elsewhere = Space, except while a song plays or bids are open (a lost buzz must not skip the song);
  // «Напой»: Space starts the 30 s, Enter is only «угадали» (never «нет ответа» in the steal phase)
  if (['play', 'bid', 'bprac', 'buzz', 'lbuzz', 'auAnswer', 'auPlay', 'hum', 'humSteal'].includes(rs.phase)) return NONE(rs);
  return next(rs, now, ctx);
}

function wrong(rs, now, ctx) {
  if (rs.phase === 'humGo') return { rs: { ...rs, phase: 'humSteal', at: now, phaseAt: now, verdict: 'wrong' }, score: [] };
  if (rs.phase === 'lbuzz' && rs.first) {
    const locked = [...rs.locked, rs.first];
    const ids = teamIds(ctx);
    if (ids.length && ids.every((t) => locked.includes(t))) return { rs: reveal({ ...rs, locked }, now, 'wrong'), score: [] };
    return { rs: { ...rs, phase: 'cont', at: now, locked, first: null, presses: [], win: rs.win + 1 }, score: [] };
  }
  if (rs.phase === 'buzz' && rs.first) {
    const locked = [...rs.locked, rs.first];
    const ids = teamIds(ctx);
    if (ids.length && ids.every((t) => locked.includes(t))) return { rs: reveal({ ...rs, locked }, now, 'wrong'), score: [] };
    return { rs: cmd({ ...rs, phase: 'play', at: now, locked, first: null, presses: [], win: rs.win + 1, runFrom: null }, { op: 'resume' }), score: [] };
  }
  if ((rs.phase === 'auPlay' || rs.phase === 'auAnswer') && rs.winner) {
    const r = { ...rs, phase: 'auSteal', at: now, phaseAt: now, awarded: [], verdict: 'wrong' };
    return { rs: rs.phase === 'auPlay' ? cmd(r, { op: 'pause' }) : r, score: [] };
  }
  return NONE(rs);
}

function teamAct(rs, team, now, ctx) {
  const it = current(rs);
  if (!teamOk(ctx, team)) return NONE(rs);
  if (rs.phase === 'practice') return press(rs, team, now, true);
  if (!it) return NONE(rs);
  if (it.mode === 'chorus') {
    if (rs.phase === 'play') return press(rs, team, now, true);                 // the host saw who was first (live mode, shouting)
    if (rs.phase === 'buzz' && team !== rs.first && !rs.locked.includes(team)) return { rs: { ...rs, first: team }, score: [] }; // host override
    return NONE(rs);
  }
  if (it.mode === 'line' && rs.phase === 'lbuzz') {
    return team !== rs.first && !rs.locked.includes(team) ? { rs: { ...rs, first: team }, score: [] } : NONE(rs); // another team sings
  }
  if (it.mode === 'line' && (rs.phase === 'play' || rs.phase === 'cont' || rs.phase === 'reveal')) return toggle(rs, team, LINE_PTS);
  if (it.mode === 'hum' && team !== humTeamOf(rs, ctx)) {
    // the first other team that shouted the right answer: +1 and the answer; on the answer screen the same digit takes it back
    if (rs.phase === 'humSteal') { const r = toggle(rs, team, STEAL_PTS); return { rs: reveal(r.rs, now, 'steal'), score: r.score }; }
    if (rs.phase === 'reveal' && rs.verdict !== 'right') return toggle(rs, team, STEAL_PTS);
  }
  if (it.mode === 'auction') {
    if (rs.phase === 'bid' && ctx.live) {
      if (rs.liveTeam === team && rs.liveN == null) return { rs: { ...rs, liveTeam: null }, score: [] };
      return { rs: { ...rs, liveTeam: team, liveN: rs.liveTeam === team ? rs.liveN : null }, score: [] };
    }
    if ((rs.phase === 'auSteal' || (rs.phase === 'reveal' && rs.verdict !== 'right')) && team !== rs.winner) return toggle(rs, team, STEAL_PTS);
  }
  return NONE(rs);
}

function secsAct(rs, n, ctx) {
  const it = current(rs);
  if (!it || it.mode !== 'auction' || rs.phase !== 'bid' || !ctx.live || !BID_OPTIONS.includes(n)) return NONE(rs);
  return { rs: { ...rs, liveN: n }, score: [] };
}

// digit keys: 1–4 = team, except in a live auction once a team is chosen: 1 / 2 / 3 / 5 = seconds
function digit(rs, d, now, ctx) {
  const it = current(rs);
  const liveSecs = it && it.mode === 'auction' && rs.phase === 'bid' && ctx.live && rs.liveTeam && rs.liveN == null;
  if (liveSecs || d === 5) return secsAct(rs, d, ctx);
  const t = (ctx.teams || [])[d - 1];
  return t ? teamAct(rs, t.id, now, ctx) : NONE(rs);
}

function replay(rs, now) {
  const it = current(rs);
  if (rs.phase === 'practice') return { rs: { ...rs, prac: { win: rs.prac.win + 1, presses: [] } }, score: [] };
  if (!it) return NONE(rs);
  if (it.mode === 'chorus' && rs.phase === 'play') {
    // the song from the top: price back to 3, fresh buttons; teams that were wrong stay out
    return { rs: playCmd({ ...rs, presses: [], first: null, playedMs: 0, runFrom: null, phaseAt: now, win: rs.win + 1 }, it.start, CHORUS_MAX_MS / 1000 + 1), score: [] };
  }
  if (it.mode === 'line' && (rs.phase === 'play' || rs.phase === 'cont' || rs.phase === 'lbuzz')) {
    return { rs: playCmd({ ...rs, phase: 'play', playAt: now, natural: false, playedMs: 0, runFrom: null, presses: [], first: null, win: rs.win + 1 }, it.start, it.stopAt - it.start), score: [] };
  }
  if (rs.phase === 'auPlay' || rs.phase === 'auAnswer') {
    return { rs: playCmd({ ...rs, phase: 'auPlay', playAt: now, natural: false, playedMs: 0, runFrom: null }, it.start, rs.secs), score: [] };
  }
  if (rs.phase === 'sing') return { rs: playCmd({ ...rs, playAt: now }, it.start, it.dur), score: [] };
  if (rs.phase === 'reveal') {
    if (it.mode === 'line') return { rs: playCmd(rs, Math.max(0, it.stopAt - 3), it.resume + 3), score: [] };
    return { rs: playCmd(rs, it.start, it.after || AFTER_S), score: [] };
  }
  return NONE(rs);
}

// X: the next recording of the same song (restarts the part that is playing); no recording left -> a spare
// song of the same block (content `spare:true`), started fresh.
function spare(rs, now) {
  const it = current(rs);
  if (!it) return NONE(rs);
  const musicPhase = ['play', 'cont', 'auPlay', 'auAnswer', 'sing', 'reveal'].includes(rs.phase);
  if (musicPhase && altsLeft(rs) > 0) {
    const r = replay({ ...rs, alt: (rs.alt || 0) + 1, failed: null }, now);
    if (r.rs !== rs) return r;
  }
  if (!['play', 'cont', 'bid', 'bids', 'auPlay', 'auAnswer', 'sing', 'hum'].includes(rs.phase)) return NONE(rs);   // hum: before the 30 s only
  const k = rs.spares.findIndex((s) => s.mode === it.mode);
  if (k < 0) return NONE(rs);
  const items = rs.items.slice();
  items[rs.i] = rs.spares[k];
  return { rs: startItem({ ...rs, items, spares: rs.spares.filter((_, j) => j !== k) }, rs.i, now), score: [] };
}

function phoneIn(rs, a, ctx) {
  if (ctx.live || rs.away != null || !teamOk(ctx, a.team)) return NONE(rs);
  const p = a.payload || {};
  const at = Number.isFinite(a.at) ? a.at : Number(ctx.now) || 0;
  const it = current(rs);
  if (a.kind === 'answer') {
    if (rs.phase === 'practice' && p.qid === pracQid(rs)) return press(rs, a.team, at, false);
    if (it && it.mode === 'chorus' && (rs.phase === 'play' || rs.phase === 'buzz') && p.qid === buzzQid(rs)) return press(rs, a.team, at, false);
    if (it && it.mode === 'line' && (rs.phase === 'cont' || rs.phase === 'lbuzz') && p.qid === buzzQid(rs)) return press(rs, a.team, at, false);
    return NONE(rs);
  }
  // auction practice bid (not counted): every team bid -> the bids are shown
  if (a.kind === 'bet' && rs.phase === 'bprac' && p.qid === pbidQid(rs)) {
    const pb = rs.bprac || { bids: {}, n: 0 };
    if (pb.bids[a.team]) return NONE(rs);
    const v = Number(p.value ?? p.bet ?? p.choice);
    if (!(v === 0 || BID_OPTIONS.includes(v))) return NONE(rs);
    const r = { ...rs, bprac: { bids: { ...pb.bids, [a.team]: { n: v, k: pb.n } }, n: pb.n + 1 } };
    const ids = teamIds(ctx);
    if (ids.length && ids.every((t) => r.bprac.bids[t])) return { rs: { ...r, phase: 'bpshow', at, phaseAt: at }, score: [] };
    return { rs: r, score: [] };
  }
  if (a.kind === 'bet' && it && it.mode === 'auction' && rs.phase === 'bid' && p.qid === bidQid(rs)) {
    if (rs.bids[a.team] || at > rs.deadline) return NONE(rs);
    const v = Number(p.value ?? p.bet ?? p.choice);
    if (!(v === 0 || BID_OPTIONS.includes(v))) return NONE(rs);
    const bids = { ...rs.bids, [a.team]: { n: v, at, k: rs.bidSeq } };
    const r = { ...rs, bids, bidSeq: rs.bidSeq + 1 };
    const ids = teamIds(ctx);
    if (ids.length && ids.every((t) => bids[t])) return { rs: closeBids(r, at, ctx), score: [] };
    return { rs: r, score: [] };
  }
  return NONE(rs);
}

function tick(rs, now, ctx) {
  const it = current(rs);
  // rules screens and the joker card no longer move by themselves (flow-A): only Space / remote «Дальше»
  if (!it) return NONE(rs);
  if (rs.phase === 'play' && it.mode === 'chorus' && played(rs, now) >= CHORUS_MAX_MS) return { rs: reveal(rs, now, 'none'), score: [] };
  if (rs.phase === 'play' && it.mode === 'line' && played(rs, now) >= (it.stopAt - it.start) * 1000 + STOP_SLACK_MS) {
    return { rs: { ...rs, phase: 'cont', at: now, natural: true }, score: [] };
  }
  if (rs.phase === 'bid' && !ctx.live && now >= rs.deadline) return { rs: closeBids(rs, now, ctx), score: [] };
  if (rs.phase === 'auPlay' && played(rs, now) >= rs.secs * 1000 + STOP_SLACK_MS) return { rs: auStop(rs, now, true), score: [] };
  if (rs.phase === 'humGo' && now >= rs.deadline) return { rs: { ...rs, phase: 'humSteal', at: now, phaseAt: now, verdict: 'time' }, score: [] };
  return NONE(rs);
}

const CLOCK_PHASES = ['play', 'auPlay'];
// render: the player of this play started / stopped really playing (loading, P pause, reload, stall)
function clockAct(rs, c, now) {
  if (!c || c.tok !== runTok(rs) || !CLOCK_PHASES.includes(rs.phase) || rs.away != null) return NONE(rs);
  const on = !!c.on;
  if (on === (rs.runFrom != null)) return NONE(rs);
  return { rs: on ? { ...rs, runFrom: now } : { ...rs, playedMs: played(rs, now), runFrom: null }, score: [] };
}
// The round is frozen (rs.away = since when) while any reason holds: 'screen' — render saw the stage hidden
// (scoreboard / lobby), 'hold' — the shell's hold (flow-A: P «пауза игры», scoreboard, lobby). It thaws when
// every reason is off; deadlines move by the time frozen. An old save without awayBy counts as 'screen'.
function freeze(rs, why, on, now) {
  const by = { ...(rs.awayBy || (rs.away != null ? { screen: true } : {})) };
  if (!!by[why] === !!on) return NONE(rs);
  if (on) by[why] = true; else delete by[why];
  const any = Object.keys(by).length > 0;
  if (any && rs.away == null) {
    if (done(rs)) return NONE(rs);
    return { rs: { ...rs, away: now, awayBy: by, playedMs: played(rs, now), runFrom: null }, score: [] };
  }
  if (!any && rs.away != null) {
    const d = Math.max(0, now - rs.away);
    // only what began before the freeze moves (final-fix2 7): a phase opened while frozen (Space on the round before
    // render reported away:false) keeps its fresh 30 s instead of gaining the whole scoreboard time
    const before = (v) => (v || 0) <= rs.away;
    const r = { ...rs, away: null, awayBy: by, phaseAt: before(rs.phaseAt) ? (rs.phaseAt || 0) + d : rs.phaseAt, playAt: before(rs.playAt) ? (rs.playAt || 0) + d : rs.playAt };
    if ((rs.phase === 'bid' || rs.phase === 'humGo') && before(rs.phaseAt)) r.deadline = rs.deadline + d;
    return { rs: r, score: [] };
  }
  return { rs: { ...rs, awayBy: by }, score: [] };
}
// render: the round left the screen (scoreboard / lobby) or came back
function awayAct(rs, away, now) { return freeze(rs, 'screen', away, now); }
export function reduce(rs, action, ctx = {}) {
  if (!rs || !action || typeof action.type !== 'string' || !action.type.startsWith('r1/')) return NONE(rs);
  const t = action.type.slice(3);
  const now = Number(ctx && ctx.now) || 0;
  // Enter on «time is up» (humSteal 'time') is no double press: the step before it was the clock, not the host
  const lateHum = t === 'right' && rs.phase === 'humSteal' && rs.verdict === 'time';
  const guarded = (t === 'next' || t === 'right' || t === 'wrong') && !lateHum;
  if (guarded && rs.at != null && now - rs.at >= 0 && now - rs.at < STEP_GUARD_MS) return NONE(rs);
  switch (t) {
    case 'next': return next(rs, now, ctx);
    case 'right': return right(rs, now, ctx);
    case 'wrong': return wrong(rs, now, ctx);
    case 'team': case 'award': return teamAct(rs, action.team, now, ctx);
    case 'd1': case 'd2': case 'd3': case 'd4': case 'd5': return digit(rs, Number(t.slice(1)), now, ctx);
    case 'secs': return secsAct(rs, Number(action.n), ctx);
    case 'replay': return replay(rs, now);
    case 'spare': return spare(rs, now);
    case 'phone': return phoneIn(rs, action, ctx);
    case 'hold': return freeze(rs, 'hold', !!action.on, now);   // shell: P «пауза игры» / scoreboard / lobby (flow-A)
    case 'tick':
      if (action.away != null) return awayAct(rs, !!action.away, now);
      if (action.clock) return clockAct(rs, action.clock, now);
      return rs.away != null ? NONE(rs) : tick(rs, now, ctx);
    case 'failed':
      if (action.tok !== runTok(rs) || rs.failed === action.tok) return NONE(rs);
      return { rs: { ...rs, failed: action.tok }, score: [] };
    case 'clock': return clockAct(rs, action, now);   // same report as r1/tick {clock} (tests, older pages)
    case 'stopped': {
      // render: the player reached the end of the fragment of this play (line: stopAt, auction: N s)
      const it = current(rs);
      if (action.tok !== runTok(rs) || !it) return NONE(rs);
      if (rs.phase === 'play' && it.mode === 'line') return { rs: { ...rs, phase: 'cont', at: now, natural: true }, score: [] };
      if (rs.phase === 'auPlay') return { rs: auStop(rs, now, true), score: [] };
      return NONE(rs);
    }
    default: return NONE(rs);
  }
}

export function done(rs) { return !!rs && (rs.phase === 'end' || rs.phase === 'empty'); }

export function answered(rs) {
  if (!rs) return [];
  if (rs.phase === 'practice') return rs.prac.presses.map((p) => p.team);
  if (rs.phase === 'play' || rs.phase === 'buzz' || rs.phase === 'cont' || rs.phase === 'lbuzz') return rs.presses.map((p) => p.team);
  if (rs.phase === 'hum' || rs.phase === 'humGo' || rs.phase === 'humSteal') return [];
  if (rs.phase === 'bid') return Object.keys(rs.bids);
  if (rs.phase === 'bprac') return Object.keys((rs.bprac && rs.bprac.bids) || {});
  return [];
}

const teamName = (ctx, tid) => { const t = (ctx.teams || []).find((x) => x.id === tid); return t ? t.name : ''; };
function rankOf(presses, team) { const k = team ? presses.findIndex((p) => p.team === team) : -1; return k >= 0 ? k + 1 : null; }
function plural(n, one, few, manyF) {
  const a = Math.abs(n) % 100, b = a % 10;
  if (a > 10 && a < 20) return manyF;
  if (b === 1) return one;
  if (b >= 2 && b <= 4) return few;
  return manyF;
}
const ptsWord = (n) => plural(n, 'очко', 'очка', 'очков');

// Per-team phone view (team = null: the generic one, same for every phone).
export function phoneFor(rs, ctx = {}, team = null) {
  const it = current(rs);
  const wait = (text) => ({ view: 'wait', text });
  const live = !!ctx.live;
  if (rs.away != null && !['intro', 'end', 'empty'].includes(rs.phase)) return wait(rs.awayBy && !rs.awayBy.screen ? '⏸ Пауза — ждём ведущего' : 'Пауза — на экране счёт');
  switch (rs.phase) {
    case 'intro': return wait(live ? 'Угадай мелодию — отвечаем вслух' : 'Угадай мелодию — смотрите правила на экране');
    case 'bprac': {
      const pb = rs.bprac || { bids: {} };
      return { view: 'bid', qid: pbidQid(rs), options: BID_OPTIONS.slice(), pass: true, practice: true, mine: team && pb.bids[team] ? pb.bids[team].n : null };
    }
    case 'bpshow': {
      const w = pracWinner(rs);
      return wait(`Тренировка: ${w ? `меньше всех — ${teamName(ctx, w.team)}, ${w.secs} с` : 'никто не поставил'}. Не в счёт`);
    }
    case 'practice': {
      if (live) return wait('Тренировка — кричите «Знаем!»');
      const mine = rankOf(rs.prac.presses, team);
      return { view: 'buzz', qid: pracQid(rs), practice: true, open: true, mine,
        text: mine === 1 ? 'Вы первые! Это тренировка' : mine ? `Вы ${mine}-е. Это тренировка` : null };
    }
    case 'card': { const b = rs.blocks[rs.b]; return wait(b ? `${b.title}: ${b.rule}` : 'Смотрите на экран'); }
    case 'joker': return wait('🃏 Джокер! Эта песня — очки ×2');
    case 'play': case 'buzz': {
      if (it.mode === 'line') return wait(live ? 'Слушайте — музыка замолчит, и вы поёте дальше! 🎤' : 'Слушайте — музыка оборвётся, тогда жмите «ЗНАЕМ!» 🎤');
      if (live) return wait('Знаете? Кричите «Знаем!»');
      const qid = buzzQid(rs);
      if (team && rs.locked.includes(team)) return { view: 'buzz', qid, open: false, mine: null, locked: true, text: 'Ваша команда уже ответила — ждите следующую песню' };
      const mine = rankOf(rs.presses, team);
      if (rs.phase === 'buzz') {
        if (team && team === rs.first) return { view: 'buzz', qid, open: false, mine: mine || 1, first: true, text: 'Вы первые! Отвечайте вслух 🎤' };
        return { view: 'buzz', qid, open: false, mine, text: `Отвечают ${teamName(ctx, rs.first) || 'другие'}` };
      }
      return { view: 'buzz', qid, open: true, mine, joker: isJoker(rs), text: null };
    }
    case 'cont': case 'lbuzz': {
      if (live) return wait('Пойте дальше! 🎤');
      const qid = buzzQid(rs);
      if (team && rs.locked.includes(team)) return { view: 'buzz', qid, open: false, mine: null, locked: true, text: 'Ваша команда уже пела — ждите следующую песню' };
      const mine = rankOf(rs.presses, team);
      if (rs.phase === 'lbuzz') {
        if (team && team === rs.first) return { view: 'buzz', qid, open: false, mine: mine || 1, first: true, text: 'Вы первые! Пойте дальше 🎤' };
        return { view: 'buzz', qid, open: false, mine, text: `Поют ${teamName(ctx, rs.first) || 'другие'}` };
      }
      return { view: 'buzz', qid, open: true, mine, text: 'Знаете, как дальше? Жмите!' };
    }
    case 'bid':
      if (live) return wait('Аукцион — ставки вслух');
      return { view: 'bid', qid: bidQid(rs), options: BID_OPTIONS.slice(), pass: true, msLeft: Math.max(0, rs.deadline - (ctx.now || 0)),
        mine: team && rs.bids[team] ? rs.bids[team].n : null };
    case 'bids': case 'auPlay': case 'auAnswer':
      if (!rs.winner) return wait(`Никто не рискнул — слушают все ${rs.secs} с. Знаете — кричите!`);
      if (team && team === rs.winner) return wait(rs.phase === 'auAnswer' ? 'Ваш ответ? Говорите вслух!' : `Слушаете вы — ${rs.secs} с. Потом отвечаете вслух`);
      return wait(`Слушают ${teamName(ctx, rs.winner)} — ${rs.secs} с`);
    case 'auSteal': return wait(team && team === rs.winner ? 'Не угадали — отвечают другие' : 'Кто знает? Кричите ответ — +1');
    case 'hum': case 'humGo': case 'humSteal': {
      // the song reaches only the humming team's captain: the view carries the item id, captain.js looks the title up
      // in content/music2.json (never the title here: `phones` and the generic view reach every phone)
      const ht = humTeamOf(rs, ctx);
      const nm = teamName(ctx, ht) || 'другая команда';
      if (rs.phase === 'humSteal') return wait(team && team === ht ? 'Не угадали — теперь кричат другие команды' : 'Кто знает песню? Кричите ответ — первый верный +1');
      if (!live && team && team === ht) {
        const go = rs.phase === 'humGo';
        return { view: 'hum', qid: humQid(rs), id: it.id, k: it.k, go, msLeft: go ? Math.max(0, rs.deadline - (ctx.now || 0)) : null };
      }
      return wait(rs.phase === 'humGo' ? `Напевает команда ${nm} — слушайте. Пока угадывает только она` : `Напевает команда ${nm} — слушайте`);
    }
    case 'reveal': {
      const ans = `«${it.title}» — ${it.artist}`;
      const got = team ? rs.got[team] || 0 : 0;
      if (got > 0) return { view: 'result', text: `+${got} · ${ans}`, tone: 'good' };
      return { view: 'result', text: ans, tone: 'neutral' };
    }
    case 'sing': return wait('Поём все! 🎄');
    default: return wait('Раунд окончен');
  }
}
export function publicPhone(rs, ctx = {}) { return phoneFor(rs, ctx, null); }

// flow-A: what is on the TV now (`now`, ≤ 60 chars) and what the host says aloud (`say`, ≤ 160) for every phase.
// Goes to every phone with hostRemote: never the song or the line before the reveal.
const RULE_SAY = {
  chorus: ['Играет песня с начала. Знаете — капитан жмёт «ЗНАЕМ!», кто первый — отвечает. Раньше — дороже: 3, 2 или 1 очко. Все поняли?',
    'Играет песня с начала. Знаете — кричите «Знаем!», кто первый — отвечает. Раньше — дороже: 3, 2 или 1 очко. Все поняли?'],
  line: ['Музыка оборвётся — допойте следующую строчку. Кто первый нажмёт «ЗНАЕМ!», отвечает. Верно — 1 очко. Все поняли?',
    'Музыка оборвётся — допойте следующую строчку вслух. Спели верно — 1 очко. Все поняли?'],
  auction: ['Тайная ставка: за сколько секунд узнаете песню — 1, 2, 3 или 5. Меньше всех слушает и отвечает. Сначала пробная ставка.',
    'Ставки вслух: за сколько секунд узнаете песню — 1, 2, 3 или 5. Меньше всех слушает и отвечает. Все поняли?'],
  hum: ['Один из команды смотрит песню на телефоне капитана и напевает без слов. Своя команда угадывает за 30 секунд — 2 очка. Не угадали — другие кричат за 1 очко.',
    'Я тихо покажу песню одному из команды — он напевает без слов. Своя команда угадывает за 30 секунд — 2 очка. Не угадали — другие кричат за 1 очко.'],
  singalong: ['Последняя песня — без очков. Слова будут на экране, поём все вместе! Готовы?',
    'Последняя песня — без очков. Слова будут на экране, поём все вместе! Готовы?'],
};
export function hostLines(rs, ctx = {}) {
  const it = current(rs);
  const live = !!ctx.live;
  const blk = rs.blocks[rs.b];
  const nm = (t) => teamName(ctx, t) || 'команда';
  const pos = blk && it ? ` · ${rs.i - blk.from + 1} из ${blockLen(rs, ctx, blk)}` : '';
  const L = (now, say) => ({ now: String(now).slice(0, 60), say: String(say).slice(0, 160) });
  if (rs.away != null && !['intro', 'end', 'empty'].includes(rs.phase)) {
    return rs.awayBy && !rs.awayBy.screen ? L('⏸ Пауза — раунд стоит', 'Пауза. Продолжим, когда все готовы.') : L('Раунд на паузе — не на экране', 'Вернитесь к раунду — он продолжится с того же места.');
  }
  switch (rs.phase) {
    case 'empty': return L('Песни не загружены', 'Песни не загрузились — переходим к другому раунду.');
    case 'intro': return L(`Угадай мелодию: ${rs.blocks.length} ${plural(rs.blocks.length, 'часть', 'части', 'частей')}`, `Угадай мелодию! Части: ${rs.blocks.map((b) => b.title.toLowerCase()).join(', ')}. Перед каждой — правила.`);
    case 'card': return L(`Правила: ${blk ? blk.title : ''}`, (RULE_SAY[blk ? blk.mode : ''] || ['', ''])[live ? 1 : 0] || 'Правила на экране. Все поняли?');
    case 'practice': return L('Тренировка «ЗНАЕМ!» — не в счёт', live ? 'Тренировка: кричите «Знаем!» — я отмечу, кто первый. Не в счёт.' : 'Капитаны, нажмите «ЗНАЕМ!» — проверим, что у всех работает. Не в счёт.');
    case 'bprac': return L('Пробная ставка — не в счёт', 'Капитаны, сделайте пробную ставку: 1, 2, 3 или 5 секунд, или «Пас». Не в счёт.');
    case 'bpshow': {
      const w = pracWinner(rs);
      return L('Пробные ставки открыты', w ? `Меньше всех — ${nm(w.team)}: слушали бы ${w.secs} с и отвечали. Понятно? Дальше — по-настоящему.` : 'Все спасовали. Так тоже можно. Дальше — по-настоящему.');
    }
    case 'joker': return L('Джокер: эта песня ×2', 'Внимание, джокер! За следующую песню очки удваиваются.');
    case 'play':
      if (it && it.mode === 'line') return L(`Играет песня${pos}`, live ? 'Слушаем — сейчас музыка оборвётся, и вы поёте дальше.' : 'Слушаем — сейчас музыка оборвётся. Тогда жмите «ЗНАЕМ!».');
      return L(`Слушаем с первых нот${pos}`, live ? 'Слушаем с первых нот! Знаете — кричите «Знаем!».' : 'Слушаем с первых нот! Знаете — жмите «ЗНАЕМ!».');
    case 'buzz': return L(`Отвечает ${nm(rs.first)}`, `${nm(rs.first)}, ваш ответ? Название или исполнитель.`);
    case 'cont': return L('Музыка оборвалась — как дальше?', live ? 'Кто знает, как дальше? Пойте!' : 'Кто знает, как дальше? Жмите «ЗНАЕМ!» и пойте!');
    case 'lbuzz': return L(`Поёт ${nm(rs.first)}`, `${nm(rs.first)}, пойте следующую строчку!`);
    case 'bid': return L(`Ставки на секунды${pos}`, live ? 'За сколько секунд узнаете песню? Называйте: 1, 2, 3 или 5.' : 'Капитаны, ставьте: за сколько секунд узнаете песню?');
    case 'bids': return L(rs.winner ? `Слушают ${nm(rs.winner)} — ${rs.secs} с` : `Ставок нет — слушают все ${rs.secs} с`, rs.winner ? `Меньше всех — ${nm(rs.winner)}: слушаете ${rs.secs} ${secW(rs.secs)} и отвечаете!` : 'Никто не рискнул — слушают все, кто знает — кричит!');
    case 'auPlay': return L(rs.winner ? `Слушают ${nm(rs.winner)}` : 'Слушают все', rs.winner ? `${nm(rs.winner)}, слушайте внимательно!` : 'Слушаем все. Знаете — кричите!');
    case 'auAnswer': return L(`Отвечает ${nm(rs.winner)}`, `${nm(rs.winner)}, ваш ответ?`);
    case 'auSteal': return L('Кто знает? +1', 'Кто знает ответ? Кричите — одно очко!');
    case 'hum': return L(`Напевает ${nm(humTeamOf(rs, ctx))}${pos}`, live ? `${nm(humTeamOf(rs, ctx))}: покажите песню одному игроку — тихо, на пульте. Он напевает без слов. Готовы — старт 30 секунд.` : `${nm(humTeamOf(rs, ctx))}: один игрок смотрит песню на телефоне капитана и напевает без слов. Готовы — старт 30 секунд.`);
    case 'humGo': return L(`Напевают ${nm(humTeamOf(rs, ctx))} · 30 секунд`, `${nm(humTeamOf(rs, ctx))}, угадывайте! Только мелодия — слова и жесты нельзя. 30 секунд пошли!`);
    case 'humSteal': return L(`${rs.verdict === 'time' ? 'Время вышло' : 'Не угадали'} — кто знает? +1`, 'Другие команды — кто знает песню? Кричите! Первый верный ответ — 1 очко.');
    case 'reveal': return L('Ответ на экране', 'Вот что это было! Дальше — следующая песня.');
    case 'sing': return L('Поём все!', 'Поём все вместе! Слова на экране.');
    default: return L('Раунд окончен — очки за раунд', 'Раунд окончен! На экране — очки каждой команды за раунд.');
  }
}

// Host remote. It goes to every phone: no title / artist / answer line before the reveal (CONTRACT).
// The remote shows the answer any time by looking up `id` in content/music2.json itself.
export function publicHost(rs, ctx = {}) {
  if (!rs) return null;
  const it = current(rs);
  const blk = rs.blocks[rs.b] || null;
  const out = {
    view: 'music2', phase: rs.phase, mode: it ? it.mode : null, block: blk ? blk.title : '',
    pos: it ? shownIndex(rs, ctx) : 0, total: shownTotal(rs, ctx), id: it ? it.id : null, k: it ? it.k : null, joker: isJoker(rs),
    first: rs.first, locked: rs.locked.slice(), awarded: rs.awarded.slice(), price: rs.buzzPrice,
    presses: (rs.phase === 'practice' ? rs.prac.presses : rs.presses).map((p) => p.team),
    bidded: Object.keys(rs.bids), winner: rs.winner, secs: rs.secs, liveTeam: rs.liveTeam, liveN: rs.liveN,
    altLeft: altsLeft(rs), spareLeft: sparesLeft(rs), verdict: rs.verdict, got: { ...rs.got },
    ...hostLines(rs, ctx),
  };
  if (rs.phase === 'bprac' || rs.phase === 'bpshow') out.bidded = Object.keys((rs.bprac && rs.bprac.bids) || {});
  if (rs.phase === 'bpshow') out.bids = Object.fromEntries(Object.entries((rs.bprac && rs.bprac.bids) || {}).map(([t, b]) => [t, b.n]));
  if (rs.phase === 'bid' && !ctx.live) out.msLeft = Math.max(0, rs.deadline - (ctx.now || 0));
  if (it && it.mode === 'hum') {
    // «Напой»: whose turn, the 30 s (the remote counts down locally); the song itself only through `id` (remote looks it up)
    out.humTeam = humTeamOf(rs, ctx);
    out.turn = rs.i;
    out.turns = humTurns(rs, ctx);
    if (rs.phase === 'humGo') out.msLeft = Math.max(0, rs.deadline - (rs.away != null ? rs.away : ctx.now || 0));
  }
  if (['bids', 'auPlay', 'auAnswer', 'auSteal', 'reveal'].includes(rs.phase) && it && it.mode === 'auction') {
    out.bids = Object.fromEntries(Object.entries(rs.bids).map(([t, b]) => [t, b.n]));
  }
  if (rs.phase === 'reveal' && it) Object.assign(out, { title: it.title, artist: it.artist, year: it.year });
  return out;
}

export function keyHints(rs, ctx = {}) {
  const it = current(rs);
  const live = !!ctx.live;
  const X = altsLeft(rs) > 0 || sparesLeft(rs) > 0 ? ['X — запасная запись'] : [];
  switch (rs && rs.phase) {
    case 'intro': return ['Пробел — правила первой части'];
    case 'practice': return ['Пробел — первая песня', 'R — тренировка ещё раз', ...(live ? ['1–4 — кто первый'] : [])];
    case 'card': {
      const m = it ? it.mode : null;
      const what = BUZZ_MODES.includes(m) && !rs.pracDone ? 'тренировка' : m === 'auction' && !rs.bpracDone && !live ? 'пробная ставка' : m === 'singalong' ? 'песня' : m === 'hum' ? 'первый ход' : 'первая песня';
      return [`Пробел — ${what}`];
    }
    case 'joker': return ['Пробел — песня'];
    case 'bprac': return ['Пробел — открыть ставки'];
    case 'bpshow': return ['Пробел — первая песня'];
    case 'lbuzz': return ['Enter — верно', 'N — неверно', '1–4 — поёт другая'];
    case 'play':
      if (it.mode === 'line') return ['Пробел — стоп', '1–4 — спели верно (+1)', 'R — ещё раз', ...X];
      return [live ? '1–4 — кто крикнул первым' : '1–4 — первые (если кричат)', 'Пробел — никто, ответ', 'R — сначала', ...X];
    case 'buzz': return ['Enter — верно', 'N — неверно', '1–4 — отвечает другая'];
    case 'cont': return ['1–4 — спели верно (+1)', 'Пробел — правильный ответ', 'R — ещё раз'];
    case 'end': return ['Пробел — в лобби'];
    case 'bid': return live ? ['1–4 — команда, потом 1 / 2 / 3 / 5 — секунды', 'Пробел — слушать'] : ['Пробел — закрыть ставки'];
    case 'bids': return ['Пробел — слушать'];
    case 'auPlay': case 'auAnswer': return ['Enter — верно', 'N — неверно', 'R — ещё раз', ...X];
    case 'auSteal': return ['1–4 — кто угадал (+1)', 'Пробел — ответ'];
    case 'hum': return ['Пробел — старт 30 с (напевающий готов)', ...(sparesLeft(rs) > 0 ? ['X — другая песня'] : [])];
    case 'humGo': return ['Enter — угадали (+2)', 'N — не угадали'];
    case 'humSteal': return ['1–4 — кто крикнул первым (+1)', 'Пробел — никто, ответ'];
    case 'reveal': return ['Пробел — дальше', ...(it && (it.mode === 'line' || ((it.mode === 'auction' || it.mode === 'hum') && rs.verdict !== 'right')) ? ['1–4 — очко'] : []), 'R — ещё раз'];
    case 'sing': return ['Пробел — итоги раунда', 'R — сначала', ...X];
    default: return [];
  }
}

// ---------------------------------------------------------------- lyrics (browser; LRCLIB → localStorage, never the repo)
export function parseLrc(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const stamps = [...line.matchAll(/\[(\d+):(\d+(?:[.,]\d+)?)\]/g)];
    if (!stamps.length) continue;
    const txt = line.replace(/\[[^\]]*\]/g, '').trim();
    for (const s of stamps) out.push({ t: Number(s[1]) * 60 + Number(s[2].replace(',', '.')), text: txt });
  }
  return out.sort((a, b) => a.t - b.t);
}
export function lineAt(lines, t) {
  let k = -1;
  for (let j = 0; j < lines.length; j++) { if (lines[j].t <= t) k = j; else break; }
  return k;
}
export const LYRICS_KEY = (itemId) => `ng26.lyrics.${itemId}`;
const LYR = {};
export function lyricsUrl(l) {
  const q = new URLSearchParams({ track_name: l.track_name, artist_name: l.artist_name });
  if (l.duration) q.set('duration', String(Math.round(l.duration)));
  return `https://lrclib.net/api/get?${q}`;
}
function loadLyrics(it) {
  if (!it.lrclib || typeof fetch !== 'function') return;
  const have = LYR[it.id];
  if (have && (have.lines || have.loading || Date.now() - have.at < 60000)) return;
  try {
    const c = JSON.parse(localStorage.getItem(LYRICS_KEY(it.id)) || 'null');
    if (c && Array.isArray(c.lines) && c.lines.length) { LYR[it.id] = c; return; }
  } catch { /* no storage */ }
  LYR[it.id] = { loading: true, at: Date.now() };
  fetch(lyricsUrl(it.lrclib)).then((r) => (r.ok ? r.json() : null)).then((j) => {
    const lines = j && j.syncedLyrics ? parseLrc(j.syncedLyrics) : [];
    if (!lines.length) { LYR[it.id] = { none: true, at: Date.now() }; return; }
    const c = { lines, lrclibId: j.id ?? null, at: Date.now() };
    LYR[it.id] = c;
    try { localStorage.setItem(LYRICS_KEY(it.id), JSON.stringify(c)); } catch { /* quota */ }
  }).catch(() => { LYR[it.id] = { none: true, at: Date.now() }; });
}
export function lyricsOf(itemId) { const c = LYR[itemId]; return c && c.lines ? c : null; }

// ---------------------------------------------------------------- render (browser only)
const CSS = `
.m2{--gold:#F2C14E;--acc:#F2C14E;--ink:#F7F4EC;--mute:#C5CBDC;container-type:inline-size;position:relative;width:100%;height:100%;overflow:hidden;color:var(--ink);line-height:1.15;
background:radial-gradient(70% 60% at 10% -10%,color-mix(in oklab,var(--acc) 22%,transparent),transparent 60%),radial-gradient(60% 70% at 110% 115%,rgba(47,128,237,.17),transparent 60%),linear-gradient(180deg,#0C1226 0%,#070A15 100%)}
.m2 *{box-sizing:border-box}
.m2-w{--u:calc(100cqw / 1920);position:relative;height:100%;display:flex;flex-direction:column;padding:calc(var(--u)*34) calc(var(--u)*72) calc(var(--u)*30)}
.m2-hd{display:flex;justify-content:space-between;align-items:baseline;font-size:calc(var(--u)*36);color:var(--mute)}
.m2-kk{color:var(--acc);letter-spacing:.12em;text-transform:uppercase;font-weight:700}
.m2-main{flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:safe center;text-align:center;gap:calc(var(--u)*22)}
.m2-ft{display:flex;justify-content:center;gap:calc(var(--u)*24);flex-wrap:nowrap;min-height:calc(var(--u)*92);min-width:0}
.m2-sc{width:100%;display:flex;flex-direction:column;align-items:center;gap:calc(var(--u)*22);animation:m2in .4s cubic-bezier(.2,.8,.2,1) both}
@keyframes m2in{from{opacity:0;transform:translateY(calc(var(--u)*20)) scale(.985)}to{opacity:1;transform:none}}
.m2-eb{font-size:calc(var(--u)*40);color:var(--acc);font-weight:700;letter-spacing:.06em}
.m2-h1{margin:0;font-size:calc(var(--u)*150);font-weight:800;line-height:1;letter-spacing:-.01em}
.m2-h2{margin:0;font-size:calc(var(--u)*96);font-weight:800;line-height:1.05;text-wrap:balance;max-width:calc(var(--u)*1700)}
.m2-lead{margin:0;font-size:calc(var(--u)*50);color:var(--ink);max-width:calc(var(--u)*1300);text-wrap:balance;line-height:1.25}
.m2-lead b{color:var(--gold)}
.m2-mute{color:var(--mute);font-size:calc(var(--u)*40);margin:0}
.m2-tag{font-size:calc(var(--u)*44);font-weight:700;color:var(--acc)}
.m2-tag .jk{color:#1A1405;background:linear-gradient(180deg,#FFE7A0,#F2C14E);border-radius:calc(var(--u)*14);padding:0 calc(var(--u)*16);margin-right:calc(var(--u)*14)}
.m2-row{display:flex;align-items:center;justify-content:center;gap:calc(var(--u)*80);width:100%}
.m2-col{display:flex;flex-direction:column;align-items:center;gap:calc(var(--u)*26);max-width:calc(var(--u)*1150)}
.m2-bls{display:flex;gap:calc(var(--u)*16);flex-wrap:wrap;justify-content:center;margin-top:calc(var(--u)*10)}
.m2-bl{font-size:calc(var(--u)*36);font-weight:700;border:calc(var(--u)*3) solid #ffffff33;border-radius:calc(var(--u)*22);padding:calc(var(--u)*10) calc(var(--u)*24);background:#ffffff0a}
.m2-bl b{color:var(--gold);margin-right:calc(var(--u)*12)}
/* drawn captain phone */
.m2-ph{flex:none;width:calc(var(--u)*300);height:calc(var(--u)*560);border-radius:calc(var(--u)*48);border:calc(var(--u)*10) solid #2A3350;background:linear-gradient(180deg,#141B33,#0B1022);
box-shadow:0 0 0 calc(var(--u)*3) #ffffff22,0 calc(var(--u)*30) calc(var(--u)*80) rgba(0,0,0,.5);position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:calc(var(--u)*24)}
.m2-ph::before{content:"";position:absolute;top:calc(var(--u)*14);width:calc(var(--u)*90);height:calc(var(--u)*14);border-radius:99px;background:#2A3350}
.m2-ph-t{font-size:calc(var(--u)*24);color:var(--mute)}
.m2-ph-b{width:calc(var(--u)*220);height:calc(var(--u)*220);border-radius:50%;display:grid;place-items:center;font-size:calc(var(--u)*44);font-weight:900;color:#fff;
background:radial-gradient(circle at 35% 30%,#FF6B6B,#E21B3C 60%,#A50F28);box-shadow:0 calc(var(--u)*12) 0 #7A0A1C,0 0 calc(var(--u)*60) rgba(226,27,60,.55);animation:m2pulse 1.4s ease-in-out infinite}
.m2-ph.sm{width:calc(var(--u)*230);height:calc(var(--u)*430)}
.m2-ph.sm .m2-ph-b{width:calc(var(--u)*170);height:calc(var(--u)*170);font-size:calc(var(--u)*36)}
@keyframes m2pulse{50%{transform:scale(1.06)}}
.m2-ph-f{position:absolute;bottom:calc(var(--u)*-70);font-size:calc(var(--u)*30);color:var(--mute);white-space:nowrap}
/* press order (practice / buzz) */
.m2-first{font-size:calc(var(--u)*120);font-weight:900;color:var(--c);line-height:1.05;max-width:100%;overflow-wrap:anywhere;text-wrap:balance;text-shadow:0 0 calc(var(--u)*50) color-mix(in oklab,var(--c) 55%,transparent)}
.m2-ord{display:flex;flex-direction:column;align-items:center;gap:calc(var(--u)*12)}
.m2-oth{font-size:calc(var(--u)*44);font-weight:700;color:var(--c)}
.m2-oth span{color:var(--mute);font-weight:600;margin-left:calc(var(--u)*12)}
/* cards */
.m2-dec{font-size:calc(var(--u)*230);font-weight:800;letter-spacing:-.02em;line-height:1;
background:linear-gradient(180deg,#FFFFFF 0%,color-mix(in oklab,var(--acc) 65%,#fff) 28%,var(--acc) 60%,color-mix(in oklab,var(--acc) 70%,#000) 100%);-webkit-background-clip:text;background-clip:text;color:transparent;filter:drop-shadow(0 calc(var(--u)*10) calc(var(--u)*40) color-mix(in oklab,var(--acc) 35%,transparent))}
.m2-rule{margin:0;font-size:calc(var(--u)*58);font-weight:600;max-width:calc(var(--u)*1500);text-wrap:balance}
.m2-cbar{width:calc(var(--u)*900);height:calc(var(--u)*10);border-radius:99px;background:#ffffff1f;overflow:hidden;margin-top:calc(var(--u)*20)}
.m2-cbar b{display:block;height:100%;background:var(--gold);transform-origin:left;animation:m2bar 3000ms linear both}
@keyframes m2bar{from{transform:scaleX(1)}to{transform:scaleX(0)}}
.m2-jk{font-size:calc(var(--u)*180);line-height:1}
/* playing */
.m2-eqw{position:relative}
.m2-eq{display:flex;align-items:center;gap:calc(var(--u)*12);height:calc(var(--u)*230);width:calc(var(--u)*1100);margin:0 auto}
.m2-eq.sm{height:calc(var(--u)*120);width:calc(var(--u)*700)}
.m2-eq{-webkit-box-reflect:below calc(var(--u)*10) linear-gradient(transparent 62%,rgba(255,255,255,.2))}
.m2-eq i{flex:1;height:100%;border-radius:999px;background:linear-gradient(180deg,#FFFFFF 0%,color-mix(in oklab,var(--acc) 60%,#fff) 16%,var(--acc) 52%,color-mix(in oklab,var(--acc) 65%,#000) 100%);filter:hue-rotate(var(--hr,0deg)) saturate(1.25);box-shadow:0 0 calc(var(--u)*24) color-mix(in oklab,var(--acc) 45%,transparent);transform:scaleY(.14);animation:m2eq var(--d) cubic-bezier(.45,.05,.55,.95) var(--dl) infinite alternate}
@keyframes m2eq{0%{transform:scaleY(.1)}35%{transform:scaleY(var(--h))}62%{transform:scaleY(calc(var(--h) * .45))}100%{transform:scaleY(calc(var(--h) * .92))}}
.m2.is-err .m2-eq i,.m2.is-paused .m2-eq i{animation-play-state:paused;opacity:.25}
.m2-err{display:none;position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:max-content;max-width:100%;font-size:calc(var(--u)*46);font-weight:800;color:#fff;background:#C62828;border-radius:calc(var(--u)*22);padding:calc(var(--u)*12) calc(var(--u)*36);box-shadow:0 0 calc(var(--u)*50) rgba(229,57,53,.45)}
.m2-err.on{display:block}
.m2 kbd{font:inherit;font-weight:700;border:calc(var(--u)*3) solid #ffffffaa;border-bottom-width:calc(var(--u)*6);border-radius:calc(var(--u)*12);padding:0 calc(var(--u)*14);margin:0 calc(var(--u)*4)}
.m2-price{display:flex;align-items:center;gap:calc(var(--u)*40)}
.m2-pn{display:flex;align-items:baseline;gap:calc(var(--u)*14);min-width:calc(var(--u)*330);justify-content:flex-end}
.m2-pn span{font-size:calc(var(--u)*150);font-weight:900;color:var(--gold);line-height:1;font-variant-numeric:tabular-nums}
.m2-pn small{font-size:calc(var(--u)*46);font-weight:700;color:var(--mute)}
.m2-pbar{position:relative;width:calc(var(--u)*760);height:calc(var(--u)*34);border-radius:99px;background:#ffffff1a;overflow:hidden}
.m2-pbar b{position:absolute;left:0;top:0;bottom:0;width:100%;border-radius:inherit;background:linear-gradient(90deg,#FFE29A,#F2C14E 50%,#FF8A3D)}
.m2-pbar i{position:absolute;top:0;bottom:0;width:calc(var(--u)*4);background:#070A15}
.m2-call{margin:0;font-size:calc(var(--u)*60);font-weight:800}
/* buzz */
.m2-bz{display:flex;flex-direction:column;align-items:center;gap:calc(var(--u)*18);padding:calc(var(--u)*40) calc(var(--u)*60);max-width:100%;box-sizing:border-box;border-radius:calc(var(--u)*48);
background:color-mix(in oklab,var(--c) 26%,#0A0F1E);border:calc(var(--u)*6) solid var(--c);box-shadow:0 0 calc(var(--u)*120) color-mix(in oklab,var(--c) 50%,transparent);animation:m2pop .45s cubic-bezier(.2,1.4,.4,1) both}
@keyframes m2pop{from{transform:scale(.7);opacity:0}to{transform:none;opacity:1}}
.m2-bz-n{font-size:calc(var(--u)*200);font-weight:900;line-height:1.02;color:#fff;max-width:100%;overflow-wrap:anywhere;text-wrap:balance;text-shadow:0 calc(var(--u)*6) calc(var(--u)*30) rgba(0,0,0,.45)}
.m2-bz-t{font-size:calc(var(--u)*100);font-weight:800;line-height:1}
.m2-bz-s{margin:0;font-size:calc(var(--u)*46);font-weight:600}
.m2-ties{display:flex;flex-wrap:wrap;gap:calc(var(--u)*8) calc(var(--u)*30);justify-content:center;min-height:calc(var(--u)*56);max-width:100%}
.m2-ties .m2-oth{font-size:calc(var(--u)*38)}
/* line */
.m2-prev{margin:0;font-size:calc(var(--u)*92);font-weight:800;line-height:1.1;max-width:calc(var(--u)*1650);text-wrap:balance}
.m2-mic{font-size:calc(var(--u)*110);font-weight:900;color:var(--acc);animation:m2pulse 1.2s ease-in-out infinite}
/* auction */
.m2-cd{font-size:calc(var(--u)*180);font-weight:900;font-variant-numeric:tabular-nums;line-height:1;color:var(--acc)}
.m2-brs{display:flex;gap:calc(var(--u)*28);justify-content:center;width:100%}
.m2-brs.n4{gap:calc(var(--u)*20)}
.m2-br{--c:#888;display:flex;flex-direction:column;align-items:center;justify-content:space-between;gap:calc(var(--u)*10);min-width:0;flex:0 1 calc(var(--u)*520);box-sizing:border-box;padding:calc(var(--u)*24) calc(var(--u)*30);border-radius:calc(var(--u)*30);border:calc(var(--u)*4) solid color-mix(in oklab,var(--c) 70%,transparent);background:#ffffff0a;animation:m2in .4s both}
.m2-br .nm{font-size:calc(var(--u)*44);font-weight:700;line-height:1.1;text-align:center;max-width:100%;overflow-wrap:anywhere;text-wrap:balance}
.m2-brs.n4 .m2-br{padding:calc(var(--u)*20) calc(var(--u)*22)}
.m2-brs.n4 .m2-br .bv{font-size:calc(var(--u)*96)}
.m2-br .bv{font-size:calc(var(--u)*110);font-weight:900;line-height:1}
.m2-br.win{background:color-mix(in oklab,var(--c) 45%,#0A0F1E);transform:scale(1.08);box-shadow:0 0 calc(var(--u)*60) color-mix(in oklab,var(--c) 60%,transparent)}
.m2-br.pass .bv{color:var(--mute);font-size:calc(var(--u)*70)}
.m2-pick{font-size:calc(var(--u)*80);font-weight:900;color:var(--c,var(--gold));max-width:100%;overflow-wrap:anywhere;text-wrap:balance}
.m2-h2,.m2-oth{overflow-wrap:anywhere}
/* reveal */
.m2-was{font-size:calc(var(--u)*46);color:var(--acc);letter-spacing:.04em;font-weight:700}
.m2-ttl{font-weight:800;line-height:1.05;max-width:calc(var(--u)*1700);text-wrap:balance}
.m2-art{font-size:calc(var(--u)*68);font-weight:600;opacity:.92}
.m2-yr{display:inline-block;font-size:calc(var(--u)*56);font-weight:800;color:#1A1405;background:linear-gradient(180deg,#FFE7A0,#F2C14E);border-radius:calc(var(--u)*20);padding:calc(var(--u)*4) calc(var(--u)*32)}
.m2-ans{margin:0;font-size:calc(var(--u)*64);font-weight:700;color:var(--gold);max-width:calc(var(--u)*1650);text-wrap:balance}
/* singalong */
.m2-sing-t{font-size:calc(var(--u)*110);font-weight:900;color:var(--acc);line-height:1}
.m2-l0{font-size:calc(var(--u)*110);font-weight:800;line-height:1.1;min-height:calc(var(--u)*250);max-width:calc(var(--u)*1750);text-wrap:balance;display:flex;align-items:center;justify-content:center}
.m2-l1{font-size:calc(var(--u)*56);font-weight:600;color:var(--mute);min-height:calc(var(--u)*70);max-width:calc(var(--u)*1600)}
.m2-sing-s{font-size:calc(var(--u)*40);color:var(--mute)}
/* team chips */
.m2-chip{--c:#888;display:flex;align-items:center;gap:calc(var(--u)*16);font-size:calc(var(--u)*42);font-weight:700;padding:calc(var(--u)*14) calc(var(--u)*30) calc(var(--u)*14) calc(var(--u)*16);border-radius:calc(var(--u)*26);
border:calc(var(--u)*4) solid color-mix(in oklab,var(--c) 70%,transparent);background:#ffffff0a;transition:background .22s,transform .22s,opacity .22s}
.m2-chip{min-width:0;flex:0 1 auto}
.m2-chip .nm{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.m2-chip .n{flex:none;display:grid;place-items:center;width:calc(var(--u)*56);height:calc(var(--u)*56);border-radius:50%;background:var(--c);color:#0A0F1E;font-size:calc(var(--u)*34);font-weight:800}
.m2-chip .x{color:var(--gold);font-weight:800}
.m2-chip.on{background:color-mix(in oklab,var(--c) 46%,#0A0F1E);transform:translateY(calc(var(--u)*-6)) scale(1.05);box-shadow:0 0 calc(var(--u)*48) color-mix(in oklab,var(--c) 60%,transparent)}
.m2-chip.off{opacity:.38;text-decoration:line-through}
.m2-tbl{display:flex;flex-direction:column;gap:calc(var(--u)*16);min-width:calc(var(--u)*900)}
.m2-tr{--c:#888;display:flex;align-items:center;gap:calc(var(--u)*30);max-width:calc(var(--u)*1500);overflow-wrap:anywhere;font-size:calc(var(--u)*60);font-weight:800;padding:calc(var(--u)*14) calc(var(--u)*40);border-radius:calc(var(--u)*24);background:color-mix(in oklab,var(--c) 22%,#0A0F1E);border-left:calc(var(--u)*14) solid var(--c);animation:m2in .5s both}
.m2-tr .pl{color:var(--gold);width:calc(var(--u)*60)}
.m2-tr .sc{margin-left:auto;color:var(--gold)}
.m2-rules{gap:calc(var(--u)*20)}
.m2-dec.m2-dec-r{font-size:calc(var(--u)*124)}
.m2-steps{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:calc(var(--u)*14);max-width:calc(var(--u)*1560);text-align:left}
.m2-steps li{display:flex;align-items:center;gap:calc(var(--u)*26);font-size:calc(var(--u)*45);font-weight:600;line-height:1.2;padding:calc(var(--u)*13) calc(var(--u)*32);border-radius:calc(var(--u)*24);background:#ffffff0d;border:calc(var(--u)*2) solid #ffffff1f;animation:m2in .5s both;text-wrap:pretty}
.m2-steps li b{flex:none;display:grid;place-items:center;width:calc(var(--u)*72);height:calc(var(--u)*72);border-radius:50%;background:var(--acc);color:#0A0F1E;font-size:calc(var(--u)*42);font-weight:900}
.m2-next{margin:0;font-size:calc(var(--u)*40);color:var(--acc);font-weight:700}
/* music-visual: the song's video behind the answer. #music (music.js) is only moved and shown by CSS, never re-created:
   it fills the TV under #game (made transparent); the round draws a dark scrim and the answer panel over it.
   1.2× the screen and shifted down: YouTube's captions, bottom bar and logo fall off the screen, and the play/pause
   icon it shows for the first ~3 s (player centre, 62 % height) sits behind the answer card (real-Chrome walk 08.12) */
#music{transition:none}
body.is-round.m2-vid #game{background:transparent}
body.is-round.m2-vid #music{left:50%!important;top:50%!important;right:auto!important;bottom:auto!important;width:max(120vw,calc(120vh * 16 / 9))!important;height:max(120vh,calc(120vw * 9 / 16))!important;transform:translate(-50%,-40%);opacity:1!important;z-index:1!important;transition:opacity .6s ease}
body.is-round.m2-vid.m2-vid-dim #music{filter:brightness(.42) saturate(.9)}
body.is-round.is-paused.m2-vid #music{filter:saturate(.3) brightness(.35)}
.m2.has-vid{background:linear-gradient(180deg,rgba(4,6,14,.6) 0%,rgba(4,6,14,0) 15%,rgba(4,6,14,0) 38%,rgba(4,6,14,.55) 64%,rgba(4,6,14,.9) 100%)}
.m2.has-vid.vid-dim{background:rgba(4,6,14,.35)}
.m2.has-vid .m2-hd{text-shadow:0 calc(var(--u)*3) calc(var(--u)*14) #000,0 0 calc(var(--u)*4) #000}
.m2.has-vid:not(.vid-dim) .m2-main{justify-content:flex-end}
.m2-rv{display:flex;flex-direction:column;align-items:center;gap:calc(var(--u)*14);max-width:100%;border-radius:calc(var(--u)*44);transition:transform .5s cubic-bezier(.2,.8,.2,1),background .5s,box-shadow .5s}
.m2.has-vid .m2-rv{background:rgba(7,10,21,.84);padding:calc(var(--u)*26) calc(var(--u)*64) calc(var(--u)*32);box-shadow:0 0 0 calc(var(--u)*4) color-mix(in oklab,var(--acc) 60%,transparent),0 calc(var(--u)*24) calc(var(--u)*80) rgba(0,0,0,.6);transform:scale(.7);transform-origin:50% 100%}
.m2.has-vid .m2-chip{background:rgba(7,10,21,.9)}
.m2.has-vid .m2-chip.on{background:color-mix(in oklab,var(--c) 55%,#0A0F1E)}
.m2.vid-dim .m2-l0,.m2.vid-dim .m2-l1,.m2.vid-dim .m2-sing-t,.m2.vid-dim .m2-sing-s{text-shadow:0 calc(var(--u)*4) calc(var(--u)*26) #000,0 0 calc(var(--u)*8) #000}
.m2.vid-dim .m2-l1,.m2.vid-dim .m2-sing-s{color:#E4E8F2}
.m2-hv{margin:0;font-size:calc(var(--u)*58);font-weight:800;color:var(--c,var(--acc));max-width:calc(var(--u)*1600);overflow-wrap:anywhere;text-wrap:balance}
/* «Напой» */
.m2-hum{--c:var(--acc);display:flex;align-items:center;justify-content:center;gap:calc(var(--u)*90);width:100%}
.m2-hum-l{display:flex;flex-direction:column;align-items:center;gap:calc(var(--u)*20);max-width:calc(var(--u)*1000);min-width:0}
.m2-hum .m2-bz-n{color:var(--c);text-shadow:0 0 calc(var(--u)*60) color-mix(in oklab,var(--c) 55%,transparent)}
.m2-ring{--p:1;flex:none;position:relative;isolation:isolate;width:calc(var(--u)*440);height:calc(var(--u)*440);border-radius:50%;display:flex;flex-direction:column;align-items:center;justify-content:center;background:conic-gradient(var(--c) calc(var(--p) * 360deg),#ffffff1a 0);box-shadow:0 0 calc(var(--u)*90) color-mix(in oklab,var(--c) 45%,transparent)}
.m2-ring::before{content:"";position:absolute;z-index:-1;inset:calc(var(--u)*30);border-radius:50%;background:radial-gradient(circle at 50% 35%,#1A2242,#0A0F1E)}
.m2-ring b{font-size:calc(var(--u)*190);font-weight:900;line-height:1;font-variant-numeric:tabular-nums;color:#fff}
.m2-ring small{font-size:calc(var(--u)*34);font-weight:700;color:var(--mute)}
.m2-ring.go{animation:m2beat 1s ease-in-out infinite}
.m2-ring.low{--c:#FF4D4D}
.m2-ring.held{animation:none;opacity:.6}
@keyframes m2beat{50%{box-shadow:0 0 calc(var(--u)*150) color-mix(in oklab,var(--c) 75%,transparent)}}
.m2-nts{position:absolute;inset:0;pointer-events:none;overflow:hidden;z-index:-1}
.m2-nts i{position:absolute;bottom:-12%;font-style:normal;font-size:calc(var(--u)*90);color:var(--acc);opacity:0;animation:m2nt 5s linear infinite}
@keyframes m2nt{0%{transform:translateY(0) rotate(-12deg);opacity:0}15%{opacity:.55}100%{transform:translateY(calc(var(--u) * -1000)) rotate(18deg);opacity:0}}
.m2-main,.m2-ft{position:relative;z-index:1}
`;
function ensureCss(doc) {
  if (!doc || doc.getElementById('ngm2-style')) return;
  const st = doc.createElement('style');
  st.id = 'ngm2-style';
  st.textContent = CSS;
  (doc.head || doc.documentElement).appendChild(st);
}

const EQ = Array.from({ length: 30 }, (_, i) => {
  const r = Math.abs(Math.sin(i * 12.9898 + 4.1) * 43758.5453) % 1;
  const r2 = Math.abs(Math.sin(i * 78.233 + 1.7) * 12345.678) % 1;
  const mid = 1 - Math.abs(i - 14.5) / 18;
  return `<i style="--h:${(0.35 + 0.65 * mid * (0.55 + 0.45 * r)).toFixed(2)};--d:${(0.42 + 0.5 * r2).toFixed(2)}s;--dl:-${(r * 0.9).toFixed(2)}s;--hr:${Math.round((i - 14.5) * 3.2)}deg"></i>`;
}).join('');
const eqHtml = (sm) => `<div class="m2-eqw"><div class="m2-eq${sm ? ' sm' : ''}">${EQ}</div><div class="m2-err" data-err></div></div>`;

const titleSize = (t) => { const n = String(t).length; return n <= 18 ? 150 : n <= 30 ? 120 : n <= 46 ? 96 : 80; };
// team names may be up to 18 chars (one word or two): big headings shrink by length, never overflow
const nlen = (t) => [...String(t || '')].length;
const nameSize = (t) => { const n = nlen(t); return n <= 9 ? 200 : n <= 12 ? 160 : n <= 15 ? 132 : 112; };   // .m2-bz-n: «X первые!», «слушают X»
// «Напой» name column is 1000u wide: the longest word must fit in one line (~0.78 em per letter in the screen font)
const humNameSize = (t) => Math.min(nameSize(t), Math.floor(1000 / (0.78 * Math.max(1, ...String(t || '').split(/\s+/).map((w) => [...w].length)))));
const firstSize = (t) => { const n = nlen(t); return n <= 8 ? 120 : n <= 12 ? 100 : n <= 15 ? 84 : 72; };    // practice «X — первые!» beside the phone
const maxLen = (teams) => teams.reduce((m, t) => Math.max(m, nlen(t.name)), 0);
const chipSize = (teams) => { const L = maxLen(teams); const n = teams.length; return L <= 10 || n <= 2 ? 42 : n >= 4 ? (L <= 13 ? 36 : 30) : (L <= 14 ? 40 : 36); };
const maxWord = (teams) => teams.reduce((m, t) => Math.max(m, ...String(t.name || '').split(/\s+/).map((w) => [...w].length)), 0);
// bid cards: sized by the longest single word so it never breaks mid-word in the screen font (NG Montserrat is wider than the harness font)
const bidNameSize = (teams) => { const L = maxLen(teams); const W = maxWord(teams); if (teams.length < 4) return W <= 15 ? 44 : W <= 17 ? 38 : 34; return L <= 10 ? 44 : W <= 12 ? 38 : W <= 15 ? 32 : 28; };
const lineSize = (t) => { const n = String(t).length; return n <= 30 ? 96 : n <= 50 ? 80 : 64; };
const secW = (n) => plural(n, 'секунду', 'секунды', 'секунд');
const fmtGap = (ms) => `+${(Math.max(0, ms) / 1000).toFixed(2).replace('.', ',')} с`;

function phoneArt(sm, label) {
  return `<div class="m2-ph${sm ? ' sm' : ''}"><span class="m2-ph-t">телефон капитана</span><div class="m2-ph-b">ЗНАЕМ!</div>${label ? `<span class="m2-ph-f">${esc(label)}</span>` : ''}</div>`;
}

function chips(teams, cls) {
  const fs = chipSize(teams);
  return teams.map((t, k) => {
    const c = cls(t) || {};
    return `<span class="m2-chip${c.on ? ' on' : ''}${c.off ? ' off' : ''}" style="--c:${safeColor(t.color)};font-size:calc(var(--u)*${fs})" title="${esc(t.name)}"><span class="n">${k + 1}</span><span class="nm">${esc(t.name)}</span>${c.x ? `<span class="x">${esc(c.x)}</span>` : ''}</span>`;
  }).join('');
}

function orderHtml(presses, teams, firstTeam) {
  if (!presses.length) return '<p class="m2-mute">Ждём нажатий…</p>';
  const tm = (id) => teams.find((t) => t.id === id) || { name: id, color: '#888' };
  const lead = presses[0];
  const f = tm(firstTeam || lead.team);
  const rest = presses.filter((p) => p.team !== (firstTeam || lead.team));
  return `<div class="m2-first" style="--c:${safeColor(f.color)};font-size:calc(var(--u)*${firstSize(f.name)})">${esc(f.name)} — первые!</div>
<div class="m2-ord">${rest.map((p, k) => `<div class="m2-oth" style="--c:${safeColor(tm(p.team).color)}">${k + 2}. ${esc(tm(p.team).name)}<span>${fmtGap(p.at - lead.at)}</span></div>`).join('')}</div>`;
}

function blockPos(rs, ctx = {}) {
  const b = rs.blocks[rs.b];
  return b ? `${b.mode === 'hum' ? 'ход' : 'песня'} ${rs.i - b.from + 1} из ${blockLen(rs, ctx, b)}` : '';
}
const NOTES = ['♪', '♫', '♬', '♪', '♩', '♫', '♪', '♬'].map((n, k) => `<i style="left:${6 + k * 12}%;animation-delay:-${(k * 0.67).toFixed(2)}s;animation-duration:${(4.2 + (k % 3) * 0.8).toFixed(1)}s">${n}</i>`).join('');

function sceneHtml(rs, ctx) {
  const teams = Array.isArray(ctx.teams) ? ctx.teams : [];
  const live = !!ctx.live;
  const it = current(rs);
  const tm = (id) => teams.find((t) => t.id === id) || { name: id || '', color: '#888' };
  const blk = rs.blocks[rs.b];
  const jk = isJoker(rs) ? '<span class="jk">🃏 Джокер ×2</span>' : '';
  const tag = it && blk ? `<div class="m2-tag">${jk}${esc(blk.title)} · ${blockPos(rs, ctx)}</div>` : '';
  switch (rs.phase) {
    case 'empty': return { main: '<h1 class="m2-h2">Песни не загружены</h1><p class="m2-mute">Проверьте content/music2.json</p>' };
    case 'intro':
      return { main: `<div class="m2-row"><div class="m2-col"><div class="m2-eb">Раунд · ${rs.items.length} ${plural(rs.items.length, 'песня', 'песни', 'песен')}</div>
<h1 class="m2-h1">Угадай мелодию</h1>
<p class="m2-lead">${live ? 'Знаете песню — кричите <b>«Знаем!»</b>. Ведущий отметит, кто первый' : 'Знаете песню — капитан жмёт <b>«ЗНАЕМ!»</b> на телефоне. Кто первый — тот отвечает'}</p>
<div class="m2-bls">${rs.blocks.map((b, k) => `<span class="m2-bl"><b>${k + 1}</b>${esc(b.title)}</span>`).join('')}</div></div>
${live ? '' : phoneArt(false, 'сначала — тренировка')}</div>` };
    case 'practice':
      return { main: `<div class="m2-row">${live ? '' : phoneArt(true)}<div class="m2-col"><div class="m2-eb">Тренировка · не считается</div>
<h1 class="m2-h2">${live ? 'Кричите «Знаем!»' : 'Капитаны, нажмите «ЗНАЕМ!»'}</h1>${orderHtml(rs.prac.presses, teams)}</div></div>` };
    case 'card': {
      // the block's rules screen (flow-A): stays until the host presses Space
      const steps = blk ? rulesOf(blk.mode, live) : [];
      const pr = blk && BUZZ_MODES.includes(blk.mode) && !rs.pracDone ? 'Сначала — тренировка, не в счёт' : blk && blk.mode === 'auction' && !rs.bpracDone && !live ? 'Сначала — пробная ставка, не в счёт' : '';
      return { main: `<div class="m2-sc m2-rules"><div class="m2-eb">Часть ${rs.b + 1} из ${rs.blocks.length} · правила</div><div class="m2-dec m2-dec-r">${esc(blk ? blk.title : '')}</div>
<ol class="m2-steps">${steps.map((x, k) => `<li style="animation-delay:${0.15 + k * 0.12}s"><b>${k + 1}</b><span>${esc(x)}</span></li>`).join('')}</ol>
${pr ? `<p class="m2-next">${esc(pr)}</p>` : ''}</div>` };
    }
    case 'joker':
      return { main: '<div class="m2-sc"><div class="m2-jk">🃏</div><div class="m2-dec">Джокер!</div><p class="m2-rule">Эта песня — очки ×2</p></div>' };
    case 'bprac': {
      const pb = rs.bprac || { bids: {} };
      return { main: `<div class="m2-sc"><div class="m2-eb">Аукцион · пробная ставка · не в счёт</div><h1 class="m2-h2">Капитаны, сделайте пробную ставку</h1>
<p class="m2-lead">На телефоне: <b>1, 2, 3 или 5 секунд</b> — или «Пас». Ставки тайные: откроются, когда все поставят</p></div>`,
        foot: chips(teams, (t) => ({ on: !!pb.bids[t.id], x: pb.bids[t.id] ? '✓' : '' })) };
    }
    case 'bpshow': {
      const pb = rs.bprac || { bids: {} };
      const w = pracWinner(rs);
      const wt = w ? tm(w.team) : null;
      const rows = `<div class="m2-brs${teams.length >= 4 ? ' n4' : ''}">${teams.map((t, k) => {
        const b = pb.bids[t.id];
        const v = !b ? '—' : b.n ? `${b.n} с` : 'Пас';
        return `<div class="m2-br${w && t.id === w.team ? ' win' : ''}${!b || !b.n ? ' pass' : ''}" style="--c:${safeColor(t.color)};animation-delay:${k * 0.15}s"><span class="nm" style="font-size:calc(var(--u)*${bidNameSize(teams)})">${esc(t.name)}</span><span class="bv">${v}</span></div>`;
      }).join('')}</div>`;
      return { main: `<div class="m2-sc"><div class="m2-eb">Пробная ставка · не в счёт</div>${rows}
<h1 class="m2-h2" style="color:${wt ? safeColor(wt.color) : 'inherit'}">${wt ? `Слушали бы ${esc(wt.name)} — ${w.secs} ${secW(w.secs)}` : 'Все спасовали — тогда слушают все'}</h1>
<p class="m2-lead">${wt ? 'Меньше всех — слушает и отвечает. Дальше — по-настоящему' : 'Дальше — по-настоящему'}</p></div>` };
    }
    case 'play':
      if (it.mode === 'line') {
        return { main: `<div class="m2-sc">${tag}${eqHtml(false)}<p class="m2-call">Слушайте — музыка замолчит, и вы поёте дальше!</p></div>`,
          foot: chips(teams, (t) => ({ on: rs.awarded.includes(t.id), x: rs.awarded.includes(t.id) ? `+${LINE_PTS}` : '' })) };
      }
      return { main: `<div class="m2-sc">${tag}${eqHtml(false)}
<div class="m2-price"><div class="m2-pn"><span data-pn>3</span><small data-pw>очка</small></div><div class="m2-pbar"><b data-pb></b><i style="left:50%"></i></div></div>
<p class="m2-call">${live ? 'Знаете? Кричите «Знаем!»' : 'Знаете? Капитан — жми «ЗНАЕМ!»'}</p></div>`,
        foot: chips(teams, (t) => ({ off: rs.locked.includes(t.id) })) };
    case 'buzz': {
      const f = tm(rs.first);
      const pts = rs.buzzPrice * (isJoker(rs) ? JOKER_MULT : 1);
      const lead = rs.presses[0];
      return { main: `<div class="m2-sc">${tag}<div class="m2-bz" style="--c:${safeColor(f.color)}"><div class="m2-bz-n" style="font-size:calc(var(--u)*${nameSize(f.name)})">${esc(f.name)}</div><div class="m2-bz-t">первые!</div>
<p class="m2-bz-s">Отвечайте! На кону ${pts} ${ptsWord(pts)}${isJoker(rs) ? ' (джокер ×2)' : ''}</p></div>
<div class="m2-ties">${ties(rs).map((p) => `<span class="m2-oth" style="--c:${safeColor(tm(p.team).color)}">${esc(tm(p.team).name)}<span>${fmtGap(p.at - lead.at)}</span></span>`).join('')}</div></div>`,
        foot: chips(teams, (t) => ({ on: t.id === rs.first, off: rs.locked.includes(t.id) })) };
    }
    case 'cont':
      return { main: `<div class="m2-sc">${tag}${it.prevLine ? `<p class="m2-prev" style="font-size:calc(var(--u)*${lineSize(it.prevLine)})">«${esc(it.prevLine)}…»</p>` : ''}<div class="m2-mic">Продолжите! 🎤</div>${live ? '' : '<p class="m2-lead">Знаете, как дальше? Капитан — жми <b>«ЗНАЕМ!»</b></p>'}</div>`,
        foot: chips(teams, (t) => ({ on: rs.awarded.includes(t.id), off: rs.locked.includes(t.id), x: rs.awarded.includes(t.id) ? `+${LINE_PTS}` : '' })) };
    case 'lbuzz': {
      const f = tm(rs.first);
      const lead = rs.presses[0];
      return { main: `<div class="m2-sc">${tag}<div class="m2-bz" style="--c:${safeColor(f.color)}"><div class="m2-bz-n" style="font-size:calc(var(--u)*${nameSize(f.name)})">${esc(f.name)}</div><div class="m2-bz-t">поют!</div>
<p class="m2-bz-s">Как дальше? Верно — +${LINE_PTS}</p></div>
<div class="m2-ties">${ties(rs).map((p) => `<span class="m2-oth" style="--c:${safeColor(tm(p.team).color)}">${esc(tm(p.team).name)}<span>${fmtGap(p.at - lead.at)}</span></span>`).join('')}</div></div>`,
        foot: chips(teams, (t) => ({ on: t.id === rs.first, off: rs.locked.includes(t.id) })) };
    }
    case 'bid': {
      if (live) {
        const t = rs.liveTeam ? tm(rs.liveTeam) : null;
        return { main: `<div class="m2-sc">${tag}<h1 class="m2-h2">С какой секунды угадаете?</h1><p class="m2-lead">Называйте вслух: 1, 2, 3 или 5 секунд. Меньше всех — слушает и отвечает</p>
<div class="m2-pick" style="--c:${safeColor(t ? t.color : '#F2C14E')}">${t ? `${esc(t.name)} · ${rs.liveN ? `${rs.liveN} с` : '? с'}` : '—'}</div></div>` };
      }
      return { main: `<div class="m2-sc">${tag}<h1 class="m2-h2">С какой секунды угадаете?</h1><p class="m2-lead">Тайная ставка на телефоне: <b>1, 2, 3 или 5 секунд</b>. Меньше всех — слушает и отвечает</p><div class="m2-cd" data-cd></div></div>`,
        foot: chips(teams, (t) => ({ on: !!rs.bids[t.id], x: rs.bids[t.id] ? '✓' : '' })) };
    }
    case 'bids': {
      const w = rs.winner ? tm(rs.winner) : null;
      const rows = rs.bidMode === 'live' ? '' : `<div class="m2-brs${teams.length >= 4 ? ' n4' : ''}">${teams.map((t, k) => {
        const b = rs.bids[t.id];
        const v = !b ? '—' : b.n ? `${b.n} с` : 'Пас';
        return `<div class="m2-br${t.id === rs.winner ? ' win' : ''}${!b || !b.n ? ' pass' : ''}" style="--c:${safeColor(t.color)};animation-delay:${k * 0.15}s"><span class="nm" style="font-size:calc(var(--u)*${bidNameSize(teams)})">${esc(t.name)}</span><span class="bv">${v}</span></div>`;
      }).join('')}</div>`;
      return { main: `<div class="m2-sc">${tag}${rows}<h1 class="m2-h2" style="color:${w ? safeColor(w.color) : 'inherit'}">${w ? `Слушают ${esc(w.name)} — ${rs.secs} ${secW(rs.secs)}!` : `Никто не рискнул — слушают все ${rs.secs} секунд`}</h1>
${w ? `<p class="m2-lead">Угадаете — +${auctionPts(rs.secs)}. Нет — отвечают другие за +${STEAL_PTS}</p>` : `<p class="m2-lead">Знаете — кричите! +${STEAL_PTS}</p>`}</div>` };
    }
    case 'auPlay': case 'auAnswer': {
      const w = rs.winner ? tm(rs.winner) : null;
      const head = w ? `<div class="m2-bz-n" style="color:${safeColor(w.color)};font-size:calc(var(--u)*${nameSize(w.name)})">${esc(w.name)}</div>` : '<h1 class="m2-h2">Слушают все</h1>';
      if (rs.phase === 'auAnswer') {
        return { main: `<div class="m2-sc">${tag}${head}<div class="m2-mic">Ваш ответ?</div><p class="m2-lead">Верно — +${auctionPts(rs.secs)}</p></div>` };
      }
      return { main: `<div class="m2-sc">${tag}${head}<p class="m2-lead">слушают ${rs.secs} ${secW(rs.secs)}</p><div class="m2-cd" data-acd>${rs.secs}</div>${eqHtml(true)}</div>` };
    }
    case 'auSteal':
      return { main: `<div class="m2-sc">${tag}<h1 class="m2-h2">${rs.winner ? 'Неверно! ' : ''}Кто знает?</h1><div class="m2-mic">Кричите ответ — +${STEAL_PTS}</div></div>`,
        foot: chips(teams, (t) => ({ on: rs.awarded.includes(t.id), off: t.id === rs.winner, x: rs.awarded.includes(t.id) ? `+${STEAL_PTS}` : '' })) };
    case 'hum': case 'humGo': {
      // «Напой»: whose turn + the 30-s ring (filled by the updater; stands still until Space, freezes on pause)
      const h = tm(humTeamOf(rs, ctx));
      const go = rs.phase === 'humGo';
      return { main: `${go ? `<div class="m2-nts" aria-hidden="true">${NOTES}</div>` : ''}<div class="m2-sc">${tag}<div class="m2-hum" style="--c:${safeColor(h.color || ACCENT.hum)}">
<div class="m2-hum-l"><div class="m2-eb">${go ? 'Напевают — угадывает своя команда' : 'Напевает команда'}</div><div class="m2-bz-n" style="font-size:calc(var(--u)*${humNameSize(h.name)})">${esc(h.name || 'команда')}</div>
<p class="m2-lead">${go ? 'Только мелодия: мычать и <span style="white-space:nowrap">«на-на-на»</span> можно, <b>слова и жесты — нельзя</b>' : live ? 'Один игрок тихо смотрит песню на пульте ведущего и напевает её <b>без слов</b>' : 'Один игрок смотрит песню на телефоне капитана и напевает её <b>без слов</b>'}</p></div>
<div class="m2-ring${go ? ' go' : ''}" data-hring style="--p:1"><b data-hcd>${HUM_MS / 1000}</b><small>${go ? 'секунд' : 'ждём старта'}</small></div></div></div>`,
        foot: chips(teams, (t) => ({ on: t.id === h.id })) };
    }
    case 'humSteal': {
      const ht = humTeamOf(rs, ctx);
      return { main: `<div class="m2-sc">${tag}<h1 class="m2-h2">${rs.verdict === 'time' ? 'Время вышло!' : 'Не угадали!'} Кто знает?</h1><div class="m2-mic">Кричите ответ — +${STEAL_PTS}</div>
<p class="m2-lead">Первая команда с верным ответом получает очко</p></div>`,
        foot: chips(teams, (t) => ({ off: t.id === ht })) };
    }
    case 'reveal': {
      const got = teams.filter((t) => rs.got[t.id] > 0);
      let hv = '';
      if (it.mode === 'hum') {
        const h = tm(humTeamOf(rs, ctx));
        if (rs.verdict === 'right') hv = `<p class="m2-hv" style="--c:${safeColor(h.color)}">Угадали ${esc(h.name)} — +${HUM_PTS}</p>`;
        else if (got.length) hv = `<p class="m2-hv" style="--c:${safeColor(got[0].color)}">${got.length > 1 ? 'Угадали' : 'Перехватили'} ${got.map((t) => esc(t.name)).join(', ')} — +${STEAL_PTS}</p>`;
        else hv = '<p class="m2-hv" style="--c:#C5CBDC">Никто не угадал</p>';
      }
      return { main: `<div class="m2-sc"><div class="m2-rv"><div class="m2-was">${isJoker(rs) ? '🃏 Джокер · ' : ''}Это была</div>
<div class="m2-ttl" style="font-size:calc(var(--u)*${titleSize(it.title)})">${esc(it.title)}</div><div class="m2-art">${esc(it.artist)}</div>
${it.year !== '' ? `<div class="m2-yr">${esc(it.year)}</div>` : ''}${it.mode === 'line' && it.answerLine ? `<p class="m2-ans">«${esc(it.answerLine)}»</p>` : ''}${hv}</div></div>`,
        foot: got.length || it.mode === 'line' || ((it.mode === 'auction' || it.mode === 'hum') && rs.verdict !== 'right')
          ? chips(teams, (t) => ({ on: rs.got[t.id] > 0, x: rs.got[t.id] > 0 ? `+${rs.got[t.id]}` : '' })) : '' };
    }
    case 'sing':
      return { main: `<div class="m2-sc"><div class="m2-sing-t">Поём все! 🎄</div>${eqHtml(true)}<div class="m2-l0" data-l0>${esc(it.title)}</div><div class="m2-l1" data-l1>${esc(it.artist)}</div>
<div class="m2-sing-s" data-ls>${esc(it.title)} — ${esc(it.artist)}</div></div>` };
    default: {
      // «за раунд» = the round's own points + manual ± the host gave while this round was current (ctx.manual, flow-A)
      const man = ctx.manual && typeof ctx.manual === 'object' ? ctx.manual : {};
      const rows = teams.map((t, k) => ({ t, p: (rs.pts[t.id] || 0) + (Number(man[t.id]) || 0), k })).sort((a, b) => b.p - a.p || a.k - b.k)
        .map(({ t, p }, k) => `<div class="m2-tr" style="--c:${safeColor(t.color)};animation-delay:${k * 0.15}s"><span class="pl">${k + 1}</span><span>${esc(t.name)}</span><span class="sc">${p < 0 ? '−' : '+'}${Math.abs(p)}</span></div>`).join('');
      return { main: `<div class="m2-sc"><div class="m2-eb">Угадай мелодию</div><h1 class="m2-h2">Раунд окончен</h1><p class="m2-mute">очки за раунд — уже в общем счёте</p><div class="m2-tbl">${rows}</div></div>` };
    }
  }
}

function headHtml(rs, ctx = {}) {
  const blk = rs.blocks[rs.b];
  const prog = rs.i >= 0 && rs.i < rs.items.length && rs.phase !== 'end' ? `${shownIndex(rs, ctx)} / ${shownTotal(rs, ctx)}` : '';
  return `<div class="m2-hd"><span class="m2-kk">Угадай мелодию${blk && rs.phase !== 'end' ? ` · ${esc(blk.title)}` : ''}</span><span>${prog}</span></div>`;
}

const hash = (s) => { let h = 2166136261; for (let k = 0; k < s.length; k++) { h ^= s.charCodeAt(k); h = Math.imul(h, 16777619) >>> 0; } return h.toString(36); };

// music side effects are per page load: a rebuilt element never replays a clip by itself
const mus = { init: false, tok: 0, ptok: null, reqAt: 0 };
function safe(fn) { try { const p = fn(); if (p && typeof p.catch === 'function') p.catch((e) => console.warn('r1 music', e)); } catch (e) { console.warn('r1 music', e); } }
function driveMusic(rs, api) {
  const music = api && api.music;
  if (!mus.init) { mus.init = true; mus.tok = rs.mtok; mus.ptok = rs.ptok; mus.reqAt = Date.now(); return; } // baseline after (re)load
  if (rs.mtok === mus.tok) return;
  mus.tok = rs.mtok;
  const c = rs.mcmd;
  if (!c || !music) return;
  if (c.op === 'play') { mus.ptok = rs.ptok; mus.reqAt = Date.now(); safe(() => music.play(c.clip, {})); }
  else if (c.op === 'pause') safe(() => music.pause && music.pause());
  else if (c.op === 'resume') safe(() => music.resume && music.resume());
  else if (c.op === 'more') safe(() => (typeof music.continueFor === 'function' ? music.continueFor(c.sec * 1000) : music.extend && music.extend(c.sec * 1000)));
  else if (c.op === 'fade') safe(() => music.fadeOut && music.fadeOut(700));
  else if (c.op === 'stop') safe(() => music.stop && music.stop());
}

function troubleHtml(rs) {
  const x = altsLeft(rs) > 0 ? 'запасная запись' : sparesLeft(rs) > 0 ? 'запасная песня' : '';
  return `Не играет — ${x ? `<kbd>X</kbd>: ${x} · ` : ''}<kbd>R</kbd>: ещё раз`;
}

function heard(music) {
  if (!music || typeof music.status !== 'function') return true;
  try { return music.status().state === 'playing'; } catch { return true; }
}

function songTime(music, it) {
  if (!music) return null;
  if (typeof music.clipTime === 'function') { const t = Number(music.clipTime()); return Number.isFinite(t) ? it.start + t : null; }
  if (typeof music.currentTime === 'function') return Number(music.currentTime()) || null;
  return null;
}

// Per-root updater (every 150 ms): price bar, countdowns, the red "не играет" line, "fragment over" for
// line / auction, lyrics. Reads the latest state from el.__m2.
// the video switch: body classes move #music (CSS above), the root gets the scrim / answer panel layout
const VID = { root: null };
function showVideo(body, root, mode) {
  const on = mode !== 'off';
  if (body) { body.classList.toggle('m2-vid', on); body.classList.toggle('m2-vid-dim', mode === 'dim'); }
  if (root) { root.classList.toggle('has-vid', on); root.classList.toggle('vid-dim', mode === 'dim'); }
  VID.root = on ? root : null;
}
function startLive(root, el) {
  const win = root.ownerDocument.defaultView;
  const st = { sentFail: null, sentStop: null, err: null, lk: null, clockRs: null, clockOn: null, awaySent: false, backRs: null, vid: null };
  const body = root.ownerDocument.body;
  const upd = () => {
    const m = el.__m2;
    if (!m) return;
    const { rs, api } = m;
    const music = api && api.music;
    const now = api && typeof api.now === 'function' ? api.now() : Date.now();
    const it = current(rs);
    const dispatch = (a) => { if (api && typeof api.dispatch === 'function') win.setTimeout(() => api.dispatch(a), 0); };
    // off screen (scoreboard / lobby hide the stage): freeze the round once; el.__m2 is stale until render runs again
    if (!root.getClientRects().length) {
      if (VID.root === root) showVideo(body, root, 'off');
      st.vid = null;
      if (!st.awaySent) { st.awaySent = true; dispatch({ type: 'r1/tick', away: true }); }
      return;
    }
    st.awaySent = false;
    if (rs.away != null && st.backRs !== rs) { st.backRs = rs; dispatch({ type: 'r1/tick', away: false }); }
    const cb = root.querySelector('[data-cbar]');
    if (cb && cb.dataset.on !== String(rs.phaseAt)) { cb.dataset.on = String(rs.phaseAt); cb.style.animationDelay = `-${Math.max(0, Math.min(CARD_MS, now - rs.phaseAt))}ms`; }
    const pn = root.querySelector('[data-pn]');
    if (pn && rs.phase === 'play') {
      const ms = played(rs, now);
      const p = priceAt(ms);
      if (pn.textContent !== String(p)) { pn.textContent = String(p); const w = root.querySelector('[data-pw]'); if (w) w.textContent = ptsWord(p * (isJoker(rs) ? JOKER_MULT : 1)) + (isJoker(rs) ? ' ×2' : ''); }
      const pb = root.querySelector('[data-pb]');
      if (pb) pb.style.width = `${Math.max(0, 100 - (100 * ms) / (2 * PRICE_STEP_MS)).toFixed(1)}%`;
    }
    // countdowns stand still while the round is frozen (P / scoreboard): the time left counts to `away`
    const tnow = rs.away != null ? rs.away : now;
    const cd = root.querySelector('[data-cd]');
    if (cd) { const v = String(Math.max(0, Math.ceil((rs.deadline - tnow) / 1000))); if (cd.textContent !== v) cd.textContent = v; }
    const ring = root.querySelector('[data-hring]');
    if (ring) {
      const left = rs.phase === 'humGo' ? Math.max(0, Math.min(HUM_MS, rs.deadline - tnow)) : HUM_MS;
      ring.style.setProperty('--p', (left / HUM_MS).toFixed(4));
      const v = String(Math.ceil(left / 1000));
      const n = ring.querySelector('[data-hcd]');
      if (n && n.textContent !== v) n.textContent = v;
      ring.classList.toggle('low', rs.phase === 'humGo' && left <= 5000);
      ring.classList.toggle('held', rs.away != null);
    }
    // the song's video (music-visual): only for the answer / «Поём все», and only once this play really started
    const vm = videoMode(rs);
    let vis = 'off';
    if (vm !== 'off' && music && typeof music.status === 'function' && mus.ptok === rs.ptok) {
      let s = null;
      try { s = music.status(); } catch { /* ignore */ }
      if (s && ['playing', 'paused', 'ended', 'stalled'].includes(s.state)) vis = vm;
    }
    if (st.vid !== vis || (vis !== 'off' && VID.root !== root)) { st.vid = vis; showVideo(body, root, vis); }
    const acd = root.querySelector('[data-acd]');
    if (acd && it) {
      let el2 = (now - rs.playAt) / 1000;
      if (music && typeof music.status === 'function' && mus.ptok === rs.ptok) {
        const s = music.status();
        if (s.state === 'loading' || s.state === 'idle') el2 = 0;
        else if (s.state === 'ended') el2 = rs.secs;
        else { const t = songTime(music, it); if (t != null) el2 = t - it.start; }
      }
      const v = String(Math.max(0, Math.ceil(rs.secs - el2)));
      if (acd.textContent !== v) acd.textContent = v;
    }
    // red line + reports for the current play command (only once render ran it: before that the player shows the previous one)
    const errEl = root.querySelector('[data-err]');
    const musicPhase = rs.phase === 'play' || rs.phase === 'auPlay' || rs.phase === 'sing';
    let html = '';
    if (musicPhase && it && mus.ptok === rs.ptok) {
      const tok = runTok(rs);
      const tr = musicTrouble(music, mus.reqAt);
      if (tr === 'failed' && rs.failed !== tok && st.sentFail !== tok) { st.sentFail = tok; dispatch({ type: 'r1/failed', tok }); }
      if (tr) html = troubleHtml(tr === 'failed' ? { ...rs, failed: tok } : rs);
      if ((rs.phase === 'auPlay' || (rs.phase === 'play' && it.mode === 'line')) && music && typeof music.status === 'function') {
        let s = null;
        try { s = music.status(); } catch { /* ignore */ }
        if (s && s.state === 'ended' && st.sentStop !== tok) { st.sentStop = tok; dispatch({ type: 'r1/stopped', tok }); }
      }
    }
    if (errEl && st.err !== html) { st.err = html; errEl.innerHTML = html; errEl.classList.toggle('on', !!html); root.classList.toggle('is-err', !!html); }
    // the round's clocks follow the real player: r1/clock on when it plays, off when it loads / pauses / stalls / ends
    if (it && mus.ptok === rs.ptok && CLOCK_PHASES.includes(rs.phase)) {
      const on = heard(music);
      if (on !== (rs.runFrom != null) && (st.clockRs !== rs || st.clockOn !== on)) { st.clockRs = rs; st.clockOn = on; dispatch({ type: 'r1/tick', clock: { tok: runTok(rs), on } }); }
    }
    root.classList.toggle('is-paused', rs.phase === 'buzz' || (CLOCK_PHASES.includes(rs.phase) && rs.runFrom == null));
    // lyrics
    if (rs.phase === 'sing' && it) {
      const L = lyricsOf(it.id);
      if (L) {
        const t = songTime(music, it);
        const k = t == null ? -1 : lineAt(L.lines, t + (it.lrcOffset || 0) + 0.3);
        const key = `${it.id}|${k}`;
        if (st.lk !== key) {
          st.lk = key;
          const a = root.querySelector('[data-l0]');
          const b = root.querySelector('[data-l1]');
          const nextLine = L.lines.slice(k + 1).find((x) => x.text);
          if (a) a.textContent = k >= 0 && L.lines[k].text ? L.lines[k].text : '♪';
          if (b) b.textContent = nextLine ? nextLine.text : '';
        }
      }
    }
  };
  upd();
  const h = win.setInterval(() => { if (!root.isConnected) { win.clearInterval(h); if (VID.root === root) showVideo(body, null, 'off'); return; } upd(); }, 150);
}

let prefetched = false;
export function render(el, rs, ctx = {}, api = {}) {
  if (!el || !rs) return;
  const doc = el.ownerDocument;
  ensureCss(doc);
  if (!prefetched) { prefetched = true; for (const it of rs.items) if (it.mode === 'singalong') loadLyrics(it); }
  if (rs.phase === 'sing' && current(rs)) loadLyrics(current(rs));    // retry (LRCLIB was down earlier)
  el.__m2 = { rs, ctx, api };
  const sc = sceneHtml(rs, ctx);
  const blk = rs.blocks[rs.b];
  const acc = ACCENT[blk && rs.phase !== 'end' && rs.phase !== 'intro' ? blk.mode : ''] || ACCENT.chorus;
  const html = `<div class="m2" style="--acc:${acc}"><div class="m2-w">${headHtml(rs, ctx)}<main class="m2-main"><div class="m2-sc">${sc.main}</div></main><footer class="m2-ft">${sc.foot || ''}</footer></div></div>`;
  const root = mount(el, `m2|${rs.phase}|${rs.i}|${hash(html)}`, html);
  if (root) startLive(root, el);
  driveMusic(rs, api);
}
