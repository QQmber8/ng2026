// Host state and reducer. Pure: no DOM, no timers, never mutates its input.
// Importable in Node (tests) and in the browser.

const SCREENS = ['start', 'setup', 'teams', 'lobby', 'round', 'scores', 'music-check'];
// 'remote/ack': no-op control action. The host shell sends it for host-remote presses it handles
// itself (music/pause, music/replay): it bumps seq/ctlSeq so the remote unlocks and a stale or
// repeated press is dropped by the same ctlSeq rule.
// 'game/restart-keep-teams': back to the lobby with the same people, teams and phones; all points and
// round states are dropped (rehearsal -> real game).
// 'screen/back': from the scoreboard / music check back to where the host was (state.back), for the keyboard and the
// remote alike. 'game/pause' {on?}: the host's «пауза игры» (P / remote); the current round gets '<rid>/hold' (flow-A).
const HOST_GLOBAL_ACTIONS = new Set(['screen/go', 'screen/back', 'score/add', 'score/undo', 'live/toggle', 'remote/ack', 'game/restart-keep-teams', 'game/pause']);
const OVERLAYS = new Set(['scores', 'music-check']);
const PHONE_KINDS = new Set(['answer', 'bet', 'order', 'number']);

// Team names: a captain may rename the team from the phone, the host on the laptop — only off the
// round (setup / teams / lobby). Names go to every phone and the TV (not personal data).
export const TEAM_NAME_MAX = 18;
const RENAME_SCREENS = new Set(['setup', 'teams', 'lobby']);
// -> cleaned name or null: control / bidi / zero-width chars removed, spaces collapsed, trimmed, 1..18 code points
export function cleanTeamName(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
  const n = Array.from(s).length;
  return n >= 1 && n <= TEAM_NAME_MAX ? s : null;
}

// Round chain (shell level): «next» on a finished round opens the chained round, so r2 «Битва
// поколений» and r5 «Битва поколений · ставки» play as one round for the host. If the chained round is already
// finished, «next» returns to the lobby. Rounds themselves know nothing about it.
export const ROUND_CHAIN = { r0: 'r1', r2: 'r5' };
const CHAIN_GUARD_MS = 1000; // a double Space on the last reveal must not skip the round summary
// … nor the chained round's first screen: for this long after a chain step (state.chainAt) every
// keyboard / remote action of the new round is ignored (r1 intro, r5 rules screen stay on screen).
export const CHAIN_START_GUARD_MS = 1000;
// final-fix2 3: the round command that only lifted the game pause (state.resumeAt) — a second press this soon is the
// same reflex (double Space), not a step
export const RESUME_GUARD_MS = 700;

function finalRevealPending(state) {
  const rs = state.rounds ? state.rounds[state.roundId] : null;
  // «Итоги» (js/host/finale.js, id 'fin'): standings go from the last place up — totals stay hidden until 'done'
  if (state.roundId === 'fin') return state.screen === 'round' && !!rs && rs.phase !== 'done';
  return state.roundId === 'r5' && state.screen === 'round' && !!rs && rs.phase === 'final' && (rs.shown || 0) < (state.teams || []).length;
}

// Manual points (src 'host') given while a round is current (its screen or the scoreboard over it) carry `rid`:
// the round's own summary («Раунд окончен» / «за раунд») adds them (ctx.manual).
export function manualFor(state, id) {
  const out = {};
  if (!id) return out;
  for (const e of state.scoreLog || []) if (e.src === 'host' && e.rid === id) out[e.team] = (out[e.team] || 0) + e.pts;
  return out;
}

// Where «назад» from the scoreboard / music check goes: the saved screen, never a round that does not exist.
export function backTarget(state) {
  let to = state.back;
  if (!to || to === 'start' || OVERLAYS.has(to)) to = state.roundId ? 'round' : ((state.teams || []).length ? 'lobby' : 'setup');
  if (to === 'round' && !(state.roundId && state.rounds && state.rounds[state.roundId] !== undefined)) to = 'lobby';
  return to;
}

// Hold (flow-A): the current round is held while the game is paused (P / remote) or not on the TV (scoreboard, lobby,
// any other screen). The round gets '<rid>/hold' {on} only when that changes (state.held keeps what was sent);
// rounds with timers move their deadlines by the held time, others ignore it.
function syncHold(state, ctx, seq) {
  const id = state.roundId;
  if (!id || !state.rounds || state.rounds[id] === undefined) return state;
  const want = state.screen !== 'round' || !!state.paused;
  const held = state.held || {};
  if (!!held[id] === want) return state;
  const nh = { ...held };
  if (want) nh[id] = true; else delete nh[id];
  const next = { ...state, held: nh };
  return applyRound(next, id, { type: `${id}/hold`, on: want }, ctx, seq) || next;
}

// `secret` (string): kept in the host state only (save file / localStorage), never in publicView/hostView.
// Old saves have no `secret`; they stay valid (the shell adds one on load).
export function initialState({ room, hostKey, secret }) {
  return {
    v: 1, seq: 0, ctlSeq: 0, room, hostKey, secret: typeof secret === 'string' ? secret : null,
    screen: 'start',
    people: [],
    teams: [],
    scoreLog: [],
    roundId: null,
    rounds: {},
    live: false,
    devices: {},
  };
}

// A buggy round module must not take the whole party down: errors are logged
// and the action is ignored (state unchanged).
function safe(fn, fallback) {
  try {
    return fn();
  } catch (e) {
    if (globalThis.console) console.error('[state] round module error:', e);
    return fallback;
  }
}

function clone(v) {
  if (v === undefined) return undefined;
  return typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v));
}

function publicTeams(state) {
  return (state.teams || []).map((t) => ({ id: t.id, name: t.name, color: t.color }));
}

function roundCtx(state, ctx) {
  return { now: ctx && typeof ctx.now === 'number' ? ctx.now : 0, teams: publicTeams(state), live: !!state.live, scores: scores(state), devices: state.devices, manual: manualFor(state, state.roundId), paused: !!state.paused };
}

// Exported so the host shell builds the same ctx for round.render (r5 needs total scores).
export function roundContext(state, ctx) {
  return roundCtx(state, ctx);
}

function hasTeam(state, team) {
  return typeof team === 'string' && (state.teams || []).some((t) => t.id === team);
}

function roundIdOf(type) {
  const i = type.indexOf('/');
  return i > 0 ? type.slice(0, i) : null;
}

// Actions the host screen sends by itself (timer ticks, player reports «failed» / «stopped») and
// phone input: never control actions, never accepted from the host remote.
const AUTO_SUFFIXES = ['/tick', '/clock', '/phone', '/failed', '/stopped', '/hold']; // '/hold': sent by the reducer itself (flow-A), never by the remote // '/clock': alias of the r1 / r2 playback tick
const isAuto = (type) => AUTO_SUFFIXES.some((x) => type.endsWith(x));

// Actions that move the game on (keyboard, host remote, menus). Phone answers,
// hellos and timer ticks are not control actions: they must not make a host
// remote press stale (see `ctlSeq` in docs/CONTRACT.md, CHANGES).
function isControl(type) {
  return type !== 'phone/in' && !isAuto(type);
}

// A non-control action (phone, timer, player report) that moves the active round to another phase
// or item still bumps ctlSeq: a remote press made on the old screen is then stale (CHANGES review-fix 2).
const STEP_FIELDS = ['phase', 'i', 'k', 'b', 'si', 'ki', 'wi', 'tbi'];
function roundMoved(prev, next) {
  const id = next.roundId;
  if (!id || prev.roundId !== id || !prev.rounds || !next.rounds) return false;
  const a = prev.rounds[id];
  const b = next.rounds[id];
  if (!a || !b || a === b || typeof a !== 'object' || typeof b !== 'object') return false;
  return STEP_FIELDS.some((f) => a[f] !== b[f]);
}

function hostActionAllowed(type, ctx) {
  if (HOST_GLOBAL_ACTIONS.has(type)) return true;
  const rid = roundIdOf(type);
  if (!rid || !ctx || !ctx.rounds || !ctx.rounds[rid]) return false;
  return !isAuto(type);
}

// A host-remote round action counts only while that round is on the TV (not over the scoreboard or
// the lobby, where the host cannot see what it does).
function remoteActionLive(state, type) {
  if (HOST_GLOBAL_ACTIONS.has(type)) return true;
  return state.screen === 'round' && !!state.roundId && roundIdOf(type) === state.roundId;
}

function applyRound(state, id, action, ctx, seq) {
  const round = ctx && ctx.rounds ? ctx.rounds[id] : undefined;
  const rs = state.rounds ? state.rounds[id] : undefined;
  if (!round || rs === undefined) return null;
  // Round gets a copy: even a round that mutates its input cannot corrupt history.
  const res = safe(() => round.reduce(clone(rs), action, roundCtx(state, ctx)), null);
  if (!res || typeof res !== 'object') return null;
  const nrs = res.rs === undefined ? rs : res.rs;
  const score = (Array.isArray(res.score) ? res.score : []).filter(
    (e) => e && hasTeam(state, e.team) && Number.isFinite(e.pts) && e.pts !== 0,
  );
  if (score.length === 0 && JSON.stringify(nrs) === JSON.stringify(rs)) return null;
  const next = { ...state, rounds: { ...state.rounds, [id]: nrs } };
  if (score.length) {
    next.scoreLog = state.scoreLog.concat(
      score.map((e) => ({ team: e.team, pts: e.pts, src: id, note: e.note == null ? '' : String(e.note), seq })),
    );
  }
  return next;
}

// The action of a host-remote press that counts: the host key, an action the remote may send, and fresh — a stale
// press (or the same press delivered twice: the remote saw a state older than the last control action) is null.
function hostPress(state, msg, ctx) {
  if (!msg || msg.key == null || msg.key !== state.hostKey) return null;
  const p = msg.payload;
  const inner = p && p.action;
  if (!inner || typeof inner.type !== 'string' || !hostActionAllowed(inner.type, ctx)) return null;
  if (!Number.isFinite(p.seq) || p.seq < (state.ctlSeq || 0)) return null;
  return inner;
}

function applyPhoneIn(state, msg, ctx, seq) {
  if (!msg || typeof msg !== 'object' || typeof msg.kind !== 'string') return null;
  const now = ctx && typeof ctx.now === 'number' ? ctx.now : 0;

  // 'ping' = a cheap periodic hello (every ~10 s): same upsert; `beat:true` marks a device that pings,
  // so the lobby may grey it out when it goes quiet (a device that never pinged stays "on line").
  if (msg.kind === 'hello' || msg.kind === 'ping') {
    if (typeof msg.from !== 'string' || !msg.from) return null;
    const role = msg.key != null && msg.key === state.hostKey ? 'host' : 'cap';
    const team = hasTeam(state, msg.team) ? msg.team : null;
    const prev = state.devices ? state.devices[msg.from] : null;
    const dev = { team, role, lastSeen: now };
    if (msg.kind === 'ping' || (prev && prev.beat)) dev.beat = true;
    return { next: { ...state, devices: { ...state.devices, [msg.from]: dev } }, control: false };
  }

  if (msg.kind === 'host') {
    const inner = hostPress(state, msg, ctx);
    if (!inner) return null;
    const r = remoteActionLive(state, inner.type) ? step(state, inner, ctx, seq) : null;
    // A fresh press that changed nothing (round debounce, wrong phase, round not on screen) is still
    // acknowledged: seq and ctlSeq go up, so the remote unlocks at once and a repeat of it is stale.
    return r ? { next: r.next, control: true } : { next: { ...state }, control: true };
  }

  // Captain renames the team: only from a phone registered (hello/ping) as a captain of that team.
  if (msg.kind === 'rename') {
    const dev = typeof msg.from === 'string' && state.devices ? state.devices[msg.from] : null;
    if (!dev || dev.role !== 'cap' || !hasTeam(state, msg.team) || dev.team !== msg.team) return null;
    const p = msg.payload;
    const next = renameTeam(state, msg.team, p && p.name);
    return next ? { next, control: false } : null;
  }

  if (PHONE_KINDS.has(msg.kind)) {
    const id = state.roundId;
    if (!id || !hasTeam(state, msg.team)) return null;
    const action = { type: `${id}/phone`, team: msg.team, kind: msg.kind, payload: msg.payload === undefined ? null : msg.payload, at: now };
    const next = applyRound(state, id, action, ctx, seq);
    return next ? { next, control: false } : null;
  }
  return null;
}

// -> new state or null (bad / duplicate / same name, or a round is on).
function renameTeam(state, team, raw) {
  if (!RENAME_SCREENS.has(state.screen) || !hasTeam(state, team)) return null;
  const name = cleanTeamName(raw);
  if (!name) return null;
  const low = name.toLowerCase();
  if ((state.teams || []).some((t) => t.id !== team && String(t.name).toLowerCase() === low)) return null;
  if (state.teams.find((t) => t.id === team).name === name) return null;
  return { ...state, teams: state.teams.map((t) => (t.id === team ? { ...t, name } : t)) };
}

function roundDone(round, rs) {
  return !!round && rs !== undefined && safe(() => typeof round.done === 'function' && !!round.done(rs), false);
}

// «next» on a finished round with a chain (ROUND_CHAIN) -> start the chained round, or the lobby
// when that one is finished too. null when the chain does not apply.
function chainStep(state, id, ctx, seq) {
  const to = ROUND_CHAIN[id];
  const rounds = ctx && ctx.rounds ? ctx.rounds : {};
  const rs = state.rounds ? state.rounds[id] : undefined;
  if (state.screen !== 'round' || !roundDone(rounds[id], rs)) return null;
  const now = ctx && typeof ctx.now === 'number' ? ctx.now : 0;
  if (rs && Number.isFinite(rs.at) && now - rs.at < CHAIN_GUARD_MS) return null;
  // no chain (flow-A): «next» on a finished round's summary goes back to the lobby
  if (!to || !rounds[to] || roundDone(rounds[to], state.rounds[to])) return { ...state, screen: 'lobby' };
  const r = step(state, { type: 'round/start', id: to }, ctx, seq);
  return r ? { ...r.next, chainAt: now } : null;
}

// Within CHAIN_START_GUARD_MS of a chain step: a keyboard / remote action of the chained round.
function chainGuarded(state, id, type, ctx) {
  if (!Number.isFinite(state.chainAt) || isAuto(type)) return false;
  if (!Object.values(ROUND_CHAIN).includes(id)) return false;
  const now = ctx && typeof ctx.now === 'number' ? ctx.now : 0;
  return now - state.chainAt >= 0 && now - state.chainAt < CHAIN_START_GUARD_MS;
}

// Within RESUME_GUARD_MS of a round command that only lifted the pause: the next keyboard / remote round command.
function resumeGuarded(state, type, ctx) {
  if (!Number.isFinite(state.resumeAt) || isAuto(type) || type.endsWith('/bed')) return false;
  const now = ctx && typeof ctx.now === 'number' ? ctx.now : 0;
  return now - state.resumeAt >= 0 && now - state.resumeAt < RESUME_GUARD_MS;
}

// -> {next, control} or null when nothing changes. `seq` is the seq the new state will get.
function step(state, action, ctx, seq) {
  const type = action.type;
  const control = isControl(type);
  let next = null;

  switch (type) {
    case 'screen/go':
      if (SCREENS.includes(action.screen) && action.screen !== state.screen) {
        next = { ...state, screen: action.screen };
        // remember where the scoreboard / music check was opened from (keyboard or remote alike)
        if (OVERLAYS.has(action.screen) && !OVERLAYS.has(state.screen)) next.back = state.screen;
      }
      break;
    case 'screen/back':
      if (OVERLAYS.has(state.screen)) {
        const to = backTarget(state);
        if (to !== state.screen) next = { ...state, screen: to };
      }
      break;
    case 'game/pause': {
      // on only while a round is on the TV or under the scoreboard; off any time
      const on = action.on == null ? !state.paused : !!action.on;
      const can = !!state.roundId && state.rounds && state.rounds[state.roundId] !== undefined && (state.screen === 'round' || (state.screen === 'scores' && state.back === 'round'));
      if (on && can && !state.paused) next = { ...state, paused: true };
      // final-fix3: unpausing on the round screen arms the same 0.7 s guard as a round press (a double tap on the
      // remote's «▶ Продолжить игру», which turns into «Дальше ▶» in place, must not step the round)
      else if (!on && state.paused) next = state.screen === 'round' ? { ...state, paused: false, resumeAt: ctx && typeof ctx.now === 'number' ? ctx.now : 0 } : { ...state, paused: false };
      break;
    }
    case 'people/set':
      if (Array.isArray(action.people)) next = { ...state, people: action.people.map((p) => ({ ...p })) };
      break;
    case 'teams/set':
      if (Array.isArray(action.teams)) {
        next = { ...state, teams: action.teams.map((t) => ({ ...t, members: Array.isArray(t.members) ? t.members.slice() : [] })) };
      }
      break;
    case 'round/start': {
      const id = action.id;
      const round = ctx && ctx.rounds ? ctx.rounds[id] : undefined;
      if (!round) break;
      let rounds = state.rounds;
      let held = state.held;
      // a round with `freshOnOpen` («Итоги») starts over whenever it is opened from elsewhere (final-fix2 1): the
      // standings of an earlier reveal must not come back after the scores changed
      const reopen = rounds[id] !== undefined && round.freshOnOpen === true && !(state.roundId === id && state.screen === 'round');
      if (rounds[id] === undefined || reopen) {
        const rs = safe(() => round.init(ctx.content ? ctx.content[id] : undefined), undefined);
        if (rs === undefined) break;
        rounds = { ...rounds, [id]: rs };
        if (held && held[id]) { held = { ...held }; delete held[id]; } // a fresh round state was never held
      }
      if (rounds === state.rounds && state.roundId === id && state.screen === 'round') break;
      next = { ...state, rounds, roundId: id, screen: 'round' };
      if (held !== state.held) next.held = held;
      if (state.roundId !== id) next.paused = false; // another round: the pause belonged to the old one
      break;
    }
    case 'round/reset': {
      // Drops the round's state and the points that round gave; manual points stay.
      const id = action.id;
      const round = ctx && ctx.rounds ? ctx.rounds[id] : undefined;
      if (!round) break;
      const rounds = { ...state.rounds };
      delete rounds[id];
      if (state.roundId === id) {
        const rs = safe(() => round.init(ctx.content ? ctx.content[id] : undefined), undefined);
        if (rs !== undefined) rounds[id] = rs;
      }
      // manual points stay in the game total; they no longer count into the new run's «за раунд»
      const log = state.scoreLog.filter((e) => e.src !== id).map((e) => (e.rid === id ? (({ rid, ...rest }) => rest)(e) : e));
      next = { ...state, rounds, scoreLog: log };
      if (state.held && state.held[id]) { next.held = { ...state.held }; delete next.held[id]; }
      if (state.roundId === id) next.paused = false;
      break;
    }
    case 'score/add':
      if (hasTeam(state, action.team) && Number.isFinite(action.pts) && action.pts !== 0) {
        const entry = { team: action.team, pts: action.pts, src: 'host', note: action.note == null ? '' : String(action.note), seq };
        // only over the round: the scoreboard opened from the lobby belongs to no round (review-fix2 3)
        if (state.roundId && (state.screen === 'round' || (state.screen === 'scores' && state.back === 'round'))) entry.rid = state.roundId;
        next = { ...state, scoreLog: state.scoreLog.concat([entry]) };
      }
      break;
    case 'score/undo': {
      // Only manual points (src 'host'). Round points are taken back by the round itself (its own undo
      // or toggle keys) or by round/reset, so the two undos can never remove the same entry and a
      // round's own totals always match the game total.
      let i = state.scoreLog.length - 1;
      while (i >= 0 && state.scoreLog[i].src !== 'host') i--;
      if (i >= 0) next = { ...state, scoreLog: state.scoreLog.slice(0, i).concat(state.scoreLog.slice(i + 1)) };
      break;
    }
    case 'game/restart-keep-teams':
      // Rehearsal -> real game: same room, keys, people, teams and phones; points and rounds from zero.
      if (state.scoreLog.length || Object.keys(state.rounds || {}).length || state.roundId != null || state.live || state.screen !== 'lobby' || state.paused) {
        next = { ...state, scoreLog: [], rounds: {}, roundId: null, live: false, screen: 'lobby', paused: false, held: {} };
      }
      break;
    case 'live/toggle':
      next = { ...state, live: !state.live };
      break;
    case 'remote/ack':
      next = { ...state };
      break;
    case 'team/rename':
      next = renameTeam(state, action.team, action.name);
      break;
    case 'phone/in':
      return applyPhoneIn(state, action.msg, ctx, seq);
    default: {
      const id = roundIdOf(type);
      if (id && id === state.roundId) {
        if (chainGuarded(state, id, type, ctx) || resumeGuarded(state, type, ctx)) break;
        next = applyRound(state, id, action, ctx, seq);
        if (!next && type === `${id}/next`) next = chainStep(state, id, ctx, seq);
      }
    }
  }
  return next ? { next, control } : null;
}

export function reduce(state, action, ctx) {
  if (!state || !action || typeof action.type !== 'string') return state;
  const seq = state.seq + 1;
  const c = ctx || {};
  // final-fix2 3: while paused, the first round command (Space / Enter / N / digits…, the remote's «Дальше» or any of
  // its round buttons) ONLY lifts the pause — a reflex Space must not close an open question or reveal a playing song
  if (state.paused && isRoundCommand(state, action)) {
    if (action.type === 'phone/in' && !hostPress(state, action.msg, c)) return state;
    const now = typeof c.now === 'number' ? c.now : 0;
    const next = syncHold({ ...state, paused: false, resumeAt: now }, c, seq);
    return { ...next, seq, ctlSeq: seq };
  }
  const r = step(state, action, c, seq);
  if (!r) return state;
  let next = r.next;
  // the pause ends when the round leaves the TV for anything but the scoreboard (lobby, setup…)
  if (next.paused && !(next.screen === 'round' || next.screen === 'scores')) next = { ...next, paused: false };
  next = syncHold(next, c, seq);
  const bump = r.control || roundMoved(state, next);
  return { ...next, seq, ctlSeq: bump ? seq : state.ctlSeq || 0 };
}

// keyboard / remote action of the round on screen (not a tick, phone input, player report or the shell's hold;
// not B '<rid>/bed' either: the background music toggle is no game step, review-fix2 6)
function isRoundCommand(state, action) {
  let t = action.type;
  if (t === 'phone/in') {
    const m = action.msg;
    if (!m || m.kind !== 'host' || !m.payload || !m.payload.action || typeof m.payload.action.type !== 'string') return false;
    t = m.payload.action.type;
  }
  return state.screen === 'round' && !!state.roundId && roundIdOf(t) === state.roundId && !isAuto(t) && !t.endsWith('/hold') && !t.endsWith('/bed');
}

export function scores(state) {
  const out = {};
  for (const t of state.teams || []) out[t.id] = 0;
  for (const e of state.scoreLog || []) out[e.team] = (out[e.team] || 0) + e.pts;
  return out;
}

function activeRound(state, ctx) {
  const id = state.roundId;
  const round = id && ctx && ctx.rounds ? ctx.rounds[id] : undefined;
  const rs = id && state.rounds ? state.rounds[id] : undefined;
  return round && rs !== undefined ? { id, round, rs } : null;
}

export function hostView(state, ctx) {
  const a = activeRound(state, ctx);
  if (!a || typeof a.round.publicHost !== 'function') return null;
  const v = safe(() => a.round.publicHost(a.rs, roundCtx(state, ctx)), null);
  return v == null ? null : v;
}

export function publicView(state, ctx) {
  const a = activeRound(state, ctx);
  let phone = null;
  let phones = null;
  let answered = [];
  if (a && (state.screen === 'round' || state.screen === 'scores')) {
    const rctx = roundCtx(state, ctx);
    phone = safe(() => a.round.publicPhone(a.rs, rctx), null) || null;
    if (typeof a.round.phoneFor === 'function') {
      phones = {};
      for (const t of state.teams || []) {
        const v = safe(() => a.round.phoneFor(a.rs, rctx, t.id), null);
        if (v) phones[t.id] = v;
      }
    }
    let list = null;
    if (typeof a.round.answered === 'function') list = safe(() => a.round.answered(a.rs, rctx), null);
    else if (phone && Array.isArray(phone.answered)) list = phone.answered;
    answered = Array.isArray(list) ? list.filter((t) => typeof t === 'string') : [];
  }
  return {
    seq: state.seq,
    // seq of the last control action: the host remote knows its press was handled (or overtaken) when
    // ctlSeq > the seq it pressed on; phone hellos, pings and answers do not raise it
    ctlSeq: state.ctlSeq || 0,
    room: state.room,
    screen: state.screen,
    live: !!state.live,
    paused: !!state.paused, // flow-A: «пауза игры» (P / remote)
    back: OVERLAYS.has(state.screen) ? backTarget(state) : null, // where «назад» from the scoreboard goes
    teams: publicTeams(state),
    scores: scores(state),
    // r5 standings are revealed from the last place up: phones must not show totals before the TV does
    scoresHidden: finalRevealPending(state),
    roundId: state.roundId || null,
    roundTitle: a ? (a.round.title == null ? null : a.round.title) : null,
    phone,
    phones,
    answered,
    hostRemote: hostView(state, ctx),
  };
}
