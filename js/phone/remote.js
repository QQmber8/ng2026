// Host remote (p.html?r=ROOM&h=KEY): next, music, scoreboard, live mode, points ±1,
// undo; round 4 («бита») gets its own panel with the questions and the seats; round 3
// «Крокодил» (view 'croc') gets a word screen for the player who shows it (word, timer,
// «Угадали» / «Пропуск», nothing else), «Живая картина» (view 'tableau') a star row per team.
// Every press is {kind:'host', hk, payload:{action, seq}} where seq = the PublicState
// seq on screen and hk = hostProof(hostKey, mid, seq, action) — the host key itself never
// goes over the network (CONTRACT, CHANGES 08.12 fix-A2); after a press all buttons wait
// for a newer state (CONTRACT, CHANGES 1). Off the round screen (scoreboard, lobby) no round
// action is sent: the big button is «← К раунду» or hidden.
import { esc, safeColor, put, teamById } from './dom.js';
import { hostProof } from '../core/net.js';
import { randomId } from '../core/ids.js';

const PRESS_WAIT_MS = 4000; // no newer state after 4 s (press changed nothing or got lost): unlock
const DOUBLE_TAP_MS = 450; // a second tap on the same button this soon is a double tap: ignored (the host answers in ~0.2 s)
const REOPEN_MS = 3000; // a timer that comes back this much longer than the local one was restarted (round reset)
const STARS = 3; // r3t: stars per team cycle 0→1→2→3→0 on the host

const PHASE_R1 = { section: 'Раздел', ready: 'Готово к запуску', playing: 'Играет', reveal: 'Ответ', end: 'Раунд окончен' };
const PHASE_Q = {
  intro: 'Вступление', question: 'Идёт вопрос', reveal: 'Ответ', topic: 'Тема · ставки', done: 'Раунд окончен',
  tbintro: 'Ничья', tbq: 'Вопрос на точность', tbreveal: 'Ответ на точность', final: 'Итоги', empty: 'Нет вопросов',
  oprac: 'Правила: расставить по порядку',
};
const PHASE_CROC = { intro: 'Правила на экране', show: 'Показывают', end: 'Время вышло', final: 'Итоги' };
const PHASE_TAB = { intro: 'Правила на экране', pose: 'Повторяют картину', freeze: 'Замри! Фото — в семейный чат', score: 'Звёзды командам', final: 'Итоги' };
// music-v2 round 1 (view 'music2'), CONTRACT «CHANGES 08.12 music-v2»
const PHASE_M2 = {
  intro: 'Вступление', practice: 'Тренировка «ЗНАЕМ!»', card: 'Правила части', joker: 'Заставка «Джокер»', play: 'Играет',
  buzz: 'Отвечает команда', cont: 'Музыка оборвалась — ждём «ЗНАЕМ!»', lbuzz: 'Поёт команда', bprac: 'Пробная ставка', bpshow: 'Пробные ставки открыты', bid: 'Ставки', bids: 'Ставки открыты', auPlay: 'Слушает команда со ставкой',
  auAnswer: 'Ответ команды со ставкой', auSteal: 'Отвечают другие', reveal: 'Ответ на экране', sing: 'Поём все', end: 'Раунд окончен', empty: 'Нет песен',
  hum: 'Напой · ждём напевающего', humGo: 'Напевают · 30 секунд', humSteal: 'Не угадали — кричат другие',
};
// r0 «Разминка капитанов» (view 'warmup') and r3k «Кино и мемы» (view 'kino'), CHANGES 08.12 review-fix 5
const PHASE_KINO = { intro: 'Правила на экране', title: 'Заставка блока', item: 'Вопрос на экране', reveal: 'Ответ на экране', bsum: 'Итоги блока', done: 'Раунд окончен', empty: 'Нет вопросов' };
const CONTENT_RETRY_MS = 7000; // a content file the remote reads itself (music2, kino): retry after a failed fetch
const SCREEN = { start: 'Старт', setup: 'Настройка', teams: 'Команды', lobby: 'Лобби', round: 'Раунд', scores: 'Счёт', 'music-check': 'Проверка музыки' };
const LOBBY_ARM_MS = 3000; // flow-A: «В лобби» needs a second tap within 3 s (a stray tap does nothing)
// flow-A: the remote's own styles (now / say block, scoreboard, armed button); css/phone.css belongs to another builder
const REMOTE_CSS = `
.say{border:2px solid var(--team,#F2C14E);background:rgba(242,193,78,.08);border-radius:16px;padding:12px 14px;margin-bottom:12px}
.say-now{margin:0;font-size:15px;font-weight:800;color:#F2C14E;letter-spacing:.02em}
.say-t{margin:6px 0 0;font-size:19px;line-height:1.3;font-weight:600;color:#F7F4EC}
.say-k{font-size:12px;text-transform:uppercase;letter-spacing:.12em;color:#C5CBDC;margin-right:6px;font-weight:700}
.rsb-row{display:flex;align-items:center;gap:8px;padding:8px 10px;margin:6px 0;border-radius:12px;background:rgba(255,255,255,.05);border-left:6px solid var(--c,#888)}
.rsb-pl{width:22px;color:#F2C14E;font-weight:800;text-align:center}
.rsb-nm{flex:1;min-width:0;font-weight:700;font-size:17px;line-height:1.15;overflow-wrap:anywhere}
.rsb-sc{font-size:22px;font-weight:900;min-width:30px;text-align:right}
.rsb-row .btn-sm{min-width:50px;padding:6px 4px;font-size:21px}
.btn.is-armed{background:#E21B3C;color:#fff;border-color:#E21B3C}
.grid2 .btn-lobby{grid-column:1 / -1}
.r4lv{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:10px 0 14px}
.r4lv .btn{font-size:26px}
.hearts{color:#E21B3C;font-size:18px;letter-spacing:1px;white-space:nowrap}
.hearts s{color:rgba(255,255,255,.22);text-decoration:none}
.seat.r4s{grid-template-columns:auto minmax(0,1fr) auto auto}
.seat.r4s .btn-out,.seat.r4s .seat-x{min-width:70px}
.btn-out.btn-xl{margin:10px 0}
`;
function remoteStyle() {
  try {
    if (typeof document.getElementById !== 'function' || document.getElementById('ng-remote-style')) return;
    const st = document.createElement('style');
    st.id = 'ng-remote-style';
    st.textContent = REMOTE_CSS;
    (document.head || document.documentElement).appendChild(st);
  } catch { /* tests: no DOM */ }
}

export function createRemote({ room, hostKey, els, send, getState, info }) {
  let pressing = null; // {seq, at, id}
  let lastTap = { id: null, at: 0 };
  // round timer (r3c turn, r3t pose): a local deadline from msLeft, so the seconds run
  // between state updates; the earliest estimate wins (latency only adds)
  let cd = { seq: -1, key: null, at: null };
  // music-v2 song title / answer line, r3k film + year: not in hostRemote (it goes to every phone), so the
  // remote reads content/<name>.json itself and looks the item up by id. A failed fetch is retried.
  const files = {}; // name -> {state:'loading'|'done'|'failed', data, at}

  function hello() {
    const mid = randomId(10);
    hostProof(hostKey, mid, 'hello', null).then(
      (hk) => send({ mid, team: null, kind: 'hello', hk, payload: {} }),
      (e) => console.error('[remote] hello', e),
    );
  }

  const GLOBAL_ACTIONS = new Set(['screen/go', 'screen/back', 'score/add', 'score/undo', 'live/toggle', 'music/pause', 'game/pause', 'music/replay', 'game/restart-keep-teams']);
  let lobbyArm = 0; // when «В лобби» was tapped once (flow-A)
  // the press was handled: the control seq moved past the seq it was made on (answers and pings
  // raise only seq), or the host restarted (new boot)
  const newer = (st, boot, seq) => (st.boot ?? 0) !== boot || (st.ctlSeq ?? st.seq) > seq;

  function press(action, id) {
    const now = Date.now();
    const dbl = lastTap.id === id && now - lastTap.at < DOUBLE_TAP_MS;
    lastTap = { id, at: now };
    if (dbl) return;
    const s = getState();
    if (!s || pressing || !action || typeof action.type !== 'string') return;
    if (s.screen !== 'round' && !GLOBAL_ACTIONS.has(action.type)) return; // never a round action from the scoreboard / lobby
    const seq = s.seq;
    const boot = s.boot ?? 0;
    const mid = randomId(10);
    pressing = { seq, boot, at: Date.now(), id };
    hostProof(hostKey, mid, seq, action).then(
      (hk) => send({ mid, team: null, kind: 'host', hk, payload: { action, seq } }, (st) => newer(st, boot, seq)),
      (e) => {
        console.error('[remote] press', e);
        pressing = null;
        render();
      },
    );
    try {
      if (navigator.vibrate) navigator.vibrate(20);
    } catch {
      /* ignore */
    }
    render();
  }

  const teamsOf = (s) => (s && Array.isArray(s.teams) ? s.teams : []);
  const chip = (t, extra = '') => `<span class="chip" style="--c:${safeColor(t && t.color)}"><i></i>${esc(t ? t.name : '?')}${extra}</span>`;

  // A button: data-a carries the action as JSON; every button locks while a press is in flight.
  function btn(id, label, action, cls = '', on = false, color = null, off = false) {
    const busy = pressing && pressing.id === id;
    const dis = !getState() || pressing || off ? ' disabled' : '';
    const style = color ? ` style="--c:${safeColor(color)}"` : '';
    return `<button class="btn ${cls}${on ? ' is-on' : ''}${busy ? ' is-busy' : ''}"${style} data-id="${esc(id)}" data-a="${esc(JSON.stringify(action))}"${dis}>${label}</button>`;
  }

  // r4 «Бита» (CHANGES 08.12 r4 (C) item 8): setup → rules (lives 1/2/3) → play (−♥ per seat) → final
  const hearts = (n, of) => {
    const k = Math.max(0, Number(n) || 0);
    const m = Math.max(k, Number(of) || 0);
    return `<span class="hearts" aria-label="жизней: ${k}">${'♥'.repeat(k)}<s>${'♥'.repeat(m - k)}</s></span>`;
  };
  function batHtml(s, hr) {
    const seats = Array.isArray(hr.seats) ? hr.seats : [];
    const tm = (id) => teamById(s, id);
    if (hr.phase === 'setup') {
      const counts = {};
      for (const x of seats) counts[x.team] = (counts[x.team] || 0) + 1;
      const rows = teamsOf(s)
        .map(
          (t) => `<div class="trow">${chip(t)}<span class="tnum">${counts[t.id] || 0}</span>
          ${btn(`cnt-${t.id}`, '−', { type: 'r4/count', team: t.id, delta: -1 }, 'btn-sm')}${btn(`cnt+${t.id}`, '+', { type: 'r4/count', team: t.id, delta: 1 }, 'btn-sm')}</div>`,
        )
        .join('');
      return `<section class="panel"><p class="kick">Бита · расстановка</p><p class="mute">Сколько игроков от каждой команды</p>${rows}
        ${btn('r4start', 'Дальше: правила ▶', { type: 'r4/next' }, 'btn-gold btn-xl')}</section>`;
    }
    if (hr.phase === 'rules') {
      const L = Number(hr.lives) || 0;
      const opts = [1, 2, 3].map((n) => btn(`lives${n}`, `${n} ${hearts(n, 0)}`, { type: 'r4/lives', n }, 'btn-sm', n === L)).join('');
      return `<section class="panel"><p class="kick">Бита · правила на экране</p><p class="mute">Жизней у каждого игрока</p><div class="r4lv">${opts}</div>
        ${btn('r4go', 'Начать ▶', { type: 'r4/next' }, 'btn-gold btn-xl')}
        ${btn('r4back', '← К рассадке', { type: 'r4/undo' }, 'btn-ghost')}</section>`;
    }
    if (hr.phase === 'final') {
      const w = seats.find((x) => x.seat === hr.winner);
      return `<section class="panel"><p class="kick">Бита · итог</p><h2 class="rq">Победило место ${esc(hr.winner ?? '?')} ${w ? chip(tm(w.team)) : ''}</h2>
        ${btn('r4undo', 'Вернуть жизнь', { type: 'r4/undo' }, 'btn-ghost')}</section>`;
    }
    const next = (Array.isArray(hr.next) ? hr.next : []).map((q) => `<li>${esc(q)}</li>`).join('');
    const max = Number(hr.lives) || 0;
    const seatBtns = seats
      .map((x) => {
        const t = tm(x.team);
        const turn = x.seat === hr.turn ? ' is-turn' : '';
        const out = x.out ? ' is-out' : '';
        const act = x.out ? '<span class="seat-x">выбыл</span>' : btn(`out${x.seat}`, '−♥', { type: 'r4/out', seat: x.seat }, 'btn-out');
        return `<div class="seat r4s${turn}${out}" style="--c:${safeColor(t && t.color)}"><span class="seat-n">${esc(x.seat)}</span><span class="seat-t">${esc(t ? t.name : '')}</span>${hearts(x.lives, max)}${act}</div>`;
      })
      .join('');
    const cur = seats.find((x) => x.seat === hr.turn);
    const minus = cur && !cur.out ? btn('r4minus', `−жизнь · место ${esc(hr.turn)}`, { type: 'r4/out', seat: hr.turn }, 'btn-out btn-xl') : '';
    return `<section class="panel"><p class="kick">Бита · ход места ${esc(hr.turn ?? '—')}</p>
      <h2 class="rq">${esc(hr.q || '—')}</h2>${next ? `<p class="mute">Следующие вопросы:</p><ol class="rnext">${next}</ol>` : ''}
      ${minus}
      ${btn('r4next', 'Следующий вопрос', { type: 'r4/next' }, 'btn-gold btn-xl')}
      <div class="seats">${seatBtns}</div>
      ${btn('r4undo', 'Вернуть жизнь', { type: 'r4/undo' }, 'btn-ghost')}</section>`;
  }

  function melodyHtml(s, hr) {
    const head = `<p class="kick">${esc(hr.section || 'Угадай мелодию')}${hr.n ? ` · песня ${esc(hr.n)} из ${esc(hr.m)}` : ''}</p><p class="phase">${esc(PHASE_R1[hr.phase] || hr.phase || '')}</p>`;
    const song = hr.title ? `<h2 class="rq">${esc(hr.title)}</h2><p class="mute">${esc(hr.artist || '')}${hr.year ? ` · ${esc(hr.year)}` : ''}</p>` : '';
    const awarded = Array.isArray(hr.awarded) ? hr.awarded : [];
    const canAward = hr.phase === 'playing' || hr.phase === 'reveal';
    const awards = canAward
      ? `<p class="mute">Кто угадал (можно несколько):</p><div class="awards">${teamsOf(s)
          .map((t) => btn(`aw${t.id}`, `${awarded.includes(t.id) ? '✓ ' : ''}${esc(t.name)}`, { type: 'r1/award', team: t.id }, 'btn-team', awarded.includes(t.id), t.color))
          .join('')}</div>`
      : '';
    return `<section class="panel">${head}${song}${awards}</section>`;
  }

  function contentFile(name) {
    const c = files[name];
    if (!c || (c.state === 'failed' && Date.now() - c.at >= CONTENT_RETRY_MS)) {
      files[name] = { state: 'loading', data: null, at: Date.now() };
      fetch(new URL(`../../content/${name}.json`, import.meta.url), { cache: 'no-store' })
        .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
        .then((j) => {
          if (!j || typeof j !== 'object') throw new Error('not json');
          files[name] = { state: 'done', data: j, at: Date.now() };
          render();
        })
        .catch(() => { files[name] = { state: 'failed', data: null, at: Date.now() }; });
    }
    return files[name].data;
  }

  function m2Item(hr) {
    const j = contentFile('music2');
    const items = j && Array.isArray(j.items) ? j.items : [];
    return items.find((x) => x && x.id === hr.id) || (Number.isInteger(hr.k) ? items[hr.k] : null) || null;
  }

  function kinoItem(hr) {
    const j = contentFile('kino');
    for (const b of j && Array.isArray(j.blocks) ? j.blocks : []) {
      for (const it of b && Array.isArray(b.items) ? b.items : []) if (it && it.id === hr.id) return it;
    }
    return null;
  }

  // r3k «Кино и мемы»: the host sees the film + year at once in the shout blocks (words, quote); emoji
  // (choice) blocks are answered from the phones, the answer comes with the reveal as in r2
  function kinoHtml(s, hr) {
    const pos = hr.n ? ` · ${esc(hr.n)} из ${esc(hr.total)}` : '';
    const blk = hr.block ? ` · ${esc(hr.block)}${hr.blocks > 1 ? ` (${esc(hr.blockN)}/${esc(hr.blocks)})` : ''}` : '';
    const head = `<p class="kick">${esc(s.roundTitle || 'Кино и мемы')}${blk}${pos}</p><p class="phase">${esc(PHASE_KINO[hr.phase] || '')}</p>`;
    const onItem = hr.phase === 'item' || hr.phase === 'reveal';
    if (!onItem) return `<section class="panel">${head}${hr.phase === 'intro' ? '<p class="mute small">«Дальше» — первый блок</p>' : ''}</section>`;
    const shout = hr.type && hr.type !== 'choice';
    const it = shout && hr.id ? kinoItem(hr) : null;
    const film = it ? `${it.film}${it.filmKz ? ` / ${it.filmKz}` : ''}${it.year ? ` · ${it.year}` : ''}` : '';
    const ans = hr.answer
      ? `<p class="ranswer">Ответ: ${esc(hr.answer)}</p>`
      : film ? `<p class="ranswer">Ответ: ${esc(film)}</p><p class="mute small">Ответ видите только вы</p>` : '';
    const marks = Array.isArray(hr.marks) ? hr.marks : [];
    const answered = Array.isArray(hr.answered) ? hr.answered : [];
    const price = shout && Number.isFinite(hr.price) ? `<p class="mute">Цена сейчас: ${esc(hr.price)}</p>` : '';
    const canAward = shout || (s.live && hr.phase === 'reveal');
    const awards = canAward
      ? `<p class="mute">${shout && hr.phase === 'item' ? 'Кто первым угадал:' : 'Кто угадал (нажать ещё раз — снять):'}</p><div class="awards">${teamsOf(s)
          .map((t) => btn(`aw${t.id}`, `${marks.includes(t.id) ? '✓ ' : ''}${esc(t.name)}`, { type: 'r3k/award', team: t.id }, 'btn-team', marks.includes(t.id), t.color))
          .join('')}</div>`
      : `<div class="chips">${teamsOf(s).map((t) => chip(t, marks.includes(t.id) ? ' ✓' : answered.includes(t.id) ? ' •' : '')).join('')}</div>`;
    return `<section class="panel">${head}${hr.q ? `<h2 class="rq">${esc(hr.q)}</h2>` : ''}${ans}${price}${awards}</section>`;
  }

  // r0 «Разминка капитанов»: which step is on the TV and which teams did it
  function warmupHtml(s, hr) {
    const answered = Array.isArray(hr.answered) ? hr.answered : [];
    const done = hr.phase === 'done';
    const head = `<p class="kick">${esc(s.roundTitle || 'Разминка капитанов')}${!done && hr.total ? ` · шаг ${esc(hr.n)} из ${esc(hr.total)}` : ''} · без очков</p>`;
    if (done) return `<section class="panel">${head}<p class="phase">Разминка окончена</p><p class="mute small">«Дальше» — первый раунд</p></section>`;
    const chips = hr.step === 'join' ? '' : `<div class="chips">${teamsOf(s).map((t) => chip(t, answered.includes(t.id) ? ' ✓' : '')).join('')}</div><p class="mute small">${hr.all ? 'Все капитаны справились — жмите «Дальше»' : '✓ — капитан справился; «Дальше» — не ждать'}</p>`;
    return `<section class="panel">${head}<p class="phase">${esc(hr.title || '')}</p>${chips}</section>`;
  }

  function music2Html(s, hr) {
    const tm = (id) => teamById(s, id);
    const head = `<p class="kick">${esc(hr.block || 'Угадай мелодию')}${hr.pos ? ` · ${esc(hr.pos)} из ${esc(hr.total)}` : ''}${hr.joker ? ' · 🃏 джокер ×2' : ''}</p><p class="phase">${esc(PHASE_M2[hr.phase] || '')}</p>`;
    const it = hr.id ? m2Item(hr) : null;
    const ttl = hr.title || (it && it.title);
    const yr = hr.year || (it && it.year);
    const song = ttl
      ? `<h2 class="rq">${esc(ttl)}</h2><p class="mute">${esc(hr.artist || (it && it.artist) || '')}${yr ? ` · ${esc(yr)}` : ''}</p>${it && it.mode === 'line' && it.answerLine ? `<p class="ranswer">Дальше: «${esc(it.answerLine)}»</p>` : ''}${hr.phase !== 'reveal' ? '<p class="mute small">Ответ видите только вы</p>' : ''}`
      : '';
    const ph = hr.phase;
    const mode = hr.mode;
    const awarded = Array.isArray(hr.awarded) ? hr.awarded : [];
    const locked = Array.isArray(hr.locked) ? hr.locked : [];
    const teamBtns = (label, on, skip) =>
      `<p class="mute">${label}</p><div class="awards">${teamsOf(s)
        .filter((t) => !skip || !skip(t.id))
        .map((t) => btn(`m2t${t.id}`, `${on(t.id) ? '✓ ' : ''}${esc(t.name)}`, { type: 'r1/team', team: t.id }, 'btn-team', on(t.id), t.color))
        .join('')}</div>`;
    const verdict = `<div class="grid2">${btn('m2right', 'Верно ✓', { type: 'r1/right' }, 'btn-plus')}${btn('m2wrong', 'Неверно ✗', { type: 'r1/wrong' }, 'btn-ghost')}</div>`;
    let ctl = '';
    if (ph === 'practice') ctl = s.live ? teamBtns('Кто крикнул первым:', () => false) : '';
    else if (ph === 'play' && mode === 'chorus') ctl = teamBtns('Кто первый (если кричат вслух):', () => false, (id) => locked.includes(id));
    else if (ph === 'buzz' || ph === 'lbuzz') {
      const f = tm(hr.first);
      ctl = `<p class="croc-ph">${ph === 'lbuzz' ? 'Поют' : 'Отвечают'} ${chip(f)} · на кону ${esc((hr.price || 0) * (hr.joker ? 2 : 1))}</p>${verdict}${teamBtns(ph === 'lbuzz' ? 'Поёт другая команда:' : 'Отвечает другая команда:', (id) => id === hr.first, (id) => locked.includes(id))}`;
    } else if (mode === 'line' && (ph === 'play' || ph === 'cont' || ph === 'reveal')) ctl = teamBtns('Кто спел верно (+1, можно несколько):', (id) => awarded.includes(id));
    else if (ph === 'bprac' || ph === 'bpshow') {
      const bidded = Array.isArray(hr.bidded) ? hr.bidded : [];
      const bids = hr.bids && typeof hr.bids === 'object' ? hr.bids : null;
      ctl = `<div class="chips">${teamsOf(s).map((t) => chip(t, bids ? (bids[t.id] == null ? ' · —' : bids[t.id] ? ` · ${bids[t.id]} с` : ' · пас') : bidded.includes(t.id) ? ' ✓' : '')).join('')}</div><p class="mute small">Тренировка — очки не считаются</p>`;
    }
    else if (ph === 'bid') {
      if (s.live) {
        const secs = [1, 2, 3, 5].map((n) => btn(`m2s${n}`, `${n} с`, { type: 'r1/secs', n }, 'btn-sm', hr.liveN === n, null, !hr.liveTeam)).join('');
        ctl = `${teamBtns('Чья ставка меньше всех:', (id) => id === hr.liveTeam)}<p class="mute">Сколько секунд:</p><div class="trow">${secs}</div>`;
      } else {
        const bidded = Array.isArray(hr.bidded) ? hr.bidded : [];
        ctl = `${timer('tab-t')}<div class="chips">${teamsOf(s).map((t) => chip(t, bidded.includes(t.id) ? ' ✓' : '')).join('')}</div><p class="mute small">✓ — ставка сделана (сколько — откроется на экране)</p>`;
      }
    } else if (ph === 'bids' || ph === 'auPlay' || ph === 'auAnswer') {
      const bids = hr.bids && typeof hr.bids === 'object' ? hr.bids : {};
      const list = Object.keys(bids).length ? `<div class="chips">${teamsOf(s).map((t) => chip(t, bids[t.id] == null ? ' · —' : bids[t.id] ? ` · ${bids[t.id]} с` : ' · пас')).join('')}</div>` : '';
      const w = hr.winner ? `<p class="croc-ph">Слушают ${chip(tm(hr.winner))} · ${esc(hr.secs)} с · верно = +${hr.secs <= 2 ? 3 : 2}</p>` : `<p class="croc-ph">Ставок нет — слушают все ${esc(hr.secs)} с</p>`;
      ctl = `${w}${list}${ph !== 'bids' && hr.winner ? verdict : ''}`;
    } else if (mode === 'auction' && (ph === 'auSteal' || (ph === 'reveal' && hr.verdict !== 'right'))) {
      ctl = teamBtns('Кто угадал (+1):', (id) => awarded.includes(id), (id) => id === hr.winner);
    } else if (ph === 'hum' || ph === 'humGo') {
      // «Напой» (music-visual): the song above is on this remote and on the humming team's captain phone only
      const h = tm(hr.humTeam);
      ctl = ph === 'hum'
        ? `<p class="croc-ph">Напевает ${chip(h)}</p><p class="mute small">Песню видят только вы и капитан этой команды. Напевающий готов — старт</p>${btn('m2humgo', 'Готов — старт 30 с ▶', { type: 'r1/next' }, 'btn-gold btn-xl')}`
        : `${timer('tab-t')}<p class="croc-ph">Напевают ${chip(h)}</p><div class="grid2">${btn('m2humok', 'Угадали +2 ✓', { type: 'r1/right' }, 'btn-plus')}${btn('m2humno', 'Не угадали ✗', { type: 'r1/wrong' }, 'btn-ghost')}</div>`;
    } else if (ph === 'humSteal') {
      ctl = `${teamBtns('Кто крикнул первым (+1):', () => false, (id) => id === hr.humTeam)}${btn('m2humnone', 'Никто — ответ ▶', { type: 'r1/next' }, 'btn-ghost')}`;
    } else if (mode === 'hum' && ph === 'reveal' && hr.verdict !== 'right') {
      ctl = teamBtns('Кто угадал (+1, повторно — снять):', (id) => awarded.includes(id), (id) => id === hr.humTeam);
    }
    const spare = ((hr.altLeft > 0 || hr.spareLeft > 0) && ['play', 'cont', 'auPlay', 'auAnswer', 'sing', 'reveal'].includes(ph)) || (ph === 'hum' && hr.spareLeft > 0)
      ? btn('m2spare', ph === 'hum' ? 'Другая песня (не знает эту)' : hr.altLeft > 0 ? 'Запасная запись' : 'Запасная песня', { type: 'r1/spare' }, 'btn-ghost')
      : '';
    return `<section class="panel">${head}${song}${ctl}${spare}</section>`;
  }

  function quizHtml(s, hr) {
    const tm = (id) => teamById(s, id);
    const n = hr.n ? `вопрос ${esc(hr.n)} из ${esc(hr.total)}` : '';
    const forL = hr.for ? ` · ${esc(hr.for)}` : '';
    const topic = hr.topic ? `<p class="mute">Тема: ${esc(hr.topic)}</p>` : '';
    const q = hr.q && hr.phase !== 'intro' && hr.phase !== 'topic' ? `<h2 class="rq">${esc(hr.q)}</h2>` : '';
    const ans = hr.answer ? `<p class="ranswer">Ответ: ${esc(hr.answer)}</p>` : '';
    const answered = Array.isArray(hr.answered) ? hr.answered : [];
    const marks = Array.isArray(hr.marks) ? hr.marks : [];
    const stakes = hr.stakes && typeof hr.stakes === 'object' ? hr.stakes : {};
    const list = teamsOf(s)
      .map((t) => {
        const st = marks.includes(t.id) ? ' ✓' : answered.includes(t.id) ? ' •' : '';
        const bet = Number.isFinite(stakes[t.id]) ? ` · ${stakes[t.id]}` : '';
        return chip(tm(t.id), `${bet}${st}`);
      })
      .join('');
    // live mode: the host marks the teams that answered right (same as keys 1–4), CHANGES ROUNDS-B 4
    const rid = s.roundId;
    const canMark = s.live && (rid === 'r2' || rid === 'r5') && (hr.phase === 'reveal' || hr.phase === 'tbreveal');
    const awards = canMark
      ? `<p class="mute">Кто ответил правильно (живой режим):</p><div class="awards">${teamsOf(s)
          .map((t) => btn(`aw${t.id}`, `${marks.includes(t.id) ? '✓ ' : ''}${esc(t.name)}`, { type: `${rid}/award`, team: t.id }, 'btn-team', marks.includes(t.id), t.color))
          .join('')}</div>`
      : '';
    return `<section class="panel"><p class="kick">${esc(s.roundTitle || '')}${n ? ` · ${n}` : ''}${forL}</p><p class="phase">${esc(PHASE_Q[hr.phase] || '')}</p>
      ${topic}${q}${ans}<div class="chips">${list}</div><p class="mute small">• ответила · ✓ получает очки</p>${awards}</section>`;
  }

  // Seconds left: an empty <b id="rcd"> in the HTML, filled on every tick (the panel HTML
  // stays the same between seconds, so a tap is never lost to a re-render).
  function noteDeadline(s) {
    if (!s || s.seq === cd.seq) return;
    cd.seq = s.seq;
    const hr = s.hostRemote;
    const ms = hr && typeof hr.msLeft === 'number' ? hr.msLeft : null;
    if (ms == null) {
      cd = { seq: s.seq, key: null, at: null };
      return;
    }
    const key = `${hr.view}:${hr.turn ?? hr.idx}:${hr.phase}`;
    const d = Date.now() + Math.max(0, ms);
    if (key !== cd.key || cd.at == null || d > cd.at + REOPEN_MS) cd = { seq: s.seq, key, at: d };
    else if (d < cd.at) cd.at = d;
  }
  function fillCountdown() {
    const el = els.main.querySelector('#rcd');
    if (!el) return;
    const ms = cd.at == null ? null : Math.max(0, cd.at - Date.now());
    const t = ms == null ? '' : String(Math.ceil(ms / 1000));
    if (el.textContent !== t) el.textContent = t;
    el.classList.toggle('is-low', ms != null && ms <= 10000);
  }
  // The croc word: CSS guesses the size from the letter count; wide letters (ш, щ, ж, қ…)
  // can still overflow, so shrink it once after it appears (words never break inside, see .croc-w span).
  function fitWord(force) {
    const w = els.main.querySelector('.croc-w');
    if (!w || (w.dataset.fit && !force)) return;
    w.dataset.fit = '1';
    w.style.fontSize = '';
    const fs = parseFloat(getComputedStyle(w).fontSize);
    if (fs && w.scrollWidth > w.clientWidth + 1) w.style.fontSize = `${Math.floor((fs * w.clientWidth) / w.scrollWidth)}px`;
  }
  window.addEventListener('resize', () => fitWord(true));
  const timer = (cls) => `<p class="${cls}"><b id="rcd" class="rcd"></b> сек</p>`;

  function crocHtml(s, hr) {
    const t = teamById(s, hr.team);
    const c = safeColor(t && t.color);
    if (hr.phase === 'show') {
      // the phone is in the player's hands: word, seconds, two buttons
      const word = String(hr.word ?? hr.q ?? '');
      const n = Math.max(4, ...word.split(/\s+/).map((w) => w.length));
      const ru = hr.hint || hr.ru;
      const left = Math.max(0, Number(hr.skipsLeft) || 0);
      return `<section class="panel croc is-show" style="--c:${c}">
        <div class="croc-top">${chip(t, ` · ${PHASE_CROC.show.toLowerCase()}`)}${timer('croc-t')}</div>
        <div class="croc-mid"><h2 class="croc-w" style="--n:${n}">${word.split(/\s+/).map((w) => `<span>${esc(w)}</span>`).join(' ')}</h2>${ru ? `<p class="croc-ru">${esc(ru)}</p>` : ''}</div>
        <div class="croc-btns">${btn('r3cgot', 'Угадали ✓', { type: 'r3c/got' }, 'btn-got')}${btn('r3cskip', left ? `Пропуск · осталось ${left}` : 'Пропусков нет', { type: 'r3c/skip' }, 'btn-skip', false, null, !left)}</div>
      </section>`;
    }
    const turnL = hr.turns ? ` · ход ${esc(hr.turn)} из ${esc(hr.turns)}` : '';
    const head = `<p class="kick">Крокодил${hr.phase === 'intro' || hr.phase === 'final' ? '' : turnL}</p>`;
    if (hr.phase === 'ready') {
      return `<section class="panel croc" style="--c:${c}">${head}<p class="croc-ph">Ход команды ${chip(t)}</p><p class="croc-ph">Жми «Начать»</p><p class="phase">Отдай телефон тому, кто показывает: слово появится после «Начать»</p></section>`;
    }
    if (hr.phase === 'end') {
      const got = Number(hr.got) || 0;
      const last = hr.turns && hr.turn >= hr.turns;
      return `<section class="panel croc" style="--c:${c}">${head}<p class="phase">${PHASE_CROC.end}</p><p class="croc-ph">${chip(t)} угадали: ${got}</p>
        ${got > 0 ? btn('r3cundo', 'Отменить угадали', { type: 'r3c/undo' }, 'btn-ghost') : ''}<p class="mute small">«Дальше» — ${last ? 'итоги' : 'ход следующей команды'}</p></section>`;
    }
    const tally = hr.tally && typeof hr.tally === 'object' ? hr.tally : {};
    if (hr.phase === 'final') {
      const list = teamsOf(s).map((x) => chip(x, ` · ${Number(tally[x.id]) || 0}`)).join('');
      return `<section class="panel">${head}<p class="phase">${PHASE_CROC.final}: угаданные слова</p><div class="chips">${list}</div></section>`;
    }
    // intro: turns per team (keys ↑ ↓ on the laptop)
    return `<section class="panel">${head}<p class="phase">${PHASE_CROC.intro}</p>
      <div class="trow"><span>Ходов на команду</span><span class="tnum">${esc(hr.turnsPerTeam ?? '')}</span>${btn('r3cless', '−', { type: 'r3c/less' }, 'btn-sm')}${btn('r3cmore', '+', { type: 'r3c/more' }, 'btn-sm')}</div></section>`;
  }

  function tableauHtml(s, hr) {
    const head = `<p class="kick">Живая картина${hr.idx ? ` · ${esc(hr.idx)} из ${esc(hr.count)}` : ''}</p><p class="phase">${esc(PHASE_TAB[hr.phase] || hr.phase || '')}</p>`;
    const title = hr.title ? `<h2 class="rq">«${esc(hr.title)}»</h2>${hr.author ? `<p class="mute">${esc(hr.author)}</p>` : ''}` : '';
    if (hr.phase === 'pose') return `<section class="panel">${head}${title}${timer('tab-t')}</section>`;
    if (hr.phase === 'score') {
      const aw = hr.awards && typeof hr.awards === 'object' ? hr.awards : {};
      const rows = teamsOf(s)
        .map((t) => {
          const n = Math.max(0, Math.min(STARS, Number(aw[t.id]) || 0));
          const st = Array.from({ length: STARS }, (_, k) => `<i${k < n ? ' class="on"' : ''}>★</i>`).join('');
          return btn(`st${t.id}`, `<span class="st-nm">${esc(t.name)}</span><span class="st">${st}</span>`, { type: 'r3t/award', team: t.id }, 'btn-team btn-star', false, t.color);
        })
        .join('');
      return `<section class="panel">${head}${title}<p class="mute small">Тап по команде — ещё звезда (после трёх — снова ноль). Очки начислятся по «Дальше».</p><div class="awards">${rows}</div></section>`;
    }
    if (hr.phase === 'final') {
      const tally = hr.tally && typeof hr.tally === 'object' ? hr.tally : {};
      return `<section class="panel">${head}<div class="chips">${teamsOf(s).map((x) => chip(x, ` · ★ ${Number(tally[x.id]) || 0}`)).join('')}</div></section>`;
    }
    const more = hr.phase === 'freeze' ? '<p class="mute small">«Дальше» — звёзды командам</p>' : hr.phase === 'intro' && hr.count ? `<p class="mute">Картин: ${esc(hr.count)}</p>` : '';
    return `<section class="panel">${head}${title}${more}</section>`;
  }

  // r3w «Длина волны» (view 'wave', 08.12): the target sector comes only in clue / dial — the host shows this
  // screen to the one player who gives the clue; needle buttons on the dial, a side per team in the guess phase.
  function waveHtml(s, hr) {
    const t = teamById(s, hr.team);
    const c = safeColor(t && t.color);
    const turnL = hr.practice ? 'пробный ход · не в счёт' : hr.turns ? `ход ${esc(hr.turn)} из ${esc(hr.turns)}` : '';
    const head = `<p class="kick">Длина волны${turnL && hr.phase !== 'intro' && hr.phase !== 'done' ? ` · ${turnL}` : ''}</p>`;
    const ends = hr.left ? `<div class="dial-ends"><span class="dial-l">◀ ${esc(hr.left)}</span><span class="dial-r">${esc(hr.right)} ▶</span></div>` : '';
    const dial = (target, needle) => `<div class="wave-dial" style="--team:${c}">${waveDialSvg(target, needle, hr.zones)}</div>${ends}`;
    if (hr.phase === 'clue') {
      const ex = hr.clue ? `<p class="wave-ex">Пример подсказки: «${esc(hr.clue)}»</p>` : '';
      return `<section class="panel croc wave" style="--c:${c}">${head}<div class="croc-top">${chip(t, ' · подсказка')}${timer('croc-t')}</div>
        <p class="wave-say">Покажите экран <b>только объясняющему</b> из этой команды: сектор — здесь. Он говорит одну подсказку вслух</p>
        ${dial(hr.target, null)}${ex}</section>`;
    }
    if (hr.phase === 'dial') {
      const moves = [[-10, '◀◀'], [-3, '◀'], [3, '▶'], [10, '▶▶']].map(([d, l]) => btn(`wm${d}`, l, { type: 'r3w/move', d }, 'btn-sm')).join('');
      return `<section class="panel croc wave" style="--c:${c}">${head}<div class="croc-top">${chip(t, ' · стрелка')}${timer('croc-t')}</div>
        ${dial(hr.target, hr.needle)}<p class="mute small">${hr.live ? 'Живой режим: двигайте стрелку, куда говорит команда' : 'Капитан двигает стрелку с телефона; при нужде подвиньте отсюда'}</p>
        <div class="wave-moves">${moves}</div></section>`;
    }
    if (hr.phase === 'guess') {
      const sides = hr.sides && typeof hr.sides === 'object' ? hr.sides : {};
      const ans = Array.isArray(hr.answered) ? hr.answered : [];
      const rows = teamsOf(s)
        .filter((x) => x.id !== hr.team)
        .map((x) => {
          const v = sides[x.id];
          return `<div class="wave-row">${chip(x, ans.includes(x.id) ? ' ✓' : '')}${btn(`wl${x.id}`, '◀ Левее', { type: 'r3w/side', team: x.id, value: v === 0 ? null : 0 }, 'btn-sm', v === 0)}${btn(`wr${x.id}`, 'Правее ▶', { type: 'r3w/side', team: x.id, value: v === 1 ? null : 1 }, 'btn-sm', v === 1)}</div>`;
        })
        .join('');
      return `<section class="panel wave">${head}<div class="croc-top"><p class="phase">Сектор левее или правее стрелки?</p>${hr.msLeft != null ? timer('croc-t') : ''}</div>
        <p class="mute small">${hr.live ? 'Отметьте ответ каждой команды' : 'Капитаны отвечают с телефонов; кнопки — за команду без телефона'}</p>${rows}</section>`;
    }
    if (hr.phase === 'reveal' && hr.res) {
      const r = hr.res;
      const pts = r.pts && typeof r.pts === 'object' ? r.pts : {};
      const list = teamsOf(s).map((x) => chip(x, hr.practice ? '' : ` · +${Number(pts[x.id]) || 0}`)).join('');
      return `<section class="panel croc wave" style="--c:${c}">${head}${dial(r.target, r.needle)}
        <p class="phase">${chip(t)} стрелка: ${r.zone ? `+${esc(r.zone)}` : '0'}${hr.practice ? ' · не в счёт' : ''}</p><div class="chips">${list}</div></section>`;
    }
    if (hr.phase === 'done') {
      const tally = hr.tally && typeof hr.tally === 'object' ? hr.tally : {};
      return `<section class="panel">${head}<p class="phase">Итоги</p><div class="chips">${teamsOf(s).map((x) => chip(x, ` · ${Number(tally[x.id]) || 0}`)).join('')}</div></section>`;
    }
    return `<section class="panel">${head}<p class="phase">Правила на экране</p><p class="mute small">«Дальше» — пробный ход (не в счёт). На каждом ходу здесь появится сектор: покажите его одному игроку команды, чей ход</p></section>`;
  }

  // «Итоги» (flow-A, js/host/finale.js): only the places already on the TV
  function finaleHtml(s, hr) {
    const rows = Array.isArray(hr.rows) ? hr.rows : [];
    const list = rows.map((r) => { const t = teamById(s, r.team); return `<div class="rsb-row" style="--c:${safeColor(t && t.color)}"><span class="rsb-pl">${esc(r.place)}</span><span class="rsb-nm">${esc(t ? t.name : r.team)}</span><b class="rsb-sc">${esc(r.score)}</b></div>`; }).join('');
    const left = Math.max(0, (Number(hr.total) || 0) - (Number(hr.shown) || 0));
    return `<section class="panel"><p class="kick">Итоги игры · открыто ${esc(hr.shown || 0)} из ${esc(hr.total || 0)}</p><p class="phase">${hr.phase === 'done' ? 'Победитель на экране' : left ? `Дальше — ${esc(hr.nextPlace)}-е место` : ''}</p>${list}</section>`;
  }

  function roundPanel(s) {
    const hr = s.hostRemote;
    if (!hr || typeof hr !== 'object') {
      const where = s.roundId ? esc(s.roundTitle || s.roundId) : esc(SCREEN[s.screen] || s.screen || '');
      return `<section class="panel"><p class="kick">Экран ведущего</p><h2 class="rq">${where}</h2></section>`;
    }
    if (hr.view === 'bat') return batHtml(s, hr);
    if (hr.view === 'melody') return melodyHtml(s, hr);
    if (hr.view === 'music2') return music2Html(s, hr);
    if (hr.view === 'croc') return crocHtml(s, hr);
    if (hr.view === 'tableau') return tableauHtml(s, hr);
    if (hr.view === 'wave') return waveHtml(s, hr);
    if (hr.view === 'kino') return kinoHtml(s, hr);
    if (hr.view === 'warmup') return warmupHtml(s, hr);
    if (hr.view === 'finale') return finaleHtml(s, hr);
    return quizHtml(s, hr);
  }

  // flow-A: the remote shows the scoreboard too: place, team, score, ±1 (the TV shows the same table)
  function boardHtml(s) {
    // «Итоги» are being revealed (the finale under the scoreboard, or the state says so): no totals, no ±
    const hr0 = s.hostRemote || {};
    if (s.scoresHidden || (hr0.view === 'finale' && hr0.phase !== 'done')) return '<section class="panel"><p class="kick">Счёт на экране</p><p class="mute">Итоги ещё открываются — счёт покажем после победителя</p></section>';
    const sc = (t) => (s.scores && Number.isFinite(s.scores[t.id]) ? s.scores[t.id] : 0);
    const rows = teamsOf(s).map((t, k) => ({ t, v: sc(t), k })).sort((a, b) => b.v - a.v || a.k - b.k);
    let place = 0;
    let last = null;
    const html = rows.map((x, j) => {
      if (x.v !== last) { place = j + 1; last = x.v; }
      return `<div class="rsb-row" style="--c:${safeColor(x.t.color)}"><span class="rsb-pl">${place}</span><span class="rsb-nm">${esc(x.t.name)}</span><b class="rsb-sc">${x.v}</b>${btn(`m${x.t.id}`, '−1', { type: 'score/add', team: x.t.id, pts: -1, note: 'пульт' }, 'btn-sm')}${btn(`p${x.t.id}`, '+1', { type: 'score/add', team: x.t.id, pts: 1, note: 'пульт' }, 'btn-sm btn-plus')}</div>`;
    }).join('');
    return `<section class="panel"><p class="kick">Счёт на экране</p>${html || '<p class="mute">Команд ещё нет</p>'}${btn('undo', 'Отменить последнее ручное очко', { type: 'score/undo' }, 'btn-ghost')}</section>`;
  }
  // what is on the TV and what the host says now: the round's own lines (hostRemote.now / say), else the shell's
  function sayHtml(s) {
    const hr = s.hostRemote || {};
    let now = '';
    let say = '';
    if (s.screen === 'round' && s.roundId) { now = hr.now || ''; say = hr.say || ''; }
    else if (s.screen === 'scores') {
      const ts = teamsOf(s);
      const best = Math.max(...ts.map((t) => (s.scores && s.scores[t.id]) || 0));
      const lead = ts.filter((t) => ((s.scores && s.scores[t.id]) || 0) === best);
      now = 'Счёт на экране';
      say = ts.length && best > 0 ? (lead.length > 1 ? `Пока ничья: ${lead.map((t) => t.name).join(' и ')} — по ${best}!` : `Лидирует ${lead[0].name} — ${best}!`) : 'Вот такой счёт. Всё ещё впереди!';
    } else if (s.screen === 'lobby') { now = 'Лобби: выбор раунда'; say = 'Следующий раунд — выбираю на ноутбуке. Капитаны, телефоны не закрывайте!'; }
    else now = `Экран: ${SCREEN[s.screen] || s.screen || ''}`;
    if (!now && !say) return '';
    return `<section class="say">${now ? `<p class="say-now"><span class="say-k">на экране</span>${esc(now)}</p>` : ''}${say ? `<p class="say-t"><span class="say-k">скажите</span>${esc(say)}</p>` : ''}</section>`;
  }

  function mainHtml(s, i) {
    if (!s) {
      return `<div class="wait"><div class="spinner" aria-hidden="true"></div><p class="wait-t">Пульт ведущего: ждём экран…</p><p class="mute">Комната ${esc(room)}. Экран ведущего должен быть открыт.</p></div>`;
    }
    const rid = s.roundId;
    const hr = s.hostRemote || {};
    const isBat = hr.view === 'bat';
    const inRound = !!rid && s.screen === 'round';
    // croc turn: no «Дальше» (a stray tap must not matter) and, on the round screen, nothing but the word panel
    const crocShow = hr.view === 'croc' && hr.phase === 'show';
    if (crocShow && inRound) return roundPanel(s);
    const nextLabel = hr.view === 'croc' && hr.phase === 'ready' ? 'Начать ▶' : (hr.view === 'wave' && WAVE_NEXT[hr.phase]) || 'Дальше ▶';
    // off the round screen the big button never moves the round: «← К раунду» on the scoreboard, nothing in the lobby
    let nextBtn = '';
    const backLabel = s.back === 'round' ? '← К раунду' : s.back === 'lobby' ? '← В лобби' : '← Назад';
    if (inRound) nextBtn = !isBat && !crocShow ? btn('next', hr.view === 'finale' ? (hr.phase === 'done' ? 'В лобби ▶' : 'Следующее место ▶') : nextLabel, { type: `${rid}/next` }, 'btn-gold btn-xl') : '';
    else if (s.screen === 'scores') nextBtn = btn('toround', backLabel, { type: 'screen/back' }, 'btn-gold btn-xl'); // where the host was: the lobby stays the lobby
    // final-fix2 3: under the game pause the first round press only lifts it — say so, and make the big button that press
    const pausedHere = inRound && !!s.paused;
    if (pausedHere) nextBtn = `${btn('resume', '▶ Продолжить игру', { type: 'game/pause', on: false }, 'btn-gold btn-xl')}<p class="mute">⏸ Пауза — время стоит. Первое нажатие любой кнопки раунда только снимает паузу.</p>`;
    // the round's own replay (r1 / r2): it respects the game pause and the round's clip; generic music/replay only elsewhere
    const replay = (rid === 'r1' || rid === 'r2') && inRound ? { type: `${rid}/replay` } : { type: 'music/replay' };
    // «↻ Повтор музыки» only while a round with music (r1 songs, r2 clips) is on the TV: in the lobby an
    // accidental tap would replay the last song (review-fix 12)
    const musicRound = inRound && (rid === 'r1' || rid === 'r2');
    const scoresOn = s.screen === 'scores';
    const scoresAct = scoresOn ? { type: 'screen/back' } : { type: 'screen/go', screen: 'scores' };
    // «пауза игры» while a round is on the TV or under the scoreboard (flow-A: the round's timers stop too)
    const pauseOn = !!rid && (inRound || (scoresOn && s.back === 'round'));
    // «Итоги» on the TV: no «Счёт» until the winner is out (the scoreboard would spoil the reveal)
    const finHide = inRound && hr.view === 'finale' && hr.phase !== 'done';
    const totalsHidden = finHide || !!s.scoresHidden || (hr.view === 'finale' && hr.phase !== 'done');   // «Итоги»: no totals before the winner
    const armed = lobbyArm && Date.now() - lobbyArm < LOBBY_ARM_MS;
    // no teams yet (setup): the lobby has nothing to show — no «В лобби»
    const lobbyBtn = s.screen !== 'lobby' && s.screen !== 'start' && teamsOf(s).length > 0 && !(scoresOn && s.back === 'lobby') ? btn('tolobby', armed ? 'Точно в лобби? Нажмите ещё раз' : 'В лобби', { type: 'screen/go', screen: 'lobby' }, `btn-ghost btn-lobby${armed ? ' is-armed' : ''}`) : '';
    const teams = teamsOf(s)
      .map((t) => {
        const sc = s.scores && Number.isFinite(s.scores[t.id]) ? s.scores[t.id] : 0;
        return `<div class="trow">${chip(t)}<span class="tnum">${sc}</span>${btn(`m${t.id}`, '−1', { type: 'score/add', team: t.id, pts: -1, note: 'пульт' }, 'btn-sm')}${btn(`p${t.id}`, '+1', { type: 'score/add', team: t.id, pts: 1, note: 'пульт' }, 'btn-sm btn-plus')}</div>`;
      })
      .join('');
    const panel = inRound
      ? roundPanel(s)
      : scoresOn
        ? boardHtml(s)
        : `<section class="panel"><p class="kick">Экран ведущего</p><h2 class="rq">${esc(SCREEN[s.screen] || s.screen || '')}</h2>${rid ? `<p class="mute">Раунд: ${esc(s.roundTitle || rid)}</p>` : ''}</section>`;
    return `${sayHtml(s)}${panel}
      ${nextBtn}
      <div class="grid2">
        ${musicRound ? btn('replay', '↻ Повтор музыки', replay, 'btn-ghost') : ''}
        ${pauseOn && !pausedHere ? btn('pause', s.paused ? '▶ Продолжить игру' : '⏸ Пауза игры', { type: 'game/pause', on: !s.paused }, 'btn-ghost', !!s.paused) : ''}
        ${finHide ? '' : btn('scores', scoresOn ? backLabel : 'Счёт', scoresAct, 'btn-ghost', scoresOn)}
        ${btn('live', `Живой режим: ${s.live ? 'вкл' : 'выкл'}`, { type: 'live/toggle' }, 'btn-ghost', !!s.live)}
        ${lobbyBtn}
      </div>
      ${scoresOn || totalsHidden ? '' : `<section class="panel"><p class="kick">Очки вручную</p>${teams || '<p class="mute">Команд ещё нет</p>'}
        ${btn('undo', 'Отменить последнее ручное очко', { type: 'score/undo' }, 'btn-ghost')}</section>`}
      ${s.screen === 'lobby' && (s.roundId || Object.values(s.scores || {}).some((v) => v)) ? btn('restart', 'Заново с этими командами', { type: 'game/restart-keep-teams' }, 'btn-ghost') : ''}`;
  }

  function render() {
    remoteStyle();
    const s = getState();
    if (pressing && s && newer(s, pressing.boot, pressing.seq)) pressing = null;
    noteDeadline(s);
    document.body.style.setProperty('--team', '#F2C14E');
    put(els.barL, `<span class="bar-title">Пульт ведущего</span>${s && s.live ? '<span class="live">живой режим</span>' : ''}`);
    put(els.main, mainHtml(s, info()));
    fillCountdown();
    fitWord(false);
    put(els.foot, `<span class="room">комната ${esc(room)}</span>`);
  }

  function tick() {
    if (pressing && Date.now() - pressing.at > PRESS_WAIT_MS) pressing = null;
    render();
  }

  els.main.addEventListener('click', (e) => {
    const b = e.target.closest('[data-a]');
    if (!b || b.disabled) return;
    let action;
    try {
      action = JSON.parse(b.getAttribute('data-a'));
    } catch {
      return;
    }
    if (action && action.type === 'game/restart-keep-teams' && !window.confirm('Начать заново с этими командами? Все очки и раунды обнулятся.')) return;
    const bid = b.getAttribute('data-id');
    if (bid === 'tolobby') {
      // flow-A: first tap arms, a second tap within 3 s (not a double tap) goes to the lobby
      const now = Date.now();
      if (!lobbyArm || now - lobbyArm >= LOBBY_ARM_MS) { lobbyArm = now; render(); return; }
      if (now - lobbyArm < DOUBLE_TAP_MS) return;
      lobbyArm = 0;
    }
    press(action, bid);
  });

  return { render, tick, hello, onReopen() {} };
}

// ---- r3w «Длина волны»: big-button labels and the half-dial with the target sector (2-3-4-3-2) and the needle.
const WAVE_NEXT = { intro: 'Пробный ход ▶', clue: 'Подсказка сказана ▶', dial: 'Зафиксировать стрелку', guess: 'Открыть сектор ▶', reveal: 'Следующий ход ▶' };
const WAVE_Z = { 2: '#5B8DEF', 3: '#FF8A5B', 4: '#F2C14E' };
function waveDialSvg(target, needle, zones) {
  const zs = Array.isArray(zones) && zones.length === 3 ? zones : [[3, 4], [9, 3], [15, 2]]; // r3w ZONES
  const p = (v, r) => {
    const a = Math.PI * (1 - v / 100);
    return [100 + r * Math.cos(a), 102 - r * Math.sin(a)];
  };
  const f = (n) => n.toFixed(1);
  const sl = (a0, b0, r) => {
    const a = Math.max(0, Math.min(100, a0));
    const b = Math.max(0, Math.min(100, b0));
    if (b - a < 0.05) return '';
    const [x1, y1] = p(a, r);
    const [x2, y2] = p(b, r);
    return `M100 102L${f(x1)} ${f(y1)}A${r} ${r} 0 0 1 ${f(x2)} ${f(y2)}Z`;
  };
  let wedge = '';
  if (Number.isFinite(target)) {
    const e = [-zs[2][0], -zs[1][0], -zs[0][0], zs[0][0], zs[1][0], zs[2][0]];
    const pts = [zs[2][1], zs[1][1], zs[0][1], zs[1][1], zs[2][1]];
    for (let i = 0; i < 5; i++) {
      const a = target + e[i];
      const b = target + e[i + 1];
      const d = sl(a, b, 78);
      if (!d) continue;
      wedge += `<path d="${d}" fill="${WAVE_Z[pts[i]] || '#888'}" stroke="#0A0F1E" stroke-opacity=".55" stroke-width=".8"/>`;
      const lo = Math.max(0, a);
      const hi = Math.min(100, b);
      if (hi - lo >= 3.5) {
        const [x, y] = p((lo + hi) / 2, 64);
        wedge += `<text x="${f(x)}" y="${f(y)}" class="wave-zn${pts[i] === zs[0][1] ? ' is-top' : ''}">${pts[i]}</text>`;
      }
    }
  }
  const nd = Number.isFinite(needle) ? `<g transform="rotate(${f((needle - 50) * 1.8)} 100 102)"><path d="M96.6 102L99.1 31Q100 27 100.9 31L103.4 102Z" class="dial-nd"/></g>` : '';
  return `<svg viewBox="0 0 200 112" aria-hidden="true"><defs>
<radialGradient id="wv-face" cx="100" cy="102" r="94" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#1E2B5E"/><stop offset=".8" stop-color="#121A3A"/><stop offset="1" stop-color="#0C1230"/></radialGradient>
<linearGradient id="wv-band" x1="6" y1="0" x2="194" y2="0" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#3FC5F0"/><stop offset=".5" stop-color="#A48BFF"/><stop offset="1" stop-color="#FF6F7D"/></linearGradient></defs>
<path d="M2 102A98 98 0 0 1 198 102" class="dial-halo"/>
<path d="M22 102A78 78 0 0 1 178 102Z" fill="url(#wv-face)"/>${wedge}
<path d="M6 102A94 94 0 0 1 194 102L178 102A78 78 0 0 0 22 102Z" fill="url(#wv-band)"/>${nd}
<circle cx="100" cy="102" r="9.5" class="dial-hub"/><circle cx="100" cy="102" r="3.2" fill="#0A0F1E"/>
<rect x="0" y="103.5" width="200" height="3" rx="1.5" class="dial-base"/></svg>`;
}
