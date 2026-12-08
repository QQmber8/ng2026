// Round 3, candidate B — «Живая картина». A famous painting appears on the TV; all teams
// at once recreate it with people and things at hand in 90 s; «Стоп! Замри!» — photos go
// to the family chat (not into the game); the host gives each team 0–3 stars.
// Pure part (init/reduce/done/publicPhone/publicHost) runs in Node; render() needs a DOM.

export const id = 'r3t';
export const title = 'Живая картина';
export const usesPhones = false;
// Keys 1–4 are taken by the round (checked by the shell before its own 1–4 = +1):
// on the scoring screen they cycle a team's stars 0→1→2→3→0.
export const keys = {
  ' ': 'r3t/next', 'Enter': 'r3t/next',
  '1': 'r3t/award1', '2': 'r3t/award2', '3': 'r3t/award3', '4': 'r3t/award4',
};

export const POSE_MS = 90000;
export const MAX_STARS = 3;
const STEP_GUARD_MS = 700;           // Space twice in a row = one step
const EARLY_STOP_MS = 1500;          // Space stops the timer early, but not right after the start

function cleanItem(x) {
  return {
    title: String(x.title ?? '').trim(), author: String(x.author ?? '').trim(), year: String(x.year ?? '').trim(),
    hint: String(x.hint ?? '').trim(), file: String(x.file ?? '').trim(),
    src: String(x.src ?? ''), licence: String(x.licence ?? ''),
  };
}

export function init(content) {
  const src = content && Array.isArray(content.items) ? content.items : [];
  const items = src.filter(x => x && String(x.title ?? '').trim() && String(x.file ?? '').trim()).map(cleanItem);
  return {
    v: 1, items,
    phase: 'intro',            // intro | pose | freeze | score | final
    pi: 0, startAt: null, deadline: null, freezeAt: null, lastAt: null,
    awards: {},                // stars for the current painting: {teamId: 0..3}
    results: [],               // [{pi, awards}] for scored paintings
  };
}

export function tally(rs) {
  const t = {};
  for (const r of rs.results) for (const [team, n] of Object.entries(r.awards)) t[team] = (t[team] || 0) + n;
  return t;
}

const startPose = (rs, pi, now) => ({ ...rs, phase: 'pose', pi, startAt: now, deadline: now + POSE_MS, freezeAt: null, awards: {}, lastAt: now });
const freeze = (rs, now) => ({ ...rs, phase: 'freeze', freezeAt: now, lastAt: now });

export function reduce(rs, action, ctx = {}) {
  const none = { rs, score: [] };
  if (!rs || !action || typeof action.type !== 'string' || !action.type.startsWith('r3t/')) return none;
  const t = action.type.slice(4);
  const now = Number(ctx && ctx.now) || 0;
  const teams = ctx && Array.isArray(ctx.teams) ? ctx.teams : [];
  const tooSoon = ms => rs.lastAt != null && now - rs.lastAt < ms;

  if (rs.phase === 'intro') {
    if (t !== 'next' || !rs.items.length) return none;
    return { rs: { ...startPose(rs, 0, now), results: [] }, score: [] };
  }
  if (rs.phase === 'pose') {
    if (t === 'tick') return now < rs.deadline ? none : { rs: freeze(rs, now), score: [] };
    if (t === 'next' && now - rs.startAt >= EARLY_STOP_MS) return { rs: freeze(rs, now), score: [] };
    return none;
  }
  if (rs.phase === 'freeze') {
    if (t !== 'next' || tooSoon(STEP_GUARD_MS)) return none;
    return { rs: { ...rs, phase: 'score', awards: {}, lastAt: now }, score: [] };
  }
  if (rs.phase === 'score') {
    const m = /^award([1-4])?$/.exec(t);
    if (m) {
      const team = m[1] ? (teams[Number(m[1]) - 1] || {}).id : action.team;
      if (!teams.some(x => x.id === team)) return none;
      const n = ((rs.awards[team] || 0) + 1) % (MAX_STARS + 1);
      return { rs: { ...rs, awards: { ...rs.awards, [team]: n } }, score: [] };
    }
    if (t !== 'next' || tooSoon(STEP_GUARD_MS)) return none;
    // points are given when the host leaves the scoring screen
    const it = rs.items[rs.pi];
    const awards = {};
    for (const [team, n] of Object.entries(rs.awards)) if (n > 0) awards[team] = n;
    const score = Object.entries(awards).map(([team, pts]) => ({ team, pts, note: `живая картина: «${it.title}»` }));
    const next = { ...rs, results: rs.results.concat([{ pi: rs.pi, awards }]) };
    if (rs.pi + 1 >= rs.items.length) return { rs: { ...next, phase: 'final', awards: {}, lastAt: now }, score };
    return { rs: startPose(next, rs.pi + 1, now), score };
  }
  return none;
}

export function done(rs) { return !!rs && rs.phase === 'final'; }

const PHONE_TEXT = {
  intro: 'Живая картина — смотрите на экран',
  pose: 'Повторите картину с экрана всей командой! 90 секунд',
  freeze: 'Замри! Фото — в семейный чат',
  score: 'Ведущий ставит звёзды',
  final: 'Живая картина окончена — итоги на экране',
};
export function publicPhone(rs) {
  return { view: 'wait', text: PHONE_TEXT[rs && rs.phase] || PHONE_TEXT.intro };
}

// Host remote: nothing secret here (the painting is on the TV anyway). `q` = the title,
// so the generic remote panel shows it before the shell gets a dedicated panel.
export function publicHost(rs, ctx) {
  if (!rs) return null;
  const it = rs.phase !== 'intro' && rs.phase !== 'final' ? rs.items[rs.pi] : null;
  const now = Number(ctx && ctx.now) || 0;
  return {
    view: 'tableau', phase: rs.phase, idx: it ? rs.pi + 1 : 0, count: rs.items.length,
    title: it ? it.title : null, q: it ? it.title : null, author: it ? it.author : null,
    msLeft: rs.phase === 'pose' ? Math.max(0, rs.deadline - now) : null,
    awards: { ...rs.awards }, tally: tally(rs),
  };
}

// ---------------------------------------------------------------- render (browser only)

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// content paths are relative to the site root; this file is js/rounds/
function imgUrl(file) {
  if (/^https?:\/\//i.test(file)) return file;
  try { return new URL('../../' + file.replace(/^\/+/, ''), import.meta.url).href; } catch { return file; }
}

const CSS = `
.ngr3t{--gold:#F2C14E;--ink:#F7F4EC;--mute:#C5CBDC;--bg:#0A0F1E;container-type:size;position:relative;width:100%;height:100%;min-height:100%;overflow:hidden;color:var(--ink);
background:radial-gradient(70% 60% at 90% -10%,rgba(242,193,78,.13),transparent 60%),radial-gradient(60% 70% at -10% 115%,rgba(155,81,224,.16),transparent 60%),linear-gradient(180deg,#0C1226 0%,#070A15 100%);font-family:inherit;line-height:1.15}
.ngr3t *{box-sizing:border-box}
.ngr3t .w{--u:min(calc(100cqw / 1920),calc(100cqh / 988));position:relative;height:100%;display:flex;flex-direction:column;padding:calc(var(--u)*40) calc(var(--u)*72) calc(var(--u)*36)}
.ngr3t .hd{display:flex;justify-content:space-between;align-items:baseline;font-size:calc(var(--u)*40);color:var(--mute)}
.ngr3t .kick{color:var(--gold);letter-spacing:.14em;text-transform:uppercase;font-weight:700}
.ngr3t .sc{flex:1;display:flex;align-items:center;justify-content:center;min-height:0}
.ngr3t .scene{width:100%;text-align:center;animation:ngr3tin .45s cubic-bezier(.2,.8,.2,1) both}
@keyframes ngr3tin{from{opacity:0;transform:translateY(calc(var(--u)*22)) scale(.985)}to{opacity:1;transform:none}}
.ngr3t .h1{font-size:calc(var(--u)*150);font-weight:800;line-height:1;color:var(--gold);text-shadow:0 0 calc(var(--u)*60) #F2C14E55}
.ngr3t .rule{font-size:calc(var(--u)*52);font-weight:600;max-width:calc(var(--u)*1600);margin:calc(var(--u)*36) auto 0;text-wrap:balance;line-height:1.25}
.ngr3t .hint{margin-top:calc(var(--u)*34);font-size:calc(var(--u)*40);color:var(--mute)}
.ngr3t .warn{margin-top:calc(var(--u)*26);font-size:calc(var(--u)*40);color:#FF8A80}
.ngr3t kbd{font:inherit;font-weight:700;color:var(--ink);border:calc(var(--u)*3) solid #ffffff55;border-bottom-width:calc(var(--u)*6);border-radius:calc(var(--u)*14);padding:0 calc(var(--u)*16);margin:0 calc(var(--u)*6)}
.ngr3t .stars-demo{font-size:calc(var(--u)*90);color:var(--gold);letter-spacing:.1em;margin-top:calc(var(--u)*20)}
.ngr3t .pose{display:flex;align-items:center;justify-content:center;gap:calc(var(--u)*48);height:100%}
.ngr3t .pic{display:flex;flex-direction:column;align-items:center;gap:calc(var(--u)*18);min-width:0}
.ngr3t .frame{position:relative;padding:calc(var(--u)*14);border-radius:calc(var(--u)*10);background:linear-gradient(135deg,#7A5A1E,#F2C14E 30%,#8C6420 55%,#E8B84A 80%,#6B4E18);box-shadow:0 calc(var(--u)*30) calc(var(--u)*90) #000a,0 0 calc(var(--u)*80) #F2C14E33}
.ngr3t .frame img{display:block;max-width:var(--mw);max-height:var(--mh);width:auto;height:auto;border-radius:calc(var(--u)*4);background:#111}
.ngr3t .pcap{font-size:calc(var(--u)*44);font-weight:800;text-wrap:balance;max-width:var(--mw);line-height:1.15}
.ngr3t .pcap .by{display:block;font-size:calc(var(--u)*34);font-weight:600;color:var(--mute);margin-top:calc(var(--u)*4)}
.ngr3t .side{width:calc(var(--u)*390);flex:none;display:flex;flex-direction:column;align-items:center;gap:calc(var(--u)*26)}
.ngr3t .ring{--p:1;position:relative;width:calc(var(--u)*320);height:calc(var(--u)*320);border-radius:50%;display:grid;place-items:center;background:conic-gradient(var(--gold) calc(var(--p)*360deg),#ffffff14 0);box-shadow:0 0 calc(var(--u)*70) #F2C14E44}
.ngr3t .ring::before{content:"";position:absolute;inset:calc(var(--u)*20);border-radius:50%;background:#0B1022}
.ngr3t .ring b{position:relative;font-size:calc(var(--u)*170);font-weight:800;line-height:1;font-variant-numeric:tabular-nums}
.ngr3t .ring.low b{color:#FF6B5E;animation:ngr3tpulse 1s ease-in-out infinite}
@keyframes ngr3tpulse{50%{transform:scale(1.08)}}
.ngr3t .side-cap{max-width:100%;font-size:calc(var(--u)*40);margin-top:calc(var(--u)*10);padding-top:calc(var(--u)*22);border-top:calc(var(--u)*3) solid #F2C14E44}
.ngr3t .side .l{font-size:calc(var(--u)*40);color:var(--mute);font-weight:700;text-wrap:balance}
.ngr3t .side .hintp{font-size:calc(var(--u)*38);font-weight:700;text-wrap:balance;line-height:1.2}
.ngr3t .stop{font-size:calc(var(--u)*100);font-weight:900;line-height:.98;color:var(--gold);text-shadow:0 0 calc(var(--u)*50) #F2C14E88;animation:ngr3tstop .6s cubic-bezier(.2,1.6,.4,1) both}
@keyframes ngr3tstop{from{transform:scale(2.2);opacity:0}to{transform:none;opacity:1}}
.ngr3t .flash{position:absolute;inset:0;background:#fff;pointer-events:none;z-index:5;animation:ngr3tflash .9s ease-out both}
@keyframes ngr3tflash{from{opacity:.85}to{opacity:0}}
.ngr3t .scoregrid{display:flex;align-items:center;justify-content:center;gap:calc(var(--u)*60)}
.ngr3t .trs{display:flex;flex-direction:column;gap:calc(var(--u)*20);width:calc(var(--u)*900)}
.ngr3t .tr{--c:#888;display:flex;align-items:center;gap:calc(var(--u)*24);padding:calc(var(--u)*12) calc(var(--u)*28);border-radius:calc(var(--u)*28);background:color-mix(in oklab,var(--c) 16%,#0A0F1E);border:calc(var(--u)*4) solid color-mix(in oklab,var(--c) 65%,transparent);font-size:calc(var(--u)*54);font-weight:800}
.ngr3t .tr .key{display:grid;place-items:center;width:calc(var(--u)*70);height:calc(var(--u)*70);border-radius:calc(var(--u)*16);background:var(--c);color:#0A0F1E;font-size:calc(var(--u)*46);flex:none}
.ngr3t .tr .nm{flex:1;text-align:left;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ngr3t .st{display:flex;gap:calc(var(--u)*6);font-size:calc(var(--u)*84);line-height:1}
.ngr3t .st i{font-style:normal;color:#ffffff26;transition:color .2s,transform .25s,text-shadow .2s}
.ngr3t .st i.on{color:var(--gold);text-shadow:0 0 calc(var(--u)*24) #F2C14E99;transform:scale(1.06)}
.ngr3t .tot{font-size:calc(var(--u)*80);color:var(--gold);font-variant-numeric:tabular-nums;min-width:calc(var(--u)*100);text-align:right}
.ngr3t .thumbs{display:flex;justify-content:center;gap:calc(var(--u)*24);margin-top:calc(var(--u)*22)}
.ngr3t .thumbs img{height:calc(var(--u)*130);width:auto;border-radius:calc(var(--u)*8);border:calc(var(--u)*4) solid #F2C14E88}
.ngr3t .rows{display:flex;flex-direction:column;gap:calc(var(--u)*16);margin:calc(var(--u)*26) auto 0;width:calc(var(--u)*1200)}
.ngr3t .rows .tr.win{box-shadow:0 0 0 calc(var(--u)*6) var(--gold),0 0 calc(var(--u)*60) #F2C14E66}
.ngr3t .per{font-size:calc(var(--u)*36);color:var(--mute);font-weight:700;font-variant-numeric:tabular-nums}
`;

function ensureStyle() {
  if (typeof document === 'undefined' || document.getElementById('ngr3t-style')) return;
  const st = document.createElement('style'); st.id = 'ngr3t-style'; st.textContent = CSS;
  document.head.appendChild(st);
}

const starsHtml = n => `<span class="st">${Array.from({ length: MAX_STARS }, (_, k) => `<i class="${k < n ? 'on' : ''}">★</i>`).join('')}</span>`;

function figure(it, mw, mh, caption = true) {
  return `<div class="pic" style="--mw:calc(var(--u)*${mw});--mh:calc(var(--u)*${mh})"><div class="frame"><img src="${esc(imgUrl(it.file))}" alt="${esc(it.title)}" decoding="async"></div>
${caption ? `<div class="pcap">«${esc(it.title)}»<span class="by">${esc(it.author)}${it.year ? `, ${esc(it.year)}` : ''}</span></div>` : ''}</div>`;
}

function sceneHTML(rs, ctx) {
  const teams = ctx && Array.isArray(ctx.teams) ? ctx.teams : [];
  if (rs.phase === 'intro') {
    return `<div class="h1">Живая картина</div>
<div class="rule">На экране — картина. Все команды разом повторяют её собой и тем, что под рукой: ${POSE_MS / 1000} секунд, потом «Замри!» и фото в семейный чат.</div>
<div class="stars-demo">★★★</div>
<div class="hint">Ведущий даёт каждой команде до ${MAX_STARS} звёзд · картин: ${rs.items.length}</div>
${rs.items.length ? '<div class="hint"><kbd>Пробел</kbd> — первая картина</div>' : '<div class="warn">Нет картин (content/tableau.json)</div>'}`;
  }
  if (rs.phase === 'final') {
    const t = tally(rs);
    const rows = teams.map(x => ({ x, p: t[x.id] || 0 })).sort((a, b) => b.p - a.p);
    const top = rows.length ? rows[0].p : 0;
    const per = x => rs.results.map(r => r.awards[x.id] || 0).join(' · ');
    return `<div class="h1" style="font-size:calc(var(--u)*120)">Итоги</div>
<div class="thumbs">${rs.items.map(it => `<img src="${esc(imgUrl(it.file))}" alt="${esc(it.title)}">`).join('')}</div>
<div class="rows">${rows.map(r => `<div class="tr${r.p === top && top > 0 ? ' win' : ''}" style="--c:${esc(r.x.color)}"><span class="nm">${r.p === top && top > 0 ? '👑 ' : ''}${esc(r.x.name)}</span><span class="per">${per(r.x)}</span><span class="tot">★ ${r.p}</span></div>`).join('')}</div>`;
  }
  const it = rs.items[rs.pi];
  if (rs.phase === 'pose' || rs.phase === 'freeze') {
    const side = rs.phase === 'pose'
      ? `<div class="ring" data-ring><b data-left>${POSE_MS / 1000}</b></div>${it.hint ? `<div class="hintp">${esc(it.hint)}</div>` : ''}`
      : `<div class="stop">Стоп!<br>Замри!</div><div class="hintp">📸 Фото — в семейный чат</div><div class="l" style="margin-top:calc(var(--u)*20);white-space:nowrap"><kbd>Пробел</kbd> — звёзды</div>`;
    const cap = `<div class="pcap side-cap">«${esc(it.title)}»<span class="by">${esc(it.author)}${it.year ? `, ${esc(it.year)}` : ''}</span></div>`;
    return `<div class="pose">${figure(it, 1290, 800, false)}<div class="side">${side}${cap}</div></div>${rs.phase === 'freeze' ? '<div class="flash"></div>' : ''}`;
  }
  // score: painting small + team rows with stars (stars change in place, see paintStars)
  const last = rs.pi + 1 >= rs.items.length;
  const rows = teams.map((x, k) => `<div class="tr" data-team="${esc(x.id)}" style="--c:${esc(x.color)}"><span class="key">${k + 1}</span><span class="nm">${esc(x.name)}</span>${starsHtml(0)}</div>`).join('');
  return `<div class="scoregrid">${figure(it, 760, 560)}<div class="trs">${rows}</div></div>
<div class="hint"><kbd>1</kbd>–<kbd>${Math.max(1, Math.min(4, teams.length))}</kbd> звёзды команде · <kbd>Пробел</kbd> — ${last ? 'итоги' : 'следующая картина'}</div>`;
}

function paintStars(m) {
  const rs = m.rs;
  if (rs.phase !== 'score') return;
  m.root.querySelectorAll('.tr[data-team]').forEach(row => {
    const n = rs.awards[row.dataset.team] || 0;
    row.querySelectorAll('.st i').forEach((s, k) => s.classList.toggle('on', k < n));
  });
}

function paintClock(m) {
  const rs = m.rs;
  if (!rs || rs.phase !== 'pose') return;
  const ring = m.root.querySelector('[data-ring]');
  const num = m.root.querySelector('[data-left]');
  if (!ring || !num) return;
  const now = m.api && typeof m.api.now === 'function' ? m.api.now() : Date.now();
  const left = Math.max(0, rs.deadline - now);
  const s = String(Math.ceil(left / 1000));
  if (num.textContent !== s) num.textContent = s;
  ring.style.setProperty('--p', (left / POSE_MS).toFixed(4));
  ring.classList.toggle('low', left > 0 && left <= 10000);
}

export function render(el, rs, ctx = {}, api = {}) {
  if (!el || !rs) return;
  ensureStyle();
  let m = el.__ngR3t;
  if (!m || !el.contains(m.root)) {
    el.innerHTML = '';
    const root = document.createElement('div');
    root.className = 'ngr3t';
    root.innerHTML = '<div class="w"><div class="hd"><span class="kick">Живая картина</span><span data-prog></span></div><div class="sc"></div></div>';
    el.appendChild(root);
    m = el.__ngR3t = { root, prog: root.querySelector('[data-prog]'), sc: root.querySelector('.sc'), html: null, timer: null, pre: [] };
    root.addEventListener('click', e => {
      const b = e.target.closest('.tr[data-team]');
      if (b && m.api && typeof m.api.dispatch === 'function' && m.rs && m.rs.phase === 'score') m.api.dispatch({ type: 'r3t/award', team: b.dataset.team });
    });
    const win = root.ownerDocument.defaultView;
    m.timer = win.setInterval(() => {
      if (!root.isConnected) { win.clearInterval(m.timer); return; }
      paintClock(m);
    }, 200);
    // warm the cache so a painting appears at once when its timer starts
    if (typeof win.Image === 'function') m.pre = rs.items.map(it => { const im = new win.Image(); im.src = imgUrl(it.file); return im; });
  }
  m.api = api;
  m.rs = rs;
  const prog = rs.phase === 'intro' || rs.phase === 'final' ? '' : `картина ${rs.pi + 1} из ${rs.items.length}`;
  if (m.prog.textContent !== prog) m.prog.textContent = prog;
  const html = sceneHTML(rs, ctx);
  if (m.html !== html) { m.html = html; m.sc.innerHTML = `<div class="scene">${html}</div>`; }
  paintStars(m);
  paintClock(m);
}
