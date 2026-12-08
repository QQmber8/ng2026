// tests/r1hum.test.mjs — music-visual (08.12): round 1 block «Напой» (mode 'hum') and the video switch `videoMode`.
// Fixture only (content/music2.json is content, edited elsewhere).
import test from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };

const R = await import('../js/rounds/r1-music2.js');
const S = await import('../js/core/state.js');

const FIX = {
  items: [
    { id: 's1', mode: 'singalong', title: 'Поём', artist: 'SA', yt: 'YS', start: 30 },
    { id: 'h1', mode: 'hum', title: 'Хумпесня один', artist: 'Певец Первый', year: 1990, lang: 'ru', yt: 'YH1', alts: ['YH1b'], altStarts: { YH1b: 44 }, start: 40 },
    { id: 'c1', mode: 'chorus', title: 'Припевная', artist: 'X', yt: 'Y1', start: 10 },
    { id: 'h2', mode: 'hum', title: 'Хумпесня два', artist: 'Певица Вторая', yt: 'YH2', start: 50, after: 10 },
    { id: 'h3', mode: 'hum', title: 'Хумпесня три', artist: 'Певец Третий', yt: 'YH3', start: 60 },
    { id: 'h4', mode: 'hum', title: 'Хумпесня четыре', artist: 'Певец Четвёртый', yt: 'YH4', start: 70 },
    { id: 'hx', mode: 'hum', title: 'Запасная хумпесня', artist: 'Запасной Певец', yt: 'YH5', start: 20, spare: true },
    { id: 'l1', mode: 'line', title: 'Строчная', artist: 'LA', yt: 'YL', start: 50, stopAt: 62, prevLine: 'prev', answerLine: 'ans' },
    { id: 'a1', mode: 'auction', title: 'Аукционная', artist: 'AA', yt: 'YA', start: 5 },
  ],
  seed: 0,
};
const TEAMS = [{ id: 't1', name: 'Мандарины', color: '#FF8F00' }, { id: 't2', name: 'Ёлки', color: '#2E9E4F' }, { id: 't3', name: 'Снежинки', color: '#2F80ED' }];
const ctx = (now, extra = {}) => ({ now, teams: TEAMS, live: false, ...extra });
const red = (rs, a, now, extra) => R.reduce(rs, a, ctx(now, extra));
const isHumCard = (x) => R.current(x) && R.current(x).mode === 'hum' && x.phase === 'card';

// Space every second (Enter on a line buzz) until stop(rs)
function drive(rs, t, stop, extra) {
  for (let k = 0; k < 300 && !stop(rs); k++) {
    t += 1000;
    if (rs.phase === 'cont' && !(extra && extra.live)) { rs = red(rs, { type: 'r1/phone', team: 't1', kind: 'answer', payload: { qid: R.buzzQid(rs), value: 1 }, at: t }, t, extra).rs; continue; }
    rs = red(rs, { type: rs.phase === 'lbuzz' ? 'r1/right' : 'r1/next' }, t, extra).rs;
    rs = red(rs, { type: 'r1/tick' }, t + 10, extra).rs;
  }
  return { rs, t };
}
const toHum = (extra) => drive(R.init(FIX), 0, isHumCard, extra);

test('init: «Напой» sits after «Аукцион», before «Поём все»; items normalized like the others; spare kept', () => {
  const rs = R.init(FIX);
  assert.equal(rs.bad, 0);
  assert.deepEqual(rs.blocks.map((b) => b.mode), ['chorus', 'line', 'auction', 'hum', 'singalong']);
  const h = rs.items.filter((x) => x.mode === 'hum');
  assert.deepEqual(h.map((x) => x.id), ['h1', 'h2', 'h3', 'h4']);
  assert.equal(h[0].after, R.HUM_REVEAL_S);
  assert.equal(h[1].after, 10);
  assert.deepEqual(h[0].altStarts, { YH1b: 44 });
  assert.deepEqual(rs.spares.map((x) => x.id), ['hx']);
  assert.equal(R.humTurns(rs, ctx(0)), 3);                       // 4 songs, 3 teams -> 3 turns
  assert.equal(R.shownTotal(rs, ctx(0)), rs.items.length - 1);
});

test('hum turns: one per team in order; +2 own team, steal +1 by digit, time out -> steal, Space = nobody; then the next block', () => {
  let { rs, t } = toHum();
  const p0 = { ...rs.pts };
  const score = [];
  const step = (a, dt = 1000) => { t += dt; const r = red(rs, a, t); rs = r.rs; score.push(...r.score); return r; };
  step({ type: 'r1/next' });                                    // rules -> turn 1
  assert.equal(rs.phase, 'hum');
  assert.equal(R.humTeamOf(rs, ctx(t)), 't1');
  assert.equal(rs.mcmd.op, 'fade');
  step({ type: 'r1/right' });                                   // Enter before the start does nothing
  assert.equal(rs.phase, 'hum');
  step({ type: 'r1/next' });                                    // the hummer is ready: 30 s
  assert.equal(rs.phase, 'humGo');
  assert.equal(rs.deadline, t + R.HUM_MS);
  step({ type: 'r1/next' });                                    // Space while humming: nothing
  assert.equal(rs.phase, 'humGo');
  step({ type: 'r1/right' }, 5000);
  assert.equal(rs.phase, 'reveal');
  assert.equal(rs.verdict, 'right');
  assert.deepEqual(score, [{ team: 't1', pts: R.HUM_PTS, note: 'h1 · Хумпесня один · напели' }]);
  assert.equal(rs.mcmd.op, 'play');                             // the song now, from its reveal start, with the video
  assert.deepEqual([rs.mcmd.clip.yt, rs.mcmd.clip.start, rs.mcmd.clip.dur], ['YH1', 40, R.HUM_REVEAL_S]);
  assert.equal(R.videoMode(rs), 'full');
  step({ type: 'r1/d2' });                                      // own team guessed: no steal toggles on the answer
  assert.equal(score.length, 1);

  step({ type: 'r1/next' });                                    // turn 2: Ёлки
  assert.equal(R.humTeamOf(rs, ctx(t)), 't2');
  assert.equal(R.videoMode(rs), 'off');
  step({ type: 'r1/next' });
  step({ type: 'r1/wrong' }, 3000);
  assert.equal(rs.phase, 'humSteal');
  step({ type: 'r1/right' });                                   // Enter in the steal phase is not «nobody»
  assert.equal(rs.phase, 'humSteal');
  step({ type: 'r1/d2' });                                      // the humming team cannot steal
  assert.equal(rs.phase, 'humSteal');
  step({ type: 'r1/d3' });                                      // Снежинки shouted first: +1 and the answer
  assert.equal(rs.phase, 'reveal');
  assert.equal(rs.verdict, 'steal');
  assert.deepEqual(score.slice(1), [{ team: 't3', pts: R.STEAL_PTS, note: 'h2 · Хумпесня два' }]);
  assert.equal(rs.mcmd.clip.dur, 10);
  step({ type: 'r1/d3' });                                      // same digit on the answer takes it back
  assert.equal(score[2].pts, -R.STEAL_PTS);
  step({ type: 'r1/d3' });
  assert.equal(score[3].pts, R.STEAL_PTS);

  step({ type: 'r1/next' });                                    // turn 3: Снежинки, the time runs out
  assert.equal(R.humTeamOf(rs, ctx(t)), 't3');
  step({ type: 'r1/next' });
  const dl = rs.deadline;
  rs = red(rs, { type: 'r1/tick' }, dl - 1).rs;
  assert.equal(rs.phase, 'humGo');
  rs = red(rs, { type: 'r1/tick' }, dl).rs;
  assert.equal(rs.phase, 'humSteal');
  assert.equal(rs.verdict, 'time');
  t = dl + 1000;
  step({ type: 'r1/next' });                                    // nobody
  assert.equal(rs.phase, 'reveal');
  assert.equal(rs.verdict, 'none');
  assert.equal(score.length, 4);
  step({ type: 'r1/next' });                                    // 3 teams -> 3 turns; h4 is not played
  assert.equal(rs.phase, 'card');
  assert.equal(R.current(rs).mode, 'singalong');
  assert.deepEqual([rs.pts.t1 - (p0.t1 || 0), (rs.pts.t2 || 0) - (p0.t2 || 0), rs.pts.t3 - (p0.t3 || 0)], [2, 0, 1]);
});

test('hum: the shell hold (P / scoreboard) freezes the 30 s; the deadline moves by the time held', () => {
  let { rs, t } = toHum();
  rs = red(rs, { type: 'r1/next' }, (t += 1000)).rs;
  rs = red(rs, { type: 'r1/next' }, (t += 1000)).rs;
  const dl = rs.deadline;
  rs = red(rs, { type: 'r1/hold', on: true }, t + 10000).rs;
  rs = red(rs, { type: 'r1/tick' }, t + 45000).rs;
  assert.equal(rs.phase, 'humGo');
  assert.deepEqual(R.phoneFor(rs, ctx(t + 45000), 't1').view, 'wait');   // phones: pause
  assert.equal(R.publicHost(rs, ctx(t + 45000)).msLeft, 20000);          // remote: time left stands at the hold
  rs = red(rs, { type: 'r1/hold', on: false }, t + 60000).rs;
  assert.equal(rs.deadline, dl + 50000);
  rs = red(rs, { type: 'r1/tick' }, dl + 50000 - 1).rs;
  assert.equal(rs.phase, 'humGo');
  rs = red(rs, { type: 'r1/tick' }, dl + 50000).rs;
  assert.equal(rs.phase, 'humSteal');
});

test('hum: the song reaches only the humming captain (by id); never in publicHost / other phones / the generic view', () => {
  let st = S.initialState({ room: 'TEST01', hostKey: 'k', secret: 's' });
  const c = (now) => ({ now, rounds: { r1: R }, content: { r1: FIX } });
  st = S.reduce(st, { type: 'teams/set', teams: TEAMS.map((x) => ({ ...x, members: [] })) }, c(0));
  st = S.reduce(st, { type: 'round/start', id: 'r1' }, c(0));
  const { rs, t } = toHum();
  st = { ...st, rounds: { ...st.rounds, r1: rs } };
  let now = t;
  const secrets = FIX.items.filter((x) => x.mode === 'hum').flatMap((x) => [x.title, x.artist]);
  const seen = [];
  for (let k = 0; k < 12; k++) {
    now += 1000;
    const r1 = st.rounds.r1;
    const act = r1.phase === 'humGo' ? (k % 2 ? { type: 'r1/wrong' } : { type: 'r1/right' }) : r1.phase === 'humSteal' ? { type: 'r1/d1' } : { type: 'r1/next' };
    st = S.reduce(st, act, c(now));
    const x = st.rounds.r1;
    if (!['hum', 'humGo', 'humSteal'].includes(x.phase)) continue;
    seen.push(x.phase);
    const pv = S.publicView(st, c(now + 100));
    const it = R.current(x);
    const hummer = R.humTeamOf(x, { teams: TEAMS });
    const json = JSON.stringify(pv);
    for (const sec of secrets) assert.ok(!json.includes(sec), `${x.phase}: ${sec} in the public state`);
    assert.equal(pv.hostRemote.title, undefined);
    assert.equal(pv.phone.view, 'wait');                          // generic view: never the id view
    for (const tm of TEAMS) {
      const v = pv.phones[tm.id];
      if (tm.id === hummer && x.phase !== 'humSteal') {
        assert.equal(v.view, 'hum');
        assert.equal(v.id, it.id);
        assert.equal(v.go, x.phase === 'humGo');
        if (x.phase === 'humGo') assert.ok(v.msLeft > 0 && v.msLeft <= R.HUM_MS);
      } else {
        assert.equal(v.view, 'wait');
        assert.ok(!('id' in v));
      }
    }
    assert.ok(pv.hostRemote.now.length <= 60 && pv.hostRemote.say.length <= 160);
    assert.equal(pv.hostRemote.humTeam, hummer);
  }
  assert.ok(seen.includes('hum') && seen.includes('humGo') && seen.includes('humSteal'), seen.join());
});

test('hum: X before the start swaps in a spare song (fresh id for the phone); not after the 30 s started', () => {
  let { rs, t } = toHum();
  rs = red(rs, { type: 'r1/next' }, (t += 1000)).rs;
  const q0 = R.humQid(rs);
  rs = red(rs, { type: 'r1/spare' }, (t += 1000)).rs;
  assert.equal(rs.phase, 'hum');
  assert.equal(R.current(rs).id, 'hx');
  assert.notEqual(R.humQid(rs), q0);
  assert.equal(R.phoneFor(rs, ctx(t), 't1').id, 'hx');
  assert.equal(R.sparesLeft(rs), 0);
  rs = red(rs, { type: 'r1/next' }, (t += 1000)).rs;
  assert.equal(red(rs, { type: 'r1/spare' }, (t += 1000)).rs, rs);
});

test('hum: fewer songs than teams -> those songs; no hum songs -> no block; live mode -> no phone view, live rules', () => {
  const two = { items: FIX.items.filter((x) => !['h3', 'h4'].includes(x.id)) };
  let { rs, t } = drive(R.init(two), 0, isHumCard);
  assert.equal(R.humTurns(rs, ctx(t)), 2);
  ({ rs, t } = drive(rs, t, (x) => x.phase === 'card' && R.current(x).mode === 'singalong'));
  assert.equal(rs.phase, 'card');
  const none = { items: FIX.items.filter((x) => x.mode !== 'hum') };
  assert.deepEqual(R.init(none).blocks.map((b) => b.mode), ['chorus', 'line', 'auction', 'singalong']);
  const live = { live: true };
  ({ rs, t } = toHum(live));
  assert.match(R.rulesOf('hum', true)[0], /Ведущий тихо покажет/);
  rs = red(rs, { type: 'r1/next' }, t + 1000, live).rs;
  assert.equal(R.phoneFor(rs, ctx(t, live), 't1').view, 'wait');
  assert.match(R.publicHost(rs, ctx(t, live)).say, /покажите песню/);
});

test('hum: now/say and key hints in every hum phase; 18-char names fit', () => {
  const long = TEAMS.map((x, k) => ({ ...x, name: ['Супермегамандарины', 'Весёлые снеговички', 'Шоколадные зайчики'][k] }));
  const lc = (now) => ({ now, teams: long, live: false });
  let { rs, t } = toHum();
  const got = {};
  for (let k = 0; k < 8; k++) {
    const h = R.publicHost(rs, lc(t));
    got[rs.phase] = R.keyHints(rs, lc(t));
    assert.ok(h.now.length <= 60 && h.say.length <= 160, `${rs.phase}: ${h.now} | ${h.say}`);
    assert.ok(!h.now.endsWith('…'));
    t += 1000;
    rs = R.reduce(rs, rs.phase === 'humGo' ? { type: 'r1/wrong' } : { type: 'r1/next' }, lc(t)).rs;
  }
  assert.deepEqual(got.card, ['Пробел — первый ход']);
  assert.deepEqual(got.hum, ['Пробел — старт 30 с (напевающий готов)', 'X — другая песня']);
  assert.deepEqual(got.humGo, ['Enter — угадали (+2)', 'N — не угадали']);
  assert.deepEqual(got.humSteal, ['1–4 — кто крикнул первым (+1)', 'Пробел — никто, ответ']);
});

test('videoMode: the video only on the answer of chorus / line / auction / hum, dimmed on «Поём все», hidden everywhere else', () => {
  let rs = R.init(FIX);
  let t = 0;
  const modes = {};
  for (let k = 0; k < 300 && rs.phase !== 'end'; k++) {
    const it = R.current(rs);
    const key = `${it ? it.mode : '-'}:${rs.phase}`;
    (modes[key] = modes[key] || new Set()).add(R.videoMode(rs));
    t += 1000;
    let a = { type: 'r1/next' };
    if (rs.phase === 'cont') a = { type: 'r1/phone', team: 't2', kind: 'answer', payload: { qid: R.buzzQid(rs), value: 1 }, at: t };
    else if (['lbuzz', 'humGo'].includes(rs.phase)) a = { type: k % 2 ? 'r1/wrong' : 'r1/right' };
    else if (rs.phase === 'auAnswer') a = { type: 'r1/wrong' };
    else if (rs.phase === 'play' && it.mode === 'chorus' && k % 3 === 0) a = { type: 'r1/d1' };
    else if (rs.phase === 'buzz') a = { type: 'r1/right' };
    rs = red(rs, a, t).rs;
    rs = red(rs, { type: 'r1/tick' }, t + 10).rs;
  }
  assert.equal(rs.phase, 'end');
  assert.equal(R.videoMode(rs), 'off');
  for (const [key, set] of Object.entries(modes)) {
    const [mode, phase] = key.split(':');
    const want = phase === 'reveal' && ['chorus', 'line', 'auction', 'hum'].includes(mode) ? 'full' : phase === 'sing' ? 'dim' : 'off';
    assert.deepEqual([...set], [want], key);
  }
  for (const k of ['chorus:reveal', 'line:reveal', 'auction:reveal', 'hum:reveal', 'singalong:sing', 'chorus:play', 'hum:hum', 'hum:humGo', 'auction:bids']) assert.ok(modes[k], k);
  assert.equal(R.videoMode(null), 'off');
});
