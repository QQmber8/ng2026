// Teams without names (presetTeams), captain rename (team/rename) and the r2 -> r5 chain.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialState, reduce, publicView, cleanTeamName, ROUND_CHAIN, TEAM_NAME_MAX } from '../js/core/state.js';
import { presetTeams, TEAM_PRESETS } from '../js/core/teams.js';

const KEY = 'hk3m9q2x7a';

// Minimal round: 'play' -> next -> 'done' (at = now); next on 'done' changes nothing.
function chainRound(id) {
  const calls = { init: 0 };
  return {
    id, title: id, calls,
    init() { calls.init++; return { phase: 'play', at: 0 }; },
    reduce(rs, a, ctx) {
      if (a.type === `${id}/next` && rs.phase === 'play') return { rs: { ...rs, phase: 'done', at: ctx.now }, score: [] };
      if (a.type === `${id}/give`) return { rs, score: [{ team: 't1', pts: 3, note: 'x' }] };
      return { rs, score: [] };
    },
    publicPhone() { return null; },
    publicHost() { return null; },
    render() {},
    done(rs) { return rs.phase === 'done'; },
  };
}

function game(screen = 'lobby', n = 3) {
  const rounds = { r1: chainRound('r1'), r2: chainRound('r2'), r5: chainRound('r5') };
  let now = 10000;
  const ctx = () => ({ now, rounds, content: {} });
  let s = initialState({ room: 'K7QX2P', hostKey: KEY, secret: 'sEcR3tVaLuE9xq' });
  s = reduce(s, { type: 'teams/set', teams: presetTeams(n) }, ctx());
  s = reduce(s, { type: 'screen/go', screen }, ctx());
  const g = {
    rounds,
    get s() { return s; },
    set s(v) { s = v; },
    advance(ms) { now += ms; },
    do(a) { s = reduce(s, a, ctx()); return s; },
    phone(msg) { s = reduce(s, { type: 'phone/in', msg: { mid: 'm' + Math.random(), payload: {}, ...msg } }, ctx()); return s; },
  };
  return g;
}
const names = (s) => s.teams.map((t) => t.name);
const hello = (g, from, team, extra = {}) => g.phone({ from, team, kind: 'hello', ...extra });
const rename = (g, from, team, name) => g.phone({ from, team, kind: 'rename', payload: { name } });

// ---------------------------------------------------------------- team count (no names)
test('presetTeams: 2 / 3 / 4 teams with preset names and colours, no members; clamped to 2..4', () => {
  for (const n of [2, 3, 4]) {
    const t = presetTeams(n);
    assert.equal(t.length, n);
    t.forEach((x, i) => {
      assert.deepEqual(x, { id: `t${i + 1}`, name: TEAM_PRESETS[i].name, color: TEAM_PRESETS[i].color, members: [] });
    });
  }
  assert.equal(presetTeams(1).length, 2);
  assert.equal(presetTeams(9).length, 4);
  assert.equal(presetTeams(undefined).length, 3, 'default 3');
});

test('presetTeams keeps the names of teams that stay (renamed by a captain), drops the rest', () => {
  const prev = presetTeams(4).map((t) => (t.id === 't2' ? { ...t, name: 'Барсы' } : t.id === 't4' ? { ...t, name: 'Ушли' } : t));
  const three = presetTeams(3, prev);
  assert.deepEqual(names({ teams: three }), ['Мандарины', 'Барсы', 'Снежинки']);
  const four = presetTeams(4, three);
  assert.equal(four[3].name, TEAM_PRESETS[3].name, 'a new 4th team gets the preset name again');
});

test('team count via teams/set: the published state has the teams and no people', () => {
  const g = game('teams', 4);
  const v = publicView(g.s, { now: 0, rounds: g.rounds });
  assert.deepEqual(v.teams.map((t) => t.name), ['Мандарины', 'Ёлки', 'Снежинки', 'Звёзды']);
  assert.ok(!JSON.stringify(v).includes('members'));
  g.do({ type: 'teams/set', teams: presetTeams(2, g.s.teams) });
  assert.equal(g.s.teams.length, 2);
});

// ---------------------------------------------------------------- team/rename
test('cleanTeamName: trims, strips control / bidi / zero-width chars, 1..18 code points', () => {
  assert.equal(cleanTeamName('  Барсы  '), 'Барсы');
  assert.equal(cleanTeamName('Ба\u0000р‮сы​\n  2'), 'Барсы 2');
  assert.equal(cleanTeamName('   '), null);
  assert.equal(cleanTeamName(''), null);
  assert.equal(cleanTeamName(42), null);
  assert.equal(cleanTeamName('Ә'.repeat(TEAM_NAME_MAX)), 'Ә'.repeat(18));
  assert.equal(cleanTeamName('Ә'.repeat(TEAM_NAME_MAX + 1)), null);
  assert.equal(cleanTeamName('🎄'.repeat(18)), '🎄'.repeat(18), 'emoji count as one character each');
});

test('captain renames own team from the phone (lobby, setup, teams); not a control action', () => {
  for (const screen of ['lobby', 'setup', 'teams']) {
    const g = game(screen);
    hello(g, 'capA', 't2');
    const ctl = g.s.ctlSeq;
    const seq = g.s.seq;
    rename(g, 'capA', 't2', '  Барсы ');
    assert.deepEqual(names(g.s), ['Мандарины', 'Барсы', 'Снежинки'], screen);
    assert.equal(g.s.seq, seq + 1);
    assert.equal(g.s.ctlSeq, ctl, 'a phone rename must not make a host-remote press stale');
    assert.equal(publicView(g.s, { now: 0, rounds: g.rounds }).teams[1].name, 'Барсы');
  }
});

test('rename only from a captain registered for that team', () => {
  const g = game();
  hello(g, 'capA', 't1');
  const s0 = g.s;
  rename(g, 'capA', 't2', 'Чужие'); // captain of t1 renames t2
  rename(g, 'nobody', 't1', 'Никто'); // never said hello
  hello(g, 'remote', null, { key: KEY }); // host remote (role host, no team)
  const s1 = g.s;
  rename(g, 'remote', 't1', 'Пульт');
  hello(g, 'capB', 't9'); // unknown team -> device without team
  const s2 = g.s;
  rename(g, 'capB', 't9', 'Девять');
  rename(g, 'capB', 't1', 'Тоже нет');
  assert.equal(s0.teams, s1.teams);
  assert.equal(g.s, s2, 'no change at all');
  assert.deepEqual(names(g.s), ['Мандарины', 'Ёлки', 'Снежинки']);
});

test('rename ignored during a round and on the scoreboard; works again in the lobby', () => {
  const g = game();
  hello(g, 'capA', 't1');
  g.do({ type: 'round/start', id: 'r1' });
  let s = g.s;
  rename(g, 'capA', 't1', 'Во время раунда');
  assert.equal(g.s, s);
  g.do({ type: 'team/rename', team: 't1', name: 'Ведущий в раунде' });
  assert.equal(g.s, s, 'host rename is off-round too');
  g.do({ type: 'screen/go', screen: 'scores' });
  s = g.s;
  rename(g, 'capA', 't1', 'Со счёта');
  assert.equal(g.s, s);
  g.do({ type: 'screen/go', screen: 'lobby' });
  rename(g, 'capA', 't1', 'Из лобби');
  assert.equal(g.s.teams[0].name, 'Из лобби');
});

test('rename: no duplicates (case-insensitive), no empty / too long names, same name = no change', () => {
  const g = game();
  hello(g, 'capC', 't3');
  const s = g.s;
  rename(g, 'capC', 't3', 'ёлки'); // = «Ёлки» of t2
  rename(g, 'capC', 't3', 'МАНДАРИНЫ');
  rename(g, 'capC', 't3', '   ');
  rename(g, 'capC', 't3', 'х'.repeat(19));
  rename(g, 'capC', 't3', 'Снежинки'); // its own name
  g.phone({ from: 'capC', team: 't3', kind: 'rename', payload: null });
  assert.equal(g.s, s);
  rename(g, 'capC', 't3', 'снежинки'); // its own name in another case: allowed (a real change)
  assert.equal(g.s.teams[2].name, 'снежинки');
});

test('host renames on the laptop with team/rename (same rules)', () => {
  const g = game('teams');
  g.do({ type: 'team/rename', team: 't1', name: 'Апельсины' });
  assert.equal(g.s.teams[0].name, 'Апельсины');
  const s = g.s;
  g.do({ type: 'team/rename', team: 't2', name: 'апельсины' });
  g.do({ type: 'team/rename', team: 'tX', name: 'Нет такой' });
  assert.equal(g.s, s);
});

// ---------------------------------------------------------------- r2 -> r5 chain
test('ROUND_CHAIN is r0 -> r1, r2 -> r5', () => {
  assert.deepEqual(ROUND_CHAIN, { r0: 'r1', r2: 'r5' });
});

test('chain: next on the finished r2 summary starts r5 (not within 1 s of the summary)', () => {
  const g = game();
  g.do({ type: 'round/start', id: 'r2' });
  g.do({ type: 'r2/next' }); // -> done (summary)
  assert.equal(g.s.rounds.r2.phase, 'done');
  const s = g.s;
  g.advance(400);
  g.do({ type: 'r2/next' }); // double Space on the last reveal: stays on the summary
  assert.equal(g.s, s);
  g.advance(700);
  g.do({ type: 'r2/next' });
  assert.equal(g.s.roundId, 'r5');
  assert.equal(g.s.screen, 'round');
  assert.equal(g.s.rounds.r5.phase, 'play');
  assert.equal(g.rounds.r5.calls.init, 1);
  assert.equal(g.s.ctlSeq, g.s.seq, 'keyboard / remote action');
});

test('chain: r5 already started continues; r5 finished -> lobby; no chain for other rounds', () => {
  const g = game();
  g.do({ type: 'round/start', id: 'r5' }); // «ва-банк отдельно» from the lobby
  g.do({ type: 'r5/give' });
  g.do({ type: 'screen/go', screen: 'lobby' });
  g.do({ type: 'round/start', id: 'r2' });
  g.do({ type: 'r2/next' });
  g.advance(2000);
  g.do({ type: 'r2/next' });
  assert.equal(g.s.roundId, 'r5');
  assert.equal(g.rounds.r5.calls.init, 1, 'not re-initialised');
  assert.equal(g.s.scoreLog.filter((e) => e.src === 'r5').length, 1, 'r5 points kept');
  g.advance(1000); // chain start guard (CHANGES review-fix 1): the first second after the chain ignores keys
  g.do({ type: 'r5/next' }); // r5 done
  g.advance(2000);
  g.do({ type: 'screen/go', screen: 'lobby' });
  g.do({ type: 'round/start', id: 'r2' }); // the r2 summary again
  assert.equal(g.s.screen, 'round');
  assert.equal(g.s.roundId, 'r2');
  // r2 done and r5 done: next -> lobby
  g.do({ type: 'r2/next' });
  assert.equal(g.s.screen, 'lobby');
  // r1 has no chain: next on its finished state goes back to the lobby (flow-A)
  g.do({ type: 'round/start', id: 'r1' });
  g.do({ type: 'r1/next' });
  g.advance(5000);
  g.do({ type: 'r1/next' });
  assert.equal(g.s.screen, 'lobby');
});

test('chain still works after r2 is reset; works from the host remote; not while r2 is still playing', () => {
  const g = game();
  g.do({ type: 'round/start', id: 'r2' });
  g.do({ type: 'r2/next' });
  g.advance(2000);
  g.do({ type: 'round/reset', id: 'r2' }); // replay r2 from the start
  assert.equal(g.s.rounds.r2.phase, 'play');
  g.do({ type: 'r2/next' }); // a normal step of r2 (play -> done), no chain
  assert.equal(g.s.roundId, 'r2');
  g.advance(1500);
  g.phone({ from: 'remote', team: null, kind: 'host', key: KEY, payload: { action: { type: 'r2/next' }, seq: g.s.seq } });
  assert.equal(g.s.roundId, 'r5');
  assert.equal(g.s.screen, 'round');
});
