import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as core from "../../core/engine.js";
import { flagsBitsToString } from "../../core/utils.js";
import { state } from "./state.js";
import {
  ZOMBIE_ALLOWED_WEAPONS,
  clamp,
  isValidPlayerId,
  parseRoleValue,
  parseTeamValue,
} from "./shared.js";

const STOCK_PLAYER_MODELS = new Set([
  "urban",
  "gsg9",
  "sas",
  "gign",
  "spetsnaz",
  "terror",
  "leet",
  "arctic",
  "guerilla",
  "militia",
  "vip",
]);

export function setClassFlagChecker(fn) {
  state.classFlagChecker = typeof fn === "function" ? fn : null;
}

export function onCanHavePlayerItem(ev) {
  const p = ev.player;
  if (!p || !core.isZombie(p.id)) return;
  if (ZOMBIE_ALLOWED_WEAPONS.has(ev.itemId)) return;
  ev.canHave = false;
  ev.cancel();
}

function parseFlagsToBits(flags) {
  if (typeof flags === "number" && Number.isFinite(flags)) return flags >>> 0;
  let bits = 0;
  for (const ch of String(flags || "").toLowerCase()) {
    const c = ch.charCodeAt(0);
    if (c >= 97 && c <= 122) bits |= 1 << (c - 97);
  }
  return bits >>> 0;
}

export function canPlayerUseClass(id, cls) {
  if (!cls || !cls.flagsBits) return true;
  // Fail closed: without a flag checker, restricted classes stay unavailable.
  if (!state.classFlagChecker) return false;
  return state.classFlagChecker(id, flagsBitsToString(cls.flagsBits));
}

function validateAndPrecachePlayerModel(modelName) {
  const m = String(modelName || "").trim();
  if (!m) return "";
  if (STOCK_PLAYER_MODELS.has(m.toLowerCase())) return m;

  const relPath = `models/player/${m}/${m}.mdl`;
  if (state.precachedModels.has(relPath)) return m;

  if (!reze.server.fileExists(relPath)) {
    reze.server.log(`[ReZE Classes] WARNING: Player model '${relPath}' missing on disk; skipping.`);
    return "";
  }

  if (state.canPrecache) {
    reze.server.precacheModel(relPath);
    state.precachedModels.add(relPath);

    const relPathTUpper = `models/player/${m}/${m}T.mdl`;
    const relPathTLower = `models/player/${m}/${m}t.mdl`;
    if (reze.server.fileExists(relPathTUpper) && !state.precachedModels.has(relPathTUpper)) {
      reze.server.precacheModel(relPathTUpper);
      state.precachedModels.add(relPathTUpper);
    } else if (reze.server.fileExists(relPathTLower) && !state.precachedModels.has(relPathTLower)) {
      reze.server.precacheModel(relPathTLower);
      state.precachedModels.add(relPathTLower);
    }
    return m;
  }

  reze.server.log(
    `[ReZE Classes] WARNING: Custom player model '${relPath}' cannot be precached after map start; skipping.`
  );
  return "";
}

function validateAndPrecacheWeaponModel(modelPath) {
  const p = String(modelPath || "").trim();
  if (!p) return "";

  const lower = p.toLowerCase();
  if (lower === "models/v_knife.mdl" || lower === "models/p_knife.mdl") return p;
  if (state.precachedModels.has(p)) return p;

  if (!reze.server.fileExists(p)) {
    reze.server.log(`[ReZE Classes] WARNING: Weapon model '${p}' missing on disk; skipping.`);
    return "";
  }

  if (state.canPrecache) {
    reze.server.precacheModel(p);
    state.precachedModels.add(p);
    return p;
  }

  reze.server.log(
    `[ReZE Classes] WARNING: Custom weapon model '${p}' cannot be precached after map start; skipping.`
  );
  return "";
}

export function registerClass(spec) {
  if (!spec || typeof spec !== "object") return -1;
  const key = String(spec.key || spec.id || "").trim();
  if (!key) return -1;

  let team = parseTeamValue(spec.team, core.Team.NONE);
  let role = parseRoleValue(spec.role, core.Role.NONE, team);
  if (team === core.Team.NONE) {
    team = role === core.Role.HUMAN || role === core.Role.HERO ? core.Team.HUMAN : core.Team.ZOMBIE;
  }
  if (role === core.Role.NONE) {
    role = team === core.Team.HUMAN ? core.Role.HUMAN : core.Role.ZOMBIE;
  }

  const defHp = team === core.Team.HUMAN ? 100.0 : 20000.0;
  const defGrav = team === core.Team.HUMAN ? 1.0 : 0.62;

  const rawHealth = spec.health ?? spec.hp ?? spec.max_health ?? defHp;
  const rawArmor = spec.armor ?? spec.kevlar ?? 0.0;
  const rawSpeed = spec.speed ?? spec.maxspeed ?? 250.0;
  const rawGrav = spec.gravity ?? spec.grav ?? defGrav;
  const rawKbRes = spec.knockbackRes ?? spec.knockback_res ?? spec.knockback_resist ?? spec.knockback ?? 1.0;
  const rawDmg = spec.damageMult ?? spec.damage_mult ?? spec.damage ?? spec.damage_dealt ?? 1.0;
  // Number.isFinite (not `|| 1.0`) so an explicit 0 knockback resistance or
  // damage multiplier survives instead of being replaced by the default.
  const kbResNum = Number(rawKbRes);
  const dmgNum = Number(rawDmg);
  const rawModel = spec.model ?? spec.player_model ?? "";
  const rawVModel =
    spec.clawVModel ?? spec.claw_vmodel ?? spec.viewmodel ?? spec.v_model ?? spec.vmodel ?? spec.claw_model ?? "";
  const rawPModel =
    spec.clawPModel ?? spec.claw_pmodel ?? spec.weaponmodel ?? spec.p_model ?? spec.pmodel ?? "";

  let model = validateAndPrecachePlayerModel(rawModel);
  let clawVModel = validateAndPrecacheWeaponModel(rawVModel);
  let clawPModel = validateAndPrecacheWeaponModel(rawPModel);

  const existingId = state.classKeyToId.get(key);
  if (existingId !== undefined) {
    const prev = state.classList[existingId];
    if (!state.canPrecache) {
      if (!model && prev.model) model = prev.model;
      if (!clawVModel && prev.clawVModel) clawVModel = prev.clawVModel;
      if (!clawPModel && prev.clawPModel) clawPModel = prev.clawPModel;
    }
    state.classList[existingId] = {
      id: existingId,
      key,
      name: String(spec.name || spec.display_name || key),
      desc: String(spec.desc || spec.description || ""),
      team,
      role,
      health: Math.max(1.0, Number(rawHealth) || defHp),
      armor: Math.max(0.0, Number(rawArmor) || 0.0),
      speed: clamp(Number(rawSpeed) || 250.0, 1.0, 900.0),
      gravity: clamp(Number(rawGrav) || defGrav, 0.05, 4.0),
      knockbackRes: clamp(Number.isFinite(kbResNum) ? kbResNum : 1.0, 0.0, 10.0),
      damageMult: clamp(Number.isFinite(dmgNum) ? dmgNum : 1.0, 0.0, 10.0),
      model,
      clawVModel,
      clawPModel,
      flags: String(spec.flags || ""),
      flagsBits: parseFlagsToBits(spec.flags ?? spec.admin_flags ?? 0),
    };
    return existingId;
  }

  const newId = state.classList.length;
  state.classList.push({
    id: newId,
    key,
    name: String(spec.name || spec.display_name || key),
    desc: String(spec.desc || spec.description || ""),
    team,
    role,
    health: Math.max(1.0, Number(rawHealth) || defHp),
    armor: Math.max(0.0, Number(rawArmor) || 0.0),
    speed: clamp(Number(rawSpeed) || 250.0, 1.0, 900.0),
    gravity: clamp(Number(rawGrav) || defGrav, 0.05, 4.0),
    knockbackRes: clamp(Number.isFinite(kbResNum) ? kbResNum : 1.0, 0.0, 10.0),
    damageMult: clamp(Number.isFinite(dmgNum) ? dmgNum : 1.0, 0.0, 10.0),
    model,
    clawVModel,
    clawPModel,
    flags: String(spec.flags || ""),
    flagsBits: parseFlagsToBits(spec.flags ?? spec.admin_flags ?? 0),
  });
  state.classKeyToId.set(key, newId);
  return newId;
}

export function loadClassesFromConfig() {
  const dom = cfg.getDomain("classes");
  if (!dom) return;

  const parseArray = (arr, defTeam, defRole) => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      if (!item || typeof item !== "object") continue;
      registerClass({
        ...item,
        team: item.team !== undefined ? item.team : defTeam,
        role: item.role !== undefined ? item.role : defRole,
      });
    }
  };

  if (Array.isArray(dom)) {
    parseArray(dom, core.Team.NONE, core.Role.NONE);
  } else if (typeof dom === "object") {
    parseArray(dom.classes, core.Team.NONE, core.Role.NONE);
    parseArray(dom.humans, core.Team.HUMAN, core.Role.HUMAN);
    parseArray(dom.heroes, core.Team.HUMAN, core.Role.HERO);
    parseArray(dom.zombies, core.Team.ZOMBIE, core.Role.ZOMBIE);
    parseArray(dom.first_zombies, core.Team.ZOMBIE, core.Role.FIRST_ZOMBIE);
    parseArray(dom.bosses, core.Team.ZOMBIE, core.Role.BOSS);
  }
}

export function findFirstClassForRole(team, role) {
  for (const cls of state.classList) {
    if (cls.team === team && cls.role === role && !cls.flagsBits) return cls.id;
  }
  for (const cls of state.classList) {
    if (cls.team === team && cls.role === role) return cls.id;
  }
  return -1;
}

export function ensureFallbackClasses() {
  if (findFirstClassForRole(core.Team.ZOMBIE, core.Role.ZOMBIE) === -1) {
    registerClass({
      key: "zm_classic",
      name: "Classic Zombie",
      desc: "Balanced health, speed, high jump, and knockback",
      team: core.Team.ZOMBIE,
      role: core.Role.ZOMBIE,
      health: 18000.0,
      armor: 0.0,
      speed: 260.0,
      gravity: 0.62,
      knockbackRes: 1.0,
      damageMult: 1.0,
      model: "terror",
    });
    registerClass({
      key: "zm_fast",
      name: "Stalker Zombie",
      desc: "High mobility and super leap (+speed, ultra low gravity)",
      team: core.Team.ZOMBIE,
      role: core.Role.ZOMBIE,
      health: 14000.0,
      armor: 0.0,
      speed: 290.0,
      gravity: 0.58,
      knockbackRes: 1.15,
      damageMult: 1.0,
      model: "leet",
    });
    registerClass({
      key: "zm_heavy",
      name: "Tank Zombie",
      desc: "Heavy knockback resistance with high jump (-speed)",
      team: core.Team.ZOMBIE,
      role: core.Role.ZOMBIE,
      health: 24000.0,
      armor: 0.0,
      speed: 235.0,
      gravity: 0.68,
      knockbackRes: 0.65,
      damageMult: 1.15,
      model: "guerilla",
    });
  }

  if (findFirstClassForRole(core.Team.ZOMBIE, core.Role.FIRST_ZOMBIE) === -1) {
    registerClass({
      key: "zm_mother",
      name: "Mother Zombie",
      desc: "First-infected alpha zombie",
      team: core.Team.ZOMBIE,
      role: core.Role.FIRST_ZOMBIE,
      health: 26000.0,
      armor: 0.0,
      speed: 270.0,
      gravity: 0.6,
      knockbackRes: 0.8,
      damageMult: 1.1,
      model: "arctic",
    });
  }

  if (findFirstClassForRole(core.Team.ZOMBIE, core.Role.BOSS) === -1) {
    registerClass({
      key: "zm_nemesis",
      name: "Nemesis",
      desc: "Relentless boss zombie with heavy resistance",
      team: core.Team.ZOMBIE,
      role: core.Role.BOSS,
      health: 35000.0,
      armor: 0.0,
      speed: 285.0,
      gravity: 0.6,
      knockbackRes: 0.45,
      damageMult: 2.5,
      model: "urban",
    });
  }
}

export function findClass(keyOrId) {
  if (typeof keyOrId === "number") {
    return keyOrId >= 0 && keyOrId < state.classList.length ? state.classList[keyOrId] : null;
  }
  const id = state.classKeyToId.get(String(keyOrId || ""));
  return id !== undefined ? state.classList[id] : null;
}

export function getClasses(team = core.Team.NONE) {
  const parsedTeam = parseTeamValue(team, core.Team.NONE);
  if (parsedTeam === core.Team.NONE) {
    return state.classList.map((c) => ({ ...c }));
  }
  return state.classList.filter((c) => c.team === parsedTeam).map((c) => ({ ...c }));
}

export function getPlayerClass(id) {
  if (!isValidPlayerId(id)) return null;
  const cid = state.playerClassId[id];
  return cid >= 0 && cid < state.classList.length ? { ...state.classList[cid] } : null;
}
