// Multi-broker MQTT link between the host screen and the phones.
// Browser: uses global `mqtt` from vendor/mqtt.min.js. Node (tests, sim): pass
// `mqttLib` (the `mqtt` npm module). Every broker is used at once; receivers
// dedupe by `mid` (phone -> host) and by `boot` + `seq` (host -> phones).
//
// Signing (CONTRACT, CHANGES 08.12 fix-A2): every message carries
// `sig` = HMAC-SHA256(secret, canonical(message without sig)), base64url. The secret
// is made by the host per game and reaches phones only inside the QR link (#k=…),
// never over the network. Messages with a missing or wrong `sig` are dropped and
// counted in status().dropped. Needs WebCrypto (crypto.subtle: https or localhost).
import { randomId } from './ids.js';

export const BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
];

const MID_KEEP = 1000;
const PUB_MIN_MS = 150; // host: coalesce state publishes
const PUB_MAX_MS = 5000; // host: republish at least this often
export const RESEND_MS = 1500; // phone: resend unacknowledged action
export const RESEND_MAX = 12; // total sends per action: 12 x 1.5 s ~ 17 s covers a host reload / short sleep
const RESEND_GIVEUP_MS = 30000;

function report(where, e) {
  if (globalThis.console) console.error(`[net] ${where}:`, e);
}

// ---------- signing helpers (exported for the host shell, the remote, tests and tools) ----------
const enc = new TextEncoder();
function b64url(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function hasCrypto() {
  return !!(globalThis.crypto && globalThis.crypto.subtle && typeof globalThis.crypto.subtle.importKey === 'function');
}
// 16 random bytes, base64url (22 chars)
export function makeSecret() {
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  return b64url(b);
}
// JSON with object keys sorted at every level: both ends get the same string even if
// JSON.parse reordered keys (integer-like keys come first) — the text that is signed.
export function canonical(x) {
  if (x === null || typeof x !== 'object') {
    const t = JSON.stringify(x);
    return t === undefined ? 'null' : t;
  }
  if (typeof x.toJSON === 'function') return canonical(x.toJSON());
  if (Array.isArray(x)) return `[${x.map((v) => (v === undefined || typeof v === 'function' ? 'null' : canonical(v))).join(',')}]`;
  const keys = Object.keys(x).filter((k) => x[k] !== undefined && typeof x[k] !== 'function').sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(x[k])}`).join(',')}}`;
}
const keyCache = new Map();
function hmacKey(keyStr) {
  let p = keyCache.get(keyStr);
  if (!p) {
    p = globalThis.crypto.subtle.importKey('raw', enc.encode(keyStr), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    keyCache.set(keyStr, p);
  }
  return p;
}
// HMAC-SHA256(key, data), both strings (UTF-8) -> base64url
export async function hmac(keyStr, data) {
  const k = await hmacKey(String(keyStr));
  return b64url(new Uint8Array(await globalThis.crypto.subtle.sign('HMAC', k, enc.encode(String(data)))));
}
// Host-remote proof: the remote never sends hostKey, only hk = hostProof(...).
// Press: seq = payload.seq, action = payload.action. Hello: seq = 'hello', action = null.
export function hostProof(hostKey, mid, seq, action) {
  return hmac(hostKey, `${mid}|${seq}|${canonical(action === undefined ? null : action)}`);
}
// Host side, for every incoming message: a plaintext `key` from the network is never
// trusted; with a valid `hk` the message gets `key: hostKey` (what the reducer checks).
// -> message to hand on, or null (a host press without a valid proof is dropped;
// a hello with a bad proof stays an ordinary captain hello).
export async function verifyIn(msg, hostKey) {
  if (!msg || typeof msg !== 'object') return null;
  const { key: _key, hk, ...m } = msg;
  const isHost = m.kind === 'host';
  if (!isHost && !(m.kind === 'hello' && hk != null)) return m;
  let ok = false;
  if (typeof hk === 'string' && typeof hostKey === 'string' && hostKey && typeof m.mid === 'string') {
    const p = m.payload && typeof m.payload === 'object' ? m.payload : {};
    try {
      ok = (await hostProof(hostKey, m.mid, isHost ? p.seq : 'hello', isHost ? p.action : null)) === hk;
    } catch (e) {
      report('hostProof', e);
    }
  }
  if (ok) return { ...m, key: hostKey };
  return isHost ? null : m;
}
async function signStr(secret, obj) {
  const body = { ...obj };
  delete body.sig;
  body.sig = await hmac(secret, canonical(body));
  return JSON.stringify(body);
}
async function verified(secret, obj) {
  if (typeof obj.sig !== 'string') return false;
  const { sig, ...body } = obj;
  return (await hmac(secret, canonical(body))) === sig;
}

// onBeat() (phone): every correctly signed state message, also the host's 5 s republish
// of an already seen state — proof that the host is alive.
export function createLink({ room, role, deviceId, secret, onState, onIn, onStatus, onBeat, brokers = BROKERS, mqttLib } = {}) {
  const lib = mqttLib || globalThis.mqtt;
  if (!lib || typeof lib.connect !== 'function') throw new Error('mqtt library not loaded (vendor/mqtt.min.js)');
  if (!room) throw new Error('createLink: room is required');
  if (!secret || typeof secret !== 'string') throw new Error('createLink: secret is required');
  if (!hasCrypto()) throw new Error('WebCrypto (crypto.subtle) is not available: open the page over https or localhost');
  const isHost = role === 'host';
  const tState = `ngg26/${room}/state`;
  const tIn = `ngg26/${room}/in`;
  const subTopic = isHost ? tIn : tState;
  const decoder = new TextDecoder();
  let closed = false;

  // --- callbacks never break the mqtt client's event handling
  const call = (fn, arg, where) => {
    if (typeof fn !== 'function') return;
    try {
      fn(arg);
    } catch (e) {
      report(where, e);
    }
  };

  // --- status
  let lastConnected = -1;
  const upCount = () => clients.reduce((n, x) => n + (x.up ? 1 : 0), 0);
  function emitStatus() {
    if (closed) return;
    const n = upCount();
    if (n !== lastConnected) {
      lastConnected = n;
      call(onStatus, { connected: n, total: clients.length }, 'onStatus');
    }
  }

  // --- dedupe by mid (host side)
  const seenSet = new Set();
  const seenQueue = [];
  function seenBefore(mid) {
    if (seenSet.has(mid)) return true;
    seenSet.add(mid);
    seenQueue.push(mid);
    if (seenQueue.length > MID_KEEP) seenSet.delete(seenQueue.shift());
    return false;
  }

  // --- latest state (phone side). A host page that (re)starts a game stamps its states
  // with a newer `boot`, so a reloaded save / imported copy with a lower seq still wins;
  // states of an older boot (an old tab still running) are dropped.
  let lastSeq = -1;
  let lastBoot = -1;
  let lastRoom = null;
  let lastState = null;
  const bootOf = (o) => (typeof o.boot === 'number' && Number.isFinite(o.boot) ? o.boot : 0);
  const isNewer = (o) => o.room !== lastRoom || bootOf(o) > lastBoot || (bootOf(o) === lastBoot && o.seq > lastSeq);

  let dropped = 0; // unsigned / wrongly signed messages
  async function handle(topic, payload) {
    if (closed) return;
    let obj;
    try {
      obj = JSON.parse(typeof payload === 'string' ? payload : decoder.decode(payload));
    } catch {
      return;
    }
    if (!obj || typeof obj !== 'object') return;
    if (isHost ? topic !== tIn || typeof obj.mid !== 'string' || typeof obj.kind !== 'string' : topic !== tState || typeof obj.seq !== 'number') return;
    let ok = false;
    try {
      ok = await verified(secret, obj);
    } catch (e) {
      report('verify', e);
    }
    if (closed) return;
    if (!ok) {
      dropped++;
      return;
    }
    delete obj.sig;
    if (isHost) {
      if (seenBefore(obj.mid)) return;
      call(onIn, obj, 'onIn');
    } else {
      call(onBeat, obj, 'onBeat');
      if (!isNewer(obj)) return;
      lastRoom = obj.room;
      lastBoot = bootOf(obj);
      lastSeq = obj.seq;
      lastState = obj;
      checkPending();
      call(onState, obj, 'onState');
    }
  }

  function publishAll(topic, str, retain) {
    let n = 0;
    for (const x of clients) {
      if (!x.up) continue;
      try {
        x.c.publish(topic, str, { qos: 0, retain });
        n++;
      } catch (e) {
        report(`publish ${x.url}`, e);
      }
    }
    return n;
  }

  // --- host: state publishing
  let latestStr = null;
  let lastPubAt = 0;
  let pubTimer = null;
  let beatTimer = null;
  function flushState() {
    if (closed || latestStr == null) return;
    if (pubTimer) {
      clearTimeout(pubTimer);
      pubTimer = null;
    }
    lastPubAt = Date.now();
    publishAll(tState, latestStr, true);
    if (beatTimer) clearTimeout(beatTimer);
    beatTimer = setTimeout(flushState, PUB_MAX_MS);
  }
  let pubGen = 0;
  let pubDone = 0;
  function publishState(obj) {
    if (closed) return;
    const gen = ++pubGen;
    signStr(secret, obj).then(
      (str) => {
        if (closed || gen < pubDone) return; // a newer state is already signed
        pubDone = gen;
        latestStr = str;
        const wait = PUB_MIN_MS - (Date.now() - lastPubAt);
        if (wait <= 0) flushState();
        else if (!pubTimer) pubTimer = setTimeout(flushState, wait);
      },
      (e) => report('sign state', e),
    );
  }

  // --- phone: send with optional resend until acknowledged
  const pending = new Map(); // mid -> {str (null while signing), sends, isAcked, started}
  let resendTimer = null;
  function acked(p) {
    if (!lastState) return false;
    try {
      return !!p.isAcked(lastState);
    } catch (e) {
      report('isAcked', e);
      return false;
    }
  }
  function checkPending() {
    for (const [mid, p] of pending) if (acked(p)) pending.delete(mid);
    if (!pending.size && resendTimer) {
      clearInterval(resendTimer);
      resendTimer = null;
    }
  }
  function resendTick() {
    const now = Date.now();
    for (const [mid, p] of pending) {
      if (acked(p) || p.sends >= RESEND_MAX || now - p.started > RESEND_GIVEUP_MS) {
        pending.delete(mid);
        continue;
      }
      if (p.str != null && publishAll(tIn, p.str, false) > 0) p.sends++;
    }
    checkPending();
  }
  // -> mid at once; the message goes out as soon as it is signed (well under 1 ms)
  function send(msg, isAcked) {
    if (closed) return null;
    const m = { ...msg };
    if (!m.mid) m.mid = randomId(10);
    if (!m.from) m.from = deviceId;
    const p = typeof isAcked === 'function' ? { str: null, sends: 0, isAcked, started: Date.now() } : null;
    if (p) {
      pending.set(m.mid, p);
      if (!resendTimer) resendTimer = setInterval(resendTick, RESEND_MS);
    }
    signStr(secret, m).then(
      (str) => {
        if (closed) return;
        const sent = publishAll(tIn, str, false);
        if (p) {
          p.str = str;
          if (sent > 0) p.sends++;
        }
      },
      (e) => report('sign', e),
    );
    return m.mid;
  }

  // --- connect to every broker at once
  const clients = brokers.map((url) => {
    const x = { url, up: false, c: null };
    x.c = lib.connect(url, {
      clientId: `ngg26${isHost ? 'h' : 'p'}_${randomId(10)}`,
      clean: true,
      reconnectPeriod: 2000,
      connectTimeout: 8000,
      keepalive: 15,
      queueQoSZero: false, // offline publishes are dropped; state is republished, actions are resent
      resubscribe: false, // we subscribe on every 'connect' ourselves
    });
    x.c.on('connect', () => {
      if (closed) return;
      x.up = true;
      x.c.subscribe(subTopic, { qos: 0 }, (err) => {
        if (err) report(`subscribe ${url}`, err);
      });
      if (isHost && latestStr != null) {
        try {
          x.c.publish(tState, latestStr, { qos: 0, retain: true });
        } catch (e) {
          report(`publish ${url}`, e);
        }
      }
      for (const p of pending.values()) {
        if (p.sends === 0 && p.str != null) {
          try {
            x.c.publish(tIn, p.str, { qos: 0, retain: false });
            p.sends = 1;
          } catch (e) {
            report(`publish ${url}`, e);
          }
        }
      }
      emitStatus();
    });
    const down = () => {
      x.up = false;
      emitStatus();
    };
    x.c.on('close', down);
    x.c.on('offline', down);
    x.c.on('end', down);
    x.c.on('error', () => {}); // must be handled (Node crashes on unhandled 'error'); 'close' follows
    x.c.on('message', (topic, payload) => handle(topic, payload));
    return x;
  });
  emitStatus();

  return {
    publishState,
    send,
    close() {
      if (closed) return;
      closed = true;
      for (const t of [pubTimer, beatTimer]) if (t) clearTimeout(t);
      if (resendTimer) clearInterval(resendTimer);
      pending.clear();
      for (const x of clients) {
        x.up = false;
        try {
          x.c.end(true);
        } catch {
          /* already closed */
        }
      }
    },
    status() {
      return { connected: upCount(), total: clients.length, dropped, brokers: clients.map((x) => ({ url: x.url, connected: x.up })) };
    },
  };
}
