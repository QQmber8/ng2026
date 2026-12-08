// Shared TV helpers for rounds r2 and r5 (ROUNDS-B).
// Importable in Node: nothing here touches the DOM at import time.

// Answer options: fixed colours and shapes on both screens (CONTRACT.md "PhoneView").
export const OPT = [
  { letter: 'A', color: '#E21B3C', shape: 'tri' },
  { letter: 'B', color: '#1368CE', shape: 'dia' },
  { letter: 'C', color: '#D89E00', shape: 'cir' },
  { letter: 'D', color: '#26890C', shape: 'sq' },
];

const SHAPES = {
  tri: '<polygon points="50,10 94,88 6,88"/>',
  dia: '<polygon points="50,4 96,50 50,96 4,50"/>',
  cir: '<circle cx="50" cy="50" r="44"/>',
  sq: '<rect x="10" y="10" width="80" height="80" rx="6"/>',
};

export function shapeSvg(i) {
  const o = OPT[i] || OPT[0];
  return `<svg viewBox="0 0 100 100" aria-hidden="true">${SHAPES[o.shape]}</svg>`;
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function safeColor(c) {
  return typeof c === 'string' && /^#[0-9a-f]{3,8}$/i.test(c) ? c : '#8892B0';
}

// Score with a real minus sign.
export function fmt(n) {
  return n < 0 ? `−${Math.abs(n)}` : String(n);
}

export function signed(n) {
  return n > 0 ? `+${n}` : fmt(n);
}

export function teamsSig(teams) {
  return (teams || []).map((t) => `${t.id}:${t.name}:${t.color}`).join(',');
}

// "Угадай мультфильм: ❄️👸👸⛄" -> {emoji:'❄️👸👸⛄', text:'Угадай мультфильм'}
export function emojiSplit(text) {
  const s = String(text ?? '');
  const m = s.match(/(?:[^\p{L}\p{N}]*\p{Extended_Pictographic})+[^\p{L}\p{N}]*/u);
  if (!m) return { emoji: '', text: s.trim() };
  const emoji = m[0].replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, '');
  const rest = `${s.slice(0, m.index)} ${s.slice(m.index + m[0].length)}`.replace(/\s+/g, ' ').trim().replace(/[\s:—–-]+$/u, '');
  return { emoji, text: rest };
}

// Countdown ring. Animation is pure CSS with a negative delay, so a rebuild
// (or a page reload mid-question) continues from the right place.
export function ringHtml(deadline, total, now) {
  const left = Math.max(0, deadline - now);
  const elapsed = Math.min(total, Math.max(0, total - left));
  return `<div class="rb-ring" data-deadline="${deadline}"><svg viewBox="0 0 120 120" aria-hidden="true"><circle class="rb-ring-bg" cx="60" cy="60" r="52"/><circle class="rb-ring-fg" cx="60" cy="60" r="52" style="animation-duration:${total}ms;animation-delay:-${elapsed}ms"/></svg><span class="rb-ring-n">${Math.ceil(left / 1000)}</span></div>`;
}

// Host hold (battle 08.12): the ring stands at the time left (animation paused there, ticker skips data-wait).
export function heldRingHtml(leftMs, total) {
  const left = Math.max(0, Math.min(total, Number(leftMs) || 0));
  return `<div class="rb-ring is-held" data-wait="1" title="пауза"><svg viewBox="0 0 120 120" aria-hidden="true"><circle class="rb-ring-bg" cx="60" cy="60" r="52"/><circle class="rb-ring-fg" cx="60" cy="60" r="52" style="animation-duration:${total}ms;animation-delay:-${total - left}ms;animation-play-state:paused"/></svg><span class="rb-ring-n">${Math.ceil(left / 1000)}</span><span class="rb-ring-p">пауза</span></div>`;
}

// Volume of the YouTube player (r2 background songs, battle 08.12). music.js has no volume option, so the
// player is reached directly: YT.get(iframe id) (IFrame API), else the API's own postMessage command.
// Also unmutes (background songs start muted, so a failure here means silence, never a loud song).
export function ytVolume(doc, music, vol) {
  const win = doc && doc.defaultView;
  if (!win) return;
  let frames = [...doc.querySelectorAll('#music iframe')];
  if (!frames.length) frames = [...doc.querySelectorAll('iframe')].filter((f) => /youtube/.test(f.src || ''));
  for (const f of frames) {
    let p = null;
    try { p = win.YT && typeof win.YT.get === 'function' && f.id ? win.YT.get(f.id) : null; } catch { p = null; }
    if (p && typeof p.setVolume === 'function') {
      try { p.setVolume(vol); if (typeof p.unMute === 'function') p.unMute(); continue; } catch { /* fall through */ }
    }
    for (const [func, args] of [['setVolume', [vol]], ['unMute', []]]) {
      try { f.contentWindow.postMessage(JSON.stringify({ event: 'command', func, args, id: f.id, channel: 'widget' }), '*'); } catch { /* ignore */ }
    }
  }
}

// Rebuild el only when the key changes. Returns the new root, or null if nothing was rebuilt.
// The key lives on the DOM node, so another round writing into el forces a rebuild.
export function mount(el, key, html) {
  const cur = el.firstElementChild;
  if (cur && el.childElementCount === 1 && cur.getAttribute('data-rb-key') === key) return null;
  el.innerHTML = html;
  const root = el.firstElementChild;
  if (root) root.setAttribute('data-rb-key', key);
  return root;
}

// Replace a section's content only when its signature changes.
export function patch(root, sel, sig, html) {
  const node = root && root.querySelector(sel);
  if (!node || node.getAttribute('data-sig') === sig) return null;
  node.setAttribute('data-sig', sig);
  node.innerHTML = html;
  return node;
}

// Keeps the ring numbers in sync with the host clock; stops itself when root leaves the page.
export function startTicker(root, api) {
  const win = root.ownerDocument.defaultView;
  const now = () => (api && typeof api.now === 'function' ? api.now() : Date.now());
  const upd = () => {
    root.querySelectorAll('.rb-ring').forEach((r) => {
      if (r.hasAttribute('data-wait')) return; // audio question waiting for its clip: the ring stands still
      const s = Math.ceil(Math.max(0, Number(r.getAttribute('data-deadline')) - now()) / 1000);
      const n = r.querySelector('.rb-ring-n');
      if (n && n.textContent !== String(s)) n.textContent = String(s);
      r.classList.toggle('is-urgent', s <= 5);
    });
  };
  upd();
  const h = win.setInterval(() => {
    if (!root.isConnected) { win.clearInterval(h); return; }
    upd();
  }, 200);
}

// Animated number; a timeout fallback guarantees the final value even if rAF is throttled.
export function countUp(node, from, to, ms = 1100, delay = 450) {
  const win = node.ownerDocument.defaultView;
  node.textContent = fmt(from);
  if (from === to) return;
  const t0 = win.performance.now() + delay;
  const step = (t) => {
    if (!node.isConnected) return;
    const k = Math.min(1, Math.max(0, (t - t0) / ms));
    const e = 1 - Math.pow(1 - k, 3);
    node.textContent = fmt(Math.round(from + (to - from) * e));
    if (k < 1) win.requestAnimationFrame(step);
  };
  win.requestAnimationFrame(step);
  win.setTimeout(() => { if (node.isConnected) node.textContent = fmt(to); }, delay + ms + 150);
}

// Canvas confetti, no assets. Stops itself when the canvas leaves the page.
export function confetti(canvas, colors, ms = 7000) {
  const win = canvas.ownerDocument.defaultView;
  const g = canvas.getContext && canvas.getContext('2d');
  if (!g) return;
  const dpr = Math.min(2, win.devicePixelRatio || 1);
  canvas.width = Math.max(1, canvas.clientWidth * dpr);
  canvas.height = Math.max(1, canvas.clientHeight * dpr);
  const W = canvas.width, H = canvas.height;
  const pal = colors.length ? colors : ['#F2C14E'];
  const parts = [];
  for (let k = 0; k < 240; k++) {
    parts.push({
      x: Math.random() * W, y: -Math.random() * H * 0.9 - 20 * dpr,
      w: (7 + Math.random() * 8) * dpr, h: (11 + Math.random() * 12) * dpr,
      vx: (Math.random() - 0.5) * 2.2 * dpr, vy: (2.2 + Math.random() * 3.4) * dpr,
      r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.22, s: Math.random() * 6.28,
      c: pal[k % pal.length],
    });
  }
  const t0 = win.performance.now();
  const step = (t) => {
    if (!canvas.isConnected) return;
    const el = t - t0;
    g.clearRect(0, 0, W, H);
    g.globalAlpha = el > ms - 1500 ? Math.max(0, (ms - el) / 1500) : 1;
    for (const p of parts) {
      p.s += 0.05; p.x += p.vx + Math.sin(p.s) * 0.9 * dpr; p.y += p.vy; p.r += p.vr;
      if (p.y > H + 30 * dpr && el < ms - 2600) { p.y = -20 * dpr; p.x = Math.random() * W; }
      g.save(); g.translate(p.x, p.y); g.rotate(p.r);
      g.fillStyle = p.c;
      g.fillRect(-p.w / 2, -p.h / 2, p.w, Math.max(2 * dpr, p.h * Math.abs(Math.cos(p.s))));
      g.restore();
    }
    if (el < ms) win.requestAnimationFrame(step); else g.clearRect(0, 0, W, H);
  };
  win.requestAnimationFrame(step);
}

export function chipHtml(t, extra = '') {
  return `<div class="rb-chip" data-team="${esc(t.id)}" style="--tc:${safeColor(t.color)}"><span class="rb-dot"></span><span class="rb-chip-name">${esc(t.name)}</span><span class="rb-chip-mark" aria-hidden="true"></span>${extra}</div>`;
}

export function optionsHtml(options, { right = null, cls = '' } = {}) {
  const items = options.map((txt, i) => {
    const o = OPT[i] || OPT[0];
    const state = right == null ? '' : i === right ? ' is-right' : ' is-wrong';
    return `<div class="rb-opt${state}" style="--c:${o.color}"><span class="rb-badge">${shapeSvg(i)}</span><span class="rb-opt-t">${esc(txt)}</span>${i === right ? '<span class="rb-tick" aria-hidden="true">✓</span>' : ''}</div>`;
  }).join('');
  return `<div class="rb-opts${right == null ? '' : ' is-reveal'} ${cls}">${items}</div>`;
}

export function miniBadge(i) {
  const o = OPT[i] || OPT[0];
  return `<span class="rb-mini" style="--c:${o.color}">${shapeSvg(i)}</span>`;
}

// Long question text (e.g. an audio question with a 3-line quote) must not run under the options:
// shrink the prompt (.rb-q, and for emoji questions .rb-emoji + .rb-cap together) until .rb-main holds it
// (down to 55 %). Call it after the screen is complete (r2 reveal: after the team results are filled in);
// it runs again when web fonts finish loading.
export function fitQuestion(root) {
  const main = root && root.querySelector('.rb-main');
  const items = main ? [...main.querySelectorAll('.rb-q, .rb-cap, .rb-emoji')] : [];
  if (!items.length) return;
  const doc = root.ownerDocument;
  const run = () => {
    if (!main.isConnected) return;
    items.forEach((n) => { n.style.fontSize = ''; });
    const base = items.map((n) => parseFloat(doc.defaultView.getComputedStyle(n).fontSize) || 0);
    let k = 1;
    for (let j = 0; j < 20 && k > 0.55 && main.scrollHeight > main.clientHeight + 1; j++) {
      k *= 0.93;
      items.forEach((n, i) => { n.style.fontSize = `${(base[i] * k).toFixed(1)}px`; });
    }
  };
  run();
  if (doc.fonts && doc.fonts.ready) doc.fonts.ready.then(run, () => {});
}

// «Как отвечать» (r2r5-v2): a phone drawn in CSS next to the rules. Decorative (aria-hidden).
// Choice: the captain's 2×2 buttons with the shapes; one of them pulses like a tap.
export function phoneChoiceHtml(tap = 2) {
  const btns = OPT.map((o, i) => `<span class="rb-ph-btn${i === tap ? ' is-tap' : ''}" style="--c:${o.color}">${shapeSvg(i)}</span>`).join('');
  return `<div class="rb-phone" aria-hidden="true"><div class="rb-ph-head">Выберите ответ</div><div class="rb-ph-grid">${btns}</div></div>`;
}

// Bet: topic, «сколько очков ставите?», buttons 1..max (max 3 shown in a row).
export function phoneBetHtml(topic = 'Новый год', max = 3, tap = 1) {
  const btns = Array.from({ length: max }, (_, k) => `<span class="rb-ph-bet${k + 1 === tap ? ' is-tap' : ''}">${k + 1}</span>`).join('');
  return `<div class="rb-phone is-bet" aria-hidden="true"><div class="rb-ph-head">Ставка</div><div class="rb-ph-grow"></div><div class="rb-ph-k">Тема</div><div class="rb-ph-topic">${esc(topic)}</div><div class="rb-ph-mute">Сколько очков ставите?</div><div class="rb-ph-bets">${btns}</div><div class="rb-ph-mute is-small">Угадали — плюс ставка, не угадали — минус</div><div class="rb-ph-grow"></div></div>`;
}

// Order question (r5, battle 08.12): the captain's list, `seq` = items already tapped (numbers shown), the last one pulses.
export function phoneOrderHtml(items = ['3', '1', '4', '2'], seq = [1, 3]) {
  const rows = items.map((t, k) => {
    const pos = seq.indexOf(k);
    return `<span class="rb-ph-ord${pos >= 0 ? ' is-on' : ''}${pos >= 0 && pos === seq.length - 1 ? ' is-tap' : ''}"><b>${pos >= 0 ? pos + 1 : ''}</b><span>${esc(t)}</span></span>`;
  }).join('');
  return `<div class="rb-phone is-ord" aria-hidden="true"><div class="rb-ph-head">Нажимайте по порядку</div><div class="rb-ph-ords">${rows}</div><span class="rb-ph-done">Готово ✓</span></div>`;
}

// Numbered steps; items are trusted HTML from the round (may contain <b>).
export function stepsHtml(items) {
  return `<ol class="rb-steps">${items.map((h, k) => `<li class="rb-step"><span class="rb-step-n">${k + 1}</span><span>${h}</span></li>`).join('')}</ol>`;
}

// Is the requested music really playing? -> null | 'failed' | 'silent' (fix-B 08.12). music.status() comes from
// js/host/music.js; reqAt and the music clock are Date.now(). Failed = every recording failed (at once);
// silent = still loading / stalled / nothing loaded for SILENT_MS after play was asked.
export const SILENT_MS = 3000;
export function musicTrouble(music, reqAt, nowMs = Date.now()) {
  if (!music || typeof music.status !== 'function') return null;
  let st = null;
  try { st = music.status(); } catch { return null; }
  if (!st) return null;
  if (st.state === 'failed') return 'failed';
  if (st.state === 'playing' || st.state === 'paused' || st.state === 'ended') return null;
  const from = Math.max(Number(reqAt) || 0, st.state === 'stalled' ? Number(st.since) || 0 : 0);
  return nowMs - from > SILENT_MS ? 'silent' : null;
}

export function ensureStyle(doc) {
  if (!doc || doc.getElementById('rb-style')) return;
  const st = doc.createElement('style');
  st.id = 'rb-style';
  st.textContent = CSS;
  (doc.head || doc.documentElement).appendChild(st);
}

const U = 'var(--u)';
const px = (n) => `calc(${n} * ${U})`;

export const CSS = `
.rb{--u:min(calc(100vh / 1080),calc(100vw / 1920));--ink:#F7F3EA;--mute:#C6CCDD;--gold:#F2C14E;--deep:#0B1024;--hair:rgba(242,193,78,.34);
position:relative;box-sizing:border-box;width:100%;height:100%;min-height:100%;display:flex;flex-direction:column;gap:${px(26)};
padding:${px(44)} ${px(72)} ${px(40)};color:var(--ink);font-size:${px(40)};line-height:1.25;overflow:hidden;font-variant-numeric:tabular-nums;
background:radial-gradient(90% 70% at 50% -18%,#21306A 0%,rgba(33,48,106,0) 62%),radial-gradient(50% 45% at 94% 110%,rgba(242,193,78,.13),rgba(242,193,78,0) 70%),radial-gradient(40% 40% at 0% 100%,rgba(155,81,224,.10),rgba(155,81,224,0) 70%),linear-gradient(180deg,#0C1329 0%,#070B17 100%)}
.rb *,.rb *::before,.rb *::after{box-sizing:border-box}
.rb::before{content:"";position:absolute;inset:0;pointer-events:none;opacity:.6;background-image:
radial-gradient(circle at 6% 14%,rgba(255,255,255,.55) 0 1.4px,transparent 2px),radial-gradient(circle at 17% 61%,rgba(255,255,255,.35) 0 1px,transparent 1.6px),
radial-gradient(circle at 29% 9%,rgba(255,255,255,.45) 0 1.2px,transparent 1.8px),radial-gradient(circle at 41% 88%,rgba(255,255,255,.3) 0 1px,transparent 1.6px),
radial-gradient(circle at 57% 6%,rgba(255,255,255,.5) 0 1.3px,transparent 1.9px),radial-gradient(circle at 68% 47%,rgba(255,255,255,.22) 0 1px,transparent 1.6px),
radial-gradient(circle at 79% 16%,rgba(255,255,255,.45) 0 1.4px,transparent 2px),radial-gradient(circle at 91% 66%,rgba(255,255,255,.3) 0 1px,transparent 1.6px),
radial-gradient(circle at 96% 8%,rgba(255,255,255,.4) 0 1.2px,transparent 1.8px),radial-gradient(circle at 3% 83%,rgba(255,255,255,.3) 0 1px,transparent 1.6px)}
.rb>*{position:relative}
.rb-top{display:flex;align-items:center;gap:${px(32)};min-height:${px(150)};flex:none}
.rb-top.is-3{display:grid;grid-template-columns:1fr auto 1fr}
.rb-top.is-3>:first-child{justify-self:start}
.rb-end{justify-self:end}
.rb-top.is-slim{min-height:${px(96)}}
.rb-kicker{font-size:${px(44)};font-weight:700;letter-spacing:.01em;white-space:nowrap}
.rb-of,.rb-dim{color:var(--mute);font-weight:600}
.rb-grow{flex:1}
.rb-pill{padding:${px(8)} ${px(30)};border:${px(3)} solid var(--gold);color:var(--gold);border-radius:999px;font-size:${px(40)};font-weight:700;white-space:nowrap}
.rb-ring{position:relative;width:${px(150)};height:${px(150)};flex:none}
.rb-ring svg{width:100%;height:100%;transform:rotate(-90deg);display:block}
.rb-ring circle{fill:none;stroke-width:9}
.rb-ring-bg{stroke:rgba(255,255,255,.13)}
.rb-ring-fg{stroke:var(--gold);stroke-linecap:round;stroke-dasharray:326.73;stroke-dashoffset:0;animation-name:rb-ring;animation-timing-function:linear;animation-fill-mode:forwards;transition:stroke .3s}
.rb-ring.is-urgent .rb-ring-fg{stroke:#FF6B6B}
.rb-ring.is-wait{animation:rb-wait 1.1s ease-in-out infinite}
@keyframes rb-wait{50%{opacity:.4}}
.rb-ring-n{position:absolute;inset:0;display:grid;place-items:center;font-size:${px(64)};font-weight:800}
.rb-main{flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:${px(16)}}
.rb-q{margin:0;font-size:${px(66)};font-weight:800;line-height:1.14;max-width:${px(1680)};text-wrap:balance}
.rb-q.is-small{font-size:${px(50)};line-height:1.18}
.rb-cap{font-size:${px(48)};font-weight:700;color:var(--mute);margin:0}
.rb-emoji{font-size:${px(150)};line-height:1.1;letter-spacing:.06em;font-family:"Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif}
.rb-emoji.is-small{font-size:${px(84)}}
.rb-audio{display:flex;align-items:center;gap:${px(22)};color:var(--gold);font-size:${px(44)};font-weight:700}
.rb-aud{position:relative;display:flex;justify-content:center}
.rb-aud.is-err .rb-audio{visibility:hidden}
.rb-err{display:none;position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);white-space:nowrap;font-size:${px(46)};font-weight:800;color:#fff;background:#C62828;border-radius:${px(20)};padding:${px(10)} ${px(32)};box-shadow:0 0 ${px(44)} rgba(229,57,53,.45)}
.rb-err.is-on{display:block}
.rb-err kbd{font:inherit;border:${px(3)} solid #ffffffaa;border-bottom-width:${px(6)};border-radius:${px(12)};padding:0 ${px(14)};margin:0 ${px(4)}}
.rb-eq{display:flex;align-items:flex-end;gap:${px(7)};height:${px(56)}}
.rb-eq i{display:block;width:${px(11)};height:100%;background:var(--gold);border-radius:${px(4)};transform-origin:bottom;animation:rb-eq 1s ease-in-out infinite}
.rb-eq i:nth-child(2){animation-delay:-.3s}.rb-eq i:nth-child(3){animation-delay:-.6s}.rb-eq i:nth-child(4){animation-delay:-.15s}
.rb-opts{display:grid;grid-template-columns:1fr 1fr;gap:${px(22)};flex:none}
.rb-opt{--c:#888;display:flex;align-items:center;gap:${px(26)};min-height:${px(138)};padding:${px(16)} ${px(30)} ${px(16)} ${px(18)};border-radius:${px(22)};
background:color-mix(in oklab,var(--c) 24%,var(--deep));border:${px(4)} solid var(--c);font-size:${px(48)};font-weight:700;line-height:1.15;transition:opacity .45s,filter .45s,transform .45s}
.rb-badge{flex:none;width:${px(100)};height:${px(100)};border-radius:${px(16)};background:var(--c);display:grid;place-items:center}
.rb-badge svg,.rb-mini svg{width:58%;height:58%;fill:#fff;display:block}
.rb-opt-t{flex:1;min-width:0;overflow-wrap:anywhere;text-align:left}
.rb-tick{flex:none;font-size:${px(70)};font-weight:800;line-height:1}
.rb-opts.is-reveal .rb-opt.is-wrong{opacity:.28;filter:saturate(.35)}
.rb-opts.is-reveal .rb-opt.is-right{background:color-mix(in oklab,var(--c) 46%,var(--deep));box-shadow:0 0 0 ${px(5)} #fff,0 0 ${px(80)} color-mix(in oklab,var(--c) 75%,transparent);transform:scale(1.015);animation:rb-pop .55s ease-out}
.rb-opts.is-compact .rb-opt{min-height:${px(112)};font-size:${px(44)}}
.rb-opts.is-compact .rb-badge{width:${px(80)};height:${px(80)}}
.rb-mini{--c:#888;flex:none;width:${px(54)};height:${px(54)};border-radius:${px(10)};background:var(--c);display:inline-grid;place-items:center}
.rb-foot{flex:none;display:flex;justify-content:center;align-items:center;gap:${px(20)};flex-wrap:wrap;min-height:${px(84)}}
.rb-chip{--tc:#888;display:inline-flex;align-items:center;gap:${px(16)};padding:${px(10)} ${px(30)} ${px(10)} ${px(22)};border-radius:999px;border:${px(3)} dashed color-mix(in oklab,var(--tc) 60%,transparent);background:rgba(255,255,255,.03);font-size:${px(40)};font-weight:700;color:var(--mute);transition:background .25s,border-color .25s,color .25s}
.rb-dot{flex:none;width:${px(26)};height:${px(26)};border-radius:50%;background:var(--tc)}
.rb-chip-mark{min-width:1em;text-align:center}
.rb-chip-mark::after{content:"…"}
.rb-chip.is-on{border-style:solid;border-color:var(--tc);background:color-mix(in oklab,var(--tc) 32%,var(--deep));color:var(--ink);animation:rb-pop .35s ease-out}
.rb-chip.is-on .rb-chip-mark::after{content:"✓"}
.rb-note{font-size:${px(40)};font-weight:700;color:var(--gold)}
.rb-hint{font-size:${px(34)};color:var(--mute);text-align:center;flex:none}
.rb-key{display:inline-grid;place-items:center;min-width:${px(48)};height:${px(48)};padding:0 ${px(8)};border-radius:${px(10)};border:${px(2)} solid currentColor;font-size:${px(32)};font-weight:700;line-height:1}
.rb-results{flex:none;display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);max-width:100%;gap:${px(20)}}
.rb-res{--tc:#888;display:flex;flex-direction:column;gap:${px(8)};padding:${px(14)} ${px(24)};border-radius:${px(20)};background:rgba(255,255,255,.04);border:${px(3)} solid color-mix(in oklab,var(--tc) 45%,transparent);font-size:${px(40)};font-weight:700;color:var(--mute);animation:rb-rise .5s both}
.rb-res.is-good{background:color-mix(in oklab,var(--tc) 30%,var(--deep));border-color:var(--tc);color:var(--ink)}
.rb-res-name{display:flex;align-items:center;gap:${px(14)};white-space:nowrap;overflow:hidden;color:var(--ink);min-width:0}
.rb-res-name span:last-child{overflow:hidden;text-overflow:ellipsis}
.rb-res-line{display:flex;align-items:center;gap:${px(14)};min-height:${px(56)}}
.rb-pts{margin-left:auto;color:var(--gold);font-weight:800;font-size:${px(48)};white-space:nowrap}
.rb-bolt{color:var(--gold)}
.rb-center{flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:${px(30)}}
.rb-eyebrow{font-size:${px(40)};letter-spacing:.24em;text-transform:uppercase;color:var(--gold);font-weight:700}
.rb-title{margin:0;font-size:${px(128)};font-weight:800;line-height:1.02;letter-spacing:-.015em;text-wrap:balance}
.rb-title.is-mid{font-size:${px(96)}}
.rb-orn{display:flex;align-items:center;gap:${px(24)};color:var(--gold);font-size:${px(40)}}
.rb-orn::before,.rb-orn::after{content:"";width:${px(200)};height:${px(2)};background:linear-gradient(90deg,transparent,var(--gold))}
.rb-orn::after{background:linear-gradient(270deg,transparent,var(--gold))}
.rb-sub{margin:0;font-size:${px(48)};color:var(--mute);font-weight:600;text-wrap:balance;max-width:${px(1500)}}
.rb-rules{display:flex;gap:${px(22)};flex-wrap:wrap;justify-content:center;max-width:${px(1700)}}
.rb-rule{padding:${px(20)} ${px(34)};border-radius:${px(22)};background:rgba(255,255,255,.05);border:${px(2)} solid var(--hair);font-size:${px(42)};font-weight:600}
.rb-rule b{color:var(--gold)}
.rb-table{display:flex;flex-direction:column;gap:${px(14)};width:min(100%,${px(1240)})}
.rb-row{--tc:#888;display:grid;grid-template-columns:${px(110)} 1fr auto;align-items:center;gap:${px(24)};min-height:${px(100)};padding:${px(12)} ${px(36)} ${px(12)} ${px(28)};border-radius:${px(22)};background:color-mix(in oklab,var(--tc) 18%,var(--deep));border-left:${px(12)} solid var(--tc);font-size:${px(52)};font-weight:700;text-align:left}
.rb-row .rb-place{color:var(--gold);font-weight:800}
.rb-row .rb-score{font-size:${px(60)};font-weight:800}
.rb-row.is-hidden{--tc:rgba(255,255,255,.18);background:rgba(255,255,255,.04);color:var(--mute)}
.rb-row.is-new{animation:rb-rise .8s cubic-bezier(.2,.8,.2,1) both}
.rb-row.is-winner{background:color-mix(in oklab,var(--gold) 20%,var(--deep));border-left-color:var(--tc);box-shadow:0 0 0 ${px(4)} var(--gold),0 0 ${px(90)} rgba(242,193,78,.45)}
.rb-row.is-small{min-height:${px(84)};font-size:${px(46)}}
.rb-row.is-small .rb-score{font-size:${px(52)}}
.rb-cols{flex:1;min-height:0;display:grid;grid-template-columns:${px(800)} 1fr;gap:${px(44)};align-items:center}
.rb-col{display:flex;flex-direction:column;gap:${px(22)};min-width:0}
.rb-label{font-size:${px(36)};letter-spacing:.18em;text-transform:uppercase;color:var(--gold);font-weight:700}
.rb-answer{--c:var(--gold);display:flex;align-items:center;gap:${px(26)};padding:${px(22)} ${px(30)};border-radius:${px(24)};background:color-mix(in oklab,var(--c) 40%,var(--deep));box-shadow:0 0 0 ${px(5)} #fff,0 0 ${px(70)} color-mix(in oklab,var(--c) 65%,transparent);font-size:${px(56)};font-weight:800;line-height:1.12;animation:rb-pop .55s ease-out}
.rb-answer.is-num{justify-content:center;font-size:${px(120)};padding:${px(16)} ${px(40)}}
.rb-order{display:flex;flex-direction:column;gap:${px(12)}}
.rb-order-row{--c:#888;display:flex;align-items:center;gap:${px(20)};padding:${px(12)} ${px(22)};border-radius:${px(18)};background:color-mix(in oklab,var(--c) 26%,var(--deep));border:${px(3)} solid var(--c);font-size:${px(40)};font-weight:700;line-height:1.12;animation:rb-rise .55s both}
.rb-order-t{flex:1;min-width:0}
.rb-year{flex:none;color:var(--gold);font-weight:800;font-size:${px(44)}}
.rb-order-n{flex:none;width:${px(56)};color:var(--gold);font-weight:800;font-size:${px(52)}}
.rb-bets{display:grid;grid-template-columns:minmax(0,1fr) ${px(130)} ${px(90)} ${px(130)} ${px(160)};align-items:center;column-gap:${px(14)};row-gap:${px(14)}}
.rb-bets .rb-th{font-size:${px(30)};color:var(--mute);font-weight:600;text-align:center;white-space:nowrap}
.rb-bets .rb-th:first-child{text-align:left}
.rb-cell{--tc:#888;min-height:${px(92)};display:flex;align-items:center;justify-content:center;font-size:${px(48)};font-weight:800;background:color-mix(in oklab,var(--tc) 14%,var(--deep));animation:rb-rise .5s both}
.rb-cell.is-team{justify-content:flex-start;gap:${px(16)};padding:0 ${px(12)} 0 ${px(22)};border-radius:${px(20)} 0 0 ${px(20)};border-left:${px(10)} solid var(--tc);overflow:hidden;white-space:nowrap;font-size:${px(44)}}
.rb-cell.is-team span:last-child{overflow:hidden;text-overflow:ellipsis}
.rb-cell.is-last{border-radius:0 ${px(20)} ${px(20)} 0}
.rb-cell.is-good{color:#7BE495}
.rb-cell.is-bad{color:#FF8A8A}
.rb-confetti{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:5}
.rb-crown{font-size:${px(64)};line-height:1}
.rb-pill.is-soft{border-style:dashed;color:var(--mute);border-color:var(--mute)}
.rb-howto{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:${px(90)};align-items:center;padding:0 ${px(40)} 0 ${px(20)}}
.rb-howto-l{display:flex;flex-direction:column;align-items:flex-start;gap:${px(22)};text-align:left;min-width:0}
.rb-howto-l .rb-title{font-size:${px(110)}}
.rb-howto-l .rb-sub{max-width:${px(1080)};font-size:${px(42)}}
.rb-howto-l .rb-label{margin-top:${px(12)}}
.rb-howto-l .rb-table{width:min(100%,${px(980)})}
.rb-steps{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:${px(16)}}
.rb-step{display:flex;align-items:center;gap:${px(24)};font-size:${px(46)};font-weight:700;line-height:1.2}
.rb-step b{color:var(--gold)}
.rb-step-n{flex:none;width:${px(66)};height:${px(66)};border-radius:50%;background:var(--gold);color:var(--deep);display:grid;place-items:center;font-size:${px(38)};font-weight:800}
.rb-flow{margin:0;font-size:${px(44)};font-weight:800;line-height:1.2;white-space:nowrap}
.rb-flow i{font-style:normal;color:var(--gold);margin:0 ${px(10)}}
.rb-flow b,.rb-sub b{color:var(--gold)}
.rb-stands{display:flex;flex-wrap:wrap;gap:${px(14)}}
.rb-stand{--tc:#888;display:inline-flex;align-items:center;gap:${px(14)};padding:${px(10)} ${px(26)} ${px(10)} ${px(20)};border-radius:${px(18)};background:color-mix(in oklab,var(--tc) 18%,var(--deep));border-left:${px(8)} solid var(--tc);font-size:${px(38)};font-weight:700}
.rb-stand .rb-place{color:var(--gold);font-weight:800}
.rb-stand b{margin-left:${px(6)};font-size:${px(42)}}
.rb-phone{position:relative;flex:none;width:${px(380)};height:${px(700)};border-radius:${px(60)};background:linear-gradient(180deg,#141B3A,#0B1024);border:${px(10)} solid #2C365F;
box-shadow:0 0 0 ${px(3)} rgba(242,193,78,.4),0 ${px(30)} ${px(90)} rgba(0,0,0,.6);padding:${px(58)} ${px(22)} ${px(30)};display:flex;flex-direction:column;gap:${px(16)};transform:rotate(-3deg)}
.rb-phone::before{content:"";position:absolute;top:${px(18)};left:50%;transform:translateX(-50%);width:${px(110)};height:${px(20)};border-radius:999px;background:#2C365F}
.rb-ph-head{font-size:${px(30)};font-weight:800;text-align:center;color:var(--ink)}
.rb-ph-grid{flex:1;display:grid;grid-template-columns:1fr 1fr;grid-auto-rows:1fr;gap:${px(14)}}
.rb-ph-btn{--c:#888;position:relative;border-radius:${px(22)};background:var(--c);display:grid;place-items:center}
.rb-ph-btn svg{width:48%;height:48%;fill:#fff;display:block}
.rb-ph-k{font-size:${px(24)};letter-spacing:.18em;text-transform:uppercase;color:var(--gold);text-align:center;font-weight:700;margin-top:${px(10)}}
.rb-ph-topic{font-size:${px(46)};font-weight:800;text-align:center;line-height:1.1}
.rb-ph-mute{font-size:${px(26)};color:var(--mute);text-align:center;font-weight:600}
.rb-ph-bets{display:grid;grid-template-columns:repeat(3,1fr);gap:${px(14)};margin-top:${px(10)}}
.rb-ph-bet{position:relative;aspect-ratio:1;border-radius:${px(22)};background:#1D2650;border:${px(3)} solid var(--gold);display:grid;place-items:center;font-size:${px(64)};font-weight:800;color:var(--ink)}
.rb-ph-grow{flex:1}
.rb-phone.is-bet{height:${px(620)}}
.rb-ph-mute.is-small{font-size:${px(23)};margin-top:${px(8)}}
.rb-ph-btn.is-tap::after,.rb-ph-bet.is-tap::after{content:"";position:absolute;left:50%;top:50%;width:${px(70)};height:${px(70)};margin:${px(-35)} 0 0 ${px(-35)};border-radius:50%;
background:rgba(255,255,255,.55);box-shadow:0 0 0 ${px(4)} rgba(255,255,255,.8);animation:rb-tap 2.2s ease-out infinite}
.rb-go{flex:none;text-align:center;font-size:${px(52)};font-weight:800;color:var(--gold)}
.rb-go .rb-dim{font-size:${px(34)};margin-left:${px(18)}}
.rb-toast{position:absolute;left:50%;bottom:${px(24)};transform:translateX(-50%);z-index:6;padding:${px(14)} ${px(34)};border-radius:999px;background:rgba(11,16,36,.92);border:${px(2)} solid var(--hair);font-size:${px(36)};font-weight:700;color:var(--ink);white-space:nowrap;animation:rb-rise .3s both}
.rb-ring.is-held{opacity:.8}
.rb-ring-p{position:absolute;left:0;right:0;bottom:${px(30)};text-align:center;font-size:${px(17)};font-weight:800;letter-spacing:.04em;text-transform:uppercase;color:var(--gold)}
.rb-ring.is-held .rb-ring-n{padding-bottom:${px(14)}}
.rb-chip-bet{flex:none;min-width:${px(54)};padding:0 ${px(12)};border-radius:${px(12)};background:var(--gold);color:var(--deep);font-weight:800;text-align:center}
.rb-chip-bet:empty{display:none}
.rb-warn{display:flex;align-items:center;gap:${px(18)};padding:${px(14)} ${px(26)};border-radius:${px(20)};border:${px(3)} solid var(--gold);background:rgba(242,193,78,.1);font-size:${px(38)};font-weight:700;line-height:1.2}
.rb-warn b{color:var(--gold)}
.rb-r5 .rb-step{font-size:${px(40)}}
.rb-r5 .rb-step-n{width:${px(58)};height:${px(58)};font-size:${px(34)}}
.rb-r5 .rb-howto-l .rb-title{font-size:${px(92)}}
.rb-howto.is-pbet .rb-phone.is-bet{height:${px(560)};width:${px(350)}}
.rb-ph-ords{flex:1;display:flex;flex-direction:column;gap:${px(12)};justify-content:center}
.rb-ph-ord{position:relative;display:flex;align-items:center;gap:${px(14)};min-height:${px(76)};padding:0 ${px(16)};border-radius:${px(18)};background:#1D2650;border:${px(3)} solid #3A4677;font-size:${px(36)};font-weight:800;color:var(--ink)}
.rb-ph-ord b{flex:none;width:${px(48)};height:${px(48)};border-radius:50%;display:grid;place-items:center;background:rgba(255,255,255,.08);font-size:${px(30)}}
.rb-ph-ord.is-on{border-color:var(--gold)}
.rb-ph-ord.is-on b{background:var(--gold);color:var(--deep)}
.rb-ph-done{display:block;text-align:center;padding:${px(12)};border-radius:${px(18)};background:var(--gold);color:var(--deep);font-size:${px(32)};font-weight:800;opacity:.55}
.rb-ph-ord.is-tap::after{content:"";position:absolute;left:50%;top:50%;width:${px(70)};height:${px(70)};margin:${px(-35)} 0 0 ${px(-35)};border-radius:50%;
background:rgba(255,255,255,.55);box-shadow:0 0 0 ${px(4)} rgba(255,255,255,.8);animation:rb-tap 2.2s ease-out infinite}
@keyframes rb-tap{0%{transform:scale(.4);opacity:0}15%{opacity:1}60%{transform:scale(1.25);opacity:0}100%{opacity:0}}
@keyframes rb-ring{to{stroke-dashoffset:326.73}}
@keyframes rb-pop{0%{transform:scale(.94)}55%{transform:scale(1.04)}100%{transform:scale(1)}}
@keyframes rb-rise{from{opacity:0;transform:translateY(${px(36)})}to{opacity:1;transform:none}}
@keyframes rb-eq{0%,100%{transform:scaleY(.3)}50%{transform:scaleY(1)}}
`;
