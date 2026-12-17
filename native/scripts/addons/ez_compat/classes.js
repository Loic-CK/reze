import * as reze from "reze";
import * as core from "../../core/engine.js";
import * as i18n from "../../core/i18n.js";
import * as classes from "../../modules/classes.js";
import * as econ from "../../modules/economy.js";
import { RENDER_FX_GLOWSHELL, RENDER_NORMAL } from "../../core/constants.js";
import {
  DEFAULT_EZ_GRAVITY,
  DEFAULT_EZ_KNOCKBACK,
  MOD_EZ_NEMESIS,
  MOD_EZ_SURVIVOR,
  ZE_CLASS_AVAILABLE,
  ZE_CLASS_DONT_SHOW,
  ZE_CLASS_INVALID,
  ZE_CLASS_UNAVAILABLE,
  ezState,
} from "./state.js";

function ezGravityToReze(grav) {
  const g = Number(grav);
  if (!Number.isFinite(g) || g <= 0) return 1.0;
  return g > 8.0 ? g / DEFAULT_EZ_GRAVITY : g;
}

function ezKbToReze(kb) {
  const v = Number(kb);
  if (!Number.isFinite(v) || v < 0) return 1.0;
  return v / DEFAULT_EZ_KNOCKBACK;
}

function hclassKey(ezId) {
  return `ez_hclass_${ezId}`;
}

function zclassKey(ezId) {
  return `ez_zclass_${ezId}`;
}

export function syncEzHumanClass(rec) {
  if (!rec) return;
  const ezId = Number(rec.id);
  const key = hclassKey(ezId);
  const baseSpeed = rec.speedFactor ? 250.0 + Number(rec.speed || 0) : Math.max(1.0, Number(rec.speed) || 250.0);

  const rezeId = classes.registerClass({
    key,
    name: rec.name,
    desc: rec.desc || "",
    team: core.Team.HUMAN,
    role: core.Role.HUMAN,
    health: Math.max(1.0, Number(rec.health) || 100.0),
    armor: Math.max(0.0, Number(rec.armor) || 0.0),
    speed: baseSpeed,
    gravity: ezGravityToReze(rec.gravity),
    model: rec.model || "",
  });

  if (rezeId >= 0) {
    ezState.hclassKeyByEzId.set(ezId, key);
    ezState.hclassEzIdByRezeId.set(rezeId, ezId);
  }
}

export function syncEzZombieClass(rec) {
  if (!rec) return;
  const ezId = Number(rec.id);
  const key = zclassKey(ezId);

  const rezeId = classes.registerClass({
    key,
    name: rec.name,
    desc: rec.desc || "",
    team: core.Team.ZOMBIE,
    role: core.Role.ZOMBIE,
    health: Math.max(1.0, Number(rec.health) || 10000.0),
    armor: 0.0,
    speed: Math.max(1.0, Number(rec.speed) || 300.0),
    gravity: ezGravityToReze(rec.gravity),
    knockbackRes: ezKbToReze(rec.knockback),
    model: rec.model || "",
    clawVModel: rec.melee || "",
  });

  if (rezeId >= 0) {
    ezState.zclassKeyByEzId.set(ezId, key);
    ezState.zclassEzIdByRezeId.set(rezeId, ezId);
  }
}

export function syncAllEzClasses() {
  for (const hc of reze.ezCompat.getHumanClasses()) {
    syncEzHumanClass(hc);
  }
  for (const zc of reze.ezCompat.getZombieClasses()) {
    syncEzZombieClass(zc);
  }
}

function getHClassRecord(ezId) {
  const list = reze.ezCompat.getHumanClasses();
  return ezId >= 0 && ezId < list.length ? list[ezId] : null;
}

function getZClassRecord(ezId) {
  const list = reze.ezCompat.getZombieClasses();
  return ezId >= 0 && ezId < list.length ? list[ezId] : null;
}

export function setCurrentHumanClass(id, ezClassId, cure) {
  const rec = getHClassRecord(ezClassId);
  if (!rec) return 0;
  const pre = reze.ezCompat.fireForward("ze_select_hclass_pre", id, ezClassId, cure ? 1 : 0, 0, rec);
  const code = pre && typeof pre === "object" ? Number(pre.result ?? 0) : Number(pre ?? 0);
  if (code >= ZE_CLASS_UNAVAILABLE) return 0;

  ezState.playerHClassCur[id] = ezClassId;
  ezState.playerHClassNext[id] = ezClassId;
  const key = ezState.hclassKeyByEzId.get(ezClassId);
  if (key) {
    if (cure && core.isZombie(id)) {
      core.humanize(id, core.HumanReason.API, false);
    }
    classes.setPlayerClass(id, key, Boolean(cure || core.isHuman(id)));
  }
  reze.ezCompat.fireForward("ze_select_hclass_post", id, ezClassId, cure ? 1 : 0, rec);
  return 1;
}

export function setNextHumanClass(id, ezClassId) {
  const rec = getHClassRecord(ezClassId);
  if (!rec) return 0;
  ezState.playerHClassNext[id] = ezClassId;
  const key = ezState.hclassKeyByEzId.get(ezClassId);
  if (key) classes.setNextClass(id, core.Team.HUMAN, key);
  return 1;
}

export function setCurrentZombieClass(id, ezClassId, infect) {
  const rec = getZClassRecord(ezClassId);
  if (!rec) return 0;
  const pre = reze.ezCompat.fireForward("ze_select_zclass_pre", id, ezClassId, infect ? 1 : 0, 0, rec);
  const code = pre && typeof pre === "object" ? Number(pre.result ?? 0) : Number(pre ?? 0);
  if (code >= ZE_CLASS_UNAVAILABLE) return 0;

  ezState.playerZClassCur[id] = ezClassId;
  ezState.playerZClassNext[id] = ezClassId;
  ezState.playerKnockback[id] = Number(rec.knockback) || DEFAULT_EZ_KNOCKBACK;
  const key = ezState.zclassKeyByEzId.get(ezClassId);
  if (key) {
    if (infect && core.isHuman(id)) {
      core.infect(id, 0, core.InfectReason.API, false, false);
    }
    classes.setPlayerClass(id, key, Boolean(infect || core.isZombie(id)));
  }
  reze.ezCompat.fireForward("ze_select_zclass_post", id, ezClassId, infect ? 1 : 0, rec);
  return 1;
}

export function setNextZombieClass(id, ezClassId) {
  const rec = getZClassRecord(ezClassId);
  if (!rec) return 0;
  ezState.playerZClassNext[id] = ezClassId;
  const key = ezState.zclassKeyByEzId.get(ezClassId);
  if (key) classes.setNextClass(id, core.Team.ZOMBIE, key);
  return 1;
}

export function showEzClassMenu(id, isZombie) {
  const p = reze.players.byId(id);
  if (!p || !p.connected || p.bot) return 0;

  const list = isZombie ? reze.ezCompat.getZombieClasses() : reze.ezCompat.getHumanClasses();
  if (list.length === 0) {
    classes.openClassMenu(id, isZombie ? core.Team.ZOMBIE : core.Team.HUMAN);
    return 1;
  }

  const playerLevel = econ.getLevel(id);
  const items = [];
  for (const rec of list) {
    const fwd = isZombie ? "ze_select_zclass_pre" : "ze_select_hclass_pre";
    const res = reze.ezCompat.fireForward(fwd, id, rec.id, 0, 1, rec);
    const code = res && typeof res === "object" ? Number(res.result ?? ZE_CLASS_AVAILABLE) : Number(res ?? ZE_CLASS_AVAILABLE);
    const extra = res && typeof res === "object" && res.menuText ? ` ${res.menuText}` : "";
    if (code >= ZE_CLASS_DONT_SHOW) continue;

    let enabled = code < ZE_CLASS_UNAVAILABLE;
    let lvlTag = "";
    if (rec.level > 0 && playerLevel < rec.level) {
      enabled = false;
      lvlTag = ` \\r[Lv.${rec.level}]`;
    }
    const curArr = isZombie ? ezState.playerZClassCur : ezState.playerHClassCur;
    const activeTag = curArr[id] === rec.id ? ` ${i18n.t(id, "classes.tag_active")}` : "";
    const descPart = rec.desc ? ` \\d- ${rec.desc}` : "";
    items.push({
      id: String(rec.id),
      label: `${enabled ? "\\w" : "\\d"}${rec.name}${activeTag}${lvlTag}${extra}${descPart}`,
      enabled,
    });
  }

  if (items.length === 0) {
    p.chat(i18n.t(id, "classes.ez_no_classes"));
    return 0;
  }

  p.showMenu(
    {
      title: i18n.t(id, isZombie ? "classes.ez_title_zombie" : "classes.ez_title_human"),
      items,
      timeoutSec: 30,
      exitOption: true,
    },
    (_idx, pickedId) => {
      if (!pickedId) return;
      const cid = Number(pickedId);
      if (isZombie) {
        if (setNextZombieClass(id, cid)) {
          const rec = getZClassRecord(cid);
          if (rec) {
            reze.ezCompat.fireForward("ze_select_zclass_post", id, cid, 0, rec);
            p.chat(i18n.t(id, "classes.ez_selected_zombie", { name: rec.name }));
          }
        }
      } else {
        if (setNextHumanClass(id, cid)) {
          const rec = getHClassRecord(cid);
          if (rec) {
            reze.ezCompat.fireForward("ze_select_hclass_post", id, cid, 0, rec);
            p.chat(i18n.t(id, "classes.ez_selected_human", { name: rec.name }));
          }
        }
      }
    }
  );
  return 1;
}

// --- Nemesis & Survivor ---

export function isNemesis(id) {
  return Boolean(id >= 1 && id <= 32 && (ezState.playerIsNemesis[id] || core.isBoss(id)));
}

export function setNemesis(id) {
  const p = reze.players.byId(id);
  if (!p || !p.connected) return 0;
  if (!core.isZombie(id) && p.alive) {
    core.infect(id, 0, core.InfectReason.API, false, true);
  }
  ezState.playerIsSurvivor[id] = 0;
  ezState.playerIsNemesis[id] = 1;
  core.setRole(id, core.Role.BOSS);
  classes.addModifier(id, classes.Stat.SPEED, MOD_EZ_NEMESIS, classes.ModOp.OVERRIDE, 320.0, 0, 80);
  classes.addModifier(id, classes.Stat.GRAVITY, MOD_EZ_NEMESIS, classes.ModOp.OVERRIDE, 0.75, 0, 80);
  classes.addModifier(id, classes.Stat.KNOCKBACK_TAKEN, MOD_EZ_NEMESIS, classes.ModOp.MUL, 0.5, 0, 80);
  if (p.alive) {
    p.setRendering(RENDER_FX_GLOWSHELL, { r: 255, g: 25, b: 25 }, RENDER_NORMAL, 24);
  }
  return 1;
}

export function removeNemesis(id, toHuman) {
  const p = reze.players.byId(id);
  if (!p || !p.connected) return 0;
  ezState.playerIsNemesis[id] = 0;
  classes.clearModifiers(id, MOD_EZ_NEMESIS);
  if (p.alive) {
    p.setRendering(0, { r: 255, g: 255, b: 255 }, RENDER_NORMAL, 0);
  }
  if (toHuman) {
    core.humanize(id, core.HumanReason.API, false);
  } else if (core.isZombie(id)) {
    core.setRole(id, core.Role.ZOMBIE);
    classes.applyClass(id);
  }
  return 1;
}

export function isSurvivor(id) {
  return Boolean(id >= 1 && id <= 32 && (ezState.playerIsSurvivor[id] || core.isHero(id)));
}

export function setSurvivor(id) {
  const p = reze.players.byId(id);
  if (!p || !p.connected) return 0;
  if (core.isZombie(id) && p.alive) {
    core.humanize(id, core.HumanReason.API, true);
  }
  ezState.playerIsNemesis[id] = 0;
  ezState.playerIsSurvivor[id] = 1;
  core.setRole(id, core.Role.HERO);
  classes.addModifier(id, classes.Stat.MAX_HEALTH, MOD_EZ_SURVIVOR, classes.ModOp.OVERRIDE, 6000.0, 0, 80);
  classes.addModifier(id, classes.Stat.SPEED, MOD_EZ_SURVIVOR, classes.ModOp.ADD, 50.0, 0, 80);
  classes.addModifier(id, classes.Stat.GRAVITY, MOD_EZ_SURVIVOR, classes.ModOp.OVERRIDE, 0.8, 0, 80);
  if (p.alive) {
    p.maxHealth = 6000.0;
    p.health = 6000.0;
    p.setRendering(RENDER_FX_GLOWSHELL, { r: 40, g: 160, b: 255 }, RENDER_NORMAL, 20);
  }
  return 1;
}

export function removeSurvivor(id, infect) {
  const p = reze.players.byId(id);
  if (!p || !p.connected) return 0;
  ezState.playerIsSurvivor[id] = 0;
  classes.clearModifiers(id, MOD_EZ_SURVIVOR);
  if (p.alive) {
    p.setRendering(0, { r: 255, g: 255, b: 255 }, RENDER_NORMAL, 0);
  }
  if (infect) {
    core.infect(id, 0, core.InfectReason.API, false, false);
  } else if (core.isHuman(id)) {
    core.setRole(id, core.Role.HUMAN);
    classes.applyClass(id);
  }
  return 1;
}

export function resolveCurrentEzClass(id, isZombie) {
  const curArr = isZombie ? ezState.playerZClassCur : ezState.playerHClassCur;
  if (curArr[id] >= 0) return curArr[id];
  const rezeClass = classes.getPlayerClass(id);
  if (rezeClass) {
    const map = isZombie ? ezState.zclassEzIdByRezeId : ezState.hclassEzIdByRezeId;
    if (map.has(rezeClass.id)) return map.get(rezeClass.id);
  }
  return ZE_CLASS_INVALID;
}
