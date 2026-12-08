#!/usr/bin/env node
// tools/music2-offsets.mjs — measure the time offset between two YouTube uploads of the same recording.
// For content/music2.json: the chorus start is known for the main id (LRCLIB lyrics + matching duration);
// an alt upload (different intro, film cut, remaster) needs its own start = start + offset.
//
// How: gstack browse (headless Chromium) opens youtube.com/watch for each id, plays a window at 2x
// and records the loudness envelope from video.captureStream() via Web Audio (works muted on the page side,
// the browser is headless). Then the alt envelope is cross-correlated with the main one; the best lag = offset.
// No account, no cookies, no personal data.
//
//   node tools/music2-offsets.mjs <plan.json> <out.json> <workdir>
//   plan.json: [{ "item":"c1", "main":"<id>", "start": <sec>, "alts": [{"id":"<id>", "guess": <sec>}] }]
//   workdir: folder from which gstack browse runs (its own daemon)

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const BROWSE = path.join(os.homedir(), '.claude', 'skills', 'gstack', 'browse', 'dist', 'browse.exe');
const [planFile, outFile, work] = process.argv.slice(2);
const plan = JSON.parse(readFileSync(planFile, 'utf8'));
const RATE = 2;

function browse(...args) {
  return execFileSync(BROWSE, args, { cwd: work, encoding: 'utf8', timeout: 180000 });
}

function capture(id, t0, w) {
  const js = `(async()=>{
 const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
 const ID=${JSON.stringify(id)}, T0=${t0}, W=${w}, R=${RATE};
 let p=null; for(let i=0;i<30&&!(p=document.getElementById('movie_player'));i++) await sleep(300);
 if(!p) return JSON.stringify({err:'no player'});
 const v=document.querySelector('video');
 for(let i=0;i<60;i++){ const ad=document.querySelector('.ad-showing'); if(!ad) break; const s=document.querySelector('.ytp-skip-ad-button,.ytp-ad-skip-button-modern'); if(s) s.click(); await sleep(500); }
 p.unMute(); p.setVolume(100); p.seekTo(T0,true); p.playVideo();
 for(let i=0;i<40 && (v.paused || v.currentTime<T0); i++) await sleep(200);
 p.setPlaybackRate(R); v.playbackRate=R; await sleep(200);
 const ctx=new AudioContext(); try{await ctx.resume()}catch(e){}
 const src=ctx.createMediaStreamSource(v.captureStream()); const an=ctx.createAnalyser(); an.fftSize=512; src.connect(an);
 const buf=new Float32Array(an.fftSize); const out=[];
 p.seekTo(T0,true); await sleep(300);
 const start=Date.now();
 while(v.currentTime<T0+W && Date.now()-start<(W/R+15)*1000){ an.getFloatTimeDomainData(buf); let s=0; for(const x of buf) s+=x*x; out.push([+v.currentTime.toFixed(3), Math.sqrt(s/buf.length)]); await sleep(10); }
 p.pauseVideo();
 return JSON.stringify({id:p.getVideoData().video_id, rate:p.getPlaybackRate(), dur:p.getDuration(), ctx:ctx.state, n:out.length, out});
})()`;
  const f = path.join(work, 'cap-run.js');
  writeFileSync(f, js, 'utf8');
  browse('goto', 'https://www.youtube.com/watch?v=' + id);
  const raw = browse('eval', f);
  const j = JSON.parse(raw.slice(raw.indexOf('{')));
  if (j.err) throw new Error(id + ': ' + j.err);
  return j;
}

// envelope -> grid of log-loudness at 20 ms steps
function grid(samples, from, to, step = 0.02) {
  const s = samples.filter(([t]) => t >= from - 0.1 && t <= to + 0.1).sort((a, b) => a[0] - b[0]);
  const g = [];
  let k = 0;
  for (let t = from; t <= to; t += step) {
    while (k < s.length - 2 && s[k + 1][0] < t) k++;
    const [t1, v1] = s[k] || [t, 0], [t2, v2] = s[k + 1] || [t, 0];
    const v = t2 > t1 ? v1 + (v2 - v1) * Math.min(1, Math.max(0, (t - t1) / (t2 - t1))) : v1;
    g.push(Math.log(v + 1e-3));
  }
  return g;
}

function corr(a, b) {
  const n = Math.min(a.length, b.length);
  let ma = 0, mb = 0;
  for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
  ma /= n; mb /= n;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; sab += x * y; saa += x * x; sbb += y * y; }
  return sab / Math.sqrt(saa * sbb || 1);
}

const results = [];
for (const it of plan) {
  let ref;
  try { ref = capture(it.main, Math.max(0, it.start - 2), 14); } catch (e) { console.log(it.item, it.main, 'REF ERROR', String(e.message || e).slice(0, 120)); continue; }
  const refFrom = Math.max(0, it.start - 1.5), refTo = it.start + 11.5;
  const rg = grid(ref.out, refFrom, refTo);
  const r = { item: it.item, main: it.main, mainDur: ref.dur, start: it.start, refSamples: ref.n, alts: [] };
  for (const a of it.alts) {
    const guess = a.guess || 0;
    const lo = Math.max(0, it.start + guess - 10), w = 32;
    let cap;
    try { cap = capture(a.id, lo, w); } catch (e) { r.alts.push({ id: a.id, error: String(e.message || e) }); continue; }
    const best = [];
    for (let lag = lo - refFrom; lag <= lo + w - 13 - refFrom; lag += 0.02) {
      const ag = grid(cap.out, refFrom + lag, refTo + lag);
      best.push([lag, corr(rg, ag)]);
    }
    best.sort((x, y) => y[1] - x[1]);
    const top = best[0] || [null, null];
    const second = best.find(([l]) => Math.abs(l - top[0]) > 1) || [null, null];
    r.alts.push({ id: a.id, dur: cap.dur, samples: cap.n, offset: top[0] == null ? null : +top[0].toFixed(2), corr: +(top[1] ?? 0).toFixed(3), secondOffset: second[0] == null ? null : +second[0].toFixed(2), secondCorr: +(second[1] ?? 0).toFixed(3), altStart: top[0] == null ? null : +(it.start + top[0]).toFixed(1) });
  }
  results.push(r);
  console.log(r.item, r.main, 'dur', r.mainDur, 'start', r.start, 'samples', r.refSamples);
  for (const a of r.alts) console.log('   ', a.id, a.error ? 'ERROR ' + a.error : `dur ${a.dur} offset ${a.offset} corr ${a.corr} (2nd ${a.secondOffset} @ ${a.secondCorr}) -> altStart ${a.altStart}`);
  writeFileSync(outFile, JSON.stringify(results, null, 2), 'utf8');
}
