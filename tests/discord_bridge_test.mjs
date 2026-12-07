import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { register } from "node:module";
import { fileURLToPath } from "node:url";
import { createMockPlayer, createRezeMock, CsTeam } from "../scripts/modder/mock_reze.mjs";

register("../scripts/modder/loader.mjs", import.meta.url);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const OUTBOX_DIR = "addons/reze/data/webhook_bridge/outbox";

function createDiscordBridgeTestMock() {
  const mock = createRezeMock({ mapName: "ze_jurassicpark4", gameTime: 100.0 });
  const atomicWrites = [];

  for (const fn of ["core.json", "weapons.json", "classes.json", "items.json", "rpg.json", "bots.json", "retention.json"]) {
    const raw = fs.readFileSync(path.join(REPO_ROOT, "configs/reze", fn), "utf8");
    mock.addVirtualFile(`addons/reze/configs/${fn}`, raw);
  }

  mock.server.realTime = 100.0;
  mock.server.setCvarFloat = (k, v) => mock._cvars.set(k, String(v));
  mock.server.setCvarString = (k, v) => mock._cvars.set(k, String(v));
  mock.server.writeFileAtomic = (relPath, content, keepBackup = true) => {
    atomicWrites.push({ relPath, keepBackup });
    return mock.server.writeFile(relPath, content);
  };
  mock.server.deleteFile = (relPath) => {
    const key = String(relPath);
    if (!mock._files.has(key)) return false;
    mock._files.delete(key);
    const slash = key.lastIndexOf("/");
    const parent = slash > 0 ? key.slice(0, slash) : "";
    const base = slash > 0 ? key.slice(slash + 1) : key;
    if (mock._dirs.has(parent)) {
      mock._dirs.set(
        parent,
        mock._dirs.get(parent).filter((entry) => entry !== base)
      );
    }
    return true;
  };

  return { mock, atomicWrites };
}

function clearOutbox(mock) {
  for (const name of mock.server.listDir(OUTBOX_DIR)) {
    mock.server.deleteFile(`${OUTBOX_DIR}/${name}`);
  }
}

function readOutboxPayloads(mock) {
  return mock.server
    .listDir(OUTBOX_DIR)
    .sort()
    .map((name) => ({
      name,
      data: JSON.parse(mock.server.readFile(`${OUTBOX_DIR}/${name}`)),
    }));
}

function setDiscordOverride(mock, discordCfg) {
  mock.addVirtualFile(
    "addons/reze/configs/retention.local.json",
    JSON.stringify({ discord: discordCfg })
  );
}

const { mock, atomicWrites } = createDiscordBridgeTestMock();
globalThis.__REZE_MOCK__ = mock;

const cfg = await import("../native/scripts/core/config.js");
const core = await import("../native/scripts/core/engine.js");
const commands = await import("../native/scripts/core/commands.js");
const { createLifecycleRegistry } = await import("../native/scripts/core/lifecycle.js");
const discordBridge = await import("../native/scripts/addons/discord_bridge.js");
const sdk = await import("../native/scripts/sdk/index.js");

cfg.loadConfig();
assert.equal(cfg.getDiagnostics().length, 0, "base retention.json loads without diagnostics");
assert.equal(cfg.getDomain("retention").discord.enabled, false, "discord bridge defaults to disabled");

const registry = createLifecycleRegistry();
registry.register({
  id: "core",
  dependencies: [],
  initialize: () => {},
});
registry.register({
  id: "commands",
  dependencies: ["core"],
  initialize: commands.initCommands,
  cleanup: commands.cleanupCommands,
});
registry.register({
  id: "discordBridge",
  dependencies: ["core", "commands"],
  initialize: discordBridge.initDiscordBridge,
  cleanup: discordBridge.cleanupDiscordBridge,
});
registry.initializeAll();

const adminPlayer = createMockPlayer({ id: 1, name: "BridgeAdmin", team: CsTeam.CT, adminFlags: "a" });
const guestPlayer = createMockPlayer({ id: 2, name: "Guest", team: CsTeam.CT, adminFlags: "" });
mock._players.push(adminPlayer, guestPlayer);
commands.setAdminChecker((id) => id === 1);

// 1. Disabled guard: no events or explicit test enqueue while disabled
assert.deepEqual(
  discordBridge.sendDiscordEvent("map_start", { title: "Ignored" }),
  { ok: false, reason: "disabled" }
);
mock.emit("map_start", "ze_disabled");
core.emit("round_end", { reason: core.WinReason.HUMANS_ESCAPED });
core.emit("boss_defeated", { entId: 101, name: "Gargantua", killerId: 1 });
core.emit("happy_hour_changed", { active: true, windowIds: ["night_free_vip"] });
core.emit("admin_alert", { message: "Ignored alert" });
assert.equal(mock.server.listDir(OUTBOX_DIR).length, 0, "disabled guard writes zero outbox files");

mock._prints.length = 0;
mock.runServerCommand("reze_discord_test", ["disabled", "check"]);
assert.match(mock._prints.join(""), /disabled/i);
assert.equal(mock.server.listDir(OUTBOX_DIR).length, 0);

// 2. Enable bridge with configurable cooldown & max_queue_files
setDiscordOverride(mock, {
  enabled: true,
  server_name: "Test ZE Community",
  events: {
    map_start: true,
    escape_win: true,
    boss_kill: true,
    happy_hour: true,
    admin_alert: true,
  },
  cooldown_seconds: 10,
  max_queue_files: 10,
});
cfg.reloadConfig();

// map_start enqueue via writeFileAtomic(keepBackup=false)
mock.emit("map_start", "ze_jurassicpark4");
let queued = readOutboxPayloads(mock);
assert.equal(queued.length, 1);
assert.match(queued[0].name, /^\d+_\d+_map_start\.json$/);
assert.equal(queued[0].data.eventType, "map_start");
assert.equal(queued[0].data.serverName, "Test ZE Community");
assert.match(queued[0].data.description, /ze_jurassicpark4/);
assert.equal(atomicWrites[0].keepBackup, false);

// Cooldown throttling: second map_start inside 10s is dropped
mock._gameTime += 3;
mock.emit("map_start", "ze_throttled");
assert.equal(mock.server.listDir(OUTBOX_DIR).length, 1);
assert.equal(discordBridge.getDiscordBridgeStatus().droppedCount, 1);

// Advancing past cooldown allows next map_start
mock._gameTime += 11;
mock.emit("map_start", "ze_frostdrake");
assert.equal(mock.server.listDir(OUTBOX_DIR).length, 2);

// round_end: zombie win is ignored; human escape enqueues escape_win
clearOutbox(mock);
core.emit("round_end", { reason: core.WinReason.ZOMBIES_INFECTED_ALL });
core.emit("round_end", { reason: core.WinReason.DRAW });
assert.equal(mock.server.listDir(OUTBOX_DIR).length, 0);

core.emit("round_end", { reason: core.WinReason.HUMANS_ESCAPED });
queued = readOutboxPayloads(mock);
assert.equal(queued.length, 1);
assert.equal(queued[0].data.eventType, "escape_win");
assert.match(queued[0].data.title, /Humans Escaped/i);

// boss defeat event (`boss_defeated` from addons/bosses + `boss_killed` from director)
clearOutbox(mock);
core.emit("boss_defeated", { entId: 201, presetKey: "gargantua", name: "Gargantua", killerId: 1 });
queued = readOutboxPayloads(mock);
assert.equal(queued.length, 1);
assert.equal(queued[0].data.eventType, "boss_kill");
assert.match(queued[0].data.description, /Gargantua/);
assert.equal(queued[0].data.fields.some((f) => f.value === "BridgeAdmin"), true);

mock._gameTime += 11;
core.emit("boss_killed", { ent: 202, name: "Director Tyrant", killerId: 1 });
assert.equal(readOutboxPayloads(mock).length, 2);

// happy_hour_changed: active false ignored; active true fires; same window ignored; window switch fires
clearOutbox(mock);
core.emit("happy_hour_changed", { active: false, windowIds: [] });
assert.equal(mock.server.listDir(OUTBOX_DIR).length, 0);

core.emit("happy_hour_changed", {
  active: true,
  windowIds: ["night_free_vip"],
  activeWindows: [{ id: "night_free_vip", name: "Night Free-VIP", xp_mult: 1.25, ap_mult: 1.25 }],
  xpMult: 1.25,
  apMult: 1.25,
  freeVipFlags: "t",
});
assert.equal(readOutboxPayloads(mock).length, 1);

// Redundant tick / same window must not duplicate even after cooldown
mock._gameTime += 15;
core.emit("happy_hour_changed", {
  active: true,
  windowIds: ["night_free_vip"],
  activeWindows: [{ id: "night_free_vip", name: "Night Free-VIP" }],
});
assert.equal(readOutboxPayloads(mock).length, 1);

// Switching to a second active window fires
core.emit("happy_hour_changed", {
  active: true,
  windowIds: ["weekend_boost"],
  activeWindows: [{ id: "weekend_boost", name: "Weekend XP & AP Boost" }],
  xpMult: 1.5,
  apMult: 1.25,
});
queued = readOutboxPayloads(mock);
assert.equal(queued.length, 2);
assert.equal(queued[1].data.eventType, "happy_hour");
assert.match(queued[1].data.description, /Weekend XP & AP Boost/);

// admin_alert event
clearOutbox(mock);
core.emit("admin_alert", {
  action: "kick",
  adminName: "BridgeAdmin",
  targetName: "Griefer",
  reason: "Blocking door",
});
queued = readOutboxPayloads(mock);
assert.equal(queued.length, 1);
assert.equal(queued[0].data.eventType, "admin_alert");
assert.match(queued[0].data.title, /kick/i);
assert.equal(queued[0].data.description, "Blocking door");

// 3. max_queue_files cap enforcement
clearOutbox(mock);
setDiscordOverride(mock, {
  enabled: true,
  server_name: "Capped Server",
  events: {
    map_start: true,
    escape_win: true,
    boss_kill: true,
    happy_hour: true,
    admin_alert: true,
  },
  cooldown_seconds: 0,
  max_queue_files: 2,
});
cfg.reloadConfig();

assert.equal(discordBridge.sendDiscordEvent("custom_a", { title: "A" }).ok, true);
assert.equal(discordBridge.sendDiscordEvent("custom_b", { title: "B" }).ok, true);
const capFail = discordBridge.sendDiscordEvent("custom_c", { title: "C" });
assert.equal(capFail.ok, false);
assert.equal(capFail.reason, "queue_full");
assert.equal(mock.server.listDir(OUTBOX_DIR).length, 2);

// 4. reze_discord_test command (adminOnly + console + server + skips cooldown)
clearOutbox(mock);
setDiscordOverride(mock, {
  enabled: true,
  server_name: "Cmd Test Server",
  events: {
    map_start: false,
    escape_win: true,
    boss_kill: true,
    happy_hour: true,
    admin_alert: true,
  },
  cooldown_seconds: 60,
  max_queue_files: 10,
});
cfg.reloadConfig();

// Per-event toggle disables map_start without dropping
assert.deepEqual(
  discordBridge.sendDiscordEvent("map_start", { title: "Off" }),
  { ok: false, reason: "event_disabled" }
);

// Guest console denied
mock.emit("client_command", {
  player: guestPlayer,
  command: "reze_discord_test",
  args: "nope",
  cancelled: false,
  cancel() { this.cancelled = true; },
});
assert.match(guestPlayer.consoleLog.join(""), /permission/i);
assert.equal(mock.server.listDir(OUTBOX_DIR).length, 0);

// Admin console succeeds twice back-to-back despite 60s cooldown
mock.emit("client_command", {
  player: adminPlayer,
  command: "reze_discord_test",
  args: "first admin ping",
  cancelled: false,
  cancel() { this.cancelled = true; },
});
mock.runServerCommand("reze_discord_test", ["second", "rcon", "ping"]);
queued = readOutboxPayloads(mock);
assert.equal(queued.length, 2);
assert.equal(queued[0].data.description, "first admin ping");
assert.equal(queued[1].data.description, "second rcon ping");

// 5. SDK exports & status shape
assert.equal(Object.isFrozen(sdk.discord), true);
assert.deepEqual(Object.keys(sdk.discord).sort(), ["getBridgeStatus", "sendEvent"]);
assert.equal(Object.isFrozen(sdk.retention), true);
assert.deepEqual(
  Object.keys(sdk.retention).sort(),
  ["evaluateHappyHourAt", "getActiveQuests", "getHappyHourState", "getPlayerQuestProgress"]
);

const status = sdk.discord.getBridgeStatus();
assert.deepEqual(Object.keys(status).sort(), [
  "cooldownSeconds",
  "droppedCount",
  "enabled",
  "events",
  "maxQueueFiles",
  "queuedCount",
  "sentCount",
  "serverName",
]);
assert.equal(status.queuedCount, 2);
assert.equal(status.enabled, true);

const sdkSend = sdk.discord.sendEvent("sdk_ping", { title: "SDK", description: "Hello" });
assert.equal(sdkSend.ok, true);
assert.equal(sdk.discord.getBridgeStatus().queuedCount, 3);

// Cleanup unregisters commands
assert.equal(
  commands.listCommands({ helpCategory: "custom" }).some((c) => c.id === "reze_discord_test"),
  true
);
registry.cleanupAll();
assert.equal(commands.listCommands({ helpCategory: "custom" }).length, 0);

console.log("PASS: Discord Bridge Outbox, Cooldowns, Commands & SDK");
