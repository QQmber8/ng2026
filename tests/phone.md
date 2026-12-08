# Phone page (p.html) — manual test, 08.12

## How to run
```
python -m http.server 8093 --bind 127.0.0.1            # repo root (8080 may be busy)
node tools/sim-host.mjs --room TPH7K3 --key k9test42 --ctl ctl.txt   # fake host; add --generic for phone-only views
echo "scene choice" >> ctl.txt                           # scenes: lobby choice reveal bet order number good bad melody bat-setup bat scores
                                                         # also: next | live | reset (clear answers, reopen scene) | pub | quit
captain: http://127.0.0.1:8093/p.html?r=TPH7K3
remote:  http://127.0.0.1:8093/p.html?r=TPH7K3&h=k9test42
```
Headless browser (gstack browse) at 390×844 and 360×740; run browse from your own folder (the daemon is shared per folder).

## Results (08.12, real brokers emqx / hivemq / mosquitto)
| # | Check | Result | Evidence (sim-host log / screenshot) |
|---|---|---|---|
| 1 | Team pick: 4 coloured buttons, choice remembered per room, «сменить команду» / «← назад» | PASS | phone-01-pick; `IN hello team=t1` after the tap |
| 2 | Choice: 4 buttons ▲◆●■ A–D in contract colours, countdown, tap → «Ответ принят ✓», own choice shown, locked | PASS | phone-03, phone-04; double click → one message: `IN ACCEPTED answer team=t1 qid=q1 value=1 alias=1` |
| 3 | Bet: topic + 1..max, tap → «Ставка принята ✓» | PASS | phone-06, phone-07; `IN ACCEPTED bet team=t1 qid=f1 value=2 alias=2` |
| 4 | Order: tap in order, numbers appear, «Сбросить», «Готово» only when all tapped | PASS | phone-08, phone-09, phone-10; `IN ACCEPTED order team=t1 qid=f3 value=[2,0,3,1] alias=[2,0,3,1]` |
| 5 | Number: big input (48 px, no zoom), «Отправить» | PASS | phone-11, phone-12; `IN ACCEPTED number team=t1 qid=tb1 value=1987` |
| 6 | Result tones good / bad / neutral; per-team `phones[team]` preferred over `phone` | PASS | phone-05 («+2 · правильно» from per-team view), phone-13, phone-14 |
| 7 | Generic mode (no `phones`): reveal shows «Ваша команда получает очки ✓» when `hostRemote.marks` has the team | PASS | phone-18 |
| 8 | Wait views (round without phones, scores screen) | PASS | phone-15, phone-16 |
| 9 | Time up without an answer → «Время вышло», buttons gone | PASS | phone-19 |
| 10 | Host stopped → banner «Нет связи — отвечайте вслух ведущему» within ~7 s; host back → banner gone, state caught up | PASS | phone-17; 28 one-second samples on a quiet lobby: banner never shown (heartbeat keeps it fresh) |
| 11 | Back from screen lock (simulated `visibilitychange` with 10 s silence) → link rebuilt, state back in 0.8 s | PASS | `{"reopened":true,"stateBackAfterMs":770,"connected":3}` |
| 12 | Tap then link rebuilt at once → answer resent on the new link, host got one | PASS | one `IN ACCEPTED answer ... value=2` |
| 13 | Same question reopened (round reset: same qid) → old local pick dropped, clean buttons | PASS | `reset` and reveal→choice: «Выберите ответ» without the retry note |
| 14 | Remote: «Дальше» = `<round>/next`; second tap before the new state is blocked | PASS | phone-20, phone-21; one `IN host APPLIED {"type":"r2/next"}`, 2nd click `DISABLED` |
| 15 | Remote: ±1 per team, «Отменить последнее очко», live mode, «Счёт» ↔ back | PASS | phone-22, phone-23; `APPLIED score/add t2 +1`, `t3 −1`, `score/undo`, `live/toggle` ×2, `screen/go` ×2 |
| 16 | Remote, live mode on reveal (r2/r5): «Кто ответил правильно» toggles `<round>/award` | shown | phone-22 (sim-host toggles marks; real rounds per CHANGES ROUNDS-B 4) |
| 17 | Remote bat: setup counts ± and «Начать», question + next two, seats with team colour, «выбыл», «Следующий вопрос», «Вернуть» | PASS | phone-24, phone-25, phone-26; `APPLIED r4/next`, `r4/out seat 3`, `r4/next`, `r4/undo` |
| 18 | Keyboard and remote at the same moment: remote press with the older seq dropped | PASS | `IN host STALE ... seen seq 32 < ctlSeq 33` (2 of 3 races stale, the 3rd saw the new seq and applied) |
| 19 | 360 px wide: no horizontal overflow, names not cut | PASS | phone-30…33; overflow check `docW 360`, no clipped chips / seat names |
| 20 | Console errors | none | only a browser warning when a link is closed while still connecting |

Not checked here: real iPhone / Android (Safari zoom, Wake Lock, real screen lock), mobile data networks, the real host screen (index.html) — those go to the e2e run.
