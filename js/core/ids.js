// Random ids and room codes. Works in browsers and in Node (globalThis.crypto).

const ID_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789'; // 32 chars, no 0/o/1/l
const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 chars, no 0/O/1/I

function randomBytes(n) {
  const out = new Uint8Array(n);
  const c = globalThis.crypto;
  if (c && typeof c.getRandomValues === 'function') {
    c.getRandomValues(out);
  } else {
    for (let i = 0; i < n; i++) out[i] = Math.floor(Math.random() * 256);
  }
  return out;
}

// Both alphabets have 32 letters, so `byte & 31` is unbiased.
function fromAlphabet(alphabet, n) {
  const bytes = randomBytes(n);
  let s = '';
  for (let i = 0; i < n; i++) s += alphabet[bytes[i] & 31];
  return s;
}

export function randomId(n = 10) {
  return fromAlphabet(ID_ALPHABET, n);
}

export function roomCode() {
  return fromAlphabet(ROOM_ALPHABET, 6);
}
