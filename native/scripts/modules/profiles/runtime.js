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

  function cmdChatRegister(p, args) {
    if (args.length < 2) {
      p.chat("^4[ReZE]^1 Usage: /register <user> <pass>");
      return;
    }
    const r = registerAccount(p.id, args[0], args.slice(1).join(" "));
    p.chat(
      r.ok
        ? `^4[ReZE]^1 Account ^3${args[0]}^1 registered. Auto-login token set.`
        : `^4[ReZE]^1 Register failed: ^3${r.reason}^1`
    );
  }

  function cmdChatLogin(p, args) {
    if (args.length < 2) {
      p.chat("^4[ReZE]^1 Usage: /login <user> <pass>");
      return;
    }
    const waitSec = getLoginLockRemaining(p.id, p.ip);
    if (waitSec > 0) {
      p.chat(`^4[ReZE]^1 Login blocked: too many failed attempts — try again in ^3${waitSec}s^1.`);
      return;
    }
    const r = loginAccount(p.id, args[0], args.slice(1).join(" "));
    p.chat(
      r.ok
        ? `^4[ReZE]^1 Logged in as ^3${args[0]}^1 — profile loaded.`
        : `^4[ReZE]^1 Login failed: ^3${r.reason}^1`
    );
  }

  function cmdChatChangePass(p, args) {
    if (args.length < 2) {
      p.chat("^4[ReZE]^1 Usage: /changepass <oldpass> <newpass>");
      return;
    }
    const r = changePassword(p.id, args[0], args.slice(1).join(" "));
    p.chat(
      r.ok
        ? "^4[ReZE]^1 Password changed. A fresh auto-login token was set."
        : `^4[ReZE]^1 Change password failed: ^3${r.reason}^1`
    );
  }

  function printProfileSummary(p, target) {
    const profile = getProfileForPlayerId(target.id);
    if (!profile) {
      p.chat("^4[ReZE]^1 No profile bound for that player.");
      return;
    }
    const eco = profile.economy || {};
    const rpg = profile.rpg || {};
    const career = profile.career || {};
    const secs = Math.floor(Number(profile.playtimeSec) || 0);
    const playtime = `${Math.floor(secs / 3600)}h ${Math.floor((secs % 3600) / 60)}m ${secs % 60}s`;
    const locked = isProfileLocked(profile);
    const acc = locked ? `locked (${profile.account.username})` : "unlocked";
    p.chat(`^4[ReZE]^1 Profile ^3${profile.lastName}^1 [${profile.profileId}]`);
    p.chat(
      `^1 Level ^4${eco.level ?? 1}^1 | XP ^4${eco.xp ?? 0}^1 | AP ^4${eco.credits ?? 0}^1 | Playtime ^4${playtime}^1`
    );
    p.chat(
      `^1 Account: ^3${acc}^1 | SP human ^4${rpg.bonusHumanSp ?? 0}^1 (${(rpg.humanAllocated || []).length} nodes) | zombie ^4${rpg.bonusZombieSp ?? 0}^1 (${(rpg.zombieAllocated || []).length} nodes)`
    );
    p.chat(
      `^1 Career: escapes ^4${career.escapes ?? 0}^1 | kills ^4${career.kills ?? 0}^1 (HS ^4${career.headshots ?? 0}^1) | assists ^4${career.assists ?? 0}^1 | infects ^4${career.infects ?? 0}^1 (best ^4${career.bestRoundInfects ?? 0}^1) | bosses ^4${career.bossKills ?? 0}^1 | dmg ^4${career.totalDamage ?? 0}^1 | feats ^4${(profile.featsUnlocked || []).length}^1`
    );
  }

  function cmdChatTop(p, args) {
    const metric = (args[0] || "level").toLowerCase();
    const lb = getLeaderboard(metric, 5);
    if (lb.length === 0) {
      p.chat("^4[ReZE]^1 No profiles yet.");
      return;
    }
    p.chat(`^4[ReZE]^1 Top 5 by ^3${metric}^1:`);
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
      p.chat(`^3 ${i + 1}.^1 ${e.name} — ^4${val}^1 (Lv ${e.level}, ${e.xp} XP)`);
    });
  }

  core.on("econ_load_pre", (ev) => {
    const p = reze.players.byId(ev.playerId);
    if (!p || p.bot || p.hltv) return;
    const profile = resolvePlayerProfile(p);
    if (!profile) return;
    ev.credits = profile.economy.credits;
    ev.xp = profile.economy.xp;
    ev.cancel();
  });

  core.on("econ_save_pre", (ev) => {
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
  });

  reze.on("player_putinserver", (p) => {
    lastBoundProfile.delete(p.id);
    resolvePlayerProfile(p);
  });

  reze.on("player_disconnect", (ev) => {
    const pid = slotToProfile.get(ev.playerId);
    if (!pid) return;
    const profile = getCachedProfile(pid);
    if (profile) saveProfileNow(profile);
    lastBoundProfile.set(ev.playerId, pid);
    slotToProfile.delete(ev.playerId);
  });

  reze.on("map_end", () => {
    flushAllProfiles(0);
  });

  reze.on("prepare_reload", () => {
    flushAllProfiles(0);
  });

  let tickCount = 0;
  core.on("tick_1hz", () => {
    tickCount++;
    for (const [slot, pid] of slotToProfile) {
      const p = reze.players.byId(slot);
      if (!p || !p.connected || p.bot || p.hltv) continue;
      const profile = getCachedProfile(pid);
      if (profile) {
        profile.playtimeSec = (profile.playtimeSec || 0) + 1;
        markDirty(pid);
      }
    }
    if (tickCount % 10 === 0) flushAllProfiles(6);
  });

  reze.registerCommand("reze_profile_backup", () => {
    const r = backupAllProfiles();
    log(`backup ${r.ok ? "ok" : "empty/failed"}: ${r.count} profile(s) -> ${r.backupDir}`);
  });
  reze.registerCommand("reze_profile_resetpass", (args) => {
    const r = resetPassword(args[0] || "", args.slice(1).join(" "));
    log(`resetpass '${args[0] || ""}': ${r.ok ? "ok" : `failed (${r.reason})`}`);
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

  core.on("show_top_players", (ev) => {
    const p = ev && ev.playerId ? reze.players.byId(ev.playerId) : null;
    if (p && p.connected) cmdChatTop(p, []);
  });

  reze.on("client_command", (ev) => {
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
        p.chat(`^4[ReZE]^1 Player '${args[0]}' not found.`);
        return;
      }
      printProfileSummary(p, target);
    } else if (name === "top") {
      cmdChatTop(p, args);
    }
  });
}
