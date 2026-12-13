/* ══════════════════════════════════════════════════════════════
   mobile-sheet · snapshot.js
   Собирает самодостаточный JSON-снимок листа (dnd5e 6.1.x, Foundry v14).
   Все подписи локализуются здесь — приложению не нужен словарь.
   ══════════════════════════════════════════════════════════════ */

const L = k => (typeof k === "string" ? game.i18n.localize(k) : "");
const num = v => (typeof v === "number" && Number.isFinite(v) ? v : (Number.isFinite(Number(v)) && v !== "" && v != null ? Number(v) : null));

/** Любая метка (строка / объект {label} / массив) → строка */
function str(v) {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  if (Array.isArray(v)) return v.map(str).filter(Boolean).join(", ");
  if (v instanceof Set) return [...v].map(str).filter(Boolean).join(", ");
  if (typeof v === "object") return str(v.label ?? v.name ?? v.formula ?? "");
  return "";
}

/** Рекурсивный поиск подписи в вложенных CONFIG-словарях (языки, владения) */
function findLabel(cfg, key) {
  if (!cfg || typeof cfg !== "object") return null;
  for (const [k, v] of Object.entries(cfg)) {
    if (k === key) return L(typeof v === "string" ? v : (v?.label ?? key));
    const child = v?.children ?? (typeof v === "object" && !v?.label ? v : null);
    const found = child ? findLabel(child, key) : null;
    if (found) return found;
  }
  return null;
}

function traitList(trait, cfg) {
  if (!trait) return [];
  const keys = trait.value instanceof Set ? [...trait.value] : (Array.isArray(trait.value) ? trait.value : []);
  const out = keys.map(k => findLabel(cfg, k) ?? k);
  const custom = String(trait.custom ?? "").split(";").map(s => s.trim()).filter(Boolean);
  return [...out, ...custom];
}

export function absUrl(path) {
  if (!path) return null;
  try { return new URL(path, window.location.href).href; } catch { return null; }
}

/** Убирает синтаксис Foundry из описаний: @UUID[..]{..}, [[/r ..]], &Reference[..] */
export function cleanHtml(html) {
  if (!html) return "";
  let s = String(html);
  s = s.replace(/@(\w+)\[([^\]]+)\](?:\{([^}]*)\})?/g, (m, type, target, label) => {
    if (label) return label;
    try { const d = foundry.utils.fromUuidSync(target); if (d?.name) return d.name; } catch { /* нет */ }
    return target.split(/[.#]/).pop();
  });
  s = s.replace(/&\w+\[([^\]]+)\](?:\{([^}]*)\})?/g, (m, t, l) => l || t.split(/[ =]/)[0]);
  s = s.replace(/\[\[\/?\w*\s*([^\]]*?)\]\](?:\{([^}]*)\})?/g, (m, f, l) => l || f.trim());
  return s;
}

function usesOf(sys) {
  const u = sys?.uses;
  if (!u) return null;
  const max = num(u.max);
  if (!max) return null;
  const value = num(u.value) ?? (max - (num(u.spent) ?? 0));
  const per = u.recovery?.[0]?.period ?? u.per;
  const perLabel = per ? (L(CONFIG.DND5E.limitedUsePeriods?.[per]?.label ?? CONFIG.DND5E.limitedUsePeriods?.[per]) || per) : "";
  return { value, max, per: perLabel };
}

function weightOf(sys) {
  const w = sys?.weight;
  return num(typeof w === "object" ? w?.value : w);
}

function itemBase(item) {
  const s = item.system ?? {};
  const labels = item.labels ?? {};
  return {
    id: item.id,
    name: item.name,
    img: absUrl(item.img),
    type: item.type,
    typeLabel: L(CONFIG.Item.typeLabels?.[item.type]) || item.type,
    desc: cleanHtml(s.description?.value),
    uses: usesOf(s),
    activation: str(labels.activation),
    range: str(labels.range),
    target: str(labels.target),
    duration: str(labels.duration),
    toHit: str(labels.toHit ?? labels.modifier),
    damage: str(labels.damages ?? labels.damage),
    save: str(labels.save)
  };
}

const INVENTORY = new Set(["weapon", "equipment", "consumable", "tool", "container", "loot", "backpack"]);

export function buildSnapshot(actor, token) {
  const s = actor.system ?? {};
  const a = s.attributes ?? {};
  const D = CONFIG.DND5E;

  /* ── характеристики и спасброски ── */
  const abilities = Object.entries(D.abilities).map(([k, cfg]) => {
    const ab = s.abilities?.[k];
    if (!ab) return null;
    const save = typeof ab.save === "object" ? num(ab.save?.value) : num(ab.save);
    return {
      key: k, label: L(cfg.label), abbr: L(cfg.abbreviation) || k.toUpperCase(),
      value: num(ab.value), mod: num(ab.mod), save: save ?? num(ab.mod), saveProf: (ab.proficient ?? 0) > 0
    };
  }).filter(Boolean);
  const abbrOf = Object.fromEntries(abilities.map(x => [x.key, x.abbr]));

  /* ── навыки ── */
  const skills = Object.entries(D.skills).map(([k, cfg]) => {
    const sk = s.skills?.[k];
    if (!sk) return null;
    return {
      key: k, label: L(cfg.label), ability: abbrOf[sk.ability] ?? sk.ability,
      total: num(sk.total ?? sk.mod), prof: num(sk.value ?? sk.proficient) ?? 0, passive: num(sk.passive)
    };
  }).filter(Boolean).sort((x, y) => x.label.localeCompare(y.label, "ru"));

  /* ── скорость и чувства ── */
  const mv = a.movement ?? {};
  const units = L(D.movementUnits?.[mv.units]?.abbreviation ?? D.movementUnits?.[mv.units]) || mv.units || "фт.";
  const speed = Object.entries(D.movementTypes ?? {}).map(([k, lbl]) => {
    const v = num(mv[k]);
    return v ? { label: L(lbl?.label ?? lbl), value: v, units } : null;
  }).filter(Boolean);
  if (mv.hover) speed.push({ label: "Парение", value: null, units: "" });
  const sn = a.senses ?? {};
  const senses = Object.entries(D.senses ?? {}).map(([k, lbl]) => {
    const v = num(sn[k]);
    return v ? `${L(lbl?.label ?? lbl)} ${v} ${units}` : null;
  }).filter(Boolean);
  if (sn.special) senses.push(sn.special);

  /* ── классы ── */
  const classes = Object.values(actor.classes ?? {}).map(c => ({
    name: c.name,
    subclass: c.subclass?.name ?? "",
    levels: num(c.system.levels) ?? 0,
    hitDie: c.system.hd?.denomination ?? c.system.hitDice ?? "",
    hitDiceLeft: (num(c.system.levels) ?? 0) - (num(c.system.hd?.spent ?? c.system.hitDiceUsed) ?? 0),
    img: absUrl(c.img)
  }));

  const raceItem = actor.items.find(i => i.type === "race");
  const bgItem = actor.items.find(i => i.type === "background");
  const race = raceItem?.name ?? (typeof s.details?.race === "string" ? s.details.race : s.details?.race?.name) ?? "";
  const background = bgItem?.name ?? (typeof s.details?.background === "string" ? s.details.background : s.details?.background?.name) ?? "";

  /* ── магия ── */
  const scAbility = a.spellcasting;
  const scMod = s.abilities?.[scAbility]?.mod;
  const slots = [];
  for (let i = 1; i <= 9; i++) {
    const sl = s.spells?.[`spell${i}`];
    const max = num(sl?.max);
    if (max) slots.push({ level: i, label: `${i} круг`, value: num(sl.value) ?? 0, max });
  }
  const pact = s.spells?.pact;
  if (num(pact?.max)) slots.push({ level: num(pact.level) ?? 0, label: `Пакт (${pact.level} круг)`, value: num(pact.value) ?? 0, max: num(pact.max), pact: true });

  /* ── предметы ── */
  const inventory = [], features = [], spells = [];
  for (const item of actor.items) {
    const sys = item.system ?? {};
    if (INVENTORY.has(item.type)) {
      inventory.push({
        ...itemBase(item),
        qty: num(sys.quantity) ?? 1,
        weight: weightOf(sys),
        equipped: !!sys.equipped,
        attuned: !!(sys.attuned ?? (sys.attunement === 2)),
        rarity: L(D.itemRarity?.[sys.rarity]) || "",
        container: sys.container ?? null
      });
    } else if (item.type === "feat") {
      features.push({ ...itemBase(item), source: str(sys.requirements) || L(D.featureTypes?.[sys.type?.value]?.label) || "" });
    } else if (item.type === "spell") {
      const props = sys.properties instanceof Set ? sys.properties : new Set(sys.properties ?? []);
      const mode = sys.method ?? sys.preparation?.mode ?? "prepared";
      const method = D.spellcastingMethods?.[mode] ?? D.spellPreparationModes?.[mode];
      spells.push({
        ...itemBase(item),
        level: num(sys.level) ?? 0,
        school: str(item.labels?.school) || L(D.spellSchools?.[sys.school]?.label ?? D.spellSchools?.[sys.school]) || "",
        components: str(item.labels?.components?.vsm ?? item.labels?.components) ||
          ["vocal", "somatic", "material"].filter(p => props.has(p)).map(p => ({ vocal: "В", somatic: "С", material: "М" })[p]).join(", "),
        materials: sys.materials?.value ?? "",
        concentration: props.has("concentration"),
        ritual: props.has("ritual"),
        mode,
        modeLabel: L(method?.label ?? method) || mode,
        prepared: actor.type !== "character" || ["always", "atwill", "innate", "pact"].includes(mode) || Boolean(sys.prepared ?? sys.preparation?.prepared) || (num(sys.level) ?? 0) === 0
      });
    }
  }
  const sortName = (x, y) => x.name.localeCompare(y.name, "ru");
  inventory.sort(sortName); features.sort(sortName);
  spells.sort((x, y) => x.level - y.level || sortName(x, y));

  /* ── эффекты и состояния ── */
  const effList = (actor.appliedEffects ?? actor.effects?.contents ?? []).filter(e => !e.disabled);
  const effects = effList.map(e => ({
    name: e.name, img: absUrl(e.img ?? e.icon), desc: cleanHtml(e.description),
    duration: str(e.duration?.label), temporary: !!e.isTemporary
  }));
  const conditions = [...(actor.statuses ?? [])].map(id => {
    const cfg = CONFIG.statusEffects.find(x => x.id === id);
    return cfg ? L(cfg.name ?? cfg.label) : id;
  });

  /* ── валюта ── */
  const currency = Object.entries(D.currencies ?? {}).map(([k, c]) => ({
    key: k, label: L(c.abbreviation ?? c.label) || k, value: num(s.currency?.[k]) ?? 0
  }));

  const det = s.details ?? {};
  const tr = s.traits ?? {};

  return {
    schema: 1,
    token,
    updatedAt: Date.now(),
    root: absUrl(foundry.utils.getRoute("/")),
    world: { id: game.world.id, title: game.world.title },
    system: { id: game.system.id, version: game.system.version },
    actor: {
      id: actor.id,
      type: actor.type,
      name: actor.name,
      img: absUrl(actor.img),
      tokenImg: absUrl(actor.prototypeToken?.texture?.src),
      level: num(det.level) ?? classes.reduce((t, c) => t + c.levels, 0),
      classes, race, background,
      alignment: det.alignment ?? "",
      xp: { value: num(det.xp?.value), max: num(det.xp?.max) },
      hp: { value: num(a.hp?.value), max: num(a.hp?.max), temp: num(a.hp?.temp) ?? 0, tempmax: num(a.hp?.tempmax) ?? 0 },
      ac: num(a.ac?.value),
      init: num(a.init?.total ?? a.init?.mod),
      prof: num(a.prof),
      speed, senses,
      death: { success: num(a.death?.success) ?? 0, failure: num(a.death?.failure) ?? 0 },
      exhaustion: num(a.exhaustion) ?? 0,
      inspiration: !!a.inspiration,
      abilities, skills,
      spellcasting: scAbility ? {
        ability: abbrOf[scAbility] ?? scAbility,
        dc: num(a.spell?.dc ?? a.spelldc),
        attack: scMod != null ? scMod + (num(a.prof) ?? 0) : null
      } : null,
      slots,
      traits: {
        languages: traitList(tr.languages, D.languages),
        resist: traitList(tr.dr, D.damageTypes),
        immune: traitList(tr.di, D.damageTypes),
        vulnerable: traitList(tr.dv, D.damageTypes),
        condImmune: traitList(tr.ci, D.conditionTypes),
        armor: traitList(tr.armorProf, D.armorProficiencies ?? D.armorTypes),
        weapons: traitList(tr.weaponProf, D.weaponProficiencies)
      },
      currency,
      inventory, features, spells, effects, conditions,
      bio: {
        biography: cleanHtml(det.biography?.value),
        appearance: det.appearance ?? "",
        trait: det.trait ?? "", ideal: det.ideal ?? "", bond: det.bond ?? "", flaw: det.flaw ?? ""
      }
    }
  };
}
