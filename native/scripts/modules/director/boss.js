export function createBossTracker({ reze, core, i18n = null }) {
  const bosses = new Map();
  let activeBossEnt = 0;

  function broadcastBossDefeated(bossName, killerName) {
    if (!i18n) return;
    if (killerName && typeof i18n.broadcastChat === "function") {
      i18n.broadcastChat("director.boss_defeated", { boss: bossName, killer: killerName });
      return;
    }
    const humans = [];
    const langs = new Set();
    for (const p of reze.players.all()) {
      if (!p || !p.connected || p.bot || p.hltv) continue;
      humans.push(p);
      langs.add(i18n.getPlayerLang(p.id));
    }
    if (langs.size <= 1) {
      const lang = langs.size === 1 ? [...langs][0] : i18n.getDefaultLang();
      const killer = killerName || i18n.t(lang, "director.boss_defeated_humans");
      if (typeof i18n.broadcastChat === "function") {
        i18n.broadcastChat("director.boss_defeated", { boss: bossName, killer });
      } else {
        reze.hud.chat(0, i18n.t(lang, "director.boss_defeated", { boss: bossName, killer }));
      }
      return;
    }
    for (const p of humans) {
      const killer = killerName || i18n.t(p.id, "director.boss_defeated_humans");
      p.chat(i18n.t(p.id, "director.boss_defeated", { boss: bossName, killer }));
    }
  }

  function set(name, entOrId, hp, maxHp = hp, hpPerHuman = 0) {
    const id = Number(entOrId) || 0;
    if (id <= 0) return false;
    const isPlayer = id >= 1 && id <= reze.server.maxPlayers;
    const cur = Math.max(0, Number(hp) || 0);
    const mx = Math.max(cur, Number(maxHp) || cur, 1);

    bosses.set(id, {
      ent: id,
      name: String(name || "Boss"),
      isPlayer,
      baseHp: mx,
      hpPerHuman: Number(hpPerHuman) || 0,
      maxHp: mx,
      curHp: cur,
      scaled: true,
      active: true,
      lastHit: reze.server.gameTime,
    });
    activeBossEnt = id;

    core.emit("boss_spawn", { ent: id, name: String(name || "Boss"), maxHp: mx });
    return true;
  }

  function register(entOrId, name, baseHp, hpPerHuman = 0) {
    const id = Number(entOrId) || 0;
    if (id <= 0) return false;
    const isPlayer = id >= 1 && id <= reze.server.maxPlayers;
    const counts = core.getCounts();
    const scaledHp = Math.max(
      1,
      Number(baseHp) + Math.max(1, counts.aliveHumans) * Number(hpPerHuman || 0)
    );

    bosses.set(id, {
      ent: id,
      name: String(name || "Boss"),
      isPlayer,
      baseHp: Number(baseHp) || 0,
      hpPerHuman: Number(hpPerHuman) || 0,
      maxHp: scaledHp,
      curHp: scaledHp,
      scaled: true,
      active: true,
      lastHit: reze.server.gameTime,
    });
    activeBossEnt = id;

    if (!isPlayer) {
      const e = reze.entities.byId(id);
      if (e && e.valid) {
        e.maxHealth = scaledHp;
        e.health = scaledHp;
      }
    } else {
      const p = reze.players.byId(id);
      if (p && p.connected) {
        p.maxHealth = scaledHp;
        p.health = scaledHp;
      }
    }

    core.emit("boss_spawn", { ent: id, name: String(name || "Boss"), maxHp: scaledHp });
    return true;
  }

  function clear(entId = 0) {
    if (entId > 0) {
      bosses.delete(entId);
      if (activeBossEnt === entId) {
        activeBossEnt = 0;
      }
    } else {
      bosses.clear();
      activeBossEnt = 0;
    }
  }

  function getState() {
    if (activeBossEnt <= 0) {
      return { active: false, ent: 0, name: "", hp: 0, maxHp: 0 };
    }
    const b = bosses.get(activeBossEnt);
    if (!b || !b.active) {
      activeBossEnt = 0;
      return { active: false, ent: 0, name: "", hp: 0, maxHp: 0 };
    }

    let curHp = b.curHp;
    if (b.isPlayer) {
      const p = reze.players.byId(b.ent);
      if (!p || !p.connected || !p.alive) {
        b.active = false;
        activeBossEnt = 0;
        return { active: false, ent: 0, name: "", hp: 0, maxHp: 0 };
      }
      curHp = Math.max(0, p.health);
    } else {
      const e = reze.entities.byId(b.ent);
      if (!e || !e.valid || e.health <= 0) {
        b.active = false;
        activeBossEnt = 0;
        return { active: false, ent: 0, name: "", hp: 0, maxHp: 0 };
      }
      curHp = Math.max(0, e.health);
    }

    b.curHp = curHp;
    return {
      active: curHp > 0,
      ent: b.ent,
      name: b.name,
      hp: curHp,
      maxHp: Math.max(b.maxHp, curHp),
    };
  }

  function registerConfigured(rules) {
    if (rules.length === 0) return;
    const breakables = reze.entities.findByClass("func_breakable");
    for (const ent of breakables) {
      const tn = (ent.targetname || "").toLowerCase();
      if (!tn) continue;
      const rule = rules.find((r) => r.targetname === tn);
      if (rule) {
        bosses.set(ent.id, {
          ent: ent.id,
          name: rule.name,
          isPlayer: false,
          baseHp: rule.baseHp,
          hpPerHuman: rule.hpPerHuman,
          maxHp: rule.baseHp,
          curHp: rule.baseHp,
          scaled: false,
          active: false,
          lastHit: 0,
        });
      }
    }
  }

  function handlePlayerKilled(victimId, attackerId) {
    const b = bosses.get(victimId);
    if (!b || !b.active) return;
    b.active = false;
    if (activeBossEnt === victimId) activeBossEnt = 0;
    const killer = attackerId >= 1 ? reze.players.byId(attackerId) : null;
    broadcastBossDefeated(b.name, killer ? killer.name : "");
    core.emit("boss_killed", { ent: victimId, killerId: attackerId || 0, name: b.name });
  }

  function handleDamage(ev) {
    if (!ev.entity || !ev.entity.valid) return;
    const b = bosses.get(ev.entity.id);
    if (!b) return;

    if (!b.scaled) {
      const counts = core.getCounts();
      const scaledHp = Math.max(100, b.baseHp + counts.aliveHumans * b.hpPerHuman);
      ev.entity.maxHealth = scaledHp;
      ev.entity.health = scaledHp;
      b.maxHp = scaledHp;
      b.curHp = scaledHp;
      b.scaled = true;
      b.active = true;
      activeBossEnt = ev.entity.id;
      core.emit("boss_spawn", { ent: ev.entity.id, name: b.name, maxHp: scaledHp });
    } else {
      b.curHp = Math.max(0, ev.entity.health);
      b.lastHit = reze.server.gameTime;
      b.active = b.curHp > 0;
      if (b.active) activeBossEnt = ev.entity.id;
    }

    // Keep NextClient Boss HP bars in sync (handleBossDamaged reads
    // entId/ent + hp/curHp + maxHp; see addons/nextclient.js).
    core.emit("boss_damaged", {
      entId: b.ent,
      name: b.name,
      hp: b.curHp,
      maxHp: b.maxHp,
      attackerId: ev.attacker && ev.attacker.id >= 1 ? ev.attacker.id : 0,
      damage: Number(ev.damage) || 0,
    });
  }

  function handleBreakableKilled(ev) {
    if (!ev.entity) return;
    const b = bosses.get(ev.entity.id);
    if (!b || !b.active) return;
    b.active = false;
    b.curHp = 0;
    if (activeBossEnt === ev.entity.id) activeBossEnt = 0;
    const killer =
      ev.attacker && ev.attacker.id >= 1 ? reze.players.byId(ev.attacker.id) : null;
    broadcastBossDefeated(b.name, killer ? killer.name : "");
    core.emit("boss_killed", {
      ent: ev.entity.id,
      killerId: ev.attacker ? ev.attacker.id : 0,
      name: b.name,
    });
    if (activeBossEnt === 0) {
      for (const [eid, other] of bosses.entries()) {
        if (other.scaled && other.active && eid !== ev.entity.id) {
          activeBossEnt = eid;
          break;
        }
      }
    }
  }

  return {
    set,
    register,
    clear,
    getState,
    sweep: () => {
      if (activeBossEnt > 0) getState();
    },
    has: (entId) => bosses.has(entId),
    registerConfigured,
    handlePlayerKilled,
    handleDamage,
    handleBreakableKilled,
  };
}
