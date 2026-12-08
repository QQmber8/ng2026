import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TEAM_PRESETS, suggestTeamCount, balanceTeams } from '../js/core/teams.js';
import { randomId, roomCode } from '../js/core/ids.js';

const GENS = ['old', 'adult', 'young', 'kid'];

function makePeople(counts) {
  const people = [];
  for (const [gen, k] of Object.entries(counts)) for (let i = 0; i < k; i++) people.push({ name: `${gen}${i}`, gen });
  return people;
}

test('presets and suggested team count', () => {
  assert.deepEqual(TEAM_PRESETS, [
    { name: 'Мандарины', color: '#FF8F00' }, { name: 'Ёлки', color: '#2E9E4F' },
    { name: 'Снежинки', color: '#2F80ED' }, { name: 'Звёзды', color: '#9B51E0' },
  ]);
  assert.equal(suggestTeamCount(9), 3);
  assert.equal(suggestTeamCount(16), 3);
  assert.equal(suggestTeamCount(17), 4);
  assert.equal(suggestTeamCount(25), 4);
});

test('balanceTeams: everyone once, sizes differ <= 1, each generation spread', () => {
  const cases = [
    { old: 4, adult: 6, young: 5, kid: 3 },
    { old: 2, adult: 3, young: 7, kid: 1 },
    { old: 5, adult: 0, young: 0, kid: 9 },
    { old: 1, adult: 1, young: 1, kid: 1 },
    { old: 3, adult: 8, young: 6, kid: 6 },
  ];
  for (const counts of cases) {
    const people = makePeople(counts);
    for (const n of [2, 3, 4]) {
      for (const seed of [1, 2, 3, 'abc', 'ng2026']) {
        const teams = balanceTeams(people, n, seed);
        assert.equal(teams.length, n);
        const all = teams.flat().sort((a, b) => a - b);
        assert.deepEqual(all, people.map((_, i) => i), 'every person exactly once');
        const sizes = teams.map((t) => t.length);
        assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1, `sizes ${sizes}`);
        for (const g of GENS) {
          const per = teams.map((t) => t.filter((i) => people[i].gen === g).length);
          assert.ok(Math.max(...per) - Math.min(...per) <= 1, `gen ${g} spread ${per} (n=${n}, seed=${seed})`);
        }
      }
    }
  }
});

test('balanceTeams is deterministic for a seed and varies with the seed', () => {
  const people = makePeople({ old: 4, adult: 6, young: 5, kid: 3 });
  assert.deepEqual(balanceTeams(people, 3, 42), balanceTeams(people, 3, 42));
  assert.deepEqual(balanceTeams(people, 4, 'x'), balanceTeams(people, 4, 'x'));
  const variants = new Set([1, 2, 3, 4, 5, 6].map((sd) => JSON.stringify(balanceTeams(people, 3, sd))));
  assert.ok(variants.size > 1, 'different seeds give different splits');
});

test('balanceTeams tolerates unknown generations and tiny groups', () => {
  const people = [{ name: 'a', gen: 'old' }, { name: 'b' }, { name: 'c', gen: '??' }];
  const teams = balanceTeams(people, 4, 7);
  assert.equal(teams.length, 4);
  assert.deepEqual(teams.flat().sort(), [0, 1, 2]);
  assert.deepEqual(balanceTeams([], 3, 1), [[], [], []]);
});

test('roomCode: 6 chars from the safe alphabet; randomId length', () => {
  for (let i = 0; i < 2000; i++) assert.match(roomCode(), /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
  assert.equal(randomId(10).length, 10);
  assert.match(randomId(16), /^[a-z0-9]{16}$/);
  const many = new Set(Array.from({ length: 1000 }, () => randomId(10)));
  assert.equal(many.size, 1000);
});
