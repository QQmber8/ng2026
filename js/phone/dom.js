// Small helpers shared by the captain screen and the host remote.

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Team colours come over the network: only plain hex colours reach the CSS.
export function safeColor(c, fallback = '#F2C14E') {
  return /^#[0-9a-fA-F]{3,8}$/.test(String(c || '')) ? c : fallback;
}

// Option colours and shapes: the same on the TV and on the phones (docs/CONTRACT.md, PhoneView).
export const OPTS = [
  { l: 'A', color: '#E21B3C', shape: '▲' },
  { l: 'B', color: '#1368CE', shape: '◆' },
  { l: 'C', color: '#D89E00', shape: '●' },
  { l: 'D', color: '#26890C', shape: '■' },
];

// localStorage can be disabled (private mode, quota): never throw.
export function lsGet(key) {
  try {
    return globalThis.localStorage ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}
export function lsSet(key, value) {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* storage off: the page still works, it just forgets after a reload */
  }
}
export function lsJson(key, fallback) {
  try {
    const v = JSON.parse(lsGet(key));
    return v == null ? fallback : v;
  } catch {
    return fallback;
  }
}

// Set innerHTML only when it really changed: keeps taps, focus and typed text alive
// between the frequent state updates.
export function put(el, html) {
  if (el && el.__html !== html) {
    el.__html = html;
    el.innerHTML = html;
    return true;
  }
  return false;
}

export function teamById(state, id) {
  return state && Array.isArray(state.teams) ? state.teams.find((t) => t.id === id) || null : null;
}
