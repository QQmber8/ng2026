// Round 3, candidate A — «Крокодил». One player of the current team shows a word without
// words and sounds; only their own team guesses; 60 s per turn; teams take turns.
// The word is never on the TV. It reaches the host remote through publicHost, and only
// while phase is 'show' (publicHost goes to every phone on the topic).
// Pure part (init/reduce/done/publicPhone/publicHost) runs in Node; render() needs a DOM.

export const id = 'r3c';
export const title = 'Крокодил';
export const usesPhones = false;
// Shell globals stay free: Space, 1–4, Backspace, R, P, S, L, M, Esc.
export const keys = {
  ' ': 'r3c/next',
  'Enter': 'r3c/got',
  'x': 'r3c/skip', 'X': 'r3c/skip', 'ч': 'r3c/skip', 'Ч': 'r3c/skip',
  'z': 'r3c/undo', 'Z': 'r3c/undo', 'я': 'r3c/undo', 'Я': 'r3c/undo',
  'ArrowUp': 'r3c/more', 'ArrowDown': 'r3c/less', '+': 'r3c/more', '=': 'r3c/more', '-': 'r3c/less',
};

export const TURN_MS = 60000;
export const MAX_SKIPS = 2;          // per turn
export const DEFAULT_TURNS = 2;      // per team
export const MIN_TURNS = 1;
export const MAX_TURNS = 5;
const STEP_GUARD_MS = 700;           // Space twice in a row = one step
const WORD_GUARD_MS = 600;           // got/skip twice (keyboard + remote) = one
const END_GUARD_MS = 1000;           // a late Space right after time-up does not start the next team
const NO_WORDS = 'Слова закончились — загадайте своё';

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
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

export function init(content, seed) {
  const src = content && Array.isArray(content.words) ? content.words : [];
  const words = src.filter(x => x && String(x.w ?? '').trim()).map(x => ({
    w: String(x.w).trim(), lang: x.lang === 'kz' ? 'kz' : 'ru', level: x.level === 'kid' ? 'kid' : 'all',
    ru: x.ru ? String(x.ru).trim() : '',
  }));
  const s = (seed ?? hashStr(words.map(x => x.w).join('\n'))) >>> 0;
  return {
    v: 1, words, seed: s, deck: shuffled(words.length, s), wi: 0,
    phase: 'intro',            // intro | ready | show | end | final
    turns: DEFAULT_TURNS,      // per team, set on intro
    plan: [], ti: 0,           // plan = team id per turn: t1,t2,t3,t1,t2,t3…
    startAt: null, deadline: null, endAt: null, lastAt: null,
    cur: null,                 // index in words of the word on the host phone (null = deck empty)
    skips: 0, log: [],         // this turn: [{i, ok}] (i null = a word the host made up)
    tally: {},                 // round points per team id
    history: [],               // finished turns: [{team, words:[{i, ok}]}]
  };
}

function draw(rs) {
  return rs.wi < rs.deck.length ? { cur: rs.deck[rs.wi], wi: rs.wi + 1 } : { cur: null, wi: rs.wi };
}

export const teamOfTurn = rs => (rs.plan.length ? rs.plan[clamp(rs.ti, 0, rs.plan.length - 1)] : null);
export const gotCount = log => log.filter(x => x.ok).length;

function endTurn(rs, now) {
  const log = rs.cur == null ? rs.log : rs.log.concat([{ i: rs.cur, ok: false }]);
  return { ...rs, phase: 'end', endAt: now, cur: null, log };
}

function undoGot(rs, now) {
  let k = -1;
  for (let j = rs.log.length - 1; j >= 0; j--) if (rs.log[j].ok) { k = j; break; }
  if (k < 0) return { rs, score: [] };
  const team = teamOfTurn(rs);
  const e = rs.log[k];
  const log = rs.log.map((x, j) => (j === k ? { ...x, ok: false } : x));
  const tally = { ...rs.tally, [team]: Math.max(0, (rs.tally[team] || 0) - 1) };
  const w = e.i == null ? 'своё слово' : rs.words[e.i].w;
  return { rs: { ...rs, log, tally, lastAt: now }, score: [{ team, pts: -1, note: `крокодил: отмена «${w}»` }] };
}

export function reduce(rs, action, ctx = {}) {
  const none = { rs, score: [] };
  if (!rs || !action || typeof action.type !== 'string' || !action.type.startsWith('r3c/')) return none;
  const t = action.type.slice(4);
  const now = Number(ctx && ctx.now) || 0;
  const teams = ctx && Array.isArray(ctx.teams) ? ctx.teams : [];
  const tooSoon = ms => rs.lastAt != null && now - rs.lastAt < ms;

  if (rs.phase === 'intro') {
    if (t === 'more' || t === 'less' || t === 'turns') {
      const want = t === 'turns'
        ? (Number.isInteger(action.n) ? action.n : rs.turns + (Number(action.delta) || 0))
        : rs.turns + (t === 'more' ? 1 : -1);
      const n = clamp(want, MIN_TURNS, MAX_TURNS);
      return n === rs.turns ? none : { rs: { ...rs, turns: n }, score: [] };
    }
    if (t === 'next') {
      if (!teams.length) return none;
      const plan = [];
      for (let k = 0; k < rs.turns; k++) for (const tm of teams) plan.push(tm.id);
      // mix the start time into the seed so a rehearsal and the party get different words
      const seed = (rs.seed ^ (Math.floor(now) >>> 0)) >>> 0;
      return { rs: { ...rs, phase: 'ready', plan, ti: 0, deck: shuffled(rs.words.length, seed), wi: 0, log: [], tally: {}, history: [], lastAt: now }, score: [] };
    }
    return none;
  }

  if (rs.phase === 'ready') {
    if (t !== 'next' || tooSoon(STEP_GUARD_MS)) return none;
    const d = draw(rs);
    return { rs: { ...rs, phase: 'show', startAt: now, deadline: now + TURN_MS, endAt: null, cur: d.cur, wi: d.wi, skips: 0, log: [], lastAt: now }, score: [] };
  }

  if (rs.phase === 'show') {
    if (t === 'tick') return now < rs.deadline ? none : { rs: endTurn(rs, now), score: [] };
    if (t === 'undo') return undoGot(rs, now);
    if (t !== 'got' && t !== 'skip') return none;          // Space during a turn does nothing
    if (tooSoon(WORD_GUARD_MS)) return none;
    if (t === 'skip' && (rs.skips >= MAX_SKIPS || rs.cur == null)) return none;
    const team = teamOfTurn(rs);
    const d = draw(rs);
    const next = { ...rs, cur: d.cur, wi: d.wi, log: rs.log.concat([{ i: rs.cur, ok: t === 'got' }]), lastAt: now };
    if (t === 'skip') return { rs: { ...next, skips: rs.skips + 1 }, score: [] };
    const w = rs.cur == null ? 'своё слово' : rs.words[rs.cur].w;
    return { rs: { ...next, tally: { ...rs.tally, [team]: (rs.tally[team] || 0) + 1 } }, score: [{ team, pts: 1, note: `крокодил: «${w}»` }] };
  }

  if (rs.phase === 'end') {
    if (t === 'undo') return undoGot(rs, now);
    if (t !== 'next' || tooSoon(STEP_GUARD_MS) || (rs.endAt != null && now - rs.endAt < END_GUARD_MS)) return none;
    const history = rs.history.concat([{ team: teamOfTurn(rs), words: rs.log }]);
    if (rs.ti + 1 >= rs.plan.length) return { rs: { ...rs, phase: 'final', history, lastAt: now }, score: [] };
    return { rs: { ...rs, phase: 'ready', ti: rs.ti + 1, history, log: [], startAt: null, deadline: null, endAt: null, skips: 0, lastAt: now }, score: [] };
  }
  return none;
}

export function done(rs) { return !!rs && rs.phase === 'final'; }

function teamName(ctx, tid) {
  const t = (ctx && Array.isArray(ctx.teams) ? ctx.teams : []).find(x => x.id === tid);
  return t ? t.name : '';
}

export function publicPhone(rs, ctx) {
  if (!rs || rs.phase === 'intro') return { view: 'wait', text: 'Крокодил — показываем слова без слов. Смотрите на экран' };
  if (rs.phase === 'final') return { view: 'wait', text: 'Крокодил окончен — итоги на экране' };
  const nm = teamName(ctx, teamOfTurn(rs));
  return { view: 'wait', text: `Крокодил · показывает команда «${nm}». Отгадывает только она — вслух` };
}

// Host remote. The word is here only while phase is 'show' (the TV never has it).
// `q` repeats the word so the generic remote panel (which shows hr.q) works before
// the shell gets a dedicated croc panel.
export function publicHost(rs, ctx) {
  if (!rs) return null;
  const show = rs.phase === 'show';
  const w = show && rs.cur != null ? rs.words[rs.cur] : null;
  const word = show ? (w ? w.w : NO_WORDS) : null;
  const playing = rs.phase === 'ready' || show || rs.phase === 'end';
  const now = Number(ctx && ctx.now) || 0;
  return {
    view: 'croc', phase: rs.phase, team: playing ? teamOfTurn(rs) : null,
    word, q: word, hint: w && w.lang === 'kz' && w.ru ? w.ru : null, lang: w ? w.lang : null, level: w ? w.level : null,
    msLeft: show ? Math.max(0, rs.deadline - now) : null,
    got: playing ? gotCount(rs.log) : 0, skipsLeft: show ? MAX_SKIPS - rs.skips : 0,
    turn: rs.plan.length ? rs.ti + 1 : 0, turns: rs.plan.length, turnsPerTeam: rs.turns, tally: { ...rs.tally },
  };
}

// ---------------------------------------------------------------- render (browser only)

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const CSS = `
.ngr3c{--gold:#F2C14E;--ink:#F7F4EC;--mute:#C5CBDC;--bg:#0A0F1E;--c:#F2C14E;container-type:size;position:relative;width:100%;height:100%;min-height:100%;overflow:hidden;color:var(--ink);
background:radial-gradient(70% 60% at 90% -10%,rgba(242,193,78,.13),transparent 60%),radial-gradient(60% 70% at -10% 115%,rgba(155,81,224,.16),transparent 60%),linear-gradient(180deg,#0C1226 0%,#070A15 100%);font-family:inherit;line-height:1.15}
.ngr3c *{box-sizing:border-box}
.ngr3c::after{content:"";position:absolute;inset:0;pointer-events:none;opacity:0;transition:opacity .5s;background:radial-gradient(80% 70% at 50% 45%,color-mix(in oklab,var(--c) 30%,transparent),transparent 70%)}
.ngr3c.tint::after{opacity:1}
.ngr3c .w{--u:min(calc(100cqw / 1920),calc(100cqh / 988));position:relative;z-index:1;height:100%;display:flex;flex-direction:column;padding:calc(var(--u)*44) calc(var(--u)*84) calc(var(--u)*40)}
.ngr3c .hd{display:flex;justify-content:space-between;align-items:baseline;font-size:calc(var(--u)*40);color:var(--mute)}
.ngr3c .kick{color:var(--gold);letter-spacing:.14em;text-transform:uppercase;font-weight:700}
.ngr3c .sc{flex:1;display:flex;align-items:center;justify-content:center;min-height:0}
.ngr3c .scene{width:100%;text-align:center;animation:ngr3cin .4s cubic-bezier(.2,.8,.2,1) both}
@keyframes ngr3cin{from{opacity:0;transform:translateY(calc(var(--u)*22)) scale(.985)}to{opacity:1;transform:none}}
.ngr3c .h1{font-size:calc(var(--u)*150);font-weight:800;line-height:1;color:var(--gold);text-shadow:0 0 calc(var(--u)*60) #F2C14E55}
.ngr3c .rule{font-size:calc(var(--u)*52);font-weight:600;max-width:calc(var(--u)*1580);margin:calc(var(--u)*36) auto 0;text-wrap:balance;line-height:1.25}
.ngr3c .hint{margin-top:calc(var(--u)*34);font-size:calc(var(--u)*40);color:var(--mute)}
.ngr3c kbd{font:inherit;font-weight:700;color:var(--ink);border:calc(var(--u)*3) solid #ffffff55;border-bottom-width:calc(var(--u)*6);border-radius:calc(var(--u)*14);padding:0 calc(var(--u)*16);margin:0 calc(var(--u)*6)}
.ngr3c .set{display:inline-flex;align-items:center;gap:calc(var(--u)*26);margin-top:calc(var(--u)*44);font-size:calc(var(--u)*50);font-weight:700;padding:calc(var(--u)*14) calc(var(--u)*34);border-radius:calc(var(--u)*30);background:#ffffff0d;border:calc(var(--u)*3) solid #F2C14E66}
.ngr3c .set button{font:inherit;font-weight:800;width:calc(var(--u)*84);height:calc(var(--u)*84);border-radius:50%;border:0;cursor:pointer;color:#0A0F1E;background:var(--gold)}
.ngr3c .set button:disabled{opacity:.3;cursor:default}
.ngr3c .set .n{min-width:calc(var(--u)*80);font-size:calc(var(--u)*72);font-variant-numeric:tabular-nums;color:var(--gold)}
.ngr3c .warn{margin-top:calc(var(--u)*26);font-size:calc(var(--u)*40);color:#FF8A80}
.ngr3c .who{font-size:calc(var(--u)*52);font-weight:700;color:var(--mute)}
.ngr3c .tn{font-size:calc(var(--u)*170);font-weight:800;line-height:1.02;color:var(--c);text-shadow:0 0 calc(var(--u)*60) color-mix(in oklab,var(--c) 55%,transparent);margin-top:calc(var(--u)*10)}
.ngr3c .phone{display:inline-flex;align-items:center;gap:calc(var(--u)*18);margin-top:calc(var(--u)*40);font-size:calc(var(--u)*50);font-weight:700;padding:calc(var(--u)*16) calc(var(--u)*40);border-radius:999px;background:#ffffff10;border:calc(var(--u)*3) solid #ffffff2a}
.ngr3c .phone.out{color:#FFD27A;border-color:#F2C14E88}
.ngr3c .play{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:calc(var(--u)*40);margin-top:calc(var(--u)*18)}
.ngr3c .stat{display:flex;flex-direction:column;align-items:center;gap:calc(var(--u)*8)}
.ngr3c .stat .v{font-size:calc(var(--u)*190);font-weight:800;line-height:1;font-variant-numeric:tabular-nums;color:var(--gold)}
.ngr3c .stat .v.bump{animation:ngr3cbump .5s cubic-bezier(.2,.8,.2,1)}
@keyframes ngr3cbump{40%{transform:scale(1.35);color:#fff}}
.ngr3c .stat .l{font-size:calc(var(--u)*44);font-weight:700;color:var(--mute)}
.ngr3c .stat .pips{display:flex;gap:calc(var(--u)*22);height:calc(var(--u)*190);align-items:center}
.ngr3c .stat .pip{width:calc(var(--u)*74);height:calc(var(--u)*74);border-radius:50%;border:calc(var(--u)*6) solid #ffffff55}
.ngr3c .stat .pip.on{background:var(--ink);border-color:var(--ink);box-shadow:0 0 calc(var(--u)*24) #fff6}
.ngr3c .ring{--p:1;position:relative;width:calc(var(--u)*500);height:calc(var(--u)*500);border-radius:50%;display:grid;place-items:center;
background:conic-gradient(var(--c) calc(var(--p)*360deg),#ffffff14 0);box-shadow:0 0 calc(var(--u)*90) color-mix(in oklab,var(--c) 45%,transparent)}
.ngr3c .ring::before{content:"";position:absolute;inset:calc(var(--u)*26);border-radius:50%;background:#0B1022}
.ngr3c .ring b{position:relative;font-size:calc(var(--u)*270);font-weight:800;line-height:1;font-variant-numeric:tabular-nums}
.ngr3c .ring.low b{color:#FF6B5E;animation:ngr3cpulse 1s ease-in-out infinite}
@keyframes ngr3cpulse{50%{transform:scale(1.08)}}
.ngr3c .band{display:inline-flex;align-items:center;gap:calc(var(--u)*20);font-size:calc(var(--u)*60);font-weight:800}
.ngr3c .band .dot{width:calc(var(--u)*40);height:calc(var(--u)*40);border-radius:50%;background:var(--c);box-shadow:0 0 calc(var(--u)*28) var(--c)}
.ngr3c .big{font-size:calc(var(--u)*150);font-weight:800;line-height:1}
.ngr3c .plus{font-size:calc(var(--u)*200);font-weight:800;line-height:1;color:var(--gold);margin-top:calc(var(--u)*6)}
.ngr3c .words{display:flex;flex-wrap:wrap;justify-content:center;gap:calc(var(--u)*16) calc(var(--u)*20);max-width:calc(var(--u)*1650);margin:calc(var(--u)*30) auto 0}
.ngr3c .wd{font-size:calc(var(--u)*44);font-weight:700;padding:calc(var(--u)*8) calc(var(--u)*28);border-radius:999px;background:#ffffff0d;border:calc(var(--u)*3) solid #ffffff22}
.ngr3c .wd.ok{border-color:#5BD08A;background:#5BD08A1f}
.ngr3c .wd.no{color:var(--mute);border-style:dashed}
.ngr3c .tbl{display:flex;justify-content:center;gap:calc(var(--u)*26);padding-top:calc(var(--u)*22)}
.ngr3c .tch{--c:#888;display:flex;align-items:center;gap:calc(var(--u)*16);font-size:calc(var(--u)*42);font-weight:700;padding:calc(var(--u)*10) calc(var(--u)*30);border-radius:999px;background:#ffffff0a;border:calc(var(--u)*3) solid color-mix(in oklab,var(--c) 50%,transparent);transition:transform .3s}
.ngr3c .tn{max-width:100%;overflow-wrap:anywhere;text-wrap:balance}
.ngr3c .tch{min-width:0;flex:0 1 auto}
.ngr3c .tch .tnm{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ngr3c .tch i{flex:none;width:calc(var(--u)*26);height:calc(var(--u)*26);border-radius:50%;background:var(--c)}
.ngr3c .tch b{font-variant-numeric:tabular-nums;color:var(--gold);font-size:calc(var(--u)*50)}
.ngr3c .tch.cur{background:color-mix(in oklab,var(--c) 28%,#0A0F1E);border-color:var(--c);transform:translateY(calc(var(--u)*-6))}
.ngr3c .tbl .lbl{align-self:center;font-size:calc(var(--u)*34);color:var(--mute)}
.ngr3c .rows{display:flex;flex-direction:column;gap:calc(var(--u)*18);margin:calc(var(--u)*40) auto 0;width:calc(var(--u)*1100)}
.ngr3c .frow{display:flex;align-items:center;gap:calc(var(--u)*26);font-size:calc(var(--u)*60);font-weight:800;padding:calc(var(--u)*14) calc(var(--u)*36);border-radius:calc(var(--u)*30);background:color-mix(in oklab,var(--c) 18%,#0A0F1E);border:calc(var(--u)*4) solid color-mix(in oklab,var(--c) 70%,transparent)}
.ngr3c .frow .nm{flex:1;text-align:left}
.ngr3c .frow .p{color:var(--gold);font-size:calc(var(--u)*80);font-variant-numeric:tabular-nums}
.ngr3c .frow.win{box-shadow:0 0 0 calc(var(--u)*6) var(--gold),0 0 calc(var(--u)*60) #F2C14E66}
`;

function ensureStyle() {
  if (typeof document === 'undefined' || document.getElementById('ngr3c-style')) return;
  const st = document.createElement('style'); st.id = 'ngr3c-style'; st.textContent = CSS;
  document.head.appendChild(st);
}

function teamMap(ctx) {
  const m = {};
  for (const t of (ctx && Array.isArray(ctx.teams) ? ctx.teams : [])) m[t.id] = t;
  return m;
}

function wordsHtml(rs, log) {
  return log.map(x => {
    const w = x.i == null ? 'своё слово' : rs.words[x.i].w;
    return `<span class="wd ${x.ok ? 'ok' : 'no'}">${x.ok ? '✓' : '✗'} ${esc(w)}</span>`;
  }).join('');
}

function sceneHTML(rs, ctx) {
  const tm = teamMap(ctx);
  const T = id => tm[id] || { name: '—', color: '#888' };
  const teams = ctx && Array.isArray(ctx.teams) ? ctx.teams : [];
  if (rs.phase === 'intro') {
    return `<div class="h1">Крокодил</div>
<div class="rule">Один игрок показывает слово без слов и звуков — отгадывает только своя команда. ${TURN_MS / 1000} секунд на ход, пропустить можно ${MAX_SKIPS} слова.</div>
<div class="set">Ходов на команду <button data-act="turns" data-d="-1" ${rs.turns <= MIN_TURNS ? 'disabled' : ''}>−</button><span class="n">${rs.turns}</span><button data-act="turns" data-d="1" ${rs.turns >= MAX_TURNS ? 'disabled' : ''}>+</button></div>
${rs.words.length ? '' : '<div class="warn">Нет слов (content/croc.json) — загадывайте свои</div>'}
${teams.length ? `<div class="hint"><kbd>↑</kbd><kbd>↓</kbd> ходы · <kbd>Enter</kbd> угадали · <kbd>X</kbd> пропуск · <kbd>Пробел</kbd> — начать</div>` : '<div class="warn">Нет команд</div>'}`;
  }
  if (rs.phase === 'final') {
    const rows = teams.map(t => ({ t, p: rs.tally[t.id] || 0 })).sort((a, b) => b.p - a.p);
    const top = rows.length ? rows[0].p : 0;
    return `<div class="h1">Итоги</div><div class="rows">${rows.map(r => `<div class="frow${r.p === top && top > 0 ? ' win' : ''}" style="--c:${esc(r.t.color)}"><span class="nm">${r.p === top && top > 0 ? '👑 ' : ''}${esc(r.t.name)}</span><span class="p">${r.p}</span></div>`).join('')}</div>`;
  }
  const team = T(teamOfTurn(rs));
  if (rs.phase === 'ready') {
    return `<div class="who">Показывает команда</div><div class="tn" style="font-size:calc(var(--u)*${tnSize(team.name)})">${esc(team.name)}</div>
<div class="rule" style="font-size:calc(var(--u)*46)">Выходит один игрок. Без слов и звуков — только жесты. Отгадывает своя команда.</div>
<div class="phone">📱 Слово — у ведущего на телефоне</div>
<div class="hint"><kbd>Пробел</kbd> — старт, ${TURN_MS / 1000} секунд</div>`;
  }
  if (rs.phase === 'show') {
    // timer number and ring are kept live by the ticker; html stays stable between ticks
    return `<div class="band"><span class="dot"></span>${esc(team.name)}</div>
<div class="play"><div class="stat"><div class="v" data-got>0</div><div class="l">угадано</div></div>
<div class="ring" data-ring><b data-left>${Math.ceil(TURN_MS / 1000)}</b></div>
<div class="stat"><div class="pips">${'<span class="pip"></span>'.repeat(MAX_SKIPS)}</div><div class="l">пропуски</div></div></div>
<div class="phone${rs.cur == null ? ' out' : ''}">${rs.cur == null ? esc(NO_WORDS) : '📱 Слово у ведущего на телефоне'}</div>`;
  }
  // end of a turn: the words of this turn can be shown now
  const n = gotCount(rs.log);
  const last = rs.ti + 1 >= rs.plan.length;
  const nxt = last ? null : T(rs.plan[rs.ti + 1]);
  return `<div class="big">Время!</div><div class="band" style="margin-top:calc(var(--u)*24)"><span class="dot"></span>${esc(team.name)}</div>
<div class="plus">+${n}</div>
${rs.log.length ? `<div class="words">${wordsHtml(rs, rs.log)}</div>` : ''}
<div class="hint"><kbd>Пробел</kbd> — ${last ? 'итоги' : `ход команды «${esc(nxt.name)}»`}</div>`;
}

function tableHTML(rs, ctx) {
  if (rs.phase === 'intro' || rs.phase === 'final') return '';
  const cur = teamOfTurn(rs);
  return `<span class="lbl">за раунд</span>` + (ctx && Array.isArray(ctx.teams) ? ctx.teams : []).map(t =>
    `<span class="tch${t.id === cur ? ' cur' : ''}" style="--c:${esc(t.color)}"><i></i><span class="tnm">${esc(t.name)}</span><b>${rs.tally[t.id] || 0}</b></span>`).join('');
}

// got count and skip pips change in place, so the scene does not re-enter on every word
function paintStats(m) {
  const rs = m.rs;
  if (rs.phase !== 'show') return;
  const g = m.root.querySelector('[data-got]');
  const s = String(gotCount(rs.log));
  if (g && g.textContent !== s) {
    g.textContent = s;
    g.classList.remove('bump'); void g.offsetWidth; g.classList.add('bump');
  }
  m.root.querySelectorAll('.pip').forEach((p, k) => p.classList.toggle('on', k < MAX_SKIPS - rs.skips));
}

function paintClock(m) {
  const rs = m.rs;
  if (!rs || rs.phase !== 'show') return;
  const ring = m.root.querySelector('[data-ring]');
  const num = m.root.querySelector('[data-left]');
  if (!ring || !num) return;
  const now = m.api && typeof m.api.now === 'function' ? m.api.now() : Date.now();
  const left = Math.max(0, rs.deadline - now);
  const s = String(Math.ceil(left / 1000));
  if (num.textContent !== s) num.textContent = s;
  ring.style.setProperty('--p', (left / TURN_MS).toFixed(4));
  ring.classList.toggle('low', left > 0 && left <= 10000);
}

export function render(el, rs, ctx = {}, api = {}) {
  if (!el || !rs) return;
  ensureStyle();
  let m = el.__ngR3c;
  if (!m || !el.contains(m.root)) {
    el.innerHTML = '';
    const root = document.createElement('div');
    root.className = 'ngr3c';
    root.innerHTML = '<div class="w"><div class="hd"><span class="kick">Крокодил</span><span data-prog></span></div><div class="sc"></div><div class="tbl"></div></div>';
    el.appendChild(root);
    m = el.__ngR3c = { root, prog: root.querySelector('[data-prog]'), sc: root.querySelector('.sc'), tbl: root.querySelector('.tbl'), html: null, tblHtml: null, timer: null };
    root.addEventListener('click', e => {
      const b = e.target.closest('[data-act]');
      if (!b || !m.api || typeof m.api.dispatch !== 'function') return;
      if (b.dataset.act === 'turns') m.api.dispatch({ type: 'r3c/turns', delta: Number(b.dataset.d) });
    });
    const win = root.ownerDocument.defaultView;
    m.timer = win.setInterval(() => {
      if (!root.isConnected) { win.clearInterval(m.timer); return; }
      paintClock(m);
    }, 200);
  }
  m.api = api;
  m.rs = rs;
  const tm = teamMap(ctx);
  const playing = rs.phase === 'ready' || rs.phase === 'show' || rs.phase === 'end';
  const color = playing && tm[teamOfTurn(rs)] ? tm[teamOfTurn(rs)].color : '#F2C14E';
  if (m.root.style.getPropertyValue('--c') !== color) m.root.style.setProperty('--c', color);
  m.root.classList.toggle('tint', playing);

  const prog = playing ? `ход ${rs.ti + 1} из ${rs.plan.length}` : '';
  if (m.prog.textContent !== prog) m.prog.textContent = prog;

  const html = sceneHTML(rs, ctx);
  if (m.html !== html) { m.html = html; m.sc.innerHTML = `<div class="scene">${html}</div>`; }
  const tbl = tableHTML(rs, ctx);
  if (m.tblHtml !== tbl) { m.tblHtml = tbl; m.tbl.innerHTML = tbl; }
  paintStats(m);
  paintClock(m);
}

// final-fix 08.12: team names up to 18 chars — the big «Показывает команда X» shrinks by length
function tnSize(name) { const n = [...String(name || '')].length; return n <= 9 ? 170 : n <= 12 ? 140 : n <= 15 ? 118 : 100; }
