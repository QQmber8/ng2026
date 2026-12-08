// Team presets and balancing. Pure, no DOM.

export const TEAM_PRESETS = [
  { name: 'Мандарины', color: '#FF8F00' },
  { name: 'Ёлки', color: '#2E9E4F' },
  { name: 'Снежинки', color: '#2F80ED' },
  { name: 'Звёзды', color: '#9B51E0' },
];

const GEN_ORDER = ['old', 'adult', 'young', 'kid'];

// Quick setup without names: n teams (2..4) with the preset names and colours, no members.
// A team that stays (same id t1..tn) keeps its name — a captain may have renamed it already.
// A new team never repeats a name in use (case-insensitive): a captain may have taken a preset name.
export function presetTeams(n, prev = []) {
  const count = Math.max(2, Math.min(TEAM_PRESETS.length, Math.floor(Number(n) || 3)));
  const kept = Array.from({ length: count }, (_, i) => {
    const old = (prev || []).find((t) => t && t.id === `t${i + 1}`);
    return old && old.name ? String(old.name) : null;
  });
  const taken = new Set(kept.filter(Boolean).map((s) => s.toLowerCase()));
  return kept.map((name, i) => {
    let nm = name;
    if (!nm) {
      const free = TEAM_PRESETS.slice(i).concat(TEAM_PRESETS.slice(0, i)).find((p) => !taken.has(p.name.toLowerCase()));
      nm = free ? free.name : TEAM_PRESETS[i].name;
      taken.add(nm.toLowerCase());
    }
    return { id: `t${i + 1}`, name: nm, color: TEAM_PRESETS[i].color, members: [] };
  });
}

export function suggestTeamCount(nPeople) {
  return nPeople <= 16 ? 3 : 4;
}

// mulberry32 over a 32-bit hash of the seed (number or string).
function rng(seed) {
  let h = 2166136261 >>> 0;
  const s = String(seed ?? 0);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  let a = h;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(arr, next) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// -> n arrays of person indexes. People are grouped by generation (old, adult,
// young, kid, then anything else), each group is shuffled by the seed and dealt
// round-robin with one pointer that continues across groups: team sizes differ
// by at most 1 and every generation is spread as evenly as possible.
export function balanceTeams(people, n, seed) {
  const count = Math.max(1, Math.floor(Number(n) || 1));
  const next = rng(seed);
  const groups = new Map();
  for (const g of GEN_ORDER) groups.set(g, []);
  (people || []).forEach((p, i) => {
    const g = p && GEN_ORDER.includes(p.gen) ? p.gen : 'other';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(i);
  });
  const teams = Array.from({ length: count }, () => []);
  let ptr = Math.floor(next() * count);
  for (const idxs of groups.values()) {
    for (const i of shuffle(idxs, next)) {
      teams[ptr].push(i);
      ptr = (ptr + 1) % count;
    }
  }
  return teams;
}
