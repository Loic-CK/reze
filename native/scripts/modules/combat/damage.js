import * as reze from "reze";
import * as core from "../../core/engine.js";
import * as classes from "../classes.js";
import { processKnockbackV2 } from "./knockback.js";
import { state } from "./state.js";
import {
  ARMOR_HIT_SOUND,
  MAX_SLOTS,
  isFrozenAttacker,
  isValidPlayerId,
  resolveAttackWeapon,
} from "./shared.js";

export function onPlayerBlind(ev) {
  if (!state.blockHumanFlash) return;
  const p = ev.player;
  if (!p || !core.isHuman(p.id)) return;
  ev.cancel();
}

export function getRoundDamage(id) {
  return isValidPlayerId(id) ? state.roundDamage[id] : 0.0;
}

export function getDamageTo(attackerId, victimId) {
  if (!isValidPlayerId(attackerId) || !isValidPlayerId(victimId)) return 0.0;
  return state.damageTo[attackerId][victimId];
}

export function getTopDamager() {
  const maxPlayers = Math.min(reze.server.maxPlayers, MAX_SLOTS - 1);
  let bestId = 0;
  let bestDamage = 0.0;
  for (let id = 1; id <= maxPlayers; id++) {
    const p = reze.players.byId(id);
    if (p && p.connected && state.roundDamage[id] > bestDamage) {
      bestDamage = state.roundDamage[id];
      bestId = id;
    }
  }
  return { id: bestId, damage: bestDamage };
}

export function getAssister(
  victimId,
  killerId = 0,
  minRatio = state.assistMinRatio
) {
  if (!isValidPlayerId(victimId)) return 0;

  let maxHp = classes.getStat(victimId, classes.Stat.MAX_HEALTH);
  if (maxHp <= 0.0) {
    const vp = reze.players.byId(victimId);
    maxHp = vp && vp.maxHealth > 0 ? vp.maxHealth : 100.0;
  }

  const threshold = maxHp * Math.max(0.0, Number(minRatio) || 0.0);
  const maxPlayers = Math.min(reze.server.maxPlayers, MAX_SLOTS - 1);
  let bestId = 0;
  let bestDmg = 0.0;

  for (let id = 1; id <= maxPlayers; id++) {
    if (id === killerId || id === victimId) continue;
    const p = reze.players.byId(id);
    if (!p || !p.connected) continue;
    const dmg = state.damageTo[id][victimId];
    if (dmg > bestDmg && dmg >= threshold) {
      bestDmg = dmg;
      bestId = id;
    }
  }

  return bestId;
}

export function hasGrace(id) {
  if (!isValidPlayerId(id)) return false;
  return state.infectGraceUntil[id] > reze.server.gameTime;
}

export function setGrace(id, seconds) {
  if (!isValidPlayerId(id)) return;
  const dur = Number(seconds) || 0.0;
  state.infectGraceUntil[id] = dur > 0.0 ? reze.server.gameTime + dur : 0.0;
}

function scaleCombatDamage(attackerId, victimId, damage) {
  const dealt = classes.getStat(attackerId, classes.Stat.DAMAGE_DEALT);
  const taken = classes.getStat(victimId, classes.Stat.DAMAGE_TAKEN);
  return Math.max(0.0, damage * dealt * taken);
}

export function handlePlayerTraceAttack(ev) {
  if (!ev.victim || !ev.attacker) return;
  const vid = ev.victim.id;
  if (vid < 1 || vid >= MAX_SLOTS) return;
  state.lastTrace[vid].dir = { x: ev.dir.x, y: ev.dir.y, z: ev.dir.z };
  state.lastTrace[vid].time = reze.server.gameTime;
  state.lastTrace[vid].attackerId = ev.attacker.id;
}

export function handlePlayerTakeDamageImpulse(ev) {
  if (!ev.victim || !ev.attacker) return;
  if (core.isZombie(ev.victim.id) && core.isHuman(ev.attacker.id)) {
    if (state.kbEnabled) {
      ev.knockbackForce = 0.0;
    }
    ev.velModifier = state.kbPainShock;
  }
}

export function handlePlayerTakeDamage(ev) {
  const victim = ev.victim;
  const attacker = ev.attacker;
  if (!victim || !victim.alive || !attacker || attacker.id === victim.id) return;

  if (state.blockPreActiveDmg) {
    const st = core.getState();
    if (
      st === core.State.WAITING ||
      st === core.State.WARMUP ||
      st === core.State.COUNTDOWN
    ) {
      ev.cancel();
      return;
    }
  }

  const victimTeam = core.getTeam(victim.id);
  const attackerTeam = core.getTeam(attacker.id);

  if (
    state.blockFriendlyFire &&
    victimTeam !== core.Team.NONE &&
    victimTeam === attackerTeam
  ) {
    ev.cancel();
    return;
  }

  if (attackerTeam === core.Team.ZOMBIE && victimTeam === core.Team.HUMAN) {
    if (isFrozenAttacker(attacker)) {
      ev.cancel();
      return;
    }

    const dmgPre = core.emit("damage_pre", {
      victimId: victim.id,
      attackerId: attacker.id,
      victim,
      attacker,
      damage: ev.damage,
      rawOverride: false,
      hitgroup: ev.hitgroup,
      damageBits: ev.damageBits,
    });
    const baseDmg = dmgPre ? Number(dmgPre.damage) : Number(ev.damage);
    const scaledDmg =
      dmgPre && dmgPre.rawOverride
        ? Math.max(0.0, Number.isFinite(baseDmg) ? baseDmg : 0.0)
        : scaleCombatDamage(
            attacker.id,
            victim.id,
            Number.isFinite(baseDmg) ? baseDmg : ev.damage
          );

    if (state.bossKillsHuman && core.isBoss(attacker.id)) {
      ev.damage = scaledDmg;
      if (scaledDmg > 0.0) {
        state.roundDamage[attacker.id] += scaledDmg;
        state.damageTo[attacker.id][victim.id] += scaledDmg;
        core.emit("damage_dealt", {
          victimId: victim.id,
          attackerId: attacker.id,
          victim,
          attacker,
          weaponId: resolveAttackWeapon(attacker, ev.inflictor, ev.damageBits),
          damage: scaledDmg,
          hitgroup: ev.hitgroup,
          damageBits: ev.damageBits,
        });
      }
      return;
    }

    if (state.lastHumanKill && core.getCounts().aliveHumans <= 1) {
      ev.damage = scaledDmg;
      if (scaledDmg > 0.0) {
        state.roundDamage[attacker.id] += scaledDmg;
        state.damageTo[attacker.id][victim.id] += scaledDmg;
        core.emit("damage_dealt", {
          victimId: victim.id,
          attackerId: attacker.id,
          victim,
          attacker,
          weaponId: resolveAttackWeapon(attacker, ev.inflictor, ev.damageBits),
          damage: scaledDmg,
          hitgroup: ev.hitgroup,
          damageBits: ev.damageBits,
        });
      }
      return;
    }

    if (hasGrace(victim.id)) {
      ev.cancel();
      return;
    }

    if (state.armorProtects) {
      const curArmor = victim.armor;
      if (curArmor > 0) {
        const baseDrain =
          state.armorDrainFixed > 0
            ? state.armorDrainFixed
            : Math.max(15, Math.round(scaledDmg * state.armorDrainMult));
        const drainEv = core.emit("armor_drain_pre", {
          victimId: victim.id,
          attackerId: attacker.id,
          drain: baseDrain,
        });
        const drain = Math.max(
          0,
          Math.round(drainEv ? Number(drainEv.drain) || 0 : baseDrain)
        );
        const nextArmor = Math.max(0, curArmor - drain);
        victim.setArmor(nextArmor, nextArmor > 0 ? victim.armorType : 0);

        if (state.hasArmorSound) {
          reze.sound.emit(
            victim.id,
            0,
            6,
            ARMOR_HIT_SOUND,
            1.0,
            0.8,
            0,
            100
          );
        }
        reze.fx.sparks(victim.origin);

        const absorbed = curArmor - nextArmor;
        if (absorbed > 0) {
          state.roundDamage[attacker.id] += absorbed;
          state.damageTo[attacker.id][victim.id] += absorbed;
          core.emit("armor_absorbed", {
            victimId: victim.id,
            attackerId: attacker.id,
            absorbed,
            remainingArmor: nextArmor,
          });
        }

        ev.cancel();
        return;
      }
    }

    core.infect(victim.id, attacker.id, core.InfectReason.CLAW, false);
    ev.cancel();
    return;
  }

  if (attackerTeam === core.Team.HUMAN && victimTeam === core.Team.ZOMBIE) {
    const scaledDmg = scaleCombatDamage(attacker.id, victim.id, ev.damage);
    ev.damage = scaledDmg;

    if (scaledDmg > 0.0) {
      const weaponId = resolveAttackWeapon(attacker, ev.inflictor, ev.damageBits);
      state.roundDamage[attacker.id] += scaledDmg;
      state.damageTo[attacker.id][victim.id] += scaledDmg;

      core.emit("damage_dealt", {
        victimId: victim.id,
        attackerId: attacker.id,
        victim,
        attacker,
        weaponId,
        damage: scaledDmg,
        hitgroup: ev.hitgroup,
        damageBits: ev.damageBits,
      });

      if (state.kbEnabled) {
        processKnockbackV2(victim, attacker, weaponId, scaledDmg, ev.hitgroup);
      }
    }
  }
}

export function handlePlayerSpawnPost({ id, team }) {
  if (!isValidPlayerId(id)) return;
  if (team === core.Team.HUMAN && state.spawnGraceSec > 0.0) {
    setGrace(id, state.spawnGraceSec);
  } else if (team === core.Team.ZOMBIE) {
    state.infectGraceUntil[id] = 0.0;
  }
}

export function handleInfectPre(ev) {
  const victimId = ev.victim ?? ev.id;
  const attackerId = ev.attacker ?? 0;
  const reason = ev.reason;
  if (!isValidPlayerId(victimId)) return;

  if (reason === core.InfectReason.CLAW && isValidPlayerId(attackerId)) {
    const att = reze.players.byId(attackerId);
    if (isFrozenAttacker(att)) {
      ev.cancel();
      return;
    }
  }

  if (
    (reason === core.InfectReason.CLAW || reason === core.InfectReason.GRENADE) &&
    hasGrace(victimId)
  ) {
    ev.cancel();
  }
}

export function handleInfectPost({ victim, attacker }) {
  if (!isValidPlayerId(victim)) return;

  if (isValidPlayerId(attacker) && attacker !== victim) {
    const assisterId = getAssister(victim, attacker, state.assistMinRatio);
    if (assisterId > 0) {
      core.emit("assist", {
        assisterId,
        killerId: attacker,
        victimId: victim,
        damageDealt: state.damageTo[assisterId][victim],
      });
    }
  }

  for (let i = 1; i < MAX_SLOTS; i++) {
    state.damageTo[i][victim] = 0.0;
  }
  state.infectGraceUntil[victim] = 0.0;
  clearPlayerGrenades(victim);
}

export function handleHumanizePost({ id, reason }) {
  if (!isValidPlayerId(id)) return;
  if (reason === core.HumanReason.SPAWN) {
    if (state.spawnGraceSec > 0.0) setGrace(id, state.spawnGraceSec);
  } else if (state.humanizeGraceSec > 0.0) {
    setGrace(id, state.humanizeGraceSec);
  }

  for (let i = 1; i < MAX_SLOTS; i++) {
    state.damageTo[i][id] = 0.0;
  }
  if (reason !== core.HumanReason.SPAWN) {
    clearPlayerGrenades(id);
  }
}

export function handlePlayerKilledPost({ victim, attacker }) {
  const victimId = typeof victim === "number" ? victim : victim?.id;
  const attackerId = typeof attacker === "number" ? attacker : attacker?.id || 0;
  if (!isValidPlayerId(victimId)) return;

  const assisterId = getAssister(victimId, attackerId, state.assistMinRatio);
  if (assisterId > 0) {
    core.emit("assist", {
      assisterId,
      killerId: attackerId,
      victimId,
      damageDealt: state.damageTo[assisterId][victimId],
    });
  }

  for (let i = 1; i < MAX_SLOTS; i++) {
    state.damageTo[i][victimId] = 0.0;
  }
}

function clearPlayerGrenades(id) {
  if (id < 1 || id >= MAX_SLOTS) return;
  state.playerGrenades[id][0] = -1;
  state.playerGrenades[id][1] = -1;
  state.playerGrenades[id][2] = -1;
}
