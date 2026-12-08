// Multi-broker MQTT link between the host screen and the phones.
// Browser: uses global `mqtt` from vendor/mqtt.min.js. Node (tests, sim): pass
// `mqttLib` (the `mqtt` npm module). Every broker is used at once; receivers
// dedupe by `mid` (phone -> host) and by `seq` (host -> phones).
import { randomId } from './ids.js';

export const BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
];

const MID_KEEP = 1000;
const PUB_MIN_MS = 150; // host: coalesce state publishes
const PUB_MAX_MS = 5000; // host: republish at least this often
const RESEND_MS = 1500; // phone: resend unacknowledged action
const RESEND_MAX = 5; // total sends per action
const RESEND_GIVEUP_MS = 30000;

function report(where, e) {
  if (globalThis.console) console.error(`[net] ${where}:`, e);
}

export function createLink({ room, role, deviceId, onState, onIn, onStatus, brokers = BROKERS, mqttLib } = {}) {
  const lib = mqttLib || globalThis.mqtt;
  if (!lib || typeof lib.connect !== 'function') throw new Error('mqtt library not loaded (vendor/mqtt.min.js)');
  if (!room) throw new Error('createLink: room is required');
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

  // --- latest state (phone side)
  let lastSeq = -1;
  let lastRoom = null;
  let lastState = null;

  function handle(topic, payload) {
    if (closed) return;
    let obj;
    try {
      obj = JSON.parse(typeof payload === 'string' ? payload : decoder.decode(payload));
    } catch {
      return;
    }
    if (!obj || typeof obj !== 'object') return;
    if (isHost) {
      if (topic !== tIn || typeof obj.mid !== 'string' || typeof obj.kind !== 'string') return;
      if (seenBefore(obj.mid)) return;
      call(onIn, obj, 'onIn');
    } else {
      if (topic !== tState || typeof obj.seq !== 'number') return;
      if (obj.room === lastRoom && obj.seq <= lastSeq) return;
      lastRoom = obj.room;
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
  function publishState(obj) {
    if (closed) return;
    latestStr = JSON.stringify(obj);
    const wait = PUB_MIN_MS - (Date.now() - lastPubAt);
    if (wait <= 0) flushState();
    else if (!pubTimer) pubTimer = setTimeout(flushState, wait);
  }

  // --- phone: send with optional resend until acknowledged
  const pending = new Map(); // mid -> {str, sends, isAcked, started}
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
      if (publishAll(tIn, p.str, false) > 0) p.sends++;
    }
    checkPending();
  }
  function send(msg, isAcked) {
    if (closed) return null;
    const m = { ...msg };
    if (!m.mid) m.mid = randomId(10);
    if (!m.from) m.from = deviceId;
    const str = JSON.stringify(m);
    const sent = publishAll(tIn, str, false);
    if (typeof isAcked === 'function') {
      pending.set(m.mid, { str, sends: sent > 0 ? 1 : 0, isAcked, started: Date.now() });
      if (!resendTimer) resendTimer = setInterval(resendTick, RESEND_MS);
    }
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
        if (p.sends === 0) {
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
      return { connected: upCount(), total: clients.length, brokers: clients.map((x) => ({ url: x.url, connected: x.up })) };
    },
  };
}
