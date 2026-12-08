// tools/music-real.mjs — round 1 music in REAL Chrome (music-fix 08.12).
//
// Why: headless Playwright Chromium (and gstack browse) stall YouTube at ≈ 60 s of any video (checked 08.12: two
// videos stop at 59.92 s, playback from 10 / 17 / 34 s runs on). Real Chrome in --headless=new plays past it.
//
// The tool serves nothing. Serve the repo and open it via localhost (http://127.0.0.1 → YouTube error 150):
//   python -m http.server 8297 --bind 127.0.0.1          (from the repo root)
//   node tools/music-real.mjs --pw <path to the playwright package> --url "http://localhost:8297/index.html?net=off"
//        [--out DIR] [--only c1,l2] [--walk] [--no-check] [--mute] [--chrome "C:/Program Files/Google/Chrome/Application/chrome.exe"]
// Sound: the music plays through the speakers (--mute adds Chrome's --mute-audio, which breaks playback past 60 s).
//
// 1) Check (default): for every item of content/music2.json — the main recording and each alt with a measured
//    `altStarts` — play, through the game's own music object (window.__ng.music), the clip the round builds
//    (r1-music2 clipOf, saved corrections applied like the game, no fallback recordings) and check:
//    playback reaches start + min(dur, 6) s; line items: the music stops within ±0.6 s of the stop point and
//    plays on after continueFor (what the answer screen does). Table + PASS / FAIL per recording.
// 2) --walk: a new game, 3 teams, live mode (L), round 1 with keys (Space / 1–4 / Enter / N / P) through every block
//    to the summary; checks that the chorus clock waits for the music (loading) and stops on P; screenshots in --out.
// Exit code 0 = every recording PASS and (with --walk) the walk reached the summary without a failed check.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';

const argv = process.argv.slice(2);
const arg = (name, d = null) => { const k = argv.indexOf(`--${name}`); return k >= 0 && k + 1 < argv.length ? argv[k + 1] : d; };
const flag = (name) => argv.includes(`--${name}`);
const PW = arg('pw');
const URL0 = arg('url');
if (!PW || !URL0) { console.error('usage: node tools/music-real.mjs --pw <playwright package path> --url http://localhost:PORT/index.html?net=off [--out DIR] [--only ids] [--walk] [--no-check]'); process.exit(2); }
if (/\/\/127\.|\/\/\[/.test(URL0)) console.warn('WARNING: open the page via localhost — YouTube refuses most videos on an IP origin (error 150)');
const OUT = resolve(arg('out', 'music-real-out'));
const ONLY = (arg('only', '') || '').split(',').map((s) => s.trim()).filter(Boolean);
const CHROME = arg('chrome', 'C:/Program Files/Google/Chrome/Application/chrome.exe');
mkdirSync(OUT, { recursive: true });

const { chromium } = createRequire(import.meta.url)(PW);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  // --mute-audio is NOT the default: with it YouTube stalled at 59.9 s and never started past 60 s (08.12)
  args: ['--headless=new', '--autoplay-policy=no-user-gesture-required', ...(flag('mute') ? ['--mute-audio'] : [])],
});
let failed = 0;
try {
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => log('PAGE ERROR', e.message));
  await page.goto(URL0);
  await page.waitForFunction(() => !!window.__ng && !!window.__ng.music, null, { timeout: 20000 });
  const ready = await page.evaluate(() => Promise.resolve(window.__ng.music.ready).then((x) => !!x));
  log('music ready:', ready, '| UA:', await page.evaluate(() => navigator.userAgent));
  if (!ready) throw new Error('YouTube IFrame API did not load');
  if (!flag('no-check')) failed += await check(page);
  if (flag('walk')) failed += await walk(page);
} catch (e) {
  failed++;
  console.error('ERROR', e && e.stack ? e.stack : e);
} finally {
  await browser.close();
}
console.log(failed ? `FAIL (${failed})` : 'PASS');
process.exit(failed ? 1 : 0);

// ------------------------------------------------------------------ 1. every recording
async function check(page) {
  const plan = await page.evaluate(async (only) => {
    const R = await import(new URL('js/rounds/r1-music2.js', location.href).href);
    const C = await import(new URL('js/host/music-check.js', location.href).href);
    const raw = await (await fetch(new URL('content/music2.json', location.href).href, { cache: 'no-cache' })).json();
    const rs = R.init(C.applyOverrides(raw));
    const out = [];
    for (const it of [...rs.items, ...rs.spares]) {
      if (only.length && !only.includes(it.id)) continue;
      const ids = [it.yt, ...it.alts];
      const dur = it.mode === 'chorus' ? R.CHORUS_MAX_MS / 1000 + 1 : it.mode === 'line' ? it.stopAt - it.start : it.mode === 'auction' ? R.OPEN_SECS : it.mode === 'hum' ? it.after : it.dur;   // hum: the reveal clip
      ids.forEach((id, k) => {
        if (k > 0 && !(id in it.altStarts)) return;          // alts without a measured offset are not checked
        const raw0 = raw.items.find((x) => x.id === it.id) || {};
        const unv = (raw0.altTimingUnverified || []).includes(id) || (k === 0 && !!raw0.timingUnverified);
        out.push({ id: it.id, mode: it.mode, title: it.title, k, yt: id, dur, unv });
      });
    }
    return out;
  }, ONLY);
  log(`checking ${plan.length} recordings`);
  const rows = [];
  for (const p of plan) {
    const r = await page.evaluate(async (p) => {
      const R = await import(new URL('js/rounds/r1-music2.js', location.href).href);
      const C = await import(new URL('js/host/music-check.js', location.href).href);
      const raw = await (await fetch(new URL('content/music2.json', location.href).href, { cache: 'no-cache' })).json();
      const rs = R.init(C.applyOverrides(raw));
      const it = [...rs.items, ...rs.spares].find((x) => x.id === p.id);
      const clip = R.clipOf(it, p.k, it.start, p.dur);
      clip.alts = [];                                          // this recording only: no silent fallback
      const s0 = clip.starts && Number.isFinite(clip.starts[clip.yt]) ? clip.starts[clip.yt] : clip.start;
      const line = it.mode === 'line';
      const target = s0 + Math.min(p.dur, 6);
      const expStop = s0 + p.dur;
      const m = window.__ng.music;
      const wait = (ms) => new Promise((x) => setTimeout(x, ms));
      const t0 = Date.now();
      m.play(clip, {});
      let loadMs = null; let firstT = null; let maxT = 0; let st = null; let stopT = null; let reached = false;
      const limit = 20000 + p.dur * 1000 + 4000;
      while (Date.now() - t0 < limit) {
        await wait(100);
        st = m.status();
        const t = m.currentTime();
        if (st.state === 'failed') break;
        if (st.state === 'playing') {
          if (loadMs == null) { loadMs = Date.now() - t0; firstT = t; }
          maxT = Math.max(maxT, t);
        }
        if (maxT >= target - 0.15 || (st.state === 'ended' && t >= target - 0.25)) reached = true;
        if (line ? st.state === 'ended' : reached) { if (st.state === 'ended') stopT = t; break; }
      }
      let resumeOk = null; let resumeT = null;
      if (line && stopT != null) {
        m.continueFor(8000);
        const t1 = Date.now();
        while (Date.now() - t1 < 8000) {
          await wait(150);
          resumeT = m.currentTime();
          if (resumeT >= stopT + 2) { resumeOk = true; break; }
        }
        if (!resumeOk) resumeOk = false;
      }
      m.stop();
      await wait(300);
      return { s0, target, expStop: line ? expStop : null, loadMs, firstT, maxT, state: st && st.state, error: st && st.error, stopT, resumeOk, resumeT, usedId: st && st.usedId };
    }, p);
    const stopOk = p.mode !== 'line' || (r.stopT != null && Math.abs(r.stopT - r.expStop) <= 0.6);
    const startOk = r.firstT != null && Math.abs(r.firstT - r.s0) <= 1.5;
    const ok = r.loadMs != null && r.maxT >= r.target - 0.25 && startOk && stopOk && (p.mode !== 'line' || r.resumeOk === true);
    if (!ok) failed++;
    const row = { ...p, ...r, ok };
    rows.push(row);
    log(`${ok ? 'PASS' : 'FAIL'} ${p.id} ${p.mode} rec${p.k} ${p.yt} start ${r.s0} load ${r.loadMs ?? '—'} ms first ${fx(r.firstT)} reached ${fx(r.maxT)}/${fx(r.target)}${p.mode === 'line' ? ` stop ${fx(r.stopT)} vs ${fx(r.expStop)} resume ${r.resumeOk} (${fx(r.resumeT)})` : ''}${r.state === 'failed' ? ` FAILED ${r.error}` : ''}`);
  }
  console.log('\n| item | mode | rec | yt | start | load ms | first t | reached / target | stop got / expected | resume | unverified | result |');
  console.log('|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const r of rows) {
    console.log(`| ${r.id} | ${r.mode} | ${r.k ? `alt ${r.k}` : 'main'} | ${r.yt} | ${fx(r.s0)} | ${r.loadMs ?? '—'} | ${fx(r.firstT)} | ${fx(r.maxT)} / ${fx(r.target)} | ${r.mode === 'line' ? `${fx(r.stopT)} / ${fx(r.expStop)}` : '—'} | ${r.mode === 'line' ? (r.resumeOk ? `ok → ${fx(r.resumeT)}` : 'NO') : '—'} | ${r.unv ? 'yes' : ''} | ${r.ok ? 'PASS' : 'FAIL'} |`);
  }
  console.log('');
  return rows.filter((r) => !r.ok).length;
}
function fx(v) { return v == null || !Number.isFinite(v) ? '—' : Number(v).toFixed(2); }

// ------------------------------------------------------------------ 2. the whole round, live mode, keys
async function walk(page) {
  let bad = 0;
  const fail = (msg) => { bad++; log('WALK FAIL', msg); };
  const shot = async (name) => { const p = join(OUT, `${name}.png`); await page.screenshot({ path: p }); log('shot', p); };
  const key = async (k, pause = 900) => { await page.keyboard.press(k); await sleep(pause); };
  const S = () => page.evaluate(() => {
    const st = window.__ng.state;
    const rs = st && st.rounds && st.rounds.r1;
    const m = window.__ng.music;
    const ms = m && m.status ? m.status() : {};
    if (!rs) return { screen: st && st.screen, live: st && st.live };
    const it = rs.i >= 0 ? rs.items[rs.i] : null;
    const pn = document.querySelector('[data-pn]');
    return { screen: st.screen, live: st.live, away: rs.away, phase: rs.phase, i: rs.i, id: it && it.id, title: it && it.title, mode: it && it.mode, runFrom: rs.runFrom, playedMs: rs.playedMs,
      phaseAt: rs.phaseAt, playAt: rs.playAt, winner: rs.winner, secs: rs.secs, verdict: rs.verdict, pts: rs.pts, music: ms.state, t: m.currentTime(), price: pn ? pn.textContent : null,
      l0: (document.querySelector('[data-l0]') || {}).textContent || null, err: (document.querySelector('[data-err]') || {}).textContent || '' };
  });
  const until = async (fn, ms, step = 150) => { const t0 = Date.now(); let s; while (Date.now() - t0 < ms) { s = await S(); if (fn(s)) return s; await sleep(step); } return null; };

  // new game -> 3 teams -> lobby -> live mode -> round 1
  await key('Space', 1200);
  await page.click('[data-act="teams"]');
  await sleep(800);
  await page.click('[data-act="lobby"]');
  await sleep(800);
  await key('l', 800);
  if (!(await S()).live) fail('live mode did not switch on');
  await page.click('[data-round="r1"]');
  if (!(await until((s) => s.screen === 'round' && s.phase === 'intro', 5000))) { fail('round 1 intro'); return bad; }
  log('round 1: intro (live)');
  const shots = new Set();
  let chorusN = 0; let lineN = 0; let lastKey = '';
  const t0 = Date.now();
  while (Date.now() - t0 < 12 * 60000) {
    const s = await S();
    const k = `${s.phase}|${s.i}`;
    if (k !== lastKey) { log(`phase ${s.phase} ${s.id || ''} ${s.mode || ''} music ${s.music}`); lastKey = k; }
    if (s.phase === 'end') {
      await sleep(1200);
      await shot('r1-summary');
      log('summary, round points', JSON.stringify(s.pts));
      break;
    }
    switch (s.phase) {
      case 'intro': case 'practice': case 'card': case 'joker': await key('Space'); break;
      case 'play':
        if (s.mode === 'chorus') {
          chorusN++;
          // the clock must wait for the music: price 3, runFrom null while loading
          const seen = [];
          const tA = Date.now();
          let on = null;
          while (Date.now() - tA < 25000) {
            const x = await S();
            if (x.phase !== 'play') break;
            seen.push(x);
            if (x.runFrom != null) { on = x; break; }
            await sleep(100);
          }
          if (!on) { fail(`chorus ${s.id}: the clock never started (music ${seen.length ? seen[seen.length - 1].music : '?'})`); await key('Space'); break; }
          const loading = seen.filter((x) => x.music !== 'playing');
          if (loading.some((x) => x.price && x.price !== '3')) fail(`chorus ${s.id}: price moved while loading`);
          log(`chorus ${s.id}: clock started ${on.runFrom - on.phaseAt} ms after Space (${loading.length} samples while ${[...new Set(loading.map((x) => x.music))].join('/')}), price ${on.price}`);
          if (chorusN === 1) {
            await sleep(2500);
            await shot('r1-chorus');
            // P: the host pauses -> the clock stops; P again -> it runs on
            await key('p', 300);
            const p1 = await until((x) => x.runFrom == null, 3000);
            await sleep(2500);
            const p2 = await S();
            if (!p1 || p2.runFrom != null || p2.music !== 'paused' || p2.playedMs !== p1.playedMs) fail(`P pause: ${JSON.stringify({ p1: p1 && [p1.runFrom, p1.playedMs, p1.music], p2: [p2.runFrom, p2.playedMs, p2.music] })}`);
            else log(`P: music paused, clock stopped at ${p2.playedMs} ms heard`);
            await key('p', 300);
            const p3 = await until((x) => x.runFrom != null, 5000);
            if (!p3) fail('P resume: clock did not start again'); else log(`P again: music ${p3.music}, clock runs from ${p3.playedMs} ms`);
            await sleep(1000);
            await key('1');                                    // team 1 shouted first
            await key('n');                                    // wrong -> music resumes, team 1 locked
            const r = await until((x) => x.phase === 'play' && x.runFrom != null, 6000);
            if (!r) fail('after N the clock did not run again'); else log(`after N: heard ${r.playedMs} ms before, price ${r.price}`);
            await sleep(800);
            await key('2');
            await key('Enter');
          } else if (chorusN === 2) {
            // S (scoreboard): the round freezes off screen and goes on when it is back
            await sleep(1500);
            await key('s', 300);
            const a1 = await until((x) => x.away != null, 3000);
            await sleep(3000);
            const a2 = await S();
            if (!a1 || a2.screen !== 'scores' || a2.phase !== 'play' || a2.runFrom != null || a2.playedMs !== a1.playedMs || a2.music !== 'paused') fail(`S: ${JSON.stringify({ a1: a1 && [a1.away, a1.playedMs], a2: [a2.screen, a2.phase, a2.runFrom, a2.playedMs, a2.music] })}`);
            else log(`S: scoreboard, round frozen at ${a2.playedMs} ms heard, music ${a2.music}`);
            await key('s', 300);
            const a3 = await until((x) => x.screen === 'round' && x.away == null && x.runFrom != null, 6000);
            if (!a3) fail('back from S: the round did not go on'); else log(`back from S: music ${a3.music}, clock runs from ${a3.playedMs} ms`);
            await sleep(800);
            await key('3');
            await key('Enter');
          } else {
            await sleep(1700);
            await key(String(1 + (chorusN % 3)));
            await key('Enter');
          }
        } else if (s.mode === 'line') {
          const c = await until((x) => x.phase !== 'play', 45000, 250);
          if (!c) { fail(`line ${s.id}: no natural stop in 45 s`); await key('Space'); }
        }
        break;
      case 'buzz': await key('Enter'); break;
      case 'cont':
        lineN++;
        if (lineN === 1) { await sleep(600); await shot('r1-line-stop'); }
        await key(String(1 + (lineN % 3)));
        await key('Space');
        break;
      case 'bid':
        await key('2', 500);
        await key('3', 500);
        await sleep(400);
        await key('Space');
        break;
      case 'bids': await sleep(800); await key('Space'); break;
      case 'auPlay': {
        const a = await until((x) => x.phase !== 'auPlay', 30000, 200);
        if (!a) { fail(`auction ${s.id}: no stop`); await key('Enter'); }
        break;
      }
      case 'auAnswer': await key('Enter'); break;
      case 'auSteal': await key('Space'); break;
      case 'reveal':
        await sleep(1500);
        if (s.mode === 'auction' && !shots.has('au')) { shots.add('au'); await shot('r1-auction-reveal'); }
        await key('Space');
        break;
      case 'sing': {
        const l = await until((x) => x.phase === 'sing' && x.l0 && x.l0 !== '♪' && x.music === 'playing' && x.l0 !== x.title, 25000, 300);
        if (!l) fail('sing-along: no lyrics line on the screen in 25 s');
        else log(`sing-along line: «${l.l0}» at t=${l.t.toFixed(1)}`);
        await sleep(1500);
        await shot('r1-sing');
        await key('Space');
        break;
      }
      default: await sleep(500);
    }
  }
  const s = await S();
  if (s.phase !== 'end') fail(`walk ended in phase ${s.phase}`);
  return bad;
}
