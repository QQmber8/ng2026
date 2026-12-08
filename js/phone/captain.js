// Captain screen: team pick (remembered per room) and the PhoneView screens
// wait / choice / bet / order / number / result (docs/CONTRACT.md, PhoneView).
import { esc, safeColor, OPTS, lsGet, lsSet, lsJson, put, teamById } from './dom.js';

const RETRY_MS = 9000; // sent but not taken after 9 s: let the captain tap again
const PICK_TTL_MS = 10 * 60 * 1000; // a local pick older than this belongs to an old game
const NEW_OPEN_MS = 3000; // a deadline later than the known one by > 3 s = the question was reopened
const KIND = { choice: 'answer', bet: 'bet', order: 'order', number: 'number' };
const ALIAS = { choice: 'choice', bet: 'bet', order: 'order' }; // DECISIONS 08.12: {qid, value, <alias>}

function plural(n, one, few, many) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  if (b >= 2 && b <= 4) return few;
  return many;
}

const WAIT_TEXT = {
  start: 'Скоро начнём!',
  setup: 'Ведущий готовит игру',
  teams: 'Ведущий собирает команды',
  lobby: 'Вы в игре! Ждём начала',
  scores: 'Смотрите счёт на экране',
  round: 'Смотрите на экран',
  'music-check': 'Ведущий проверяет музыку',
};

export function createCaptain({ room, els, send, getState, info }) {
  const teamKey = `ng26.team.${room}`;
  const picksKey = `ng26.picks.${room}`;
  let team = lsGet(teamKey);
  let picking = false;
  let picks = lsJson(picksKey, {});
  if (!picks || typeof picks !== 'object') picks = {};
  const deadlines = {};
  const left = new Set(); // question keys this page saw and then moved away from
  let prevKey = null;
  let lastSeq = null;
  let draft = { key: '', seq: [] }; // order view: item indexes in tap order
  let cdKey = null;

  const validTeam = (s) => (teamById(s, team) ? team : null);
  const viewOf = (s, t) => (s ? (s.phones && t && s.phones[t]) || s.phone || null : null);

  function savePicks() {
    const keys = Object.keys(picks);
    if (keys.length > 40) {
      keys.sort((a, b) => picks[a].at - picks[b].at);
      for (const k of keys.slice(0, keys.length - 40)) delete picks[k];
    }
    lsSet(picksKey, JSON.stringify(picks));
  }

  const pk = (key) => `${team}|${key}`; // picks are per team: switching team mid-question starts clean
  function pickFor(key) {
    const p = picks[pk(key)];
    return p && Date.now() - p.at < PICK_TTL_MS ? p : null;
  }
  function dropPick(key) {
    if (picks[pk(key)]) {
      delete picks[pk(key)];
      savePicks();
    }
  }

  function accepted(s, v) {
    return (Array.isArray(s.answered) && s.answered.includes(team)) || v.mine != null;
  }

  // open | sending | accepted | closed | retry
  function statusOf(s, v, key) {
    if (accepted(s, v)) return 'accepted';
    const pick = pickFor(key);
    const now = Date.now();
    if (pick && now - pick.at < RETRY_MS) return 'sending';
    if (deadlines[key] != null && now > deadlines[key]) return 'closed';
    return pick ? 'retry' : 'open';
  }

  function hello() {
    const s = getState();
    send({ team: s ? validTeam(s) : team || null, kind: 'hello', payload: {} });
  }
  // every 10 s while visible (app.js): no resend, the host may record lastSeen
  function ping() {
    const s = getState();
    send({ team: s ? validTeam(s) : team || null, kind: 'ping', payload: {} });
  }

  function transmit(v, value) {
    const payload = { qid: v.qid, value };
    if (ALIAS[v.view]) payload[ALIAS[v.view]] = value;
    const t = team;
    const vn = v.view;
    const qid = v.qid;
    send({ team: t, kind: KIND[vn], payload }, (st) => {
      if (Array.isArray(st.answered) && st.answered.includes(t)) return true;
      const w = viewOf(st, t);
      return !w || w.view !== vn || w.qid !== qid || w.mine != null; // question moved on: stop resending
    });
  }

  function answer(viewName, value) {
    const s = getState();
    const v = viewOf(s, team);
    if (!s || !v || v.view !== viewName || !validTeam(s)) return;
    const key = `${v.view}:${v.qid}`;
    const st = statusOf(s, v, key);
    if (st !== 'open' && st !== 'retry') return;
    picks[pk(key)] = { value, at: Date.now(), dl: deadlines[key] ?? null };
    savePicks();
    transmit(v, value);
    try {
      if (navigator.vibrate) navigator.vibrate(30);
    } catch {
      /* ignore */
    }
    render();
  }

  // After the link was rebuilt (screen lock, network change): an answer still in
  // flight is sent again (the round takes only the first answer of a team).
  function onReopen() {
    const s = getState();
    const v = viewOf(s, team);
    if (!s || !v || !KIND[v.view] || !validTeam(s)) return;
    const key = `${v.view}:${v.qid}`;
    const pick = pickFor(key);
    if (pick && !accepted(s, v)) transmit(v, pick.value);
  }

  // ---------------------------------------------------------------- html
  const head = (hint, withCd = true) =>
    `<div class="q-head"><span class="q-hint">${esc(hint)}</span>${withCd ? '<span class="cd" id="cd"></span>' : ''}</div>`;

  const waitHtml = (text, icon = '❄') =>
    `<div class="wait"><div class="wait-icon" aria-hidden="true">${icon}</div><p class="wait-t">${esc(text)}</p></div>`;

  const sentLine = (st) =>
    st === 'accepted'
      ? '<p class="sent-t is-ok">Ответ принят ✓</p>'
      : '<p class="sent-t">Отправляем…</p>';

  const closedHtml = () =>
    `<div class="wait"><div class="wait-icon" aria-hidden="true">⏰</div><p class="wait-t">Время вышло</p><p class="mute">Смотрите на экран</p></div>`;

  const teamAnsweredHtml = (label) =>
    `<div class="sent"><div class="sent-big is-ok">✓</div><p class="sent-t is-ok">${esc(label)}</p><p class="mute">Ответ вашей команды уже засчитан на экране</p></div>`;

  const retryNote = (st) =>
    st === 'retry' ? '<p class="note">Ответ не дошёл до экрана — нажмите ещё раз</p>' : '';

  function optHtml(k, tag = 'button') {
    const o = OPTS[k];
    const attrs = tag === 'button' ? ` data-act="choice" data-v="${k}" aria-label="Ответ ${o.l}"` : '';
    return `<${tag} class="opt opt-${o.l}"${attrs} style="--c:${o.color}"><span class="opt-s" aria-hidden="true">${o.shape}</span><span class="opt-l">${o.l}</span></${tag}>`;
  }

  function choiceHtml(v, st, pick) {
    const n = Math.min(4, Math.max(1, Number(v.n) || 4));
    if (st === 'open' || st === 'retry') {
      const opts = [];
      for (let k = 0; k < n; k++) opts.push(optHtml(k));
      return `${head('Выберите ответ')}${retryNote(st)}<div class="choice n${n}">${opts.join('')}</div>`;
    }
    if (st === 'closed') return closedHtml();
    const value = pick ? pick.value : v.mine;
    if (!Number.isInteger(value) || !OPTS[value]) return head('Ответ команды') + teamAnsweredHtml('Ваша команда уже ответила');
    return `${head('Ваш ответ')}<div class="sent">${optHtml(value, 'div')}${sentLine(st)}<p class="mute">Ваш ответ: ${OPTS[value].l}. Изменить нельзя.</p></div>`;
  }

  function betHtml(v, st, pick) {
    const min = Number.isInteger(v.min) ? v.min : 1;
    const max = Number.isInteger(v.max) && v.max >= min ? Math.min(v.max, min + 9) : min + 2;
    const topic = v.topic ? `<p class="topic-k">Тема</p><h1 class="topic">${esc(v.topic)}</h1>` : '';
    const withCd = typeof v.msLeft === 'number';
    if (st === 'open' || st === 'retry') {
      const btns = [];
      for (let k = min; k <= max; k++) btns.push(`<button class="btn btn-bet" data-act="bet" data-v="${k}">${k}</button>`);
      return `${head('Ставка', withCd)}${topic}<p class="mute">Сколько очков ставите? Угадали — плюс ставка, не угадали — минус.</p>${retryNote(st)}<div class="bets">${btns.join('')}</div>`;
    }
    if (st === 'closed') return closedHtml();
    const value = pick ? pick.value : v.mine;
    if (!Number.isInteger(value)) return head('Ставка', withCd) + topic + teamAnsweredHtml('Ставка вашей команды уже принята');
    const ok = st === 'accepted' ? '<p class="sent-t is-ok">Ставка принята ✓</p>' : sentLine(st);
    return `${head('Ставка', withCd)}${topic}<div class="sent"><div class="sent-big">${value}</div>${ok}<p class="mute">${value} ${plural(value, 'очко', 'очка', 'очков')}. Изменить нельзя.</p></div>`;
  }

  function orderHtml(v, st, pick, key) {
    const items = Array.isArray(v.items) ? v.items : [];
    if (st === 'open' || st === 'retry') {
      if (draft.key !== key) draft = { key, seq: [] };
      const rows = items.map((it, k) => {
        const pos = draft.seq.indexOf(k);
        return `<button class="ord${pos >= 0 ? ' is-on' : ''}" data-act="ord" data-v="${k}"><span class="ord-n">${pos >= 0 ? pos + 1 : ''}</span><span class="ord-t">${esc(it)}</span></button>`;
      });
      const all = items.length > 0 && draft.seq.length === items.length;
      return `${head('Нажимайте по порядку')}<p class="mute">Сначала то, что раньше. Цифры появятся сами.</p>${retryNote(st)}<div class="order">${rows.join('')}</div>
        <div class="row"><button class="btn btn-ghost" data-act="ord-reset"${draft.seq.length ? '' : ' disabled'}>Сбросить</button><button class="btn btn-gold" data-act="ord-done"${all ? '' : ' disabled'}>Готово</button></div>`;
    }
    if (st === 'closed') return closedHtml();
    const value = pick ? pick.value : v.mine;
    if (!Array.isArray(value)) return head('Порядок') + teamAnsweredHtml('Ваша команда уже ответила');
    const list = value.map((k) => `<li>${esc(items[k] ?? '?')}</li>`).join('');
    return `${head('Ваш порядок')}<div class="sent"><ol class="ord-sent">${list}</ol>${sentLine(st)}<p class="mute">Изменить нельзя.</p></div>`;
  }

  function numberHtml(v, st, pick) {
    if (st === 'open' || st === 'retry') {
      return `${head('Ответ числом')}<p class="mute">Впишите число и нажмите «Отправить»</p>${retryNote(st)}
        <form class="num" data-form="num" autocomplete="off"><input id="num" class="num-in" type="text" inputmode="numeric" pattern="[0-9]*" enterkeyhint="send" placeholder="0" aria-label="Ваш ответ числом">
        <button class="btn btn-gold" type="submit">Отправить</button></form><p class="note" id="numErr" hidden></p>`;
    }
    if (st === 'closed') return closedHtml();
    const value = pick ? pick.value : v.mine;
    if (typeof value !== 'number') return head('Ответ числом') + teamAnsweredHtml('Ваша команда уже ответила');
    return `${head('Ваш ответ')}<div class="sent"><div class="sent-big">${esc(value)}</div>${sentLine(st)}<p class="mute">Изменить нельзя.</p></div>`;
  }

  function resultHtml(s, v) {
    let tone = v.tone === 'good' || v.tone === 'bad' ? v.tone : 'neutral';
    let extra = '';
    // The generic view (same for every phone) does not know the team; the host
    // remote info does (marks = teams that get points on this reveal).
    const generic = !(s.phones && s.phones[team]);
    const hr = s.hostRemote;
    if (generic && tone === 'neutral' && hr && Array.isArray(hr.marks) && hr.marks.includes(team)) {
      tone = 'good';
      extra = '<p class="result-x">Ваша команда получает очки ✓</p>';
    }
    const mark = tone === 'good' ? '✓' : tone === 'bad' ? '✗' : '★';
    return `<div class="result tone-${tone}"><div class="result-mark" aria-hidden="true">${mark}</div>${extra}<p class="result-t">${esc(v.text || '')}</p></div>`;
  }

  function pickHtml(s) {
    const teams = s.teams || [];
    const btns = teams
      .map((t) => `<button class="btn btn-team${t.id === team ? ' is-mine' : ''}" data-act="team" data-team="${esc(t.id)}" style="--c:${safeColor(t.color)}">${esc(t.name)}</button>`)
      .join('');
    const back = picking && validTeam(s) ? '<button class="link" data-act="cancel-pick">← назад</button>' : '';
    return `<div class="pick"><h1 class="h1">Ваша команда?</h1><p class="mute">Нажмите на название своей команды</p><div class="pick-list">${btns}</div>${back}</div>`;
  }

  function mainHtml(s, i) {
    if (!s) {
      if (!i.starting && i.connected === 0) return waitHtml('Нет связи с игрой. Проверьте интернет — подключимся сами.', '📶');
      return `<div class="wait"><div class="spinner" aria-hidden="true"></div><p class="wait-t">Подключаемся к игре…</p><p class="mute">Комната ${esc(room)}</p></div>`;
    }
    if (!Array.isArray(s.teams) || !s.teams.length) return waitHtml('Ведущий собирает команды. Подождите немного', '🎄');
    if (picking || !validTeam(s)) return pickHtml(s);
    const v = viewOf(s, team);
    if (!v || typeof v.view !== 'string') return waitHtml(s.live ? 'Живой режим — отвечайте вслух' : WAIT_TEXT[s.screen] || 'Ждём ведущего');
    if (v.view === 'wait') return waitHtml(v.text || 'Ждём ведущего');
    if (v.view === 'result') return resultHtml(s, v);
    if (!KIND[v.view]) return waitHtml('Смотрите на экран');
    const key = `${v.view}:${v.qid}`;
    cdKey = key;
    const st = statusOf(s, v, key);
    const pick = pickFor(key);
    if (v.view === 'choice') return choiceHtml(v, st, pick);
    if (v.view === 'bet') return betHtml(v, st, pick);
    if (v.view === 'order') return orderHtml(v, st, pick, key);
    return numberHtml(v, st, pick);
  }

  // Per new state: notice a question that was opened again (round reset / rehearsal:
  // same qid) so an old local pick is not shown, and keep deadlines in local ms from
  // msLeft (an over-estimate: latency only adds).
  function noteView(s) {
    const stamp = `${s && s.boot}:${s && s.seq}`; // a restarted host may reuse a seq under a newer boot
    if (!s || stamp === lastSeq) return;
    lastSeq = stamp;
    const v = viewOf(s, team);
    const key = v && KIND[v.view] ? `${v.view}:${v.qid}` : null;
    if (key !== prevKey) {
      if (key && left.has(key)) {
        dropPick(key);
        delete deadlines[key];
        if (draft.key === key) draft = { key: '', seq: [] }; // order taps from the earlier opening
      }
      if (prevKey) left.add(prevKey);
      prevKey = key;
    }
    if (!key || typeof v.msLeft !== 'number') return;
    const d = Date.now() + Math.max(0, v.msLeft);
    const known = deadlines[key];
    const pick = picks[pk(key)];
    if (known == null) {
      deadlines[key] = d;
      if (pick && pick.dl && d > pick.dl + NEW_OPEN_MS && !accepted(s, v)) dropPick(key);
    } else if (d < known) deadlines[key] = d;
    else if (d > known + NEW_OPEN_MS) {
      deadlines[key] = d; // reopened with a fresh timer
      if (!accepted(s, v)) dropPick(key);
      if (draft.key === key) draft = { key: '', seq: [] };
    }
  }

  function fillCountdown() {
    const el = els.main.querySelector('#cd');
    if (!el) return;
    const d = cdKey ? deadlines[cdKey] : null;
    if (d == null) {
      el.textContent = '';
      return;
    }
    const left = Math.max(0, Math.ceil((d - Date.now()) / 1000));
    const t = String(left);
    if (el.textContent !== t) el.textContent = t;
    el.classList.toggle('is-low', left <= 5);
  }

  function barHtml(s) {
    const t = s ? teamById(s, team) : null;
    if (!t || picking) return '<span class="bar-title">Новогодняя игра</span>';
    const sc = s.scores && Number.isFinite(s.scores[t.id]) ? s.scores[t.id] : 0;
    // final standings are being revealed on the TV: keep the total off the phone until the winner shows
    const scTxt = s.scoresHidden ? 'итоги — на экране' : `${sc} ${plural(sc, 'очко', 'очка', 'очков')}`;
    return `<span class="chip" style="--c:${safeColor(t.color)}"><i></i>${esc(t.name)}</span><span class="score">${scTxt}</span>`;
  }

  function render() {
    const s = getState();
    const i = info();
    noteView(s);
    const t = s ? teamById(s, team) : null;
    document.body.style.setProperty('--team', t && !picking ? safeColor(t.color) : '#F2C14E');
    put(els.barL, barHtml(s));
    cdKey = null;
    put(els.main, mainHtml(s, i));
    put(
      els.foot,
      s && validTeam(s) && !picking
        ? `<button class="link" data-act="change">сменить команду</button><span class="room">комната ${esc(room)}</span>`
        : `<span class="room">комната ${esc(room)}</span>`,
    );
    fillCountdown();
  }

  // ---------------------------------------------------------------- input
  function onClick(e) {
    const b = e.target.closest('[data-act]');
    if (!b || b.disabled) return;
    const act = b.getAttribute('data-act');
    const s = getState();
    switch (act) {
      case 'team': {
        const id = b.getAttribute('data-team');
        if (!teamById(s, id)) return;
        team = id;
        lsSet(teamKey, id);
        picking = false;
        hello();
        break;
      }
      case 'change':
        picking = true;
        break;
      case 'cancel-pick':
        picking = false;
        break;
      case 'choice':
      case 'bet':
        answer(act, Number(b.getAttribute('data-v')));
        return;
      case 'ord': {
        const k = Number(b.getAttribute('data-v'));
        const pos = draft.seq.indexOf(k);
        if (pos >= 0) draft.seq = draft.seq.slice(0, pos); // tapping a numbered item takes it and the later ones back
        else draft.seq = draft.seq.concat([k]);
        break;
      }
      case 'ord-reset':
        draft.seq = [];
        break;
      case 'ord-done': {
        const v = viewOf(s, team);
        if (!v || v.view !== 'order' || draft.seq.length !== (v.items || []).length) return;
        answer('order', draft.seq.slice());
        return;
      }
      default:
        return;
    }
    render();
  }

  function onSubmit(e) {
    const f = e.target.closest('[data-form="num"]');
    if (!f) return;
    e.preventDefault();
    const input = f.querySelector('#num');
    const raw = String(input ? input.value : '').replace(/\s+/g, '').replace(',', '.');
    const n = raw === '' ? NaN : Number(raw);
    const err = els.main.querySelector('#numErr');
    if (!Number.isFinite(n)) {
      if (err) {
        err.textContent = 'Введите число цифрами';
        err.hidden = false;
      }
      return;
    }
    if (input) input.blur();
    answer('number', n);
  }

  els.main.addEventListener('click', onClick);
  els.foot.addEventListener('click', onClick);
  els.main.addEventListener('submit', onSubmit);

  return { render, tick: render, hello, ping, onReopen };
}
