/* ══════════════════════════════════════════════════════════════
   mobile-sheet · app.js — мобильное приложение (PWA), только чтение.
   Аккаунт = логин + пароль. Из них на телефоне вычисляется код
   аккаунта; сервер не хранит ни логин, ни пароль, ни сам код —
   только файл со списком персонажей под именем-хешем кода.
   ══════════════════════════════════════════════════════════════ */

import { deriveAccountCode, accountFileId } from "../shared/crypto.js";

const AUTO_REFRESH_MS = 30000;
const $app = document.getElementById("app");
const $modal = document.getElementById("sheet-modal");
const $toast = document.getElementById("toast");

/* ══ Хранилище ══════════════════════════════════════════════ */
const store = {
  get(k, d = null) { try { const v = localStorage.getItem("ms." + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("ms." + k, JSON.stringify(v)); } catch { /* приватный режим */ } },
  del(k) { try { localStorage.removeItem("ms." + k); } catch { /* */ } }
};

/* Адрес папки данных: ?data=… из ссылки модуля → сохранённый → по умолчанию рядом с Foundry */
(() => {
  const p = new URLSearchParams(location.search).get("data");
  if (p) store.set("base", p.endsWith("/") ? p : p + "/");
})();
const base = () => store.get("base") || new URL("../../../mobile-sheets/", location.href).href;

let session = store.get("session"); // { login, code }

/* ══ Утилиты ════════════════════════════════════════════════ */
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const sign = n => (n == null ? "—" : n >= 0 ? `+${n}` : `−${Math.abs(n)}`);
const plural = (n, one, few, many) => {
  const m10 = n % 10, m100 = n % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20) ? few : many;
};
function ago(ts) {
  if (!ts) return "";
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return "только что";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} ${plural(m, "минуту", "минуты", "минут")} назад`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} ${plural(h, "час", "часа", "часов")} назад`;
  const d = Math.round(h / 24);
  return `${d} ${plural(d, "день", "дня", "дней")} назад`;
}

function toast(text) {
  $toast.textContent = text;
  $toast.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => ($toast.hidden = true), 2400);
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast("Скопировано"); }
  catch {
    const ta = Object.assign(document.createElement("textarea"), { value: text });
    document.body.append(ta); ta.select();
    try { document.execCommand("copy"); toast("Скопировано"); } catch { toast("Не удалось скопировать"); }
    ta.remove();
  }
}

async function getJSON(url) {
  const r = await fetch(`${url}${url.includes("?") ? "&" : "?"}t=${Date.now()}`, { cache: "no-store" });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

const img = (src, cls = "", alt = "") =>
  src ? `<img class="${cls}" src="${esc(src)}" alt="${esc(alt)}" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:this.className+' noimg',textContent:(this.alt||'?')[0]}))">`
      : `<span class="${cls} noimg">${esc((alt || "?")[0])}</span>`;

/** Безопасный HTML описаний: только разметка текста, без скриптов и обработчиков */
function safeHtml(html, root) {
  if (!html) return "";
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, "text/html");
  const wrap = doc.body.firstElementChild;
  wrap.querySelectorAll("script,style,iframe,object,embed,link,meta,form,input,button,select,textarea,svg,video,audio").forEach(n => n.remove());
  for (const el of wrap.querySelectorAll("*")) {
    for (const at of [...el.attributes]) {
      const n = at.name.toLowerCase();
      if (n === "href" && /^https?:/i.test(at.value)) continue;
      if (n === "src" && el.tagName === "IMG") {
        try { el.src = new URL(at.value, root || location.href).href; } catch { el.remove(); }
        continue;
      }
      if (["alt", "colspan", "rowspan"].includes(n)) continue;
      el.removeAttribute(at.name);
    }
    if (el.tagName === "A") { el.target = "_blank"; el.rel = "noopener noreferrer"; }
  }
  return wrap.innerHTML;
}

/* ══ Маршрутизация ═════════════════════════════════════════ */
let refreshTimer = null;
function go(hash) { if (location.hash === hash) route(); else location.hash = hash; }
window.addEventListener("hashchange", route);
document.addEventListener("visibilitychange", () => { if (!document.hidden && current.refresh) current.refresh(true); });

const current = { refresh: null };
function route() {
  clearInterval(refreshTimer);
  current.refresh = null;
  closeModal();
  const h = location.hash.replace(/^#\/?/, "");
  if (!session) return viewAuth(h === "register" ? "register" : "login");
  if (h.startsWith("sheet/")) return viewSheet(h.slice(6));
  if (h === "settings") return viewSettings();
  return viewList();
}

/* ══ Вход / регистрация ═══════════════════════════════════ */
function viewAuth(mode) {
  const reg = mode === "register";
  $app.innerHTML = `
  <section class="auth">
    <div class="auth-mark">${logo()}</div>
    <h1>Лист персонажа</h1>
    <p class="muted">Твои персонажи из Foundry — в кармане, даже когда идёт другая кампания.</p>
    <div class="seg">
      <a href="#/login" class="${reg ? "" : "on"}">Вход</a>
      <a href="#/register" class="${reg ? "on" : ""}">Регистрация</a>
    </div>
    <form class="card form" autocomplete="on">
      <label>Логин<input name="login" required autocomplete="username" autocapitalize="none" spellcheck="false" minlength="2"></label>
      <label>Пароль<input name="password" type="password" required autocomplete="${reg ? "new-password" : "current-password"}" minlength="6"></label>
      ${reg ? `<label>Пароль ещё раз<input name="password2" type="password" required autocomplete="new-password" minlength="6"></label>
      <p class="note">Пароль нигде не хранится, и восстановить его нельзя. Тот же логин и пароль на другом устройстве откроют тот же аккаунт.</p>` : ""}
      <p class="err" hidden></p>
      <button class="btn primary" type="submit">${reg ? "Создать аккаунт" : "Войти"}</button>
    </form>
  </section>`;
  const form = $app.querySelector("form");
  const err = form.querySelector(".err");
  form.addEventListener("submit", async ev => {
    ev.preventDefault();
    const f = new FormData(form);
    const login = String(f.get("login")).trim();
    const password = String(f.get("password"));
    err.hidden = true;
    if (reg && password !== f.get("password2")) { err.textContent = "Пароли не совпадают"; err.hidden = false; return; }
    const btn = form.querySelector("button");
    btn.disabled = true; btn.textContent = "Считаю ключ…";
    await new Promise(r => setTimeout(r, 30)); // дать кнопке перерисоваться
    const code = deriveAccountCode(login, password);
    if (!reg) {
      // Вход: проверяем, есть ли такой аккаунт на сервере (появляется после первой привязки)
      let acc = null;
      try { acc = await getJSON(`${base()}accounts/${accountFileId(code)}.json`); } catch { /* сеть */ }
      if (!acc) {
        btn.disabled = false; btn.textContent = "Войти";
        err.innerHTML = "Аккаунт не найден. Если ты только зарегистрировался и ещё не привязал персонажа — это нормально: <a href='#' data-force>войти всё равно</a>.";
        err.hidden = false;
        err.querySelector("[data-force]").addEventListener("click", e => { e.preventDefault(); finish(); });
        return;
      }
    }
    finish();
    function finish() {
      session = { login, code };
      store.set("session", session);
      go("#/");
    }
  });
}

/* ══ Список персонажей ═════════════════════════════════════ */
async function viewList() {
  const cached = store.get("acc:" + session.code);
  const draw = (acc, sheets = {}, offline = false) => {
    const list = acc?.characters ?? [];
    $app.innerHTML = `
    <header class="bar">
      <h1>Мои персонажи</h1>
      <button class="icon-btn" data-act="settings" aria-label="Настройки">${icon("gear")}</button>
    </header>
    ${offline ? `<p class="banner">Нет связи с сервером — показан сохранённый список</p>` : ""}
    ${list.length ? `<ul class="chars">${list.map(c => charCard(c, sheets[c.token])).join("")}</ul>` : emptyState()}
    <button class="btn ghost wide" data-act="reload">${icon("refresh")} Обновить</button>`;
    $app.querySelector("[data-act=settings]").onclick = () => go("#/settings");
    $app.querySelector("[data-act=reload]").onclick = () => load(true);
    $app.querySelectorAll("[data-copy]").forEach(b => (b.onclick = () => copy(b.dataset.copy)));
  };

  async function load(manual = false) {
    try {
      const acc = (await getJSON(`${base()}accounts/${accountFileId(session.code)}.json`)) ?? { characters: [] };
      store.set("acc:" + session.code, acc);
      const sheets = {};
      await Promise.all(acc.characters.map(async c => {
        try { sheets[c.token] = (await getJSON(`${base()}sheets/${c.token}.json`)) ?? store.get("sheet:" + c.token); }
        catch { sheets[c.token] = store.get("sheet:" + c.token); }
      }));
      draw(acc, sheets);
      if (manual) toast("Обновлено");
    } catch {
      draw(cached ?? { characters: [] }, Object.fromEntries((cached?.characters ?? []).map(c => [c.token, store.get("sheet:" + c.token)])), true);
    }
  }

  if (cached) draw(cached, Object.fromEntries(cached.characters.map(c => [c.token, store.get("sheet:" + c.token)])));
  else $app.innerHTML = `<div class="loading">${icon("refresh")}<span>Загружаю…</span></div>`;
  current.refresh = () => load();
  load();
}

function charCard(c, sheet) {
  const a = sheet?.actor;
  const sub = a ? [a.race, a.classes.map(k => `${k.name} ${k.levels}`).join(" / ")].filter(Boolean).join(" · ") : "";
  const hp = a?.hp;
  const pct = hp?.max ? Math.max(0, Math.min(100, (hp.value / hp.max) * 100)) : 0;
  return `
  <li><a class="char card" href="#/sheet/${esc(c.token)}">
    ${img(a?.img ?? c.img, "portrait", c.name)}
    <div class="char-body">
      <strong>${esc(a?.name ?? c.name)}</strong>
      ${sub ? `<span class="muted small">${esc(sub)}</span>` : ""}
      ${sheet?.revoked ? `<span class="tag warn">Лист отозван</span>` : hp?.max ? `
        <div class="hpline"><div class="hpbar"><i style="width:${pct}%"></i></div><span class="small">${hp.value}/${hp.max}</span></div>` : ""}
      <span class="muted tiny">${esc(c.worldTitle ?? c.world)}${sheet?.updatedAt ? ` · ${ago(sheet.updatedAt)}` : ""}</span>
    </div>
    ${icon("chev")}
  </a></li>`;
}

function emptyState() {
  return `
  <div class="card empty">
    <h2>Персонажей пока нет</h2>
    <ol class="steps">
      <li>Открой своего персонажа в Foundry.</li>
      <li>В шапке листа нажми <b>${icon("phone")} Телефон</b>.</li>
      <li>Введи этот код и нажми «Привязать»:</li>
    </ol>
    <button class="code" data-copy="${esc(session.code)}">${esc(session.code)} ${icon("copy")}</button>
    <p class="muted small">Код зависит только от логина и пароля. Лист появится здесь после привязки — нужен онлайн ГМ.</p>
  </div>`;
}

/* ══ Настройки ═════════════════════════════════════════════ */
function viewSettings() {
  $app.innerHTML = `
  <header class="bar">
    <button class="icon-btn" data-act="back" aria-label="Назад">${icon("back")}</button>
    <h1>Аккаунт</h1><span></span>
  </header>
  <section class="card">
    <p class="muted small">Логин</p><p class="big">${esc(session.login)}</p>
    <p class="muted small">Код аккаунта — введи его в Foundry, чтобы привязать персонажа</p>
    <button class="code" data-copy="${esc(session.code)}">${esc(session.code)} ${icon("copy")}</button>
    <p class="note">Кто знает код, видит твои листы. Не публикуй его в общем чате.</p>
  </section>
  <section class="card">
    <h2>На главный экран</h2>
    <p class="small"><b>Android (Chrome):</b> меню ⋮ → «Добавить на главный экран».<br>
    <b>iPhone (Safari):</b> «Поделиться» → «На экран „Домой“».</p>
  </section>
  <details class="card">
    <summary>Для ГМа: адрес данных</summary>
    <p class="muted small">Обычно подставляется сам из ссылки модуля.</p>
    <input class="mono" value="${esc(base())}" data-base>
    <button class="btn ghost" data-act="savebase">Сохранить</button>
  </details>
  <button class="btn danger wide" data-act="logout">Выйти</button>`;
  $app.querySelector("[data-act=back]").onclick = () => go("#/");
  $app.querySelector("[data-copy]").onclick = e => copy(e.currentTarget.dataset.copy);
  $app.querySelector("[data-act=savebase]").onclick = () => {
    let v = $app.querySelector("[data-base]").value.trim();
    if (v && !v.endsWith("/")) v += "/";
    v ? store.set("base", v) : store.del("base");
    toast("Сохранено");
  };
  $app.querySelector("[data-act=logout]").onclick = () => {
    if (!confirm("Выйти из аккаунта на этом устройстве?")) return;
    store.del("session"); session = null; go("#/login");
  };
}

/* ══ Лист персонажа ════════════════════════════════════════ */
const TABS = [
  ["main", "Хар-ки"], ["combat", "Бой"], ["spells", "Магия"],
  ["items", "Снаряжение"], ["feats", "Умения"], ["bio", "О герое"]
];

function viewSheet(token) {
  let snap = store.get("sheet:" + token);
  let offline = false;
  let tab = store.get("tab") || "main";
  let onlyPrepared = store.get("onlyPrepared") ?? false;

  const draw = () => {
    if (!snap) { $app.innerHTML = `<div class="loading">${icon("refresh")}<span>Загружаю лист…</span></div>`; return; }
    if (snap.revoked) {
      $app.innerHTML = `${backBar("Лист отозван")}<div class="card empty"><p>Владелец отвязал этот лист или сменил ссылку. Попроси ГМа или игрока привязать его заново.</p></div>`;
      bindBack(); return;
    }
    const a = snap.actor;
    if (!TABS.some(t => t[0] === tab)) tab = "main";
    const visibleTabs = TABS.filter(([k]) => k !== "spells" || a.spells.length || a.slots.length);
    if (!visibleTabs.some(t => t[0] === tab)) tab = "main";
    const scrollY = window.scrollY;
    $app.innerHTML = `
    ${backBar(a.name, true)}
    ${offline ? `<p class="banner">Нет связи — показана сохранённая версия</p>` : ""}
    ${hero(snap)}
    <nav class="tabs" role="tablist">${visibleTabs.map(([k, l]) =>
      `<button role="tab" data-tab="${k}" class="${k === tab ? "on" : ""}" aria-selected="${k === tab}">${l}</button>`).join("")}</nav>
    <div class="tab-body">${renderTab(tab, a, snap)}</div>
    <p class="foot muted tiny">Мир «${esc(snap.world.title)}» · обновлено ${ago(snap.updatedAt)}</p>`;
    bindBack();
    $app.querySelector("[data-act=refresh]").onclick = () => load(true);
    $app.querySelectorAll("[data-tab]").forEach(b => (b.onclick = () => {
      tab = b.dataset.tab; store.set("tab", tab); draw();
      $app.querySelector(".tabs").scrollIntoView({ block: "start", behavior: "instant" });
    }));
    $app.querySelectorAll("[data-item]").forEach(el => (el.onclick = () => openItem(a, el.dataset.item, snap.root)));
    $app.querySelector("[data-act=prepared]")?.addEventListener("change", e => {
      onlyPrepared = e.target.checked; store.set("onlyPrepared", onlyPrepared); draw();
    });
    window.scrollTo(0, scrollY);
  };

  function renderTab(t, a, s) {
    switch (t) {
      case "main": return tabMain(a);
      case "combat": return tabCombat(a);
      case "spells": return tabSpells(a, onlyPrepared);
      case "items": return tabItems(a);
      case "feats": return tabFeats(a);
      case "bio": return tabBio(a, s.root);
    }
    return "";
  }

  async function load(manual = false) {
    try {
      const fresh = await getJSON(`${base()}sheets/${token}.json`);
      if (!fresh) throw new Error("404");
      const changed = !snap || fresh.updatedAt !== snap.updatedAt || fresh.revoked !== snap.revoked;
      snap = fresh; offline = false;
      store.set("sheet:" + token, snap);
      if (changed || manual) draw();
      if (manual) toast("Обновлено");
    } catch {
      if (!snap) { $app.innerHTML = `${backBar("Ошибка")}<div class="card empty"><p>Не удалось загрузить лист. Проверь интернет и попробуй ещё раз.</p></div>`; bindBack(); return; }
      if (!offline) { offline = true; draw(); }
    }
  }

  draw();
  load();
  current.refresh = () => load();
  refreshTimer = setInterval(() => { if (!document.hidden) load(); }, AUTO_REFRESH_MS);
}

function backBar(title, refresh = false) {
  return `<header class="bar">
    <button class="icon-btn" data-act="back" aria-label="Назад">${icon("back")}</button>
    <h1 class="ellipsis">${esc(title)}</h1>
    ${refresh ? `<button class="icon-btn" data-act="refresh" aria-label="Обновить">${icon("refresh")}</button>` : "<span></span>"}
  </header>`;
}
const bindBack = () => ($app.querySelector("[data-act=back]").onclick = () => go("#/"));

function hero(snap) {
  const a = snap.actor;
  const cls = a.classes.map(c => `${c.name}${c.subclass ? ` (${c.subclass})` : ""} ${c.levels}`).join(" / ");
  const hp = a.hp;
  const pct = hp.max ? Math.max(0, Math.min(100, (hp.value / hp.max) * 100)) : 0;
  const tpct = hp.max && hp.temp ? Math.min(100, (hp.temp / hp.max) * 100) : 0;
  const walk = a.speed[0];
  return `
  <section class="hero">
    ${img(a.img, "hero-img", a.name)}
    <div class="hero-txt">
      <p class="muted small">${esc([a.race, a.background].filter(Boolean).join(" · "))}</p>
      <p class="hero-cls">${esc(cls || a.type)}</p>
      ${a.level ? `<p class="muted small">${a.level} уровень${a.xp?.max ? ` · ${a.xp.value ?? 0}/${a.xp.max} опыта` : ""}</p>` : ""}
      ${a.conditions.length ? `<div class="chips">${a.conditions.map(c => `<span class="tag">${esc(c)}</span>`).join("")}</div>` : ""}
    </div>
  </section>
  <section class="hp card">
    <div class="hp-top">
      <span class="label">Хиты</span>
      <span class="hp-num"><b>${hp.value ?? "—"}</b><small>/${hp.max ?? "—"}</small>${hp.temp ? `<em>+${hp.temp} врем.</em>` : ""}</span>
    </div>
    <div class="hpbar big ${pct <= 25 ? "low" : pct <= 50 ? "mid" : ""}"><i style="width:${pct}%"></i>${tpct ? `<u style="width:${tpct}%"></u>` : ""}</div>
    ${hp.value === 0 ? deathSaves(a.death) : ""}
  </section>
  <section class="stats">
    ${stat("КД", a.ac ?? "—", "shield")}
    ${stat("Инициатива", sign(a.init))}
    ${stat("Скорость", walk ? `${walk.value}` : "—", "", walk?.units)}
    ${stat("Мастерство", sign(a.prof))}
  </section>`;
}
const stat = (label, val, cls = "", unit = "") =>
  `<div class="stat ${cls}"><b>${esc(val)}${unit ? `<small> ${esc(unit)}</small>` : ""}</b><span>${esc(label)}</span></div>`;

function deathSaves(d) {
  const pips = (n, cls) => Array.from({ length: 3 }, (_, i) => `<i class="pip ${i < n ? cls : ""}"></i>`).join("");
  return `<div class="death"><span>Спасброски от смерти</span>
    <span class="pips">${pips(d.success, "ok")}</span><span class="pips">${pips(d.failure, "bad")}</span></div>`;
}

/* ── вкладка: характеристики ── */
function tabMain(a) {
  const profMark = p => (p >= 2 ? "◆" : p >= 1 ? "●" : p > 0 ? "½" : "○");
  const passive = k => a.skills.find(s => s.key === k)?.passive;
  return `
  <div class="abil">
    ${a.abilities.map(x => `
      <div class="ab card">
        <span class="ab-name">${esc(x.label)}</span>
        <b class="ab-mod">${sign(x.mod)}</b>
        <span class="ab-val">${x.value ?? "—"}</span>
        <span class="ab-save ${x.saveProf ? "prof" : ""}" title="Спасбросок">спас ${sign(x.save)}</span>
      </div>`).join("")}
  </div>
  <div class="card passives">
    ${[["prc", "Пасс. восприятие"], ["ins", "Пасс. проницат."], ["inv", "Пасс. анализ"]]
      .map(([k, l]) => passive(k) != null ? `<div><b>${passive(k)}</b><span>${l}</span></div>` : "").join("")}
  </div>
  <h3 class="section">Навыки</h3>
  <ul class="list card skills">
    ${a.skills.map(s => `<li class="${s.prof ? "prof" : ""}">
      <span class="pm">${profMark(s.prof)}</span><span class="grow">${esc(s.label)} <small class="muted">${esc(s.ability)}</small></span><b>${sign(s.total)}</b></li>`).join("")}
  </ul>
  <p class="muted tiny legend">○ нет · ½ половина · ● владение · ◆ компетентность</p>`;
}

/* ── вкладка: бой ── */
function tabCombat(a) {
  const weapons = a.inventory.filter(i => i.type === "weapon").sort((x, y) => (y.equipped - x.equipped));
  const tr = a.traits;
  const defs = [["Сопротивления", tr.resist], ["Иммунитеты", tr.immune], ["Уязвимости", tr.vulnerable], ["Иммунитет к состояниям", tr.condImmune]]
    .filter(([, v]) => v?.length);
  return `
  ${weapons.length ? `<h3 class="section">Оружие</h3><ul class="list card">${weapons.map(w => row(w, [
      w.toHit && `<span class="pill">${esc(w.toHit)}</span>`, w.damage && `<span class="muted small">${esc(w.damage)}</span>`
    ], w.equipped ? "" : "dim")).join("")}</ul>` : ""}
  ${a.effects.length ? `<h3 class="section">Активные эффекты</h3><ul class="list card">${a.effects.map(e =>
      `<li>${img(e.img, "ico", e.name)}<span class="grow">${esc(e.name)}</span>${e.duration ? `<span class="muted small">${esc(e.duration)}</span>` : ""}</li>`).join("")}</ul>` : ""}
  <div class="card kv">
    ${a.exhaustion ? kv("Истощение", `${a.exhaustion} ур.`) : ""}
    ${kv("Вдохновение", a.inspiration ? "есть ✦" : "нет")}
    ${a.speed.length ? kv("Скорость", a.speed.map(s => s.value ? `${s.label} ${s.value} ${s.units}` : s.label).join(", ")) : ""}
    ${a.senses.length ? kv("Чувства", a.senses.join(", ")) : ""}
    ${a.classes.length ? kv("Кости хитов", a.classes.map(c => `${c.hitDiceLeft}/${c.levels} ${c.hitDie}`).join(", ")) : ""}
    ${defs.map(([l, v]) => kv(l, v.join(", "))).join("")}
  </div>`;
}

/* ── вкладка: магия ── */
function tabSpells(a, onlyPrepared) {
  const sc = a.spellcasting;
  const groups = new Map();
  for (const s of a.spells) {
    if (onlyPrepared && !s.prepared) continue;
    const key = s.level;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  }
  const slotOf = lvl => a.slots.filter(s => !s.pact && s.level === lvl);
  const pact = a.slots.filter(s => s.pact);
  return `
  ${sc ? `<section class="stats three">
    ${stat("Хар-ка", sc.ability)}${stat("СЛ спасброска", sc.dc ?? "—")}${stat("Атака", sign(sc.attack))}
  </section>` : ""}
  ${pact.map(p => slotLine(p)).join("")}
  <label class="switch"><input type="checkbox" data-act="prepared" ${onlyPrepared ? "checked" : ""}> Только подготовленные</label>
  ${[...groups.keys()].sort((x, y) => x - y).map(lvl => `
    <h3 class="section">${lvl === 0 ? "Заговоры" : `${lvl} круг`}</h3>
    ${slotOf(lvl).map(slotLine).join("")}
    <ul class="list card">${groups.get(lvl).map(s => row(s, [
      s.concentration && `<span class="badge" title="Концентрация">К</span>`,
      s.ritual && `<span class="badge" title="Ритуал">Р</span>`,
      s.mode && !["prepared", "always"].includes(s.mode) && s.modeLabel && `<span class="muted tiny">${esc(s.modeLabel)}</span>`,
      s.mode === "always" && `<span class="muted tiny">всегда</span>`
    ], s.prepared ? "" : "dim")).join("")}</ul>`).join("") || `<p class="muted center">Заклинаний нет</p>`}`;
}
function slotLine(s) {
  const pips = Array.from({ length: s.max }, (_, i) => `<i class="pip ${i < s.value ? "ok" : ""}"></i>`).join("");
  return `<div class="slots"><span class="small">${esc(s.label)}</span><span class="pips">${pips}</span><span class="small muted">${s.value}/${s.max}</span></div>`;
}

/* ── вкладка: снаряжение ── */
function tabItems(a) {
  const byId = new Map(a.inventory.map(i => [i.id, i]));
  const top = a.inventory.filter(i => !i.container || !byId.has(i.container));
  const inside = id => a.inventory.filter(i => i.container === id);
  const weight = a.inventory.reduce((t, i) => t + (i.weight ?? 0) * (i.qty ?? 1), 0);
  const groups = new Map();
  for (const i of top) {
    const g = i.type === "container" || i.type === "backpack" ? "Контейнеры" : i.typeLabel;
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(i);
  }
  const itemRow = (i, nested = false) => row(i, [
    i.attuned && `<span class="badge" title="Настроен">✦</span>`,
    i.equipped && `<span class="badge eq" title="Экипирован">Э</span>`,
    i.qty > 1 && `<span class="muted small">×${i.qty}</span>`
  ], nested ? "nested" : "");
  return `
  <div class="card coins">${a.currency.map(c => `<div><b>${c.value}</b><span>${esc(c.label)}</span></div>`).join("")}</div>
  ${weight ? `<p class="muted small right">Общий вес: ${Math.round(weight * 10) / 10}</p>` : ""}
  ${[...groups.entries()].map(([g, items]) => `
    <h3 class="section">${esc(g)}</h3>
    <ul class="list card">${items.map(i => itemRow(i) + inside(i.id).map(c => itemRow(c, true)).join("")).join("")}</ul>`).join("")
    || `<p class="muted center">Инвентарь пуст</p>`}`;
}

/* ── вкладка: умения ── */
function tabFeats(a) {
  const groups = new Map();
  for (const f of a.features) {
    const g = f.source || "Прочее";
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(f);
  }
  return [...groups.entries()].map(([g, list]) => `
    <h3 class="section">${esc(g)}</h3>
    <ul class="list card">${list.map(f => row(f, [f.activation && `<span class="muted tiny">${esc(f.activation)}</span>`])).join("")}</ul>`).join("")
    || `<p class="muted center">Умений нет</p>`;
}

/* ── вкладка: о персонаже ── */
function tabBio(a, root) {
  const b = a.bio, tr = a.traits;
  const pers = [["Черты характера", b.trait], ["Идеалы", b.ideal], ["Привязанности", b.bond], ["Слабости", b.flaw], ["Внешность", b.appearance]]
    .filter(([, v]) => v);
  return `
  <div class="card kv">
    ${a.race ? kv("Раса", a.race) : ""}${a.background ? kv("Предыстория", a.background) : ""}
    ${a.alignment ? kv("Мировоззрение", a.alignment) : ""}
    ${tr.languages.length ? kv("Языки", tr.languages.join(", ")) : ""}
    ${tr.armor.length ? kv("Доспехи", tr.armor.join(", ")) : ""}
    ${tr.weapons.length ? kv("Оружие", tr.weapons.join(", ")) : ""}
  </div>
  ${pers.map(([l, v]) => `<h3 class="section">${l}</h3><div class="card prose">${esc(v).replace(/\n/g, "<br>")}</div>`).join("")}
  ${b.biography ? `<h3 class="section">Биография</h3><div class="card prose">${safeHtml(b.biography, root)}</div>` : ""}`;
}

const kv = (k, v) => `<div class="kv-row"><span class="muted">${esc(k)}</span><span>${esc(v)}</span></div>`;

function row(it, extras = [], cls = "") {
  const ex = extras.filter(Boolean).join("");
  const uses = it.uses ? `<span class="uses">${it.uses.value}/${it.uses.max}</span>` : "";
  return `<li class="tap ${cls}" data-item="${esc(it.id)}">${img(it.img, "ico", it.name)}<span class="grow ellipsis">${esc(it.name)}</span>${ex}${uses}</li>`;
}

/* ══ Карточка предмета ═════════════════════════════════════ */
function openItem(a, id, root) {
  const it = [...a.inventory, ...a.features, ...a.spells].find(x => x.id === id);
  if (!it) return;
  const meta = [
    ["Тип", it.type === "spell" ? `${it.level ? `${it.level} круг` : "Заговор"}${it.school ? `, ${it.school}` : ""}` : it.typeLabel],
    ["Время", it.activation], ["Дистанция", it.range], ["Цель", it.target], ["Длительность", it.duration],
    ["Компоненты", it.components ? `${it.components}${it.materials ? ` (${it.materials})` : ""}` : ""],
    ["Атака", it.toHit], ["Урон", it.damage], ["Спасбросок", it.save],
    ["Заряды", it.uses ? `${it.uses.value}/${it.uses.max}${it.uses.per ? ` · ${it.uses.per}` : ""}` : ""],
    ["Количество", it.qty > 1 ? it.qty : ""], ["Вес", it.weight ? it.weight : ""], ["Редкость", it.rarity]
  ].filter(([, v]) => v !== "" && v != null);
  $modal.innerHTML = `
  <div class="modal-back" data-close></div>
  <article class="modal-card" role="dialog" aria-modal="true">
    <div class="grip"></div>
    <header>${img(it.img, "ico big", it.name)}<h2>${esc(it.name)}</h2>
      <button class="icon-btn" data-close aria-label="Закрыть">${icon("x")}</button></header>
    ${[it.concentration && "Концентрация", it.ritual && "Ритуал", it.equipped && "Экипирован", it.attuned && "Настроен"].filter(Boolean)
      .map(t => `<span class="tag">${t}</span>`).join(" ")}
    ${meta.length ? `<div class="kv">${meta.map(([k, v]) => kv(k, v)).join("")}</div>` : ""}
    <div class="prose">${safeHtml(it.desc, root) || `<p class="muted">Без описания</p>`}</div>
  </article>`;
  $modal.hidden = false;
  document.body.classList.add("locked");
  $modal.querySelectorAll("[data-close]").forEach(el => (el.onclick = closeModal));
}
function closeModal() {
  $modal.hidden = true; $modal.innerHTML = "";
  document.body.classList.remove("locked");
}
document.addEventListener("keydown", e => { if (e.key === "Escape") closeModal(); });

/* ══ Иконки ════════════════════════════════════════════════ */
function icon(name) {
  const p = {
    gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
    back: '<path d="M15 18l-6-6 6-6"/>',
    chev: '<path d="M9 18l6-6-6-6"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
    phone: '<rect x="6" y="2" width="12" height="20" rx="2"/><path d="M11 18h2"/>',
    x: '<path d="M18 6L6 18M6 6l12 12"/>'
  }[name] ?? "";
  return `<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
}
function logo() {
  return `<svg viewBox="0 0 64 64" aria-hidden="true"><polygon points="32,4 56,18 56,46 32,60 8,46 8,18" fill="none" stroke="currentColor" stroke-width="3"/>
  <polygon points="32,16 46,40 18,40" fill="none" stroke="currentColor" stroke-width="2.5"/><path d="M32 4v12M8 18l10 22M56 18L46 40M18 40L8 46M46 40l10 6M18 40l14 20 14-20" stroke="currentColor" stroke-width="1.5" opacity=".6"/></svg>`;
}

/* ══ Старт ═════════════════════════════════════════════════ */
if ("serviceWorker" in navigator && window.isSecureContext) {
  navigator.serviceWorker.register("sw.js").catch(e => console.warn("SW:", e));
}
route();
