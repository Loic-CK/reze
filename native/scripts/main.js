/**
 * ReZE Native — Main Entrypoint (QuickJS-ng ES2023)
 *
 * Automatically detects execution mode:
 *  - COEXISTENCE (AMXX detected AND `reze_native_standalone 0`): runs Phase A
 *    C++ superpowers alongside AMXX (`reze_native_status`, `reze_bsp_dump`,
 *    `/hide`, `reze_native_selftest`) — legacy migration mode only.
 *  - STANDALONE (zero AMXX, or `reze_native_standalone 1` which is the default):
 *    boots the entire ported ReZE Native stack (Config, Core, Classes, Combat,
 *    Director, Economy, Shop, HUD, Admin, 5 Showcase Addons, Standalone Self-Tests).
 *    AMX Mod X may still be loaded in parallel for third-party .amxx plugins —
 *    the legacy ReZE .amxx manifest stays retired so the engines never double-run.
 */
import * as reze from "reze";
import { fmtVec3, stripQuotes, tokenizeArgs } from "./core/utils.js";
import { createLifecycleRegistry } from "./core/lifecycle.js";
import * as cfg from "./core/config.js";
import * as commands from "./core/commands.js";
import * as i18n from "./core/i18n.js";
import * as assets from "./core/assets.js";
import * as plugins from "./core/plugins.js";
import * as core from "./core/engine.js";
import * as classes from "./modules/classes.js";
import * as combat from "./modules/combat.js";
import * as director from "./modules/director.js";
import * as economy from "./modules/economy.js";
import * as profiles from "./modules/profiles.js";
import * as rpg from "./addons/rpg.js";
import * as shop from "./modules/shop.js";
import * as hud from "./modules/hud.js";
import * as stagehud from "./modules/stagehud.js";
import * as admin from "./modules/admin.js";
import * as mapprofile from "./modules/mapprofile.js";
import * as zoneEditor from "./modules/zone_editor.js";
import * as rounds from "./addons/rounds.js";
import * as grenades from "./addons/grenades.js";
import * as weapons from "./addons/weapons.js";
import * as customWeapons from "./addons/custom_weapons.js";
import * as items from "./addons/items.js";
import * as leader from "./addons/leader.js";
import * as lasers from "./addons/lasers.js";
import * as bosses from "./addons/bosses.js";
import * as materia from "./addons/materia.js";
import * as escalation from "./addons/escalation.js";
import * as radarPings from "./addons/radar_pings.js";
import * as mapvote from "./addons/mapvote.js";
import * as bots from "./addons/bots.js";
import * as ezCompat from "./addons/ez_compat.js";
import * as stripper from "./addons/stripper.js";
import * as retention from "./addons/retention.js";
import * as discordBridge from "./addons/discord_bridge.js";
import * as nextclient from "./addons/nextclient.js";

const HIDE_NEARBY_RADIUS = 256;

const DEFAULT_BSP_CLASSES = new Set([
  "func_button",
  "trigger_once",
  "trigger_multiple",
  "func_breakable",
  "game_text",
  "multi_manager",
]);

function detectStandaloneMode() {
  const amxxVersion = (reze.server.getCvarString("amxmodx_version") || "").trim();
  const forceStandalone = (reze.server.getCvarString("reze_native_standalone") || "").trim() === "1";
  const hasAmxx = amxxVersion.length > 0;
  return {
    hasAmxx,
    amxxVersion,
    forceStandalone,
    standalone: !hasAmxx || forceStandalone,
  };
}

const runtimeMode = detectStandaloneMode();
const stackLifecycle = createLifecycleRegistry({
  onDiagnostic({ module, phase, detail }) {
    if (phase.endsWith("-error")) {
      reze.server.error(`[ReZE-JS] Lifecycle ${module} ${phase}: ${detail}`);
    }
  },
});

// Opt-in test/stress harnesses: native/scripts/tests/ is excluded from
// production release tarballs, and main.js only imports it dynamically when
// `reze_enable_selftests 1` is set (QA/debug servers). Default "0" keeps the
// destructive reze_*_selftest / reze_stress_* commands unregistered in prod.
const selftestsEnabled = (reze.server.getCvarString("reze_enable_selftests") || "").trim() === "1";
const modeLabel = runtimeMode.standalone
  ? runtimeMode.hasAmxx
    ? `STANDALONE (full native engine; AMXX ${runtimeMode.amxxVersion} loaded in parallel)`
    : "STANDALONE (zero AMXX)"
  : `COEXISTENCE (AMXX ${runtimeMode.amxxVersion} detected)`;

function getBootState() {
  let bootCount = reze.state.get("reze.bootCount");
  let reloadCount = reze.state.get("reze.reloadCount");
  if (typeof bootCount !== "number") {
    bootCount = 1;
    reloadCount = 0;
  } else {
    bootCount += 1;
    reloadCount = (typeof reloadCount === "number" ? reloadCount : 0) + 1;
  }
  reze.state.set("reze.bootCount", bootCount);
  reze.state.set("reze.reloadCount", reloadCount);
  reze.state.set("reze.lastBootTime", reze.server.realTime);
  reze.state.set("reze.standalone", runtimeMode.standalone);
  return { bootCount, reloadCount };
}

const CONFIG_DIRS = [
  "addons/amxmodx/configs/reze",
  "addons/reze/configs",
];
const LOCAL_CONFIG_DOMAINS = [
  "classes",
  "weapons",
  "items",
  "rpg",
  "bots",
  "precache",
  "stripper",
  "retention",
  "nextclient",
];
const USERS_INI_PATHS = [
  "addons/amxmodx/configs/users.ini",
  "addons/reze/configs/users.ini",
];
const SAFE_LOCAL_CUSTOM_RE = /^[a-zA-Z0-9_-]+\.local\.json$/;

function collectActiveLocalOverlays(mapName, defaultLang) {
  if (typeof reze.server?.fileExists !== "function") return [];
  const active = new Set();
  const check = (relPath, label) => {
    if (reze.server.fileExists(relPath)) active.add(label);
  };
  const mapKey = String(mapName || "").trim().toLowerCase();
  const langKey = String(defaultLang || "").trim().toLowerCase();

  for (const dir of CONFIG_DIRS) {
    check(`${dir}/core.local.json`, "core.local.json");
    for (const domain of LOCAL_CONFIG_DOMAINS) {
      check(`${dir}/${domain}.local.json`, `${domain}.local.json`);
    }
    if (typeof reze.server?.listDir === "function") {
      for (const fileName of reze.server.listDir(`${dir}/custom`) || []) {
        if (typeof fileName === "string" && SAFE_LOCAL_CUSTOM_RE.test(fileName)) {
          active.add(`custom/${fileName}`);
        }
      }
    }
    if (mapKey) {
      check(`${dir}/maps/${mapKey}.local.json`, `maps/${mapKey}.local.json`);
    }
    if (langKey) {
      check(`${dir}/lang/${langKey}.local.json`, `lang/${langKey}.local.json`);
    }
  }
  return [...active].sort();
}

function countConfiguredAdmins() {
  const identities = new Set();
  const list = cfg.get("admin.steamids", cfg.get("admin.admins", []));
  if (Array.isArray(list)) {
    for (const entry of list) {
      const id = String(entry || "").trim().toUpperCase();
      if (id) identities.add(`steam:${id}`);
    }
  }

  const allowNameNoPassword = cfg.get("admin.allow_name_no_password", false) === true;
  if (typeof reze.server?.fileExists === "function" && typeof reze.server?.readFile === "function") {
    for (const relPath of USERS_INI_PATHS) {
      if (!reze.server.fileExists(relPath)) continue;
      const raw = reze.server.readFile(relPath);
      if (!raw) continue;
      for (const rawLine of String(raw).split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith(";") || line.startsWith("//") || line.startsWith("#")) {
          continue;
        }
        const fields = tokenizeArgs(line);
        if (fields.length < 3) continue;
        const identity = String(fields[0] || "").trim();
        const accessFlags = String(fields[2] || "").trim().toLowerCase();
        const connFlags = String(fields[3] || "").trim().toLowerCase();
        if (!identity || !accessFlags || accessFlags === "z") continue;

        if (connFlags.includes("c") || /^STEAM_|^VALVE_|^BOT$/i.test(identity)) {
          identities.add(`steam:${identity.toUpperCase()}`);
        } else if (connFlags.includes("d") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(identity)) {
          identities.add(`ip:${identity.toLowerCase()}`);
        } else if (!connFlags.includes("e") || allowNameNoPassword) {
          identities.add(`name:${identity.toLowerCase()}`);
        }
      }
    }
  }
  return identities.size;
}

function getEffectiveBotsTarget() {
  const raw = Number(cfg.get("bots.target_total", 15));
  if (!Number.isFinite(raw)) return 15;
  return Math.trunc(Math.max(0, Math.min(32, raw)));
}

function logStartupSummary(reason) {
  const mapName = reze.server.mapName || "(none)";
  const api = reze.server.apiVersions;
  const bspData = reze.bsp.getMapData();
  const bootCount = reze.state.get("reze.bootCount") ?? 1;
  const reloadCount = reze.state.get("reze.reloadCount") ?? 0;

  reze.server.print(
    `[ReZE-JS] ========================================================\n` +
      `[ReZE-JS] ReZE Native (${reze.server.version}) — ${reason}\n` +
      `[ReZE-JS] Mode: ${modeLabel}\n` +
      `[ReZE-JS] APIs: ReHLDS ${api.rehldsMajor}.${api.rehldsMinor} | ReGameDLL ${api.regameMajor}.${api.regameMinor}\n` +
      `[ReZE-JS] Map: ${mapName} | Boots: ${bootCount} | Reloads: ${reloadCount}\n` +
      `[ReZE-JS] BSP v${bspData.bspVersion}: valid=${bspData.valid}, ` +
      `entities=${bspData.entities.length}, objectives=${bspData.objectives.length} ` +
      `(${bspData.parseTimeMs.toFixed(2)} ms)\n` +
      `[ReZE-JS] ========================================================`
  );

  // Profile and effective-config summary are standalone-only: coexistence mode
  // never loads the ReZE config/i18n/admin/BSP profiling stack.
  if (runtimeMode.standalone) {
    const lang = i18n.getDefaultLang();
    const adminCount = countConfiguredAdmins();
    const botsTarget = getEffectiveBotsTarget();
    const overlays = collectActiveLocalOverlays(
      mapName === "(none)" ? "" : mapName,
      lang
    );
    reze.server.print(
      `[ReZE] Config: lang=${lang} admins=${adminCount} bots_target=${botsTarget} overlays=${overlays.length > 0 ? overlays.join(",") : "none"}`
    );

    const prof = mapprofile.ensureProfile();
    if (prof && prof.valid) {
      const balance = prof.balance || mapprofile.getBalance(prof) || {};
      reze.server.print(
        `[ReZE-JS] Profile: win=${balance.winCondition ?? "unknown"} ` +
          `stages=${(prof.stages || []).length} escape=${balance.escapeCount ?? 0} ` +
          `defend=${balance.totalDefendSeconds ?? 0}s spawns=${prof.spawns ? prof.spawns.count : 0} ` +
          `difficulty=${balance.difficultyScore ?? 0}`
      );
    }
  }
}

function handleLifecycleStatus() {
  const snapshot = stackLifecycle.diagnostics();
  reze.server.print("=============== ReZE JS Lifecycle ===============");
  reze.server.print(`Order: ${snapshot.initializationOrder.join(" -> ") || "(none)"}`);
  for (const module of snapshot.modules) {
    const state = module.initialized ? "ready" : "inactive";
    const deps = module.dependencies.join(",") || "-";
    const restore = module.restored ? " restored" : "";
    const error = module.error ? ` error=${module.error}` : "";
    reze.server.print(`${module.id}: ${state}${restore} deps=${deps}${error}`);
  }
  reze.server.print("=================================================");
}

// ============================================================================
// Server Console Commands: `reze_native_status` & `reze_bsp_dump`
// ============================================================================

function handleNativeStatus() {
  const api = reze.server.apiVersions;
  const bspData = reze.bsp.getMapData();
  const allPlayers = reze.players.all();
  const alivePlayers = reze.players.alive();
  const perfSnap = reze.perf.snapshot();

  const bootCount = reze.state.get("reze.bootCount") ?? 1;
  const reloadCount = reze.state.get("reze.reloadCount") ?? 0;
  const semiMode = reze.semiclip.getMode();

  let hiddenUsers = 0;
  for (const p of allPlayers) {
    const hm = reze.hide.getMode(p.id);
    if (hm && hm.mode !== "off") {
      hiddenUsers += 1;
    }
  }

  reze.server.print("================ ReZE Native Status ================");
  reze.server.print(
    `Engine       : ${reze.server.version} | ReHLDS ${api.rehldsMajor}.${api.rehldsMinor} | ReGameDLL ${api.regameMajor}.${api.regameMinor}`
  );
  reze.server.print(`Mode         : ${modeLabel}`);
  reze.server.print(
    `Map          : ${reze.server.mapName} | GameTime: ${reze.server.gameTime.toFixed(1)}s | MaxPlayers: ${reze.server.maxPlayers}`
  );
  reze.server.print(
    `VM Lifecycle : Boots=${bootCount} | Reloads=${reloadCount} | Semiclip=${semiMode} | FastBhop=${reze.physics.isFastBhop()}`
  );
  reze.server.print(
    `BSP Graph    : valid=${bspData.valid} (v${bspData.bspVersion}, ${bspData.parseTimeMs.toFixed(2)} ms) | Entities=${bspData.entities.length} | Objectives=${bspData.objectives.length}`
  );
  reze.server.print(
    `Players      : Connected=${allPlayers.length} | Alive=${alivePlayers.length} | Active /hide=${hiddenUsers}`
  );

  const perfKeys = Object.keys(perfSnap);
  if (perfKeys.length > 0) {
    reze.server.print("---- Native Profiler Snapshot ----");
    for (const key of perfKeys) {
      const m = perfSnap[key];
      reze.server.print(
        `  ${key.padEnd(28)} calls=${String(m.calls).padEnd(6)} avg=${m.avgMs.toFixed(3)}ms  max=${m.maxMs.toFixed(3)}ms`
      );
    }
  }

  if (allPlayers.length > 0) {
    reze.server.print(`---- Connected Players (${allPlayers.length}) ----`);
    for (const p of allPlayers) {
      const hm = reze.hide.getMode(p.id);
      const hideStr =
        hm.mode === "distance" ? `distance(${Math.round(hm.radius)}u)` : hm.mode;
      reze.server.print(
        `  #${String(p.id).padEnd(2)} ${p.name.padEnd(20)} team=${p.team} alive=${p.alive ? 1 : 0} bot=${p.bot ? 1 : 0} hp=${Math.round(p.health)} hide=${hideStr} pos=(${fmtVec3(p.origin)})`
      );
    }
  }

  reze.server.print("=======================================================");
}

function handleBspDump(args) {
  const filter = (args && args.length > 0 ? String(args[0]).trim().toLowerCase() : "");
  const bspData = reze.bsp.getMapData();

  if (!bspData || !bspData.valid) {
    reze.server.print(
      `[ReZE-BSP] No valid BSP data loaded for map '${reze.server.mapName}' (path='${bspData ? bspData.bspPath : ""}').`
    );
    return;
  }

  reze.server.print(
    `=== ReZE BSP v${bspData.bspVersion} Entity Dump: ${bspData.mapName} (filter='${filter || "ZE defaults"}', parse=${bspData.parseTimeMs.toFixed(2)} ms) ===`
  );

  let matched = 0;
  for (const ent of bspData.entities) {
    const cls = (ent.classname || "").toLowerCase();
    const tn = (ent.targetname || "").toLowerCase();
    const tgt = (ent.target || "").toLowerCase();
    const msg = (ent.message || "").toLowerCase();

    if (filter) {
      const match =
        cls.includes(filter) ||
        tn.includes(filter) ||
        tgt.includes(filter) ||
        msg.includes(filter);
      if (!match) continue;
    } else if (!DEFAULT_BSP_CLASSES.has(cls)) {
      continue;
    }

    const pos = ent.hasBrushBounds ? ent.centroid : ent.origin;
    let extra = "";
    if (ent.message) {
      extra += ` msg="${ent.message}"`;
    }
    if (ent.health > 0) {
      extra += ` hp=${Math.round(ent.health)}`;
    }
    if (ent.outputs && ent.outputs.length > 0) {
      const chains = ent.outputs
        .slice(0, 6)
        .map((o) => `${o.target}@${o.delaySec}s`)
        .join(", ");
      extra += ` outputs=[${chains}${ent.outputs.length > 6 ? ", ..." : ""}]`;
    }

    reze.server.print(
      `  [${String(ent.bspIndex).padStart(3)}] ${ent.classname.padEnd(18)} tn=${(ent.targetname || "-").padEnd(20)} tgt=${(ent.target || "-").padEnd(18)} pos=(${fmtVec3(pos)})${extra}`
    );
    matched += 1;
  }

  reze.server.print(`--- Matched Entities: ${matched} / ${bspData.entities.length} total ---`);

  if (bspData.objectives && bspData.objectives.length > 0) {
    reze.server.print(`--- Auto-Detected ZE Objectives (${bspData.objectives.length}) ---`);
    for (const obj of bspData.objectives) {
      const flags = [];
      if (obj.defendSeconds > 0) flags.push(`defend=${obj.defendSeconds}s`);
      if (obj.isEscape) flags.push("ESCAPE");
      reze.server.print(
        `  #${obj.order} [${obj.classname}] tn=${obj.targetname || "-"} label="${obj.label}" pos=(${fmtVec3(obj.position)})${flags.length ? " (" + flags.join(", ") + ")" : ""}`
      );
    }
  }
}

// ============================================================================
// Client Network-Level `/hide` Command (`say /hide`, `reze_hide`)
// ============================================================================

function handleMapProfile(args) {
  const argList = Array.isArray(args) ? args : [];
  const force = argList.some((a) => a === "rebuild");
  const prof = mapprofile.profileCurrentMap(force);

  if (!prof) {
    reze.server.print(
      "[ReZE-JS] Map profile: <unavailable — BSP invalid or profiler disabled>"
    );
    return;
  }

  const balance = prof.balance || mapprofile.getBalance(prof) || {};
  const spawns = prof.spawns || { human: [], zombie: [], count: 0 };
  const bosses = (prof.breakables || []).filter((b) => b.isBossCandidate);

  reze.server.print(
    `=== ReZE Map Profile: ${prof.mapName} (BSP v${prof.bspVersion}, valid=${prof.valid}, ` +
      `${prof.entityCount} entities, parse=${prof.parseTimeMs.toFixed(2)} ms) ===`
  );
  reze.server.print(
    `Win          : ${balance.winCondition ?? "unknown"} | Difficulty: ${balance.difficultyScore ?? 0} | ` +
      `Map diameter: ${Math.round(balance.mapDiameter ?? 0)}u | Total breakable HP: ${balance.totalBreakableHp ?? 0}`
  );
  reze.server.print(
    `Spawns       : human=${spawns.human.length} zombie=${spawns.zombie.length} total=${spawns.count}`
  );
  reze.server.print(
    `Teleports    : ${(prof.teleports || []).length} | Breakables: ${(prof.breakables || []).length} ` +
      `(${bosses.length} boss candidates) | Escape zones: ${(prof.escapeZones || []).length}`
  );

  const stages = prof.stages || [];
  if (stages.length > 0) {
    reze.server.print(`--- Stages (${stages.length}) ---`);
    for (const s of stages) {
      const flags = [];
      if (s.defendSeconds > 0) flags.push(`defend=${s.defendSeconds}s`);
      if (s.isEscape) flags.push("ESCAPE");
      reze.server.print(
        `  #${s.order} [${s.classname}] tn=${s.targetname || "-"} label="${s.label}" ` +
          `pos=(${fmtVec3(s.position)})${flags.length ? " (" + flags.join(", ") + ")" : ""}`
      );
    }
  }

  if (bosses.length > 0) {
    reze.server.print(`--- Boss Candidates (${bosses.length}) ---`);
    for (const b of bosses) {
      reze.server.print(
        `  [${b.bspIndex}] tn=${b.targetname || "-"} hp=${Math.round(b.health)} pos=(${fmtVec3(b.centroid)})`
      );
    }
  }

  if (argList.some((a) => a === "json")) {
    reze.server.print(JSON.stringify(prof, null, 2));
  }
}

function cyclePlayerHide(player, argStr) {
  if (!player || !player.connected) return;

  const arg = (argStr || "").trim().toLowerCase();
  const cur = reze.hide.getMode(player.id);
  let nextMode = "off";
  let nextRadius = 0;

  if (arg === "off" || arg === "0" || arg === "none") {
    nextMode = "off";
  } else if (arg === "all" || arg === "teammates" || arg === "on") {
    nextMode = "teammates";
  } else if (arg === "near" || arg === "nearby" || arg === "distance") {
    nextMode = "distance";
    nextRadius = HIDE_NEARBY_RADIUS;
  } else if (arg && /^\d+$/.test(arg)) {
    const r = Math.max(64, Math.min(2048, Number(arg)));
    nextMode = "distance";
    nextRadius = r;
  } else {
    // Default cycle: off -> nearby (256u) -> all teammates -> off
    if (cur.mode === "off") {
      nextMode = "distance";
      nextRadius = HIDE_NEARBY_RADIUS;
    } else if (cur.mode === "distance") {
      nextMode = "teammates";
      nextRadius = 0;
    } else {
      nextMode = "off";
      nextRadius = 0;
    }
  }

  reze.hide.setMode(player.id, nextMode, nextRadius);
  reze.hide.refresh();

  if (nextMode === "off") {
    player.chat(i18n.t(player.id, "main.hide_off"));
  } else if (nextMode === "distance") {
    player.chat(i18n.t(player.id, "main.hide_nearby", { radius: Math.round(nextRadius) }));
  } else {
    player.chat(i18n.t(player.id, "main.hide_all"));
  }
}

// ============================================================================
// `/spec` & `/join` Client Commands (standalone stack only)
// ============================================================================

function handleSpec(p) {
  if (!p || !p.connected || p.bot) return;
  core.setSpectator(p.id, true);
  p.chat(i18n.t(p.id, "main.spec_now"));
}

function handleJoin(p) {
  if (!p || !p.connected || p.bot) return;
  if (p.team === reze.CsTeam.CT || p.team === reze.CsTeam.Terrorist) {
    p.chat(i18n.t(p.id, "main.join_already"));
    return;
  }
  p.forceJoinTeam(reze.CsTeam.CT, false);
  p.chat(i18n.t(p.id, "main.join_ct"));
}

// ============================================================================
// Help Menu (`/help`, `/commands`, `reze_help`, `open_help_menu` event)
// ============================================================================

const HELP_CATEGORY_KEYS = {
  combat: ["main.help_combat_1", "main.help_combat_2"],
  rpg: ["main.help_rpg_1", "main.help_rpg_2"],
  team: ["main.help_team_1", "main.help_team_2"],
  prefs: ["main.help_prefs_1", "main.help_prefs_2"],
};

function openHelpMenu(playerId) {
  const p = reze.players.byId(playerId);
  if (!p || !p.connected || p.bot) return;

  const customEntries = commands.getHelpEntries("custom").filter((e) => e.chat.length > 0);
  const items = [
    { id: "combat", label: i18n.t(playerId, "main.help_cat_combat"), enabled: true },
    { id: "rpg", label: i18n.t(playerId, "main.help_cat_rpg"), enabled: true },
    { id: "team", label: i18n.t(playerId, "main.help_cat_team"), enabled: true },
    { id: "prefs", label: i18n.t(playerId, "main.help_cat_prefs"), enabled: true },
  ];
  if (customEntries.length > 0) {
    items.push({ id: "custom", label: i18n.t(playerId, "main.help_cat_custom"), enabled: true });
  }
  items.push({ id: "back", label: i18n.t(playerId, "main.help_back"), enabled: true });

  p.showMenu(
    {
      title: i18n.t(playerId, "main.help_title"),
      items,
      exitOption: true,
    },
    (_i, itemId) => {
      if (itemId === "back") {
        core.emit("open_main_menu", { playerId });
        return;
      }
      const keys = HELP_CATEGORY_KEYS[itemId];
      if (keys) {
        for (const k of keys) p.chat(i18n.t(playerId, k));
      }
      const registered = commands.getHelpEntries(itemId).filter((e) => e.chat.length > 0);
      if (registered.length > 0) {
        const isAdm = admin.isAdmin(playerId);
        const visible = registered.filter(
          (e) =>
            (!e.adminOnly || isAdm) &&
            (!e.adminFlags || admin.hasAllFlags(playerId, e.adminFlags))
        );
        for (const entry of visible.slice(0, 6)) {
          const trigger = `/${entry.chat[0]}`;
          const desc = entry.description ? ` - ${entry.description}` : "";
          p.chat(`^3${trigger}^1${desc}`);
        }
      }
    }
  );
}

// ============================================================================
// Bootstrap Wiring
// ============================================================================

const bootInfo = getBootState();

reze.registerCommand("reze_native_status", handleNativeStatus);
reze.registerCommand("reze_bsp_dump", handleBspDump);
reze.registerCommand("reze_map_profile", handleMapProfile);
reze.registerCommand("reze_js_lifecycle", handleLifecycleStatus);

reze.on("client_command", (ev) => {
  const cmd = (ev.command || "").toLowerCase();

  if (cmd === "reze_hide") {
    cyclePlayerHide(ev.player, ev.args || "");
    ev.cancel();
    return;
  }

  // Standalone-only client commands: /spec, /join(/play), /help(/commands)
  if (runtimeMode.standalone) {
    if (cmd === "reze_spec") {
      ev.cancel();
      handleSpec(ev.player);
      return;
    }
    if (cmd === "reze_join") {
      ev.cancel();
      handleJoin(ev.player);
      return;
    }
    if (cmd === "reze_help") {
      ev.cancel();
      if (ev.player) openHelpMenu(ev.player.id);
      return;
    }
  }

  if (cmd === "say" || cmd === "say_team") {
    const text = stripQuotes(ev.args || "");
    const lower = text.toLowerCase();
    if (
      lower === "/hide" ||
      lower === "!hide" ||
      lower.startsWith("/hide ") ||
      lower.startsWith("!hide ")
    ) {
      const rest = text.slice(5).trim();
      cyclePlayerHide(ev.player, rest);
      ev.cancel();
      return;
    }
    if (runtimeMode.standalone) {
      if (lower === "/spec" || lower === "!spec") {
        ev.cancel();
        handleSpec(ev.player);
      } else if (
        lower === "/join" ||
        lower === "!join" ||
        lower === "/play" ||
        lower === "!play"
      ) {
        ev.cancel();
        handleJoin(ev.player);
      } else if (
        lower === "/help" ||
        lower === "!help" ||
        lower === "/commands" ||
        lower === "!commands"
      ) {
        ev.cancel();
        if (ev.player) openHelpMenu(ev.player.id);
      }
    }
  }
});

// Core event bus wirings: hide-mode cycling + help menu entry point
core.on("toggle_hide_mode", (ev) => {
  if (!ev || !ev.playerId) return;
  const p = reze.players.byId(ev.playerId);
  if (p) cyclePlayerHide(p, ev.arg || "");
});

core.on("open_help_menu", (ev) => {
  if (ev && ev.playerId) openHelpMenu(ev.playerId);
});

core.on("open_lang_menu", (ev) => {
  if (ev && ev.playerId) i18n.openLangMenu(ev.playerId);
});

reze.on("player_disconnect", (ev) => {
  reze.hide.setMode(ev.playerId, "off", 0);
});

// On initial boot the VM runs main.js top-level (logging "Initial Boot" for the
// current map) and the engine immediately fires map_start for that same map.
// Suppress only that first redundant banner; clear the marker once consumed so
// any real later map_start (level change to the same or a different map) still
// logs "Map Activated (<mapName>)" normally.
let suppressedInitialMapBanner =
  bootInfo.reloadCount === 0 ? reze.server.mapName || "" : "";

reze.on("map_start", (mapName) => {
  reze.state.set("reze.lastMap", mapName);
  const isRedundantBootBanner =
    suppressedInitialMapBanner !== "" &&
    String(mapName || "") === suppressedInitialMapBanner;
  suppressedInitialMapBanner = "";
  if (isRedundantBootBanner) return;
  logStartupSummary(`Map Activated (${mapName})`);
});

reze.on("after_reload", (reloadCount) => {
  reze.state.set("reze.reloadCount", reloadCount);
  reze.server.print(
    `[ReZE-JS] Atomic hot-reload #${reloadCount} complete (bootCount=${reze.state.get("reze.bootCount")}, mode=${modeLabel}). Note: active C++ boss/laser actors were cleared during reload and will respawn on the next trigger/round.`
  );
});

// Phase A self-test command (`reze_native_selftest`) — only when
// `reze_enable_selftests 1` (test modules are not shipped in prod tarballs).
if (selftestsEnabled) {
  const { registerNativeSelfTest } = await import("./tests/native_selftest.js");
  registerNativeSelfTest();
}

// Phase B full ReZE Native stack — active in STANDALONE mode (zero AMXX)
if (runtimeMode.standalone) {
  cfg.loadConfig();

  const lifecycleModules = [
    {
      id: "core",
      dependencies: [],
      initialize: core.initCore,
      snapshot: core.snapshotCoreLifecycle,
      restore: core.restoreCoreLifecycle,
    },
    {
      id: "commands",
      dependencies: ["core"],
      initialize: commands.initCommands,
      cleanup: commands.cleanupCommands,
    },
    {
      id: "assets",
      dependencies: ["core", "commands"],
      initialize: assets.initAssets,
      cleanup: assets.cleanupAssets,
    },
    {
      id: "stripper",
      dependencies: ["core", "commands"],
      initialize: stripper.initStripper,
      cleanup: stripper.cleanupStripper,
    },
    {
      id: "classes",
      dependencies: ["core"],
      initialize: classes.initClasses,
      snapshot: classes.snapshotClasses,
      restore: classes.restoreClasses,
    },
    {
      id: "combat",
      dependencies: ["core"],
      initialize: combat.initCombat,
      snapshot: combat.snapshotCombatLifecycle,
      restore: combat.restoreCombatLifecycle,
    },
    { id: "mapprofile", dependencies: ["core"], initialize: mapprofile.initMapProfiler },
    {
      id: "director",
      dependencies: ["core", "mapprofile"],
      initialize: director.initDirector,
      restore: director.restoreDirector,
    },
    {
      id: "profiles",
      dependencies: ["core"],
      initialize: profiles.initProfiles,
      snapshot: () => profiles.flushAllProfiles(0),
    },
    {
      id: "i18n",
      dependencies: ["core", "commands", "profiles"],
      initialize: () => i18n.initI18n({ commands, core, profiles }),
      snapshot: i18n.snapshotI18n,
      restore: i18n.restoreI18n,
      cleanup: i18n.cleanupI18n,
    },
    {
      id: "economy",
      dependencies: ["core", "profiles"],
      initialize: economy.initEconomy,
      snapshot: economy.saveAllPlayers,
    },
    {
      id: "shop",
      dependencies: ["classes", "director", "economy", "profiles"],
      initialize: shop.initShop,
      snapshot: shop.snapshotShopLifecycle,
      restore: shop.restoreShopLifecycle,
    },
    { id: "hud", dependencies: ["core"], initialize: hud.initHud },
    {
      id: "stagehud",
      dependencies: ["core", "director"],
      initialize: stagehud.initStageHud,
    },
    { id: "admin", dependencies: ["core"], initialize: admin.initAdmin },
    { id: "rounds", dependencies: ["core"], initialize: rounds.initRounds },
    {
      id: "grenades",
      dependencies: ["combat", "shop"],
      initialize: grenades.initGrenades,
    },
    {
      id: "weapons",
      dependencies: ["classes", "combat", "shop"],
      initialize: weapons.initWeapons,
    },
    {
      id: "customWeapons",
      dependencies: [
        "core",
        "commands",
        "assets",
        "classes",
        "combat",
        "shop",
        "profiles",
        "economy",
        "weapons",
        "admin",
        "grenades",
        "materia",
      ],
      initialize: customWeapons.initCustomWeapons,
      snapshot: customWeapons.snapshotCustomWeaponsLifecycle,
      restore: customWeapons.restoreCustomWeaponsLifecycle,
      cleanup: customWeapons.cleanupCustomWeapons,
    },
    { id: "items", dependencies: ["shop"], initialize: items.initItems },
    { id: "leader", dependencies: ["core", "shop"], initialize: leader.initLeader },
    {
      id: "zone-editor",
      dependencies: ["core", "mapprofile"],
      initialize: zoneEditor.initZoneEditor,
    },
    { id: "lasers", dependencies: ["core"], initialize: lasers.initLasers },
    { id: "bosses", dependencies: ["core"], initialize: bosses.initBosses },
    { id: "materia", dependencies: ["core"], initialize: materia.initMateria },
    {
      id: "rpg",
      dependencies: ["core", "classes", "profiles", "shop"],
      initialize: rpg.initRpg,
      cleanup: rpg.cleanupRpgWebSessions,
    },
    {
      id: "escalation",
      dependencies: ["core", "director"],
      initialize: escalation.initEscalation,
    },
    {
      id: "radar-pings",
      dependencies: ["core"],
      initialize: radarPings.initRadarPings,
    },
    { id: "mapvote", dependencies: ["core"], initialize: mapvote.initMapVote },
    { id: "bots", dependencies: ["core", "director", "weapons", "bosses"], initialize: bots.initBots },
    { id: "ez-compat", dependencies: ["core"], initialize: ezCompat.initEzCompat },
    {
      id: "retention",
      dependencies: ["core", "commands", "profiles", "economy", "admin"],
      initialize: retention.initRetention,
      snapshot: retention.snapshotRetention,
      restore: retention.restoreRetention,
      cleanup: retention.cleanupRetention,
    },
    {
      id: "discordBridge",
      dependencies: ["core", "commands", "profiles", "admin", "retention"],
      initialize: discordBridge.initDiscordBridge,
      cleanup: discordBridge.cleanupDiscordBridge,
    },
    {
      id: "nextclient",
      dependencies: ["core", "commands", "economy", "admin"],
      initialize: nextclient.initNextClient,
      cleanup: nextclient.cleanupNextClient,
    },
  ];

  for (const definition of lifecycleModules) stackLifecycle.register(definition);

  try {
    stackLifecycle.initializeAll();
    plugins.registerPluginsCommand();
    await plugins.loadCustomPlugins({
      builtInIds: lifecycleModules.map((m) => m.id),
    });
    if (selftestsEnabled) {
      const { initStandaloneSelfTest } = await import("./tests/standalone_selftest.js");
      const { initStressDriver } = await import("./tests/stress_driver.js");
      initStandaloneSelfTest();
      initStressDriver();
    }
  } catch (error) {
    plugins.cleanupCustomPlugins();
    stackLifecycle.cleanupAll();
    throw error;
  }

  reze.on("prepare_reload", () => {
    plugins.snapshotCustomPlugins();
    stackLifecycle.snapshotAll();
  });
  reze.on("before_reload", () => {
    plugins.cleanupCustomPlugins();
    stackLifecycle.cleanupAll();
  });
  reze.on("after_reload", () => {
    stackLifecycle.restoreAll();
    plugins.restoreCustomPlugins();
  });
}

if (selftestsEnabled && reze.state.get("reze.test.reloadRollbackProbe") === true) {
  reze.entities.createTriggerBox(
    { x: -16, y: -16, z: -4096 },
    { x: 16, y: 16, z: -4080 },
    "reze_reload_rollback_probe"
  );
  reze.server.setCvarFloat("sv_maxspeed", 123);
  reze.physics.setFastBhop(!reze.physics.isFastBhop(), 123);
  reze.physics.setNoJumpSlowdown(!reze.physics.isNoJumpSlowdown());
  reze.semiclip.setMode(reze.semiclip.getMode() === "off" ? "all" : "off");
  reze.storage.save("reze_test", "reload_rollback", "candidate");
  reze.server.writeFile("addons/reze/data/reload_rollback_probe.txt", "candidate");
  throw new Error("[ReZE reload rollback probe] candidate rejected after initialization");
}

logStartupSummary(
  bootInfo.reloadCount > 0
    ? `Hot-Reload #${bootInfo.reloadCount}`
    : "Initial Boot"
);
