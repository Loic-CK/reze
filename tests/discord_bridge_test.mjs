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
  const enLangRaw = fs.readFileSync(path.join(REPO_ROOT, "configs/reze/lang/en.json"), "utf8");
  mock.addVirtualFile("addons/reze/configs/lang/en.json", enLangRaw);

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
const i18n = await import("../native/scripts/core/i18n.js");
const commands = await import("../native/scripts/core/commands.js");
const admin = await import("../native/scripts/modules/admin.js");
const profiles = await import("../native/scripts/modules/profiles.js");
const { createLifecycleRegistry } = await import("../native/scripts/core/lifecycle.js");
const discordBridge = await import("../native/scripts/addons/discord_bridge.js");
const sdk = await import("../native/scripts/sdk/index.js");

cfg.loadConfig();
i18n.initI18n();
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
  id: "profiles",
  dependencies: ["core"],
  initialize: profiles.initProfiles,
});
registry.register({
  id: "admin",
  dependencies: ["core", "commands"],
  initialize: admin.initAdmin,
});
registry.register({
  id: "discordBridge",
  dependencies: ["core", "commands", "profiles", "admin"],
  initialize: discordBridge.initDiscordBridge,
  cleanup: discordBridge.cleanupDiscordBridge,
});
registry.initializeAll();

const adminPlayer = createMockPlayer({
  id: 1,
  name: "BridgeAdmin",
  authId: "STEAM_0:1:1001",
  team: CsTeam.CT,
  adminFlags: "a",
});
const guestPlayer = createMockPlayer({
  id: 2,
  name: "Guest",
  authId: "STEAM_0:0:2002",
  team: CsTeam.CT,
  adminFlags: "",
});
const suspectPlayer = createMockPlayer({
  id: 3,
  name: "Grief[Bot]@everyone",
  authId: "STEAM_0:1:3003",
  team: CsTeam.CT,
  adminFlags: "",
  nextClient: {
    active: true,
    version: "2.5.5",
    verified: true,
    platform: "windows",
    hwid: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
  },
});
mock._players.push(adminPlayer, guestPlayer, suspectPlayer);
commands.setAdminChecker((id) => id === 1);
mock.emit("player_putinserver", guestPlayer);
mock.emit("player_putinserver", suspectPlayer);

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
const outboxWrite = atomicWrites.find((w) => w.relPath.startsWith(OUTBOX_DIR));
assert.equal(outboxWrite.keepBackup, false);

// Cooldown throttling: second map_start inside 10s is dropped
mock._gameTime += 3;
mock.emit("map_start", "ze_throttled");
assert.equal(mock.server.listDir(OUTBOX_DIR).length, 1);
assert.equal(discordBridge.getDiscordBridgeStatus().droppedCount, 1);

// Advancing past cooldown allows next map_start
mock._gameTime += 11;
mock.emit("map_start", "ze_frostdrake");
assert.equal(mock.server.listDir(OUTBOX_DIR).length, 2);

// Real map change: map_end resets gameTime cooldown stamps so the next map starting
// at gameTime = 1.0 is never falsely throttled by the prior map's map_start stamp.
clearOutbox(mock);
const dropsBeforeMapReset = discordBridge.getDiscordBridgeStatus().droppedCount;
mock._gameTime = 1.0;
mock.emit("map_start", "ze_jurassicpark4");
mock.emit("map_end");
mock._gameTime = 1.0;
mock.emit("map_start", "ze_lotr_moria");
const mapChangeQueued = readOutboxPayloads(mock);
assert.equal(mapChangeQueued.length, 2, "both maps at gameTime=1.0 must enqueue across map_end");
assert.match(mapChangeQueued[1].data.description, /ze_lotr_moria/);
assert.equal(discordBridge.getDiscordBridgeStatus().droppedCount, dropsBeforeMapReset);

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
assert.deepEqual(
  Object.keys(sdk.discord).sort(),
  [
    "confirmLink",
    "createLinkCode",
    "getBridgeStatus",
    "getLinkInfo",
    "getRecentGriefHistory",
    "sendEvent",
    "submitPlayerReport",
    "unlinkAccount",
  ]
);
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

// 6. Anti-grief /report ring buffer, sanitization, HWID & cooldown
clearOutbox(mock);
mock._gameTime = 200.0;
core.emit("trigger_activated", { activatorId: 3, entityId: 42, targetname: "gate_1", message: "Main Gate" });
mock.emit("entity_breakable_damage", {
  entity: { id: 77, classname: "func_breakable", targetname: "bridge_plank" },
  attacker: suspectPlayer,
  damage: 60,
});
mock._gameTime = 200.5;
mock.emit("entity_breakable_damage", {
  entity: { id: 77, classname: "func_breakable", targetname: "bridge_plank" },
  attacker: suspectPlayer,
  damage: 45,
});
mock._gameTime = 202.0;
mock.emit("entity_breakable_killed", {
  entity: { id: 77, classname: "func_breakable", targetname: "bridge_plank" },
  attacker: suspectPlayer,
});

const history = sdk.discord.getRecentGriefHistory(3, { nowSec: 202.0 });
assert.equal(history.length, 3, "two rapid breakable damage ticks coalesce into one entry");
assert.equal(history[1].damage, 105);
assert.equal(history[2].type, "breakable_killed");

// Self-report rejected
guestPlayer.chatLog.length = 0;
mock.emit("client_command", {
  player: guestPlayer,
  command: "say",
  args: '"/report Guest door blocking"',
  cancelled: false,
  cancel() { this.cancelled = true; },
});
assert.match(guestPlayer.chatLog.join(""), /cannot report yourself/i);
assert.equal(mock.server.listDir(OUTBOX_DIR).length, 0);

// Valid /report enqueues sanitized player_report with AuthID, HWID & history
mock.emit("client_command", {
  player: guestPlayer,
  command: "say",
  args: '"/report #3 @everyone broke bridge *early*"',
  cancelled: false,
  cancel() { this.cancelled = true; },
});
assert.match(guestPlayer.chatLog.join(""), /sent to Demo Reviewers/i);
const reportFiles = readOutboxPayloads(mock);
assert.equal(reportFiles.length, 1);
const reportDoc = reportFiles[0].data;
assert.equal(reportDoc.eventType, "player_report");
assert.ok(!reportDoc.description.includes("@everyone"), "nickname @everyone must be neutralized");
const authField = reportDoc.fields.find((f) => f.name === "AuthID / HWID")?.value || "";
assert.match(authField, /STEAM_0:1:3003/);
assert.match(authField, /a1b2c3d4e5f6/);
const reasonField = reportDoc.fields.find((f) => f.name === "Reason")?.value || "";
assert.ok(!reasonField.includes("@everyone"), "reason @everyone must be neutralized");
const timelineField = reportDoc.fields.find((f) => f.name === "Recent Triggers / Breakables")?.value || "";
assert.match(timelineField, /trigger: Main Gate/);
assert.match(timelineField, /dmg #77 \(105\)/);
assert.match(timelineField, /broke #77: bridge\\_plank/);
assert.equal(reportDoc.reportMeta.history.length, 3);

// Per-reporter cooldown blocks immediate repeat report
mock._gameTime = 210.0;
const cdRes = sdk.discord.submitPlayerReport(guestPlayer, "#3", "still griefing");
assert.equal(cdRes.ok, false);
assert.equal(cdRes.reason, "cooldown");

// Server console `reze_report` enqueues player_report with telemetry
clearOutbox(mock);
mock._gameTime = 212.0;
mock.runServerCommand("reze_report", ["#3", "Console telemetry check"]);
const consoleReports = readOutboxPayloads(mock);
assert.equal(consoleReports.length, 1);
assert.equal(consoleReports[0].data.eventType, "player_report");
assert.equal(consoleReports[0].data.reportMeta.reporterName, "console");
assert.equal(consoleReports[0].data.reportMeta.suspectAuthId, "STEAM_0:1:3003");
assert.equal(consoleReports[0].data.reportMeta.history.length, 3);

// Map end clears ring buffers cleanly
mock.emit("map_end");
assert.equal(sdk.discord.getRecentGriefHistory(3).length, 0);

// 7. /linkdiscord one-time codes, confirmation, dynamic VIP filtering & unlink
setDiscordOverride(mock, {
  enabled: true,
  link: { enabled: true, code_ttl_seconds: 600, code_length: 8, free_vip_flags: "atle" },
});
cfg.reloadConfig();

guestPlayer.chatLog.length = 0;
mock.emit("client_command", {
  player: guestPlayer,
  command: "say",
  args: '"/linkdiscord"',
  cancelled: false,
  cancel() { this.cancelled = true; },
});
const codeMatch = guestPlayer.chatLog.join("\n").match(/Link code: \^3([A-F0-9]{8})\^1/);
assert.ok(codeMatch, "expected 8-char hex link code in chat");
const linkCode = codeMatch[1];
assert.equal(
  atomicWrites.some((w) => w.relPath === "addons/reze/data/discord_links_pending.json"),
  true
);

// Confirm via admin server command -> grants filtered Free-VIP ("t" only, never "a","l","e")
assert.equal(admin.hasAllFlags(2, "t"), false);
mock.runServerCommand("reze_discord_confirm_link", [linkCode, "123456789012345678"]);
assert.equal(admin.hasAllFlags(2, "t"), true, "linked player receives safe Free-VIP flag 't'");
assert.equal(admin.isAdmin(2), false, "linked VIP must never grant admin flags");
assert.equal(sdk.discord.getLinkInfo(2).linked, true);
assert.equal(sdk.discord.getLinkInfo(2).discordId, "123456789012345678");
assert.match(guestPlayer.chatLog.join("\n"), /Discord linked/);

// Reusing consumed code fails
assert.equal(sdk.discord.confirmLink(linkCode, "123456789012345678").ok, false);

// Persists across bridge cleanup/re-init
registry.cleanupAll();
registry.initializeAll();
assert.equal(admin.hasAllFlags(2, "t"), true, "linked Free-VIP persists across reload");

// Unlink revokes Free-VIP
mock.runServerCommand("reze_discord_unlink", ["Guest"]);
assert.equal(admin.hasAllFlags(2, "t"), false, "unlink revokes linked Free-VIP");
assert.equal(sdk.discord.getLinkInfo(2).linked, false);

// Cleanup unregisters commands
assert.equal(
  commands.listCommands({ helpCategory: "custom" }).some((c) => c.id === "reze_discord_test"),
  true
);
registry.cleanupAll();
assert.equal(commands.listCommands({ helpCategory: "custom" }).length, 0);

// 8. Runtime vmStats() admin_alert monitoring, cooldowns across map changes & reset safety
setDiscordOverride(mock, {
  enabled: true,
  server_name: "Runtime Alert Server",
  events: { map_start: false, escape_win: false, boss_kill: false, happy_hour: false, admin_alert: true },
  cooldown_seconds: 0,
  max_queue_files: 20,
});
cfg.reloadConfig();
clearOutbox(mock);

// Guard when vmStats() is absent or throws
delete mock.server.vmStats;
registry.initializeAll();
assert.deepEqual(discordBridge.checkRuntimeAlerts({ nowSec: 1000 }), { checked: false, alerted: [] });
mock.server.vmStats = () => { throw new Error("boom"); };
assert.deepEqual(discordBridge.checkRuntimeAlerts({ nowSec: 1015 }), { checked: false, alerted: [] });
mock.server.vmStats = () => ({ partial: true });
assert.deepEqual(discordBridge.checkRuntimeAlerts({ nowSec: 1030 }), { checked: false, alerted: [] });

// Baseline sample never alerts even with non-zero counters
let vmState = { watchdogTrips: 2, exceptionsCaught: 10, lastError: "" };
mock.server.vmStats = () => ({ ...vmState });
assert.deepEqual(discordBridge.checkRuntimeAlerts({ nowSec: 1045 }), { checked: true, alerted: [] });
assert.equal(mock.server.listDir(OUTBOX_DIR).length, 0);

// Small exception bump below spike threshold (< 5) does not alert
vmState = { watchdogTrips: 2, exceptionsCaught: 14, lastError: "minor" };
assert.deepEqual(discordBridge.checkRuntimeAlerts({ nowSec: 1060 }), { checked: true, alerted: [] });
assert.equal(mock.server.listDir(OUTBOX_DIR).length, 0);

// Watchdog trip emits admin_alert with sanitized lastError
vmState = { watchdogTrips: 3, exceptionsCaught: 14, lastError: "loop @everyone timeout" };
assert.deepEqual(discordBridge.checkRuntimeAlerts({ nowSec: 1075 }), { checked: true, alerted: ["watchdog"] });
let rtAlerts = readOutboxPayloads(mock);
assert.equal(rtAlerts.length, 1);
assert.equal(rtAlerts[0].data.eventType, "admin_alert");
assert.match(rtAlerts[0].data.title, /Watchdog Trip/);
const errField = rtAlerts[0].data.fields.find((f) => f.name === "Last Error")?.value || "";
assert.ok(!errField.includes("@everyone"), "lastError @everyone must be neutralized");

// Cooldown survives map_end/map_start & gameTime reset
mock.emit("map_end");
mock._gameTime = 1.0;
mock.emit("map_start", "ze_next_map");
vmState = { watchdogTrips: 4, exceptionsCaught: 14, lastError: "repeat trip" };
assert.deepEqual(discordBridge.checkRuntimeAlerts({ nowSec: 1095 }), { checked: true, alerted: [] });
assert.equal(mock.server.listDir(OUTBOX_DIR).length, 1, "watchdog alert remains throttled across map change");

// Exception spike (>= 5) emits independently despite watchdog cooldown
vmState = { watchdogTrips: 4, exceptionsCaught: 20, lastError: "burst err" };
assert.deepEqual(discordBridge.checkRuntimeAlerts({ nowSec: 1110 }), { checked: true, alerted: ["exceptions"] });
rtAlerts = readOutboxPayloads(mock);
assert.equal(rtAlerts.length, 2);
assert.match(rtAlerts[1].data.title, /Exception Spike/);

// Counter reset (reload/restart) re-baselines without false alert
vmState = { watchdogTrips: 0, exceptionsCaught: 0, lastError: "" };
assert.deepEqual(discordBridge.checkRuntimeAlerts({ nowSec: 1125 }), { checked: true, alerted: [] });
assert.equal(mock.server.listDir(OUTBOX_DIR).length, 2);

// After cooldown expires, new watchdog trip alerts again
vmState = { watchdogTrips: 1, exceptionsCaught: 0, lastError: "post-cooldown" };
assert.deepEqual(discordBridge.checkRuntimeAlerts({ nowSec: 1140 }), { checked: true, alerted: ["watchdog"] });
assert.equal(mock.server.listDir(OUTBOX_DIR).length, 3);

// Clock step backwards re-baselines cleanly
assert.deepEqual(discordBridge.checkRuntimeAlerts({ nowSec: 500 }), { checked: false, alerted: [] });
assert.equal(mock.server.listDir(OUTBOX_DIR).length, 3);

registry.cleanupAll();

console.log("PASS: Discord Bridge Outbox, Cooldowns, Commands & SDK");
