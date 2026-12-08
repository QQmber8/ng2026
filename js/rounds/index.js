// Round registry (SHELL). Order = order in the lobby menu.
// Each module is loaded on its own: a round file that fails to load (syntax error, missing file)
// is reported in ROUND_ERRORS and left out, the shell and the other rounds keep working.
const FILES = [
  ['r0', './r0-warmup.js', 'Разминка'],          // captains' warm-up, no points
  ['r1', './r1-music2.js', 'Угадай мелодию'],  // v2 08.12 (old: ./r1-melody.js)
  ['r2', './r2-quiz.js', 'Битва поколений'],
  ['r3c', './r3-croc.js', 'Крокодил'],          // round 3 candidate A — hidden from the lobby since flow-A (screens.js SHOW_CROC)
  ['r3t', './r3-tableau.js', 'Живая картина'],  // round 3 candidate B
  ['r3k', './r3k-kino.js', 'Кино и мемы'],      // round 3 candidate C
  ['r3w', './r3w-wave.js', 'Длина волны'],      // round 3 candidate D
  ['r4', './r4-bat.js', 'Только неправильные ответы'],
  ['r5', './r5-final.js', 'Ставки'],
  ['fin', '../host/finale.js', 'Итоги'],        // flow-A 08.12: final standings, its own lobby card (no points)
];

const loaded = await Promise.all(FILES.map(async ([id, path, title]) => {
  try {
    const m = await import(path);
    if (m.id !== id || typeof m.init !== 'function' || typeof m.reduce !== 'function' || typeof m.render !== 'function') {
      throw new Error(`module ${path} does not match the round interface`);
    }
    return { id, mod: m };
  } catch (e) {
    if (globalThis.console) console.error(`[rounds] ${id} failed to load:`, e);
    return { id, title, error: String((e && e.message) || e) };
  }
}));

export const ROUNDS = loaded.filter((x) => x.mod).map((x) => x.mod);
export const ROUND_MAP = Object.fromEntries(ROUNDS.map((r) => [r.id, r]));
// [{id, title, error}] for rounds that did not load; the lobby shows them greyed out.
export const ROUND_ERRORS = loaded.filter((x) => !x.mod).map(({ id, title, error }) => ({ id, title, error }));
