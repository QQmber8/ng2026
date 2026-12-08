// Host shell screens (SHELL): start, setup, teams, lobby, scoreboard, round top bar.
// Each screen: mount(el, S) builds the DOM once when the screen opens; update(el, S) refreshes the
// live parts after every state change (never rebuilds inputs the host is typing in).
// S is the shell API from app.js (state, dispatch, net, toast, ...).
import { scores, roundContext } from '../core/state.js';
import { TEAM_PRESETS, suggestTeamCount, balanceTeams } from '../core/teams.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const color = (c) => (/^#[0-9a-fA-F]{3,8}$/.test(String(c)) ? c : '#888888');
export const GENS = [['old', 'Старшие'], ['adult', 'Взрослые'], ['young', 'Молодёжь'], ['kid', 'Дети']];
const GEN_SHORT = { old: 'старш.', adult: 'взросл.', young: 'молод.', kid: 'дети' };
const num = (n) => (n < 0 ? `−${-n}` : String(n)); // real minus sign, reads better on TV
export const KZ_TEST = 'Ә ә Ғ ғ Қ қ Ң ң Ө ө Ұ ұ Ү ү Һ һ І і — Жаңа жылыңызбен! Ёлка, «ёж», №1';

export function qrSvg(text) {
  const q = globalThis.qrcode;
  if (typeof q !== 'function') return '<div class="small" style="color:#000;line-height:1.2;padding:1em">QR не загрузился — код комнаты выше</div>';
  try {
    const qr = q(0, 'M');
    qr.addData(text);
    qr.make();
    return qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
  } catch (e) {
    console.error('[qr]', e);
    return '<div class="small">QR: ошибка</div>';
  }
}

export function connInfo(net) {
  if (!net || net.error) return { cls: 'bad', text: 'телефоны не на связи — живой режим (L)', short: 'нет связи' };
  if (!net.seen) return { cls: 'warn', text: `связь: подключение… 0/${net.total || 3}`, short: 'подключение…' };
  if (net.connected <= 0) return { cls: 'bad', text: 'телефоны не на связи — живой режим (L)', short: 'нет связи' };
  if (net.connected < net.total) return { cls: 'warn', text: `связь: ${net.connected}/${net.total}`, short: `${net.connected}/${net.total}` };
  return { cls: 'ok', text: `связь: ${net.connected}/${net.total}`, short: `${net.connected}/${net.total}` };
}
const connHtml = (net) => { const c = connInfo(net); return `<span class="conn ${c.cls}"><span class="dot ${c.cls}"></span>${esc(c.text)}</span>`; };

function timeText(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const t = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  return new Date().toDateString() === d.toDateString() ? t : `${d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })} ${t}`;
}

// Two-click confirm on a button: first click arms it (text changes), second click within 4 s runs fn.
export function armed(btn, text, fn) {
  if (btn.dataset.armed === '1') { btn.dataset.armed = ''; btn.textContent = btn.dataset.orig; btn.classList.remove('warn'); fn(); return; }
  btn.dataset.orig = btn.textContent;
  btn.dataset.armed = '1';
  btn.textContent = text;
  btn.classList.add('warn');
  setTimeout(() => { if (btn.dataset.armed === '1') { btn.dataset.armed = ''; btn.textContent = btn.dataset.orig; btn.classList.remove('warn'); } }, 4000);
}

// ---------------- start ----------------
export const start = {
  mount(el, S) {
    const b = S.boot;
    if (b.contentErrors.length && !b.ignoreErrors) {
      el.innerHTML = `<div class="scr start"><div class="kick">Ошибка загрузки</div><h1 style="font-size:calc(var(--u)*80)">Не загрузились файлы игры</h1>
        <div class="err">${b.contentErrors.map((e) => `<div>${esc(e)}</div>`).join('')}</div>
        <div class="mute small">Проверь интернет и обнови страницу. Без этих файлов их раунды будут пустыми.</div>
        <div class="row" style="justify-content:center"><button class="btn gold big" data-act="reload">Обновить страницу</button>
        <button class="btn big" data-act="ignore">Всё равно продолжить</button></div></div>`;
    } else {
      const s = b.saved;
      el.innerHTML = `<div class="scr start"><div class="kick">Новый год · 2026</div><h1>Семейная игра</h1>
        ${s ? `<div class="choices">
            <button class="btn gold big" data-act="continue">Продолжить игру (код ${esc(s.room)}${b.savedAt ? `, сохранено ${esc(timeText(b.savedAt))}` : ''}) <span class="k">Пробел</span></button>
            <button class="btn big" data-act="new">Новая игра <span class="k">N</span></button>
            <div class="small mute">${esc(savedSummary(s))}</div></div>`
          : `<div class="press">Нажми пробел</div>`}
        <div class="small mute">пробел включает звук и открывает игру</div></div>`;
    }
    el.onclick = (e) => {
      const a = e.target.closest('[data-act]');
      if (!a) return;
      const act = a.dataset.act;
      if (act === 'reload') location.reload();
      else if (act === 'ignore') { S.boot.ignoreErrors = true; S.remount(); }
      else if (act === 'continue') S.continueSaved();
      else if (act === 'new') armed(a, 'Точно новую? Нажми ещё раз (старая останется в сохранениях)', () => S.startNew());
    };
  },
  update() {},
};

function savedSummary(s) {
  const sc = scores(s);
  const teams = (s.teams || []).map((t) => `${t.name} ${sc[t.id] || 0}`).join(' · ');
  const where = { setup: 'настройка', teams: 'команды', lobby: 'лобби', round: 'раунд', scores: 'счёт', 'music-check': 'проверка музыки' }[s.screen] || s.screen;
  return [teams, `экран: ${where}`].filter(Boolean).join('  ·  ');
}

// ---------------- setup ----------------
export const setup = {
  mount(el, S) {
    const st = S.state;
    const u = S.urls();
    const c = S.contentInfo;
    el.innerHTML = `<div class="scr">
      <div class="row"><div><div class="kick">Шаг 1</div><h1>Настройка</h1></div><div class="grow"></div>
        <button class="btn gold big" data-act="teams">Дальше: команды →</button></div>
      <div class="setup-grid">
        <div class="qr-box">
          <div class="kick">Код комнаты</div><div class="code">${esc(st.room)}</div>
          <div class="row" style="align-items:flex-end;flex-wrap:nowrap">
            <div class="qr cap">${qrSvg(u.cap)}</div>
            <div class="stack" style="gap:calc(var(--u)*10);width:calc(var(--u)*260)">
              <div class="qr remote veil" data-remote title="нажми, чтобы показать">${qrSvg(u.host)}</div>
              <div class="tiny"><b>пульт ведущего — только для тебя</b><br><span class="mute">размыт: нажми, чтобы показать</span></div>
            </div>
          </div>
          <div class="tiny mute urlline">Капитаны: камера на большой QR · ${esc(u.cap)}</div>
        </div>
        <div class="stack">
          <div class="panel stack"><div class="row" data-conn>${connHtml(S.net)}</div><div class="brokers" data-brokers></div>
            <div class="row tiny">${c.map((x) => `<span class="${x.ok ? '' : 'mute'}">${esc(x.label)}: <b>${x.ok ? x.n : 'нет'}</b></span>`).join('<span class="mute">·</span>')}</div></div>
          <div class="panel stack"><div class="kick">Проверка шрифта</div><div class="fonttest">${esc(KZ_TEST)}</div></div>
          <div class="row">
            <button class="btn" data-act="music">Проверка музыки <span class="k">M</span></button>
            <button class="btn" data-act="export">Сохранить копию</button>
            <button class="btn" data-act="import">Загрузить</button>
            <input type="file" accept=".json,application/json" data-file hidden>
          </div>
        </div>
      </div></div>`;
    const file = el.querySelector('[data-file]');
    file.onchange = () => { const f = file.files && file.files[0]; file.value = ''; if (f) S.importCopy(f); };
    el.onclick = (e) => {
      const r = e.target.closest('[data-remote]');
      if (r) { r.classList.toggle('veil'); return; }
      const a = e.target.closest('[data-act]');
      if (!a) return;
      const act = a.dataset.act;
      if (act === 'teams') S.go('teams');
      else if (act === 'music') S.go('music-check');
      else if (act === 'export') S.exportCopy();
      else if (act === 'import') file.click();
    };
  },
  update(el, S) {
    const c = el.querySelector('[data-conn]');
    if (c) c.innerHTML = connHtml(S.net);
    const b = el.querySelector('[data-brokers]');
    if (b) b.innerHTML = (S.net.brokers || []).map((x) => `<span><span class="dot ${x.connected ? 'ok' : 'bad'}" style="animation:none"></span> ${esc(x.url.replace(/^wss:\/\//, '').replace(/[:/].*$/, ''))}</span>`).join('');
  },
};

// ---------------- teams ----------------
function linesOf(ta) {
  return ta.value.split('\n').map((x) => x.trim().slice(0, 40)).filter(Boolean);
}
function draftPeople(el) {
  const out = [];
  for (const [g] of GENS) {
    const ta = el.querySelector(`textarea[data-gen="${g}"]`);
    if (ta) for (const name of linesOf(ta)) out.push({ name, gen: g });
  }
  return out;
}
const samePeople = (a, b) => a.length === b.length && a.every((p, i) => p.name === b[i].name && p.gen === b[i].gen);

export const teams = {
  mount(el, S) {
    const st = S.state;
    const by = { old: [], adult: [], young: [], kid: [] };
    for (const p of st.people) (by[p.gen] || by.adult).push(p.name);
    el.innerHTML = `<div class="scr">
      <div class="row"><div><div class="kick">Шаг 2</div><h1>Команды</h1></div><div class="grow"></div>
        <button class="btn" data-act="demo">Демо-команды</button>
        <button class="btn gold big" data-act="lobby">Готово — в лобби →</button></div>
      <div class="teams-grid">
        <div class="stack">
          <div class="tiny mute">По одному имени в строке. Имена остаются только на этом ноутбуке.</div>
          <div class="gens grow">${GENS.map(([g, l]) => `<label>${l}<textarea data-gen="${g}" spellcheck="false" placeholder="одно имя в строке">${esc(by[g].join('\n'))}</textarea></label>`).join('')}</div>
          <div class="row small"><span>Людей: <b data-n>0</b></span>
            <span class="stepper">Команд: <button class="btn" data-act="tc-">−</button><b data-tc>3</b><button class="btn" data-act="tc+">+</button></span></div>
          <div class="row"><button class="btn gold" data-act="deal">Разложить</button><span class="hint" data-hint></span></div>
        </div>
        <div class="stack"><div class="tiny mute" data-movehint>Перенести: перетащи человека или нажми на него, потом на другую команду.</div><div class="cols grow" data-cols></div></div>
      </div></div>`;
    const m = el.__m = { tc: st.teams.length || null, sel: null, sig: null };
    const cols = el.querySelector('[data-cols]');

    const deal = (btn) => {
      const people = draftPeople(el);
      if (people.length < 2) { S.toast('Нужно хотя бы 2 человека', true); return; }
      const n = Math.max(2, Math.min(4, m.tc || suggestTeamCount(people.length)));
      const run = () => {
        const old = S.state.teams;
        const groups = balanceTeams(people, n, Date.now());
        const list = groups.map((members, i) => ({
          id: `t${i + 1}`, name: (old[i] && old[i].id === `t${i + 1}` && old[i].name) || TEAM_PRESETS[i].name, color: TEAM_PRESETS[i].color, members,
        }));
        m.sel = null;
        S.dispatch({ type: 'people/set', people });
        S.dispatch({ type: 'teams/set', teams: list });
      };
      if (S.state.scoreLog.length) armed(btn, 'Очки уже есть — нажми ещё раз, чтобы переложить', run);
      else run();
    };
    const move = (pi, ti) => {
      const list = S.state.teams.map((t) => ({ ...t, members: t.members.filter((x) => x !== pi) }));
      if (!list[ti]) return;
      list[ti].members.push(pi);
      m.sel = null;
      S.dispatch({ type: 'teams/set', teams: list });
    };

    el.onclick = (e) => {
      const a = e.target.closest('[data-act]');
      if (a) {
        const act = a.dataset.act;
        if (act === 'lobby') {
          if (!S.state.teams.length) { S.toast('Сначала разложи людей по командам', true); return; }
          S.go('lobby');
        } else if (act === 'deal') deal(a);
        else if (act === 'tc-' || act === 'tc+') {
          const n = draftPeople(el).length;
          m.tc = Math.max(2, Math.min(4, (m.tc || suggestTeamCount(n)) + (act === 'tc+' ? 1 : -1)));
          teams.update(el, S);
        } else if (act === 'demo') {
          const per = { old: [], adult: [], young: [], kid: [] };
          for (let i = 0; i < 12; i++) per[GENS[i % 4][0]].push(`Игрок ${i + 1}`);
          for (const [g] of GENS) el.querySelector(`textarea[data-gen="${g}"]`).value = per[g].join('\n');
          m.tc = 3;
          deal(el.querySelector('[data-act="deal"]'));
        }
        return;
      }
      const mem = e.target.closest('.mem');
      if (mem) { const pi = Number(mem.dataset.p); m.sel = m.sel === pi ? null : pi; m.sig = null; teams.update(el, S); return; }
      const col = e.target.closest('.col');
      if (col && m.sel != null && !e.target.closest('input')) move(m.sel, Number(col.dataset.team));
    };
    el.oninput = (e) => { if (e.target.matches('textarea')) teams.update(el, S); };
    el.onchange = (e) => {
      const inp = e.target.closest('.tname');
      if (!inp) return;
      const ti = Number(inp.dataset.tname);
      const name = inp.value.trim().slice(0, 24) || (TEAM_PRESETS[ti] && TEAM_PRESETS[ti].name) || `Команда ${ti + 1}`;
      S.dispatch({ type: 'teams/set', teams: S.state.teams.map((t, i) => (i === ti ? { ...t, name } : t)) });
    };
    cols.addEventListener('dragstart', (e) => { const mem = e.target.closest('.mem'); if (mem) e.dataTransfer.setData('text/plain', mem.dataset.p); });
    cols.addEventListener('dragover', (e) => { const col = e.target.closest('.col'); if (col) { e.preventDefault(); col.classList.add('drop'); } });
    cols.addEventListener('dragleave', (e) => { const col = e.target.closest('.col'); if (col) col.classList.remove('drop'); });
    cols.addEventListener('drop', (e) => {
      const col = e.target.closest('.col');
      if (!col) return;
      e.preventDefault();
      col.classList.remove('drop');
      const pi = Number(e.dataTransfer.getData('text/plain'));
      if (Number.isInteger(pi)) move(pi, Number(col.dataset.team));
    });
  },
  update(el, S) {
    const m = el.__m;
    const st = S.state;
    const draft = draftPeople(el);
    const n = draft.length;
    el.querySelector('[data-n]').textContent = String(n);
    el.querySelector('[data-tc]').textContent = String(m.tc || suggestTeamCount(n));
    const changed = st.teams.length && !samePeople(draft, st.people);
    el.querySelector('[data-hint]').textContent = changed ? 'Список изменился — нажми «Разложить»' : '';
    const dealBtn = el.querySelector('[data-act="deal"]');
    if (dealBtn.dataset.armed !== '1') dealBtn.textContent = st.teams.length && !changed ? 'Ещё раз' : 'Разложить';
    const cols = el.querySelector('[data-cols]');
    const sig = JSON.stringify([st.teams, st.people, m.sel]);
    if (sig === m.sig || (document.activeElement && document.activeElement.classList.contains('tname') && cols.contains(document.activeElement))) return;
    m.sig = sig;
    cols.innerHTML = st.teams.map((t, ti) => `<div class="col${m.sel != null && !t.members.includes(m.sel) ? ' target' : ''}" data-team="${ti}" style="--c:${color(t.color)}">
        <input class="tname" data-tname="${ti}" value="${esc(t.name)}" maxlength="24" spellcheck="false">
        <div class="small mute">${t.members.length} чел. · ${GENS.map(([g]) => t.members.filter((pi) => st.people[pi] && st.people[pi].gen === g).length).join(' / ')}</div>
        <div class="members">${t.members.map((pi) => { const p = st.people[pi]; return p ? `<div class="mem${m.sel === pi ? ' sel' : ''}" draggable="true" data-p="${pi}"><span>${esc(p.name)}</span><span class="g">${GEN_SHORT[p.gen] || ''}</span></div>` : ''; }).join('')}</div>
      </div>`).join('') || '<div class="panel mute">Команд пока нет: впиши имена и нажми «Разложить» (или «Демо-команды»).</div>';
  },
};

// ---------------- lobby ----------------
// A captain phone that pings (kind 'ping' every ~10 s, `beat:true` in devices) and was not heard for
// CAP_LOST_MS counts as lost. A device that never pinged (older phone page) stays "on line" as before.
const CAP_LOST_MS = 20000;
function captains(st, teamId, now) {
  let on = 0;
  let lost = 0;
  for (const d of Object.values(st.devices || {})) {
    if (!d || d.role !== 'cap' || d.team !== teamId) continue;
    if (d.beat && now - (Number(d.lastSeen) || 0) > CAP_LOST_MS) lost++;
    else on++;
  }
  return { on, lost };
}
function capHtml(c) {
  if (c.on) return `<span class="dot ok"></span>капитан на связи${c.on > 1 ? ` (телефонов: ${c.on})` : ''}`;
  if (c.lost) return '<span class="dot"></span><span class="mute">нет связи с капитаном</span>';
  return '<span class="dot"></span><span class="mute">ждём капитана</span>';
}
const hasProgress = (st) => st.scoreLog.length > 0 || Object.keys(st.rounds || {}).length > 0;
function roundStatus(S, id) {
  const st = S.state;
  const r = S.rounds[id];
  const rs = st.rounds[id];
  if (!r) return { cls: 'broken', text: 'не загрузился' };
  if (rs === undefined) return { cls: '', text: 'не начат' };
  let done = false;
  try { done = typeof r.done === 'function' && r.done(rs); } catch { done = false; }
  // no point count here: the number of score entries is not the number of points (r4 gave 3 entries = 6 points)
  if (done) return { cls: 'done', text: '✓ сыгран', started: true };
  return { cls: 'live', text: st.roundId === id ? 'идёт — продолжить' : 'начат — продолжить', started: true };
}

export const lobby = {
  mount(el, S) {
    const u = S.urls();
    el.innerHTML = `<div class="scr">
      <div class="lobby-top"><div><div class="kick">Код комнаты <b style="color:var(--ink);letter-spacing:.1em">${esc(S.state.room)}</b></div><h1>Лобби</h1></div>
        <button class="btn again" data-act="restart" hidden>Заново с этими командами</button>
        <div class="row" data-conn></div></div>
      <div class="lobby-grid">
        <div class="cols" data-cols></div>
        <div class="qr-box" style="align-items:center"><div class="qr mid">${qrSvg(u.cap)}</div><div class="small mute" style="text-align:center">Капитаны:<br>камера на QR</div></div>
      </div>
      <div class="rounds" data-rounds></div>
      <div class="row">
        <button class="btn" data-act="live"></button>
        <button class="btn" data-act="scores">Счёт <span class="k">S</span></button>
        <button class="btn" data-act="teams">Команды</button>
        <button class="btn" data-act="setup">Настройка</button>
        <button class="btn" data-act="music">Музыка <span class="k">M</span></button>
      </div></div>`;
    const m = el.__m = { sigC: null, sigR: null };
    // the captain status goes grey with time, not only on a state change: refresh while this screen is open
    const timer = setInterval(() => {
      if (!el.isConnected || !S.state) { clearInterval(timer); return; }
      try { lobby.update(el, S); } catch (e) { console.error('[lobby]', e); }
    }, 2000);
    el.onclick = (e) => {
      const reset = e.target.closest('[data-reset]');
      if (reset) {
        e.stopPropagation();
        armed(reset, 'точно? ещё раз', () => S.dispatch({ type: 'round/reset', id: reset.dataset.reset }));
        return;
      }
      const card = e.target.closest('[data-round]');
      if (card) {
        const id = card.dataset.round;
        if (!S.rounds[id]) { S.toast('Этот раунд не загрузился', true); return; }
        if (!S.state.teams.length) { S.toast('Сначала команды', true); return; }
        S.dispatch({ type: 'round/start', id });
        return;
      }
      const a = e.target.closest('[data-act]');
      if (!a) return;
      const act = a.dataset.act;
      if (act === 'restart') { armed(a, 'Точно? Очки и раунды обнулятся', () => S.dispatch({ type: 'game/restart-keep-teams' })); return; }
      if (act === 'live') S.dispatch({ type: 'live/toggle' });
      else if (act === 'scores') S.go('scores');
      else if (act === 'teams' || act === 'setup') S.go(act);
      else if (act === 'music') S.go('music-check');
      m.sigR = null;
    };
  },
  update(el, S) {
    const m = el.__m;
    const st = S.state;
    el.querySelector('[data-conn]').innerHTML = `${st.live ? '<span class="pill live">ЖИВОЙ РЕЖИМ</span>' : ''}${connHtml(S.net)}`;
    el.querySelector('[data-act="live"]').innerHTML = `Живой режим: <b>${st.live ? 'вкл' : 'выкл'}</b> <span class="k">L</span>`;
    const restart = el.querySelector('[data-act="restart"]');
    if (restart) restart.hidden = !hasProgress(st) && restart.dataset.armed !== '1';
    const sc = scores(st);
    const now = Date.now();
    const caps = st.teams.map((t) => captains(st, t.id, now));
    const sigC = JSON.stringify([st.teams, st.people, caps, sc]);
    if (sigC !== m.sigC) {
      m.sigC = sigC;
      el.querySelector('[data-cols]').innerHTML = st.teams.map((t, ti) => {
        const names = t.members.map((pi) => st.people[pi] && st.people[pi].name).filter(Boolean);
        return `<div class="lcol" style="--c:${color(t.color)}"><div class="row" style="justify-content:space-between"><h2>${esc(t.name)}</h2><b style="font-size:calc(var(--u)*56)">${sc[t.id] || 0}</b></div>
          <div class="cap">${capHtml(caps[ti])}</div>
          <div class="names">${esc(names.join(', '))}</div></div>`;
      }).join('') || '<div class="panel mute">Команд нет — нажми «Команды».</div>';
    }
    // round 3 has two candidates (owner picks one or none): both shown as «Раунд 3 А / Б»
    const ids = ['r1', 'r2', 'r3c', 'r3t', 'r3k', 'r4', 'r5'];
    const LABEL = { r1: 'Раунд 1', r2: 'Раунд 2', r3c: 'Раунд 3 А', r3t: 'Раунд 3 Б', r3k: 'Раунд 3 В', r4: 'Раунд 4', r5: 'Раунд 5' };
    const sigR = JSON.stringify([ids.map((id) => roundStatus(S, id)), st.roundId]);
    if (sigR !== m.sigR) {
      m.sigR = sigR;
      const box = el.querySelector('[data-rounds]');
      box.style.gridTemplateColumns = `repeat(${ids.length}, 1fr)`;
      box.classList.toggle('many', ids.length > 4);
      box.innerHTML = ids.map((id, k) => {
        const r = S.rounds[id];
        const fail = S.roundErrors.find((x) => x.id === id);
        const title = r ? r.title : (fail ? fail.title : id);
        const s = roundStatus(S, id);
        return `<div class="rcard ${s.cls}" role="button" tabindex="-1" data-round="${id}"><span class="n">${LABEL[id] || `Раунд ${id.slice(1)}`}</span><span class="t">${esc(title)}</span><span class="st">${esc(s.text)}</span>
          ${s.started ? `<button class="btn reset" data-reset="${id}">заново</button>` : ''}</div>`;
      }).join('');
    }
  },
};

// ---------------- key hints (bottom strip of the round screen) ----------------
// Round keys: a round may export `keyHints` (string[] or (rs, ctx) => string[], items 'X — выбыл');
// otherwise this fallback map. Shell keys follow; a key the round already names is not repeated.
const ROUND_HINTS = {
  r1: () => ['Пробел — дальше', '1–4 — очко команде', 'R — ещё раз', 'X — запасная запись / песня'],
  r2: (rs, c) => ['Пробел — дальше', ...(c.live ? ['1–4 — очко команде'] : []), 'X — запасная запись / вопрос'],
  r3c: () => ['Пробел — дальше', 'Enter — угадали', 'X — пропуск', 'Z — отменить «угадали»'],
  r3t: () => ['Пробел — дальше', '1–4 — звёзды'],
  r3k: () => ['Пробел — дальше / открыть ответ', '1–4 — команда угадала'],
  r4: () => ['Пробел — дальше', 'X — выбыл', 'Z — вернуть'],
  r5: (rs, c) => ['Пробел — дальше', ...(c.live ? ['1–4 — очко команде'] : [])],
};
const MUSIC_ROUNDS = new Set(['r1', 'r2']); // P / R only where music plays
const KH_STORE = 'ng26.keyhints';
let khBound = false;
function bindKeyHints() {
  if (khBound) return;
  khBound = true;
  try { if (localStorage.getItem(KH_STORE) === 'off') document.body.classList.add('kh-off'); } catch { /* ignore */ }
  // H (Р on the Russian layout: same physical key) hides / shows the strip; only on the round screen
  document.addEventListener('keydown', (e) => {
    if (e.code !== 'KeyH' || e.ctrlKey || e.altKey || e.metaKey || e.repeat) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || ''))) return;
    if (!document.body.classList.contains('is-round')) return;
    const off = document.body.classList.toggle('kh-off');
    try { localStorage.setItem(KH_STORE, off ? 'off' : 'on'); } catch { /* ignore */ }
    window.dispatchEvent(new Event('resize')); // the stage got taller / shorter
  });
}
export function keyHints(S) {
  const st = S.state;
  const id = st.roundId;
  const r = S.rounds[id];
  const rs = st.rounds ? st.rounds[id] : undefined;
  const c = roundContext(st, { now: Date.now() });
  let own = null;
  try {
    const k = r && r.keyHints;
    own = typeof k === 'function' ? k(rs, c) : k;
  } catch (e) { console.error('[keyHints]', e); }
  if (!Array.isArray(own)) own = ROUND_HINTS[id] ? ROUND_HINTS[id](rs, c) : ['Пробел — дальше'];
  const shell = [...(MUSIC_ROUNDS.has(id) ? ['P — пауза', 'R — повтор'] : []), 'S — счёт', 'Esc — лобби', 'H — скрыть'];
  const keyOf = (h) => String(h).split(' — ')[0].trim();
  const named = new Set(own.map(keyOf));
  return own.concat(shell.filter((h) => !named.has(keyOf(h)))).filter((h) => typeof h === 'string' && h);
}
function renderKeyHints(topEl, S) {
  bindKeyHints();
  const game = topEl.parentElement;
  if (!game) return;
  let kh = game.querySelector(':scope > .keyhints');
  if (!kh) {
    kh = document.createElement('footer');
    kh.className = 'keyhints';
    kh.setAttribute('aria-hidden', 'true');
    game.appendChild(kh);
  }
  const items = keyHints(S);
  const sig = JSON.stringify(items);
  if (kh.__sig === sig) return;
  kh.__sig = sig;
  kh.innerHTML = items.map((h) => {
    const i = h.indexOf(' — ');
    return i > 0 ? `<span><b>${esc(h.slice(0, i))}</b> ${esc(h.slice(i + 3))}</span>` : `<span>${esc(h)}</span>`;
  }).join('<i>·</i>');
}

// ---------------- round top bar ----------------
export function renderTopbar(el, S) {
  try { renderKeyHints(el, S); } catch (e) { console.error('[keyhints]', e); }
  const st = S.state;
  const r = S.rounds[st.roundId];
  const sc = scores(st);
  const prev = el.__sc || {};
  // r5 final standings are revealed from the last place up: hide the totals in the bar until the winner is shown
  const rs = st.rounds ? st.rounds[st.roundId] : null;
  const hideSc = st.roundId === 'r5' && st.screen === 'round' && !!rs && rs.phase === 'final' && (rs.shown || 0) < st.teams.length;
  const sig = JSON.stringify([st.roundId, st.teams.map((t) => [t.id, t.name, t.color]), sc, st.live, connInfo(S.net), hideSc]);
  if (el.__sig === sig) return;
  el.__sig = sig;
  el.__sc = sc;
  const c = connInfo(S.net);
  el.innerHTML = `<span class="ttl">${esc(r ? r.title : '')}</span>
    <div class="chips"${hideSc ? ' style="visibility:hidden"' : ''}>${st.teams.map((t) => `<span class="chip${prev[t.id] !== undefined && prev[t.id] !== sc[t.id] ? ' bump' : ''}" style="--c:${color(t.color)}"><i></i><span class="nm">${esc(t.name)}</span><span class="pt" data-v="${sc[t.id] || 0}">${num(sc[t.id] || 0)}</span></span>`).join('')}</div>
    ${st.live ? '<span class="pill live" title="живой режим: ответы ставит ведущий">ЖИВОЙ</span>' : ''}
    <span class="conn ${c.cls}" title="${esc(c.text)}"><span class="dot ${c.cls}"></span>${esc(c.cls === 'bad' ? (st.live ? 'нет связи' : 'телефоны не на связи (L)') : c.short)}</span>`;
}

// ---------------- scoreboard ----------------
export function renderBoard(el, S) {
  const st = S.state;
  const sc = scores(st);
  const rows = st.teams.map((t) => ({ t, s: sc[t.id] || 0 })).sort((a, b) => b.s - a.s);
  const sig = JSON.stringify(rows.map((x) => [x.t.id, x.t.name, x.t.color, x.s]));
  if (el.__sig === sig) return;
  const first = !el.__sig;
  el.__sig = sig;
  // bar length relative to the range, so negative totals (r5 bets) still show who leads
  const lo = Math.min(0, ...rows.map((x) => x.s));
  const hi = Math.max(1, ...rows.map((x) => x.s));
  const width = (v) => Math.max(4, (100 * (v - lo)) / (hi - lo));
  const top = rows.length ? rows[0].s : 0;
  let place = 0;
  let last = null;
  el.innerHTML = `<div class="board"><div class="kick" style="text-align:center">Новый год · 2026</div><h1>Счёт</h1><div class="bars">${rows.map((x, i) => {
    if (x.s !== last) { place = i + 1; last = x.s; }
    return `<div class="brow${x.s === top && top > 0 ? ' first' : ''}" style="--c:${color(x.t.color)};animation-delay:${first ? i * 0.12 : 0}s">
      <span class="pl">${place}</span><span class="nm">${esc(x.t.name)}</span><span class="track"><span class="fill" data-w="${width(x.s).toFixed(1)}"></span></span><span class="sc" data-v="${x.s}">${first ? 0 : num(x.s)}</span></div>`;
  }).join('') || '<div class="mute" style="text-align:center">Команд пока нет</div>'}</div>
    <div class="foot">Esc или S — назад</div></div>`;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    el.querySelectorAll('.fill').forEach((f) => { f.style.width = `${f.dataset.w}%`; });
  }));
  if (first) {
    const t0 = performance.now();
    const nums = [...el.querySelectorAll('.sc')];
    const stepFn = (t) => {
      const k = Math.min(1, (t - t0) / 1100);
      const e = 1 - (1 - k) ** 3;
      for (const n of nums) n.textContent = num(Math.round(Number(n.dataset.v) * e));
      if (k < 1 && el.isConnected) requestAnimationFrame(stepFn);
    };
    requestAnimationFrame(stepFn);
  }
}
