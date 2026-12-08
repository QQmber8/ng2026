// Round r0 «Разминка капитанов»: never any points, ticks per step, auto-advance after everyone, Space with
// someone missing, 700 ms guard, skip of missing phone views, live mode, step 1 from ctx.devices,
// and the real reducer (phone/in → r0/phone) through js/core/state.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as w from '../js/rounds/r0-warmup.js';
import { initialState, reduce as sreduce, publicView, scores } from '../js/core/state.js';

const TEAMS = [{ id: 't1', name: 'Мандарины', color: '#FF8F00' }, { id: 't2', name: 'Ёлки', color: '#2E9E4F' }, { id: 't3', name: 'Снежинки', color: '#2F80ED' }];
const T0 = 1_000_000;

function game({ content, live = false, teams = TEAMS, devices } = {}) {
  let rs = w.init(content);
  let now = T0;
  const log = [];
  const ctx = () => ({ now, teams, live, ...(devices ? { devices } : {}) });
  const go = (action, dt = 0) => {
    now += dt;
    const r = w.reduce(rs, typeof action === 'string' ? { type: `r0/${action}` } : action, ctx());
    assert.deepEqual(r.score, [], `no points ever (${JSON.stringify(action)})`);
    log.push(...r.score);
    rs = r.rs;
    return r;
  };
  return { go, get rs() { return rs; }, get now() { return now; }, ctx, log, devices };
}
const step = (g) => (w.stepOf(g.rs) ? w.stepOf(g.rs).id : g.rs.phase);
const msg = (team, kind, payload) => ({ type: 'r0/phone', team, kind, payload, at: undefined });
// what a captain phone sends for the step on screen (captain.js KIND / ALIAS)
function press(g, team, value) {
  const qid = w.qidOf(g.rs);
  switch (step(g)) {
    case 'choice': return g.go(msg(team, 'answer', { qid, value: value ?? 0, choice: value ?? 0 }), 100);
    case 'bet': return g.go(msg(team, 'bet', { qid, value: value ?? 2, bet: value ?? 2 }), 100);
    case 'buzz': return g.go(msg(team, 'answer', { qid, value: 1 }), value ?? 100);
    case 'bid': return g.go(msg(team, 'bet', { qid, value: value ?? 3, bet: value ?? 3 }), 100);
    case 'dial': return g.go(msg(team, 'number', { qid, value: value ?? 60 }), 100);
    default: throw new Error(`no phone input on ${step(g)}`);
  }
}

test('init: all six steps with every view, phase step, roundPoints zeros, keys and hints', () => {
  const rs = w.init();
  assert.deepEqual(rs.steps, ['join', 'choice', 'bet', 'buzz', 'bid', 'dial']);
  assert.equal(rs.phase, 'step');
  assert.equal(w.done(rs), false);
  assert.deepEqual(w.roundPoints(rs, { teams: TEAMS }), { t1: 0, t2: 0, t3: 0 });
  assert.deepEqual(w.keyHints(rs), ['Пробел — дальше']);
  assert.equal(w.keys[' '], 'r0/next');
  assert.equal(w.id, 'r0');
  assert.deepEqual(JSON.parse(JSON.stringify(rs)), rs, 'state is plain JSON');
});

test('whole tour with every captain: ticks, no auto-advance (flow-A: Space), done, no points', () => {
  const g = game();
  assert.equal(step(g), 'join');
  g.go('next', 1000);
  for (const sid of ['choice', 'bet', 'buzz', 'bid', 'dial']) {
    assert.equal(step(g), sid);
    const v = w.phoneFor(g.rs, g.ctx(), 't1');
    assert.equal(v.view, sid, `${sid}: phone view type`);
    assert.ok(v.qid && v.qid.startsWith(`${sid}.`));
    press(g, 't1');
    assert.deepEqual(w.answered(g.rs), ['t1'], `${sid}: t1 ticked`);
    press(g, 't2');
    assert.equal(g.rs.doneAt, null, `${sid}: not everyone yet`);
    press(g, 't3');
    assert.ok(g.rs.doneAt != null, `${sid}: everyone done`);
    assert.equal(w.publicHost(g.rs, g.ctx()).all, true);
    assert.ok(w.publicHost(g.rs, g.ctx()).say.length <= 160);
    g.go('tick', 60000);
    assert.equal(step(g), sid, `${sid}: waits for the host`);
    g.go('next', 0);
    assert.notEqual(step(g), sid, `${sid}: Space moves on`);
  }
  assert.equal(g.rs.phase, 'done');
  assert.ok(w.done(g.rs));
  assert.deepEqual(w.keyHints(g.rs), ['Пробел — первый раунд', 'Esc — лобби']);
  g.go('next', 5000);
  assert.equal(g.rs.phase, 'done', 'next on the final screen changes nothing');
  assert.equal(g.log.length, 0);
  assert.deepEqual(w.roundPoints(g.rs, g.ctx()), { t1: 0, t2: 0, t3: 0 });
  assert.equal(w.phoneFor(g.rs, g.ctx(), 't1').view, 'wait');
});

test('Space moves on with a captain missing; 700 ms guard after every step change', () => {
  const g = game();
  g.go('next', 1000);
  assert.equal(step(g), 'choice');
  g.go('next', 300);
  assert.equal(step(g), 'choice', 'double press ignored');
  g.go('next', w.STEP_GUARD_MS - 301);
  assert.equal(step(g), 'choice', 'still inside the guard');
  press(g, 't1');                                   // +100 ms: 799 ms after the step change
  g.go('next', 0);
  assert.equal(step(g), 'bet', 'Space with t2, t3 missing');
  // everyone done does not move the step (flow-A); Space does, then the guard again
  for (const t of ['t1', 't2', 't3']) press(g, t);
  g.go('tick', w.AUTO_MS);
  assert.equal(step(g), 'bet');
  g.go('next', 0);
  assert.equal(step(g), 'buzz');
  g.go('next', 200);
  assert.equal(step(g), 'buzz', 'Space 200 ms after a step is ignored');
});

test('answers: wrong qid, wrong kind, unknown team, bad value and a second answer are ignored; first answer stays', () => {
  const g = game();
  g.go('next', 1000);
  const qid = w.qidOf(g.rs);
  const rs0 = g.rs;
  assert.equal(g.go(msg('t1', 'answer', { qid: 'choice.old', value: 1 })).rs, rs0, 'old qid');
  assert.equal(g.go(msg('t1', 'bet', { qid, value: 1 })).rs, rs0, 'wrong kind');
  assert.equal(g.go(msg('t9', 'answer', { qid, value: 1 })).rs, rs0, 'unknown team');
  assert.equal(g.go(msg('t1', 'answer', { qid, value: 7 })).rs, rs0, 'option out of range');
  g.go(msg('t1', 'answer', { qid, value: 2 }));
  const rs1 = g.rs;
  assert.equal(g.go(msg('t1', 'answer', { qid, value: 0 })).rs, rs1, 'second answer ignored');
  assert.equal(w.phoneFor(g.rs, g.ctx(), 't1').mine, 2);
  assert.equal(w.phoneFor(g.rs, g.ctx(), 't2').mine, null);
  assert.equal(w.publicPhone(g.rs, g.ctx()).mine, null, 'generic view has no team answer');
  // reveal goes to the phones of teams that answered once everyone is in
  press(g, 't2'); press(g, 't3');
  const v = w.phoneFor(g.rs, g.ctx(), 't1');
  assert.equal(v.view, 'result');
  assert.match(v.text, /Белый, конечно/);
});

test('bet 1..3, bid 0 (pass) or 1/2/3/5, dial live drag moves the needle without a tick, «Готово» ticks', () => {
  const g = game();
  g.go('next', 1000); g.go('next', 1000);
  assert.equal(step(g), 'bet');
  let qid = w.qidOf(g.rs);
  assert.deepEqual(w.phoneFor(g.rs, g.ctx(), 't1'), { view: 'bet', qid, min: 1, max: 3, mine: null, topic: 'Тренировка' });
  const rs0 = g.rs;
  assert.equal(g.go(msg('t1', 'bet', { qid, value: 4 })).rs, rs0, 'bet 4 > max');
  g.go(msg('t1', 'bet', { qid, bet: 3 }));                       // alias only
  assert.equal(w.phoneFor(g.rs, g.ctx(), 't1').mine, 3);
  g.go('next', 1000); g.go('next', 1000);
  assert.equal(step(g), 'bid');
  qid = w.qidOf(g.rs);
  const bv = w.phoneFor(g.rs, g.ctx(), 't2');
  assert.deepEqual([bv.view, bv.options, bv.pass], ['bid', [1, 2, 3, 5], true]);
  const rs1 = g.rs;
  assert.equal(g.go(msg('t2', 'bet', { qid, value: 4 })).rs, rs1, 'bid 4 not an option');
  g.go(msg('t2', 'bet', { qid, value: 0, bet: 0 }));
  assert.equal(w.phoneFor(g.rs, g.ctx(), 't2').mine, 0, 'pass is a valid bid');
  assert.deepEqual(w.answered(g.rs), ['t2']);
  g.go('next', 1000);
  assert.equal(step(g), 'dial');
  qid = w.qidOf(g.rs);
  g.go(msg('t3', 'number', { qid, value: 37, live: true }));
  assert.equal(g.rs.needle.t3, 37);
  assert.deepEqual(w.answered(g.rs), [], 'a drag is not «Готово»');
  assert.equal(w.phoneFor(g.rs, g.ctx(), 't3').value, 37);
  g.go(msg('t3', 'number', { qid, value: '81,6' }));
  assert.deepEqual(w.answered(g.rs), ['t3']);
  assert.equal(g.rs.needle.t3, 82);
  const rs2 = g.rs;
  assert.equal(g.go(msg('t3', 'number', { qid, value: 10, live: true })).rs, rs2, 'locked after «Готово»');
  assert.equal(w.phoneFor(g.rs, g.ctx(), 't3').mine, 82);
});

test('buzz: press order with gaps; each phone sees its place', () => {
  const g = game();
  for (let k = 0; k < 3; k++) g.go('next', 1000);
  assert.equal(step(g), 'buzz');
  press(g, 't2', 50);
  press(g, 't3', 400);
  const ord = w.pressOrder(g.rs);
  assert.deepEqual(ord.map((x) => [x.team, x.gap]), [['t2', 0], ['t3', 400]]);
  assert.equal(w.phoneFor(g.rs, g.ctx(), 't2').mine, 1);
  assert.equal(w.phoneFor(g.rs, g.ctx(), 't3').mine, 2);
  assert.equal(w.phoneFor(g.rs, g.ctx(), 't1').mine, null);
  assert.equal(w.phoneFor(g.rs, g.ctx(), 't1').practice, true);
  // the host's receive time (a.at) wins over arrival order
  const qid = w.qidOf(g.rs);
  g.go({ type: 'r0/phone', team: 't1', kind: 'answer', payload: { qid, value: 1 }, at: g.now - 1000 }, 10);
  assert.deepEqual(w.pressOrder(g.rs).map((x) => x.team), ['t1', 't2', 't3']);
});

test('skip of missing phone views: only choice and bet → join, choice, bet, done', () => {
  const g = game({ content: { views: ['choice', 'bet'] } });
  assert.deepEqual(g.rs.steps, ['join', 'choice', 'bet']);
  g.go('next', 1000);
  assert.equal(step(g), 'choice');
  for (const t of ['t1', 't2', 't3']) press(g, t);
  g.go('tick', w.SHOW_MS);
  assert.equal(step(g), 'choice', 'waits for Space');
  g.go('next', 0);
  assert.equal(step(g), 'bet');
  g.go('next', 1000);
  assert.equal(g.rs.phase, 'done');
  assert.deepEqual(w.init({ views: [] }).steps, ['join'], 'no phone views: only the join step');
  // the static list names exactly the views the captain page draws
  assert.deepEqual(w.PHONE_VIEWS, ['choice', 'bet', 'buzz', 'bid', 'dial']);
});

test('step 1 from ctx.devices: captains on air tick, a lost pinging captain does not, all on air → auto-advance', () => {
  const devices = {
    a: { team: 't1', role: 'cap', lastSeen: T0 },
    b: { team: 't2', role: 'cap', lastSeen: T0 - 30000, beat: true },   // lost
    h: { team: null, role: 'host', lastSeen: T0 },
  };
  const g = game({ devices });
  g.go('tick', 250);
  assert.deepEqual(Object.keys(g.rs.got.join || {}), ['t1']);
  assert.equal(g.rs.doneAt, null);
  devices.b.lastSeen = g.now;
  devices.c = { team: 't3', role: 'cap', lastSeen: g.now };
  g.go('tick', 250);
  assert.deepEqual(Object.keys(g.rs.got.join).sort(), ['t1', 't2', 't3']);
  assert.ok(g.rs.doneAt != null);
  g.go('tick', w.AUTO_MS);
  assert.equal(step(g), 'join', 'all on air: lit up, still waits for Space');
  // without ctx.devices step 1 waits for Space
  const g2 = game();
  g2.go('tick', 60000);
  assert.equal(step(g2), 'join');
});

test('live mode: phone input ignored, phones wait, Space walks every step to done, no auto-advance', () => {
  const g = game({ live: true });
  g.go('next', 1000);
  assert.equal(step(g), 'choice');
  const rs0 = g.rs;
  assert.equal(g.go(msg('t1', 'answer', { qid: w.qidOf(g.rs), value: 0 })).rs, rs0);
  assert.equal(w.phoneFor(g.rs, g.ctx(), 't1').view, 'wait');
  g.go('tick', 60000);
  assert.equal(step(g), 'choice');
  for (let k = 0; k < 5; k++) g.go('next', 1000);
  assert.equal(g.rs.phase, 'done');
});

test('publicHost: step info only, JSON-safe, nothing about the snow answer', () => {
  const g = game();
  g.go('next', 1000);
  const h = w.publicHost(g.rs, g.ctx());
  assert.equal(h.round, 'r0');
  assert.equal(h.step, 'choice');
  assert.equal(h.n, 2);
  assert.equal(h.total, 6);
  assert.ok(!JSON.stringify(h).includes('Белый'));
});

test('real reducer: round/start r0, phone/in answers reach the round, scoreLog stays empty, phones see their view', () => {
  let now = T0;
  const rounds = { r0: w };
  const ctx = () => ({ now, rounds, content: {} });
  let s = initialState({ room: 'WARM01', hostKey: 'k', secret: 'x' });
  const d = (a) => { s = sreduce(s, a, ctx()); return s; };
  const phone = (team, kind, payload) => d({ type: 'phone/in', msg: { mid: `${team}${now}${kind}`, from: `dev-${team}`, team, kind, payload } });
  d({ type: 'teams/set', teams: TEAMS.map((t) => ({ ...t, members: [] })) });
  d({ type: 'round/start', id: 'r0' });
  assert.equal(s.roundId, 'r0');
  now += 1000; d({ type: 'r0/next' });
  let rs = s.rounds.r0;
  assert.equal(w.stepOf(rs).id, 'choice');
  let pv = publicView(s, ctx());
  assert.equal(pv.phones.t1.view, 'choice');
  for (const t of ['t1', 't2', 't3']) { now += 100; phone(t, 'answer', { qid: w.qidOf(s.rounds.r0), value: 1, choice: 1 }); }
  pv = publicView(s, ctx());
  assert.deepEqual(pv.answered.sort(), ['t1', 't2', 't3']);
  now += w.SHOW_MS; d({ type: 'r0/tick' });
  assert.equal(w.stepOf(s.rounds.r0).id, 'choice');
  now += 100; d({ type: 'r0/next' });
  assert.equal(w.stepOf(s.rounds.r0).id, 'bet');
  now += 100; phone('t2', 'bet', { qid: w.qidOf(s.rounds.r0), value: 3, bet: 3 });
  now += 1000; d({ type: 'r0/next' });
  now += 100; phone('t1', 'answer', { qid: w.qidOf(s.rounds.r0), value: 1 });
  assert.deepEqual(w.pressOrder(s.rounds.r0).map((x) => x.team), ['t1']);
  for (let k = 0; k < 3; k++) { now += 1000; d({ type: 'r0/next' }); }
  rs = s.rounds.r0;
  assert.equal(rs.phase, 'done');
  assert.deepEqual(s.scoreLog, []);
  assert.deepEqual(scores(s), { t1: 0, t2: 0, t3: 0 });
});
