import * as i18n from "../../core/i18n.js";
import { stripQuotes } from "./schema.js";

export function registerProfileRuntime({
  reze,
  core,
  slotToProfile,
  lastBoundProfile,
  resolvePlayerProfile,
  getCachedProfile,
  loadProfileFile,
  markDirty,
  saveProfileNow,
  savePlayerEconomy,
  flushAllProfiles,
  backupAllProfiles,
  resetPassword,
  mergeProfiles,
  findProfileByKey,
  registerAccount,
  loginAccount,
  changePassword,
  getLoginLockRemaining,
  getProfileForPlayerId,
  getLeaderboard,
  isProfileLocked,
}) {
  const unsubs = [];
  const trackSub = (unsub) => {
    if (typeof unsub === "function") unsubs.push(unsub);
  };

  function log(msg) {
    reze.server.print(`[ReZE Profiles] ${msg}`);
  }

  function findPlayerByArg(arg) {
    const q = stripQuotes(String(arg || "")).trim().toLowerCase();
    if (!q) return null;
    const all = reze.players.all().filter((pl) => pl.connected && !pl.hltv);
    if (q.startsWith("#")) {
      const uid = Number(q.slice(1));
      return all.find((pl) => pl.userId === uid) || null;
    }
    if (/^\d+$/.test(q)) {
      const slot = Number(q);
      return all.find((pl) => pl.id === slot) || null;
    }
    return (
      all.find((pl) => String(pl.name || "").toLowerCase() === q) ||
      all.find((pl) => String(pl.name || "").toLowerCase().includes(q)) ||
      null
    );
  }

  function getSamePlayer(playerId, origUserId) {
    const cur = reze.players.byId(playerId);
    if (!cur || !cur.connected || cur.userId !== origUserId) return null;
    return cur;
  }

  function cmdChatRegister(p, args) {
    if (args.length < 2) {
      p.chat(i18n.t(p.id, "profiles.usage_register"));
      return;
    }
    const playerId = p.id;
    const origUserId = p.userId;
    const user = args[0];
    Promise.resolve(registerAccount(playerId, user, args.slice(1).join(" ")))
      .then((r) => {
        const cur = getSamePlayer(playerId, origUserId);
        if (!cur) return;
        cur.chat(
          r && r.ok
            ? i18n.t(cur.id, "profiles.register_ok", { user })
            : i18n.t(cur.id, "profiles.register_fail", { reason: (r && r.reason) || "error" })
        );
      })
      .catch((err) => {
        reze.server.error(`[ReZE Profiles] register error: ${err}`);
        const cur = getSamePlayer(playerId, origUserId);
        if (cur) cur.chat(i18n.t(cur.id, "profiles.register_fail", { reason: String(err) }));
      });
  }

  function cmdChatLogin(p, args) {
    if (args.length < 2) {
      p.chat(i18n.t(p.id, "profiles.usage_login"));
      return;
    }
    const waitSec = getLoginLockRemaining(p.id, p.ip);
    if (waitSec > 0) {
      p.chat(i18n.t(p.id, "profiles.login_throttled", { seconds: waitSec }));
      return;
    }
    const playerId = p.id;
    const origUserId = p.userId;
    const user = args[0];
    Promise.resolve(loginAccount(playerId, user, args.slice(1).join(" ")))
      .then((r) => {
        const cur = getSamePlayer(playerId, origUserId);
        if (!cur) return;
        cur.chat(
          r && r.ok
            ? i18n.t(cur.id, "profiles.login_ok", { user })
            : i18n.t(cur.id, "profiles.login_fail", { reason: (r && r.reason) || "error" })
        );
      })
      .catch((err) => {
        reze.server.error(`[ReZE Profiles] login error: ${err}`);
        const cur = getSamePlayer(playerId, origUserId);
        if (cur) cur.chat(i18n.t(cur.id, "profiles.login_fail", { reason: String(err) }));
      });
  }

  function cmdChatChangePass(p, args) {
    if (args.length < 2) {
      p.chat(i18n.t(p.id, "profiles.usage_changepass"));
      return;
    }
    const playerId = p.id;
    const origUserId = p.userId;
    Promise.resolve(changePassword(playerId, args[0], args.slice(1).join(" ")))
      .then((r) => {
        const cur = getSamePlayer(playerId, origUserId);
        if (!cur) return;
        cur.chat(
          r && r.ok
            ? i18n.t(cur.id, "profiles.changepass_ok")
            : i18n.t(cur.id, "profiles.changepass_fail", { reason: (r && r.reason) || "error" })
        );
      })
      .catch((err) => {
        reze.server.error(`[ReZE Profiles] changepass error: ${err}`);
        const cur = getSamePlayer(playerId, origUserId);
        if (cur) cur.chat(i18n.t(cur.id, "profiles.changepass_fail", { reason: String(err) }));
      });
  }

  function printProfileSummary(p, target) {
    const profile = getProfileForPlayerId(target.id);
    if (!profile) {
      p.chat(i18n.t(p.id, "profiles.no_profile"));
      return;
    }
    const eco = profile.economy || {};
    const rpg = profile.rpg || {};
    const career = profile.career || {};
    const secs = Math.floor(Number(profile.playtimeSec) || 0);
    const playtime = `${Math.floor(secs / 3600)}h ${Math.floor((secs % 3600) / 60)}m ${secs % 60}s`;
    const locked = isProfileLocked(profile);
    const acc = locked
      ? i18n.t(p.id, "profiles.account_locked", { user: profile.account.username })
      : i18n.t(p.id, "profiles.account_unlocked");
    p.chat(i18n.t(p.id, "profiles.header", { name: profile.lastName, id: profile.profileId }));
    p.chat(
      i18n.t(p.id, "profiles.line_level", {
        level: eco.level ?? 1,
        xp: eco.xp ?? 0,
        ap: eco.credits ?? 0,
        playtime,
      })
    );
    p.chat(
      i18n.t(p.id, "profiles.line_account", {
        account: acc,
        humanSp: rpg.bonusHumanSp ?? 0,
        humanNodes: (rpg.humanAllocated || []).length,
        zombieSp: rpg.bonusZombieSp ?? 0,
        zombieNodes: (rpg.zombieAllocated || []).length,
      })
    );
    p.chat(
      i18n.t(p.id, "profiles.line_career", {
        escapes: career.escapes ?? 0,
        kills: career.kills ?? 0,
        headshots: career.headshots ?? 0,
        assists: career.assists ?? 0,
        infects: career.infects ?? 0,
        bestInfects: career.bestRoundInfects ?? 0,
        bosses: career.bossKills ?? 0,
        damage: career.totalDamage ?? 0,
        feats: (profile.featsUnlocked || []).length,
      })
    );
  }

  function cmdChatTop(p, args) {
    const metric = (args[0] || "level").toLowerCase();
    const lb = getLeaderboard(metric, 5);
    if (lb.length === 0) {
      p.chat(i18n.t(p.id, "profiles.no_profiles_yet"));
      return;
    }
    p.chat(i18n.t(p.id, "profiles.top_header", { metric }));
    lb.forEach((e, i) => {
      const val =
        metric === "escapes"
          ? e.escapes
          : metric === "infects"
            ? e.infects
            : metric === "bosses"
              ? e.bossKills
              : metric === "damage"
                ? e.totalDamage
                : metric === "xp"
                  ? e.xp
                  : e.level;
      p.chat(
        i18n.t(p.id, "profiles.top_row", {
          rank: i + 1,
          name: e.name,
          value: val,
          level: e.level,
          xp: e.xp,
        })
      );
    });
  }

  trackSub(core.on("econ_load_pre", (ev) => {
    const p = reze.players.byId(ev.playerId);
    if (!p || p.bot || p.hltv) return;
    const profile = resolvePlayerProfile(p);
    if (!profile) return;
    ev.credits = profile.economy.credits;
    ev.xp = profile.economy.xp;
    ev.cancel();
  }));

  trackSub(core.on("econ_save_pre", (ev) => {
    let profile = null;
    const pid = slotToProfile.get(ev.playerId);
    if (pid) profile = getCachedProfile(pid) || null;
    if (!profile) {
      const lastPid = lastBoundProfile.get(ev.playerId);
      if (lastPid) {
        profile = getCachedProfile(lastPid) || loadProfileFile(lastPid);
        lastBoundProfile.delete(ev.playerId);
      }
    }
    if (!profile) {
      const p = reze.players.byId(ev.playerId);
      if (!p || !p.connected || p.bot || p.hltv) return;
      profile = resolvePlayerProfile(p);
    }
    if (!profile) return;
    profile.economy = {
      credits: Math.floor(Number(ev.credits) || 0),
      xp: Math.floor(Number(ev.xp) || 0),
      level: Math.max(1, Math.floor(Number(ev.level) || 1)),
    };
    markDirty(profile.profileId);
    saveProfileNow(profile);
    ev.cancel();
  }));

  trackSub(reze.on("player_putinserver", (p) => {
    lastBoundProfile.delete(p.id);
    resolvePlayerProfile(p);
  }));

  trackSub(reze.on("player_disconnect", (ev) => {
    const pid = slotToProfile.get(ev.playerId);
    if (!pid) return;
    lastBoundProfile.set(ev.playerId, pid);
    slotToProfile.delete(ev.playerId);
    // Sync dirty economy fields first so disconnect emits a single durable write
    // containing updated credits, XP, level, and playtimeSec.
    const savedViaEconomy =
      typeof savePlayerEconomy === "function" && Boolean(savePlayerEconomy(ev.playerId));
    if (!savedViaEconomy) {
      const profile = getCachedProfile(pid);
      if (profile) saveProfileNow(profile);
    }
  }));

  trackSub(reze.on("map_end", () => {
    for (const pid of slotToProfile.values()) {
      markDirty(pid);
    }
    if (typeof savePlayerEconomy === "function") {
      for (const slot of slotToProfile.keys()) {
        savePlayerEconomy(slot);
      }
    }
    flushAllProfiles(0);
    if (typeof reze.server?.flushFileWrites === "function") {
      reze.server.flushFileWrites();
    }
  }));

  let tickCount = 0;
  trackSub(core.on("tick_1hz", () => {
    tickCount++;
    for (const [slot, pid] of slotToProfile) {
      const p = reze.players.byId(slot);
      if (!p || !p.connected || p.bot || p.hltv) continue;
      const profile = getCachedProfile(pid);
      if (profile) {
        // Intentionally skip markDirty here to avoid idle periodic writes;
        // playtimeSec persists on disconnect, map_end, and reload snapshots.
        profile.playtimeSec = (profile.playtimeSec || 0) + 1;
      }
    }
    if (tickCount % 10 === 0) flushAllProfiles(6);
  }));

  reze.registerCommand("reze_profile_backup", () => {
    const r = backupAllProfiles();
    log(`backup ${r.ok ? "ok" : "empty/failed"}: ${r.count} profile(s) -> ${r.backupDir}`);
  });
  reze.registerCommand("reze_profile_resetpass", (args) => {
    const target = args[0] || "";
    Promise.resolve(resetPassword(target, args.slice(1).join(" ")))
      .then((r) => log(`resetpass '${target}': ${r && r.ok ? "ok" : `failed (${(r && r.reason) || "error"})`}`))
      .catch((err) => log(`resetpass '${target}': failed (${err})`));
  });
  reze.registerCommand("reze_profile_merge", (args) => {
    const r = mergeProfiles(args[0] || "", args[1] || "");
    log(
      `merge '${args[0] || ""}' -> '${args[1] || ""}': ${r.ok ? `ok (${r.targetProfileId})` : `failed (${r.reason})`}`
    );
  });
  reze.registerCommand("reze_profile_inspect", (args) => {
    const profile = findProfileByKey(args[0] || "");
    if (!profile) {
      log(`inspect '${args[0] || ""}': not found`);
      return;
    }
    reze.server.print(JSON.stringify(profile, null, 2));
  });

  trackSub(core.on("show_top_players", (ev) => {
    const p = ev && ev.playerId ? reze.players.byId(ev.playerId) : null;
    if (p && p.connected) cmdChatTop(p, []);
  }));

  trackSub(reze.on("client_command", (ev) => {
    const p = ev.player;
    if (!p || !p.connected || p.bot || p.hltv) return;
    const cmd = (ev.command || "").toLowerCase();
    if (cmd !== "say" && cmd !== "say_team") return;
    const text = stripQuotes(String(ev.args || "")).trim();
    if (!text.startsWith("/") && !text.startsWith("!")) return;
    const parts = text.slice(1).split(/\s+/).filter(Boolean);
    const name = (parts[0] || "").toLowerCase();
    if (
      name !== "register" &&
      name !== "login" &&
      name !== "changepass" &&
      name !== "profile" &&
      name !== "top"
    ) return;
    ev.cancel();
    const args = parts.slice(1);
    if (name === "register") {
      cmdChatRegister(p, args);
    } else if (name === "login") {
      cmdChatLogin(p, args);
    } else if (name === "changepass") {
      cmdChatChangePass(p, args);
    } else if (name === "profile") {
      const target = args.length > 0 ? findPlayerByArg(args[0]) : p;
      if (!target) {
        p.chat(i18n.t(p.id, "profiles.player_not_found", { query: args[0] }));
        return;
      }
      printProfileSummary(p, target);
    } else if (name === "top") {
      cmdChatTop(p, args);
    }
  }));

  return () => {
    while (unsubs.length > 0) {
      const fn = unsubs.pop();
      if (typeof fn === "function") fn();
    }
  };
}
