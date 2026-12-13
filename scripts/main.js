/* ══════════════════════════════════════════════════════════════
   mobile-sheet · main.js  (Foundry VTT v14, dnd5e 6.1.x)
   ──────────────────────────────────────────────────────────────
   Как это работает без своего сервера:
   • Клиент активного ГМа сохраняет снимок листа JSON-файлом в
     папку данных Foundry:  <Data>/mobile-sheets/sheets/<token>.json
   • Аккаунт — файл <Data>/mobile-sheets/accounts/<hash кода>.json
     со списком привязанных листов (из любых миров).
   • Приложение (modules/mobile-sheet/app/) — статика, её отдаёт
     сам Foundry; оно только читает эти файлы. Поэтому лист виден,
     даже если сейчас запущен другой мир.
   Все записи делает ГМ: у игроков нет права загрузки файлов.
   ══════════════════════════════════════════════════════════════ */

import { buildSnapshot, absUrl } from "./snapshot.js";
import { accountFileId, normalizeCode, randomToken, sha256Hex } from "../shared/crypto.js";

const MODULE = "mobile-sheet";
const SOCKET = `module.${MODULE}`;
const CFG = {
  DEBOUNCE_MS: 2500,          // пауза после последнего изменения перед выгрузкой
  READY_SYNC_GAP_MS: 400,     // интервал между выгрузками при старте мира
  REQUEST_TIMEOUT_MS: 20000,  // ожидание ответа ГМа
  DEBUG: false
};

const log = (...a) => CFG.DEBUG && console.log(`${MODULE} |`, ...a);
const warn = (...a) => console.warn(`${MODULE} |`, ...a);
const FP = () => foundry.applications?.apps?.FilePicker?.implementation ?? foundry.applications.apps.FilePicker;
const isForge = () => typeof ForgeVTT !== "undefined" && ForgeVTT.usingTheForge;
const source = () => (isForge() ? "forgevtt" : "data");
const folder = () => (game.settings.get(MODULE, "folder") || "mobile-sheets").replace(/^\/+|\/+$/g, "");
const flag = (actor, key) => actor.getFlag(MODULE, key);

function isActiveGM() {
  if (!game.user.isGM) return false;
  const gm = game.users.activeGM ?? game.users.filter(u => u.isGM && u.active).sort((a, b) => a.id.localeCompare(b.id))[0];
  return gm?.id === game.user.id;
}

/* ══ Настройки ═══════════════════════════════════════════════ */
Hooks.once("init", () => {
  game.settings.register(MODULE, "enabled", {
    name: "Синхронизация включена",
    hint: "Клиент ГМа выгружает привязанные листы при каждом изменении.",
    scope: "world", config: true, type: Boolean, default: true
  });
  game.settings.register(MODULE, "folder", {
    name: "Папка данных",
    hint: "Папка в Data, куда сохраняются листы и аккаунты. Одинаковая во всех мирах, иначе аккаунты разделятся.",
    scope: "world", config: true, type: String, default: "mobile-sheets"
  });
  game.settings.register(MODULE, "dataBaseUrl", { scope: "world", config: false, type: String, default: "" });
});

/* ══ Работа с файлами (только ГМ) ════════════════════════════ */
const knownDirs = new Set();
async function ensureDir(dir) {
  if (knownDirs.has(dir)) return;
  let path = "";
  for (const part of dir.split("/")) {
    path = path ? `${path}/${part}` : part;
    if (knownDirs.has(path)) continue;
    try { await FP().createDirectory(source(), path, {}); }
    catch (e) { log("createDirectory", path, e?.message); /* уже есть — нормально */ }
    knownDirs.add(path);
  }
}

async function uploadJSON(sub, name, data) {
  const dir = `${folder()}/${sub}`;
  await ensureDir(dir);
  const file = new File([JSON.stringify(data)], name, { type: "application/json" });
  const res = await FP().upload(source(), dir, file, {}, { notify: false });
  if (!res || res.status === "error") throw new Error(res?.message ?? "Загрузка файла не удалась");
  rememberBase(res.path);
  return res;
}

/** Из пути загруженного файла вычисляем публичный адрес папки данных */
function rememberBase(path) {
  if (!path) return;
  const abs = absUrl(path);
  const i = abs?.lastIndexOf("/sheets/") ?? -1;
  const j = abs?.lastIndexOf("/accounts/") ?? -1;
  const cut = Math.max(i, j);
  if (cut < 0) return;
  const base = abs.slice(0, cut + 1);
  if (game.settings.get(MODULE, "dataBaseUrl") !== base) game.settings.set(MODULE, "dataBaseUrl", base);
}

function dataBase() {
  const saved = game.settings.get(MODULE, "dataBaseUrl");
  if (saved) return saved;
  return isForge() ? "" : absUrl(foundry.utils.getRoute(`${folder()}/`));
}

async function readAccount(fileId) {
  const base = dataBase();
  if (!base) return { characters: [] };
  try {
    const r = await fetch(`${base}accounts/${fileId}.json?t=${Date.now()}`, { cache: "no-store" });
    if (!r.ok) return { characters: [] };
    const j = await r.json();
    return Array.isArray(j?.characters) ? j : { characters: [] };
  } catch { return { characters: [] }; }
}

/* Все записи — строго по очереди, чтобы два запроса не затёрли файл аккаунта */
let queue = Promise.resolve();
const serial = fn => (queue = queue.then(fn, fn));

/* ══ Синхронизация листа ═════════════════════════════════════ */
const lastHash = new Map();

async function pushSheet(actor, { force = false } = {}) {
  const token = flag(actor, "token");
  if (!token) return;
  const snap = buildSnapshot(actor, token);
  const { updatedAt, ...rest } = snap;
  const h = sha256Hex(JSON.stringify(rest));
  if (!force && lastHash.get(actor.id) === h) return log("без изменений", actor.name);
  await uploadJSON("sheets", `${token}.json`, snap);
  lastHash.set(actor.id, h);
  log("выгружен", actor.name);
}

const timers = new Map();
function schedule(actor) {
  if (!actor || actor.isToken || !flag(actor, "token")) return;
  if (!isActiveGM() || !game.settings.get(MODULE, "enabled")) return;
  clearTimeout(timers.get(actor.id));
  timers.set(actor.id, setTimeout(() => {
    timers.delete(actor.id);
    serial(() => pushSheet(actor).catch(e => warn("Ошибка выгрузки", actor.name, e)));
  }, CFG.DEBOUNCE_MS));
}

const actorOf = doc => {
  let p = doc?.parent;
  while (p && !(p instanceof Actor)) p = p.parent;
  return p ?? null;
};

Hooks.on("updateActor", a => schedule(a));
for (const h of ["createItem", "updateItem", "deleteItem", "createActiveEffect", "updateActiveEffect", "deleteActiveEffect"]) {
  Hooks.on(h, doc => schedule(actorOf(doc)));
}

/* ══ Операции (выполняет активный ГМ) ════════════════════════ */
function entryFor(actor, token) {
  return {
    token, name: actor.name, img: absUrl(actor.img),
    world: game.world.id, worldTitle: game.world.title, actorId: actor.id, linkedAt: Date.now()
  };
}

async function updateAccounts(actor, fileIds, mutate) {
  for (const id of fileIds) {
    const acc = await readAccount(id);
    acc.characters = mutate(acc.characters);
    acc.updatedAt = Date.now();
    await uploadJSON("accounts", `${id}.json`, acc);
  }
}

const OPS = {
  async link(actor, { code }) {
    const fileId = accountFileId(code);
    if (!fileId) throw new Error("Неверный код аккаунта: нужно 16 символов, например ABCD-EFGH-IJKL-MNOP");
    let token = flag(actor, "token");
    if (!token) { token = randomToken(); await actor.setFlag(MODULE, "token", token); }
    await pushSheet(actor, { force: true });
    await updateAccounts(actor, [fileId], list => [...list.filter(c => c.token !== token), entryFor(actor, token)]);
    const accounts = new Set(flag(actor, "accounts") ?? []);
    accounts.add(fileId);
    await actor.setFlag(MODULE, "accounts", [...accounts]);
    return `«${actor.name}» привязан к аккаунту. Обнови список в приложении.`;
  },

  async unlink(actor) {
    const token = flag(actor, "token");
    const accounts = flag(actor, "accounts") ?? [];
    if (token) {
      await updateAccounts(actor, accounts, list => list.filter(c => c.token !== token));
      await uploadJSON("sheets", `${token}.json`, { schema: 1, revoked: true, updatedAt: Date.now() });
    }
    await actor.unsetFlag(MODULE, "token");
    await actor.unsetFlag(MODULE, "accounts");
    lastHash.delete(actor.id);
    return `«${actor.name}» отвязан от всех аккаунтов, публикация листа остановлена.`;
  },

  async rotate(actor) {
    const old = flag(actor, "token");
    if (!old) throw new Error("Лист ещё не опубликован");
    const token = randomToken();
    await actor.setFlag(MODULE,"rotation",{old,token});
    await actor.setFlag(MODULE, "token", token);
    await pushSheet(actor, { force: true });
    await uploadJSON("sheets", `${old}.json`, { schema: 1, revoked: true, updatedAt: Date.now() });
    await updateAccounts(actor, flag(actor, "accounts") ?? [], list =>
      list.map(c => (c.token === old ? { ...entryFor(actor, token), linkedAt: c.linkedAt } : c)));
    await actor.unsetFlag(MODULE,"rotation");
    return "Секретный адрес листа сменён. Привязанные аккаунты обновлены.";
  },

  async sync(actor) {
    if (!flag(actor, "token")) throw new Error("Лист ещё не привязан ни к одному аккаунту");
    await pushSheet(actor, { force: true });
    // заодно обновим имя/портрет в аккаунтах
    const token = flag(actor, "token");
    await updateAccounts(actor, flag(actor, "accounts") ?? [], list =>
      list.map(c => (c.token === token ? { ...entryFor(actor, token), linkedAt: c.linkedAt } : c)));
    return "Лист обновлён.";
  }
};

async function runOp(userId, op, actorUuid, payload) {
  const user = game.users.get(userId);
  const actor = await foundry.utils.fromUuid(actorUuid);
  if (!(actor instanceof Actor)) throw new Error("Персонаж не найден");
  if (actor.isToken) throw new Error("Можно публиковать только персонажей из списка актёров, не токены");
  if (!user?.isGM && !actor.testUserPermission(user, "OWNER")) throw new Error("Нет прав владельца на этого персонажа");
  if (!OPS[op]) throw new Error(`Неизвестная операция ${op}`);
  return serial(async () => {
    const pending = flag(actor,"rotation");
    if (pending) {
      const {old,token}=pending;
      if (!old || !token || old===token || ![old,token].includes(flag(actor,"token")))
        throw Error("Сверьте незавершённую смену адреса листа");
      await actor.setFlag(MODULE,"token",token);
      await pushSheet(actor,{force:true});
      await uploadJSON("sheets",old+".json",{schema:1,revoked:true,updatedAt:Date.now()});
      await updateAccounts(actor,flag(actor,"accounts")??[],list =>
        list.map(c=>c.token===old?{...entryFor(actor,token),linkedAt:c.linkedAt}:c));
      await actor.unsetFlag(MODULE,"rotation");
      return "Восстановлена смена адреса. Повторите запрошенное действие при необходимости.";
    }
    return OPS[op](actor,payload??{});
  });
}

/* ══ Сокет: игрок → ГМ ═══════════════════════════════════════ */
const pending = new Map();

Hooks.once("ready", () => {
  game.socket.on(SOCKET, async msg => {
    if (msg?.type === "request" && isActiveGM()) {
      let res;
      try { res = { ok: true, message: await runOp(msg.userId, msg.op, msg.actorUuid, msg.payload) }; }
      catch (e) { res = { ok: false, message: e?.message ?? String(e) }; warn(e); }
      game.socket.emit(SOCKET, { type: "response", id: msg.id, to: msg.userId, ...res });
    } else if (msg?.type === "response" && msg.to === game.user.id) {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      clearTimeout(p.timer);
      msg.ok ? p.resolve(msg.message) : p.reject(new Error(msg.message));
    }
  });

  // При старте мира ГМ освежает все привязанные листы
  if (isActiveGM() && game.settings.get(MODULE, "enabled")) {
    const linked = game.actors.filter(a => flag(a, "token"));
    (async () => {
      for (const a of linked) {
        await serial(() => pushSheet(a, { force: true }).catch(e => warn("Ошибка выгрузки", a.name, e)));
        await new Promise(r => setTimeout(r, CFG.READY_SYNC_GAP_MS));
      }
      if (linked.length) log(`выгружено листов: ${linked.length}`);
    })();
  }

  game.modules.get(MODULE).api = { open: openDialog, request, appUrl };
});

function request(op, actor, payload) {
  if (isActiveGM()) return runOp(game.user.id, op, actor.uuid, payload);
  if (!game.users.activeGM && !game.users.some(u => u.isGM && u.active)) {
    return Promise.reject(new Error("Нужен ГМ онлайн: файлы на сервер записывает его клиент"));
  }
  return new Promise((resolve, reject) => {
    const id = foundry.utils.randomID();
    const timer = setTimeout(() => { pending.delete(id); reject(new Error("ГМ не ответил")); }, CFG.REQUEST_TIMEOUT_MS);
    pending.set(id, { resolve, reject, timer });
    game.socket.emit(SOCKET, { type: "request", id, userId: game.user.id, op, actorUuid: actor.uuid, payload });
  });
}

/* ══ Интерфейс в листе персонажа ═════════════════════════════ */
function appUrl() {
  const app = absUrl(foundry.utils.getRoute(`modules/${MODULE}/app/index.html`));
  const base = dataBase();
  return base ? `${app}?data=${encodeURIComponent(base)}` : app;
}

Hooks.on("getHeaderControlsApplicationV2", (sheet, buttons) => {
  if (sheet.document?.documentName !== "Actor") return;
  const actor = sheet.document;
  if (!actor?.isOwner || actor.isToken) return;
  buttons.unshift({ label: "Телефон", action: "mobile-sheet-btn", icon: "fas fa-mobile-screen-button", onClick: () => openDialog(actor) });
});

async function copy(text) {
  try {
    if (game.clipboard?.copyPlainText) await game.clipboard.copyPlainText(text);
    else await navigator.clipboard.writeText(text);
    ui.notifications.info("Скопировано");
  } catch { ui.notifications.warn("Не удалось скопировать — выдели ссылку вручную"); }
}

function openDialog(actor) {
  const linked = !!flag(actor, "token");
  const nAcc = (flag(actor, "accounts") ?? []).length;
  const url = appUrl();
  const content = `
  <div class="mobile-sheet-dialog">
    <p class="ms-status ${linked ? "on" : "off"}">
      ${linked ? `<i class="fas fa-circle-check"></i> Лист опубликован · аккаунтов: ${nAcc}`
               : `<i class="fas fa-circle-minus"></i> Лист пока не привязан`}
    </p>
    <label>1. Открой приложение на телефоне и зарегистрируйся</label>
    <div class="ms-row">
      <input type="text" readonly value="${url}" class="ms-url">
      <button type="button" data-act="copy" title="Копировать"><i class="fas fa-copy"></i></button>
    </div>
    <p class="hint">Совет: в браузере телефона «Добавить на главный экран» — получится приложение.</p>
    <label>2. Введи код аккаунта из приложения</label>
    <div class="ms-row">
      <input type="text" class="ms-code" placeholder="ABCD-EFGH-IJKL-MNOP" maxlength="24" autocomplete="off" spellcheck="false">
      <button type="button" data-act="link"><i class="fas fa-link"></i> Привязать</button>
    </div>
    ${linked ? `
    <div class="ms-actions">
      <button type="button" data-act="sync"><i class="fas fa-rotate"></i> Обновить сейчас</button>
      <button type="button" data-act="rotate"><i class="fas fa-key"></i> Сменить ссылку</button>
      <button type="button" data-act="unlink" class="danger"><i class="fas fa-link-slash"></i> Отвязать всё</button>
    </div>` : ""}
  </div>`;

  const dlg = new foundry.appv1.api.Dialog({
    title: `Мобильный лист — ${actor.name}`,
    content,
    buttons: { close: { icon: '<i class="fas fa-xmark"></i>', label: "Закрыть" } },
    default: "close",
    render: html => {
      const root = html[0] ?? html;
      root.querySelector('[data-act="copy"]')?.addEventListener("click", () => copy(url));
      const codeInput = root.querySelector(".ms-code");
      codeInput?.addEventListener("keydown", ev => { if (ev.key === "Enter") { ev.preventDefault(); act("link"); } });
      for (const btn of root.querySelectorAll("[data-act]:not([data-act='copy'])")) {
        btn.addEventListener("click", () => act(btn.dataset.act));
      }
      async function act(op) {
        let payload = {};
        if (op === "link") {
          if (!normalizeCode(codeInput.value)) return ui.notifications.warn("Код — 16 символов, как в приложении: ABCD-EFGH-IJKL-MNOP");
          payload = { code: codeInput.value };
        }
        if (op === "unlink" || op === "rotate") {
          const ok = await foundry.appv1.api.Dialog.confirm({
            title: op === "unlink" ? "Отвязать лист?" : "Сменить ссылку?",
            content: op === "unlink"
              ? "<p>Лист исчезнет из всех аккаунтов, публикация остановится.</p>"
              : "<p>Старый адрес листа перестанет работать. Привязанные аккаунты получат новый.</p>"
          });
          if (!ok) return;
        }
        root.querySelectorAll("button").forEach(b => (b.disabled = true));
        try {
          ui.notifications.info(await request(op, actor, payload));
          dlg.close();
          if (op !== "sync") setTimeout(() => openDialog(actor), 300);
        } catch (e) {
          ui.notifications.error(e.message);
          root.querySelectorAll("button").forEach(b => (b.disabled = false));
        }
      }
    }
  }, { width: 460, classes: ["dialog", "mobile-sheet-app"] });
  dlg.render(true);
}
