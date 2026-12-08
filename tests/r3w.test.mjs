// Round r3w «Длина волны»: content, zones, sides, practice not counted, target hidden, guard, phases to the end,
// live mode, and the real reducer (phone 'number' drag / lock, 'answer' side) through js/core/state.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as w from '../js/rounds/r3w-wave.js';
import { initialState, reduce as sreduce, publicView, scores } from '../js/core/state.js';

const content = JSON.parse(readFileSync(new URL('../content/wave.json', import.meta.url), 'utf8'));
const TEAMS = [{ id: 't1', name: 'Мандарины', color: '#FF8F00' }, { id: 't2', name: 'Ёлки', color: '#2E9E4F' }, { id: 't3', name: 'Снежинки', color: '#2F80ED' }];
const T0 = 1_000_000;

function game({ c = content, live = false, teams = TEAMS, seed = 7 } = {}) {
  let rs = w.init(c, seed);
  let now = T0;
  const log = [];
  const ctx = () => ({ now, teams, live });
  const go = (action, dt = 0) => {
    now += dt;
    const r = w.reduce(rs, typeof action === 'string' ? { type: `r3w/${action}` } : action, ctx());
    log.push(...r.score);
    rs = r.rs;
    return r;
  };
  const sum = () => { const s = {}; for (const e of log) s[e.team] = (s[e.team] || 0) + e.pts; return s; };
  return { go, get rs() { return rs; }, get now() { return now; }, ctx, log, sum, setLive(v) { live = v; } };
}
const drag = (team, qid, value) => ({ type: 'r3w/phone', team, kind: 'number', payload: { qid, value, live: true } });
const lockMsg = (team, qid, value) => ({ type: 'r3w/phone', team, kind: 'number', payload: { qid, value } });
const side = (team, qid, value) => ({ type: 'r3w/phone', team, kind: 'answer', payload: { qid, value, choice: value } });

// Play one turn in phone mode: needle at `needle`, others answer `answers` ({team: 0|1}); returns the score events.
function playTurn(g, needle, answers) {
  g.go('next', 1000);                                   // clue -> dial
  assert.equal(g.rs.phase, 'dial');
  const t = w.turnOf(g.rs);
  g.go(lockMsg(t.team, w.qidOf(g.rs), needle), 300);
  assert.equal(g.rs.phase, 'guess');
  const before = g.log.length;
  for (const [team, v] of Object.entries(answers)) g.go(side(team, w.sideQid(g.rs), v), 200);
  if (g.rs.phase === 'guess') g.go('next', 1000);        // not everyone answered: host opens the sector
  assert.equal(g.rs.phase, 'reveal');
  return g.log.slice(before);
}

// ---------------------------------------------------------------- content

test('content: 24 valid spectrums, practice «Маленькое ↔ Большое» with clue «кот»', () => {
  const rs = w.init(content, 1);
  assert.equal(rs.bad, 0);
  assert.equal(rs.specs.length, 24);
  assert.equal(new Set(rs.specs.map((s) => s.id)).size, 24);
  for (const s of rs.specs) {
    assert.ok(s.left.length <= w.MAX_LABEL && s.right.length <= w.MAX_LABEL, s.id);
    assert.notEqual(s.left, s.right);
  }
  assert.deepEqual(rs.practice, { left: 'Маленькое', right: 'Большое', clue: 'кот', target: 22 });
  assert.ok(!rs.specs.some((s) => s.left === 'Маленькое'), 'practice spectrum is not repeated in the game');
  const all = JSON.stringify(content).toLowerCase();
  for (const bad of ['водк', 'пив', 'вино', 'похуд', 'толст', 'вес ', 'бог', 'церк', 'мечет', 'полит', 'выбор']) assert.ok(!all.includes(bad), bad);
});

test('init: seeded order and targets 10–90, reload-safe (same seed = same game), other seed = other order', () => {
  const a = w.init(content, 123);
  const b = w.init(content, 123);
  const c = w.init(content, 124);
  assert.deepEqual(a.deck, b.deck);
  assert.deepEqual(a.targets, b.targets);
  assert.notDeepEqual(a.deck, c.deck);
  assert.equal(new Set(a.deck).size, 24);
  for (const t of a.targets) assert.ok(Number.isInteger(t) && t >= w.TARGET_MIN && t <= w.TARGET_MAX, String(t));
  const r1 = w.init(content);
  const r2 = w.init(content);
  assert.ok(Number.isInteger(r1.seed) && r1.seed >= 0);
  assert.deepEqual(JSON.parse(JSON.stringify(a)), a, 'state is plain JSON (saved and reloaded as is)');
});

test('init: bad spectrums skipped and counted; no spectrums -> empty; bad practice -> default', () => {
  const rs = w.init({ practice: { left: 'a', right: 'a', clue: '', target: 5 }, spectrums: [{ id: 'x', left: 'Тихо', right: 'Громко' }, { id: 'x', left: 'A', right: 'B' }, { left: '', right: 'B' }, null, { left: 'A'.repeat(41), right: 'B' }] }, 1);
  assert.equal(rs.specs.length, 1);
  assert.equal(rs.bad, 4);
  assert.equal(rs.practice.clue, 'кот');
  const e = w.init({ spectrums: [] }, 1);
  assert.equal(e.phase, 'empty');
  assert.ok(w.done(e));
  assert.equal(w.init(null, 1).phase, 'empty');
});

// ---------------------------------------------------------------- scoring

test('zones: |needle − target| <= 3 -> 4, <= 9 -> 3, <= 15 -> 2, else 0 (both sides)', () => {
  const cases = [[0, 4], [3, 4], [4, 3], [9, 3], [10, 2], [15, 2], [16, 0], [60, 0]];
  for (const [d, p] of cases) {
    assert.equal(w.zonePoints(50 + d, 50), p, `+${d}`);
    assert.equal(w.zonePoints(50 - d, 50), p, `-${d}`);
  }
});

test('side: sector left of the needle = 0 (A ▲), right = 1 (B ◆), needle exactly on the centre = nobody', () => {
  assert.equal(w.sideOf(60, 40), w.LEFT);
  assert.equal(w.sideOf(20, 40), w.RIGHT);
  assert.equal(w.sideOf(40, 40), null);
});

// ---------------------------------------------------------------- flow

test('practice turn: full mechanics, team 1 plays, nothing counted', () => {
  const g = game();
  g.go('next');
  assert.equal(g.rs.phase, 'clue');
  assert.equal(g.rs.k, -1);
  assert.deepEqual(g.rs.plan, ['t1', 't2', 't3', 't1', 't2', 't3']);
  const t = w.turnOf(g.rs);
  assert.equal(t.practice, true);
  assert.equal(t.team, 't1');
  assert.equal(t.target, 22);
  const ev = playTurn(g, 22, { t2: w.LEFT, t3: w.RIGHT });
  assert.deepEqual(ev, []);
  assert.deepEqual(g.log, []);
  assert.equal(g.rs.res.zone, 4);
  assert.deepEqual(g.rs.pts, {});
  assert.equal(w.phoneFor(g.rs, g.ctx(), 't1').text, 'Пробный ход: было бы +4 — не в счёт');
  assert.equal(w.publicHost(g.rs, g.ctx()).marks.length, 0);
});

test('phases to the end: 6 turns (2 per team), zone points and side points, done, roundPoints = log', () => {
  const g = game();
  g.go('next');
  playTurn(g, 50, {});
  const expect = {};
  const seen = [];
  for (let k = 0; k < 6; k++) {
    g.go('next', 1000);                                         // reveal -> clue of turn k
    assert.equal(g.rs.phase, 'clue');
    assert.equal(g.rs.k, k);
    const t = w.turnOf(g.rs);
    assert.equal(t.team, TEAMS[k % 3].id);
    seen.push(t.id);
    const needle = [t.target, t.target + 5, t.target - 12, t.target + 30, t.target - 3, t.target + 9][k];
    const n = Math.max(0, Math.min(100, needle));
    const right = w.sideOf(n, t.target);
    const oth = TEAMS.map((x) => x.id).filter((x) => x !== t.team);
    const ans = { [oth[0]]: right ?? w.LEFT, [oth[1]]: right === w.LEFT ? w.RIGHT : w.LEFT };
    const ev = playTurn(g, needle, ans);
    const zone = w.zonePoints(n, t.target);
    const want = [];
    if (zone) want.push({ team: t.team, pts: zone });
    if (right != null && ans[oth[0]] === right) want.push({ team: oth[0], pts: 1 });
    if (right != null && ans[oth[1]] === right) want.push({ team: oth[1], pts: 1 });
    assert.deepEqual(ev.map((e) => ({ team: e.team, pts: e.pts })), want, `turn ${k}`);
    for (const e of want) expect[e.team] = (expect[e.team] || 0) + e.pts;
  }
  assert.equal(new Set(seen).size, 6, 'six different spectrums');
  g.go('next', 1000);
  assert.equal(g.rs.phase, 'done');
  assert.ok(w.done(g.rs));
  assert.deepEqual(g.sum(), expect);
  assert.deepEqual(w.roundPoints(g.rs), expect);
  assert.deepEqual(w.roundPoints(g.rs, { srcScores: { r3w: { t1: 1 } } }), { t1: 1 });
  assert.equal(g.go('next', 5000).rs, g.rs, 'done: next is a no-op');
});

test('timers: clue -> dial after 40 s, dial locks where the needle is after 45 s, guess reveals after 10 s', () => {
  const g = game();
  g.go('next');
  g.go('tick', w.CLUE_MS - 1);
  assert.equal(g.rs.phase, 'clue');
  g.go('tick', 1);
  assert.equal(g.rs.phase, 'dial');
  const t = w.turnOf(g.rs);
  g.go(drag(t.team, w.qidOf(g.rs), 37), 100);
  assert.equal(g.rs.needle, 37);
  g.go('tick', w.DIAL_MS);
  assert.equal(g.rs.phase, 'guess');
  assert.equal(g.rs.needle, 37);
  g.go(side('t2', w.sideQid(g.rs), w.LEFT), 100);
  g.go('tick', w.GUESS_MS - 200);
  assert.equal(g.rs.phase, 'guess');
  g.go('tick', 200);
  assert.equal(g.rs.phase, 'reveal');
  assert.equal(g.rs.res.needle, 37);
});

test('guard: a second next within 700 ms is ignored (also right after a timer or phone lock moved the phase)', () => {
  const g = game();
  g.go('next');
  assert.equal(g.go('next', 300).rs.phase, 'clue');
  g.go('next', 400);
  assert.equal(g.rs.phase, 'dial');
  const t = w.turnOf(g.rs);
  g.go(lockMsg(t.team, w.qidOf(g.rs), 40), 100);
  assert.equal(g.rs.phase, 'guess');
  assert.equal(g.go('next', 699).rs.phase, 'guess', 'Space right after the phone lock does not skip the guess');
  assert.equal(g.go('next', 1).rs.phase, 'reveal');
  const r = g.go('next', 100);
  assert.equal(r.rs.phase, 'reveal');
  g.go('next', 600);
  assert.equal(g.rs.phase, 'clue');
  g.go('tick', w.CLUE_MS);
  assert.equal(g.rs.phase, 'dial');
  assert.equal(g.go('next', 200).rs.phase, 'dial', 'Space right after the clue timer does not lock the dial');
});

test('phone input rules: only the active team drags/locks with the current qid; sides: others only, first answer counts', () => {
  const g = game();
  g.go('next');
  g.go('next', 1000);
  const q = w.qidOf(g.rs);
  assert.equal(g.go(drag('t2', q, 10)).rs.needle, 50, 'other team cannot drag');
  assert.equal(g.go(drag('t1', 'old', 10)).rs.needle, 50, 'old qid ignored');
  assert.equal(g.go(drag('t1', q, 'abc')).rs.needle, 50, 'not a number');
  assert.equal(g.go(drag('t1', q, 140)).rs.needle, 100, 'clamped');
  assert.equal(g.go(drag('t1', q, '33,4')).rs.needle, 33);
  assert.equal(g.go(side('t2', w.sideQid(g.rs), 0)).rs.phase, 'dial', 'side answer during dial ignored');
  g.go(lockMsg('t1', q, 33), 100);
  assert.equal(g.rs.phase, 'guess');
  assert.equal(g.go(drag('t1', q, 80)).rs.needle, 33, 'drag after the lock ignored');
  const sq = w.sideQid(g.rs);
  assert.deepEqual(g.go(side('t1', sq, 0)).rs.sides, {}, 'active team does not guess');
  assert.deepEqual(g.go(side('t2', sq, 5)).rs.sides, {}, 'bad value');
  assert.deepEqual(g.go(side('t9', sq, 0)).rs.sides, {}, 'unknown team');
  g.go(side('t2', sq, 1));
  assert.deepEqual(w.answered(g.rs), ['t2']);
  g.go(side('t2', sq, 0));
  assert.deepEqual(g.rs.sides, { t2: 1 }, 'first answer counts');
  g.go(side('t3', sq, 0));
  assert.equal(g.rs.phase, 'reveal', 'all others answered -> reveal');
});

test('needle exactly on the target centre: 4 points, nobody gets the side point', () => {
  const g = game();
  g.go('next');
  playTurn(g, 50, {});
  g.go('next', 1000);
  const t = w.turnOf(g.rs);
  const ev = playTurn(g, t.target, { t2: 0, t3: 1 });
  assert.deepEqual(ev.map((e) => [e.team, e.pts]), [['t1', 4]]);
  assert.equal(w.phoneFor(g.rs, g.ctx(), 't2').text, 'Стрелка ровно в центре — очко за сторону никому');
});

test('one team only: lock goes straight to the reveal', () => {
  const g = game({ teams: [TEAMS[0]] });
  g.go('next');
  g.go('next', 1000);
  g.go('next', 1000);
  assert.equal(g.rs.phase, 'reveal');
});

test('no teams: intro stays (next ignored)', () => {
  const g = game({ teams: [] });
  assert.equal(g.go('next').rs.phase, 'intro');
});

// ---------------------------------------------------------------- live mode

test('live mode: ← → move the needle (only on the dial), Space locks, no guess timer, 1–4 cycle sides, Space reveals', () => {
  const g = game({ live: true });
  g.go('next');
  assert.equal(g.go('right').rs.needle, 50, 'arrows only on the dial');
  g.go('next', 1000);
  g.go('right');
  g.go('right');
  g.go('left');
  assert.equal(g.rs.needle, 50 + w.KEY_STEP);
  for (let i = 0; i < 30; i++) g.go('left');
  assert.equal(g.rs.needle, 0);
  g.go({ type: 'r3w/move', d: 10 });
  assert.equal(g.rs.needle, 10);
  assert.equal(w.phoneFor(g.rs, g.ctx(), 't1').view, 'wait', 'no dial on the phone in live mode');
  g.go('next', 1000);
  assert.equal(g.rs.phase, 'guess');
  assert.equal(g.rs.mode, 'live');
  assert.equal(g.rs.deadline, 0);
  g.go('tick', 60000);
  assert.equal(g.rs.phase, 'guess', 'live: no guess timer');
  assert.equal(w.phoneFor(g.rs, g.ctx(), 't2').view, 'wait');
  g.go(side('t2', w.sideQid(g.rs), 0));
  assert.deepEqual(g.rs.sides, {}, 'live: phone sides ignored');
  g.go('side1');
  assert.deepEqual(g.rs.sides, {}, 'active team has no side');
  g.go('side2');
  assert.deepEqual(g.rs.sides, { t2: 0 });
  g.go('side2');
  assert.deepEqual(g.rs.sides, { t2: 1 });
  g.go('side2');
  assert.deepEqual(g.rs.sides, {});
  g.go('side3');
  g.go('side3');
  g.go({ type: 'r3w/side', team: 't2', value: 1 });
  assert.deepEqual(g.rs.sides, { t3: 1, t2: 1 });
  g.go('next', 1000);
  assert.equal(g.rs.phase, 'reveal');
  assert.equal(g.rs.res.side, w.RIGHT, 'practice target 22 is right of 10');
});

test('digits in phone mode: host can set the side of a team without a phone; phone answer after it is ignored', () => {
  const g = game();
  g.go('next');
  g.go('next', 1000);
  g.go('next', 1000);
  g.go('side3');
  g.go(side('t3', w.sideQid(g.rs), 1));
  assert.deepEqual(g.rs.sides, { t3: 0 });
  assert.equal(g.rs.phase, 'guess', 'host keys do not trigger the early reveal');
});

// ---------------------------------------------------------------- secrecy

test('target hidden: never in the TV view / TV markup or any captain view before the reveal; remote only in clue/dial', () => {
  const g = game();
  g.go('next');
  for (let turn = 0; turn < 3; turn++) {
    if (turn) g.go('next', 1000);
    const t = w.turnOf(g.rs);
    const target = t.target;
    const check = (phase) => {
      assert.equal(g.rs.phase, phase);
      const ctx = g.ctx();
      const tv = w.tvView(g.rs, ctx);
      assert.equal(tv.res, null, `${phase}: tvView.res`);
      assert.ok(!('target' in tv), `${phase}: tvView has no target`);
      const html = w.tvHtml(g.rs, ctx, g.now);
      assert.ok(!html.includes('w-wedge') && !html.includes('w-zn'), `${phase}: no sector on the TV`);
      for (const team of [null, 't1', 't2', 't3']) {
        const v = w.phoneFor(g.rs, ctx, team);
        assert.ok(!JSON.stringify(v).includes('target'), `${phase}/${team}: phone view`);
        if (v.text) assert.ok(!v.text.includes(String(target)), `${phase}/${team}: text`);
      }
      const h = w.publicHost(g.rs, ctx);
      if (phase === 'guess') assert.equal(h.target, null, 'guess: the remote no longer carries the target');
      else assert.equal(h.target, target, `${phase}: remote shows the target to the explainer`);
    };
    check('clue');
    g.go('next', 1000);
    check('dial');
    g.go('next', 1000);
    check('guess');
    g.go('next', 1000);
    assert.equal(g.rs.phase, 'reveal');
    assert.equal(w.tvView(g.rs, g.ctx()).res.target, target);
    assert.ok(w.tvHtml(g.rs, g.ctx(), g.now).includes('w-wedge'), 'reveal: sector drawn');
    assert.equal(w.publicHost(g.rs, g.ctx()).target, target);
  }
});

test('views: dial view for the active captain only, choice with 2 options for the others, results per team', () => {
  const g = game();
  g.go('next');
  assert.equal(w.phoneFor(g.rs, g.ctx(), 't1').view, 'wait');
  g.go('next', 1000);
  const v = w.phoneFor(g.rs, g.ctx(), 't1');
  assert.equal(v.view, 'dial');
  assert.equal(v.qid, w.qidOf(g.rs));
  assert.equal(v.left, 'Маленькое');
  assert.equal(v.right, 'Большое');
  assert.equal(v.value, 50);
  assert.equal(v.mine, null);
  assert.equal(v.msLeft, w.DIAL_MS);
  assert.equal(w.phoneFor(g.rs, g.ctx(), 't2').view, 'wait');
  g.go('next', 1000);
  const c = w.phoneFor(g.rs, g.ctx(), 't2');
  assert.deepEqual({ ...c, msLeft: 0 }, { view: 'choice', qid: w.sideQid(g.rs), n: 2, msLeft: 0, mine: null, labels: ['Левее', 'Правее'], hint: 'Сектор левее или правее стрелки?' });
  g.go(side('t2', w.sideQid(g.rs), 1));
  assert.equal(w.phoneFor(g.rs, g.ctx(), 't2').mine, 1);
  assert.equal(w.publicPhone(g.rs, g.ctx()).view, 'choice');
  const h = w.publicHost(g.rs, g.ctx());
  assert.equal(h.view, 'wave');
  assert.deepEqual(h.answered, ['t2']);
  assert.deepEqual(w.keyHints(g.rs), ['1–4 — команда: левее / правее', 'Пробел — открыть сектор']);
});

// ---------------------------------------------------------------- real reducer

test('through js/core/state.js: phone drag (number, live) and lock, side answers, score log src r3w, phones per team', () => {
  let now = T0;
  const ctx = () => ({ now: (now += 1000), rounds: { r3w: w }, content: { r3w: content } });
  let s = initialState({ room: 'WAVE01', hostKey: 'k', secret: 'x' });
  const d = (a) => { s = sreduce(s, a, ctx()); return s; };
  const phone = (team, kind, payload) => d({ type: 'phone/in', msg: { mid: `${team}${now}${kind}`, from: `dev-${team}`, team, kind, payload } });
  d({ type: 'teams/set', teams: TEAMS.map((t) => ({ ...t, members: [] })) });
  d({ type: 'round/start', id: 'r3w' });
  assert.equal(s.rounds.r3w.phase, 'intro');
  d({ type: 'r3w/next' });                         // practice
  d({ type: 'r3w/next' });                         // dial
  const q = w.qidOf(s.rounds.r3w);
  const pv = publicView(s, ctx());
  assert.equal(pv.phones.t1.view, 'dial');
  assert.ok(!JSON.stringify(pv.phones).includes('"target"'));
  phone('t1', 'number', { qid: q, value: 61, live: true });
  assert.equal(s.rounds.r3w.needle, 61);
  phone('t1', 'number', { qid: q, value: 22 });
  assert.equal(s.rounds.r3w.phase, 'guess');
  const sq = w.sideQid(s.rounds.r3w);
  phone('t2', 'answer', { qid: sq, value: 0, choice: 0 });
  assert.deepEqual(publicView(s, ctx()).answered, ['t2']);
  phone('t3', 'answer', { qid: sq, value: 1, choice: 1 });
  assert.equal(s.rounds.r3w.phase, 'reveal');
  assert.equal(s.scoreLog.length, 0, 'practice: nothing in the score log');
  d({ type: 'r3w/next' });                         // turn 1 clue
  d({ type: 'r3w/next' });                         // dial
  const rs = s.rounds.r3w;
  const t = w.turnOf(rs);
  phone(t.team, 'number', { qid: w.qidOf(rs), value: t.target });
  for (const x of ['t2', 't3']) phone(x, 'answer', { qid: w.sideQid(s.rounds.r3w), value: 0, choice: 0 });
  assert.equal(s.rounds.r3w.phase, 'reveal');
  assert.deepEqual(s.scoreLog.map((e) => [e.team, e.pts, e.src]), [[t.team, 4, 'r3w']]);
  assert.deepEqual(scores(s), { t1: 4, t2: 0, t3: 0 });
});
