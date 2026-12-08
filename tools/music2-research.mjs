#!/usr/bin/env node
// tools/music2-research.mjs — helper for content/music2.json (the second music round).
// For each candidate song: LRCLIB synced-lyrics matches (track, artist, duration) + YouTube search results with lengths.
// No cookies, no account, no personal data; generic User-Agent.
//
//   node tools/music2-research.mjs <out.json> "Artist|Title" ["Artist|Title" ...]
//   node tools/music2-research.mjs --lrc <lrclib id>        print synced lyrics of one LRCLIB record
//   node tools/music2-research.mjs --yt "query"             print YouTube search results
//   node tools/music2-research.mjs --heat <videoId>         print "Most replayed" peaks (if YouTube shows the graph)

import { writeFile } from 'node:fs/promises';
import { searchYouTube, extractInitialData } from './find-yt.mjs';

const UA_LRC = 'ng2026-tools/1.0 (family party game, no contact)';
const UA_WEB = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function lrcSearch(q) {
  const r = await fetch('https://lrclib.net/api/search?q=' + encodeURIComponent(q), { headers: { 'user-agent': UA_LRC } });
  if (!r.ok) return [];
  return r.json();
}

async function lrcGet(id) {
  const r = await fetch('https://lrclib.net/api/get/' + id, { headers: { 'user-agent': UA_LRC } });
  if (!r.ok) throw new Error('lrclib HTTP ' + r.status);
  return r.json();
}

// "Most replayed" heat markers from the watch page (only for videos where YouTube shows the graph).
async function heat(id) {
  const r = await fetch('https://www.youtube.com/watch?hl=en&v=' + id, { headers: { 'user-agent': UA_WEB, 'accept-language': 'en-US,en;q=0.8' } });
  const html = await r.text();
  const lenM = html.match(/"lengthSeconds":"(\d+)"/);
  const out = { id, length: lenM ? +lenM[1] : null, markers: [] };
  const walk = (o) => {
    if (Array.isArray(o)) { for (const x of o) walk(x); return; }
    if (!o || typeof o !== 'object') return;
    if (o.heatMarkerRenderer) {
      const h = o.heatMarkerRenderer;
      out.markers.push({ t: h.timeRangeStartMillis / 1000, d: h.markerDurationMillis / 1000, v: h.heatMarkerIntensityScoreNormalized });
      return;
    }
    if (o.markerType === 'MARKER_TYPE_HEATMAP' && Array.isArray(o.markers)) {
      for (const m of o.markers) out.markers.push({ t: +m.startMillis / 1000, d: +m.durationMillis / 1000, v: m.intensityScoreNormalized });
      return;
    }
    for (const k in o) walk(o[k]);
  };
  const data = extractInitialData(html);
  walk(data);
  return out;
}

const args = process.argv.slice(2);
if (args[0] === '--lrc') {
  const j = await lrcGet(args[1]);
  console.log(`${j.id} | ${j.artistName} — ${j.trackName} | ${j.albumName} | ${j.duration}s`);
  console.log(j.syncedLyrics || '(no synced lyrics)\n' + (j.plainLyrics || ''));
} else if (args[0] === '--yt') {
  for (const v of await searchYouTube(args[1])) console.log(v.id, '[' + v.channel + ']', v.title, v.length, v.views);
} else if (args[0] === '--heatall') {
  // --heatall <id> <from> <to> : every marker in [from, to] seconds
  const h = await heat(args[1]);
  const from = +(args[2] ?? 0), to = +(args[3] ?? 1e9);
  console.log(args[1], 'len', h.length, h.markers.filter((m) => m.t >= from && m.t <= to).map((m) => `${m.t.toFixed(1)}:${m.v.toFixed(2)}`).join(' '));
} else if (args[0] === '--cap') {
  // --cap <id> : caption tracks of a video (manual or auto), printed with times
  const r = await fetch('https://www.youtube.com/watch?hl=en&v=' + args[1], { headers: { 'user-agent': UA_WEB, 'accept-language': 'en-US,en;q=0.8' } });
  const html = await r.text();
  const m = html.match(/"captionTracks":(\[.*?\])/);
  if (!m) { console.log('no caption tracks'); process.exit(0); }
  const tracks = JSON.parse(m[1]);
  for (const t of tracks) console.log('track', t.languageCode, t.kind || 'manual', t.name?.simpleText || '');
  const t = tracks.find((x) => x.languageCode === (args[2] || 'ru')) || tracks[0];
  const c = await fetch(t.baseUrl + '&fmt=json3', { headers: { 'user-agent': UA_WEB } });
  const body = await c.text();
  if (!body) { console.log('caption body empty (HTTP ' + c.status + ')'); process.exit(0); }
  const j = JSON.parse(body);
  for (const e of j.events || []) {
    const s = (e.segs || []).map((x) => x.utf8).join('').trim();
    if (s) console.log((e.tStartMs / 1000).toFixed(2), s);
  }
} else if (args[0] === '--heat') {
  for (const id of args.slice(1)) {
    const h = await heat(id);
    const top = [...h.markers].sort((a, b) => b.v - a.v).slice(0, 6).sort((a, b) => a.t - b.t);
    console.log(id, 'len', h.length, 'markers', h.markers.length, 'peaks:', top.map((m) => `${m.t.toFixed(0)}s(${m.v.toFixed(2)})`).join(' '));
    await sleep(600);
  }
} else {
  const [outFile, ...pairs] = args;
  const out = {};
  for (const p of pairs) {
    const [artist, title] = p.split('|');
    const lrc = await lrcSearch(`${artist} ${title}`);
    await sleep(1500);
    let yt = [];
    try { yt = await searchYouTube(`${artist} ${title}`); } catch (e) { yt = [{ error: String(e) }]; }
    await sleep(700);
    out[p] = {
      lrc: lrc.slice(0, 8).map((x) => ({ id: x.id, track: x.trackName, artist: x.artistName, album: x.albumName, dur: x.duration, synced: !!x.syncedLyrics })),
      yt: yt.slice(0, 8),
    };
    console.log('\n## ' + p);
    for (const x of out[p].lrc) console.log('  LRC', x.id, x.artist, '—', x.track, '|', x.album, '|', x.dur, x.synced ? 'SYNCED' : 'plain');
    for (const v of out[p].yt) console.log('  YT ', v.id, '[' + v.channel + ']', v.title, v.length);
  }
  if (outFile) await writeFile(outFile, JSON.stringify(out, null, 2), 'utf8');
}
