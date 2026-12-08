# ng2026 — contract (all builders code to this)

Static site, no build step, ES modules, served from GitHub Pages (`https://qqmber8.github.io/ng2026/`) and locally via `python -m http.server 8080 --bind 127.0.0.1` from the repo root. Must work in desktop Chrome (host) and mobile Safari/Chrome (phones). No personal data in this repo: no guest names, no emails. All text UTF-8; Russian and Kazakh (ә ғ қ ң ө ұ ү һ і) must render.

## Files and owners
```
index.html                 host screen (owner: SHELL)
p.html                     phone: captain or host remote (owner: SHELL)
css/host.css, css/phone.css (SHELL)
fonts/                      woff2 with Cyrillic + Kazakh glyphs (SHELL)
vendor/mqtt.min.js          mqtt.js browser bundle, global `mqtt` (CORE)
vendor/qrcode.js            qrcode-generator (MIT), global `qrcode` (CORE)
js/core/state.js            pure host state + reducer (CORE)
js/core/teams.js            team balancing (CORE)
js/core/store.js            localStorage persistence + file export/import (CORE)
js/core/net.js              multi-broker MQTT link (CORE)
js/core/ids.js              randomId(n), roomCode() (CORE)
js/host/music.js            YouTube IFrame wrapper + preflight (MUSIC)
js/host/music-check.js      "Проверка музыки" screen (MUSIC)
js/host/app.js              host shell: screens, keys, render loop, wiring (SHELL)
js/phone/app.js             phone shell: join, team pick, generic views, host remote (SHELL)
js/rounds/index.js          registry: export const ROUNDS = [r1, r2, r4, r5] (SHELL)
js/rounds/r1-melody.js      (ROUNDS-A)
js/rounds/r4-bat.js         (ROUNDS-A)
js/rounds/r2-quiz.js        (ROUNDS-B)
js/rounds/r5-final.js       (ROUNDS-B)
content/songs.json, quiz.json, bat.json, final.json (CONTENT / MUSIC)
tests/*.test.mjs            node --test (each owner for own modules)
tools/                      dev helpers (sim-phones.mjs etc.)
```
Each builder writes only its own files. Do not commit; the coordinator commits.

## Host state (js/core/state.js)
```js
export function initialState({room, hostKey}) // -> State
export function reduce(state, action, ctx)     // pure; ctx = {now:number(ms), rounds: ROUNDS map by id, content}; returns new State (never mutates)
export function scores(state)                  // -> {[teamId]: number} = sum of scoreLog
export function publicView(state, ctx)         // -> PublicState (what phones get)
export function hostView(state, ctx)           // -> object|null for host remote (round.publicHost)
```
State:
```js
{ v:1, seq:0, room:'K7QX2P', hostKey:'a8f3k2m9q1',
  screen:'start'|'setup'|'teams'|'lobby'|'round'|'scores'|'music-check',
  people:[{name:'…', gen:'old'|'adult'|'young'|'kid'}],   // LOCAL ONLY, never in publicView
  teams:[{id:'t1', name:'Мандарины', color:'#FF8F00', members:[0,3,7]}], // members = indexes in people
  scoreLog:[{team:'t1', pts:2, src:'r2', note:'q3', seq:41}],
  roundId:null|'r1'|'r2'|'r4'|'r5',
  rounds:{ r1:RoundState|undefined, ... },
  live:false,                         // phones-off mode
  devices:{ [deviceId]:{team:'t1'|null, role:'cap'|'host', lastSeen:ms} } }
```
Every reduce that changes state increments `seq`.
Global actions: `{type:'screen/go', screen}`, `{type:'people/set', people}`, `{type:'teams/set', teams}`, `{type:'round/start', id}` (calls `round.init(content[id])` if no state yet, sets screen 'round'), `{type:'round/reset', id}`, `{type:'score/add', team, pts, note}`, `{type:'score/undo'}` (removes last scoreLog entry), `{type:'live/toggle'}`, `{type:'phone/in', msg}` (see Net). Any other `{type:'<roundId>/…'}` goes to that round's `reduce`; round score events are appended to scoreLog with `src:roundId`.
`phone/in` handling: kind 'hello' → upsert devices; kind 'host' → if `msg.key===state.hostKey` dispatch `msg.payload.action` (whitelist: screen/go, score/add, score/undo, live/toggle, `<round>/…`); kinds 'answer'|'bet'|'order'|'number' → forwarded to current round as `{type:'<roundId>/phone', team:msg.team, kind, payload, at:ctx.now}`; ignored if no current round or team unknown.

## Teams (js/core/teams.js)
```js
export const TEAM_PRESETS = [{name:'Мандарины',color:'#FF8F00'},{name:'Ёлки',color:'#2E9E4F'},{name:'Снежинки',color:'#2F80ED'},{name:'Звёзды',color:'#9B51E0'}]
export function suggestTeamCount(nPeople)        // <=16 -> 3, else 4
export function balanceTeams(people, n, seed)    // -> [[personIndex,...], ...] n arrays; each generation spread round-robin; sizes differ by <=1; deterministic for a seed
```

## Round module interface (js/rounds/*.js)
```js
export const id = 'r2';                 // 'r1'|'r2'|'r4'|'r5'
export const title = 'Битва поколений';
export const usesPhones = true;
export function init(content)                         // -> RoundState (pure)
export function reduce(rs, action, ctx)               // -> {rs, score:[{team, pts, note}]}  (pure; score may be [])
   // ctx = {now, teams:[{id,name,color}], live:boolean}
export function publicPhone(rs, ctx)                  // -> PhoneView (see below) for captains
export function publicHost(rs, ctx)                   // -> object|null for host remote
export function render(el, rs, ctx, api)              // host DOM; api = {dispatch(action), music, now()}; must be idempotent (called after every state change)
export const keys = {' ':'r2/next', 'Enter':'r2/next'}  // optional extra keys: key -> action type
export function done(rs)                              // -> boolean (round finished)
```
Timers: store absolute deadlines in host ms (`ctx.now`); host shell dispatches `{type:'<id>/tick'}` every 250 ms while a round is active; rounds close on tick when past deadline.

## PhoneView (what a captain screen shows)
```js
{view:'wait', text:'…'}
{view:'choice', qid:'q3', n:4, msLeft:15000, mine:null|0..3}          // 4 coloured buttons A–D (▲ ◆ ● ■)
{view:'bet', qid:'f2', min:1, max:3, mine:null|n, topic:'…'}
{view:'order', qid:'f3', items:['…','…','…','…'], msLeft, mine:null|[..]} // tap in order
{view:'number', qid:'tb1', msLeft, mine:null|number}
{view:'result', text:'+2 · правильно', tone:'good'|'bad'|'neutral'}
```
Option colours/shapes (both screens): A `#E21B3C` ▲, B `#1368CE` ◆, C `#D89E00` ●, D `#26890C` ■.

## PublicState (published to phones)
```js
{seq, room, screen, live, teams:[{id,name,color}], scores:{t1:5,...}, roundId, roundTitle,
 phone: PhoneView|null, answered:['t1','t3'], hostRemote: object|null }
```

## Net (js/core/net.js)
```js
export const BROKERS = ['wss://broker.emqx.io:8084/mqtt','wss://broker.hivemq.com:8884/mqtt','wss://test.mosquitto.org:8081/mqtt']
export function createLink({room, role:'host'|'phone', deviceId, onState, onIn, onStatus, brokers=BROKERS})
  // -> {publishState(obj), send(msg), close(), status()}
```
Topics: `ngg26/<room>/state` (host publishes PublicState, retain:true, qos 0), `ngg26/<room>/in` (phones publish, qos 0).
Phone msg: `{mid: randomId(10), from: deviceId, team:'t1'|null, kind:'hello'|'answer'|'bet'|'order'|'number'|'host', payload:{…}, key?: hostKey}`.
Connect to every broker at once (`reconnectPeriod: 2000`, `connectTimeout: 8000`, `clean:true`); publish to every connected broker; on receive dedupe by `mid` (keep last 1000) and drop states with `seq <= lastSeq` (unless room changed). `onStatus({connected, total})` on every change. Phones resend an unacknowledged action every 1.5 s until the published state shows it (round's `mine` / `answered`), max 5 tries. Host republishes state at most every 150 ms (coalesce) and at least every 5 s.

## Music (js/host/music.js)
```js
export function createMusic(el)   // -> {ready:Promise, play(clip,{onEnd}), replay(), extend(ms), stop(), fadeOut(ms), lastError}
export async function checkClip(music, clip) // -> {ok:boolean, usedId:string|null, error:number|null}
```
Clip: `{yt:'VIDEOID', start:12, dur:12, alts:['ID2','ID3']}`. On player error (2, 5, 100, 101, 150, 153) switch to next alt automatically.

## Content schemas
songs.json `{sections:[{title:'70-е', songs:[{title, artist, year, lang:'ru'|'kz'|'en'|…, yt, start, dur, alts:[]}]}]}`
quiz.json `{questions:[{id:'q1', for:'old'|'young'|'kid'|'all', type:'text'|'emoji'|'audio', lang:'ru'|'kz', q:'…', options:['…','…','…','…'], correct:0..3, clip?:Clip, src:'url or note'}]}`
bat.json `{questions:[{q:'…', lang:'ru'|'kz'}]}`
final.json `{questions:[{id:'f1', topic:'…', type:'choice'|'order', q:'…', options:[4], correct:0..3 | [i,i,i,i], maxBet:3|5, src}], tiebreak:[{id:'tb1', q:'…', answer:number, src}]}`

## Scoring (fixed)
- r1: host awards 1 point per team that answered (keys 1–4 toggle; several teams allowed for a disputed answer).
- r2: correct = 2; fastest correct team +1. Live mode: no phones; on reveal host toggles teams that were correct (+2 each), no speed bonus.
- r4: elimination; when one player remains: winner's team +3, last eliminated +2, the one before +1.
- r5: before each question captains bet 1..maxBet (default 1 if no bet when question opens); correct +bet, wrong or no answer −bet. Tie for first after 3 questions -> tiebreak number question, closest wins +1. Live mode: bet = 2 for all, host toggles correct teams on reveal.

## Keys (host shell)
Space/Enter = next, 1–4 = toggle point for team 1–4 (in r1/r2-live/r5-live) or `score/add +1` elsewhere, Shift+1–4 = −1, Backspace = score/undo, R = replay music, P = pause/resume music, S = scoreboard toggle, L = live mode toggle, M = music check, Esc = back to lobby.

## CHANGES (CORE, 08.12) — additions and clarifications; everything above still holds
1. **Host remote message and stale presses.** State gets one more field `ctlSeq` (the `seq` of the last *control* action). A host-remote message is `{kind:'host', key, payload:{action, seq}}`, where `payload.seq` = the `PublicState.seq` the remote was showing when pressed. It is applied only if `payload.seq >= state.ctlSeq`; a missing `seq` counts as stale. Control actions = everything except `phone/in` answers/hellos, `<round>/tick` and `<round>/phone`. Why not `payload.seq < state.seq`: phone answers, hellos and the 250 ms ticks raise `seq` between what the remote shows and the press arriving, so most remote presses would be dropped. Double "next" (keyboard + remote) and the same press delivered twice are still applied once (tested). The remote may not send `<round>/phone` or `<round>/tick`. Two quick presses from the remote before its screen refreshes count as one: the remote UI should wait for a newer `seq` before the next press.
2. **`answered` in PublicState** comes from an optional round export `answered(rs, ctx) -> ['t1',…]` (team ids that already answered/bet the current question); if a round does not export it, from `phone.answered` when `publicPhone` puts an array there; else `[]`. Rounds with phone input (r2, r5) should export `answered`, otherwise phones cannot see that their answer was taken and keep resending (harmless, max 5).
3. **Phone answer payload** (proposed by CORE, to confirm with ROUNDS-B and SHELL): `payload = {qid, value}` where `value` has the type of the view's `mine` (choice: 0..3, bet: n, order: [i,…], number: n). `tools/sim-phones.mjs` also sends the alias `choice` / `bet` / `order` next to `value`.
4. **`net.send(msg, isAcked?)`**: optional second argument `isAcked(publicState) -> boolean`; when given, net resends the same message (same `mid`) every 1.5 s until `isAcked` is true on a received state, max 5 sends or 30 s. Returns the `mid`. Missing `mid` / `from` are filled in (`randomId(10)`, `deviceId`).
5. **`phone` in PublicState** is set only while `screen` is `'round'` or `'scores'`; on other screens it is `null`. `hostRemote` is set whenever a round is current. Note: `hostRemote` goes to every phone (same topic), so `publicHost` must not contain correct answers before the reveal.
6. **`round/reset {id}`** removes that round's state and the points it gave (`scoreLog` entries with `src === id`); manual points stay. If it is the current round, it is re-initialised at once.
7. **`hello`**: `devices[from] = {team (null if unknown), role: 'host' if msg.key === hostKey else 'cap', lastSeen: ctx.now}`.
8. **Robustness**: an exception thrown by a round's `init`, `reduce`, `publicPhone` or `publicHost` is logged (`console.error`) and the action is ignored; state stays as it was. Rounds get a copy of their state, so a round that mutates its input cannot corrupt history. A round reduce that returns an equal state and no score does not raise `seq`.
9. **store.js**: keys `ng26.state.<room>` and `ng26.lastRoom`; `save` never throws (returns `false` on quota/disabled storage); extra export `isState(s)`.
10. **Test command**: on Node 24 `node --test tests/` fails (a directory is treated as a module). Use `npm test` = `node --test "tests/*.test.mjs"`. Live net test: `node tests/net.integration.mjs` (or `npm run test:net`).

## DECISIONS (coordinator, 08.12 ~13:05) — settle CHANGES items
- Phone answer payload: phones (SHELL `p.html`) send `{qid, value, <alias>}` where alias is `choice` (answer), `bet` (bet), `order` (order) — same value twice. Rounds read `payload.value ?? payload.choice ?? payload.bet ?? payload.order`. Number view: `{qid, value}`.
- r2 and r5 export `answered(rs, ctx)`. `publicHost` of any round never contains a correct answer before reveal.
- `ctlSeq` rule from CHANGES 1 is accepted.

## CHANGES (ROUNDS-B, 08.12) — r2 / r5; everything above still holds
1. **Needs SHELL/CORE: `ctx.scores` for r5.** r5 needs the game totals `scores:{[teamId]:number}` (= `scores(state)` before the action) in the ctx given to `reduce`, `publicPhone`/`phoneFor`, `publicHost` and `render` — for the intro standings, the tie-for-first check after the last question and after each tiebreak, and the final standings. One line in `state.js` `roundCtx`: `scores: scores(state)`, and the same field in the host shell's render ctx. Without it r5 counts only its own points (tie check and final table wrong). r2 ignores it.
2. **`phoneFor(rs, ctx, teamId) -> PhoneView`** (r2, r5): per-team view — `mine` filled in; on reveal a per-team `{view:'result', text:'+3 · правильно ⚡ быстрее всех', tone:'good'}`. `publicPhone(rs, ctx)` = `phoneFor(rs, ctx, null)`: generic part, `mine:null`, result text = the right answer. Optional for the shell: publish `phones:{[teamId]:PhoneView}` (built with `phoneFor` when the round exports it) and let the phone prefer `phones[myTeam]` over `phone`. Without it phones work on the generic view + `answered`.
3. **`answered(rs, ctx)`** exported by r2 and r5: r2 — teams that answered the open question; r5 — teams that bet (topic phase) or answered (question / tiebreak).
4. **Live toggles**: `{type:'r2/award', team}` and `{type:'r5/award', team}` (same shape as `r1/award`); host keys 1–4 → `teams[k-1].id` while `state.live` (also accepted when the reveal was closed in live mode). Points apply at once on every toggle (r2 ±2; r5 ±2×bet so a team's sum for the question is exactly +bet or −bet; tiebreak ±1), so nothing is lost if the host leaves the round. Ignored in phone mode (keys 1–4 stay `score/add`).
5. **When points are given**: r2 phone mode — at close (all teams answered / deadline tick / Space ≥1.5 s after opening): +2 each correct, +1 ⚡ to the earliest correct (`at`, then arrival order). r5 — at close: ±bet for every team (no answer = −bet). Live mode r5: at close all teams −2 (nobody marked yet), each toggle flips a team to +2. Mode (phones/live) is fixed when the question closes (`rs.mode`).
6. **Payloads** read per DECISIONS: `value ?? choice|bet|order`; tiebreak number `{qid, value}` (numeric strings like "372" or "3,5" accepted). Tiebreak question timer 30 s (`TIEBREAK_MS`); only tied teams answer, others get a wait view.
7. **Double-press guard inside r2/r5**: `next` within 700 ms of the previous step is ignored; `next` closes an open question only ≥1.5 s after it opened.
8. **r2 content handling**: questions alternate audiences (round-robin by `for`, order kept within a group); `spare:true` questions are kept aside — key `x`/`ч` → `r2/spare` replaces the open question with an unused spare of the same audience (fresh 20 s, old qid answers ignored); `audio` without `clip` is shown as a text question; invalid questions are skipped and counted on the intro (`rs.bad`). r5 shows `years` (optional, aligned with `options`) on the order reveal.
9. **Shared file `js/rounds/ui-b.js`** (ROUNDS-B): styles injected once as `<style id="rb-style">` (classes `rb-*`), countdown ring, count-up, canvas confetti. Sizes scale with the viewport (`--u` = 1 px at 1920×1080, so 1536×864 at 125 % Windows scaling fits). Visual check page: `tools/harness-b.html?round=r2|r5&teams=3|4&live=1&clean=1&base=10,10,2,0`.
- (coordinator, ~13:40) `state.js`: round ctx now includes `scores` (total per team); new export `roundContext(state, ctx)` — the host shell must use it to build the ctx passed to `round.render`. `publicView` adds `phones: {[teamId]: PhoneView}|null` from optional `round.phoneFor(rs, ctx, teamId)`; phones render `state.phones?.[myTeam] ?? state.phone`.
