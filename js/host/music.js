// js/host/music.js (MUSIC) — YouTube IFrame Player wrapper for the melody round and audio questions.
//
//   const music = createMusic(el);       // el: a container inside the viewport (see note below)
//   await music.ready;                   // true when the player is ready, false if YouTube did not load (never rejects)
//   music.play(clip, {onEnd, onStart, muted});
//   music.extend(5000); music.replay(); music.pause(); music.resume(); music.togglePause();
//   await music.fadeOut(1500); music.stop(); music.setVisible(true); music.lastError
//
// Clip: {yt:'VIDEOID', start:12, dur:12, alts:['ID2','ID3']}.
// play(): loadVideoById({videoId, startSeconds:start, endSeconds:start+dur}); on a player error (2, 5, 100,
//   101, 150, 153 — and any other code) or if the video does not start within 10 s, the next alt is loaded.
//   onStart(usedId) — the clip is actually playing. onEnd({ok, usedId, error}) — fired once per play/replay:
//   ok:true when the fragment reached start+dur (or the video ended), ok:false when every id failed.
//   stop() and fadeOut() cancel the clip without calling onEnd.
// extend(ms): keep playing past the fragment end (reveal); the end moves to max(now, end) + ms.
// status(): {state, since, error, usedId, idx, n} for "is it really playing?" checks on the TV (fix-B 08.12):
//   state 'idle' (no clip), 'loading' (requested, not started yet; since = when play/replay was called),
//   'playing', 'paused' (pause()), 'ended' (fragment over), 'stalled' (started, but the player is not playing;
//   since = when it stopped), 'failed' (every id failed; error = code). Times are Date.now() ms.
//   replay() after 'failed' starts again from the first id of the clip.
// music-v2 (08.12): continueFor(ms) — keep playing from the current point for ms (also after pause() or the
//   end of the fragment; the new end = now + ms). clipTime() — seconds since the clip start of the recording
//   that plays. clip.starts {id: sec} — a recording whose song starts elsewhere gets its own start (the end
//   moves by the same amount).
// lastError: last player error code, or ERR_TIMEOUT (-1, did not start), ERR_API (-2, IFrame API not loaded),
//   ERR_STALL (-3, started but time did not move; checks only), ERR_NO_ID (-4, clip without ids). null = no error.
//
// The container is made transparent and click-through (pointer-events:none, iframe tabIndex -1), so keyboard
// focus stays with the game. Keep it inside the viewport and not display:none: Chrome pauses muted video in
// frames it considers off-screen, and the music check plays muted. setVisible(true) shows the video.
// Do not set <meta name="referrer" content="no-referrer"> on the page: YouTube then refuses embeds (error 153).

export const ERR_TIMEOUT = -1;
export const ERR_API = -2;
export const ERR_STALL = -3;
export const ERR_NO_ID = -4;
export const SKIP_ERRORS = [2, 5, 100, 101, 150, 153];

const API_URL = 'https://www.youtube.com/iframe_api';
const PLAYING = 1, ENDED = 0, PAUSED = 2;

let apiPromise = null;

// Checked 08.12.2026: with the page opened as http://127.0.0.1:8080 YouTube answers error 150 for most label
// videos (even dQw4w9WgXcQ); the same videos play from http://localhost:8080 and from a public https site.
export function originWarning(loc = typeof location !== 'undefined' ? location : null) {
  const h = loc && loc.hostname ? loc.hostname : '';
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':') || h.startsWith('[')) {
    return `Страница открыта по IP-адресу (${h}) — YouTube на таком адресе не играет многие песни. Откройте http://localhost${loc.port ? ':' + loc.port : ''}${loc.pathname || '/'}`;
  }
  return '';
}

export function loadYouTubeApi(timeoutMs = 20000) {
  if (window.YT && window.YT.Player) return Promise.resolve(window.YT);
  if (apiPromise) return apiPromise;
  apiPromise = new Promise((resolve, reject) => {
    const fail = (msg) => { clearTimeout(timer); apiPromise = null; reject(new Error(msg)); };
    const timer = setTimeout(() => fail('YouTube IFrame API timeout'), timeoutMs);
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      clearTimeout(timer);
      try { if (typeof prev === 'function') prev(); } catch (e) { console.error(e); }
      resolve(window.YT);
    };
    const s = document.createElement('script');
    s.src = API_URL;
    s.async = true;
    s.onerror = () => { s.remove(); fail('YouTube IFrame API failed to load'); };
    document.head.appendChild(s);
  });
  return apiPromise;
}

export function createMusic(el, opts = {}) {
  const POLL_MS = opts.pollMs ?? 150;
  const START_TIMEOUT_MS = opts.startTimeoutMs ?? 10000;
  const INIT_TIMEOUT_MS = opts.initTimeoutMs ?? 25000;

  let player = null;
  let isReady = false;
  let initPromise = null;
  let cur = null;          // current clip run
  let token = 0;
  let lastError = null;
  let timer = null;
  let fadeTimer = null;
  let paused = false;

  styleContainer(el);
  const warn = originWarning();
  if (warn) console.warn('[music] ' + warn);

  function init() {
    initPromise = (async () => {
      let YT;
      try { YT = opts.YT || await loadYouTubeApi(); } catch { lastError = ERR_API; return false; }
      if (player) return waitReady(INIT_TIMEOUT_MS);
      const host = document.createElement('div');
      el.appendChild(host);
      const playerVars = { controls: 0, disablekb: 1, rel: 0, playsinline: 1, fs: 0, iv_load_policy: 3, autoplay: 0 };
      const origin = typeof location !== 'undefined' ? location.origin : '';
      if (/^https?:/.test(origin)) playerVars.origin = origin;
      player = new YT.Player(host, {
        width: '100%',
        height: '100%',
        playerVars,
        events: {
          onReady: () => { isReady = true; lockIframe(); },
          onStateChange: (e) => { if (e && e.data === ENDED) tick(); },
          onError: (e) => onPlayerError(e ? e.data : 5),
        },
      });
      return waitReady(INIT_TIMEOUT_MS);
    })();
    return initPromise;
  }

  function waitReady(ms) {
    return new Promise((resolve) => {
      const t0 = Date.now();
      const iv = setInterval(() => {
        if (isReady) { clearInterval(iv); resolve(true); }
        else if (Date.now() - t0 > ms) { clearInterval(iv); lastError = ERR_API; resolve(false); }
      }, 50);
    });
  }

  async function ensure() {
    if (isReady) return true;
    if (await initPromise) return true;
    if (!player) await init();          // the API failed to load earlier (offline): try again now
    else await waitReady(5000);
    return isReady;
  }

  function lockIframe() {
    const f = player && typeof player.getIframe === 'function' ? player.getIframe() : null;
    if (!f) return;
    f.tabIndex = -1;
    f.setAttribute('aria-hidden', 'true');
    f.style.pointerEvents = 'none';
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('blur', () => {
        setTimeout(() => { if (document.activeElement === f) { f.blur(); window.focus(); } }, 0);
      });
    }
  }

  const call = (name, ...a) => { try { return player && player[name] ? player[name](...a) : undefined; } catch { return undefined; } };

  function startTimer() { if (!timer) timer = setInterval(tick, POLL_MS); }
  function stopTimer() { if (timer) { clearInterval(timer); timer = null; } }
  function clearFade() { if (fadeTimer) { clearInterval(fadeTimer); fadeTimer = null; } }

  function loadCurrent() {
    const c = cur;
    c.usedId = c.ids[c.idx];
    const s0 = c.clip && c.clip.starts && Number.isFinite(c.clip.starts[c.usedId]) ? Math.max(0, c.clip.starts[c.usedId]) : c.start0;
    if (s0 !== c.start) { c.until += s0 - c.start; c.start = s0; }
    c.started = false;
    c.loadedAt = Date.now();
    c.lastT = c.start;
    c.resumeAt = 0;
    c.reloaded = false;
    // `paused` is kept: P while loading also holds the next recording (play() / halt() clear it)
    clearFade();
    call('setVolume', 100);
    if (c.o.muted) call('mute'); else call('unMute');
    try {
      player.loadVideoById({ videoId: c.usedId, startSeconds: c.start, endSeconds: c.start + c.dur });
    } catch {
      nextOrFail(5);
      return;
    }
    startTimer();
  }

  function nextOrFail(code) {
    const c = cur;
    if (!c || c.done) return;
    lastError = code;
    if (c.idx + 1 < c.ids.length) { c.idx++; loadCurrent(); }
    else finish(c, false, code);
  }

  function finish(c, ok, code = null) {
    if (!c || c.done) return;
    c.done = true;
    if (!ok) {
      c.failed = true;
      lastError = code;
      stopTimer();
      call('stopVideo');
    }
    const cb = c.o.onEnd;
    if (typeof cb === 'function') {
      try { cb({ ok, usedId: ok ? c.usedId : null, error: ok ? null : code }); } catch (e) { console.error(e); }
    }
  }

  function onPlayerError(code) {
    if (!cur || cur.done) return;
    nextOrFail(typeof code === 'number' ? code : 5);
  }

  function tick() {
    const c = cur;
    if (!c || !player || !isReady) return;
    const st = call('getPlayerState');
    const t = Number(call('getCurrentTime')) || 0;
    if (!c.started) {
      if (c.done) return;
      if (st === PLAYING && t >= c.start - 1) {
        c.started = true;
        c.lastT = t;
        if (typeof c.o.onStart === 'function') { try { c.o.onStart(c.usedId); } catch (e) { console.error(e); } }
        if (paused) call('pauseVideo');   // paused while it was loading: hold it the moment it plays
      } else if (paused) {
        if (st === PLAYING) call('pauseVideo');
      } else if (Date.now() - c.loadedAt > START_TIMEOUT_MS) {
        nextOrFail(ERR_TIMEOUT);
      }
      return;
    }
    if (paused) return;
    if (st === PLAYING) c.npSince = 0; else if (!c.npSince) c.npSince = Date.now();
    if (st === PLAYING && t >= c.lastT - 1) { c.lastT = t; c.resumeAt = 0; }
    const dur = Number(call('getDuration')) || 0;
    const videoOver = st === ENDED && dur > 0 && c.lastT >= dur - 1;
    if (t >= c.until - 0.05 || ((st === ENDED || st === PAUSED) && c.lastT >= c.until - 0.4) || videoOver) {
      if (st === PLAYING) call('pauseVideo');
      if (videoOver) c.until = Math.min(c.until, c.lastT);
      if (!c.done) finish(c, true);
      stopTimer(); // idle until extend()/resume()/replay()
      return;
    }
    if (st === ENDED || st === PAUSED) {
      // stopped before the (extended) end: endSeconds of the first load, or a hiccup -> continue
      const now = Date.now();
      if (!c.resumeAt) {
        c.resumeAt = now;
        call('seekTo', c.lastT, true);
        call('playVideo');
      } else if (now - c.resumeAt > 1500 && !c.reloaded) {
        c.reloaded = true;
        c.resumeAt = now;
        try { player.loadVideoById({ videoId: c.usedId, startSeconds: c.lastT, endSeconds: c.until + 1 }); } catch {}
      }
    }
  }

  function halt() {
    token++;
    cur = null;
    paused = false;
    stopTimer();
    clearFade();
  }

  async function play(clip, o = {}) {
    halt();
    const my = token;
    lastError = null;
    const ids = [clip && clip.yt, ...((clip && clip.alts) || [])].filter((x) => typeof x === 'string' && x.length > 0);
    const start = Math.max(0, Number(clip && clip.start) || 0);
    const dur = Math.max(1, Number(clip && clip.dur) || 12);
    const c = cur = { clip, ids, idx: 0, usedId: null, start, start0: start, dur, until: start + dur, o, started: false, done: false, failed: false, requestedAt: Date.now(), npSince: 0 };
    if (!ids.length) { finish(c, false, ERR_NO_ID); return; }
    const ok = await ensure();
    if (my !== token) return;
    if (!ok) { finish(c, false, ERR_API); return; }
    loadCurrent();
  }

  function replay() {
    const c = cur;
    if (!c) return;
    const ids = c.failed ? c.ids.slice() : c.ids.slice(c.idx);   // after a total failure: try every id again
    play({ ...c.clip, yt: ids[0], alts: ids.slice(1) }, c.o);
  }

  function extend(ms = 5000) {
    const c = cur;
    if (!c) return;
    const t = Number(call('getCurrentTime')) || c.lastT || c.start;
    c.until = Math.max(c.until, t) + ms / 1000;
    c.resumeAt = 0;
    c.reloaded = false;
    paused = false;
    startTimer();
  }

  function continueFor(ms = 5000) {
    const c = cur;
    if (!c || c.failed || !player) return;
    const t = Number(call('getCurrentTime')) || c.lastT || c.start;
    c.until = Math.max(t, c.start) + ms / 1000;
    c.resumeAt = 0;
    c.reloaded = false;
    paused = false;
    if (c.started) { call('seekTo', t, true); call('playVideo'); } // seekTo also drops the endSeconds of the load
    startTimer();
  }

  function stop() {
    halt();
    call('stopVideo');
  }

  // Works in any state of a requested clip, also while it still loads (music-visual 08.12): the flag makes tick()
  // pause the video as soon as it reaches PLAYING; cleared by resume(), stop(), play()/replay(), extend(), continueFor().
  function pause() {
    if (!cur || cur.done && !cur.started) return;
    paused = true;
    if (player) call('pauseVideo');
    if (!cur.started) startTimer();   // tick() catches the moment it starts playing
  }

  function resume() {
    const c = cur;
    if (!c || !player) return;
    paused = false;
    if (!c.started) c.loadedAt = Date.now();   // paused while loading: a fresh start timeout
    const t = Number(call('getCurrentTime')) || 0;
    if (c.started && t >= c.until - 0.4) return; // fragment is over: use replay() or extend()
    call('playVideo');
    startTimer();
  }

  function fadeOut(ms = 1500) {
    const c = cur;
    if (!c || !player) return Promise.resolve();
    clearFade();
    const from = Number(call('getVolume')) || 100;
    const steps = Math.max(1, Math.round(ms / 50));
    let i = 0;
    return new Promise((resolve) => {
      fadeTimer = setInterval(() => {
        i++;
        if (cur !== c) { clearFade(); resolve(); return; }
        call('setVolume', Math.max(0, Math.round(from * (1 - i / steps))));
        if (i >= steps) {
          clearFade();
          c.done = true;
          halt();
          call('pauseVideo');
          call('setVolume', 100);
          resolve();
        }
      }, 50);
    });
  }

  function setVisible(v) { el.style.opacity = v ? '1' : '0'; }

  function status() {
    const c = cur;
    const base = { since: 0, error: lastError, usedId: c ? c.usedId : null, idx: c ? c.idx : 0, n: c ? c.ids.length : 0 };
    if (!c) return { ...base, state: 'idle' };
    if (c.failed) return { ...base, state: 'failed' };
    if (paused) return { ...base, state: 'paused' };
    if (!c.started) return { ...base, state: 'loading', since: c.requestedAt };
    if (call('getPlayerState') === PLAYING) return { ...base, state: 'playing' };
    if (c.done && !timer) return { ...base, state: 'ended' };
    return { ...base, state: 'stalled', since: c.npSince || Date.now() };
  }

  const ready = init();

  return {
    ready,
    play,
    replay,
    extend,
    continueFor,
    stop,
    fadeOut,
    pause,
    resume,
    togglePause() { if (paused) resume(); else pause(); },
    setVisible,
    status,
    isPlaying() { return call('getPlayerState') === PLAYING; },
    // P / remote pause (music-visual): true while a clip is requested and not paused / over / failed — loading counts
    canPause() { const c = cur; return !!c && !paused && !c.failed && (!c.started || call('getPlayerState') === PLAYING); },
    isPaused() { return !!cur && paused; },
    currentTime() { return Number(call('getCurrentTime')) || 0; },
    clipTime() { return cur ? (Number(call('getCurrentTime')) || 0) - cur.start : 0; },
    videoTitle() { const d = call('getVideoData'); return d && d.title ? String(d.title) : ''; },
    get lastError() { return lastError; },
    get usedId() { return cur ? cur.usedId : null; },
  };
}

function styleContainer(el) {
  const s = el.style;
  if (!s.position) { s.position = 'fixed'; s.right = '16px'; s.bottom = '16px'; }
  if (!s.width) s.width = '480px';
  if (!s.height) s.height = '270px';
  if (!s.zIndex) s.zIndex = '0';
  s.opacity = '0';
  s.pointerEvents = 'none';
  s.overflow = 'hidden';
  if (el.setAttribute) el.setAttribute('aria-hidden', 'true');
}

// Plays the clip muted and reports whether any of its ids really plays (time advances).
// -> {ok, usedId, error}; error: player code, ERR_TIMEOUT, ERR_API, ERR_STALL or ERR_NO_ID.
export function checkClip(music, clip, opts = {}) {
  const n = 1 + ((clip && clip.alts) || []).length;
  const limit = opts.timeoutMs ?? n * 11000 + 8000;
  return new Promise((resolve) => {
    let settled = false;
    let probe = null;
    const done = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(guard);
      if (probe) clearInterval(probe);
      if (r.ok && typeof music.videoTitle === 'function') r.title = music.videoTitle();
      music.stop();
      resolve(r);
    };
    const guard = setTimeout(() => done({ ok: false, usedId: null, error: music.lastError ?? ERR_TIMEOUT }), limit);
    music.play(clip, {
      muted: true,
      onStart: (id) => {
        const t0 = music.currentTime();
        const at = Date.now();
        probe = setInterval(() => {
          if (music.currentTime() >= t0 + 0.4) done({ ok: true, usedId: id, error: null });
          else if (Date.now() - at > 6000) done({ ok: false, usedId: id, error: ERR_STALL });
        }, 150);
      },
      onEnd: (r) => { if (!r.ok) done({ ok: false, usedId: null, error: r.error }); },
    });
  });
}
