import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { register } from "node:module";
import { fileURLToPath } from "node:url";
import { createMockPlayer, createRezeMock, CsTeam } from "../scripts/modder/mock_reze.mjs";

register("../scripts/modder/loader.mjs", import.meta.url);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");

const DEFAULT_TEST_NEXTCLIENT_CONFIG = {
  enabled: true,
  welcome_message: true,
  bonus_xp_mult: 1.25,
  verified_free_vip_flags: "t",
  hwid_bans_enabled: true,
  cvar_sandbox: {
    cl_minmodels: "0",
    mp_footsteps: "1",
  },
  boss_hud_sprite: {
    enabled: true,
    channel: 1,
    sprite: "sprites/reze_boss_hp.spr",
    x: 0.5,
    y: 0.12,
    scale_x: 1.0,
    scale_y: 1.0,
    alpha: 230,
    render_mode: 5,
  },
  materia_hud_sprite: {
    enabled: true,
    channel: 2,
    sprite: "sprites/reze_materia_hud.spr",
    x: 0.03,
    y: 0.32,
    scale_x: 0.8,
    scale_y: 0.8,
    alpha: 210,
    render_mode: 5,
  },
  private_assets: [
    {
      path: "sprites/reze_boss_hp.spr",
      ncl_path: "sprites/nextclient/reze_boss_hp_hd.spr",
      replace: true,
    },
    {
      path: "sprites/reze_materia_hud.spr",
      ncl_path: "sprites/nextclient/reze_materia_hud.spr",
      replace: false,
    },
  ],
};

function createNextClientTestMock() {
  const mock = createRezeMock({ mapName: "ze_jurassicpark4", gameTime: 100.0 });
  const registeredAssets = [];
  let nativeStatsOverride = null;

  for (const fn of ["core.json", "weapons.json", "classes.json", "items.json", "rpg.json", "bots.json"]) {
    const raw = fs.readFileSync(path.join(REPO_ROOT, "configs/reze", fn), "utf8");
    mock.addVirtualFile(`addons/reze/configs/${fn}`, raw);
  }
  mock.addVirtualFile(
    "addons/reze/configs/lang/en.json",
    fs.readFileSync(path.join(REPO_ROOT, "configs/reze/lang/en.json"), "utf8")
  );
  mock.addVirtualFile(
    "addons/reze/configs/nextclient.json",
    JSON.stringify(DEFAULT_TEST_NEXTCLIENT_CONFIG, null, 2)
  );

  mock.server.realTime = 100.0;
  mock.server.log = (msg) => mock._prints.push(String(msg ?? ""));
  mock.server.apiVersions = { rehldsMajor: 3, rehldsMinor: 14, regameMajor: 5, regameMinor: 28 };
  mock.server.setCvarFloat = (k, v) => mock._cvars.set(k, String(v));
  mock.server.setCvarString = (k, v) => mock._cvars.set(k, String(v));
  mock.server.writeFileAtomic = (p, c) => mock.server.writeFile(p, c);
  mock.server.deleteFile = (p) => mock._files.delete(p);
  mock.server.sha256 = (s) => `sha256_${s}`;
  mock.server.registerNextClientAsset = (assetPath, nclPath, replace = true) => {
    registeredAssets.push({ path: assetPath, nclPath, replace: Boolean(replace) });
    return true;
  };
  mock.server.nextClientStats = () => {
    if (nativeStatsOverride) return nativeStatsOverride;
    return {
      activeClients: mock._players.filter((p) => p.connected && !p.bot && p.nextClient?.active).length,
      privateAssets: registeredAssets.length,
      userMsgIds: {
        sandboxCvar: 141,
        hudSprite: 142,
        clearHudSprite: 143,
        privatePrecache: 144,
      },
    };
  };
  mock.hud = {
    chat() {},
    centerText() {},
    hud() {},
    dhud() {},
    barTime2() {},
    scenarioIcon() {},
    statusIcon() {},
    money() {},
    screenFade() {},
    screenShake() {},
    statusText() {},
    deathMessage() {},
  };
  mock.semiclip = { setMode() {}, getMode: () => "humans", setPlayerTeam() {} };
  mock.physics = {
    setFastBhop() {},
    isFastBhop: () => false,
    setNoJumpSlowdown() {},
    isNoJumpSlowdown: () => false,
    setDoubleJump() {},
  };
  mock.hide = { setMode() {}, getMode: () => ({ mode: "off", radius: 0 }), refresh() {} };
  mock.bsp = { getMapData: () => ({ valid: false, bspVersion: 30, entities: [], objectives: [], parseTimeMs: 0 }) };

  function makePlayer(opts = {}) {
    const p = createMockPlayer(opts);
    p.userId = opts.userId ?? opts.id;
    p.ip = opts.ip || `10.0.0.${opts.id}`;
    p.hltv = Boolean(opts.hltv ?? false);
    p.origin = opts.origin || { x: 0, y: 0, z: 0 };
    p.velocity = opts.velocity || { x: 0, y: 0, z: 0 };
    p.viewAngles = opts.viewAngles || { x: 0, y: 0, z: 0 };
    p.viewOfs = { x: 0, y: 0, z: 18 };
    p.infoKeys = { ...(opts.infoKeys || {}) };
    p.getInfoKey = (k) => p.infoKeys[k] || "";
    p.hasItem = () => true;
    p.removeAllItems = () => true;
    p.forceJoinTeam = () => true;
    p.resetMaxSpeed = () => {};
    p.setNightVision = () => {};

    p.nextClient = opts.nextClient !== undefined
      ? opts.nextClient
      : { active: false, version: "", verified: false, platform: "", hwid: "" };
    p.sandboxCalls = [];
    p.hudSpriteCalls = [];
    p.clearHudSpriteCalls = [];
    p.setSandboxCvars = (cvars) => {
      p.sandboxCalls.push({ ...cvars });
      return true;
    };
    p.sendHudSprite = (spec) => {
      p.hudSpriteCalls.push({ ...spec, color: spec.color ? { ...spec.color } : undefined });
      return true;
    };
    p.clearHudSprite = (channel) => {
      p.clearHudSpriteCalls.push(channel);
      return true;
    };
    return p;
  }

  return {
    mock,
    registeredAssets,
    makePlayer,
    setNativeStatsOverride(val) {
      nativeStatsOverride = val;
    },
  };
}

function setNextClientOverride(mock, patch) {
  mock.addVirtualFile(
    "addons/reze/configs/nextclient.local.json",
    JSON.stringify(patch)
  );
}

function clearNextClientOverride(mock) {
  mock._files.delete("addons/reze/configs/nextclient.local.json");
}

const harness = createNextClientTestMock();
globalThis.__REZE_MOCK__ = harness.mock;

const cfg = await import("../native/scripts/core/config.js");
const { validateEffectiveConfig } = await import("../native/scripts/core/config_validation.js");
const core = await import("../native/scripts/core/engine.js");
const commands = await import("../native/scripts/core/commands.js");
const i18n = await import("../native/scripts/core/i18n.js");
const profiles = await import("../native/scripts/modules/profiles.js");
const economy = await import("../native/scripts/modules/economy.js");
const { createLifecycleRegistry } = await import("../native/scripts/core/lifecycle.js");
const nextclient = await import("../native/scripts/addons/nextclient.js");
const sdk = await import("../native/scripts/sdk/index.js");

// 1. Config domain loading & schema validation
cfg.loadConfig();
assert.equal(cfg.getDiagnostics().length, 0, "valid nextclient.json passes without diagnostics");
const ncDomain = cfg.getDomain("nextclient");
assert.equal(ncDomain.enabled, true);
assert.equal(ncDomain.bonus_xp_mult, 1.25);
assert.equal(ncDomain.private_assets.length, 2);

const badValidation = validateEffectiveConfig({
  nextclient: {
    enabled: "yes",
    bonus_xp_mult: -0.5,
    cvar_sandbox: { cl_minmodels: 0 },
    boss_hud_sprite: { channel: -1, render_mode: 99, alpha: 999 },
    private_assets: [{ path: "", ncl_path: "sprites/x.spr" }, { path: "sprites/a.spr" }],
  },
});
const badPaths = new Set(badValidation.diagnostics.map((d) => d.path));
assert.equal(badPaths.has("nextclient.enabled"), true);
assert.equal(badPaths.has("nextclient.bonus_xp_mult"), true);
assert.equal(badPaths.has("nextclient.cvar_sandbox.cl_minmodels"), true);
assert.equal(badPaths.has("nextclient.boss_hud_sprite.channel"), true);
assert.equal(badPaths.has("nextclient.boss_hud_sprite.render_mode"), true);
assert.equal(badPaths.has("nextclient.boss_hud_sprite.alpha"), true);
assert.equal(badPaths.has("nextclient.private_assets.0.path"), true);
assert.equal(badPaths.has("nextclient.private_assets.1.ncl_path"), true);

// 2. Lifecycle initialization & initial private_assets registration
const registry = createLifecycleRegistry();
registry.register({ id: "core", dependencies: [], initialize: core.initCore });
registry.register({
  id: "commands",
  dependencies: ["core"],
  initialize: commands.initCommands,
  cleanup: commands.cleanupCommands,
});
registry.register({ id: "profiles", dependencies: ["core"], initialize: profiles.initProfiles });
registry.register({
  id: "i18n",
  dependencies: ["core", "commands", "profiles"],
  initialize: () => i18n.initI18n({ commands, core, profiles }),
  cleanup: i18n.cleanupI18n,
});
registry.register({ id: "economy", dependencies: ["core", "profiles"], initialize: economy.initEconomy });
registry.register({
  id: "nextclient",
  dependencies: ["core", "commands", "economy"],
  initialize: nextclient.initNextClient,
  cleanup: nextclient.cleanupNextClient,
});
registry.initializeAll();

assert.equal(harness.registeredAssets.length, 2, "private_assets registered on init when mapName set");
assert.deepEqual(harness.registeredAssets[0], {
  path: "sprites/reze_boss_hp.spr",
  nclPath: "sprites/nextclient/reze_boss_hp_hd.spr",
  replace: true,
});
assert.deepEqual(harness.registeredAssets[1], {
  path: "sprites/reze_materia_hud.spr",
  nclPath: "sprites/nextclient/reze_materia_hud.spr",
  replace: false,
});

// map_start re-registers private assets when enabled
harness.registeredAssets.length = 0;
harness.mock.emit("map_start", "ze_frostdrake");
assert.equal(harness.registeredAssets.length, 2, "private_assets registered on map_start");

// Players setup
const ncPlayer = harness.makePlayer({
  id: 1,
  name: "NexHero",
  authId: "STEAM_0:0:101",
  team: CsTeam.CT,
  nextClient: {
    active: true,
    version: "2.4.1",
    verified: true,
    platform: "windows",
    hwid: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  },
});
const vanillaPlayer = harness.makePlayer({
  id: 2,
  name: "VanillaJoe",
  authId: "STEAM_0:0:102",
  team: CsTeam.CT,
  nextClient: { active: false, version: "", verified: false, platform: "" },
});
const lateNcPlayer = harness.makePlayer({
  id: 3,
  name: "LateReady",
  authId: "STEAM_0:0:103",
  team: CsTeam.CT,
  nextClient: null,
});
const botPlayer = harness.makePlayer({
  id: 4,
  name: "YaPB",
  authId: "BOT",
  team: CsTeam.Terrorist,
  bot: true,
  nextClient: { active: true, version: "fake", verified: true, platform: "linux" },
});
const adminPlayer = harness.makePlayer({
  id: 5,
  name: "Admin",
  authId: "STEAM_0:0:105",
  team: CsTeam.CT,
  adminFlags: "a",
  nextClient: { active: false },
});

harness.mock._players.push(ncPlayer, vanillaPlayer, lateNcPlayer, botPlayer, adminPlayer);
commands.setAdminChecker((id) => id === 5);

const connectedEvents = [];
const unsubConnected = core.on("nextclient_connected", (ev) => connectedEvents.push(ev));

// 3. Detection, nextclient_ready, cvar_sandbox, welcome_message & vanilla parity
assert.equal(nextclient.isNextClient(ncPlayer.id), true);
assert.equal(nextclient.isNextClient(vanillaPlayer.id), false);
assert.equal(nextclient.isNextClient(botPlayer.id), false, "bots are never NextClient");
assert.deepEqual(nextclient.getClientInfo(ncPlayer.id), {
  playerId: 1,
  name: "NexHero",
  active: true,
  version: "2.4.1",
  verified: true,
  platform: "windows",
  hwid: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
});
assert.equal(nextclient.getClientInfo(vanillaPlayer.id), null);

// Vanilla & bot player_putinserver + nextclient_ready do nothing
harness.mock.emit("player_putinserver", vanillaPlayer);
harness.mock.emit("nextclient_ready", vanillaPlayer);
harness.mock.emit("player_putinserver", botPlayer);
harness.mock.emit("nextclient_ready", botPlayer);
assert.equal(vanillaPlayer.sandboxCalls.length, 0);
assert.equal(vanillaPlayer.chatLog.length, 0);
assert.equal(botPlayer.sandboxCalls.length, 0);
assert.equal(connectedEvents.length, 0);

// lateNcPlayer connects before NextClient handshake completes
harness.mock.emit("player_putinserver", lateNcPlayer);
assert.equal(lateNcPlayer.sandboxCalls.length, 0);
assert.equal(lateNcPlayer.chatLog.length, 0);
assert.equal(connectedEvents.length, 0);

// NextClient ready for ncPlayer: applies sandbox cvars, welcome chat, emits nextclient_connected
harness.mock.emit("nextclient_ready", ncPlayer);
assert.deepEqual(ncPlayer.sandboxCalls, [{ cl_minmodels: "0", mp_footsteps: "1" }]);
assert.equal(ncPlayer.chatLog.length, 1);
assert.match(ncPlayer.chatLog[0], /NextClient v2\.4\.1/);
assert.deepEqual(connectedEvents, [
  {
    playerId: 1,
    version: "2.4.1",
    verified: true,
    platform: "windows",
    hwid: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  },
]);

// Subsequent player_putinserver on same map must NOT duplicate welcome/sandbox/event
harness.mock.emit("player_putinserver", ncPlayer);
assert.equal(ncPlayer.sandboxCalls.length, 1);
assert.equal(ncPlayer.chatLog.length, 1);
assert.equal(connectedEvents.length, 1);

// map_start resets per-map welcome & sandbox so next map re-applies cleanly without duplicate connect event
harness.mock.emit("map_start", "ze_mako_reactor");
harness.mock.emit("player_putinserver", ncPlayer);
assert.equal(ncPlayer.sandboxCalls.length, 2);
assert.equal(ncPlayer.chatLog.length, 2);
assert.equal(connectedEvents.length, 1, "nextclient_connected only fires once per connection");

// lateNcPlayer finishes handshake via nextclient_ready({ player })
lateNcPlayer.nextClient = { active: true, version: "2.3.9", verified: false, platform: "linux" };
harness.mock.emit("nextclient_ready", { player: lateNcPlayer });
assert.equal(lateNcPlayer.sandboxCalls.length, 1);
assert.equal(lateNcPlayer.chatLog.length, 1);
assert.deepEqual(connectedEvents[1], {
  playerId: 3,
  version: "2.3.9",
  verified: false,
  platform: "linux",
  hwid: "",
});

// 4. Progressive Boss HP Bar Screen Sprite
ncPlayer.hudSpriteCalls.length = 0;
ncPlayer.clearHudSpriteCalls.length = 0;
vanillaPlayer.hudSpriteCalls.length = 0;
vanillaPlayer.clearHudSpriteCalls.length = 0;

core.emit("boss_spawned", { entId: 500, name: "Gargantua", maxHp: 1000 });
assert.equal(ncPlayer.hudSpriteCalls.length, 1);
assert.equal(vanillaPlayer.hudSpriteCalls.length, 0, "vanilla never receives boss HUD sprite");
const bossSpawnSprite = ncPlayer.hudSpriteCalls[0];
assert.equal(bossSpawnSprite.channel, 1);
assert.equal(bossSpawnSprite.sprite, "sprites/reze_boss_hp.spr");
assert.equal(bossSpawnSprite.scaleX, 1.0);
assert.ok(bossSpawnSprite.g > bossSpawnSprite.r, "full HP is green");

// 50% HP -> scaleX=0.5, amber
core.emit("boss_damaged", { entId: 500, hp: 500, maxHp: 1000 });
const bossMidSprite = ncPlayer.hudSpriteCalls.at(-1);
assert.equal(bossMidSprite.scaleX, 0.5);
assert.ok(bossMidSprite.r >= 200 && bossMidSprite.g >= 140 && bossMidSprite.b < 100, "mid HP is amber");

// 1% HP via boss_damage_post -> scaleX clamped to 0.05, red
core.emit("boss_damage_post", { entId: 500, damage: 490 });
const bossLowSprite = ncPlayer.hudSpriteCalls.at(-1);
assert.equal(bossLowSprite.scaleX, 0.05, "scaleX clamped to 0.05 minimum");
assert.ok(bossLowSprite.r > bossLowSprite.g * 2, "low HP is red");

// boss_defeated clears HUD sprite on NextClient only
core.emit("boss_defeated", { entId: 500, killerId: 1 });
assert.deepEqual(ncPlayer.clearHudSpriteCalls, [1]);
assert.equal(vanillaPlayer.clearHudSpriteCalls.length, 0);

// boss_spawn + boss_killed + round_end also clear cleanly
core.emit("boss_spawn", { ent: 501, name: "MapBoss", maxHp: 2000 });
assert.equal(ncPlayer.clearHudSpriteCalls.length, 1);
core.emit("boss_killed", { ent: 501, killerId: 1 });
assert.deepEqual(ncPlayer.clearHudSpriteCalls, [1, 1]);

core.emit("boss_spawned", { entId: 502, name: "RoundBoss", maxHp: 1000 });
core.emit("round_end", { reason: core.WinReason.HUMANS_ESCAPED });
assert.deepEqual(ncPlayer.clearHudSpriteCalls, [1, 1, 1]);
assert.equal(vanillaPlayer.clearHudSpriteCalls.length, 0);

// 5. Progressive Materia Carrier Indicator
ncPlayer.hudSpriteCalls.length = 0;
ncPlayer.clearHudSpriteCalls.length = 0;
vanillaPlayer.hudSpriteCalls.length = 0;
vanillaPlayer.clearHudSpriteCalls.length = 0;

core.emit("materia_pickup", { playerId: ncPlayer.id, materiaType: "frost" });
assert.equal(ncPlayer.hudSpriteCalls.length, 1);
assert.equal(ncPlayer.hudSpriteCalls[0].channel, 2);
assert.equal(ncPlayer.hudSpriteCalls[0].sprite, "sprites/reze_materia_hud.spr");
assert.deepEqual(ncPlayer.hudSpriteCalls[0].color, { r: 80, g: 190, b: 255 });

// Vanilla carrier untouched
core.emit("materia_pickup", { playerId: vanillaPlayer.id, materiaType: "fire" });
assert.equal(vanillaPlayer.hudSpriteCalls.length, 0);

// Drop clears NextClient indicator, never vanilla
core.emit("materia_dropped", { playerId: ncPlayer.id });
core.emit("materia_dropped", { playerId: vanillaPlayer.id });
assert.deepEqual(ncPlayer.clearHudSpriteCalls, [2]);
assert.equal(vanillaPlayer.clearHudSpriteCalls.length, 0);

// Disconnect clears both active Boss and Materia HUD sprites for NextClient
core.emit("boss_spawned", { entId: 503, maxHp: 1000 });
core.emit("materia_pickup", { playerId: lateNcPlayer.id, materiaType: "heal" });
lateNcPlayer.clearHudSpriteCalls.length = 0;
lateNcPlayer.connected = false;
harness.mock.emit("player_disconnect", { playerId: lateNcPlayer.id, reason: "quit" });
assert.deepEqual(lateNcPlayer.clearHudSpriteCalls.sort((a, b) => a - b), [1, 2]);
core.emit("round_end", { reason: core.WinReason.DRAW });

// 6. Optional XP Multiplier (bonus_xp_mult > 1.0) & SKIP_MULT_REASONS
economy.setXp(ncPlayer.id, 0);
economy.setXp(vanillaPlayer.id, 0);

economy.addXp(ncPlayer.id, 100, "escape", false);
economy.addXp(vanillaPlayer.id, 100, "escape", false);
assert.equal(economy.getXp(ncPlayer.id), 125, "NextClient receives 1.25x gameplay XP");
assert.equal(economy.getXp(vanillaPlayer.id), 100, "Vanilla receives exact 1.0x gameplay XP");

for (const skipReason of ["admin", "quest", "api", "refund"]) {
  const before = economy.getXp(ncPlayer.id);
  economy.addXp(ncPlayer.id, 100, skipReason, false);
  assert.equal(economy.getXp(ncPlayer.id), before + 100, `reason '${skipReason}' is never multiplied`);
}

// Disabled state prevents XP mult, cvar sandbox, welcome, private assets, and HUD sprites
setNextClientOverride(harness.mock, { enabled: false });
cfg.reloadConfig();

const ncXpBeforeDisabled = economy.getXp(ncPlayer.id);
economy.addXp(ncPlayer.id, 100, "escape", false);
assert.equal(economy.getXp(ncPlayer.id), ncXpBeforeDisabled + 100, "no bonus XP when disabled");

harness.registeredAssets.length = 0;
harness.mock.emit("map_start", "ze_disabled");
assert.equal(harness.registeredAssets.length, 0, "no private assets registered when disabled");

const sandboxBeforeDisabled = ncPlayer.sandboxCalls.length;
const chatBeforeDisabled = ncPlayer.chatLog.length;
harness.mock.emit("player_putinserver", ncPlayer);
assert.equal(ncPlayer.sandboxCalls.length, sandboxBeforeDisabled, "no sandbox when disabled");
assert.equal(ncPlayer.chatLog.length, chatBeforeDisabled, "no welcome when disabled");

const bossSpriteBeforeDisabled = ncPlayer.hudSpriteCalls.length;
core.emit("boss_spawned", { entId: 600, maxHp: 1000 });
assert.equal(ncPlayer.hudSpriteCalls.length, bossSpriteBeforeDisabled, "no boss sprite when disabled");

clearNextClientOverride(harness.mock);
cfg.reloadConfig();
harness.registeredAssets.length = 0;
harness.mock.emit("map_start", "ze_re_enabled");
assert.equal(harness.registeredAssets.length, 2);
core.emit("round_end", { reason: core.WinReason.DRAW });

// 7. reze_nextclient_status command & SDK exports
const guestConsoleBefore = vanillaPlayer.consoleLog.length;
harness.mock.emit("client_command", {
  player: vanillaPlayer,
  command: "reze_nextclient_status",
  args: "",
  cancelled: false,
  cancel() { this.cancelled = true; },
});
assert.match(vanillaPlayer.consoleLog.slice(guestConsoleBefore).join(""), /permission/i);

adminPlayer.consoleLog.length = 0;
harness.mock.emit("client_command", {
  player: adminPlayer,
  command: "reze_nextclient_status",
  args: "",
  cancelled: false,
  cancel() { this.cancelled = true; },
});
const adminStatusOut = adminPlayer.consoleLog.join("");
assert.match(adminStatusOut, /Status\s*:\s*ENABLED/);
assert.match(adminStatusOut, /NexHero/);
assert.match(adminStatusOut, /2\.4\.1/);
assert.match(adminStatusOut, /verified=yes/);
assert.match(adminStatusOut, /platform=windows/);
assert.match(adminStatusOut, /hwid=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef/);
assert.match(adminStatusOut, /Verified VIP\s*:\s*t/);
assert.match(adminStatusOut, /HWID Bans:\s*ON \(0\)/);
assert.match(adminStatusOut, /hudSprite=142/);
assert.match(adminStatusOut, /PrivateAssets:\s*registered=2 configured=2/);
assert.match(adminStatusOut, /cl_minmodels=0/);

harness.mock._prints.length = 0;
harness.mock.runServerCommand("reze_nextclient_status", []);
assert.match(harness.mock._prints.join(""), /Active Clients \(1\)/);

// SDK namespace checks
assert.equal(Object.isFrozen(sdk.nextclient), true);
assert.deepEqual(Object.keys(sdk.nextclient).sort(), [
  "banHwid",
  "clearHudSprite",
  "getClientInfo",
  "getStats",
  "isHwidBanned",
  "isNextClient",
  "listHwidBans",
  "sendHudSprite",
  "setSandboxCvars",
  "unbanHwid",
]);
assert.equal(sdk.nextclient.isNextClient(ncPlayer.id), true);
assert.equal(sdk.nextclient.setSandboxCvars(vanillaPlayer.id, { cl_minmodels: "1" }), false);
assert.equal(sdk.nextclient.setSandboxCvars(ncPlayer.id, {}), false);
assert.equal(sdk.nextclient.setSandboxCvars(ncPlayer.id, { cl_lw: "1" }), true);
assert.equal(sdk.nextclient.sendHudSprite(vanillaPlayer.id, { channel: 3, sprite: "sprites/x.spr" }), false);
assert.equal(sdk.nextclient.sendHudSprite(ncPlayer.id, { channel: 3, sprite: "sprites/x.spr" }), true);
assert.equal(sdk.nextclient.clearHudSprite(vanillaPlayer.id, 3), false);
assert.equal(sdk.nextclient.clearHudSprite(ncPlayer.id, 3), true);

const stats = sdk.nextclient.getStats();
assert.equal(stats.activeCount, 1);
assert.equal(stats.privateAssetsRegistered, 2);
assert.equal(stats.userMsgIds.hudSprite, 142);

// Edge cases: map_end clears active boss & materia HUDs; player_killed_post & infect_post clear materia HUD; missing native nextClientStats fallback works
ncPlayer.clearHudSpriteCalls.length = 0;
core.emit("boss_spawned", { entId: 701, maxHp: 1000 });
core.emit("materia_pickup", { playerId: ncPlayer.id, materiaType: "wind" });
harness.mock.emit("map_end");
assert.deepEqual(ncPlayer.clearHudSpriteCalls.sort((a, b) => a - b), [1, 2]);

ncPlayer.clearHudSpriteCalls.length = 0;
core.emit("materia_pickup", { playerId: ncPlayer.id, materiaType: "fire" });
core.emit("player_killed_post", { victim: ncPlayer.id, attacker: 0 });
assert.deepEqual(ncPlayer.clearHudSpriteCalls, [2]);

ncPlayer.clearHudSpriteCalls.length = 0;
core.emit("materia_pickup", { playerId: ncPlayer.id, materiaType: "ammo" });
core.emit("infect_post", { victim: ncPlayer.id, attacker: 0, reason: core.InfectReason.CLAW });
assert.deepEqual(ncPlayer.clearHudSpriteCalls, [2]);

const savedNativeStatsFn = harness.mock.server.nextClientStats;
delete harness.mock.server.nextClientStats;
const fallbackStats = sdk.nextclient.getStats();
assert.equal(fallbackStats.native, null);
assert.equal(fallbackStats.privateAssetsRegistered, 2);
assert.deepEqual(fallbackStats.userMsgIds, {});
harness.mock.server.nextClientStats = savedNativeStatsFn;

unsubConnected();
registry.cleanupAll();
assert.equal(
  commands.listCommands({ helpCategory: "custom" }).some((c) => c.id === "reze_nextclient_status"),
  false
);

console.log("PASS: NextClient Progressive UX, Schemas & SDK");
