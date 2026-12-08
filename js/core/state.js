// Host state and reducer. Pure: no DOM, no timers, never mutates its input.
// Importable in Node (tests) and in the browser.

const SCREENS = ['start', 'setup', 'teams', 'lobby', 'round', 'scores', 'music-check'];
// 'remote/ack': no-op control action. The host shell sends it for host-remote presses it handles
// itself (music/pause, music/replay): it bumps seq/ctlSeq so the remote unlocks and a stale or
// repeated press is dropped by the same ctlSeq rule.
const HOST_GLOBAL_ACTIONS = new Set(['screen/go', 'score/add', 'score/undo', 'live/toggle', 'remote/ack']);
const PHONE_KINDS = new Set(['answer', 'bet', 'order', 'number']);

function finalRevealPending(state) {
  const rs = state.rounds ? state.rounds[state.roundId] : null;
  return state.roundId === 'r5' && state.screen === 'round' && !!rs && rs.phase === 'final' && (rs.shown || 0) < (state.teams || []).length;
}

export function initialState({ room, hostKey }) {
  return {
    v: 1, seq: 0, ctlSeq: 0, room, hostKey,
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
  return { now: ctx && typeof ctx.now === 'number' ? ctx.now : 0, teams: publicTeams(state), live: !!state.live, scores: scores(state) };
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

// Actions that move the game on (keyboard, host remote, menus). Phone answers,
// hellos and timer ticks are not control actions: they must not make a host
// remote press stale (see `ctlSeq` in docs/CONTRACT.md, CHANGES).
function isControl(type) {
  return type !== 'phone/in' && !type.endsWith('/tick') && !type.endsWith('/phone');
}

function hostActionAllowed(type, ctx) {
  if (HOST_GLOBAL_ACTIONS.has(type)) return true;
  const rid = roundIdOf(type);
  if (!rid || !ctx || !ctx.rounds || !ctx.rounds[rid]) return false;
  return !type.endsWith('/phone') && !type.endsWith('/tick');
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

function applyPhoneIn(state, msg, ctx, seq) {
  if (!msg || typeof msg !== 'object' || typeof msg.kind !== 'string') return null;
  const now = ctx && typeof ctx.now === 'number' ? ctx.now : 0;

  if (msg.kind === 'hello') {
    if (typeof msg.from !== 'string' || !msg.from) return null;
    const role = msg.key != null && msg.key === state.hostKey ? 'host' : 'cap';
    const team = hasTeam(state, msg.team) ? msg.team : null;
    return { next: { ...state, devices: { ...state.devices, [msg.from]: { team, role, lastSeen: now } } }, control: false };
  }

  if (msg.kind === 'host') {
    if (msg.key == null || msg.key !== state.hostKey) return null;
    const p = msg.payload;
    const inner = p && p.action;
    if (!inner || typeof inner.type !== 'string' || !hostActionAllowed(inner.type, ctx)) return null;
    // Stale press: the remote saw a state older than the last control action.
    if (typeof p.seq !== 'number' || p.seq < (state.ctlSeq || 0)) return null;
    const r = step(state, inner, ctx, seq);
    return r ? { next: r.next, control: true } : null;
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

// -> {next, control} or null when nothing changes. `seq` is the seq the new state will get.
function step(state, action, ctx, seq) {
  const type = action.type;
  const control = isControl(type);
  let next = null;

  switch (type) {
    case 'screen/go':
      if (SCREENS.includes(action.screen) && action.screen !== state.screen) next = { ...state, screen: action.screen };
      break;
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
      if (rounds[id] === undefined) {
        const rs = safe(() => round.init(ctx.content ? ctx.content[id] : undefined), undefined);
        if (rs === undefined) break;
        rounds = { ...rounds, [id]: rs };
      }
      if (rounds === state.rounds && state.roundId === id && state.screen === 'round') break;
      next = { ...state, rounds, roundId: id, screen: 'round' };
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
      next = { ...state, rounds, scoreLog: state.scoreLog.filter((e) => e.src !== id) };
      break;
    }
    case 'score/add':
      if (hasTeam(state, action.team) && Number.isFinite(action.pts) && action.pts !== 0) {
        const entry = { team: action.team, pts: action.pts, src: 'host', note: action.note == null ? '' : String(action.note), seq };
        next = { ...state, scoreLog: state.scoreLog.concat([entry]) };
      }
      break;
    case 'score/undo':
      if (state.scoreLog.length) next = { ...state, scoreLog: state.scoreLog.slice(0, -1) };
      break;
    case 'live/toggle':
      next = { ...state, live: !state.live };
      break;
    case 'remote/ack':
      next = { ...state };
      break;
    case 'phone/in':
      return applyPhoneIn(state, action.msg, ctx, seq);
    default: {
      const id = roundIdOf(type);
      if (id && id === state.roundId) next = applyRound(state, id, action, ctx, seq);
    }
  }
  return next ? { next, control } : null;
}

export function reduce(state, action, ctx) {
  if (!state || !action || typeof action.type !== 'string') return state;
  const seq = state.seq + 1;
  const r = step(state, action, ctx || {}, seq);
  if (!r) return state;
  return { ...r.next, seq, ctlSeq: r.control ? seq : state.ctlSeq || 0 };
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
    room: state.room,
    screen: state.screen,
    live: !!state.live,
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
