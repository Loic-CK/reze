import * as reze from "reze";
import * as core from "../../core/engine.js";
import * as i18n from "../../core/i18n.js";
import { applyModelForPlayer, resetModelForPlayer } from "./models.js";
import { canPlayerUseClass, findClass, findFirstClassForRole } from "./registry.js";
import { state } from "./state.js";
import { recomputeStats } from "./stats.js";
import { WEAPON_KNIFE, clamp, isValidPlayerId } from "./shared.js";

function resolveClassForPlayer(id, team, role) {
  if (role === core.Role.BOSS) {
    const cfgId = state.classKeyToId.get(state.cfgDefaultBossKey);
    if (cfgId !== undefined && state.classList[cfgId].team === team) return cfgId;
    const roleId = findFirstClassForRole(team, core.Role.BOSS);
    if (roleId !== -1) return roleId;
  } else if (role === core.Role.FIRST_ZOMBIE) {
    const cfgId = state.classKeyToId.get(state.cfgDefaultFirstZmKey);
    if (cfgId !== undefined && state.classList[cfgId].team === team) return cfgId;
    const roleId = findFirstClassForRole(team, core.Role.FIRST_ZOMBIE);
    if (roleId !== -1) return roleId;
  } else if (role === core.Role.HERO) {
    const roleId = findFirstClassForRole(team, core.Role.HERO);
    if (roleId !== -1) return roleId;
  }

  const prefId = state.playerNextClass[id][team];
  if (
    prefId >= 0 &&
    prefId < state.classList.length &&
    state.classList[prefId].team === team &&
    canPlayerUseClass(id, state.classList[prefId])
  ) {
    return prefId;
  }

  const player = reze.players.byId(id);
  if (
    player &&
    player.bot &&
    ((team === core.Team.ZOMBIE && role === core.Role.ZOMBIE) ||
      (team === core.Team.HUMAN && role === core.Role.HUMAN))
  ) {
    const pool = state.classList.filter(
      (c) => c.team === team && c.role === role && canPlayerUseClass(id, c)
    );
    if (pool.length > 1) {
      return pool[Math.floor(Math.random() * pool.length)].id;
    }
  }

  const defaultKey =
    team === core.Team.HUMAN ? state.cfgDefaultHumanKey : state.cfgDefaultZombieKey;
  const defKeyId = state.classKeyToId.get(defaultKey);
  if (defKeyId !== undefined && state.classList[defKeyId].team === team) {
    return defKeyId;
  }

  const baseRole = team === core.Team.HUMAN ? core.Role.HUMAN : core.Role.ZOMBIE;
  const firstId = findFirstClassForRole(team, baseRole);
  if (firstId !== -1) return firstId;

  const anyCls = state.classList.find((c) => c.team === team);
  return anyCls ? anyCls.id : -1;
}

export function applyZombieClawModels(id) {
  const p = reze.players.byId(id);
  if (!p || !p.alive) return;
  const cid = state.playerClassId[id];
  if (cid < 0 || cid >= state.classList.length) return;
  const cls = state.classList[cid];
  if (cls.clawVModel) {
    p.setViewModel(cls.clawVModel);
    p.setWeaponModel(cls.clawPModel || "");
  } else if (cls.clawPModel) {
    p.setWeaponModel(cls.clawPModel);
  }
}

export function applyPlayerClassInternal(id, preserveHpRatio = false) {
  if (!isValidPlayerId(id)) return false;
  const p = reze.players.byId(id);
  if (!p || !p.connected) return false;

  const cid = state.playerClassId[id];
  if (cid < 0 || cid >= state.classList.length) {
    recomputeStats(id, true);
    return false;
  }

  let hpRatio = 1.0;
  if (preserveHpRatio && p.alive) {
    const curHp = p.health;
    let oldMax = p.maxHealth;
    if (oldMax <= 0.0) oldMax = state.effectiveStats[id].max_health;
    if (oldMax > 0.0) {
      hpRatio = clamp(curHp / oldMax, 0.01, 1.0);
    }
  }

  const cls = state.classList[cid];
  recomputeStats(id, true);

  if (p.alive) {
    const maxHp = state.effectiveStats[id].max_health;
    p.maxHealth = maxHp;
    if (preserveHpRatio) {
      const scaled = clamp(Math.round(hpRatio * maxHp), 1.0, maxHp);
      p.health = scaled;
    } else {
      p.health = maxHp;
    }

    const armorInt = Math.round(cls.armor);
    if (armorInt > 0) {
      p.setArmor(armorInt, 2);
    } else if (!preserveHpRatio || cls.team === core.Team.ZOMBIE) {
      p.setArmor(0, 0);
    }

    p.gravity = state.effectiveStats[id].gravity;
    if (!core.isCountdownHold()) {
      p.resetMaxSpeed();
    }

    if (cls.model) {
      applyModelForPlayer(p, cls.model, false);
    } else {
      resetModelForPlayer(p, false);
    }

    if (cls.team === core.Team.ZOMBIE && p.activeWeaponId === WEAPON_KNIFE) {
      applyZombieClawModels(id);
    }
  }

  core.emit("class_applied", { id, classId: cid, classDef: { ...cls } });
  return true;
}

export function assignAndApplyClassForRole(id, team, role) {
  if (team !== core.Team.HUMAN && team !== core.Team.ZOMBIE) return;
  if (team === core.Team.HUMAN) {
    const hasHumanClasses = state.classList.some((c) => c.team === core.Team.HUMAN);
    if (!hasHumanClasses) {
      state.playerClassId[id] = -1;
      recomputeStats(id, true);
      const p = reze.players.byId(id);
      if (p && p.connected && p.alive) {
        p.maxHealth = state.effectiveStats[id].max_health;
        p.health = state.effectiveStats[id].max_health;
        p.setArmor(0, 0);
        p.gravity = state.effectiveStats[id].gravity;
        if (!core.isCountdownHold()) p.resetMaxSpeed();
        resetModelForPlayer(p, false);
      }
      return;
    }
  }
  const cid = resolveClassForPlayer(id, team, role);
  if (cid === -1) {
    recomputeStats(id, true);
    return;
  }
  state.playerClassId[id] = cid;
  applyPlayerClassInternal(id, false);
}

export function setPlayerClass(id, keyOrId, instant = true) {
  if (!isValidPlayerId(id)) return false;
  const cls = findClass(keyOrId);
  if (!cls) return false;

  const pre = core.emit("class_select_pre", {
    id,
    classId: cls.id,
    classDef: { ...cls },
    cancelled: false,
    cancel() {
      this.cancelled = true;
    },
  });
  if (pre && pre.cancelled) return false;

  state.playerNextClass[id][cls.team] = cls.id;
  if (instant) {
    state.playerClassId[id] = cls.id;
    applyPlayerClassInternal(id, true);
  }
  return true;
}

export function getNextClass(id, team = null) {
  if (!isValidPlayerId(id)) return -1;
  const t =
    team === null || team === undefined
      ? core.isZombie(id)
        ? core.Team.ZOMBIE
        : core.Team.HUMAN
      : team;
  return state.playerNextClass[id][t] ?? -1;
}

export function setNextClass(id, team, classId) {
  if (!isValidPlayerId(id)) return false;
  const cls = findClass(classId);
  if (!cls) return false;
  const t = team === null || team === undefined ? cls.team : team;
  const pre = core.emit("class_select_pre", {
    id,
    classId: cls.id,
    classDef: { ...cls },
    cancelled: false,
    cancel() {
      this.cancelled = true;
    },
  });
  if (pre && pre.cancelled) return false;
  state.playerNextClass[id][t] = cls.id;
  return true;
}

export function applyClass(id) {
  if (!isValidPlayerId(id)) return false;
  return applyPlayerClassInternal(id, true);
}

function locClassName(playerId, cls) {
  if (!cls) return "";
  if (cls.key) {
    const k = `class_names.${cls.key}`;
    const v = i18n.t(playerId, k);
    if (v !== k) return v;
  }
  return cls.name;
}

export function openClassMenu(id, team = null) {
  if (!isValidPlayerId(id)) return;
  const p = reze.players.byId(id);
  if (!p || !p.connected || p.bot) return;

  if (!state.cfgAllowMenu) {
    p.chat(i18n.t(id, "classes.menu_disabled"));
    return;
  }

  const targetTeam = team === core.Team.HUMAN ? core.Team.HUMAN : core.Team.ZOMBIE;
  const targetRole = targetTeam === core.Team.HUMAN ? core.Role.HUMAN : core.Role.ZOMBIE;
  const items = [];

  for (const cls of state.classList) {
    if (cls.team !== targetTeam || cls.role !== targetRole) continue;
    const isCurrent = state.playerClassId[id] === cls.id;
    const isNext = state.playerNextClass[id][targetTeam] === cls.id;
    const allowed = canPlayerUseClass(id, cls);

    const clsName = locClassName(id, cls);
    let label;
    if (!allowed) {
      label = `${clsName} ${i18n.t(id, "classes.tag_restricted")}\\w \\d(HP:${Math.round(cls.health)} SPD:${Math.round(cls.speed)})\\w`;
    } else if (isCurrent) {
      label = `${clsName} ${i18n.t(id, "classes.tag_active")}\\w \\d(HP:${Math.round(cls.health)} SPD:${Math.round(cls.speed)})\\w`;
    } else if (isNext) {
      label = `${clsName} ${i18n.t(id, "classes.tag_next")}\\w \\d(HP:${Math.round(cls.health)} SPD:${Math.round(cls.speed)})\\w`;
    } else {
      label = `${clsName} \\d(HP:${Math.round(cls.health)} SPD:${Math.round(cls.speed)} KB:${cls.knockbackRes.toFixed(2)})\\w`;
    }

    items.push({ id: String(cls.id), label, enabled: allowed });
  }

  if (items.length === 0) {
    p.chat(i18n.t(id, "classes.no_classes"));
    return;
  }

  const title = i18n.t(id, targetTeam === core.Team.ZOMBIE ? "classes.title_zombie" : "classes.title_human");
  p.showMenu(
    { title, items, timeoutSec: 30, exitOption: true },
    (_itemIdx, itemId) => {
      // Exit (slot 0) and menu timeout deliver an empty/absent itemId; guard
      // BEFORE Number() coercion so they never resolve to class id 0. Item
      // ids are strings, so the valid class "0" still passes this check.
      if (!itemId) return;
      handleClassSelection(id, Number(itemId));
    }
  );
}

function handleClassSelection(id, classId) {
  const p = reze.players.byId(id);
  if (!p || !p.connected) return;
  const cls = findClass(classId);
  if (!cls) return;

  const clsName = locClassName(id, cls);
  if (!canPlayerUseClass(id, cls)) {
    p.chat(i18n.t(id, "classes.no_permission", { name: clsName }));
    return;
  }

  const pre = core.emit("class_select_pre", {
    id,
    classId: cls.id,
    classDef: { ...cls },
    cancelled: false,
    cancel() {
      this.cancelled = true;
    },
  });
  if (pre && pre.cancelled) return;

  const team = cls.team;
  state.playerNextClass[id][team] = cls.id;

  const sameTeam =
    (team === core.Team.ZOMBIE && core.isZombie(id)) ||
    (team === core.Team.HUMAN && core.isHuman(id));

  const role = core.getRole(id);
  if (
    p.alive &&
    sameTeam &&
    role !== core.Role.BOSS &&
    role !== core.Role.FIRST_ZOMBIE &&
    role !== core.Role.HERO
  ) {
    if (state.playerClassId[id] === cls.id) {
      p.chat(i18n.t(id, "classes.already_playing", { name: clsName }));
    } else if (!state.switchedThisRound[id]) {
      state.switchedThisRound[id] = 1;
      state.playerClassId[id] = cls.id;
      applyPlayerClassInternal(id, true);
      p.chat(i18n.t(id, "classes.switched_instant", { name: clsName }));
    } else {
      p.chat(i18n.t(id, "classes.switch_used", { name: clsName }));
    }
  } else {
    p.chat(
      i18n.t(
        id,
        team === core.Team.ZOMBIE ? "classes.selected_next_zombie" : "classes.selected_next_human",
        { name: clsName }
      )
    );
  }
}
