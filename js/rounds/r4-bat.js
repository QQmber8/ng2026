// Round 4 — «Только неправильные ответы» (бита). Players sit in a row with their backs
// to the TV; the host reads questions from his phone; the TV shows the question to the
// audience, the seats with their lives, whose turn it is and who is out.
// Flow: setup (seats per team) → rules (lives per player 1/2/3, waits for Space) → play → final.
// Pure part (init/reduce/done/publicPhone/publicHost/keyHints) runs in Node; render() needs a DOM.

export const id = 'r4';
export const title = 'Только неправильные ответы';
export const usesPhones = false;
export const keys = {
  ' ': 'r4/next', 'Enter': 'r4/next',
  'x': 'r4/out', 'X': 'r4/out', 'ч': 'r4/out', 'Ч': 'r4/out', 'Delete': 'r4/out',
  'z': 'r4/undo', 'Z': 'r4/undo', 'я': 'r4/undo', 'Я': 'r4/undo',
  '1': 'r4/lives1', '2': 'r4/lives2', '3': 'r4/lives3',
};

export const DEFAULT_SEATS = 2;
export const MAX_SEATS = 6;           // per team
export const DEFAULT_LIVES = 2;
export const MAX_LIVES = 3;
export const STEP_GUARD_MS = 700;
// after the last «−жизнь» the winner screen stays this long: a habitual Space (r4/next) is absorbed instead of going
// to the lobby (final-fix2 2)
export const FINAL_GUARD_MS = 3000;     // a second Space within this time is ignored (no skipped rules / seat)
const HIST_MAX = 300;
const PHONE_TEXT = 'Только неправильные ответы — смотрите на экран';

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
function hashStr(s) {
  let h = 0x811C9DC5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

export function init(content, seed) {
  const src = content && Array.isArray(content.questions) ? content.questions : [];
  const questions = src.filter(x => x && String(x.q ?? '').trim()).map(x => ({ q: String(x.q).trim(), lang: x.lang ?? 'ru' }));
  const s = (seed ?? hashStr(questions.map(x => x.q).join('\n'))) >>> 0;
  return {
    v: 2, questions, seed: s, order: shuffled(questions.length, s),
    phase: 'setup',            // setup | rules | play | final
    counts: {},                // seats per team id (missing = DEFAULT_SEATS)
    lives: DEFAULT_LIVES,      // lives per player, chosen on the rules screen
    seats: [],                 // [{seat:1.., team}] built when leaving setup
    life: {},                  // seat -> lives left (play)
    turn: null, qi: 0, outs: [], hist: [], result: null, at: null,
  };
}

export function seatCount(rs, teamId) {
  const n = rs.counts[teamId];
  return Number.isInteger(n) ? n : DEFAULT_SEATS;
}

// seat order alternates teams: t1,t2,t3,t1,t2,t3,… (teams that ran out are skipped)
export function buildSeats(teams, counts) {
  const left = teams.map(t => ({ team: t.id, n: Number.isInteger(counts[t.id]) ? counts[t.id] : DEFAULT_SEATS }));
  const seats = [];
  for (let more = true; more;) {
    more = false;
    for (const x of left) if (x.n > 0) { seats.push({ seat: seats.length + 1, team: x.team }); x.n--; more = true; }
  }
  return seats;
}

const livesSetting = rs => (Number.isInteger(rs.lives) ? rs.lives : 1);   // old saves (v1) had one life
const isOut = (rs, seat) => rs.outs.includes(seat);
export function livesLeft(rs, seat) {
  if (isOut(rs, seat)) return 0;
  const n = rs.life && rs.life[seat];
  return Number.isInteger(n) ? n : livesSetting(rs);
}
export function remaining(rs) { return rs.seats.filter(s => !isOut(rs, s.seat)); }

function nextSeat(rs, from) {
  const n = rs.seats.length;
  const i0 = rs.seats.findIndex(s => s.seat === from);
  for (let k = 1; k <= n; k++) {
    const s = rs.seats[(i0 + k + n) % n];
    if (!isOut(rs, s.seat)) return s.seat;
  }
  return null;
}

export function questionAt(rs, k) {
  if (!rs.order.length) return null;
  const q = rs.questions[rs.order[((k % rs.order.length) + rs.order.length) % rs.order.length]];
  return q || null;
}

const teamOfSeat = (rs, seat) => (rs.seats.find(s => s.seat === seat) || {}).team;

function finish(rs, now) {
  // exactly one seat left: +3 winner, +2 last eliminated, +1 the one before
  const win = remaining(rs)[0].seat;
  const second = rs.outs[rs.outs.length - 1];
  const third = rs.outs.length >= 2 ? rs.outs[rs.outs.length - 2] : null;
  const awards = [{ team: teamOfSeat(rs, win), pts: 3, note: `бита: победа, место ${win}` },
    { team: teamOfSeat(rs, second), pts: 2, note: `бита: 2-е, место ${second}` }];
  if (third != null) awards.push({ team: teamOfSeat(rs, third), pts: 1, note: `бита: 3-е, место ${third}` });
  return { rs: { ...rs, phase: 'final', at: Number.isFinite(now) ? now : null, result: { winner: win, second, third, awards } }, score: awards.map(a => ({ ...a })) };
}

// take back one history entry: a life change {seat, was} (turn and question stay),
// or an old v1 snapshot {turn, qi, outs}
function undone(rs, h) {
  if (Array.isArray(h.outs)) return { ...rs, hist: rs.hist.slice(0, -1), turn: h.turn, qi: h.qi, outs: h.outs.slice() };
  return { ...rs, hist: rs.hist.slice(0, -1), life: { ...(rs.life || {}), [h.seat]: h.was }, outs: rs.outs.filter(s => s !== h.seat) };
}

const guarded = (rs, now) => rs.at != null && Number.isFinite(now) && now - rs.at >= 0 && now - rs.at < STEP_GUARD_MS;

export function reduce(rs, action, ctx = {}) {
  const none = { rs, score: [] };
  if (!rs || !action || typeof action.type !== 'string' || !action.type.startsWith('r4/')) return none;
  const t = action.type.slice(3);
  const teams = ctx && Array.isArray(ctx.teams) ? ctx.teams : [];
  const now = Number(ctx && ctx.now);
  // r4 has no timers: hold (host pause / scoreboard) and ticks change nothing
  if (t === 'hold' || t === 'tick') return none;

  if (rs.phase === 'setup' || rs.phase === 'rules') {
    if (t === 'lives' || /^lives[1-9]$/.test(t)) {
      const n = t === 'lives' ? Number(action.n) : Number(t.slice(5));
      if (!Number.isInteger(n) || n < 1 || n > MAX_LIVES || n === rs.lives) return none;
      return { rs: { ...rs, lives: n }, score: [] };
    }
  }

  if (rs.phase === 'setup') {
    if (t === 'count') {
      const team = action.team;
      if (!teams.some(x => x.id === team)) return none;
      const cur = seatCount(rs, team);
      const want = Number.isInteger(action.n) ? action.n : cur + (Number(action.delta) || 0);
      const n = Math.max(0, Math.min(MAX_SEATS, want));
      if (n === cur) return none;
      return { rs: { ...rs, counts: { ...rs.counts, [team]: n } }, score: [] };
    }
    if (t === 'next' || t === 'start') {
      if (guarded(rs, now)) return none;
      const seats = buildSeats(teams, rs.counts);
      if (seats.length < 2) return none;
      return { rs: { ...rs, phase: 'rules', seats, at: Number.isFinite(now) ? now : null }, score: [] };
    }
    return none;
  }

  if (rs.phase === 'rules') {
    if (t === 'next' || t === 'start') {
      if (guarded(rs, now)) return none;
      const seats = buildSeats(teams, rs.counts);
      if (seats.length < 2) return none;
      const lives = livesSetting(rs);
      // mix the start time into the seed so a rehearsal and the party get different questions
      const seed = (rs.seed ^ (Math.floor(Number(ctx.now) || 0) >>> 0)) >>> 0;
      return {
        rs: {
          ...rs, phase: 'play', seats, life: Object.fromEntries(seats.map(s => [s.seat, lives])),
          turn: seats[0].seat, qi: 0, outs: [], hist: [], result: null, order: shuffled(rs.questions.length, seed),
          at: Number.isFinite(now) ? now : null,
        },
        score: [],
      };
    }
    if (t === 'undo') return { rs: { ...rs, phase: 'setup', seats: [] }, score: [] };
    return none;
  }

  if (rs.phase === 'play') {
    if (t === 'next') {
      if (guarded(rs, now)) return none;
      const turn = nextSeat(rs, rs.turn);
      if (turn == null) return none;
      return { rs: { ...rs, turn, qi: rs.qi + 1, at: Number.isFinite(now) ? now : null }, score: [] };
    }
    if (t === 'out') {
      // X / remote «−жизнь»: one life off the seat on turn (or any seat given), out at 0
      const seat = action.seat == null ? rs.turn : Number(action.seat);
      if (!rs.seats.some(s => s.seat === seat) || isOut(rs, seat)) return none;
      const was = livesLeft(rs, seat);
      const next = {
        ...rs, hist: rs.hist.concat([{ seat, was }]).slice(-HIST_MAX),
        life: { ...(rs.life || {}), [seat]: was - 1 },
        outs: was <= 1 ? rs.outs.concat([seat]) : rs.outs,
      };
      return was <= 1 && remaining(next).length === 1 ? finish(next, now) : { rs: next, score: [] };
    }
    if (t === 'undo') {
      // Z / remote «Вернуть»: the last life (or elimination) comes back; nothing to undo on the
      // first question → back to the rules screen (lives can be changed again)
      if (rs.hist.length) return { rs: undone(rs, rs.hist[rs.hist.length - 1]), score: [] };
      if (rs.qi === 0) return { rs: { ...rs, phase: 'rules', turn: null, outs: [], life: {}, at: null }, score: [] };
      return none;
    }
    return none;
  }

  // a changed rs (`taps`), so the shell does not take the press as «next on a finished round» -> lobby
  if (rs.phase === 'final' && t === 'next' && rs.at != null && Number.isFinite(now) && now - rs.at >= 0 && now - rs.at < FINAL_GUARD_MS) {
    return { rs: { ...rs, taps: (rs.taps || 0) + 1 }, score: [] };
  }
  if (rs.phase === 'final' && t === 'undo' && rs.hist.length) {
    // take back the last elimination and the points it gave
    const score = rs.result.awards.map(a => ({ team: a.team, pts: -a.pts, note: `отмена: ${a.note}` }));
    return { rs: { ...undone(rs, rs.hist[rs.hist.length - 1]), phase: 'play', result: null }, score };
  }
  return none;
}

export function done(rs) { return !!rs && rs.phase === 'final'; }

export function publicPhone() { return { view: 'wait', text: PHONE_TEXT }; }

export function seatsView(rs, ctx) {
  if (rs.phase === 'setup') {
    return buildSeats(ctx && Array.isArray(ctx.teams) ? ctx.teams : [], rs.counts).map(s => ({ ...s, out: false, lives: livesSetting(rs) }));
  }
  if (rs.phase === 'rules') return rs.seats.map(s => ({ seat: s.seat, team: s.team, out: false, lives: livesSetting(rs) }));
  return rs.seats.map(s => ({ seat: s.seat, team: s.team, out: isOut(rs, s.seat), lives: livesLeft(rs, s.seat) }));
}

const clip = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };
const teamName = (ctx, id) => ((ctx && Array.isArray(ctx.teams) ? ctx.teams : []).find(t => t.id === id) || {}).name || '';
const livesWord = n => (n === 1 ? 'жизнь' : n >= 2 && n <= 4 ? 'жизни' : 'жизней');

// what the TV shows now (≤ 60) and what the host says aloud (≤ 160); never an answer (r4 has none)
export function hostLines(rs, ctx) {
  const L = livesSetting(rs);
  if (rs.phase === 'setup') {
    const n = buildSeats(ctx && Array.isArray(ctx.teams) ? ctx.teams : [], rs.counts).length;
    return {
      now: n >= 2 ? `Рассадка · ${n} мест, команды через одного` : 'Рассадка · нужно хотя бы 2 места',
      say: 'Садитесь в ряд спиной к экрану, команды через одного. Запомните номер своего места.',
    };
  }
  if (rs.phase === 'rules') {
    return {
      now: `Правила · жизней у каждого: ${L}`,
      say: `Отвечаете сразу и НЕПРАВИЛЬНО. Правильный ответ, заминка больше 3 секунд или повтор — минус жизнь. Жизней у каждого: ${L}`,
    };
  }
  if (rs.phase === 'final' && rs.result) {
    const r = rs.result;
    const tn = teamName(ctx, teamOfSeat(rs, r.winner));
    const more = `Место ${r.second} — 2 очка${r.third != null ? `, место ${r.third} — 1 очко` : ''}.`;
    return {
      now: clip(`Победило место ${r.winner}${tn ? ` · ${tn}` : ''} · +3`, 60),
      say: clip(`Последним осталось место ${r.winner}${tn ? ` — команда «${tn}» получает 3 очка` : ' — 3 очка'}. ${more}`, 160),
    };
  }
  const turn = rs.turn;
  const tn = teamName(ctx, teamOfSeat(rs, turn));
  if (isOut(rs, turn)) {
    const nx = nextSeat(rs, turn);
    return {
      now: clip(`Место ${turn} выбыло · в игре ${remaining(rs).length} из ${rs.seats.length}`, 60),
      say: clip(`Место ${turn} выбывает!${nx != null ? ` Следующий вопрос — месту ${nx}.` : ''}`, 160),
    };
  }
  const q = questionAt(rs, rs.qi);
  const n = livesLeft(rs, turn);
  return {
    now: clip(`Отвечает место ${turn}${tn ? ` · ${tn}` : ''} · ${n} ${livesWord(n)}`, 60),
    say: clip(`Место ${turn}: ${q ? q.q : 'вопросы закончились — спросите свой'}`, 160),
  };
}

export function publicHost(rs, ctx) {
  if (!rs) return null;
  const play = rs.phase === 'play';
  const q = play ? questionAt(rs, rs.qi) : null;
  const nxt = [];
  if (play) for (let k = 1; k <= 2 && k < rs.order.length; k++) nxt.push(questionAt(rs, rs.qi + k).q);
  return {
    view: 'bat', phase: rs.phase, q: q ? q.q : null, next: nxt, seats: seatsView(rs, ctx),
    turn: play ? rs.turn : null, winner: rs.result ? rs.result.winner : null,
    lives: livesSetting(rs), ...hostLines(rs, ctx),
  };
}

export function keyHints(rs) {
  const ph = rs && rs.phase;
  if (ph === 'setup') return ['Пробел — к правилам'];
  if (ph === 'rules') return ['1 2 3 — жизней у каждого', 'Пробел — начать', 'Z — к рассадке'];
  if (ph === 'final') return ['Z — вернуть жизнь'];
  return ['Пробел — следующий вопрос', 'X — минус жизнь', 'Z — вернуть жизнь'];
}

// ---------------------------------------------------------------- render (browser only)

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// sizes are in u: 1 u = 1 px when the round area is 1920×948 (1080 minus the shell's top bar 92 and key strip 40);
// u follows the smaller of width and height, so a shorter window (bookmarks bar, 1366×768) scales everything down
const CSS = `
.ngr4{--gold:#F2C14E;--ink:#F7F4EC;--mute:#C5CBDC;--bg:#0A0F1E;container-type:size;position:relative;width:100%;height:100%;overflow:hidden;color:var(--ink);
background:radial-gradient(70% 60% at 90% -10%,rgba(242,193,78,.13),transparent 60%),radial-gradient(60% 70% at -10% 115%,rgba(155,81,224,.16),transparent 60%),linear-gradient(180deg,#0C1226 0%,#070A15 100%);font-family:inherit;line-height:1.15}
.ngr4 *{box-sizing:border-box}
.ngr4::before{content:"";position:absolute;inset:-50% 0 0 0;pointer-events:none;opacity:.5;
background-image:radial-gradient(1.6px 1.6px at 14% 22%,#fff8,transparent 70%),radial-gradient(1.2px 1.2px at 36% 68%,#fff6,transparent 70%),radial-gradient(1.8px 1.8px at 62% 26%,#ffe9b088,transparent 70%),radial-gradient(1.2px 1.2px at 78% 84%,#fff5,transparent 70%),radial-gradient(1.5px 1.5px at 90% 44%,#fff7,transparent 70%);
background-size:560px 560px;animation:ngr4drift 90s linear infinite}
@keyframes ngr4drift{to{transform:translateY(50%)}}
.ngr4 .w{--u:min(calc(100cqw / 1920),calc(100cqh / 948));position:relative;height:100%;display:flex;flex-direction:column;padding:calc(var(--u)*34) calc(var(--u)*84) calc(var(--u)*30)}
.ngr4 .hd{flex:none;display:flex;justify-content:space-between;align-items:baseline;font-size:calc(var(--u)*40);color:var(--mute)}
.ngr4 .kick{color:var(--gold);letter-spacing:.14em;text-transform:uppercase;font-weight:700}
.ngr4 .sc{flex:1 1 0;min-height:0;display:flex;align-items:center;justify-content:center}
.ngr4 .scene{width:100%;text-align:center;animation:ngr4in .4s cubic-bezier(.2,.8,.2,1) both}
@keyframes ngr4in{from{opacity:0;transform:translateY(calc(var(--u)*22)) scale(.985)}to{opacity:1;transform:none}}
.ngr4 .who{display:inline-flex;align-items:center;gap:calc(var(--u)*18);font-size:calc(var(--u)*48);font-weight:700;color:var(--mute)}
.ngr4 .who b{color:var(--ink)}
.ngr4 .dot{width:calc(var(--u)*34);height:calc(var(--u)*34);border-radius:50%;background:var(--c);box-shadow:0 0 calc(var(--u)*24) var(--c)}
.ngr4 .q{font-weight:800;line-height:1.08;margin:calc(var(--u)*30) auto 0;max-width:calc(var(--u)*1680);text-wrap:balance}
.ngr4 .hint{margin-top:calc(var(--u)*28);font-size:calc(var(--u)*40);color:var(--mute)}
.ngr4 kbd{font:inherit;font-weight:700;color:var(--ink);border:calc(var(--u)*3) solid #ffffff55;border-bottom-width:calc(var(--u)*6);border-radius:calc(var(--u)*14);padding:0 calc(var(--u)*18);margin:0 calc(var(--u)*6)}
.ngr4 .h1{font-size:calc(var(--u)*84);font-weight:800;line-height:1}
.ngr4 .rows{display:flex;flex-direction:column;gap:calc(var(--u)*14);margin:calc(var(--u)*26) auto 0;width:calc(var(--u)*1000)}
.ngr4 .row{display:flex;flex-wrap:nowrap;align-items:center;gap:calc(var(--u)*24);font-size:calc(var(--u)*48);font-weight:700;padding:calc(var(--u)*8) calc(var(--u)*28);border-radius:calc(var(--u)*26);background:#ffffff0a;border:calc(var(--u)*3) solid color-mix(in oklab,var(--c) 55%,transparent)}
.ngr4 .row .nm{flex:1;min-width:0;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ngr4 .row button{font:inherit;font-weight:800;width:calc(var(--u)*74);height:calc(var(--u)*74);border-radius:50%;border:0;cursor:pointer;color:#0A0F1E;background:var(--c)}
.ngr4 .row button:disabled{opacity:.3;cursor:default}
.ngr4 .row .n{width:calc(var(--u)*90);text-align:center;font-variant-numeric:tabular-nums}
.ngr4 .r4-rules{list-style:none;margin:calc(var(--u)*26) auto 0;padding:0;display:flex;flex-direction:column;gap:calc(var(--u)*12);font-size:calc(var(--u)*46);font-weight:700;max-width:calc(var(--u)*1600)}
.ngr4 .r4-rules b{color:var(--gold)}
.ngr4 .r4-rules .big{font-size:calc(var(--u)*64);font-weight:800;color:var(--ink)}
.ngr4 .r4-lives{display:flex;justify-content:center;align-items:center;gap:calc(var(--u)*26);margin-top:calc(var(--u)*30);font-size:calc(var(--u)*46);font-weight:700;color:var(--mute)}
.ngr4 .r4-lives button{font:inherit;display:inline-flex;align-items:center;gap:calc(var(--u)*10);height:calc(var(--u)*104);padding:0 calc(var(--u)*30);border-radius:calc(var(--u)*30);border:calc(var(--u)*4) solid #ffffff33;background:#ffffff0d;color:var(--ink);font-size:calc(var(--u)*60);font-weight:800;cursor:pointer;font-variant-numeric:tabular-nums}
.ngr4 .r4-lives button.on{border-color:var(--gold);background:color-mix(in oklab,var(--gold) 22%,transparent);box-shadow:0 0 calc(var(--u)*40) #F2C14E66}
.ngr4 .r4-lives button svg{width:calc(var(--u)*46);height:calc(var(--u)*42)}
.ngr4 .r4-who-h{display:inline-flex;gap:calc(var(--u)*6)}
.ngr4 .r4-who-h svg{width:calc(var(--u)*40);height:calc(var(--u)*36)}
.ngr4 svg.r4-h path{fill:#FF5A6E;stroke:#FFB3BD;stroke-width:1}
.ngr4 svg.r4-h.lost path{fill:#ffffff1f;stroke:#ffffff55}
.ngr4 svg.r4-h{transition:transform .35s cubic-bezier(.2,.8,.2,1),opacity .35s}
.ngr4 svg.r4-h.lost{transform:scale(.82)}
.ngr4 .seats{flex:none;display:flex;justify-content:center;gap:calc(var(--u)*var(--g,22));padding-top:calc(var(--u)*92)}
.ngr4 .seats.mini{padding-top:calc(var(--u)*18)}
.ngr4 .seat{--c:#888;position:relative;width:calc(var(--u)*var(--sw,170));display:flex;flex-direction:column;align-items:center;gap:calc(var(--u)*10);transition:transform .3s cubic-bezier(.2,.8,.2,1)}
.ngr4 .seat .n{position:relative;transition:opacity .35s,filter .35s,box-shadow .3s;display:grid;place-items:center;width:100%;aspect-ratio:1;border-radius:calc(var(--u)*34);background:linear-gradient(180deg,color-mix(in oklab,var(--c) 92%,#fff),var(--c));color:#0A0F1E;font-size:calc(var(--u)*var(--sf,84));font-weight:800;line-height:1;box-shadow:inset 0 calc(var(--u)*-8) 0 #0003}
.ngr4 .seat .r4-hp{display:flex;justify-content:center;gap:calc(var(--u)*var(--hs,40)*.14);height:calc(var(--u)*var(--hs,40)*.92)}
.ngr4 .seat .r4-hp svg{width:calc(var(--u)*var(--hs,40));height:calc(var(--u)*var(--hs,40)*.92)}
.ngr4 .seat .t{font-size:calc(var(--u)*var(--tf,28));font-weight:700;color:var(--mute);max-width:calc(100% + var(--u)*var(--g,22));overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ngr4 .seats.mini .seat .t{max-width:100%}
.ngr4 .seat .x{position:absolute;left:0;top:0;width:100%;aspect-ratio:1;pointer-events:none}
.ngr4 .seat .x::before,.ngr4 .seat .x::after{content:"";position:absolute;left:-6%;right:-6%;top:calc(50% - var(--u)*7);height:calc(var(--u)*14);border-radius:999px;background:#FF5A4E;box-shadow:0 0 calc(var(--u)*16) #FF5A4E99;transform:rotate(45deg) scaleX(0);transition:transform .32s cubic-bezier(.2,.8,.2,1)}
.ngr4 .seat .x::after{transform:rotate(-45deg) scaleX(0);transition-delay:.08s}
.ngr4 .seat.out .n{opacity:.35;filter:grayscale(.9)}
.ngr4 .seat.out .t,.ngr4 .seat.out .r4-hp{opacity:.5}
.ngr4 .seat.out .x::before{transform:rotate(45deg) scaleX(1)}
.ngr4 .seat.out .x::after{transform:rotate(-45deg) scaleX(1)}
.ngr4 .seat.turn{transform:translateY(calc(var(--u)*-26))}
.ngr4 .seat.turn .n{box-shadow:inset 0 calc(var(--u)*-8) 0 #0003,0 0 0 calc(var(--u)*8) #fff,0 0 calc(var(--u)*60) var(--c)}
.ngr4 .seat .arr{position:absolute;top:calc(var(--u)*-62);font-size:calc(var(--u)*40);color:#fff;opacity:0;transition:opacity .25s}
.ngr4 .seat.turn .arr{opacity:1;animation:ngr4bob 1.1s ease-in-out infinite alternate}
@keyframes ngr4bob{to{transform:translateY(calc(var(--u)*10))}}
.ngr4 .seat.hit .n{animation:ngr4hit .5s cubic-bezier(.3,.7,.3,1)}
@keyframes ngr4hit{0%,100%{translate:0}20%{translate:calc(var(--u)*-14) 0}40%{translate:calc(var(--u)*12) 0}60%{translate:calc(var(--u)*-8) 0}80%{translate:calc(var(--u)*4) 0}}
.ngr4 .seat.win{transform:translateY(calc(var(--u)*-26)) scale(1.08)}
.ngr4 .seat.win .n{box-shadow:0 0 0 calc(var(--u)*8) var(--gold),0 0 calc(var(--u)*80) var(--gold)}
.ngr4 .pod{display:flex;justify-content:center;align-items:flex-end;gap:calc(var(--u)*40);margin-top:calc(var(--u)*40)}
.ngr4 .pod>div{width:calc(var(--u)*420);border-radius:calc(var(--u)*30);padding:calc(var(--u)*22);background:color-mix(in oklab,var(--c) 30%,#0A0F1E);border:calc(var(--u)*4) solid var(--c)}
.ngr4 .pod .pts{font-size:calc(var(--u)*90);font-weight:800;color:var(--gold);line-height:1}
.ngr4 .pod .tn{font-size:calc(var(--u)*46);font-weight:800;margin-top:calc(var(--u)*10);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ngr4 .pod .sn{font-size:calc(var(--u)*38);color:var(--mute)}
.ngr4 .winner{font-size:calc(var(--u)*140);font-weight:800;line-height:1;color:var(--c);text-shadow:0 0 calc(var(--u)*50) color-mix(in oklab,var(--c) 60%,transparent);overflow-wrap:anywhere;text-wrap:balance}
`;

const HEART = '<svg class="r4-h" viewBox="0 0 24 22" aria-hidden="true"><path d="M12 21 10.6 19.7C5.4 15 2 11.9 2 8.1 2 5 4.4 2.6 7.5 2.6c1.7 0 3.4.8 4.5 2.1 1.1-1.3 2.8-2.1 4.5-2.1C19.6 2.6 22 5 22 8.1c0 3.8-3.4 6.9-8.6 11.6z"/></svg>';
const hearts = (left, max) => Array.from({ length: max }, (_, i) => (i < left ? HEART : HEART.replace('class="r4-h"', 'class="r4-h lost"'))).join('');

function ensureStyle() {
  if (typeof document === 'undefined' || document.getElementById('ngr4-style')) return;
  const st = document.createElement('style'); st.id = 'ngr4-style'; st.textContent = CSS;
  document.head.appendChild(st);
}

function qSize(q) {
  const n = String(q).length;
  return n <= 40 ? 118 : n <= 70 ? 100 : n <= 110 ? 84 : 70;
}

function teamMap(ctx) {
  const m = {};
  for (const t of (ctx && Array.isArray(ctx.teams) ? ctx.teams : [])) m[t.id] = t;
  return m;
}

function sceneHTML(rs, ctx) {
  const tm = teamMap(ctx);
  const T = id => tm[id] || { name: '—', color: '#888' };
  if (rs.phase === 'setup') {
    const teams = ctx && Array.isArray(ctx.teams) ? ctx.teams : [];
    const total = buildSeats(teams, rs.counts).length;
    const rows = teams.map(t => {
      const n = seatCount(rs, t.id);
      return `<div class="row" style="--c:${esc(t.color)}"><span class="dot"></span><span class="nm">${esc(t.name)}</span>
<button data-act="count" data-team="${esc(t.id)}" data-d="-1" ${n <= 0 ? 'disabled' : ''}>−</button><span class="n">${n}</span>
<button data-act="count" data-team="${esc(t.id)}" data-d="1" ${n >= MAX_SEATS ? 'disabled' : ''}>+</button></div>`;
    }).join('');
    return `<div class="h1">Рассадка</div><div class="rows">${rows}</div>
<div class="hint">${total >= 2 ? `${total} мест, команды чередуются · <kbd>Пробел</kbd> — правила` : 'Нужно хотя бы 2 места'}</div>`;
  }
  if (rs.phase === 'rules') {
    const L = livesSetting(rs);
    const opts = [1, 2, 3].map(n => `<button data-act="lives" data-n="${n}" class="${n === L ? 'on' : ''}">${n} ${HEART}</button>`).join('');
    return `<div class="h1">Правила</div>
<ol class="r4-rules"><li>Ведущий по очереди задаёт простые вопросы</li><li class="big">Отвечайте сразу и <b>НЕПРАВИЛЬНО</b></li>
<li>Правильный ответ, заминка дольше 3 секунд или повтор — <b>минус жизнь</b></li>
<li>Последний оставшийся — <b>+3</b> команде, следующие <b>+2</b> и <b>+1</b></li></ol>
<div class="r4-lives"><span>Жизней у каждого:</span>${opts}</div>
<div class="hint"><kbd>1</kbd><kbd>2</kbd><kbd>3</kbd> — жизни · <kbd>Пробел</kbd> — начать</div>`;
  }
  if (rs.phase === 'final' && rs.result) {
    const r = rs.result;
    const wt = T(teamOfSeat(rs, r.winner));
    const cell = (seat, pts) => {
      if (seat == null) return '';
      const t = T(teamOfSeat(rs, seat));
      return `<div style="--c:${esc(t.color)}"><div class="pts">+${pts}</div><div class="tn">${esc(t.name)}</div><div class="sn">место ${seat}</div></div>`;
    };
    return `<div class="who">Последний оставшийся</div><div class="winner" style="--c:${esc(wt.color)};margin-top:calc(var(--u)*16)">${esc(wt.name)}</div>
<div class="pod">${cell(r.second, 2)}${cell(r.winner, 3)}${cell(r.third, 1)}</div>`;
  }
  const q = questionAt(rs, rs.qi);
  const turn = rs.turn;
  const tt = T(teamOfSeat(rs, turn));
  const turnOut = isOut(rs, turn);
  const text = q ? q.q : 'Вопросы закончились — спрашивайте свои';
  const hp = turnOut ? '' : `<span class="r4-who-h">${hearts(livesLeft(rs, turn), livesSetting(rs))}</span>`;
  return `<div class="who"><span class="dot" style="--c:${esc(tt.color)}"></span>${turnOut ? 'Выбыло' : 'Отвечает'} <b>место ${turn}</b> · ${esc(tt.name)}${hp}</div>
<div class="q" style="font-size:calc(var(--u)*${qSize(text)})">${esc(text)}</div>`;
}

// the scene never pushes the seats off screen: if it is taller (or wider) than its box, it is scaled down
function fitScene(m) {
  const scene = m.sc.firstElementChild;
  if (!scene) return;
  scene.style.scale = '';
  const ah = m.sc.clientHeight, aw = m.sc.clientWidth;
  const h = scene.offsetHeight, w = scene.scrollWidth;
  if (!ah || !h) return;
  const k = Math.min(1, ah / h, aw / Math.max(w, 1));
  if (k < 0.995) scene.style.scale = String(Math.floor(k * 1000) / 1000);
}

function seatSizes(n, mini) {
  const g = n <= 8 ? 26 : n <= 14 ? 16 : 10;
  let sw = Math.max(40, Math.min(170, Math.floor((1752 - g * (n - 1)) / Math.max(n, 1))));
  if (mini) sw = Math.min(sw, 112);
  return { g, sw, sf: Math.round(sw * 0.5), hs: Math.max(18, Math.round(sw * 0.24)), tf: sw >= 150 ? 28 : sw >= 100 ? 22 : 18 };
}

export function render(el, rs, ctx = {}, api = {}) {
  if (!el || !rs) return;
  ensureStyle();
  let m = el.__ngR4;
  if (!m || !el.contains(m.root)) {
    el.innerHTML = '';
    const root = document.createElement('div');
    root.className = 'ngr4';
    root.innerHTML = '<div class="w"><div class="hd"><span class="kick">Только неправильные ответы</span><span data-prog></span></div><div class="sc"></div><div class="seats"></div></div>';
    el.appendChild(root);
    m = el.__ngR4 = { root, prog: root.querySelector('[data-prog]'), sc: root.querySelector('.sc'), seats: root.querySelector('.seats'), html: null, seatsKey: null, life: {} };
    root.addEventListener('click', e => {
      const b = e.target.closest('[data-act]');
      if (!b || !m.api || typeof m.api.dispatch !== 'function') return;
      if (b.dataset.act === 'count') m.api.dispatch({ type: 'r4/count', team: b.dataset.team, delta: Number(b.dataset.d) });
      if (b.dataset.act === 'lives') m.api.dispatch({ type: 'r4/lives', n: Number(b.dataset.n) });
    });
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => fitScene(m)).observe(m.sc);
  }
  m.api = api;
  const tm = teamMap(ctx);

  const play = rs.phase === 'play' || rs.phase === 'final';
  const left = play ? remaining(rs).length : 0;
  const prog = rs.phase === 'play' ? `вопрос ${rs.qi + 1} · в игре ${left} из ${rs.seats.length}` : '';
  if (m.prog.textContent !== prog) m.prog.textContent = prog;

  const html = sceneHTML(rs, ctx);
  if (m.html !== html) { m.html = html; m.sc.innerHTML = `<div class="scene">${html}</div>`; fitScene(m); }

  // seats: built once per layout, then classes toggled so crossing-out and lost hearts animate
  const seats = seatsView(rs, ctx);
  const maxH = livesSetting(rs);
  const mini = !play;
  const key = (mini ? 's' : 'p') + maxH + '|' + seats.map(s => `${s.seat}:${s.team}`).join(',') + '|' + Object.keys(tm).map(k => `${k}${tm[k].name}${tm[k].color}`).join(',');
  if (m.seatsKey !== key) {
    m.seatsKey = key;
    m.life = {};
    const z = seatSizes(seats.length, mini);
    m.seats.classList.toggle('mini', mini);
    for (const [k, v] of Object.entries(z)) m.seats.style.setProperty(`--${k}`, v);
    m.seats.innerHTML = seats.map(s => {
      const t = tm[s.team] || { name: '—', color: '#888' };
      return `<div class="seat" data-seat="${s.seat}" style="--c:${esc(t.color)}"><span class="arr">▼</span><div class="n">${s.seat}</div><div class="x"></div><div class="r4-hp">${hearts(maxH, maxH)}</div><div class="t">${esc(t.name)}</div></div>`;
    }).join('');
    fitScene(m);
  }
  const winner = rs.result ? rs.result.winner : null;
  for (const c of m.seats.children) {
    const s = Number(c.dataset.seat);
    const v = seats.find(x => x.seat === s);
    const lv = v ? v.lives : 0;
    c.classList.toggle('out', !!(v && v.out));
    c.classList.toggle('turn', rs.phase === 'play' && rs.turn === s);
    c.classList.toggle('win', winner === s);
    c.querySelectorAll('svg.r4-h').forEach((h, i) => h.classList.toggle('lost', i >= lv));
    if (m.life[s] != null && lv < m.life[s]) { c.classList.remove('hit'); void c.offsetWidth; c.classList.add('hit'); }
    m.life[s] = lv;
  }
}
