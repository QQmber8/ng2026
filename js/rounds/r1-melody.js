// Round 1 — «Угадай мелодию». Whole teams shout answers; host awards points.
// Pure part (init/reduce/done/publicPhone/publicHost) runs in Node; render() needs a DOM.
import { musicTrouble } from './ui-b.js';
export { musicTrouble, SILENT_MS } from './ui-b.js';

export const id = 'r1';
export const title = 'Угадай мелодию';
export const usesPhones = false;
export const keys = {
  ' ': 'r1/next', 'Enter': 'r1/next',
  'r': 'r1/replay', 'R': 'r1/replay', 'к': 'r1/replay', 'К': 'r1/replay',
  'x': 'r1/spare', 'X': 'r1/spare', 'ч': 'r1/spare', 'Ч': 'r1/spare',
};

export const DEFAULT_DUR = 12;          // seconds of a clip
export const REVEAL_EXTEND_MS = 8000;   // music keeps playing on the answer screen
export const STEP_GUARD_MS = 700;       // a second "next" this soon after a step is a double press: ignored

const PHONE_TEXT = 'Угадай мелодию — отвечайте вслух';

function cleanSong(s) {
  const dur = Number(s.dur);
  return {
    title: String(s.title ?? ''), artist: String(s.artist ?? ''), year: s.year ?? '',
    lang: s.lang ?? '', yt: String(s.yt ?? ''), start: Number(s.start) || 0,
    dur: dur > 0 ? dur : DEFAULT_DUR, alts: Array.isArray(s.alts) ? s.alts.slice() : [],
  };
}

export function init(content) {
  const sections = [];
  const src = content && Array.isArray(content.sections) ? content.sections : [];
  for (const sec of src) {
    const all = sec && Array.isArray(sec.songs) ? sec.songs.filter(Boolean) : [];
    const songs = all.filter(s => !s.spare).map(cleanSong);
    const spares = all.filter(s => s.spare).map(cleanSong);
    if (songs.length) sections.push({ title: String(sec.title ?? ''), songs, spares });
  }
  return {
    v: 1, sections, si: 0, ki: 0,
    phase: sections.length ? 'section' : 'end',   // section | ready | playing | reveal | end
    awarded: [], playAt: null, deadline: null, timeUp: false, revealAt: null, plays: 0,
    at: null,                                     // ctx.now of the last "next" step (double-press guard)
    alt: 0,                                       // X while playing: index of the recording in [yt, ...alts]
    failed: null,                                 // runTok of a play where every recording failed (from render)
    results: [],                                  // [{si, ki, title, artist, teams}]
  };
}

export function currentSong(rs) {
  const sec = rs && rs.sections[rs.si];
  return sec ? sec.songs[rs.ki] || null : null;
}

// alt = which recording to start from (0 = main, 1 = first alt …); later ones stay as automatic fallbacks
export function clipOf(song, alt = 0) {
  const ids = [song.yt, ...song.alts];
  const k = Math.max(0, Math.min(Number(alt) || 0, ids.length - 1));
  return { yt: ids[k], start: song.start, dur: song.dur, alts: ids.slice(k + 1) };
}

// one play request (Space / R / X): the music side effect and the "all recordings failed" report use it
export function runTok(rs) { return `${rs.playAt}|${rs.plays || 0}`; }

// recordings X can still try; none once the music reported that this play failed on every recording
export function altsLeft(rs, song = currentSong(rs)) {
  if (!song || rs.failed === runTok(rs)) return 0;
  return Math.max(0, song.alts.length - (rs.alt || 0));
}

function teamOk(team, ctx) {
  if (typeof team !== 'string' || !team) return false;
  const teams = ctx && Array.isArray(ctx.teams) ? ctx.teams : [];
  return teams.length === 0 || teams.some(t => t.id === team);
}

function advance(rs) {
  const sec = rs.sections[rs.si];
  const base = { awarded: [], playAt: null, deadline: null, timeUp: false, revealAt: null, alt: 0, failed: null };
  if (rs.ki + 1 < sec.songs.length) return { ...rs, ...base, ki: rs.ki + 1, phase: 'ready' };
  if (rs.si + 1 < rs.sections.length) return { ...rs, ...base, si: rs.si + 1, ki: 0, phase: 'section' };
  return { ...rs, ...base, phase: 'end' };
}

export function reduce(rs, action, ctx = {}) {
  const none = { rs, score: [] };
  if (!rs || !action || typeof action.type !== 'string' || !action.type.startsWith('r1/')) return none;
  const t = action.type.slice(3);
  const now = Number(ctx && ctx.now) || 0;
  const song = currentSong(rs);

  if (t === 'next') {
    // double Space (or keyboard + remote): a step within STEP_GUARD_MS of the previous one is ignored
    if (rs.at != null && now - rs.at >= 0 && now - rs.at < STEP_GUARD_MS) return none;
    if (rs.phase === 'section') return { rs: { ...rs, phase: 'ready', at: now }, score: [] };
    if (rs.phase === 'ready' && song) {
      return { rs: { ...rs, phase: 'playing', at: now, playAt: now, plays: (rs.plays || 0) + 1, deadline: now + song.dur * 1000, timeUp: false }, score: [] };
    }
    if (rs.phase === 'playing') return { rs: { ...rs, phase: 'reveal', at: now, revealAt: now }, score: [] };
    if (rs.phase === 'reveal' && song) {
      const sec = rs.sections[rs.si];
      const note = `${sec.title} · ${song.title}`;
      const score = rs.awarded.map(team => ({ team, pts: 1, note }));
      const results = rs.results.concat([{ si: rs.si, ki: rs.ki, title: song.title, artist: song.artist, teams: rs.awarded.slice() }]);
      return { rs: { ...advance({ ...rs, results }), at: now }, score };
    }
    return none;
  }

  if (t === 'award') {
    if (rs.phase !== 'playing' && rs.phase !== 'reveal') return none;
    if (!teamOk(action.team, ctx)) return none;
    const awarded = rs.awarded.includes(action.team)
      ? rs.awarded.filter(x => x !== action.team)
      : rs.awarded.concat([action.team]);
    return { rs: { ...rs, awarded }, score: [] };
  }

  if (t === 'replay') {
    if (rs.phase === 'playing' && song) {
      return { rs: { ...rs, playAt: now, plays: (rs.plays || 0) + 1, deadline: now + song.dur * 1000, timeUp: false }, score: [] };
    }
    if (rs.phase === 'reveal') return { rs: { ...rs, playAt: now, plays: (rs.plays || 0) + 1 }, score: [] };
    return none;
  }

  if (t === 'failed') {
    // sent once by render when the music reports that every recording of this play failed
    if (rs.phase !== 'playing' || action.tok !== runTok(rs) || rs.failed === action.tok) return none;
    return { rs: { ...rs, failed: action.tok }, score: [] };
  }

  if (t === 'tick') {
    if (rs.phase === 'playing' && !rs.timeUp && rs.deadline != null && now >= rs.deadline) {
      return { rs: { ...rs, timeUp: true }, score: [] };
    }
    return none;
  }

  if (t === 'spare') {
    // X while a song plays: the next recording of the same song (fresh countdown); when the song has no
    // recordings left (or before it plays): swap it for the section's next spare song
    if (rs.phase === 'playing' && song && altsLeft(rs, song) > 0) {
      return { rs: { ...rs, alt: (rs.alt || 0) + 1, playAt: now, plays: (rs.plays || 0) + 1, deadline: now + song.dur * 1000, timeUp: false }, score: [] };
    }
    if (rs.phase !== 'ready' && rs.phase !== 'playing') return none;
    const sec = rs.sections[rs.si];
    if (!sec || !sec.spares.length) return none;
    const songs = sec.songs.slice(); songs[rs.ki] = sec.spares[0];
    const sections = rs.sections.slice();
    sections[rs.si] = { ...sec, songs, spares: sec.spares.slice(1) };
    return { rs: { ...rs, sections, phase: 'ready', awarded: [], playAt: null, deadline: null, timeUp: false, alt: 0, failed: null }, score: [] };
  }

  return none;
}

export function done(rs) { return !!rs && rs.phase === 'end'; }

export function publicPhone() { return { view: 'wait', text: PHONE_TEXT }; }

// Host remote. hostRemote goes to every phone, so the answer (title/artist/year)
// is included only on the reveal screen (CONTRACT, CHANGES 5 / DECISIONS).
export function publicHost(rs) {
  if (!rs) return null;
  const sec = rs.sections[rs.si];
  const song = currentSong(rs);
  if (rs.phase === 'end' || !sec || !song) return { view: 'melody', phase: 'end' };
  const out = {
    view: 'melody', phase: rs.phase, section: sec.title, n: rs.ki + 1, m: sec.songs.length,
    awarded: rs.awarded.slice(), spareLeft: sec.spares.length, altLeft: altsLeft(rs, song),
  };
  if (rs.phase === 'reveal') Object.assign(out, { title: song.title, artist: song.artist, year: song.year });
  return out;
}

// ---------------------------------------------------------------- render (browser only)

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const CSS = `
.ngr1{--gold:#F2C14E;--ink:#F7F4EC;--mute:#C5CBDC;--bg:#0A0F1E;container-type:inline-size;position:relative;width:100%;height:100%;min-height:100%;overflow:hidden;color:var(--ink);
background:radial-gradient(70% 60% at 10% -10%,rgba(242,193,78,.15),transparent 60%),radial-gradient(60% 70% at 110% 115%,rgba(47,128,237,.17),transparent 60%),linear-gradient(180deg,#0C1226 0%,#070A15 100%);font-family:inherit;line-height:1.15}
.ngr1 *{box-sizing:border-box}
.ngr1::before{content:"";position:absolute;inset:-50% 0 0 0;pointer-events:none;opacity:.55;
background-image:radial-gradient(1.6px 1.6px at 12% 18%,#fff8,transparent 70%),radial-gradient(1.2px 1.2px at 32% 64%,#fff6,transparent 70%),radial-gradient(1.8px 1.8px at 58% 28%,#ffe9b088,transparent 70%),radial-gradient(1.2px 1.2px at 76% 82%,#fff5,transparent 70%),radial-gradient(1.5px 1.5px at 88% 40%,#fff7,transparent 70%),radial-gradient(1.1px 1.1px at 46% 92%,#fff5,transparent 70%);
background-size:520px 520px;animation:ngr1drift 90s linear infinite}
@keyframes ngr1drift{to{transform:translateY(50%)}}
.ngr1 .w{--u:calc(100cqw / 1920);position:relative;height:100%;display:flex;flex-direction:column;padding:calc(var(--u)*52) calc(var(--u)*84) calc(var(--u)*56)}
.ngr1 .hd{display:flex;justify-content:space-between;align-items:baseline;font-size:calc(var(--u)*40);color:var(--mute)}
.ngr1 .kick{color:var(--gold);letter-spacing:.14em;text-transform:uppercase;font-weight:700}
.ngr1 .sc{flex:1;display:flex;align-items:center;justify-content:center;min-height:calc(var(--u)*640)}
.ngr1 .scene{width:100%;text-align:center;animation:ngr1in .42s cubic-bezier(.2,.8,.2,1) both}
@keyframes ngr1in{from{opacity:0;transform:translateY(calc(var(--u)*22)) scale(.985)}to{opacity:1;transform:none}}
.ngr1 .sub{font-size:calc(var(--u)*48);color:var(--mute)}
.ngr1 .hint{margin-top:calc(var(--u)*44);font-size:calc(var(--u)*40);color:var(--mute)}
.ngr1 kbd{font:inherit;font-weight:700;color:var(--ink);border:calc(var(--u)*3) solid #ffffff55;border-bottom-width:calc(var(--u)*6);border-radius:calc(var(--u)*14);padding:0 calc(var(--u)*18);margin:0 calc(var(--u)*6)}
.ngr1 .dec{font-size:calc(var(--u)*300);font-weight:800;letter-spacing:-.02em;line-height:1;margin:calc(var(--u)*18) 0;
background:linear-gradient(180deg,#FFF3CF 0%,#F2C14E 55%,#C98A1B 100%);-webkit-background-clip:text;background-clip:text;color:transparent;filter:drop-shadow(0 calc(var(--u)*10) calc(var(--u)*40) rgba(242,193,78,.25))}
.ngr1 .big{font-size:calc(var(--u)*180);font-weight:800;line-height:1;letter-spacing:-.01em}
.ngr1 .sect{font-size:calc(var(--u)*64);font-weight:700;color:var(--gold);margin-bottom:calc(var(--u)*20)}
.ngr1 .eq{display:flex;align-items:center;gap:calc(var(--u)*12);height:calc(var(--u)*340);width:calc(var(--u)*1240);margin:0 auto}
.ngr1 .eq i{flex:1;height:100%;border-radius:999px;background:linear-gradient(180deg,#FFF0C2,#F2C14E 45%,#D9962A 80%,#B8741A);transform:scaleY(.14);
animation:ngr1eq var(--d) ease-in-out var(--dl) infinite alternate;box-shadow:0 0 calc(var(--u)*24) rgba(242,193,78,.18)}
@keyframes ngr1eq{from{transform:scaleY(.12)}to{transform:scaleY(var(--h))}}
.ngr1.is-up .eq i{animation-play-state:paused;opacity:.28;transition:opacity .4s}
.ngr1 .pr{width:calc(var(--u)*1240);height:calc(var(--u)*12);margin:calc(var(--u)*34) auto 0;border-radius:999px;background:#ffffff1f;overflow:hidden}
.ngr1 .pr b{display:block;height:100%;width:100%;border-radius:inherit;background:linear-gradient(90deg,#F2C14E,#FFE29A)}
.ngr1 .cd{font-size:calc(var(--u)*150);font-weight:800;font-variant-numeric:tabular-nums;line-height:1;margin-top:calc(var(--u)*26);transition:color .25s}
.ngr1.is-low .cd{color:#FF8A7A}
.ngr1 .up{display:none;font-size:calc(var(--u)*56);font-weight:700;color:var(--gold);margin-top:calc(var(--u)*30)}
.ngr1.is-up .up{display:block}.ngr1.is-up .cd{display:none}
.ngr1 .eqw{position:relative}
.ngr1 .err{display:none;position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:max-content;max-width:100%;font-size:calc(var(--u)*50);font-weight:800;color:#fff;background:#C62828;border-radius:calc(var(--u)*22);padding:calc(var(--u)*12) calc(var(--u)*36);box-shadow:0 0 calc(var(--u)*50) rgba(229,57,53,.45)}
.ngr1 .err kbd{border-color:#ffffffaa}
.ngr1 .err.on{display:block}
.ngr1.is-err .eq i{animation-play-state:paused;opacity:.22}
.ngr1.is-up .err{display:none}
.ngr1 .was{font-size:calc(var(--u)*48);color:var(--gold);letter-spacing:.04em;font-weight:700}
.ngr1 .ttl{font-weight:800;line-height:1.05;margin:calc(var(--u)*22) auto calc(var(--u)*18);max-width:calc(var(--u)*1700);text-wrap:balance}
.ngr1 .art{font-size:calc(var(--u)*72);font-weight:600;color:var(--ink);opacity:.92}
.ngr1 .yr{display:inline-block;margin-top:calc(var(--u)*30);font-size:calc(var(--u)*60);font-weight:800;color:#1A1405;background:linear-gradient(180deg,#FFE7A0,#F2C14E);border-radius:calc(var(--u)*20);padding:calc(var(--u)*6) calc(var(--u)*34);font-variant-numeric:tabular-nums}
.ngr1 .tm{display:flex;justify-content:center;gap:calc(var(--u)*28);min-height:calc(var(--u)*112);transition:opacity .3s}
.ngr1 .tm.off{opacity:0}
.ngr1 .chip{--c:#888;display:flex;align-items:center;gap:calc(var(--u)*18);font-size:calc(var(--u)*44);font-weight:700;padding:calc(var(--u)*18) calc(var(--u)*34) calc(var(--u)*18) calc(var(--u)*20);border-radius:calc(var(--u)*28);
border:calc(var(--u)*4) solid color-mix(in oklab,var(--c) 70%,transparent);background:#ffffff0a;transition:background .22s,transform .22s,box-shadow .22s}
.ngr1 .chip .k{display:grid;place-items:center;width:calc(var(--u)*60);height:calc(var(--u)*60);border-radius:50%;background:var(--c);color:#0A0F1E;font-size:calc(var(--u)*36);font-weight:800}
.ngr1 .chip .pl{display:none;color:#fff;font-weight:800}
.ngr1 .chip.on{background:color-mix(in oklab,var(--c) 46%,#0A0F1E);transform:translateY(calc(var(--u)*-6)) scale(1.05);box-shadow:0 0 calc(var(--u)*48) color-mix(in oklab,var(--c) 60%,transparent)}
.ngr1 .chip.on .pl{display:inline}
.ngr1 .tot{display:flex;justify-content:center;gap:calc(var(--u)*36);margin-top:calc(var(--u)*56);flex-wrap:wrap}
.ngr1 .tot .chip{font-size:calc(var(--u)*56)}
.ngr1 .tot .chip .pl{display:inline;color:var(--gold)}
`;

function ensureStyle() {
  if (typeof document === 'undefined' || document.getElementById('ngr1-style')) return;
  const st = document.createElement('style'); st.id = 'ngr1-style'; st.textContent = CSS;
  document.head.appendChild(st);
}

// equaliser bars: fixed pseudo-random heights/speeds so re-renders look identical
const EQ = Array.from({ length: 34 }, (_, i) => {
  const r = Math.abs(Math.sin(i * 12.9898 + 4.1) * 43758.5453) % 1;
  const r2 = Math.abs(Math.sin(i * 78.233 + 1.7) * 12345.678) % 1;
  const mid = 1 - Math.abs(i - 16.5) / 20;          // taller in the middle
  return `<i style="--h:${(0.35 + 0.65 * mid * (0.55 + 0.45 * r)).toFixed(2)};--d:${(0.42 + 0.5 * r2).toFixed(2)}s;--dl:-${(r * 0.9).toFixed(2)}s"></i>`;
}).join('');

function titleSize(t) {
  const n = String(t).length;
  return n <= 18 ? 150 : n <= 30 ? 124 : n <= 46 ? 100 : 84;
}

function sceneHTML(rs) {
  const sec = rs.sections[rs.si];
  const song = currentSong(rs);
  if (rs.phase === 'end' || !sec || !song) {
    return `<div class="big">Раунд окончен</div><div class="sub" style="margin-top:calc(var(--u)*40)">очки за раунд</div><div class="tot" data-tot style="margin-top:calc(var(--u)*24)"></div>`;
  }
  const n = sec.songs.length;
  if (rs.phase === 'section') {
    return `<div class="sub">Раздел ${rs.si + 1} из ${rs.sections.length}</div><div class="dec">${esc(sec.title)}</div>
<div class="sub">${n} ${plural(n, 'песня', 'песни', 'песен')}</div><div class="hint"><kbd>Пробел</kbd> — дальше</div>`;
  }
  if (rs.phase === 'ready') {
    return `<div class="sect">${esc(sec.title)}</div><div class="big">Песня ${rs.ki + 1} из ${n}</div>
<div class="hint"><kbd>Пробел</kbd> — играть</div>`;
  }
  if (rs.phase === 'playing') {
    return `<div class="sect">${esc(sec.title)} · песня ${rs.ki + 1} из ${n}</div><div class="eqw"><div class="eq">${EQ}</div><div class="err" data-err></div></div><div class="pr"><b data-pr></b></div>
<div class="cd" data-cd>${song.dur}</div><div class="up">Время! <kbd>R</kbd> — ещё раз · <kbd>Пробел</kbd> — ответ</div>`;
  }
  // reveal
  return `<div class="was">${esc(sec.title)} · это была</div><div class="ttl" style="font-size:calc(var(--u)*${titleSize(song.title)})">${esc(song.title)}</div>
<div class="art">${esc(song.artist)}</div>${song.year !== '' ? `<div class="yr">${esc(song.year)}</div>` : ''}`;
}

function troubleHtml(rs, song) {   // altsLeft is 0 once the failure was reported
  const sec = rs.sections[rs.si];
  const x = altsLeft(rs, song) > 0 ? 'запасная запись' : sec && sec.spares.length ? 'запасная песня' : '';
  return `Не играет — ${x ? `<kbd>X</kbd>: ${x} · ` : ''}<kbd>R</kbd>: ещё раз`;
}

function plural(n, one, few, many) {
  const a = n % 10, b = n % 100;
  if (a === 1 && b !== 11) return one;
  if (a >= 2 && a <= 4 && (b < 12 || b > 14)) return few;
  return many;
}

// music side effects are tracked per page load (not per element), so a rebuilt
// element never replays a clip by itself; music only follows host actions.
const mus = { init: false, playAt: null, revealAt: null, songKey: null, on: false, reqAt: 0 };

function safe(fn) { try { const p = fn(); if (p && typeof p.catch === 'function') p.catch(e => console.warn('r1 music', e)); } catch (e) { console.warn('r1 music', e); } }

const playTokOf = rs => (rs.playAt == null ? null : `${rs.playAt}|${rs.plays}|${rs.si}|${rs.ki}`);

function driveMusic(rs, api) {
  const music = api && api.music;
  const song = currentSong(rs);
  const key = song ? `${rs.si}:${rs.ki}:${song.yt}:${rs.alt || 0}` : null;
  // tokens: unique per play / reveal action even if two actions share a millisecond
  const playTok = playTokOf(rs);
  const revealTok = rs.revealAt == null ? null : `${rs.revealAt}|${rs.si}|${rs.ki}`;
  if (!mus.init) { mus.init = true; mus.playAt = playTok; mus.revealAt = revealTok; mus.reqAt = Date.now(); return; } // baseline after (re)load
  if (!music) return;
  const now = api.now ? api.now() : Date.now();
  if (rs.phase === 'playing' && song) {
    if (playTok != null && mus.playAt !== playTok) {
      mus.playAt = playTok;
      if (!rs.timeUp && rs.deadline - now > 300) {
        if (mus.on && mus.songKey === key) safe(() => music.replay());
        else safe(() => music.play(clipOf(song, rs.alt), {}));
        mus.songKey = key; mus.on = true; mus.reqAt = Date.now();
      }
    }
  } else if (rs.phase === 'reveal' && song) {
    if (playTok != null && mus.playAt !== playTok) {              // R on the answer screen
      mus.playAt = playTok;
      if (mus.songKey === key) safe(() => music.replay()); else safe(() => music.play(clipOf(song, rs.alt), {}));
      mus.songKey = key; mus.on = true; mus.reqAt = Date.now();
    }
    if (revealTok != null && mus.revealAt !== revealTok) {
      mus.revealAt = revealTok;
      if (mus.on && mus.songKey === key) safe(() => music.extend(REVEAL_EXTEND_MS));
    }
  } else if (mus.on) {
    mus.on = false; mus.songKey = null;
    safe(() => music.fadeOut(700));
  }
}

function paint(m) {
  const rs = m.rs;
  const now = m.api && m.api.now ? m.api.now() : Date.now();
  const total = Math.max(1, rs.deadline - rs.playAt);
  const left = Math.max(0, rs.deadline - now);
  if (m.cd) m.cd.textContent = String(Math.ceil(left / 1000));
  if (m.pr) m.pr.style.width = `${(100 * left / total).toFixed(2)}%`;
  m.root.classList.toggle('is-up', rs.timeUp || left <= 0);
  m.root.classList.toggle('is-low', left > 0 && left <= 3000);
  if (m.err) {
    // only once driveMusic has started this play: before that the player still reports the previous one
    const tr = !rs.timeUp && left > 0 && mus.playAt === playTokOf(rs) ? musicTrouble(m.api && m.api.music, mus.reqAt) : null;
    const bad = !!tr;
    const tok = runTok(rs);
    if (tr === 'failed' && rs.failed !== tok && m.sentFail !== tok && m.api && typeof m.api.dispatch === 'function') {
      m.sentFail = tok;                       // tell the reducer once, so X skips the recordings that already failed
      setTimeout(() => m.api.dispatch({ type: 'r1/failed', tok }), 0);
    }
    const html = bad ? troubleHtml(rs, currentSong(rs)) : '';
    if (m.errHtml !== html) { m.errHtml = html; m.err.innerHTML = html; m.err.classList.toggle('on', bad); m.root.classList.toggle('is-err', bad); }
  }
}

function tick(m) {
  m.raf = 0;
  if (!m.root.isConnected || m.rs.phase !== 'playing') return;
  paint(m);
  m.raf = requestAnimationFrame(() => tick(m));
}

export function render(el, rs, ctx = {}, api = {}) {
  if (!el || !rs) return;
  ensureStyle();
  let m = el.__ngR1;
  if (!m || !el.contains(m.root)) {
    el.innerHTML = '';
    const root = document.createElement('div');
    root.className = 'ngr1';
    root.innerHTML = '<div class="w"><div class="hd"><span class="kick">Угадай мелодию</span><span data-prog></span></div><div class="sc"></div><div class="tm off"></div></div>';
    el.appendChild(root);
    m = el.__ngR1 = { root, prog: root.querySelector('[data-prog]'), sc: root.querySelector('.sc'), tm: root.querySelector('.tm'), html: null, teamsKey: null, raf: 0 };
  }
  m.rs = rs; m.api = api;
  const teams = Array.isArray(ctx.teams) ? ctx.teams : [];

  // header progress: overall song number
  const total = rs.sections.reduce((a, s) => a + s.songs.length, 0);
  const before = rs.sections.slice(0, rs.si).reduce((a, s) => a + s.songs.length, 0);
  const prog = rs.phase === 'end' || !total ? '' : `${before + rs.ki + 1} / ${total}`;
  if (m.prog.textContent !== prog) m.prog.textContent = prog;

  // scene
  const html = sceneHTML(rs);
  const sceneKey = `${rs.phase}|${rs.si}|${rs.ki}|${html}`;
  if (m.html !== sceneKey) {
    m.html = sceneKey;
    m.sc.innerHTML = `<div class="scene">${html}</div>`;
    m.cd = m.sc.querySelector('[data-cd]'); m.pr = m.sc.querySelector('[data-pr]'); m.err = m.sc.querySelector('[data-err]'); m.errHtml = null;
    const tot = m.sc.querySelector('[data-tot]');
    if (tot) {
      const sum = {}; for (const r of rs.results) for (const t of r.teams) sum[t] = (sum[t] || 0) + 1;
      tot.innerHTML = teams.map(t => `<div class="chip" style="--c:${esc(t.color)}"><span class="nm">${esc(t.name)}</span><span class="pl">+${sum[t.id] || 0}</span></div>`).join('');
    }
  }
  if (rs.phase === 'playing') paint(m);
  else m.root.classList.remove('is-up', 'is-low', 'is-err');

  // team chips (updated in place so the highlight animates)
  const tk = teams.map(t => `${t.id}|${t.name}|${t.color}`).join(',');
  if (m.teamsKey !== tk) {
    m.teamsKey = tk;
    m.tm.innerHTML = teams.map((t, i) => `<div class="chip" data-team="${esc(t.id)}" style="--c:${esc(t.color)}"><span class="k">${i + 1}</span><span class="nm">${esc(t.name)}</span><span class="pl">+1</span></div>`).join('');
  }
  for (const c of m.tm.children) c.classList.toggle('on', rs.awarded.includes(c.dataset.team));
  m.tm.classList.toggle('off', rs.phase !== 'playing' && rs.phase !== 'reveal');

  driveMusic(rs, api);
  if (rs.phase === 'playing' && !m.raf && typeof requestAnimationFrame === 'function') tick(m);
}
