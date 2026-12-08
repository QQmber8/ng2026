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

## CHANGES 08.12 fix-A1 (state.js, lobby, key hints) — everything above still holds unless changed here
1. **Host-remote round actions only on the round screen.** A `kind:'host'` press whose action is not a global host action (`screen/go`, `score/add`, `score/undo`, `live/toggle`, `remote/ack`, `game/restart-keep-teams`) is applied only if `state.screen === 'round'` and the action's round id is `state.roundId`; otherwise it is ignored (and acknowledged, item 2). Keyboard/shell dispatches are not affected (the shell sends round keys only on the round screen; ticks keep running on the scoreboard).
2. **Ack for ignored presses.** A host-remote press with the right key, a whitelisted action and a fresh `payload.seq` (`>= ctlSeq`) that changes nothing (round debounce, wrong phase, item 1, no-op global action) still returns a new state: `seq+1`, `ctlSeq = seq`, nothing else changes. The same press delivered again, or a stale press, is still dropped with no change (it is now older than `ctlSeq`). Wrong key, non-whitelisted action or missing `seq`: no change, no ack.
3. **`ctlSeq` in PublicState.** `publicView` adds `ctlSeq` (seq of the last control action). Phone hellos, pings, answers and ticks do not raise it, so the remote should treat its press as handled (or overtaken) when `state.ctlSeq > pressedSeq`, not on any `seq` bump.
4. **`secret`.** `initialState({room, hostKey, secret})` stores `secret` (string, else `null`) in the host state. It is never part of `publicView` / `hostView` (tested with the leak test). An old save without `secret` stays a valid state; the shell adds one on load.
5. **`{type:'game/restart-keep-teams'}`** (global; also allowed from the host remote): `scoreLog → []`, `rounds → {}`, `roundId → null`, `live → false`, `screen → 'lobby'`; keeps `room`, `hostKey`, `secret`, `people`, `teams`, `devices` and any other field (e.g. the shell's `boot`); `seq` keeps growing. No change when there is nothing to clear. Lobby: button «Заново с этими командами» (top, next to the title; shown only when there are points or started rounds), second click within 4 s confirms («Точно? Очки и раунды обнулятся»).
6. **`kind:'ping'`** (phone → host, same shape as hello): the same device upsert as `hello`, plus `beat:true` on the device (kept by later hellos). Not a control action: it raises `seq` (republish) but never `ctlSeq`, so it cannot make a remote press stale. Lobby: a captain device with `beat` not heard for more than 20 s shows grey «нет связи с капитаном»; a device that never pinged (older phone page) keeps the old behaviour («капитан на связи»). The lobby refreshes itself every 2 s.
7. **`score/undo` removes only the last manual entry** (`src:'host'`: keys 1–4 / Shift+1–4, remote ±1). Round points are taken back only by the round itself (r1/r2/r5 award toggles, r3c Z, r4 Z with compensating entries) or by `round/reset`. So Backspace and a round's own undo can never remove the same points, and a round's own totals («Итоги раунда») always match the game total. If there is no manual entry, `score/undo` changes nothing.
8. **Key hints strip** on the round screen (bottom, 40u high, `body.kh-off` hides it; key H toggles, remembered in `localStorage['ng26.keyhints']`). The stage is 40u shorter while it is shown (`#stage` height = `100vh − --bar − --kh`), so nothing in a round can sit under it (checked r1–r5 at 1920×1080 and 1536×864, r2 with a 3-line question and 4 two-line options). Round keys: optional round export `keyHints` = `string[]` or `(rs, ctx) => string[]` (items like `'X — выбыл'`, ctx = `roundContext`); without it a fallback map in `screens.js` by round id. Shell keys follow (P/R only for r1/r2, S, Esc, H); a key the round already names is not repeated.

## CHANGES 08.12 fix-A2 — signed traffic, host restarts, remote off-round; everything above still holds unless replaced here
1. **Game secret.** The host makes `secret` (16 random bytes, base64url, 22 chars; `net.js makeSecret()`) for a new game and keeps it in State (`initialState({room, hostKey, secret})`); a save without one gets a new one when it is opened (its phones must scan the QR again). `secret` never goes into `publicView` and never over the network. Links: captain `p.html?r=ROOM#k=SECRET`, remote `p.html?r=ROOM#k=SECRET&h=HOSTKEY` (the fragment is not sent to any server; old links with `?h=` in the query still give the host key). A phone without `#k=` shows «Отсканируйте QR-код на экране ещё раз»; a phone whose `#k=` belongs to another game (only wrongly signed states for 8 s) shows the banner «Код игры не подходит — отсканируйте QR-код на экране ещё раз».
2. **Signing (replaces the Net paragraph where they differ).** `createLink({room, role, deviceId, secret, onState, onIn, onStatus, onBeat?, brokers, mqttLib})` — `secret` is required. Every published message (state, retained state, phone messages) carries `sig` = HMAC-SHA256(key = UTF-8 of `secret`, data = `canonical(message without sig)`), base64url. `canonical` = JSON with object keys sorted at every level (`net.js canonical`). Receivers drop a message with a missing or wrong `sig` silently and count it in `status().dropped`; `sig` is removed before `onState` / `onIn`. Needs WebCrypto `crypto.subtle` (https or localhost; a phone without it gets the «scan the QR again» screen). `onBeat(state)` (phone): every correctly signed state, also a republish of a seen one — the phone's «host alive» signal (forged messages no longer count).
3. **Host-remote proof.** The remote never sends `hostKey`. Press: `{mid, kind:'host', team:null, hk, payload:{action, seq}}` with `hk = HMAC-SHA256(hostKey, mid + '|' + seq + '|' + canonical(action))` (`net.js hostProof(hostKey, mid, seq, action)`). Remote hello: `hk = hostProof(hostKey, mid, 'hello', null)`. The host passes every incoming message through `net.js verifyIn(msg, hostKey)`: any plaintext `key` is removed; a valid `hk` → the message gets `key: state.hostKey` (so the reducer's `msg.key === state.hostKey` checks are unchanged); a `host` message without a valid `hk` is dropped; a hello with a bad `hk` stays a captain hello.
4. **Host restarts (`boot`).** Each time a host page begins a game (new, «Продолжить», loaded from a file) it takes `boot = max(Date.now(), savedState.boot + 1)`, saves it in the State and publishes `{...publicView, boot}`. Phones accept a state if its `boot` is newer than the last seen, or the same `boot` with a higher `seq`; an older `boot` is dropped (an old tab still publishing). A missing `boot` counts as 0. «Продолжить игру» re-reads the save from storage at click time.
5. **Resend:** a phone action is sent up to 12 times, every 1.5 s (~17 s; was 5); still stops at the ack or after 30 s; the host still dedupes by `mid`.
6. **Remote off the round screen:** on the scoreboard the big button is «← К раунду» (`screen/go round`), in the lobby (and any other non-round screen) it is hidden; the round panel is replaced by «Экран ведущего: <screen>»; the remote never sends a `<round>/…` action unless `screen === 'round'` (music replay there is `music/replay`). Host side (A1): remote round actions are ignored unless the screen is 'round', with an ack seq bump. The remote treats a press as handled when `(state.ctlSeq ?? state.seq) > seq it pressed on` or the `boot` changed (answers and pings raise only `seq`). In the lobby, once anything was played, the remote also has «Заново с этими командами» (`game/restart-keep-teams`, after a confirm). Its undo button reads «Отменить последнее ручное очко» (`score/undo` removes only `src:'host'` entries, A1).
7. **Heartbeat:** a captain page sends `{kind:'ping', team, payload:{}}` every 10 s while visible and connected (no resend). The reducer records it (`devices[from].lastSeen`, A1); unknown kinds stay ignored.
8. **Music on leaving the round (host shell):** round → scoreboard pauses the clip, scoreboard → round resumes it (only if it was playing); round or scoreboard → any other screen (Esc → lobby, setup, teams, music check) stops it. `P` toggles pause/resume, `R` replays (in r1 the round's own `r1/replay`).
9. **Old phones:** `p.html` shows «Этот телефон не тянет игру — откройте на другом телефоне или отвечайте вслух» when the module did not start within 10 s (classic inline timer; `js/phone/app.js` sets `window.__ngStarted`) or at once in a browser without ES modules (`<script nomodule>`).
10. **Tools:** `node tools/sim-phones.mjs --room X --secret S …` (`--secret` required; the remote sends `hk`); `node tools/sim-host.mjs --room X [--secret S]` (makes one if missing, prints the `#k=` links, publishes `boot`, checks `hk`). e2e reads the secret from the host page (`__ng.secret`). Offline net tests: `tests/net.test.mjs` (in `npm test`); live: `node tests/net.integration.mjs` (also forged/unsigned/wrong-secret messages and a guest press without a valid `hk`).

## CHANGES 08.12 fix-B (rounds, music, content) — everything above still holds unless changed here
1. **`music.status()`** (js/host/music.js) → `{state, since, error, usedId, idx, n}`; `state`: `idle` (no clip), `loading` (asked, not started; `since` = when play/replay was called), `playing`, `paused` (pause()), `ended` (fragment over), `stalled` (started, player not playing; `since` = when it stopped), `failed` (every id failed; `error` = code). Times are `Date.now()`. `replay()` after `failed` starts again from the first id. A music object without `status` (shell fallback) simply shows no warning.
2. **Red line «Не играет — X: … · R: ещё раз»** on the TV: r1 while a song plays, r2 on an audio question. Shown at once when `status` is `failed`, and when it is `loading` / `stalled` / `idle` more than 3 s (`SILENT_MS`, `ui-b.js musicTrouble`) after play was asked. On `failed` the round's render dispatches `{type:'r1/failed'|'r2/failed', tok}` once (tok = `runTok(rs)` of that play), so X skips recordings that already failed.
3. **X = «запасная»**: r1 while playing and r2 on an audio question — the next recording of the same clip (`rs.alt`, index in `[yt, ...alts]`; later ones stay automatic fallbacks), countdown restarts (r2: fresh 20 s, answers already given are kept); when no recording is left (or after `failed`) — the old behaviour: r1 spare song, r2 spare question. r1 `publicHost` adds `altLeft`. **R in r2** is now a round key `r2/replay` (plays the clip again on the question or answer screen; timer untouched); the shell's global R / remote `music/replay` still work too.
4. **r1 double press**: `next` within 700 ms (`STEP_GUARD_MS`, `ctx.now`) of the previous step is ignored (`rs.at`), as in r2/r5.
5. **Warning 12** is settled by fix-A1 item 7 (`score/undo` = manual points only): r4 Z keeps taking back its awards in full, r2 «Итоги раунда» (`rs.pts`) and r5 tables (`ctx.scores`) match the game score. Checked through the real reducer in `tests/r4-state.test.mjs`.
6. **final.json `timeSec`** per question (5..120, else 20 s): f3 «расставь по порядку» = 30 s; ring and phone `msLeft` use it.
7. **quiz.json q6** clip ends at 15.5 s (`dur` 10.5): on the alt recording the answer starts at 16.4 s. Clip timings of q6 and q10 stay `timingUnverified` (owner's ear check).
8. **Long question text in r2** shrinks to fit `.rb-main` (`ui-b.js fitQuestion`, down to 55 %), so q6/q10 do not run under the options at 1920×1080 and 1536×864.
9. Shell hint strip (screens.js, A1) still says «X запасная песня» / «X запасной вопрос»: suggested «X запасная запись / песня» (r1) and «X запасная запись / вопрос» (r2) — owner of screens.js decides.

## CHANGES 08.12 shell-teams — teams without names, captain rename, r2 → r5 chain, remote QR; everything above still holds unless changed here
1. **Teams without names (default setup).** The teams screen opens with 3 ready teams (`teams.js presetTeams(n, prev)` → `[{id:'t1'…, name, color, members:[]}]`, names/colours from `TEAM_PRESETS`; a team that stays keeps its current name) and big buttons «2 / 3 / 4 команды» (`[data-count]`, sent as `teams/set`). No people list is needed: `people` stays `[]`, `members` are empty. Under the teams the TV shows one instruction block («Рассчитайтесь по кругу: 1-2-3» with the team count, «В каждой команде — хотя бы один ребёнок и один старший», «Капитан — у кого телефон заряжен и есть интернет»); the lobby shows the same block (plus a line about renaming from the phone) and short team cards (name, score, captain status) while there are no names. The old name entry (textareas, «Разложить», «Демо-команды») is behind the small link «Ввести имена (необязательно)» (`[data-act="names"]`); with names the screens look as before. Rounds still get `ctx.teams = [{id,name,color}]` — nothing in the round interface changed.
2. **`{type:'team/rename', team, name}`** (global action, host laptop: the name field on the teams screen). Applied only while `screen` is `setup`, `teams` or `lobby`; ignored in a round and on the scoreboard. Name rules (`state.js cleanTeamName`, `TEAM_NAME_MAX = 18`): control, bidi and zero-width characters removed, whitespace collapsed, trimmed, 1–18 code points; not equal (case-insensitive) to another team's name; the same name = no change. Invalid → no change (no `seq` bump).
3. **Phone message `kind:'rename'`**: `{kind:'rename', team, payload:{name}}` from a captain. Accepted only if `devices[from]` is a captain device (`role:'cap'`, from its hello/ping) registered for that same `team`; then the `team/rename` rules apply. Not a control action (raises `seq`, never `ctlSeq`). The captain page shows «✏️ Название команды» under the waiting text on `setup` / `teams` / `lobby` only → field (max 18) + «Сохранить» / «Отмена»; it checks the same rules locally, sends with resend-until-ack (ack = the published team name equals the new one, or the screen left setup/teams/lobby), shows «Меняем название…» and after 10 s without the new name «Название не поменялось…». The TV shows the toast «Команда N теперь — «…»» for a rename that came from a phone. Team names are published (TV, phones): they are not personal data.
4. **Round chain `ROUND_CHAIN = {r2:'r5'}`** (`state.js`, shell level; rounds know nothing about it). A `<id>/next` that the round itself ignores while `done(rs)` is true and `screen === 'round'` (keyboard Space/Enter or the host remote) → `round/start` of the chained round (an already started r5 continues, it is not re-initialised); if the chained round is already done → `screen 'lobby'`. Guard: not within 1 s of the finished round's `rs.at` (a double Space on the last reveal does not skip the summary). r2 and r5 keep their own states, points (`src:'r2'` / `'r5'`) and `round/reset` as before; after `round/reset r2` the chain works the same way. Music: switching rounds inside the round screen stops the clip (as leaving the round does).
5. **Lobby:** no r5 card; the r2 card reads «Битва поколений + ва-банк» with a combined status (r2 in progress → «идёт — продолжить»; r2 done → «вопросы сыграны — дальше ва-банк» / «ва-банк — продолжить»; both done → «✓ сыгран»); a click opens the first unfinished part (both done → r5). Its «заново» resets both r2 and r5. The small link «ва-банк отдельно» inside the card (`button.sub[data-round="r5"]`) starts r5 directly (recovery). If r2 failed to load, r5 gets its own card again. Key hints on a finished r2: «Пробел — ва-банк» (or «Пробел — в лобби» when r5 is done).
6. **Host remote QR:** button «Пульт ведущего» (`[data-act="remote"]`) in the lobby bottom row and on the setup screen (the small blurred QR stays) → full-screen overlay (`.rq-ovl`) with a big QR of the remote link `p.html?r=ROOM#k=SECRET&h=HOSTKEY` and «Только для ведущего — не показывай гостям. Esc — закрыть». While open it takes every key; Esc or a click closes it; it closes itself when the screen changes. The link text is not printed.
7. **Notes for round builders.** r2's summary screen (phase `done`) may say «Пробел — ва-банк» (the shell hint strip already does). r5 is entered from r2 in the normal flow: its intro should read as the second half of the same round («Ва-банк»). `tools/e2e.sh` now: setup → teams (3 default, 4, 2, 3) → «Ввести имена» → demo → lobby (6 cards, overlay open/Esc) → captain rename (reducer path) → r2 (practice-aware: «next question» = `i` of the first opened question + 1) → r2 fast-forwarded to `done` → Space → r5 to the end → lobby shows the pair card as played. Unit tests: `tests/shell-teams.test.mjs`.

## CHANGES 08.12 r2r5-v2 — topics instead of audiences, practice question / bet, «Ва-банк», background music; everything above still holds unless changed here
1. **No audience labels.** `for` (old/young/kid/all) stays in quiz.json only to balance the order (round-robin, `interleave`) and to pick a spare of the same group for X; it is never shown on the TV, on phones or on the remote (`FOR_LABEL` removed; `publicHost` of r2 has no `for`). Every quiz question has **`topic`** (short chip: «Кино», «Музыка», «Казахстан», «Новый год», «Мультики», «Тренды», «Мақал-мәтел», «Песни из кино», «Традиции»), shown as the pill in the top bar of the question and answer screens and as `publicHost.topic` (the remote prints «Тема: …»). quiz.json schema: `{practice?, questions:[{id, for, topic, type, lang, q, options, correct, clip?, spare?, src}]}`.
2. **Length.** quiz.json: 12 counted questions (q1 q2 q3 q4 q5 q6 q13 q11 q9 q10 q14 q12, in this order — old/young/kid alternate, the two clips q6 and q10 are not adjacent) + 6 `spare:true` (q7 q8 q17 q15 q16 q18), played only via X. final.json: 3 questions + tiebreak (unchanged).
3. **Practice (r2 and r5).** Optional top-level `practice` in quiz.json (`{id:'p0', q, options[4], correct, timeSec 15}`) and final.json (`{id:'p0', topic:'Тренировка', q, options[4], correct, maxBet 3, timeSec 15}`). Phones mode only (skipped when `ctx.live` at the intro, and when the content has none — r3k's quiz block has none). It uses the normal phases with **`rs.p = true`, `rs.i = -1`**; `cur(rs)` (exported by both) is the question on screen. r2: intro → practice question (15 s) → answer screen «Все готовы — поехали!» (shows whose answer arrived) → q1. r5: intro → topic «Тренировка» (bets 1–3) → «Сколько будет 2 + 2?» (15 s) → answer screen with «было бы ±ставка» → topic of f1. **Practice never gives points** (score `[]`, `rs.pts` untouched; award, X, R ignored on it), tested. Phone views are the usual `choice` / `bet` with `qid:'p0'`; results say «Тренировка …». `publicHost` adds `practice:true`, `n:0`, `topic:'Тренировка'`. Phones/remote need no change (`phase` names are the usual ones).
4. **«Как отвечать».** r2 intro (phones mode): title, «12 вопросов обо всём … В конце — Ва-банк со ставками», three steps («Капитан жмёт ответ на телефоне — 20 секунд», «Верно — 2 очка, самые быстрые — ещё +1», «Нажали — ответ принят, поменять нельзя» — the first answer counts, as the phone says) and a phone drawn in CSS with the 4 coloured shapes (`ui-b.js phoneChoiceHtml`). r5 intro: «Ва-банк», «Видите только тему → ставите 1–3 очка → вопрос», «Верно — плюс ставка, неверно — минус ставка. В последнем вопросе ставка до 5», the standings as chips, and a drawn phone with the bet buttons (`phoneBetHtml`). Live mode keeps the old centred intros (no phone).
5. **r5 is «Ва-банк».** `title = 'Ва-банк'` (module export; the lobby pair card reads «Битва поколений + ва-банк»), kicker «Ва-банк · вопрос N / 3», phone texts «Ва-банк — …». `js/rounds/index.js` (SHELL) still has the fallback title «Финал со ставками» for a failed load — SHELL may rename it. r2 summary hint: «Очки уже в общем счёте · Пробел — Ва-банк» (ROUND_CHAIN, shell-teams 4).
6. **Background music bed — `js/rounds/bed.js`** (WebAudio, synthesized, no files): `startBed(anchor?)`, `stopBed(now?)`, `isBedOn()`, `isBedMuted()`, `toggleBedMuted()` (mute kept in `localStorage['ng26.bed']` = `'off'`), `syncBed(el, rs, field, want)` (round render helper). Plays only under a question timer without a clip: r2 question / practice when the question has no `clip` (never with YouTube), r5 question / practice / tiebreak; stops on the answer screen, topics, intros and summaries (render), and **by itself** when the round root it was started with (`anchor`) leaves the page or is hidden (scoreboard, lobby, round switch — checked every 60 ms). **Key B** (`b B и И`) → `r2/bed` / `r5/bed`: the round only increments `rs.bed`; the host render sees the counter move forward and toggles mute (TV toast «♪ Фоновая музыка выключена · B — включить»). Both rounds export **`keyHints`** (r2: Пробел / 1–4 in live / X / «B — фоновая музыка»; r5: Пробел / 1–4 in live / «B — фоновая музыка»). **Coordinator:** in `app.js musicOnScreen`, call `stopBed()` (import from `../rounds/bed.js`) wherever `music.stop()` / `music.pause()` is called when leaving the round — belt and braces next to the watchdog. Sound: 110 BPM, 8-bar loop (~17.5 s), D major pentatonic marimba arpeggio with a dotted-eighth echo, triangle bass, soft sine kick on 1 and 3, faint shaker, a bell note every second bar; master gain 0.12, fade in 1.2 s / out 0.6 s, low-pass 6.5 kHz; no square/sawtooth. Browsers start audio only after a key press on the page (any key in setup counts).
7. **Fit.** `ui-b.js fitQuestion` now shrinks the whole prompt (`.rb-q`, and for emoji questions `.rb-emoji` + `.rb-cap` together) down to 55 %; r2 runs it after the team results are filled in on the answer screen; the answer screen of an audio question drops the «Слушаем» row (R still replays). Checked all 12 questions + practice, question and answer screens, at 1920×1080 and 1536×864 with the shell's top bar (92u) and key strip (40u): nothing outside the stage, nothing outside `.rb-main`; smallest question text 43u (q10 answer screen), emoji answers 54u+. r5 all phases the same (order reveal measured after its entry animation).
8. **Tools/tests.** `tools/harness-b.html`: phone helper sends `qid:'p0'` during the practice. Tests: `tests/r2.test.mjs` (practice not scored, 12 + 6 spares never played, topic on every question, no audience label in any TV/phone/remote string — via a small fake DOM), `tests/r5.test.mjs` (practice bet not scored, bets do not carry over, 3 questions, title), `tests/bed.test.mjs` (fake WebAudio: gain ≤ 0.12 with fade-in, sine/triangle only, pentatonic tune, mute persisted, watchdog stop, `syncBed` counter).
