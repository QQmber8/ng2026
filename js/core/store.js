// localStorage persistence + JSON file export/import. Touches the DOM only when
// a function is called, so the module can be imported in Node.

const KEY_PREFIX = 'ng26.state.';
const KEY_LAST = 'ng26.lastRoom';

function ls() {
  try {
    return globalThis.localStorage || null;
  } catch {
    return null; // storage disabled (privacy mode etc.)
  }
}

export function isState(s) {
  return !!s && typeof s === 'object' && s.v === 1 && typeof s.room === 'string' && s.room.length > 0 &&
    typeof s.seq === 'number' && Array.isArray(s.teams) && Array.isArray(s.scoreLog) &&
    Array.isArray(s.people) && !!s.rounds && typeof s.rounds === 'object';
}

// -> true if written. Never throws (quota / disabled storage just returns false).
export function save(state) {
  const store = ls();
  if (!store || !isState(state)) return false;
  try {
    store.setItem(KEY_PREFIX + state.room, JSON.stringify(state));
    store.setItem(KEY_LAST, state.room);
    return true;
  } catch (e) {
    if (globalThis.console) console.error('[store] save failed:', e);
    return false;
  }
}

// -> State|null. Without a room: the last saved room.
export function load(room) {
  const store = ls();
  if (!store) return null;
  try {
    const r = room || store.getItem(KEY_LAST);
    if (!r) return null;
    const raw = store.getItem(KEY_PREFIX + r);
    if (!raw) return null;
    const s = JSON.parse(raw);
    return isState(s) ? s : null;
  } catch {
    return null;
  }
}

export function exportFile(state) {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  a.href = url;
  a.download = `ng2026-${state.room}-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// file: File/Blob from <input type=file>. Resolves with the State, rejects if invalid.
export async function importFile(file) {
  const text = await file.text();
  let s;
  try {
    s = JSON.parse(text);
  } catch {
    throw new Error('Файл не читается: это не JSON');
  }
  if (!isState(s)) throw new Error('Файл не похож на сохранение игры');
  return s;
}
