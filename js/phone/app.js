// Phone shell: p.html?r=ROOM#k=SECRET (team captain) or p.html?r=ROOM#k=SECRET&h=KEY (host remote).
// The game secret (#k) signs and checks every message (net.js); without it the phone shows
// «scan the QR again». Old links with ?h=KEY in the query still give the host key.
// Owns the network link, the connection indicator, screen-lock recovery and the
// wake lock; the screens themselves live in captain.js and remote.js.
import { createLink, hasCrypto } from '../core/net.js';
import { randomId } from '../core/ids.js';
import { createCaptain } from './captain.js';
import { createRemote } from './remote.js';
import { esc, lsGet, lsSet } from './dom.js';

const NO_STATE_MS = 7000; // host republishes at least every 5 s: 7 s of silence = no link
const STALE_REOPEN_MS = 20000; // visible page, nothing heard for 20 s: rebuild the link
const PING_MS = 10000; // captain: a cheap 'ping' while the page is visible (host sees who is still here)
const WRONG_CODE_MS = 8000; // only wrongly signed states for this long: the QR is from another game
const RESUME_REOPEN_MS = 4000; // back from lock / background and quiet for 4 s: rebuild
const TICK_MS = 250;

globalThis.__ngStarted = true; // p.html: the module runs (no «this phone can't run the game» screen)
const params = new URLSearchParams(location.search);
const hash = new URLSearchParams(location.hash.replace(/^#/, ''));
const room = (params.get('r') || '').trim();
const secret = (hash.get('k') || '').trim() || null;
const hostKey = (hash.get('h') || params.get('h') || '').trim() || null;
const app = document.getElementById('app');

// One id per role: a captain page and the host remote opened in the same browser must not share a
// device (the host would flip its role between 'host' and 'cap' on every hello). Captains keep the
// old key, so a captain's id survives this change.
export const DEVICE_KEYS = { cap: 'ng26.device', host: 'ng26.device.host' };
function getDeviceId() {
  const key = hostKey ? DEVICE_KEYS.host : DEVICE_KEYS.cap;
  let id = lsGet(key);
  if (!id || !/^[a-z0-9]{6,20}$/.test(id)) {
    id = `d${randomId(10)}`;
    lsSet(key, id);
  }
  return id;
}

function fatal(text) {
  app.innerHTML = `<div class="fatal"><p>${esc(text)}</p><button class="btn btn-gold" data-reload>Обновить страницу</button></div>`;
  app.querySelector('[data-reload]').addEventListener('click', () => location.reload());
}

// No reload button: reloading the same link does not help, only the QR on the TV does.
function rescan(why) {
  app.innerHTML = `<div class="fatal rescan"><p class="rescan-t">Отсканируйте QR-код на экране ещё раз</p><p class="mute">${esc(why)}</p></div>`;
}

function main() {
  if (!room || !secret) {
    rescan(room ? 'В ссылке нет кода игры. Наведите камеру телефона на QR-код на экране телевизора.' : 'В ссылке нет кода комнаты. Наведите камеру телефона на QR-код на экране телевизора.');
    return;
  }
  if (!hasCrypto()) {
    rescan('Ссылка открылась без защиты (не https). Откройте игру через QR-код на экране.');
    return;
  }
  if (!globalThis.mqtt || typeof globalThis.mqtt.connect !== 'function') {
    fatal('Страница загрузилась не полностью. Обновите её.');
    return;
  }
  document.body.classList.add(hostKey ? 'is-remote' : 'is-captain');
  app.innerHTML = `
    <header class="bar"><div class="bar-l" id="barL"></div>
      <div class="bar-r"><span class="dot" id="dot"></span><span class="dot-t" id="dotT"></span></div></header>
    <div class="banner" id="banner" hidden></div>
    <main class="main" id="main"></main>
    <footer class="foot" id="foot"></footer>`;
  const els = {
    barL: document.getElementById('barL'),
    dot: document.getElementById('dot'),
    dotT: document.getElementById('dotT'),
    banner: document.getElementById('banner'),
    main: document.getElementById('main'),
    foot: document.getElementById('foot'),
  };

  const deviceId = getDeviceId();
  const startedAt = Date.now();
  const net = { link: null, connected: 0, total: 0, lastRawAt: 0, lastStateAt: 0, openedAt: 0, state: null };

  // Every correctly signed state (also the host's 5 s republish of a seen state) proves the
  // host is alive; forged or wrongly signed messages do not count (net.js onBeat).
  const onBeat = () => {
    net.lastRawAt = Date.now();
  };
  const wrongCode = () => {
    if (net.state || !net.link || Date.now() - startedAt < WRONG_CODE_MS) return false;
    try {
      return net.link.status().dropped > 0;
    } catch {
      return false;
    }
  };

  const info = () => {
    const now = Date.now();
    const last = Math.max(net.lastRawAt, net.lastStateAt);
    return {
      connected: net.connected,
      total: net.total,
      hasState: !!net.state,
      fresh: !!net.state && now - last < NO_STATE_MS,
      starting: now - startedAt < NO_STATE_MS,
    };
  };

  const send = (msg, isAcked) => {
    if (!net.link) return null;
    try {
      return net.link.send(msg, isAcked);
    } catch (e) {
      console.error('[phone] send', e);
      return null;
    }
  };

  const opts = { room, hostKey, deviceId, els, send, getState: () => net.state, info };
  const ui = hostKey ? createRemote(opts) : createCaptain(opts);

  function onState(s) {
    net.state = s;
    net.lastStateAt = Date.now();
    ui.render();
    paintStatus();
  }

  function onStatus({ connected, total }) {
    const was = net.connected;
    net.connected = connected;
    net.total = total;
    if (connected > 0 && was === 0) ui.hello();
    paintStatus();
  }

  function open() {
    if (net.link) {
      try {
        net.link.close();
      } catch (e) {
        console.error('[phone] close', e);
      }
    }
    net.link = null;
    net.connected = 0;
    net.openedAt = Date.now();
    try {
      net.link = createLink({ room, role: 'phone', deviceId, secret, onState, onStatus, onBeat });
    } catch (e) {
      console.error('[phone] link', e);
    }
    ui.onReopen();
  }

  let painted = '';
  function paintStatus() {
    const i = info();
    let dot = 'red';
    let text = 'нет связи';
    if (i.fresh) {
      dot = 'green';
      text = 'на связи';
    } else if (i.connected > 0) {
      dot = 'amber';
      text = i.hasState ? 'ждём экран' : 'подключаемся';
    } else if (i.starting) {
      dot = 'amber';
      text = 'подключаемся';
    }
    let banner = '';
    if (wrongCode()) banner = 'Код игры не подходит — отсканируйте QR-код на экране ещё раз';
    else if (!i.fresh && !(i.starting && !i.hasState)) {
      banner = hostKey ? 'Нет связи с экраном — управляйте с клавиатуры ноутбука' : 'Нет связи — отвечайте вслух ведущему';
    }
    const sig = `${dot}|${text}|${banner}`;
    if (sig === painted) return;
    painted = sig;
    els.dot.className = `dot dot-${dot}`;
    els.dotT.textContent = text;
    els.banner.textContent = banner;
    els.banner.hidden = !banner;
    ui.render();
  }

  // --- screen lock / background / network change
  function resume(force) {
    const quiet = Date.now() - Math.max(net.lastRawAt, net.openedAt);
    if (quiet > (force ? 1500 : RESUME_REOPEN_MS)) open();
    else ui.hello();
    wake();
    ui.render();
    paintStatus();
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') resume(false);
  });
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) resume(true);
  });
  window.addEventListener('online', () => resume(true));

  // --- keep the screen on while the page is open (where the browser allows it)
  let wakeLock = null;
  let waking = false;
  async function wake() {
    if (waking || !navigator.wakeLock || document.visibilityState !== 'visible') return;
    if (wakeLock && !wakeLock.released) return;
    waking = true;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
    } catch {
      /* not allowed or not supported: ignore */
    } finally {
      waking = false;
    }
  }
  document.addEventListener('pointerdown', wake, { passive: true });

  setInterval(() => {
    ui.tick();
    paintStatus();
    if (document.visibilityState === 'visible') {
      const quiet = Date.now() - Math.max(net.lastRawAt, net.openedAt);
      if (quiet > STALE_REOPEN_MS) open();
    }
  }, TICK_MS);
  setInterval(() => {
    if (document.visibilityState === 'visible' && typeof ui.ping === 'function' && net.connected > 0) ui.ping();
  }, PING_MS);

  ui.render();
  open();
  paintStatus();
  wake();
  // for tests and debugging in a browser console
  globalThis.__ngPhone = { net, info, reopen: open, ui };
}

try {
  main();
} catch (e) {
  console.error('[phone] start', e);
  fatal('Что-то пошло не так. Обновите страницу.');
}
