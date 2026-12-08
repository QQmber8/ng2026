// Host remote (p.html?r=ROOM&h=KEY): next, music, scoreboard, live mode, points ±1,
// undo; round 4 («бита») gets its own panel with the questions and the seats.
// Every press is {kind:'host', key, payload:{action, seq}} where seq = the PublicState
// seq on screen; after a press all buttons wait for a newer seq (CONTRACT, CHANGES 1).
import { esc, safeColor, put, teamById } from './dom.js';

const PRESS_WAIT_MS = 4000; // no newer state after 4 s (press changed nothing or got lost): unlock
const DOUBLE_TAP_MS = 450; // a second tap on the same button this soon is a double tap: ignored (the host answers in ~0.2 s)

const PHASE_R1 = { section: 'Раздел', ready: 'Готово к запуску', playing: 'Играет', reveal: 'Ответ', end: 'Раунд окончен' };
const PHASE_Q = {
  intro: 'Вступление', question: 'Идёт вопрос', reveal: 'Ответ', topic: 'Тема · ставки', done: 'Раунд окончен',
  tbintro: 'Ничья', tbq: 'Вопрос на точность', tbreveal: 'Ответ на точность', final: 'Итоги', empty: 'Нет вопросов',
};
const SCREEN = { start: 'Старт', setup: 'Настройка', teams: 'Команды', lobby: 'Лобби', round: 'Раунд', scores: 'Счёт', 'music-check': 'Проверка музыки' };

export function createRemote({ room, hostKey, els, send, getState, info }) {
  let pressing = null; // {seq, at, id}
  let lastTap = { id: null, at: 0 };

  function hello() {
    send({ team: null, kind: 'hello', key: hostKey, payload: {} });
  }

  function press(action, id) {
    const now = Date.now();
    const dbl = lastTap.id === id && now - lastTap.at < DOUBLE_TAP_MS;
    lastTap = { id, at: now };
    if (dbl) return;
    const s = getState();
    if (!s || pressing) return;
    const seq = s.seq;
    send({ team: null, kind: 'host', key: hostKey, payload: { action, seq } }, (st) => st.seq > seq);
    pressing = { seq, at: Date.now(), id };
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
  function btn(id, label, action, cls = '', on = false, color = null) {
    const busy = pressing && pressing.id === id;
    const dis = !getState() || pressing ? ' disabled' : '';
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

  function roundPanel(s) {
    const hr = s.hostRemote;
    if (!hr || typeof hr !== 'object') {
      const where = s.roundId ? esc(s.roundTitle || s.roundId) : esc(SCREEN[s.screen] || s.screen || '');
      return `<section class="panel"><p class="kick">Экран ведущего</p><h2 class="rq">${where}</h2></section>`;
    }
    if (hr.view === 'bat') return batHtml(s, hr);
    if (hr.view === 'melody') return melodyHtml(s, hr);
    return quizHtml(s, hr);
  }

  function mainHtml(s, i) {
    if (!s) {
      return `<div class="wait"><div class="spinner" aria-hidden="true"></div><p class="wait-t">Пульт ведущего: ждём экран…</p><p class="mute">Комната ${esc(room)}. Экран ведущего должен быть открыт.</p></div>`;
    }
    const rid = s.roundId;
    const isBat = s.hostRemote && s.hostRemote.view === 'bat';
    const inRound = !!rid && s.screen === 'round';
    const nextBtn = rid && !isBat ? btn('next', 'Дальше ▶', { type: `${rid}/next` }, 'btn-gold btn-xl') : '';
    const replay = rid === 'r1' ? { type: 'r1/replay' } : { type: 'music/replay' };
    const scoresOn = s.screen === 'scores';
    const scoresAct = scoresOn ? { type: 'screen/go', screen: rid ? 'round' : 'lobby' } : { type: 'screen/go', screen: 'scores' };
    const teams = teamsOf(s)
      .map((t) => {
        const sc = s.scores && Number.isFinite(s.scores[t.id]) ? s.scores[t.id] : 0;
        return `<div class="trow">${chip(t)}<span class="tnum">${sc}</span>${btn(`m${t.id}`, '−1', { type: 'score/add', team: t.id, pts: -1, note: 'пульт' }, 'btn-sm')}${btn(`p${t.id}`, '+1', { type: 'score/add', team: t.id, pts: 1, note: 'пульт' }, 'btn-sm btn-plus')}</div>`;
      })
      .join('');
    return `${roundPanel(s)}
      ${nextBtn}
      <div class="grid2">
        ${btn('replay', '↻ Повтор музыки', replay, 'btn-ghost')}
        ${btn('pause', '⏯ Пауза', { type: 'music/pause' }, 'btn-ghost')}
        ${btn('scores', scoresOn ? '← К раунду' : 'Счёт', scoresAct, 'btn-ghost', scoresOn)}
        ${btn('live', `Живой режим: ${s.live ? 'вкл' : 'выкл'}`, { type: 'live/toggle' }, 'btn-ghost', !!s.live)}
      </div>
      <section class="panel"><p class="kick">Очки вручную</p>${teams || '<p class="mute">Команд ещё нет</p>'}
        ${btn('undo', 'Отменить последнее очко', { type: 'score/undo' }, 'btn-ghost')}</section>
      ${inRound ? '' : `<p class="mute small">Сейчас на экране: ${esc(SCREEN[s.screen] || s.screen || '')}</p>`}`;
  }

  function render() {
    const s = getState();
    if (pressing && s && s.seq > pressing.seq) pressing = null;
    document.body.style.setProperty('--team', '#F2C14E');
    put(els.barL, `<span class="bar-title">Пульт ведущего</span>${s && s.live ? '<span class="live">живой режим</span>' : ''}`);
    put(els.main, mainHtml(s, info()));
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
    press(action, b.getAttribute('data-id'));
  });

  return { render, tick, hello, onReopen() {} };
}
