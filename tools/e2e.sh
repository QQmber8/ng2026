#!/usr/bin/env bash
# End-to-end check of the host screen with 3 simulated captain phones (live MQTT brokers).
# Usage (Git Bash, from anywhere):  bash tools/e2e.sh
# Needs: python, node (npm install done), gstack browse at ~/.claude/skills/gstack/browse/dist/browse,
# internet (MQTT brokers). Writes screenshots to tests/shots/host-*.png. Exit code 0 = PASS.
set -u
REPO="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${E2E_PORT:-8092}"
ROOM="E2E$(printf '%05d' $((RANDOM % 100000)))"
B="${BROWSE:-$HOME/.claude/skills/gstack/browse/dist/browse}"
TMPW="$(cygpath -u "${TEMP:-/tmp}" 2>/dev/null || echo /tmp)"
WORK="${E2E_WORK:-$TMPW/ng2026-e2e}"   # own folder = own browse daemon (other builders share the default one)
URL="http://localhost:$PORT/index.html?room=$ROOM"   # localhost, not 127.0.0.1: YouTube refuses embeds on an IP origin
mkdir -p "$WORK" "$REPO/tests/shots"
cd "$WORK" || exit 2
rm -f host-*.png
FAILS=0
SERVER_PID=""
SIM_PID=""

log() { printf '%s %s\n' "$(date +%H:%M:%S)" "$*"; }
ok() { log "PASS  $*"; }
bad() { log "FAIL  $*"; FAILS=$((FAILS + 1)); }
js() { "$B" js "$1" 2>/dev/null | tr -d '\r' | tail -n 1; }
shot() { "$B" screenshot --viewport "host-$1.png" >/dev/null 2>&1 && log "shot  host-$1.png"; }
key() { "$B" press "$1" >/dev/null 2>&1; }
# wait_js EXPR SECONDS — polls until EXPR evaluates to true
wait_js() {
  local i=0 n=$(( $2 * 4 ))
  while [ $i -lt $n ]; do
    [ "$(js "$1")" = "true" ] && return 0
    sleep 0.25; i=$((i + 1))
  done
  return 1
}
cleanup() {
  [ -n "$SIM_PID" ] && kill "$SIM_PID" 2>/dev/null
  "$B" stop >/dev/null 2>&1
  if [ -n "$SERVER_PID" ]; then
    kill "$SERVER_PID" 2>/dev/null
    # netstat lines end in CR on Windows: strip it, or taskkill gets "9052<CR>" and the server survives
    for p in $(netstat -ano 2>/dev/null | tr -d '\r' | grep "127.0.0.1:$PORT .*LISTENING" | awk '{print $NF}' | sort -u); do taskkill //PID "$p" //F >/dev/null 2>&1; done
  fi
}
trap cleanup EXIT

# ---- server
if curl -s -o /dev/null "http://127.0.0.1:$PORT/index.html"; then
  log "server already on :$PORT"
else
  (cd "$REPO" && exec python -m http.server "$PORT" --bind 127.0.0.1 >"$WORK/http.log" 2>&1) &
  SERVER_PID=$!
  sleep 1.5
fi

# ---- 1. start, setup, demo teams, lobby
log "room $ROOM"
"$B" viewport 1920x1080 >/dev/null 2>&1
"$B" goto "$URL" >/dev/null 2>&1
wait_js "!!window.__ng" 15 || { bad "page did not start"; exit 1; }
shot start
key Space
wait_js "__ng.state && __ng.state.screen === 'setup'" 5 && ok "new game -> setup" || bad "setup screen"
wait_js "__ng.net.connected >= 1" 15 && ok "brokers: $(js "__ng.net.connected + '/' + __ng.net.total")" || bad "no broker connected"
shot setup
[ "$(js "(() => { const t = document.querySelector('.urlline'); return !!t && t.textContent.includes('#k=' + __ng.secret); })()")" = "true" ] && ok "captain link on screen has #k=secret" || bad "captain link: $(js "(document.querySelector('.urlline') || {}).textContent")"
js "document.fonts.check('40px \"NG Montserrat\"', 'әғқңөұүһі')" | grep -q true && ok "font loaded for Kazakh letters" || bad "font check"
# teams without names (default): 3 ready teams, 2/3/4 buttons; names + demo behind «Ввести имена»
"$B" click '[data-act="teams"]' >/dev/null 2>&1
wait_js "__ng.state.screen === 'teams' && __ng.state.teams.length === 3 && __ng.state.people.length === 0" 5 && ok "teams screen: 3 named teams by default, no people" || bad "default teams: $(js "JSON.stringify(__ng.state.teams.map(t => t.name))")"
"$B" click '[data-count="4"]' >/dev/null 2>&1
wait_js "__ng.state.teams.length === 4 && __ng.state.teams[3].name === 'Звёзды'" 3 && ok "«4 команды» -> 4 teams" || bad "4 teams"
shot teams4
"$B" click '[data-count="2"]' >/dev/null 2>&1
wait_js "__ng.state.teams.length === 2" 3 && ok "«2 команды» -> 2 teams" || bad "2 teams"
"$B" click '[data-count="3"]' >/dev/null 2>&1
wait_js "__ng.state.teams.length === 3" 3 || bad "3 teams"
[ "$(js "(() => { const h = document.querySelector('[data-howto]'); return !!h && !h.hidden && h.textContent.includes('1-2-3'); })()")" = "true" ] && ok "instruction block «1-2-3» on the teams screen" || bad "instruction block"
shot teams
"$B" click '[data-act="names"]' >/dev/null 2>&1
"$B" click '[data-act="demo"]' >/dev/null 2>&1
wait_js "__ng.state.teams.length === 3 && __ng.state.people.length === 12" 5 && ok "demo teams 3 x 4 (behind «Ввести имена»)" || bad "demo teams"
shot teams-names
"$B" click '[data-act="lobby"]' >/dev/null 2>&1
wait_js "__ng.state.screen === 'lobby'" 5 || bad "lobby"
[ "$(js "document.querySelectorAll('.rcard').length + '|' + document.querySelectorAll('.rcard[data-round=r5]').length + '|' + /ставки/.test(document.querySelector('.rcard[data-round=r2]').textContent) + '|' + !!document.querySelector('.rcard[data-round^=r3]') + '|' + !!document.querySelector('.rcard[data-round=fin]')")" = "5|0|true|false|true" ] && ok "lobby: r5 inside the r2 card («· ставки»), 5 cards (r0, r1, r2, r4, «Итоги»; every round-3 candidate hidden)" || bad "lobby cards: $(js "[...document.querySelectorAll('.rcard')].map(c => c.dataset.round).join(',')")"
# host remote QR overlay: opens big, Esc closes it and stays in the lobby
"$B" click '[data-act="remote"]' >/dev/null 2>&1
wait_js "!!document.querySelector('.rq-ovl svg')" 3 && ok "«Пульт ведущего» -> big QR overlay" || bad "remote overlay"
shot remote-qr
key Escape
wait_js "!document.querySelector('.rq-ovl') && __ng.state.screen === 'lobby'" 3 && ok "Esc closes the overlay, still in the lobby" || bad "overlay Esc"
[ "$(js "JSON.stringify(__ng.view()).includes('Игрок')")" = "false" ] && ok "no names in the published state" || bad "names leak into publicView"
# the game secret signs all traffic: it is in the QR link (#k=), never in what goes to the brokers
SECRET="$(js "__ng.state.secret || __ng.secret")"
[ "${#SECRET}" -ge 16 ] && ok "game secret present (${#SECRET} chars)" || bad "no game secret: '$SECRET'"
[ "$(js "(() => { const v = JSON.stringify(__ng.view()); return !v.includes(__ng.secret) && !v.includes(__ng.state.hostKey); })()")" = "true" ] && ok "secret and host key not in the published state" || bad "secret or host key in publicView"

# ---- 2. phones
(cd "$REPO" && exec node tools/sim-phones.mjs --room "$ROOM" --secret "$SECRET" --phones 3 --auto >"$WORK/sim.log" 2>&1) &
SIM_PID=$!
wait_js "Object.values(__ng.state.devices).filter(d => d.role === 'cap' && d.team).length >= 3" 25 && ok "3 captains in the lobby" || bad "captains did not join"
shot lobby
# captain renames the team (phone message kind rename; the real phone page is checked by hand, see CONTRACT)
CAP1="$(js "Object.entries(__ng.state.devices).find(([, d]) => d.role === 'cap' && d.team === 't1')[0]")"
js "__ng.dispatch({ type: 'phone/in', msg: { mid: 'rn1', from: '$CAP1', team: 't1', kind: 'rename', payload: { name: 'Барсы' } } })" >/dev/null
wait_js "__ng.state.teams[0].name === 'Барсы' && document.querySelector('.lcol h2').textContent === 'Барсы' && document.getElementById('toast').textContent.includes('Команда 1 теперь — «Барсы»')" 3 && ok "captain rename -> lobby card + toast" || bad "captain rename"
js "__ng.dispatch({ type: 'phone/in', msg: { mid: 'rn2', from: '$CAP1', team: 't1', kind: 'rename', payload: { name: 'ёлки' } } })" >/dev/null
[ "$(js "__ng.state.teams[0].name")" = "Барсы" ] && ok "duplicate name refused" || bad "duplicate rename accepted"

# ---- 3. round 2: two questions, reload in the middle of the second
"$B" click '[data-round="r2"]' >/dev/null 2>&1
wait_js "__ng.state.screen === 'round' && __ng.state.roundId === 'r2'" 5 && ok "r2 started" || bad "r2 start"
key Space
# question OR reveal: the phones may answer and close it (0.3-1.5 s) between two polls (one poll is ~1 s under load)
wait_js "['question', 'reveal'].includes(__ng.state.rounds.r2.phase)" 5 || bad "r2 q1 did not open"
# r2 may open with a practice question (i = -1, not scored); the next one is then i = 0
I0="$(js "__ng.state.rounds.r2.i")"; I1=$((I0 + 1))
wait_js "__ng.state.rounds.r2.phase === 'reveal'" 25 && ok "r2 q1 closed: answered $(js "__ng.view().answered.join(',') || Object.keys(__ng.state.rounds.r2.answers).join(',')")" || bad "r2 q1 did not close"
sleep 0.5
S1="$(js "JSON.stringify(__ng.scores())")"
[ "$(js "JSON.stringify(Object.values(__ng.screenScores())) === JSON.stringify(Object.values(__ng.scores()))")" = "true" ] && ok "q1 scores on screen = state $S1" || bad "q1 screen scores $(js "JSON.stringify(__ng.screenScores())") vs $S1"
key 1
wait_js "__ng.scores().t1 === JSON.parse('$S1').t1 + 1" 3 && ok "key 1 (phone mode) -> first team +1" || bad "key 1"
key Backspace
wait_js "JSON.stringify(__ng.scores()) === '$S1'" 3 && ok "Backspace -> undo" || bad "undo"
key 2
key 2
wait_js "__ng.scores().t2 === JSON.parse('$S1').t2 + 2" 3 && ok "key 2 twice -> second team +2" || bad "key 2"
sleep 0.3
S1="$(js "JSON.stringify(__ng.scores())")"
[ "$(js "JSON.stringify(Object.values(__ng.screenScores())) === JSON.stringify(Object.values(__ng.scores()))")" = "true" ] && ok "top bar shows $S1" || bad "top bar after manual points"
shot r2-reveal
key Space
wait_js "['question', 'reveal'].includes(__ng.state.rounds.r2.phase) && __ng.state.rounds.r2.i === $I1" 5 || bad "r2 q2 did not open (i $(js "__ng.state.rounds.r2.i"), expected $I1)"
shot r2-question
# the score log right before the reload (sim phones answer q2 in 0.3-1.5 s, so q2 may close and add points
# before or after the reload; what must survive is every entry that existed before it)
# ONE js call for the count and the log: two separate reads could straddle the moment q2 closes (the
# count then included the new points, the log did not -> false «differs», 08.12 flake, nothing was lost)
SNAP="$(js "__ng.state.scoreLog.length + '|' + JSON.stringify(__ng.state.scoreLog)")"
NLOG1="${SNAP%%|*}"; LOG1="${SNAP#*|}"
"$B" reload >/dev/null 2>&1
wait_js "!!window.__ng && !!document.querySelector('[data-act=continue]')" 15 && ok "after reload: «Продолжить игру» offered" || bad "continue offer"
shot continue
key Space
wait_js "__ng.state && __ng.state.screen === 'round'" 5 || bad "continue did not open the round"
[ "$(js "__ng.state.rounds.r2.i")" = "$I1" ] && ok "same question after reload (i = $I1)" || bad "question after reload: $(js "__ng.state.rounds.r2.i")"
[ "$(js "__ng.secret")" = "$SECRET" ] && ok "same secret after reload (phones keep working)" || bad "secret changed after reload"
[ "$(js "JSON.stringify(__ng.state.scoreLog.slice(0, $NLOG1))")" = "$LOG1" ] && ok "score log kept after reload ($NLOG1 entries; scores now $(js "JSON.stringify(__ng.scores())"))" || bad "score log after reload differs: $(js "JSON.stringify(__ng.state.scoreLog.slice(0, $NLOG1))") vs $LOG1"
wait_js "__ng.state.rounds.r2.phase === 'reveal'" 25 && ok "r2 q2 closed after reload (phones kept going)" || bad "r2 q2 did not close"
sleep 0.5
S2="$(js "JSON.stringify(__ng.scores())")"
[ "$(js "JSON.stringify(Object.values(__ng.screenScores())) === JSON.stringify(Object.values(__ng.scores()))")" = "true" ] && ok "q2 scores on screen = state $S2" || bad "q2 screen scores"
shot r2-reveal2

# ---- 4. scoreboard
key s
wait_js "__ng.state.screen === 'scores'" 3 && sleep 1.6
[ "$(js "JSON.stringify(Object.values(__ng.screenScores()).sort()) === JSON.stringify(Object.values(__ng.scores()).sort())")" = "true" ] && ok "scoreboard = state" || bad "scoreboard numbers"
shot scores
key Escape
wait_js "__ng.state.screen === 'round'" 3 && ok "Esc from scoreboard -> back to round" || bad "Esc from scoreboard"

# ---- 5. r2 summary -> Space -> r5 («ва-банк», ROUND_CHAIN); r2 is fast-forwarded to its summary
js "(() => { const r = __ng.state.rounds.r2; r.phase = 'done'; r.at = Date.now() - 5000; return true; })()" >/dev/null
key Space
wait_js "__ng.state.roundId === 'r5' && __ng.state.screen === 'round'" 5 && ok "r2 summary + Space -> r5 started (chain)" || bad "chain r2 -> r5: roundId $(js "__ng.state.roundId")"
i=0; shots=""
while [ $i -lt 60 ]; do
  ph="$(js "__ng.state.rounds.r5.phase")"
  case "$ph" in
    done) break ;;
    question|tbq) sleep 1 ;;   # closes itself when every team answered (or on the deadline)
    topic)
      case "$shots" in *topic*) ;; *) shot r5-topic; shots="$shots topic";; esac
      wait_js "__ng.view().answered.length >= 3" 10; key Space; sleep 0.9 ;;
    *)
      case "$shots" in *"$ph"*) ;; *) [ "$ph" = reveal ] || [ "$ph" = final ] && { shot "r5-$ph"; shots="$shots $ph"; };; esac
      key Space; sleep 1.2 ;;
  esac
  i=$((i + 1))
done
[ "$(js "__ng.state.rounds.r5.phase")" = "done" ] && ok "r5 played to the end; scores $(js "JSON.stringify(__ng.scores())")" || bad "r5 stuck in phase $(js "__ng.state.rounds.r5.phase")"
sleep 1.5
shot r5-done
[ "$(js "JSON.stringify(Object.values(__ng.screenScores())) === JSON.stringify(Object.values(__ng.scores()))")" = "true" ] && ok "final scores on screen = state" || bad "final screen scores"

# ---- 6. live mode + lobby marks
key l
wait_js "__ng.state.live === true" 3 && ok "L -> live mode" || bad "live toggle"
shot live
key l
key Escape
wait_js "__ng.state.screen === 'lobby'" 3
[ "$(js "document.querySelectorAll('.rcard.done').length + '|' + document.querySelector('.rcard.done')?.dataset.round")" = "1|r2" ] && ok "lobby marks «Битва поколений · ставки» as played" || bad "lobby done marks: $(js "document.querySelectorAll('.rcard.done').length")"
shot lobby-after

# ---- 7. flow-A: scoreboard from the lobby comes back to the lobby; r1 host-paced rules; P pause; «Итоги»
key s
wait_js "__ng.state.screen === 'scores'" 3 && key Escape
wait_js "__ng.state.screen === 'lobby'" 3 && ok "S in the lobby -> scoreboard -> Esc -> lobby (not the round's end screen)" || bad "scoreboard from the lobby went to $(js "__ng.state.screen")"
"$B" click '.rcard[data-round=r1]' >/dev/null 2>&1
wait_js "__ng.state.roundId === 'r1' && __ng.state.rounds.r1.phase === 'intro'" 5 || bad "r1 did not start"
sleep 0.8; key Space
wait_js "__ng.state.rounds.r1.phase === 'card'" 3 && sleep 4
[ "$(js "__ng.state.rounds.r1.phase + '|' + !!document.querySelector('.m2-steps li') + '|' + /правила/.test(__ng.view().hostRemote.now.toLowerCase())")" = "card|true|true" ] && ok "r1 rules screen stays 4 s (no auto-advance), now/say for the remote" || bad "r1 rules: $(js "__ng.state.rounds.r1.phase")"
shot r1-rules
sleep 0.8; key Space
wait_js "__ng.state.rounds.r1.phase === 'practice'" 3 && ok "Space -> ЗНАЕМ! practice" || bad "r1 practice: $(js "__ng.state.rounds.r1.phase")"
key p
wait_js "__ng.state.paused === true && __ng.state.rounds.r1.away != null && document.body.classList.contains('is-paused')" 3 && ok "P -> game paused, r1 held, pause overlay" || bad "P pause: $(js "JSON.stringify([__ng.state.paused, __ng.state.rounds.r1.away])")"
shot r1-paused
key p
wait_js "!__ng.state.paused && __ng.state.rounds.r1.away == null" 3 && ok "P again -> resumed" || bad "P resume"
# final-fix2 3: under the pause the first Space only lifts it (the practice stays on the TV)
key p
wait_js "__ng.state.paused === true" 3 && key Space
wait_js "!__ng.state.paused && __ng.state.rounds.r1.away == null" 3 && [ "$(js "__ng.state.rounds.r1.phase")" = "practice" ] && ok "P, then Space -> only resumed (still the practice)" || bad "Space under the pause: $(js "JSON.stringify([__ng.state.paused, __ng.state.rounds.r1.phase])")"
# music-visual: one «Напой» turn — jump to the hum block's rules screen in the state (the turn itself needs no music)
js "(() => { const r = __ng.state.rounds.r1, n = Date.now(), i = r.items.findIndex((x) => x.mode === 'hum'); Object.assign(r, { phase: 'card', i, b: r.blocks.findIndex((b) => i >= b.from && i <= b.to), at: n, phaseAt: n, cardUntil: 0, presses: [], locked: [], deadline: 0, verdict: null }); return i; })()" >/dev/null
sleep 0.8; key Space
if wait_js "__ng.state.rounds.r1.phase === 'hum'" 3; then
  HT=$(js "__ng.view().hostRemote.humTeam")
  HV=$(js "(() => { const r = __ng.state.rounds.r1, it = r.items[r.i], v = __ng.view(); return [!!'$HT',!JSON.stringify(v).includes(it.title), !document.getElementById('stage').innerText.includes(it.title), v.hostRemote.id === it.id, document.body.classList.contains('m2-vid')].join('|'); })()")
  [ "$HV" = "true|true|true|true|false" ] && ok "hum turn ($HT): no song title on the TV or in any published state, remote gets the id, no video" || bad "hum turn [team, no title in state, no title on TV, remote id, no video] = $HV; remote: $(js "JSON.stringify(__ng.view().hostRemote)")"
  sleep 0.8; key Space
  wait_js "__ng.state.rounds.r1.phase === 'humGo' && __ng.view().hostRemote.msLeft > 20000" 3 && ok "Space -> 30 s for the humming team" || bad "humGo: $(js "__ng.state.rounds.r1.phase")"
  shot r1-hum
  HB=$(js "__ng.scores()['$HT'] || 0")
  sleep 0.8; key Enter
  wait_js "__ng.state.rounds.r1.phase === 'reveal'" 3
  [ "$(js "(() => { const r = __ng.state.rounds.r1, it = r.items[r.i]; return [(__ng.scores()['$HT'] || 0) - $HB, document.getElementById('stage').innerText.includes(it.title)].join('|'); })()")" = "2|true" ] && ok "Enter -> +2 to $HT, the song on the TV" || bad "hum reveal: $(js "JSON.stringify([__ng.state.rounds.r1.phase, __ng.scores()])")"
else bad "hum block not reached: $(js "__ng.state.rounds.r1.phase")"; fi
key Escape
wait_js "__ng.state.screen === 'lobby'" 3
"$B" click '.rcard[data-round=fin]' >/dev/null 2>&1
wait_js "__ng.state.roundId === 'fin' && __ng.view().scoresHidden === true" 5 && ok "«Итоги» opened, totals hidden on phones" || bad "finale start"
for k in 1 2 3; do sleep 0.8; key Space; done
wait_js "__ng.state.rounds.fin.phase === 'done' && !!document.querySelector('.rb-row.is-winner')" 4 && ok "«Итоги»: last place to first, winner shown" || bad "finale: $(js "JSON.stringify(__ng.state.rounds.fin)")"
sleep 1.5; shot finale
sleep 0.8; key Space
wait_js "__ng.state.screen === 'lobby'" 3 && ok "Space on the finished «Итоги» -> lobby" || bad "finale end -> $(js "__ng.state.screen")"
CERR="$(${B} console --errors 2>/dev/null | grep -i '\[error\]' | grep -v 'favicon' | grep -viE 'youtube|googlevideo|doubleclick|pagead|google\.com|gstatic|compute-pressure|ytimg')"
if [ -z "$CERR" ]; then ok "no console errors"
else
  # «Failed to load resource» carries no URL: decide by the network log — our own (localhost) requests must all be 2xx/3xx
  "$B" network 2>/dev/null > "$WORK/network.log"
  OWNBAD="$(grep -E '^[A-Z]+ http://localhost' "$WORK/network.log" | grep -vE '→ (2|3)[0-9][0-9] ')"
  OTHER="$(printf '%s\n' "$CERR" | grep -v 'Failed to load resource: net::ERR_FAILED')"
  if [ -z "$OWNBAD" ] && [ -z "$OTHER" ]; then ok "no console errors of our own (only a third-party load failed; network log $WORK/network.log)"
  else bad "console errors:"; printf '%s\n' "$CERR" | head -5; printf '%s\n' "$OWNBAD" | head -5; fi
fi

# ---- copy screenshots into the repo
cp -f host-*.png "$REPO/tests/shots/" 2>/dev/null
log "screenshots: $(ls host-*.png 2>/dev/null | wc -l) -> tests/shots/"
if [ "$FAILS" -eq 0 ]; then log "E2E PASS (room $ROOM)"; exit 0; else log "E2E FAIL: $FAILS check(s)"; exit 1; fi
