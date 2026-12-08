#!/usr/bin/env node
// tools/find-yt.mjs (MUSIC) — find YouTube video ids for the melody round.
//
//   node tools/find-yt.mjs                 search every song, write content/songs.json
//   node tools/find-yt.mjs --only "Тучи,APT."  search these songs only (others keep their ids from content/songs.json)
//   node tools/find-yt.mjs --search "query"   print raw search results (debug)
//   node tools/find-yt.mjs --dry           do not write content/songs.json
//
// Input:  tools/songs-seed.json  (song list; optional per song: q, match, artistMatch, start, yt, alts, avoid)
// Output: content/songs.json     (CONTRACT schema: {sections:[{title, songs:[{title, artist, year, lang, yt, start, dur, alts}]}]})
//         tools/yt-search.json   (top candidates per song with channel, title, length, oEmbed status — for review)
//
// How a pick is made: the YouTube results page (ytInitialData) is parsed for videos; candidates with
// covers/karaoke/live/remix/slowed etc. are dropped; an auto-generated "<Artist> - Topic" upload whose
// title matches wins (audio starts at 0); other matching uploads become alts. Every chosen id must pass
// the oEmbed check (401/403 = embedding disabled). The real check is tools/check-embed.html in a browser.
// No cookies, no account, generic browser User-Agent.

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SEED = path.join(ROOT, 'tools', 'songs-seed.json');
const OUT = path.join(ROOT, 'content', 'songs.json');
const REPORT = path.join(ROOT, 'tools', 'yt-search.json');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAX_ALTS = 2;

const args = process.argv.slice(2);
const DRY = args.includes('--dry');
const onlyIdx = args.indexOf('--only');
const ONLY = onlyIdx >= 0 ? args[onlyIdx + 1].split(',').map((x) => x.trim()) : null; // comma-separated titles

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function norm(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function extractInitialData(html) {
  const marks = ['var ytInitialData = ', 'window["ytInitialData"] = '];
  for (const mark of marks) {
    const i = html.indexOf(mark);
    if (i < 0) continue;
    const from = i + mark.length;
    const end = html.indexOf(';</script>', from);
    if (end < 0) continue;
    try { return JSON.parse(html.slice(from, end)); } catch { /* try next */ }
  }
  return null;
}

const text = (t) => (t ? (t.simpleText ?? (t.runs || []).map((r) => r.text).join('')) : '');

export function collectVideos(data) {
  const out = [];
  const walk = (o) => {
    if (Array.isArray(o)) { for (const x of o) walk(x); return; }
    if (!o || typeof o !== 'object') return;
    if (o.videoRenderer && o.videoRenderer.videoId) {
      const v = o.videoRenderer;
      out.push({
        id: v.videoId,
        title: text(v.title),
        channel: text(v.ownerText) || text(v.longBylineText),
        length: text(v.lengthText),
        views: text(v.viewCountText),
        badges: (v.ownerBadges || []).map((b) => b.metadataBadgeRenderer?.style).filter(Boolean),
      });
      return;
    }
    for (const k in o) walk(o[k]);
  };
  walk(data);
  const seen = new Set();
  return out.filter((v) => (seen.has(v.id) ? false : seen.add(v.id)));
}

function seconds(len) {
  const p = String(len || '').split(':').map(Number);
  if (!p.length || p.some(Number.isNaN)) return null;
  return p.reduce((a, b) => a * 60 + b, 0);
}

// norm() leaves only letters, digits and single spaces, so words are matched between spaces (\b is ASCII-only).
// BAD: not the original studio recording (covers, live/TV, other versions, edits).
const BAD_WORDS = [
  'cover', 'covers', 'karaoke', 'караоке', 'кавер', 'live', 'концерт', 'concert', 'remix', 'ремикс', 'mix', 'slowed',
  'sped', 'speed', 'nightcore', '8d', 'минус', 'minus', 'instrumental', 'инструментал', 'reaction', 'реакция', 'hour',
  'hours', 'час', 'tutorial', 'урок', 'piano', 'пианино', 'guitar', 'гитара', 'drum', 'drums', 'tiktok', 'mashup',
  'мэшап', 'parody', 'пародия', 'shorts', 'cutted', 'отрывок', 'extended', 'megamix', 'medley', 'version', 'версия',
  'acapella', 'cappella', 'sing along', 'singalong', 'tagalog', 'mandarin', 'italian', 'español', 'espanol', 'sub',
  'phonk', 'dance', 'танец', 'diet', 'vocoded', 'edition', 'festival', 'фестиваль', 'fest', 'show', 'шоу', 'stage',
  'выступление', 'песня года', 'new wave', 'новая волна', 'привет андрей', 'mama', 'awards', 'премия', 'performance',
  'together at home', 'rem x', 'sing off', 'перевод', 'транскрипция', 'jimmy fallon', 'peppa', 'react', 'kids version',
];
const BAD = new RegExp('(?:^| )(' + BAD_WORDS.map((w) => norm(w)).join('|') + ')(?= |$)');
const FILLER = /(?:^| )(official|music|audio|video|hd|hq|4k|mv|m v|remastered|remaster|lyric|lyrics|клип|аудио|премьера|ost|from|из|м ф|к ф|мультфильма|\d{2,4})(?= |$)/g;

function stripTitle(t, artists) {
  let s = ' ' + t + ' ';
  for (const a of artists) if (a) s = s.split(' ' + a + ' ').join(' ');
  return s.replace(FILLER, ' ').replace(FILLER, ' ').replace(/\s+/g, ' ').trim();
}

export function scoreCandidate(song, c) {
  const t = norm(c.title);
  const ch = norm(c.channel.replace(/ - Topic$/i, ''));
  const isTopic = / - topic$/i.test(c.channel || '');
  const titles = [song.title, ...(song.match || [])].map(norm).filter(Boolean);
  const artists = [song.artist, ...(song.artistMatch || [])].map(norm).filter(Boolean);
  const titleOk = titles.some((x) => t.includes(x));
  const channelOk = artists.some((a) => ch.includes(a) || a.includes(ch));
  const artistInTitle = artists.some((a) => t.includes(a));
  const stripped = stripTitle(t, artists);
  const exact = titles.some((x) => stripTitle(x, []) === stripped);
  const len = seconds(c.length);
  const reasons = [];
  let score = 0;
  const allow = (song.allow || []).map(norm);
  const badHit = (t.match(BAD) || [])[1];
  if (badHit && !allow.includes(badHit)) { score -= 1000; reasons.push('bad:' + badHit); }
  if (len !== null && (len < 75 || len > 9 * 60)) { score -= 1000; reasons.push('length'); }
  if (!titleOk) { score -= 500; reasons.push('title-miss'); }
  if (isTopic && channelOk) { score += 100; reasons.push('topic'); }
  else if (isTopic) { score += 10; reasons.push('topic-other-artist'); }
  if (channelOk) { score += 40; reasons.push('artist-channel'); }
  else if (artistInTitle) score += 5;
  if (exact) { score += 40; reasons.push('exact'); }
  if (c.badges.some((b) => /ARTIST/.test(b))) { score += 25; reasons.push('artist-badge'); }
  else if (c.badges.some((b) => /VERIFIED/.test(b))) { score += 10; reasons.push('verified'); }
  if (/vevo/i.test(c.channel)) { score += 20; reasons.push('vevo'); }
  if (/audio|аудио/i.test(c.title)) { score += 10; reasons.push('audio'); }
  if (/lyric|текст|lyrics/i.test(c.title)) { score -= 10; reasons.push('lyrics'); }
  if (/video|клип|\bmv\b|m\/v/i.test(c.title)) { score -= 15; reasons.push('music-video'); }
  return { score, isTopic, titleOk, artistOk: channelOk || artistInTitle, exact, reasons };
}

async function get(url) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': UA, 'accept-language': 'en-US,en;q=0.8,ru;q=0.6' } });
      return { status: res.status, body: await res.text() };
    } catch (e) {
      if (attempt === 3) return { status: 0, body: String(e) };
      await sleep(800 * attempt);
    }
  }
}

export async function searchYouTube(query) {
  const url = 'https://www.youtube.com/results?hl=en&gl=KZ&search_query=' + encodeURIComponent(query);
  const { status, body } = await get(url);
  if (status !== 200) throw new Error('search HTTP ' + status);
  const data = extractInitialData(body);
  if (!data) throw new Error('ytInitialData not found');
  return collectVideos(data);
}

// 200 = embeddable per oEmbed; 401/403 = embedding disabled; 404 = gone/private. Weaker than a real player check.
export async function oembed(id) {
  const url = 'https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + id);
  const { status, body } = await get(url);
  let title = null, author = null;
  if (status === 200) { try { const j = JSON.parse(body); title = j.title; author = j.author_name; } catch {} }
  return { status, title, author };
}

async function findSong(song) {
  const queries = song.q ? [song.q] : [`${song.artist} ${song.title}`];
  queries.push((song.q || `${song.artist} ${song.title}`) + ' topic');
  const pool = new Map();
  for (const q of queries) {
    let vids = [];
    try { vids = await searchYouTube(q); } catch (e) { console.error('  search failed:', q, e.message); }
    for (const v of vids) if (!pool.has(v.id)) pool.set(v.id, v);
    await sleep(400);
  }
  const avoid = new Set(song.avoid || []);
  const ranked = [...pool.values()]
    .filter((c) => !avoid.has(c.id))
    .map((c) => ({ ...c, ...scoreCandidate(song, c) }))
    .sort((a, b) => b.score - a.score);
  const usable = ranked.filter((c) => c.score > 0);

  const chosen = [];
  const pins = [song.yt, ...(song.alts || [])].filter(Boolean);
  for (const id of pins) if (!chosen.includes(id)) chosen.push(id);
  const checked = {};
  for (const c of usable) {
    if (chosen.length >= 1 + MAX_ALTS) break;
    if (chosen.includes(c.id)) continue;
    const o = await oembed(c.id);
    checked[c.id] = o.status;
    await sleep(150);
    if (o.status === 200) chosen.push(c.id);
  }
  for (const id of pins) if (!(id in checked)) { checked[id] = (await oembed(id)).status; }
  const top = ranked.slice(0, 10).map((c) => ({ id: c.id, score: c.score, channel: c.channel, title: c.title, length: c.length, views: c.views, reasons: c.reasons.join(','), oembed: checked[c.id] ?? null }));
  const primary = chosen[0] ? ranked.find((c) => c.id === chosen[0]) : null;
  return { yt: chosen[0] || null, alts: chosen.slice(1), primaryIsTopic: !!(primary && primary.isTopic), top, checked };
}

async function debugSearch(q) {
  const vids = await searchYouTube(q);
  for (const v of vids) console.log(v.id, "[" + v.channel + "]", v.title, v.length, v.badges.join(","));
}

async function main() {
  const si = args.indexOf("--search");
  if (si >= 0) return debugSearch(args[si + 1]);
  const seed = JSON.parse(await readFile(SEED, 'utf8'));
  let prev = null;
  try { prev = JSON.parse(await readFile(OUT, 'utf8')); } catch {}
  const prevById = new Map();
  if (prev) for (const s of prev.sections) for (const x of s.songs) prevById.set(s.title + '|' + x.title, x);
  let report = {};
  try { report = JSON.parse(await readFile(REPORT, 'utf8')); } catch {}

  const out = { sections: [] };
  const lines = [];
  for (const sec of seed.sections) {
    const songs = [];
    for (const s of sec.songs) {
      const key = sec.title + '|' + s.title;
      let yt, alts;
      if (ONLY && !ONLY.includes(s.title) && prevById.has(key)) {
        ({ yt, alts } = prevById.get(key));
      } else {
        const r = await findSong(s);
        yt = r.yt; alts = r.alts;
        report[key] = { query: s.q || `${s.artist} ${s.title}`, chosen: [r.yt, ...r.alts], primaryIsTopic: r.primaryIsTopic, top: r.top };
        lines.push(`${sec.title} | ${s.title} | ${r.yt || 'NONE'} ${r.primaryIsTopic ? '(topic)' : '(not topic)'} | alts ${r.alts.length}`);
      }
      const song = { title: s.title, artist: s.artist, year: s.year, lang: s.lang, yt, start: s.start ?? 0, dur: 12, alts };
      if (s.yearApprox) song.yearApprox = true;
      if (s.spare) song.spare = true;
      songs.push(song);
    }
    songs.sort((a, b) => (a.spare ? 1 : 0) - (b.spare ? 1 : 0));
    out.sections.push({ title: sec.title, songs });
  }
  await writeFile(REPORT, JSON.stringify(report, null, 2) + '\n', 'utf8');
  if (!DRY) await writeFile(OUT, JSON.stringify(out, null, 2) + '\n', 'utf8');
  console.log(lines.join('\n'));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
