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
import { stripQuotes } from "./core/utils.js";
import { createLifecycleRegistry } from "./core/lifecycle.js";
import { createStartupDiagnostics } from "./core/startup_diagnostics.js";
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

const {
  logStartupSummary,
  handleLifecycleStatus,
  handleNativeStatus,
  handleBspDump,
  handleMapProfile,
} = createStartupDiagnostics({
  runtimeMode,
  modeLabel,
  stackLifecycle,
  i18n,
  mapprofile,
});

// ============================================================================
// Client Network-Level `/hide` Command (`say /hide`, `reze_hide`)
// ============================================================================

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
  if (runtimeMode.standalone) {
    stackLifecycle.restoreAll();
    plugins.restoreCustomPlugins();
  }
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
      cleanup: core.cleanupCore,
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
      cleanup: classes.cleanupClasses,
    },
    {
      id: "combat",
      dependencies: ["core"],
      initialize: combat.initCombat,
      snapshot: combat.snapshotCombatLifecycle,
      restore: combat.restoreCombatLifecycle,
      cleanup: combat.cleanupCombat,
    },
    {
      id: "mapprofile",
      dependencies: ["core"],
      initialize: mapprofile.initMapProfiler,
      cleanup: mapprofile.cleanupMapProfiler,
    },
    {
      id: "director",
      dependencies: ["core", "mapprofile"],
      initialize: director.initDirector,
      snapshot: director.snapshotDirector,
      restore: director.restoreDirector,
      cleanup: director.cleanupDirector,
    },
    {
      id: "profiles",
      dependencies: ["core"],
      initialize: profiles.initProfiles,
      snapshot: profiles.snapshotProfiles,
      restore: profiles.restoreProfiles,
      cleanup: profiles.cleanupProfiles,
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
      restore: economy.restoreEconomy,
      cleanup: economy.cleanupEconomy,
    },
    {
      id: "shop",
      dependencies: ["classes", "director", "economy", "profiles"],
      initialize: shop.initShop,
      snapshot: shop.snapshotShopLifecycle,
      restore: shop.restoreShopLifecycle,
      cleanup: shop.cleanupShop,
    },
    { id: "hud", dependencies: ["core"], initialize: hud.initHud },
    {
      id: "stagehud",
      dependencies: ["core", "director"],
      initialize: stagehud.initStageHud,
      cleanup: stagehud.cleanupStageHud,
    },
    { id: "admin", dependencies: ["core"], initialize: admin.initAdmin },
    {
      id: "rounds",
      dependencies: ["core"],
      initialize: rounds.initRounds,
      cleanup: rounds.cleanupRounds,
    },
    {
      id: "grenades",
      dependencies: ["combat", "shop"],
      initialize: grenades.initGrenades,
    },
    {
      id: "weapons",
      dependencies: ["classes", "combat", "shop"],
      initialize: weapons.initWeapons,
      cleanup: weapons.cleanupWeapons,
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
    {
      id: "items",
      dependencies: ["shop"],
      initialize: items.initItems,
      cleanup: items.cleanupItems,
    },
    {
      id: "leader",
      dependencies: ["core", "shop"],
      initialize: leader.initLeader,
      cleanup: leader.cleanupLeader,
    },
    {
      id: "zone-editor",
      dependencies: ["core", "mapprofile"],
      initialize: zoneEditor.initZoneEditor,
      cleanup: zoneEditor.cleanupZoneEditor,
    },
    {
      id: "lasers",
      dependencies: ["core", "commands"],
      initialize: lasers.initLasers,
      cleanup: lasers.cleanupLasers,
    },
    {
      id: "bosses",
      dependencies: ["core"],
      initialize: bosses.initBosses,
      cleanup: bosses.cleanupBosses,
    },
    { id: "materia", dependencies: ["core"], initialize: materia.initMateria },
    {
      id: "rpg",
      dependencies: ["core", "classes", "profiles", "shop"],
      initialize: rpg.initRpg,
      cleanup: rpg.cleanupRpg,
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
    {
      id: "mapvote",
      dependencies: ["core"],
      initialize: mapvote.initMapVote,
      cleanup: mapvote.cleanupMapVote,
    },
    {
      id: "bots",
      dependencies: ["core", "director", "weapons", "bosses"],
      initialize: bots.initBots,
      snapshot: bots.snapshotBots,
      restore: bots.restoreBots,
      cleanup: bots.cleanupBots,
    },
    {
      id: "ez-compat",
      dependencies: ["core"],
      initialize: ezCompat.initEzCompat,
      snapshot: ezCompat.snapshotEzCompat,
      restore: ezCompat.restoreEzCompat,
      cleanup: ezCompat.cleanupEzCompat,
    },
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
