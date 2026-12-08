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
};
const PHASE_CROC = { intro: 'Правила на экране', show: 'Показывают', end: 'Время вышло', final: 'Итоги' };
const PHASE_TAB = { intro: 'Правила на экране', pose: 'Повторяют картину', freeze: 'Замри! Фото — в семейный чат', score: 'Звёзды командам', final: 'Итоги' };
const SCREEN = { start: 'Старт', setup: 'Настройка', teams: 'Команды', lobby: 'Лобби', round: 'Раунд', scores: 'Счёт', 'music-check': 'Проверка музыки' };

export function createRemote({ room, hostKey, els, send, getState, info }) {
  let pressing = null; // {seq, at, id}
  let lastTap = { id: null, at: 0 };
  // round timer (r3c turn, r3t pose): a local deadline from msLeft, so the seconds run
  // between state updates; the earliest estimate wins (latency only adds)
  let cd = { seq: -1, key: null, at: null };

  function hello() {
    const mid = randomId(10);
    hostProof(hostKey, mid, 'hello', null).then(
      (hk) => send({ mid, team: null, kind: 'hello', hk, payload: {} }),
      (e) => console.error('[remote] hello', e),
    );
  }

  const GLOBAL_ACTIONS = new Set(['screen/go', 'score/add', 'score/undo', 'live/toggle', 'music/pause', 'music/replay', 'game/restart-keep-teams']);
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
        ${btn('r4start', 'Начать', { type: 'r4/next' }, 'btn-gold btn-xl')}</section>`;
    }
    if (hr.phase === 'final') {
      const w = seats.find((x) => x.seat === hr.winner);
      return `<section class="panel"><p class="kick">Бита · итог</p><h2 class="rq">Победило место ${esc(hr.winner ?? '?')} ${w ? chip(tm(w.team)) : ''}</h2>
        ${btn('r4undo', 'Вернуть последнее выбывание', { type: 'r4/undo' }, 'btn-ghost')}</section>`;
    }
    const next = (Array.isArray(hr.next) ? hr.next : []).map((q) => `<li>${esc(q)}</li>`).join('');
    const seatBtns = seats
      .map((x) => {
        const t = tm(x.team);
        const turn = x.seat === hr.turn ? ' is-turn' : '';
        const out = x.out ? ' is-out' : '';
        const act = x.out ? '<span class="seat-x">выбыл</span>' : btn(`out${x.seat}`, 'выбыл', { type: 'r4/out', seat: x.seat }, 'btn-out');
        return `<div class="seat${turn}${out}" style="--c:${safeColor(t && t.color)}"><span class="seat-n">${esc(x.seat)}</span><span class="seat-t">${esc(t ? t.name : '')}</span>${act}</div>`;
      })
      .join('');
    return `<section class="panel"><p class="kick">Бита · ход места ${esc(hr.turn ?? '—')}</p>
      <h2 class="rq">${esc(hr.q || '—')}</h2>${next ? `<p class="mute">Следующие вопросы:</p><ol class="rnext">${next}</ol>` : ''}
      ${btn('r4next', 'Следующий вопрос', { type: 'r4/next' }, 'btn-gold btn-xl')}
      <div class="seats">${seatBtns}</div>
      ${btn('r4undo', 'Вернуть', { type: 'r4/undo' }, 'btn-ghost')}</section>`;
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
    return `<section class="panel"><p class="kick">${esc(s.roundTitle || '')}${n ? ` · ${n}` : ''}${forL}</p><p class="phase">${esc(PHASE_Q[hr.phase] || hr.phase || '')}</p>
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

  function roundPanel(s) {
    const hr = s.hostRemote;
    if (!hr || typeof hr !== 'object') {
      const where = s.roundId ? esc(s.roundTitle || s.roundId) : esc(SCREEN[s.screen] || s.screen || '');
      return `<section class="panel"><p class="kick">Экран ведущего</p><h2 class="rq">${where}</h2></section>`;
    }
    if (hr.view === 'bat') return batHtml(s, hr);
    if (hr.view === 'melody') return melodyHtml(s, hr);
    if (hr.view === 'croc') return crocHtml(s, hr);
    if (hr.view === 'tableau') return tableauHtml(s, hr);
    return quizHtml(s, hr);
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
    const nextLabel = hr.view === 'croc' && hr.phase === 'ready' ? 'Начать ▶' : 'Дальше ▶';
    // off the round screen the big button never moves the round: «← К раунду» on the scoreboard, nothing in the lobby
    let nextBtn = '';
    if (inRound) nextBtn = !isBat && !crocShow ? btn('next', nextLabel, { type: `${rid}/next` }, 'btn-gold btn-xl') : '';
    else if (rid && s.screen === 'scores') nextBtn = btn('toround', '← К раунду', { type: 'screen/go', screen: 'round' }, 'btn-gold btn-xl');
    const replay = rid === 'r1' && inRound ? { type: 'r1/replay' } : { type: 'music/replay' };
    const scoresOn = s.screen === 'scores';
    const scoresAct = scoresOn ? { type: 'screen/go', screen: rid ? 'round' : 'lobby' } : { type: 'screen/go', screen: 'scores' };
    const teams = teamsOf(s)
      .map((t) => {
        const sc = s.scores && Number.isFinite(s.scores[t.id]) ? s.scores[t.id] : 0;
        return `<div class="trow">${chip(t)}<span class="tnum">${sc}</span>${btn(`m${t.id}`, '−1', { type: 'score/add', team: t.id, pts: -1, note: 'пульт' }, 'btn-sm')}${btn(`p${t.id}`, '+1', { type: 'score/add', team: t.id, pts: 1, note: 'пульт' }, 'btn-sm btn-plus')}</div>`;
      })
      .join('');
    const panel = inRound
      ? roundPanel(s)
      : `<section class="panel"><p class="kick">Экран ведущего</p><h2 class="rq">${esc(SCREEN[s.screen] || s.screen || '')}</h2>${rid ? `<p class="mute">Раунд: ${esc(s.roundTitle || rid)}</p>` : ''}</section>`;
    return `${panel}
      ${nextBtn}
      <div class="grid2">
        ${btn('replay', '↻ Повтор музыки', replay, 'btn-ghost')}
        ${btn('pause', '⏯ Пауза', { type: 'music/pause' }, 'btn-ghost')}
        ${btn('scores', scoresOn ? '← К раунду' : 'Счёт', scoresAct, 'btn-ghost', scoresOn)}
        ${btn('live', `Живой режим: ${s.live ? 'вкл' : 'выкл'}`, { type: 'live/toggle' }, 'btn-ghost', !!s.live)}
      </div>
      <section class="panel"><p class="kick">Очки вручную</p>${teams || '<p class="mute">Команд ещё нет</p>'}
        ${btn('undo', 'Отменить последнее ручное очко', { type: 'score/undo' }, 'btn-ghost')}</section>
      ${s.screen === 'lobby' && (s.roundId || Object.values(s.scores || {}).some((v) => v)) ? btn('restart', 'Заново с этими командами', { type: 'game/restart-keep-teams' }, 'btn-ghost') : ''}`;
  }

  function render() {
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
    press(action, b.getAttribute('data-id'));
  });

  return { render, tick, hello, onReopen() {} };
}
