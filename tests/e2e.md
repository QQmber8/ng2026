# e2e: host screen + 3 simulated phones

`bash tools/e2e.sh` (Git Bash, from the repo root or anywhere). Exit code 0 = PASS. About 70 s.

Needs: `python` (static server), `node` with `npm install` done (`tools/sim-phones.mjs` uses the `mqtt` package), the gstack headless browser at `~/.claude/skills/gstack/browse/dist/browse`, and internet (the public MQTT brokers).

## What it does
1. Serves the repo on `127.0.0.1:8092` (`python -m http.server`; reuses a server already on that port and then leaves it running). Port: `E2E_PORT=…`.
2. Starts its own browser daemon from `%TEMP%\ng2026-e2e` (the default daemon is shared by parallel builders; a `goto` there would take over someone else's tab). Folder: `E2E_WORK=…`.
3. Opens `http://localhost:<port>/index.html?room=E2E<random>` at 1920×1080 (localhost, not 127.0.0.1: YouTube refuses embeds on an IP address) → Space (new game) → «Настройка»: at least one broker connected, the bundled font has all Kazakh letters (`document.fonts.check`) → «Команды» → «Демо-команды» (12 «Игрок N», 3 teams) → «Лобби». Checks that no person name is in the published state; the captain link on «Настройка» ends with `#k=<game secret>`; neither the secret nor the host key is in the published state.
4. Reads the game secret from the page (`__ng.secret`) and starts `node tools/sim-phones.mjs --room <room> --secret <secret> --phones 3 --auto` (all traffic is signed with it); waits until the lobby has 3 captains.
5. Round 2: Space → question 1 → phones answer → reveal; top-bar numbers = state. Keys in phone mode: `1` → first team +1, Backspace → undo, `2` twice → second team +2; top bar checked again.
6. Space → question 2 opens → **page reload** → «Продолжить игру» → Space: same question (index 1), the same game secret, every score-log entry from before the reload kept (the sim phones answer in 0.3–1.5 s, so q2 may close and add points around the reload); phones keep answering and the question closes.
7. `S` → scoreboard numbers = state; Esc → back to the round; Esc → lobby.
8. Round 5 to the end: bets on each topic (waits until all 3 teams bet), questions close when every team answered, final standings, `done`. Final top-bar numbers = state.
9. `L` → live mode on (badge), `L` off; lobby marks round 5 as played; no console errors.
9a. Round 1 (flow-A): rules screen waits for Space, ЗНАЕМ! practice, P pause/resume; then one «Напой» turn (music-visual 08.12; the script jumps to the hum block's rules screen in the state): no song title on the TV or anywhere in the published state, the remote gets only the item id, no video; Space → 30 s; Enter → +2 to the humming team and the song on the TV (`host-r1-hum`). Then «Итоги».
10. Copies screenshots to `tests/shots/host-*.png`, stops its browser daemon, the phones and (if it started it) the server.

## Screenshots (tests/shots)
`host-start`, `host-setup` (QR, font test line), `host-teams`, `host-lobby`, `host-r2-reveal`, `host-r2-question`, `host-continue` (after reload), `host-r2-reveal2`, `host-scores`, `host-r5-topic`, `host-r5-reveal`, `host-r5-final`, `host-r5-done`, `host-live`, `host-lobby-after`. `host-offline-live.png` was taken by hand with `?net=off` (see below).

## Manual checks not in the script
- **No phones / brokers down:** open `index.html?net=off` — the host connects to no broker: the top bar shows a red dot «телефоны не на связи (L)»; `L` → live mode; in round 2 after the reveal keys `1`–`4` mark correct teams (+2 each), in round 5 they flip a team's bet. Remove `?net=off` for the real game.
- **Music check:** `M` (or the button on «Настройка»). YouTube refuses many videos (error 150) when the page is opened by IP (`127.0.0.1`): locally always open `http://localhost:8092/index.html`. On GitHub Pages it is not an issue. Note: localStorage (saved games) is per address — `localhost` and `127.0.0.1` keep separate saves.
- **Phone links:** captain `p.html?r=ROOM#k=SECRET`, remote `p.html?r=ROOM#k=SECRET&h=KEY` (from the QR codes on «Настройка»). Without `#k=` the phone shows «Отсканируйте QR-код на экране ещё раз».
- **Second tab:** opening the same game in a second tab switches the first tab off («Игра открыта в другой вкладке»), so two screens never publish at once.
- **Teams by hand:** names one per line per generation, `−`/`+` team count (2–4), «Разложить» / «Ещё раз», drag a person or click him and then another team; team names editable in place.

## Last run
08.12.2026: `bash tools/e2e.sh` → `E2E PASS` (all checks PASS, 15 screenshots). 08.12 ~13:40: the old check «same scores after reload» failed twice in a row because q2 closed before the reload (timing, not a bug); replaced by the score-log check → `E2E PASS`. 08.12 ~14:04 (fix-A2, signed traffic): `E2E PASS`, 30 checks; the cleanup now really stops its server (netstat lines end in CR). 08.12 ~15:20 (reload flake): «score log after reload differs» (~1 run in 5) was the check itself, not lost points — the log and its length were read in two browse calls and q2 could close between them; the after-reload log did hold the points. Now one snapshot call (`SNAP`), guarded by `tests/e2e-script.test.mjs`; the «q1/q2 did not open» waits also accept `reveal` (under load one poll takes ~1 s, longer than a question with fast phones).
