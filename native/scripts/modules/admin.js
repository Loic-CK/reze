/**
 * ReZE Native — Admin Console Commands, Diagnostics & Paginated Menu (`modules/admin.js`)
 *
 * Native implementation + Native C++ BSP v30 upgrade:
 *  - Paginated in-game Admin Menu (`/zeadmin`, `!zeadmin`, `reze_admin`, and M Main Menu)
 *  - Server & admin console commands:
 *      `reze_infect <target>`
 *      `reze_human <target>`
 *      `reze_respawn <target> [human|zombie]`
 *      `reze_mode [mode_id|key|name|clear]`
 *      `reze_reload` (hot-reloads cascading JSON configs via `config.reloadConfig()`)
 *      `reze_status` (engine, director, registries, BSP v30 & 6-digit HP player table)
 *      `reze_entdump [filter|*] [page]` (powered by native C++ BSP v30 entity graph + live entities; paginated in-game)
 */

import * as reze from "reze";
import * as cfg from "../core/config.js";
import * as core from "../core/engine.js";
import * as classes from "./classes.js";
import * as director from "./director.js";
import * as econ from "./economy.js";
import * as shop from "./shop.js";
import * as mapprofile from "./mapprofile.js";
import * as zoneEditor from "./zone_editor.js";

const DEFAULT_DUMP_CLASSES = [
  "func_button",
  "trigger_once",
  "trigger_multiple",
  "game_text",
  "func_breakable",
  "multi_manager",
];

let initialized = false;
let adminSteamIds = new Set();
let usersIniBySteam = new Map(); // UPPER STEAMID -> array of entries { identity, flags, password, noPassCheck, caseSensitive }
let usersIniByIp = new Map();    // ip -> array of entries
let usersIniByName = new Map();  // lower name -> array of entries
let requiredAdminFlag = "e";
let requiredConfigFlag = "h";
let allowLocalHost = false;
let passwordField = "_pw";
let allowNameNoPassword = false; // admin.allow_name_no_password (cached in loadAdminConfig)

// ============================================================================
// Admin Authorization & Output Helpers
// ============================================================================

function parseUsersIni(content) {
  if (!content) return;
  const lines = String(content).split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith(";") || line.startsWith("//") || line.startsWith("#")) {
      continue;
    }
    const fields = tokenizeArgs(line);
    if (fields.length < 3) continue;

    const identity = String(fields[0] || "").trim();
    const password = String(fields[1] || "");
    const accessFlags = String(fields[2] || "").trim().toLowerCase();
    const connFlags = String(fields[3] || "").trim().toLowerCase();
    if (!identity || !accessFlags || accessFlags === "z") continue;

    const entry = {
      identity,
      flags: accessFlags,
      password,
      noPassCheck: connFlags.includes("e"),
      caseSensitive: connFlags.includes("k"),
    };

    if (connFlags.includes("c") || /^STEAM_|^VALVE_|^BOT$/i.test(identity)) {
      const key = identity.toUpperCase();
      if (!usersIniBySteam.has(key)) usersIniBySteam.set(key, []);
      usersIniBySteam.get(key).push(entry);
    } else if (connFlags.includes("d") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(identity)) {
      const key = identity.toLowerCase();
      if (!usersIniByIp.has(key)) usersIniByIp.set(key, []);
      usersIniByIp.get(key).push(entry);
    } else {
      // Plain-name entry: a passwordless ("e" flag) name match is name-spoofable,
      // so it is only honored when explicitly enabled via admin.allow_name_no_password
      if (connFlags.includes("e") && !allowNameNoPassword) {
        reze.server.print(
          `[ReZE Admin] Ignoring passwordless users.ini name entry '${identity}' (set admin.allow_name_no_password=true or use SteamID/password)`
        );
        continue;
      }
      const key = identity.toLowerCase();
      if (!usersIniByName.has(key)) usersIniByName.set(key, []);
      usersIniByName.get(key).push(entry);
    }
  }
}

function loadAdminConfig() {
  const list = cfg.get("admin.steamids", cfg.get("admin.admins", []));
  adminSteamIds = new Set();
  if (Array.isArray(list)) {
    for (const entry of list) {
      const s = String(entry || "").trim().toUpperCase();
      if (s) adminSteamIds.add(s);
    }
  }

  // AMXX reze_shop.sma:216-219 / reze_admin.sma:88: fall back to admin.flag_general
  requiredAdminFlag = String(cfg.get("admin.flag", cfg.get("admin.flag_general", "e")) || "e").trim().toLowerCase();
  requiredConfigFlag = String(cfg.get("admin.config_flag", "h") || "h").trim().toLowerCase();
  // Secure default: loopback clients are NOT admins unless explicitly opted in
  allowLocalHost = cfg.get("admin.allow_local_host", false) === true;
  passwordField = String(cfg.get("admin.password_field", "_pw") || "_pw").trim() || "_pw";
  // Secure default: passwordless users.ini NAME entries are disabled unless opted in
  allowNameNoPassword = cfg.get("admin.allow_name_no_password", false) === true;

  // Parse AMXX-compatible users.ini so admins keep flags in 100% standalone mode
  usersIniBySteam = new Map();
  usersIniByIp = new Map();
  usersIniByName = new Map();
  for (const relPath of [
    "addons/amxmodx/configs/users.ini",
    "addons/reze/configs/users.ini",
  ]) {
    if (reze.server.fileExists(relPath)) {
      parseUsersIni(reze.server.readFile(relPath));
    }
  }
}

function flagsMatch(userFlags, reqFlags) {
  if (!userFlags) return false;
  if (userFlags.includes("l")) return true; // RCON super-flag
  const needed = reqFlags || requiredAdminFlag || "e";
  for (let i = 0; i < needed.length; i++) {
    if (userFlags.includes(needed[i])) return true;
  }
  return false;
}

function classesFlagsBitsToString(bits) {
  let s = "";
  for (let i = 0; i < 26; i++) {
    if (bits & (1 << i)) s += String.fromCharCode(97 + i);
  }
  return s;
}

// AMXX users.ini entry vs. live player: identity match + password verification
// (unless the entry carries the "e" no-password flag).
function entryMatchesPlayer(p, entry, isNameEntry = false) {
  if (!entry || !entry.flags) return false;
  if (isNameEntry && entry.caseSensitive && String(p.name || "").trim() !== entry.identity) {
    return false;
  }
  // AMXX "e" flag: no password check — but never for plain-name entries unless
  // admin.allow_name_no_password is enabled (defense-in-depth vs name spoofing)
  if (entry.noPassCheck && !(isNameEntry && !allowNameNoPassword)) return true;
  return (
    entry.password.length > 0 &&
    typeof p.getInfoKey === "function" &&
    p.getInfoKey(passwordField) === entry.password
  );
}

function getUserFlagString(id) {
  const p = reze.players.byId(id);
  if (!p || !p.connected) return "";
  const auth = String(p.authId || "").trim().toUpperCase();
  if (auth && usersIniBySteam.has(auth)) {
    for (const entry of usersIniBySteam.get(auth)) {
      if (entryMatchesPlayer(p, entry)) return entry.flags;
    }
  }
  const ip = String(p.ip || "").split(":")[0].trim().toLowerCase();
  if (ip && usersIniByIp.has(ip)) {
    for (const entry of usersIniByIp.get(ip)) {
      if (entryMatchesPlayer(p, entry)) return entry.flags;
    }
  }
  const nameLower = String(p.name || "").trim().toLowerCase();
  if (nameLower && usersIniByName.has(nameLower)) {
    for (const entry of usersIniByName.get(nameLower)) {
      if (entryMatchesPlayer(p, entry, true)) return entry.flags;
    }
  }
  return "";
}

// AMXX semantics for restricted classes: (get_user_flags(id) & flags) == flags (ALL bits required)
export function hasAllFlags(id, reqFlags) {
  if (id === 0) return true; // Server / RCON console
  if (!reqFlags) return true;
  const p = reze.players.byId(id);
  if (!p || !p.connected || p.bot || p.hltv) return false;
  const auth = String(p.authId || "").trim().toUpperCase();
  if (auth && adminSteamIds.has(auth)) return true;
  const userFlags = getUserFlagString(id);
  if (!userFlags) {
    if (allowLocalHost) {
      const ip = String(p.ip || "").split(":")[0].trim().toLowerCase();
      if (ip === "127.0.0.1" || ip === "loopback" || ip === "::1") return true;
    }
    return false;
  }
  if (userFlags.includes("l")) return true; // RCON super-flag
  for (let i = 0; i < reqFlags.length; i++) {
    if (!userFlags.includes(reqFlags[i])) return false;
  }
  return true;
}

export function isAdmin(id, reqFlag = null) {
  if (id === 0) return true; // Server / RCON console always has full access
  const p = reze.players.byId(id);
  if (!p || !p.connected || p.bot || p.hltv) return false;

  const auth = String(p.authId || "").trim().toUpperCase();
  if (auth && adminSteamIds.has(auth)) return true;

  const needed = reqFlag || requiredAdminFlag;
  const userFlags = getUserFlagString(id);
  if (userFlags && flagsMatch(userFlags, needed)) return true;

  if (allowLocalHost) {
    const ip = String(p.ip || "").split(":")[0].trim().toLowerCase();
    if (ip === "127.0.0.1" || ip === "loopback" || ip === "::1") {
      return true;
    }
  }

  return false;
}

function outPrint(actorId, line) {
  if (actorId === 0) {
    reze.server.print(`${line}\n`);
  } else {
    const p = reze.players.byId(actorId);
    if (p && p.connected) {
      p.consolePrint(`${line}\n`);
    }
  }
}

function getActorName(actorId) {
  if (actorId === 0) return "SERVER";
  const p = reze.players.byId(actorId);
  return p && p.connected && p.name ? p.name : `Admin #${actorId}`;
}

function stripQuotes(s) {
  const t = String(s || "").trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function tokenizeArgs(raw) {
  const tokens = [];
  const s = String(raw || "");
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (i >= s.length) break;
    if (s[i] === '"') {
      i++;
      const start = i;
      while (i < s.length && s[i] !== '"') i++;
      tokens.push(s.slice(start, i));
      if (i < s.length) i++;
    } else {
      const start = i;
      while (i < s.length && !/\s/.test(s[i])) i++;
      tokens.push(s.slice(start, i));
    }
  }
  return tokens;
}

function resolveTargetPlayer(actorId, arg, onlyAlive = false) {
  const q = stripQuotes(arg);
  if (!q) return null;

  const all = reze.players.all().filter((p) => p.connected && !p.hltv);
  let match = null;

  if (q.startsWith("#")) {
    const uid = Number(q.slice(1));
    if (Number.isFinite(uid)) {
      match = all.find((p) => p.userId === uid) || null;
    }
  }

  if (!match && /^\d+$/.test(q)) {
    const slot = Number(q);
    match = all.find((p) => p.id === slot) || all.find((p) => p.userId === slot) || null;
  }

  if (!match) {
    const lower = q.toLowerCase();
    match = all.find((p) => p.name.toLowerCase() === lower) || null;
    if (!match) {
      const partial = all.filter((p) => p.name.toLowerCase().includes(lower));
      if (partial.length === 1) {
        match = partial[0];
      } else if (partial.length > 1) {
        outPrint(actorId, `[ReZE] Multiple players match '${q}'. Be more specific or use #userid.`);
        return null;
      }
    }
  }

  if (!match) {
    outPrint(actorId, `[ReZE] No player matching '${q}' found.`);
    return null;
  }

  if (onlyAlive && !match.alive) {
    outPrint(actorId, `[ReZE] Player '${match.name}' is not alive.`);
    return null;
  }

  return match;
}

function resolveModeArg(arg) {
  const modes = core.getModes();
  if (!modes || modes.length === 0) return null;

  const q = stripQuotes(arg);
  if (/^\d+$/.test(q)) {
    const idx = Number(q);
    if (idx >= 0 && idx < modes.length) return modes[idx];
  }

  const lower = q.toLowerCase();
  const exact = modes.find(
    (m) => m.key.toLowerCase() === lower || m.name.toLowerCase() === lower
  );
  if (exact) return exact;

  return (
    modes.find(
      (m) => m.key.toLowerCase().includes(lower) || m.name.toLowerCase().includes(lower)
    ) || null
  );
}

function getStateName(state) {
  switch (state) {
    case core.State.WAITING:
      return "WAITING";
    case core.State.WARMUP:
      return "WARMUP";
    case core.State.COUNTDOWN:
      return "COUNTDOWN";
    case core.State.ACTIVE:
      return "ACTIVE";
    case core.State.ROUND_END:
      return "ROUND_END";
    default:
      return "UNKNOWN";
  }
}

function padRight(str, width) {
  const s = String(str ?? "");
  return s.length >= width ? s : s + " ".repeat(width - s.length);
}

function padLeft(str, width) {
  const s = String(str ?? "");
  return s.length >= width ? s : " ".repeat(width - s.length) + s;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function safeClassName(id) {
  try {
    const cls = classes.getPlayerClass(id);
    if (!cls) return "-";
    if (typeof cls === "string") return cls || "-";
    return cls.name || cls.key || "-";
  } catch (_err) {
    return "-";
  }
}

function safePlayerStat(player, statKey, fallback) {
  try {
    const v = classes.getStat(player.id, statKey);
    if (typeof v === "number" && Number.isFinite(v) && v !== 0) return v;
  } catch (_err) {
    // fallback below
  }
  return fallback;
}

// ============================================================================
// Admin Command Implementations (Shared by Server Console & In-Game Admins)
// ============================================================================

function cmdInfect(actorId, args) {
  if (!isAdmin(actorId)) {
    outPrint(actorId, "[ReZE] You do not have access to this command.");
    return;
  }
  if (!args || args.length < 1) {
    outPrint(actorId, "Usage: reze_infect <name|#userid|slot>");
    return;
  }

  const target = resolveTargetPlayer(actorId, args[0], true);
  if (!target) return;

  if (core.isZombie(target.id)) {
    outPrint(actorId, "[ReZE] Target is already a zombie.");
    return;
  }

  if (core.infect(target.id, 0, core.InfectReason.ADMIN, false)) {
    const adminName = getActorName(actorId);
    reze.hud.chat(0, `^4[ReZE]^1 Admin ^3${adminName}^1 infected ^3${target.name}^1.`);
    outPrint(actorId, `[ReZE] Infected ${target.name}.`);
  } else {
    outPrint(actorId, "[ReZE] Infection was blocked or invalid.");
  }
}

function cmdHumanize(actorId, args) {
  if (!isAdmin(actorId)) {
    outPrint(actorId, "[ReZE] You do not have access to this command.");
    return;
  }
  if (!args || args.length < 1) {
    outPrint(actorId, "Usage: reze_human <name|#userid|slot>");
    return;
  }

  const target = resolveTargetPlayer(actorId, args[0], true);
  if (!target) return;

  if (core.isHuman(target.id)) {
    outPrint(actorId, "[ReZE] Target is already a human.");
    return;
  }

  if (core.humanize(target.id, core.HumanReason.ADMIN)) {
    const adminName = getActorName(actorId);
    reze.hud.chat(0, `^4[ReZE]^1 Admin ^3${adminName}^1 humanized ^3${target.name}^1.`);
    outPrint(actorId, `[ReZE] Humanized ${target.name}.`);
  } else {
    outPrint(actorId, "[ReZE] Humanization was blocked or invalid.");
  }
}

function cmdRespawn(actorId, args) {
  if (!isAdmin(actorId)) {
    outPrint(actorId, "[ReZE] You do not have access to this command.");
    return;
  }
  if (!args || args.length < 1) {
    outPrint(actorId, "Usage: reze_respawn <name|#userid|slot> [human|zombie]");
    return;
  }

  const target = resolveTargetPlayer(actorId, args[0], false);
  if (!target) return;

  let asZombie = true;
  const teamArg = args.length >= 2 ? stripQuotes(args[1]).toLowerCase() : "";
  if (teamArg) {
    if (teamArg === "human" || teamArg === "h" || teamArg === "ct") {
      asZombie = false;
    } else if (teamArg === "zombie" || teamArg === "z" || teamArg === "t") {
      asZombie = true;
    }
  } else {
    const st = core.getState();
    if (st === core.State.COUNTDOWN || st === core.State.WARMUP || st === core.State.WAITING) {
      asZombie = false;
    }
  }

  if (core.respawn(target.id, asZombie)) {
    const adminName = getActorName(actorId);
    const label = asZombie ? "Zombie" : "Human";
    reze.hud.chat(
      0,
      `^4[ReZE]^1 Admin ^3${adminName}^1 respawned ^3${target.name}^1 as ^4${label}^1.`
    );
    outPrint(actorId, `[ReZE] Respawned ${target.name} as ${label}.`);
  } else {
    outPrint(actorId, "[ReZE] Failed to respawn target.");
  }
}

function cmdMode(actorId, args) {
  if (!isAdmin(actorId)) {
    outPrint(actorId, "[ReZE] You do not have access to this command.");
    return;
  }

  const modes = core.getModes();
  if (!args || args.length < 1) {
    const cur = core.getCurrentMode();
    const next = typeof core.getNextMode === "function" ? core.getNextMode() : null;
    outPrint(actorId, `=== ReZE Round Modes (${modes.length} registered) ===`);
    for (const m of modes) {
      const activeTag = cur && cur.id === m.id ? " (ACTIVE)" : "";
      const nextTag = next && next.id === m.id ? " (NEXT)" : "";
      outPrint(actorId, `  [${m.id}] ${padRight(m.key, 16)}  ${m.name}${activeTag}${nextTag}`);
    }
    outPrint(actorId, "Usage: reze_mode <mode_id|key|name|clear>");
    return;
  }

  const arg = stripQuotes(args[0]).toLowerCase();
  if (arg === "clear" || arg === "auto" || arg === "none") {
    core.setNextMode(-1);
    outPrint(actorId, "[ReZE] Cleared forced next round mode (back to automatic selection).");
    return;
  }

  const found = resolveModeArg(args[0]);
  if (!found) {
    outPrint(actorId, `[ReZE] Unknown round mode '${args[0]}'. Run 'reze_mode' with no args to list modes.`);
    return;
  }

  if (core.setNextMode(found.id)) {
    const adminName = getActorName(actorId);
    reze.hud.chat(
      0,
      `^4[ReZE]^1 Admin ^3${adminName}^1 queued next round mode: ^4${found.name}^1.`
    );
    outPrint(actorId, `[ReZE] Queued next round mode: [${found.id}] ${found.name}.`);
  } else {
    outPrint(actorId, `[ReZE] Failed to queue round mode ${found.id}.`);
  }
}

function cmdReload(actorId) {
  if (!isAdmin(actorId, requiredConfigFlag)) {
    outPrint(actorId, "[ReZE] You do not have access to this command.");
    return;
  }

  const ok = cfg.reloadConfig();
  const rev = cfg.getRevision();
  if (ok !== false) {
    const adminName = getActorName(actorId);
    outPrint(actorId, `[ReZE] Config hot-reloaded successfully (revision #${rev}).`);
    reze.hud.chat(
      0,
      `^4[ReZE]^1 Config hot-reloaded by ^3${adminName}^1 (rev ^4#${rev}^1).`
    );
  } else {
    outPrint(actorId, `[ReZE] Config reload completed with errors (revision #${rev}). Check server log.`);
  }
}

function cmdStatus(actorId) {
  if (!isAdmin(actorId)) {
    outPrint(actorId, "[ReZE] You do not have access to this command.");
    return;
  }

  const mapName = reze.server.mapName || "(unknown)";
  const api = reze.server.apiVersions;
  const rev = cfg.getRevision();
  const state = core.getState();
  const stateName = getStateName(state);
  const roundNum = core.getRoundNumber();
  const roundElapsed = typeof core.getRoundElapsed === "function" ? core.getRoundElapsed() : reze.server.roundElapsed;
  const stateLeft = core.getStateTimeLeft();
  const curMode = core.getCurrentMode();
  const nextMode = typeof core.getNextMode === "function" ? core.getNextMode() : null;
  const counts = core.getCounts();

  outPrint(actorId, "================ ReZE Engine Status ================");
  outPrint(
    actorId,
    `Version      : Native v${reze.server.version} (ReHLDS ${api.rehldsMajor}.${api.rehldsMinor} / ReGameDLL ${api.regameMajor}.${api.regameMinor}) | Map: ${mapName} | Config Rev: #${rev}`
  );
  outPrint(
    actorId,
    `State        : ${stateName} | Round: #${roundNum} | Elapsed: ${roundElapsed.toFixed(1)}s | StateLeft: ${stateLeft.toFixed(1)}s`
  );
  outPrint(
    actorId,
    `Round Mode   : ${curMode ? `${curMode.name} (id=${curMode.id})` : "None (id=-1)"} | Next: ${nextMode ? nextMode.name : "Auto"}`
  );
  outPrint(
    actorId,
    `Players      : Active=${counts.active} | Alive Humans=${counts.aliveHumans} | Alive Zombies=${counts.aliveZombies}`
  );

  // Director diagnostics
  const leaderId = director.getLeader();
  const leaderPlayer = leaderId > 0 ? reze.players.byId(leaderId) : null;
  const leaderName = leaderPlayer && leaderPlayer.connected ? leaderPlayer.name : "None";
  const semiMode = typeof director.getSemiclipMode === "function" ? director.getSemiclipMode() : reze.semiclip.getMode();
  const stage = director.getStage();
  const stageName = typeof director.getStageName === "function" ? director.getStageName() : `Stage ${stage}`;
  outPrint(
    actorId,
    `Director     : Stage=${stage} (${stageName || "default"}) | Semiclip=${semiMode === "off" ? "OFF" : "ON"} | Leader=${leaderName}`
  );

  const def = director.getDefendState();
  if (def && def.active && def.remaining > 0) {
    outPrint(actorId, `Defend Timer : ACTIVE [${def.label}] ${def.remaining.toFixed(1)}s left`);
  } else {
    outPrint(actorId, "Defend Timer : Inactive");
  }

  const boss = director.getBossState();
  if (boss && boss.active && boss.hp > 0) {
    outPrint(
      actorId,
      `Active Boss  : ${boss.name} (ent=${boss.ent}) ${Math.round(boss.hp)} / ${Math.round(boss.maxHp)} HP`
    );
  } else {
    outPrint(actorId, "Active Boss  : None");
  }

  // BSP v30 & Registries summary
  const bspData = reze.bsp.getMapData();
  const modesCount = core.getModes().length;
  let classesH = 0;
  let classesZ = 0;
  try {
    classesH = (classes.getClasses(core.Team.HUMAN) || []).length;
    classesZ = (classes.getClasses(core.Team.ZOMBIE) || []).length;
  } catch (_err) {
    // ignore if classes registry unavailable
  }
  const shopItems = shop.getItems().length;
  const shopSkills = shop.getSkills().length;

  outPrint(
    actorId,
    `Registries   : Modes=${modesCount} | Classes=${classesH + classesZ} (H:${classesH} Z:${classesZ}) | Shop=${shopItems} items, ${shopSkills} skills`
  );
  outPrint(
    actorId,
    `BSP v30      : valid=${bspData.valid} | entities=${bspData.entities.length} | objectives=${bspData.objectives.length} | parse=${bspData.parseTimeMs.toFixed(2)}ms`
  );
  const prof = mapprofile.getProfile();
  if (prof && prof.valid) {
    const profBalance = prof.balance || mapprofile.getBalance(prof);
    if (profBalance) {
      outPrint(
        actorId,
        `Map Profile  : win=${profBalance.winCondition} | stages=${(prof.stages || []).length} | escape=${profBalance.escapeCount} | spawns=${prof.spawns ? prof.spawns.count : 0} | difficulty=${profBalance.difficultyScore}`
      );
    }
  }

  // Connected players table with clean 6-digit HP formatting (handles 20,000+ HP cleanly!)
  const players = reze.players.all().filter((p) => p.connected && !p.hltv);
  if (players.length > 0) {
    outPrint(actorId, `---- Connected Players (${players.length}) ----`);
    const statSpeed = classes.Stat?.SPEED ?? "speed";
    const statGravity = classes.Stat?.GRAVITY ?? "gravity";
    const statKb = classes.Stat?.KNOCKBACK_TAKEN ?? "knockback_taken";

    for (const p of players) {
      const teamTag = core.isZombie(p.id) ? "ZM" : core.isHuman(p.id) ? "HM" : "SP";
      const aliveTag = p.alive ? "A" : "D";
      const hp = p.alive ? Math.round(p.health) : 0;
      const clsName = safeClassName(p.id);
      const spd = safePlayerStat(p, statSpeed, p.maxSpeed || 250);
      const grav = safePlayerStat(p, statGravity, p.gravity || 1.0);
      const kb = safePlayerStat(p, statKb, 1.0);
      const cr = econ.getCredits(p.id);
      const lvl = econ.getLevel(p.id);

      outPrint(
        actorId,
        `  #${padRight(p.userId, 2)} ${padRight(p.name.slice(0, 18), 18)} [${teamTag}/${aliveTag}] Class:${padRight(clsName.slice(0, 14), 14)} HP:${padRight(hp, 6)} Spd:${padLeft(Math.round(spd), 3)} Grav:${grav.toFixed(2)} KB:${kb.toFixed(2)} Lv:${lvl} Cr:${cr}`
      );
    }
  }

  outPrint(actorId, "====================================================");
}

function cmdEntDump(actorId, args) {
  if (!isAdmin(actorId, requiredConfigFlag)) {
    outPrint(actorId, "[ReZE] You do not have access to this command.");
    return;
  }

  let filterArg = args && args.length >= 1 ? stripQuotes(args[0]) : "";
  let pageArg = args && args.length >= 2 ? Number(stripQuotes(args[1])) : NaN;
  // `reze_entdump 2` (single numeric arg) means page 2 with a match-all filter
  if (args && args.length === 1 && /^\d+$/.test(filterArg)) {
    pageArg = Number(filterArg);
    filterArg = "";
  }
  // `*` / `all` are explicit match-all filters, e.g. `reze_entdump * 2`
  if (filterArg === "*" || filterArg.toLowerCase() === "all") {
    filterArg = "";
  }
  const filter = filterArg;
  const filterLower = filter.toLowerCase();
  const mapName = reze.server.mapName || "(unknown)";
  const bspData = reze.bsp.getMapData();

  // Collect every output line first: the server console gets the full dump,
  // in-game clients get a paginated view (see the bottom of this function).
  const lines = [];
  lines.push(
    `=== ReZE Entity Dump: ${mapName} (filter: '${filter || "all ZE entities"}') ===`
  );

  // Part 1: Native C++ BSP v30 Entity Graph (exact brush centroids & output chains!)
  let bspMatched = 0;
  if (bspData && bspData.valid && bspData.entities.length > 0) {
    lines.push(
      `-- BSP v30 Entity Graph (${bspData.entities.length} total, ${bspData.objectives.length} objectives, ${bspData.parseTimeMs.toFixed(2)}ms) --`
    );
    lines.push(
      `${padRight("BSP#", 5)} ${padRight("CLASSNAME", 18)} ${padRight("TARGETNAME", 22)} ${padRight("TARGET", 18)} ${padRight("CENTROID (x, y, z)", 24)} EXTRA`
    );

    for (const ent of bspData.entities) {
      const clsLower = (ent.classname || "").toLowerCase();
      const tnameLower = (ent.targetname || "").toLowerCase();
      const tgtLower = (ent.target || "").toLowerCase();
      const msgLower = (ent.message || "").toLowerCase();

      if (!filterLower) {
        if (!DEFAULT_DUMP_CLASSES.includes(clsLower)) continue;
      } else {
        if (
          !clsLower.includes(filterLower) &&
          !tnameLower.includes(filterLower) &&
          !tgtLower.includes(filterLower) &&
          !msgLower.includes(filterLower)
        ) {
          continue;
        }
      }

      const pos = ent.hasBrushBounds ? ent.centroid : ent.origin;
      const posStr = `(${padLeft(Math.round(pos.x), 6)}, ${padLeft(Math.round(pos.y), 6)}, ${padLeft(Math.round(pos.z), 6)})`;

      const extras = [];
      if (ent.message) extras.push(`msg="${ent.message}"`);
      if (clsLower === "func_breakable" || ent.health > 0) extras.push(`hp=${Math.round(ent.health)}`);
      if (ent.outputs && ent.outputs.length > 0) {
        const links = ent.outputs
          .slice(0, 4)
          .map((o) => (o.delaySec > 0 ? `${o.target}@${o.delaySec.toFixed(1)}s` : o.target))
          .join(",");
        extras.push(`out=[${links}${ent.outputs.length > 4 ? ",..." : ""}]`);
      }

      lines.push(
        `${padRight(ent.bspIndex, 5)} ${padRight(ent.classname, 18)} ${padRight(ent.targetname || "-", 22)} ${padRight(ent.target || "-", 18)} ${padRight(posStr, 24)} ${extras.join(" ")}`
      );
      bspMatched++;
    }

    if (bspData.objectives.length > 0) {
      lines.push(`-- Auto-Detected ZE Objectives (${bspData.objectives.length}) --`);
      for (const obj of bspData.objectives) {
        const tag = obj.isEscape ? "ESCAPE" : obj.defendSeconds > 0 ? `DEFEND ${obj.defendSeconds}s` : "OBJ";
        lines.push(
          `  #${obj.order} [${tag}] ${obj.classname} (${obj.targetname || "-"}) "${obj.label}" @ (${Math.round(obj.position.x)}, ${Math.round(obj.position.y)}, ${Math.round(obj.position.z)})`
        );
      }
    }
  }

  // Part 2: Live Runtime Entities (live HP, dynamic triggers, non-BSP spawns)
  let liveMatched = 0;
  const classesToScan = [];
  if (!filterLower) {
    classesToScan.push(...DEFAULT_DUMP_CLASSES);
  } else {
    const matchedDefaults = DEFAULT_DUMP_CLASSES.filter((c) => c.includes(filterLower));
    if (matchedDefaults.length > 0) {
      classesToScan.push(...matchedDefaults);
    } else {
      // Try exact classname first, else scan default ZE classes with substring filter
      const direct = reze.entities.findByClass(filter);
      if (direct.length > 0) {
        classesToScan.push(filter);
      } else {
        classesToScan.push(...DEFAULT_DUMP_CLASSES);
      }
    }
  }

  const subFilter =
    filterLower &&
    !DEFAULT_DUMP_CLASSES.some((c) => c.includes(filterLower)) &&
    classesToScan[0] !== filter
      ? filterLower
      : "";

  const liveLines = [];
  for (const cls of classesToScan) {
    const ents = reze.entities.findByClass(cls);
    for (const e of ents) {
      if (!e || !e.valid) continue;
      const tname = e.targetname || "";
      const tgt = e.target || "";
      const msg = e.message || "";
      if (
        subFilter &&
        !tname.toLowerCase().includes(subFilter) &&
        !tgt.toLowerCase().includes(subFilter) &&
        !msg.toLowerCase().includes(subFilter)
      ) {
        continue;
      }

      let pos = e.origin;
      if (pos.x === 0 && pos.y === 0 && pos.z === 0) {
        pos = {
          x: (e.mins.x + e.maxs.x) * 0.5,
          y: (e.mins.y + e.maxs.y) * 0.5,
          z: (e.mins.z + e.maxs.z) * 0.5,
        };
      }
      const posStr = `(${padLeft(Math.round(pos.x), 6)}, ${padLeft(Math.round(pos.y), 6)}, ${padLeft(Math.round(pos.z), 6)})`;
      let extra = "";
      if (cls === "game_text" && msg) extra = `msg="${msg}"`;
      else if (cls === "func_breakable") extra = `hp=${Math.round(e.health)}`;

      liveLines.push(
        `${padRight(e.id, 5)} ${padRight(cls, 18)} ${padRight(tname || "-", 22)} ${padRight(tgt || "-", 18)} ${padRight(posStr, 24)} ${extra}`
      );
      liveMatched++;
    }
  }

  lines.push(`-- Live Runtime Entities (${liveMatched} matching) --`);
  if (liveLines.length > 0) {
    lines.push(
      `${padRight("ENT", 5)} ${padRight("CLASSNAME", 18)} ${padRight("TARGETNAME", 22)} ${padRight("TARGET", 18)} ${padRight("ORIGIN (x, y, z)", 24)} EXTRA`
    );
    for (const line of liveLines) {
      lines.push(line);
    }
  }

  lines.push(`=== Total matching: BSP=${bspMatched} | Live=${liveMatched} ===`);
  lines.push(
    `Tip: Use targetnames & origins in configs/reze/maps/${mapName}.json under "director.triggers" / "director.bosses".`
  );

  if (actorId === 0) {
    // Server / RCON console: full dump, no pagination.
    for (const line of lines) {
      outPrint(actorId, line);
    }
    return;
  }

  // In-game client console: paginate 25 lines per page so a big entity dump
  // does not flood (and overflow) the client console.
  const PAGE_SIZE = 25;
  const totalPages = Math.max(1, Math.ceil(lines.length / PAGE_SIZE));
  const page = clamp(Number.isFinite(pageArg) ? Math.floor(pageArg) : 1, 1, totalPages);
  const start = (page - 1) * PAGE_SIZE;
  const end = Math.min(lines.length, page * PAGE_SIZE);
  for (let i = start; i < end; i++) {
    outPrint(actorId, lines[i]);
  }
  const nextHint =
    totalPages > 1
      ? ` | Next: reze_entdump ${filter || "*"} ${Math.min(page + 1, totalPages)}`
      : "";
  outPrint(
    actorId,
    `--- Page ${page}/${totalPages} (${start + 1}-${end} of ${lines.length} lines)${nextHint} ---`
  );
}

// ============================================================================
// Paginated In-Game Admin Menu (`/zeadmin`, `reze_admin`)
// ============================================================================

function openPlayerPicker(adminId, action, title) {
  const admin = reze.players.byId(adminId);
  if (!admin || !admin.connected || admin.bot) return;

  const items = [];
  if (action === "leader") {
    items.push({ id: "0", label: "\\rClear Current Leader", enabled: true });
  }

  const players = reze.players.all().filter((p) => p.connected && !p.hltv);
  let added = 0;
  for (const p of players) {
    if ((action === "infect" || action === "leader") && (!p.alive || !core.isHuman(p.id))) {
      continue;
    }
    if (action === "human" && (!p.alive || !core.isZombie(p.id))) {
      continue;
    }
    const statusTag = p.alive ? (core.isZombie(p.id) ? "ZM" : "HM") : "DEAD";
    items.push({
      id: String(p.userId),
      label: `${p.name} \\d[${statusTag}]`,
      enabled: true,
    });
    added++;
  }

  if (added === 0 && action !== "leader") {
    admin.chat("^4[ReZE]^1 No eligible players found.");
    openAdminMenu(adminId);
    return;
  }

  admin.showMenu(
    { title, items, timeoutSec: 30, exitOption: true },
    (_idx, uidStr) => {
      if (!uidStr) return;
      const uid = Number(uidStr);
      if (action === "leader" && uid === 0) {
        director.setLeader(0);
        reze.hud.chat(0, "^4[ReZE]^1 Admin cleared the current Team Leader.");
        openAdminMenu(adminId);
        return;
      }

      const target = reze.players.all().find((p) => p.connected && p.userId === uid);
      if (!target) {
        admin.chat("^4[ReZE]^1 Selected player is no longer connected.");
        openAdminMenu(adminId);
        return;
      }

      const adminName = admin.name;
      if (action === "infect") {
        if (core.infect(target.id, 0, core.InfectReason.ADMIN, false)) {
          reze.hud.chat(0, `^4[ReZE]^1 Admin ^3${adminName}^1 infected ^3${target.name}^1.`);
        }
      } else if (action === "human") {
        if (core.humanize(target.id, core.HumanReason.ADMIN)) {
          reze.hud.chat(0, `^4[ReZE]^1 Admin ^3${adminName}^1 humanized ^3${target.name}^1.`);
        }
      } else if (action === "respawn_h") {
        if (core.respawn(target.id, false)) {
          reze.hud.chat(
            0,
            `^4[ReZE]^1 Admin ^3${adminName}^1 respawned ^3${target.name}^1 as Human.`
          );
        }
      } else if (action === "respawn_z") {
        if (core.respawn(target.id, true)) {
          reze.hud.chat(
            0,
            `^4[ReZE]^1 Admin ^3${adminName}^1 respawned ^3${target.name}^1 as Zombie.`
          );
        }
      } else if (action === "leader") {
        if (director.setLeader(target.id)) {
          reze.hud.chat(
            0,
            `^4[ReZE]^1 Admin ^3${adminName}^1 assigned ^4${target.name}^1 as Team Leader!`
          );
        }
      }

      openAdminMenu(adminId);
    }
  );
}

function openModePicker(adminId) {
  const admin = reze.players.byId(adminId);
  if (!admin || !admin.connected || admin.bot) return;

  const modes = core.getModes();
  const next = typeof core.getNextMode === "function" ? core.getNextMode() : null;
  const items = [
    { id: "-1", label: "\\yAutomatic Selection (Clear Forced)", enabled: true },
  ];

  for (const m of modes) {
    const queued = next && next.id === m.id ? " \\y[QUEUED]" : "";
    items.push({ id: String(m.id), label: `${m.name}${queued}`, enabled: true });
  }

  admin.showMenu(
    { title: "Force Next Round Mode", items, timeoutSec: 30, exitOption: true },
    (_idx, idStr) => {
      if (!idStr) return;
      const modeId = Number(idStr);
      if (modeId < 0) {
        core.setNextMode(-1);
        admin.chat("^4[ReZE]^1 Cleared forced next round mode.");
      } else if (core.setNextMode(modeId)) {
        const chosen = modes.find((m) => m.id === modeId);
        reze.hud.chat(
          0,
          `^4[ReZE]^1 Admin ^3${admin.name}^1 queued next round mode: ^4${chosen ? chosen.name : modeId}^1.`
        );
      }
      openAdminMenu(adminId);
    }
  );
}

function openEndRoundMenu(adminId) {
  const admin = reze.players.byId(adminId);
  if (!admin || !admin.connected || admin.bot) return;

  admin.showMenu(
    {
      title: "Force Round End",
      items: [
        { id: "escape", label: "Humans Escaped", enabled: true },
        { id: "zombies", label: "Zombies Infected All", enabled: true },
        { id: "draw", label: "Round Draw", enabled: true },
      ],
      timeoutSec: 30,
      exitOption: true,
    },
    (_idx, choice) => {
      if (!choice) return;
      if (choice === "escape") core.endRound(core.WinReason.HUMANS_ESCAPED);
      else if (choice === "zombies") core.endRound(core.WinReason.ZOMBIES_INFECTED_ALL);
      else core.endRound(core.WinReason.DRAW);
    }
  );
}

export function openAdminMenu(id) {
  if (id === 0) {
    reze.server.print(
      "[ReZE] Admin menu is in-game only. Use reze_status / reze_mode / reze_infect / reze_human / reze_respawn / reze_reload / reze_entdump.\n"
    );
    return false;
  }

  const p = reze.players.byId(id);
  if (!p || !p.connected || p.bot) return false;

  if (!isAdmin(id)) {
    p.chat("^4[ReZE]^1 You do not have permission to open the Admin Menu.");
    return false;
  }

  const curSemi =
    typeof director.getSemiclipMode === "function"
      ? director.getSemiclipMode()
      : reze.semiclip.getMode();
  const semiBadge = curSemi === "off" ? "\\rOFF" : "\\yON";

  const items = [
    { id: "infect", label: "Infect Player", enabled: true },
    { id: "human", label: "Humanize Player", enabled: true },
    { id: "respawn_h", label: "Respawn as Human", enabled: true },
    { id: "respawn_z", label: "Respawn as Zombie", enabled: true },
    { id: "mode", label: "Force Next Round Mode", enabled: true },
    { id: "leader", label: "Assign Team Leader", enabled: true },
    { id: "semiclip", label: `Toggle Semiclip: ${semiBadge}`, enabled: true },
    { id: "endround", label: "End Round (Force Win)", enabled: true },
    { id: "reload", label: "Hot-Reload Configs", enabled: true },
    { id: "status", label: "Print Engine Status (Console)", enabled: true },
    { id: "zone_editor", label: "Laser Zone Editor (Fly & Place)", enabled: true },
    { id: "boss_editor", label: "Boss Zone Editor (Fly & Place)", enabled: true },
  ];

  p.showMenu(
    { title: "ReZE Admin Menu", items, timeoutSec: 30, exitOption: true },
    (_idx, action) => {
      if (!action) return;
      switch (action) {
        case "infect":
          openPlayerPicker(id, "infect", "Select Human to Infect");
          break;
        case "human":
          openPlayerPicker(id, "human", "Select Zombie to Humanize");
          break;
        case "respawn_h":
          openPlayerPicker(id, "respawn_h", "Select Player to Respawn (Human)");
          break;
        case "respawn_z":
          openPlayerPicker(id, "respawn_z", "Select Player to Respawn (Zombie)");
          break;
        case "leader":
          openPlayerPicker(id, "leader", "Select New Team Leader");
          break;
        case "mode":
          openModePicker(id);
          break;
        case "semiclip": {
          const modeNow =
            typeof director.getSemiclipMode === "function"
              ? director.getSemiclipMode()
              : reze.semiclip.getMode();
          // AMXX reze_admin.sma:768-774 — boolean ON/OFF toggle
          const nextMode = modeNow === "off" ? "all" : "off";
          if (typeof director.setSemiclipMode === "function") {
            director.setSemiclipMode(nextMode);
          } else {
            reze.semiclip.setMode(nextMode);
          }
          reze.hud.chat(
            0,
            `^4[ReZE]^1 Admin toggled Semiclip: ^3${nextMode === "off" ? "OFF" : "ON"}^1.`
          );
          openAdminMenu(id);
          break;
        }
        case "endround":
          openEndRoundMenu(id);
          break;
        case "reload":
          cmdReload(id);
          openAdminMenu(id);
          break;
        case "status":
          cmdStatus(id);
          p.chat("^4[ReZE]^1 Diagnostics printed to your console.");
          openAdminMenu(id);
          break;
        case "zone_editor":
          zoneEditor.enterEditor(id, "laser");
          break;
        case "boss_editor":
          zoneEditor.enterEditor(id, "boss");
          break;
      }
    }
  );
  return true;
}

// ============================================================================
// Initialization & Command Registration
// ============================================================================

// AMXX admincmd parity: stock `amx_map <map>` console command (AMXX is no
// longer loaded since the native cutover) — forwards to the engine `map`.
function cmdMap(args) {
  const mapName = String((args && args[0]) || "").trim().toLowerCase();
  if (!mapName || !/^[a-z0-9_\-]+$/.test(mapName)) {
    reze.server.print("[ReZE] Usage: amx_map <mapname>   (e.g. amx_map ze_jurassicpark4)");
    return;
  }
  reze.server.print(`[ReZE] Changing map to '${mapName}'...`);
  // Defer to the next tick and use the dedicated pfnChangeLevel API:
  // pfnServerCommand("map"/"changelevel") is rejected with "bad server command"
  // when issued from a plugin.
  reze.setTimeout(() => {
    reze.server.changeMap(mapName);
  }, 0);
}

export function initAdmin() {
  if (initialized) return;
  initialized = true;

  loadAdminConfig();
  cfg.onReload(() => {
    loadAdminConfig();
  });

  // Wire into Unified M Main Menu (`modules/shop.js`)
  shop.setAdminChecker(isAdmin);
  shop.setAdminFlagsChecker((id, bits) => hasAllFlags(id, classesFlagsBitsToString(bits)));
  classes.setClassFlagChecker(hasAllFlags);
  shop.registerMainMenuAction("admin", openAdminMenu);
  core.on("open_admin_menu", (ev) => {
    if (ev && ev.playerId) openAdminMenu(ev.playerId);
  });

  // Server / RCON console commands
  reze.registerCommand("reze_admin", () => openAdminMenu(0));
  reze.registerCommand("reze_infect", (args) => cmdInfect(0, args));
  reze.registerCommand("reze_human", (args) => cmdHumanize(0, args));
  reze.registerCommand("reze_respawn", (args) => cmdRespawn(0, args));
  reze.registerCommand("reze_mode", (args) => cmdMode(0, args));
  reze.registerCommand("reze_reload", () => cmdReload(0));
  reze.registerCommand("reze_status", () => cmdStatus(0));
  reze.registerCommand("reze_entdump", (args) => cmdEntDump(0, args));
  reze.registerCommand("reze_map", (args) => cmdMap(args));
  // Stock AMXX console-command aliases kept working after the zero-AMXX cutover
  reze.registerCommand("amx_map", (args) => cmdMap(args));

  // In-game admin chat & console commands
  reze.on("client_command", (ev) => {
    const p = ev.player;
    if (!p || !p.connected || p.bot) return;

    const cmd = (ev.command || "").toLowerCase();
    if (cmd === "reze_admin") {
      openAdminMenu(p.id);
      ev.cancel();
      return;
    }
    if (cmd === "reze_infect") {
      cmdInfect(p.id, tokenizeArgs(ev.args));
      ev.cancel();
      return;
    }
    if (cmd === "reze_human") {
      cmdHumanize(p.id, tokenizeArgs(ev.args));
      ev.cancel();
      return;
    }
    if (cmd === "reze_respawn") {
      cmdRespawn(p.id, tokenizeArgs(ev.args));
      ev.cancel();
      return;
    }
    if (cmd === "reze_mode") {
      cmdMode(p.id, tokenizeArgs(ev.args));
      ev.cancel();
      return;
    }
    if (cmd === "reze_reload") {
      cmdReload(p.id);
      ev.cancel();
      return;
    }
    if (cmd === "reze_status") {
      cmdStatus(p.id);
      ev.cancel();
      return;
    }
    if (cmd === "reze_entdump") {
      cmdEntDump(p.id, tokenizeArgs(ev.args));
      ev.cancel();
      return;
    }

    if (cmd === "say" || cmd === "say_team") {
      const msg = stripQuotes(ev.args).toLowerCase();
      if (msg === "/zeadmin" || msg === "!zeadmin") {
        openAdminMenu(p.id);
        ev.cancel();
      }
    }
  });
}
