// Captain screen: team pick (remembered per room) and the PhoneView screens
// wait / choice / bet / order / number / result (docs/CONTRACT.md, PhoneView).
import { esc, safeColor, OPTS, lsGet, lsSet, lsJson, put, teamById } from './dom.js';
import { cleanTeamName, TEAM_NAME_MAX } from '../core/state.js';

const RETRY_MS = 9000; // sent but not taken after 9 s: let the captain tap again
const PICK_TTL_MS = 10 * 60 * 1000; // a local pick older than this belongs to an old game
const NEW_OPEN_MS = 3000; // a deadline later than the known one by > 3 s = the question was reopened
const RENAME_SCREENS = new Set(['setup', 'teams', 'lobby']); // the host takes team/rename only off-round
const RENAME_WAIT_MS = 10000;
// music-v2 (08.12): view 'buzz' (big «ЗНАЕМ!») is sent as kind 'answer' {qid, value:1}; view 'bid' (auction
// seconds, 0 = pass) as kind 'bet' {qid, value, bet} — kinds the host already forwards to the round
const KIND = { choice: 'answer', bet: 'bet', order: 'order', number: 'number', buzz: 'answer', bid: 'bet' };
const ALIAS = { choice: 'choice', bet: 'bet', order: 'order', bid: 'bet' }; // DECISIONS 08.12: {qid, value, <alias>}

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
  let renaming = false; // the «Название команды» form is open
  let renameErr = '';
  let renamePending = null; // {name, at}: sent, the published state does not show it yet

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

  // label (optional, r3w 08.12): a word instead of the letter, e.g. «Левее» / «Правее»
  function optHtml(k, tag = 'button', label = null) {
    const o = OPTS[k];
    const attrs = tag === 'button' ? ` data-act="choice" data-v="${k}" aria-label="Ответ ${label ? esc(label) : o.l}"` : '';
    return `<${tag} class="opt opt-${o.l}"${attrs} style="--c:${o.color}"><span class="opt-s" aria-hidden="true">${o.shape}</span><span class="opt-l">${label ? esc(label) : o.l}</span></${tag}>`;
  }

  function choiceHtml(v, st, pick) {
    const n = Math.min(4, Math.max(1, Number(v.n) || 4));
    const lab = (k) => (Array.isArray(v.labels) && typeof v.labels[k] === 'string' && v.labels[k] ? v.labels[k] : null); // optional (r3w)
    if (st === 'open' || st === 'retry') {
      const opts = [];
      for (let k = 0; k < n; k++) opts.push(optHtml(k, 'button', lab(k)));
      return `${head(typeof v.hint === 'string' && v.hint ? v.hint : 'Выберите ответ')}${retryNote(st)}<div class="choice n${n}">${opts.join('')}</div>`;
    }
    if (st === 'closed') return closedHtml();
    const value = pick ? pick.value : v.mine;
    if (!Number.isInteger(value) || !OPTS[value]) return head('Ответ команды') + teamAnsweredHtml('Ваша команда уже ответила');
    return `${head('Ваш ответ')}<div class="sent">${optHtml(value, 'div', lab(value))}${sentLine(st)}<p class="mute">Ваш ответ: ${lab(value) ? esc(lab(value)).toLowerCase() : OPTS[value].l}. Изменить нельзя.</p></div>`;
  }

  // bet (r5 «ставки», battle 08.12: clear for 65+ and kids): what a bet does in one line, big buttons with the word
  // under the number; optional `practice` (head «Тренировочная ставка») and `hint` (e.g. «Этот вопрос — по порядку»)
  function betHtml(v, st, pick) {
    const min = Number.isInteger(v.min) ? v.min : 1;
    const max = Number.isInteger(v.max) && v.max >= min ? Math.min(v.max, min + 9) : min + 2;
    const topic = v.topic ? `<p class="topic-k">Тема</p><h1 class="topic">${esc(v.topic)}</h1>` : '';
    const withCd = typeof v.msLeft === 'number';
    const h = v.practice ? 'Тренировочная ставка · не в счёт' : 'Ставка';
    const hint = typeof v.hint === 'string' && v.hint ? `<p class="note">${esc(v.hint)}</p>` : '';
    if (st === 'open' || st === 'retry') {
      const btns = [];
      for (let k = min; k <= max; k++) {
        btns.push(`<button class="btn btn-bet" data-act="bet" data-v="${k}" aria-label="Ставка ${k}">${k}<small style="display:block;font-size:17px;font-weight:700;line-height:1.1;opacity:.85">${plural(k, 'очко', 'очка', 'очков')}</small></button>`);
      }
      return `${head(h, withCd)}${topic}${hint}<p class="wait-t" style="margin:4px 0 0">Сколько очков ставите?</p><p class="mute">Угадаете — получите столько очков. Не угадаете — столько же потеряете.</p>${retryNote(st)}<div class="bets">${btns.join('')}</div>`;
    }
    if (st === 'closed') return closedHtml();
    const value = pick ? pick.value : v.mine;
    if (!Number.isInteger(value)) return head(h, withCd) + topic + teamAnsweredHtml('Ставка вашей команды уже принята');
    const ok = st === 'accepted' ? '<p class="sent-t is-ok">Ставка принята ✓</p>' : sentLine(st);
    return `${head(h, withCd)}${topic}<div class="sent"><div class="sent-big">${value}</div>${ok}<p class="mute">Ставка ${value} ${plural(value, 'очко', 'очка', 'очков')}. Изменить нельзя. Теперь ждите вопрос на экране</p></div>`;
  }

  // order (r5, battle 08.12: clear for 65+ and kids): the question as the head line (optional `hint`), tap in turn,
  // «Нажато N из M», then «Готово ✓»; optional `practice`
  function orderHtml(v, st, pick, key) {
    const items = Array.isArray(v.items) ? v.items : [];
    if (st === 'open' || st === 'retry') {
      if (draft.key !== key) draft = { key, seq: [] };
      const rows = items.map((it, k) => {
        const pos = draft.seq.indexOf(k);
        return `<button class="ord${pos >= 0 ? ' is-on' : ''}" data-act="ord" data-v="${k}"><span class="ord-n">${pos >= 0 ? pos + 1 : ''}</span><span class="ord-t">${esc(it)}</span></button>`;
      });
      const all = items.length > 0 && draft.seq.length === items.length;
      const q = typeof v.hint === 'string' && v.hint ? `<p class="wait-t" style="margin:2px 0;font-size:21px;line-height:1.25">${esc(v.hint)}</p>` : '';
      const step = all
        ? '<p class="sent-t is-ok" style="margin:0">Всё нажато — проверьте и нажмите «Готово»</p>'
        : `<p class="mute" style="margin:0">Нажмите ${draft.seq.length ? 'следующий' : '<b>первый</b>'} вариант. Нажато: ${draft.seq.length} из ${items.length}</p>`;
      return `${head(v.practice ? 'Тренировка · по порядку' : 'Расставьте по порядку')}${q}${retryNote(st)}${step}<div class="order">${rows.join('')}</div>
        <div class="row"><button class="btn btn-ghost" data-act="ord-reset"${draft.seq.length ? '' : ' disabled'}>Сбросить</button><button class="btn btn-gold" data-act="ord-done"${all ? '' : ' disabled'}>Готово ✓</button></div>`;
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

  // music-v2 «ЗНАЕМ!»: open = the button works; mine = this team's place in the press order (1 = first)
  function buzzHtml(v, st) {
    const mine = Number.isInteger(v.mine) ? v.mine : null;
    const top = `<p class="buzz-h">${v.practice ? 'Тренировка · не считается' : v.joker ? '🃏 Джокер · очки ×2' : 'Угадай мелодию'}</p>`;
    if (v.open && mine == null && (st === 'open' || st === 'retry')) {
      return `<div class="buzz">${top}${retryNote(st)}<button class="buzz-b" data-act="buzz" data-v="1" aria-label="Знаем">ЗНАЕМ!</button><p class="mute">${v.practice ? 'Нажмите — на экране будет видно, кто первый' : 'Узнали песню — жмите!'}</p></div>`;
    }
    if (mine != null || st === 'accepted' || st === 'sending') {
      const txt = v.text || (st === 'sending' ? 'Нажато! Отправляем…' : 'Нажато ✓ Смотрите на экран');
      return `<div class="buzz">${top}<div class="buzz-b is-done${mine === 1 ? ' is-first' : ''}">${mine ? esc(mine) : '✓'}</div><p class="sent-t is-ok">${esc(txt)}</p></div>`;
    }
    return `<div class="buzz">${top}<div class="buzz-b is-off">ЗНАЕМ!</div><p class="wait-t">${esc(v.text || 'Смотрите на экран')}</p></div>`;
  }

  // music-visual «Напой»: this team hums. The view has only the item id; the song is looked up in content/music2.json
  // (like the host remote does), so no title travels in the state every phone receives.
  const m2 = { state: 'idle', data: null, at: 0 };
  function m2Song(v) {
    if (m2.state === 'idle' || (m2.state === 'failed' && Date.now() - m2.at >= 7000)) {
      m2.state = 'loading';
      m2.at = Date.now();
      fetch(new URL('../../content/music2.json', import.meta.url), { cache: 'no-store' })
        .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
        .then((j) => { m2.state = 'done'; m2.data = j; render(); })
        .catch(() => { m2.state = 'failed'; m2.at = Date.now(); render(); });
    }
    const items = m2.data && Array.isArray(m2.data.items) ? m2.data.items : [];
    const byId = items.find((x) => x && x.id === v.id);
    if (byId) return byId;
    const byK = Number.isInteger(v.k) ? items[v.k] : null;
    return byK && byK.mode === 'hum' && !items.some((x) => x && x.id === v.id) ? byK : null;
  }
  function humHtml(v) {
    const it = m2Song(v);
    const top = head(v.go ? 'Напой · время пошло!' : 'Напой · ваша очередь', !!v.go);
    if (!it) {
      const t = m2.state === 'failed' ? 'Песня не загрузилась — ведущий покажет её на пульте' : 'Загружаем песню…';
      return `${top}<div class="wait">${m2.state === 'failed' ? '' : '<div class="spinner" aria-hidden="true"></div>'}<p class="wait-t">${esc(t)}</p></div>`;
    }
    return `${top}<div style="display:flex;flex-direction:column;align-items:center;gap:12px;text-align:center;padding:4px 0 8px">
<p style="margin:0;padding:8px 16px;border-radius:14px;background:#C62828;color:#fff;font-weight:800;font-size:20px">🤫 Не показывайте другим!</p>
<p class="mute" style="margin:0">Один игрок напевает эту песню — без слов</p>
<h1 style="margin:6px 0 0;font-size:clamp(30px,10vw,46px);line-height:1.08;font-weight:900;overflow-wrap:anywhere;text-wrap:balance">${esc(it.title || '')}</h1>
<p style="margin:0;font-size:clamp(20px,6vw,26px);font-weight:700;opacity:.9">${esc(it.artist || '')}</p>
<p class="mute" style="margin:6px 0 0">Мычать и «на-на-на» — можно. Слова и жесты — нельзя</p>
<p class="sent-t${v.go ? ' is-ok' : ''}" style="margin:6px 0 0">${v.go ? 'Напевайте! Своя команда угадывает — 30 секунд' : 'Готовы? Скажите ведущему — он запустит 30 секунд'}</p></div>`;
  }

  // music-v2 auction: sealed bid in seconds (0 = pass)
  function bidHtml(v, st, pick) {
    const opts = Array.isArray(v.options) && v.options.length ? v.options : [1, 2, 3, 5];
    if (st === 'open' || st === 'retry') {
      const btns = opts.map((n) => `<button class="btn btn-bet" data-act="bid" data-v="${esc(n)}">${esc(n)} с</button>`).join('');
      const pass = v.pass ? '<button class="btn btn-ghost btn-pass" data-act="bid" data-v="0">Пас</button>' : '';
      return `${head('Аукцион · тайная ставка')}<h1 class="topic">С какой секунды угадаете?</h1><p class="mute">Меньше всех — слушаете и отвечаете. За 1–2 с: +3, за 3–5 с: +2</p>${retryNote(st)}<div class="bets bets-2">${btns}</div>${pass}`;
    }
    if (st === 'closed') return closedHtml();
    const value = pick ? pick.value : v.mine;
    if (!Number.isInteger(value)) return head('Аукцион') + teamAnsweredHtml('Ставка вашей команды уже принята');
    const ok = st === 'accepted' ? '<p class="sent-t is-ok">Ставка принята ✓</p>' : sentLine(st);
    return `${head('Аукцион')}<div class="sent"><div class="sent-big">${value ? `${esc(value)} с` : 'Пас'}</div>${ok}<p class="mute">Изменить нельзя. Ставки откроются на экране</p></div>`;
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

  // Captain renames the team (setup / teams / lobby only; the host checks the same rules: 1–18 chars, no duplicate).
  function renameHtml(s) {
    const t = teamById(s, team);
    if (!t || !RENAME_SCREENS.has(s.screen)) {
      renaming = false;
      return '';
    }
    if (renamePending) {
      if (t.name === renamePending.name) renamePending = null;
      else if (Date.now() - renamePending.at > RENAME_WAIT_MS) {
        renamePending = null;
        renameErr = 'Название не поменялось. Возможно, такое уже есть — попробуйте другое';
        renaming = true;
      } else return '<p class="rename-wait mute">Меняем название…</p>';
    }
    if (!renaming) return '<button class="link rename-open" data-act="rename">✏️ Название команды</button>';
    return `<form class="rename" data-form="rename" autocomplete="off"><label class="mute" for="tn">Название команды (до ${TEAM_NAME_MAX} знаков)</label>
      <input id="tn" class="rename-in" type="text" maxlength="${TEAM_NAME_MAX}" value="${esc(t.name)}" enterkeyhint="done" spellcheck="false">
      <p class="note" id="tnErr"${renameErr ? '' : ' hidden'}>${esc(renameErr)}</p>
      <div class="row"><button type="button" class="btn btn-ghost" data-act="rename-cancel">Отмена</button><button class="btn btn-gold" type="submit">Сохранить</button></div></form>`;
  }

  function submitRename(f) {
    const s = getState();
    const t = s ? teamById(s, team) : null;
    const input = f.querySelector('#tn');
    if (!t || !input || !RENAME_SCREENS.has(s.screen)) {
      renaming = false;
      render();
      return;
    }
    const name = cleanTeamName(input.value);
    renameErr = '';
    if (!name) renameErr = `Название — от 1 до ${TEAM_NAME_MAX} знаков`;
    else if ((s.teams || []).some((x) => x.id !== t.id && String(x.name).toLowerCase() === name.toLowerCase())) renameErr = 'Такое название уже есть';
    if (renameErr) {
      const err = els.main.querySelector('#tnErr');
      if (err) {
        err.textContent = renameErr;
        err.hidden = false;
      }
      return;
    }
    input.blur();
    renaming = false;
    if (name !== t.name) {
      const tid = team;
      renamePending = { name, at: Date.now() };
      send({ team: tid, kind: 'rename', payload: { name } }, (st) => {
        const x = teamById(st, tid);
        return !x || x.name === name || !RENAME_SCREENS.has(st.screen);
      });
    }
    render();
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
    if (!v || typeof v.view !== 'string') return waitHtml(s.live ? 'Живой режим — отвечайте вслух' : WAIT_TEXT[s.screen] || 'Ждём ведущего') + renameHtml(s);
    if (v.view === 'wait') return waitHtml(v.text || 'Ждём ведущего');
    if (v.view === 'result') return resultHtml(s, v);
    if (v.view === 'hum') { cdKey = `hum:${v.qid}`; return humHtml(v); }
    if (!KIND[v.view]) return waitHtml('Смотрите на экран');
    const key = `${v.view}:${v.qid}`;
    cdKey = key;
    const st = statusOf(s, v, key);
    const pick = pickFor(key);
    if (v.view === 'choice') return choiceHtml(v, st, pick);
    if (v.view === 'bet') return betHtml(v, st, pick);
    if (v.view === 'order') return orderHtml(v, st, pick, key);
    if (v.view === 'buzz') return buzzHtml(v, st);
    if (v.view === 'bid') return bidHtml(v, st, pick);
    if (v.view === 'dial') return dialHtml(v, st, pick);
    return numberHtml(v, st, pick);
  }

  // ---- view 'dial' (r3w «Длина волны», 08.12): the captain drags the needle on a half-dial 0..100.
  // While dragging: kind 'number' {qid, value, live:true} at most every DIAL_LIVE_MS, no resend (the TV needle
  // follows); «Готово»: kind 'number' {qid, value} through answer() (resent until the view moves on).
  // The needle is painted from the DOM (paintDial), never from the HTML, so a drag survives every re-render.
  let dial = { key: '', value: null, touched: false, last: 0, sent: null, t: null };
  let dialDrag = false;

  function dialHtml(v, st, pick) {
    if (st === 'closed') return closedHtml();
    const ends = `<div class="dial-ends"><span class="dial-l">◀ ${esc(v.left || '')}</span><span class="dial-r">${esc(v.right || '')} ▶</span></div>`;
    if (st === 'open' || st === 'retry') {
      return `${head(v.practice ? 'Пробный ход · стрелка' : 'Ставьте стрелку')}${retryNote(st)}
        <div class="dial" data-dial>${DIAL_SVG}</div>${ends}
        <div class="dial-nudge"><button class="btn btn-sm" data-act="dial-step" data-v="-1" aria-label="Левее">◀</button><span class="dial-tip">Ведите пальцем по дуге — стрелка на экране тоже двигается</span><button class="btn btn-sm" data-act="dial-step" data-v="1" aria-label="Правее">▶</button></div>
        <button class="btn btn-gold btn-xl" data-act="dial-done">Готово ✓</button>`;
    }
    return `${head('Стрелка')}<div class="dial is-locked" data-dial>${DIAL_SVG}</div>${ends}<div class="sent">${sentLine(st)}<p class="mute">Стрелка зафиксирована${pick ? '' : ' ведущим'}. Смотрите на экран</p></div>`;
  }

  function paintDial(value) {
    const n = els.main.querySelector('[data-dial] .dial-n');
    const tr = `rotate(${((value - 50) * 1.8).toFixed(1)} 100 102)`;
    if (n && n.getAttribute('transform') !== tr) n.setAttribute('transform', tr);
  }

  // after every render: the local value (or the TV's, until this phone touched the dial; the pick once locked)
  function syncDial() {
    if (!els.main.querySelector('[data-dial]')) return;
    const v = viewOf(getState(), team);
    if (!v || v.view !== 'dial') return;
    const key = `dial:${v.qid}`;
    if (dial.key !== key) {
      clearTimeout(dial.t);
      dial = { key, value: null, touched: false, last: 0, sent: null, t: null };
    }
    if (!dial.touched && Number.isFinite(v.value)) dial.value = v.value;
    if (dial.value == null) dial.value = 50;
    const pick = pickFor(key);
    paintDial(pick && Number.isFinite(pick.value) ? pick.value : dial.value);
  }

  function dialLive(force) {
    const v = viewOf(getState(), team);
    if (!v || v.view !== 'dial' || `dial:${v.qid}` !== dial.key || dial.value == null) return;
    if (dial.sent === dial.value) return;
    const wait = DIAL_LIVE_MS - (Date.now() - dial.last);
    if (!force && wait > 0) {
      if (!dial.t) dial.t = setTimeout(() => { dial.t = null; dialLive(true); }, wait);
      return;
    }
    clearTimeout(dial.t);
    dial.t = null;
    dial.last = Date.now();
    dial.sent = dial.value;
    send({ team, kind: 'number', payload: { qid: v.qid, value: dial.value, live: true } });
  }

  function setDial(value, force) {
    const s = getState();
    const v = viewOf(s, team);
    if (!s || !v || v.view !== 'dial' || !validTeam(s)) return;
    const key = `dial:${v.qid}`;
    const st = statusOf(s, v, key);
    if (dial.key !== key || (st !== 'open' && st !== 'retry')) return;
    dial.value = Math.max(0, Math.min(100, Math.round(value)));
    dial.touched = true;
    paintDial(dial.value);
    dialLive(force);
  }

  // finger position -> value: angle around the hub (100, 102 in the 200×112 SVG); below the hub = nearest end
  function dialAt(x, y) {
    const svg = els.main.querySelector('[data-dial] svg');
    if (!svg) return null;
    const r = svg.getBoundingClientRect();
    if (!r.width) return null;
    const cx = r.left + r.width / 2;
    const cy = r.top + (r.height * 102) / 112;
    let a = Math.atan2(cy - y, x - cx);
    if (a < 0) a = x < cx ? Math.PI : 0;
    return 100 * (1 - a / Math.PI);
  }

  function onDialDown(e) {
    const box = e.target.closest('[data-dial]');
    if (!box || box.classList.contains('is-locked')) return;
    e.preventDefault();
    dialDrag = true;
    try {
      box.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    const val = dialAt(e.clientX, e.clientY);
    if (val != null) setDial(val, false);
  }
  function onDialMove(e) {
    if (!dialDrag) return;
    e.preventDefault();
    const val = dialAt(e.clientX, e.clientY);
    if (val != null) setDial(val, false);
  }
  function onDialUp() {
    if (!dialDrag) return;
    dialDrag = false;
    dialLive(true);
  }

  // Per new state: notice a question that was opened again (round reset / rehearsal:
  // same qid) so an old local pick is not shown, and keep deadlines in local ms from
  // msLeft (an over-estimate: latency only adds).
  function noteView(s) {
    const stamp = `${s && s.boot}:${s && s.seq}`; // a restarted host may reuse a seq under a newer boot
    if (!s || stamp === lastSeq) return;
    lastSeq = stamp;
    const v = viewOf(s, team);
    const key = v && (KIND[v.view] || v.view === 'hum') ? `${v.view}:${v.qid}` : null;   // hum: a countdown, no answer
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
    if (picking && team && !teamSwitchOpen(s)) picking = false; // a «Напой» turn started while the list was open
    noteView(s);
    const t = s ? teamById(s, team) : null;
    document.body.style.setProperty('--team', t && !picking ? safeColor(t.color) : '#F2C14E');
    put(els.barL, barHtml(s));
    cdKey = null;
    const tn = els.main.querySelector('#tn');
    const typed = tn ? tn.value : null; // the rename field is rebuilt only when the screen text changes: keep what was typed
    if (put(els.main, mainHtml(s, i)) && typed != null) {
      const n = els.main.querySelector('#tn');
      if (n) n.value = typed;
    }
    put(
      els.foot,
      s && validTeam(s) && !picking && teamSwitchOpen(s)
        ? `<button class="link" data-act="change">сменить команду</button><span class="room">комната ${esc(room)}</span>`
        : `<span class="room">комната ${esc(room)}</span>`,
    );
    fillCountdown();
    syncDial();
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
        if (teamSwitchOpen(s)) picking = true;
        break;
      case 'cancel-pick':
        picking = false;
        break;
      case 'rename':
        renaming = true;
        renameErr = '';
        break;
      case 'rename-cancel':
        renaming = false;
        renameErr = '';
        break;
      case 'choice':
      case 'bet':
      case 'buzz':
      case 'bid':
        answer(act, Number(b.getAttribute('data-v')));
        return;
      case 'ord': {
        const k = Number(b.getAttribute('data-v'));
        const pos = draft.seq.indexOf(k);
        if (pos >= 0) draft.seq = draft.seq.slice(0, pos); // tapping a numbered item takes it and the later ones back
        else draft.seq = draft.seq.concat([k]);
        break;
      }
      case 'dial-step':
        setDial((dial.value ?? 50) + Number(b.getAttribute('data-v')), true);
        return;
      case 'dial-done':
        if (dial.value == null) return;
        clearTimeout(dial.t);
        dial.t = null;
        answer('dial', dial.value);
        return;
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
    const rf = e.target.closest('[data-form="rename"]');
    if (rf) {
      e.preventDefault();
      submitRename(rf);
      return;
    }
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
  els.main.addEventListener('pointerdown', onDialDown);
  els.main.addEventListener('pointermove', onDialMove);
  els.main.addEventListener('pointerup', onDialUp);
  els.main.addEventListener('pointercancel', onDialUp);

  return { render, tick: render, hello, ping, onReopen };
}

// ---- view 'dial' (r3w): sent as kind 'number' (the host forwards it to the round); the half-dial SVG is static —
// the needle (.dial-n) is turned from the DOM. Hub at (100, 102), value 0 = left end, 100 = right end.
KIND.dial = 'number';
const DIAL_LIVE_MS = 150;
const DIAL_SVG = (() => {
  const p = (v, r) => {
    const a = Math.PI * (1 - v / 100);
    return [(100 + r * Math.cos(a)).toFixed(1), (102 - r * Math.sin(a)).toFixed(1)];
  };
  let ticks = '';
  for (let v = 0; v <= 100; v += 10) {
    const [x1, y1] = p(v, 74);
    const [x2, y2] = p(v, v % 50 ? 68 : 62);
    ticks += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"${v % 50 ? '' : ' class="big"'}/>`;
  }
  return `<svg viewBox="0 0 200 112" aria-hidden="true"><defs>
<radialGradient id="dial-face" cx="100" cy="102" r="94" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#1E2B5E"/><stop offset=".8" stop-color="#121A3A"/><stop offset="1" stop-color="#0C1230"/></radialGradient>
<linearGradient id="dial-band" x1="6" y1="0" x2="194" y2="0" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#3FC5F0"/><stop offset=".5" stop-color="#A48BFF"/><stop offset="1" stop-color="#FF6F7D"/></linearGradient></defs>
<path d="M2 102A98 98 0 0 1 198 102" class="dial-halo"/>
<path d="M22 102A78 78 0 0 1 178 102Z" fill="url(#dial-face)"/>
<g class="dial-ticks">${ticks}</g>
<path d="M6 102A94 94 0 0 1 194 102L178 102A78 78 0 0 0 22 102Z" fill="url(#dial-band)"/>
<g class="dial-n" transform="rotate(0 100 102)"><path d="M96.6 102L99.1 31Q100 27 100.9 31L103.4 102Z" class="dial-nd"/></g>
<circle cx="100" cy="102" r="9.5" class="dial-hub"/><circle cx="100" cy="102" r="3.2" fill="#0A0F1E"/>
<rect x="0" y="103.5" width="200" height="3" rx="1.5" class="dial-base"/></svg>`;
})();

// «сменить команду» is hidden while a «Напой» turn is on and its song is still secret (rules screen, hum, 30 s, steal):
// a phone switched to the humming team would show that team's song (final-fix2 9). After the reveal it is back.
export function teamSwitchOpen(s) {
  const hr = s && s.hostRemote;
  return !(s && s.roundId === 'r1' && hr && hr.view === 'music2' && hr.mode === 'hum' && ['card', 'hum', 'humGo', 'humSteal'].includes(hr.phase));
}
