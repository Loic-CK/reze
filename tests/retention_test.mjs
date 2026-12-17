import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { register } from "node:module";
import { fileURLToPath } from "node:url";
import { createMockPlayer, createRezeMock, CsTeam } from "../scripts/modder/mock_reze.mjs";

register("../scripts/modder/loader.mjs", import.meta.url);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");

function createRetentionTestMock() {
  const mock = createRezeMock({ mapName: "ze_retention_test", gameTime: 100.0 });
  const globalChats = [];

  for (const fn of [
    "core.json",
    "weapons.json",
    "classes.json",
    "items.json",
    "rpg.json",
    "bots.json",
    "retention.json",
  ]) {
    const raw = fs.readFileSync(path.join(REPO_ROOT, "configs/reze", fn), "utf8");
    mock.addVirtualFile(`addons/reze/configs/${fn}`, raw);
  }
  const enLangRaw = fs.readFileSync(path.join(REPO_ROOT, "configs/reze/lang/en.json"), "utf8");
  mock.addVirtualFile("addons/reze/configs/lang/en.json", enLangRaw);

  mock.server.realTime = 100.0;
  mock.server.log = (msg) => mock._prints.push(String(msg ?? ""));
  mock.server.apiVersions = { rehldsMajor: 3, rehldsMinor: 14, regameMajor: 5, regameMinor: 28 };
  mock.server.setCvarFloat = (k, v) => mock._cvars.set(k, String(v));
  mock.server.setCvarString = (k, v) => mock._cvars.set(k, String(v));
  mock.server.writeFileAtomic = (p, c) => mock.server.writeFile(p, c);
  mock.server.deleteFile = (p) => mock._files.delete(p);
  mock.server.sha256 = (s) => `sha256_${s}`;
  mock.hud = {
    chat(_id, msg) {
      globalChats.push(String(msg ?? ""));
    },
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

  function makePlayer(opts) {
    const p = createMockPlayer(opts);
    p.userId = opts.id;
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
    return p;
  }

  return { mock, globalChats, makePlayer };
}

const harness = createRetentionTestMock();
globalThis.__REZE_MOCK__ = harness.mock;

const cfg = await import("../native/scripts/core/config.js");
const commands = await import("../native/scripts/core/commands.js");
const core = await import("../native/scripts/core/engine.js");
const engineState = await import("../native/scripts/core/engine/state.js");
const profiles = await import("../native/scripts/modules/profiles.js");
const economy = await import("../native/scripts/modules/economy.js");
const { CREDIT_REASON_LABELS } = await import("../native/scripts/modules/economy/model.js");
const admin = await import("../native/scripts/modules/admin.js");
const retention = await import("../native/scripts/addons/retention.js");

// Boot stack
cfg.loadConfig();
assert.deepEqual(cfg.getDiagnostics(), [], "retention.json passes effective config validation with zero diagnostics");
core.initCore();
commands.initCommands();
profiles.initProfiles();
economy.initEconomy();
admin.initAdmin();

// Deterministic baseline clock: Wednesday 2026-12-09 14:00:00 UTC (outside Night/Weekend HH)
const WED_14_UTC = Date.UTC(2026, 11, 9, 14, 0, 0);
const WED_23_UTC = Date.UTC(2026, 11, 9, 23, 0, 0);
const THU_03_UTC = Date.UTC(2026, 11, 10, 3, 0, 0);
const THU_14_UTC = Date.UTC(2026, 11, 10, 14, 0, 0);
const SAT_14_UTC = Date.UTC(2026, 11, 12, 14, 0, 0);
const SAT_23_UTC = Date.UTC(2026, 11, 12, 23, 0, 0);
const NEXT_WEEK_MON_UTC = Date.UTC(2026, 11, 14, 14, 0, 0);

let testNowMs = WED_14_UTC;
retention.setClockForTesting(() => testNowMs);
retention.initRetention();

// Create players: regular human, real admin, bot, HLTV
const player1 = harness.makePlayer({ id: 1, name: "Survivor", authId: "STEAM_0:0:111", team: CsTeam.CT });
const adminPlayer = harness.makePlayer({ id: 2, name: "RootAdmin", authId: "STEAM_0:0:222", team: CsTeam.CT });
const botPlayer = harness.makePlayer({ id: 3, name: "BotZed", authId: "BOT", team: CsTeam.Terrorist, bot: true });
const hltvPlayer = harness.makePlayer({ id: 4, name: "HLTV", authId: "HLTV", team: CsTeam.Spectator, hltv: true });

harness.mock.addVirtualFile("addons/reze/configs/users.ini", '"STEAM_0:0:222" "" "abcdefhl" "ce"\n');
cfg.reloadConfig();

harness.mock._players.push(player1, adminPlayer, botPlayer, hltvPlayer);
for (const p of [player1, adminPlayer, botPlayer, hltvPlayer]) {
  harness.mock.emit("player_connect", p);
  harness.mock.emit("player_putinserver", p);
}
core.setRole(1, core.Role.HUMAN);
core.setRole(2, core.Role.HUMAN);
core.setRole(3, core.Role.ZOMBIE);
engineState.setGameState(core.State.ACTIVE);

// 1. UTC date keys & ISO 8601 week keys
assert.equal(retention.getUtcDateKey(WED_14_UTC), "2026-12-09");
assert.equal(retention.getIsoWeekKey(WED_14_UTC), "2026-W50");
assert.equal(retention.getIsoWeekKey(Date.UTC(2024, 11, 30, 12, 0, 0)), "2025-W01");
assert.equal(retention.getIsoWeekKey(Date.UTC(2021, 0, 1, 12, 0, 0)), "2020-W53");
assert.equal(retention.getIsoWeekKey(NEXT_WEEK_MON_UTC), "2026-W51");

// 2. Deterministic quest selection across restarts & across days
const activeDay1 = retention.getActiveQuests(WED_14_UTC);
assert.equal(activeDay1.enabled, true);
assert.equal(activeDay1.daily.length, 3, "daily_count = 3");
assert.equal(activeDay1.weekly.length, 2, "weekly_count = 2");

retention.cleanupRetention();
retention.initRetention();
const activeDay1AfterRestart = retention.getActiveQuests(WED_14_UTC);
assert.deepEqual(
  activeDay1AfterRestart.daily.map((q) => q.id),
  activeDay1.daily.map((q) => q.id),
  "daily selection must be deterministic across restarts"
);
assert.deepEqual(
  activeDay1AfterRestart.weekly.map((q) => q.id),
  activeDay1.weekly.map((q) => q.id),
  "weekly selection must be deterministic across restarts"
);

// Across 14 days, selection rotates across the starter pool
const seenDailyIds = new Set();
for (let d = 0; d < 14; d++) {
  const qSet = retention.getActiveQuests(WED_14_UTC + d * 86400000);
  for (const q of qSet.daily) seenDailyIds.add(q.id);
}
assert.equal(seenDailyIds.size, 5, "all 5 daily pool quests appear across 14 days");

// 3. Configure deterministic test retention config covering all 5 metrics simultaneously in active daily + weekly
const allMetricsRetention = {
  quests: {
    enabled: true,
    daily_count: 5,
    weekly_count: 3,
    notify_progress: true,
    daily_pool: JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "configs/reze/retention.json"), "utf8")).quests.daily_pool,
    weekly_pool: JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "configs/reze/retention.json"), "utf8")).quests.weekly_pool,
  },
  happy_hour: JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "configs/reze/retention.json"), "utf8")).happy_hour,
  discord: JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "configs/reze/retention.json"), "utf8")).discord,
};
harness.mock.addVirtualFile("addons/reze/configs/retention.json", JSON.stringify(allMetricsRetention));
cfg.reloadConfig();

const completedEvents = [];
const questCreditGrants = [];
const questXpGrants = [];
const unsubQuestEv = core.on("quest_completed", (ev) => completedEvents.push(ev));
const unsubQuestCr = core.on("credits_changed", (ev) => {
  if (ev.playerId === 1 && ev.reason === "quest") questCreditGrants.push(ev.delta);
});
const unsubQuestXp = core.on("xp_change_pre", (ev) => {
  if (ev.playerId === 1 && ev.reason === "quest") questXpGrants.push(ev.delta);
});

economy.setCredits(1, 100);
economy.setXp(1, 0);

// Metric 1: damage_dealt (completes daily_damage_1 target=5000, advances weekly_damage_1=5000/50000)
// Note: economy itself also grants +20 AP / +100 XP for 5000 damage; quest adds +15 AP / +50 XP.
core.emit("damage_dealt", { attackerId: 1, victimId: 3, damage: 2500 });
core.emit("damage_dealt", { attackerId: 1, victimId: 3, damage: 2500 });
let prog = retention.getPlayerQuestProgress(1);
let dDmg = prog.daily.find((q) => q.id === "daily_damage_1");
let wDmg = prog.weekly.find((q) => q.id === "weekly_damage_1");
assert.equal(dDmg.progress, 5000);
assert.equal(dDmg.completed, true, "daily damage quest completed");
assert.equal(wDmg.progress, 5000);
assert.equal(wDmg.completed, false);
assert.deepEqual(questCreditGrants, [15], "+15 AP quest grant from daily_damage_1");
assert.deepEqual(questXpGrants, [50], "+50 XP quest grant from daily_damage_1");
assert.equal(economy.getCredits(1), 135, "100 base + 20 damage + 15 quest");
assert.equal(economy.getXp(1), 150, "100 damage + 50 quest");
assert.equal(completedEvents.length, 1);
assert.equal(completedEvents[0].period, "daily");
assert.equal(completedEvents[0].quest.id, "daily_damage_1");

// Duplicate damage does NOT double-reward daily_damage_1
core.emit("damage_dealt", { attackerId: 1, victimId: 3, damage: 1000 });
assert.deepEqual(questCreditGrants, [15], "no double AP quest reward after completion");
assert.deepEqual(questXpGrants, [50], "no double XP quest reward after completion");
assert.equal(completedEvents.length, 1);

// Metric 2: infections (CLAW & GRENADE count, FIRST_ZOMBIE ignored)
core.emit("infect_post", { attacker: 1, victim: 3, reason: core.InfectReason.FIRST_ZOMBIE });
assert.equal(retention.getPlayerQuestProgress(1).daily.find((q) => q.id === "daily_infect_1").progress, 0);
for (let i = 0; i < 5; i++) {
  core.emit("infect_post", {
    attacker: 1,
    victim: 3,
    reason: i % 2 === 0 ? core.InfectReason.CLAW : core.InfectReason.GRENADE,
  });
}
assert.equal(retention.getPlayerQuestProgress(1).daily.find((q) => q.id === "daily_infect_1").completed, true);
assert.deepEqual(questCreditGrants, [15, 15], "+15 AP quest grant from daily_infect_1");

// Metric 3: triggers (entityId > 0 counts; entityId === 0 ignored)
core.emit("trigger_activated", { entityId: 0, activatorId: 1 });
assert.equal(retention.getPlayerQuestProgress(1).daily.find((q) => q.id === "daily_trigger_1").progress, 0);
for (let i = 1; i <= 3; i++) {
  core.emit("trigger_activated", { entityId: 20 + i, activatorId: 1 });
}
assert.equal(retention.getPlayerQuestProgress(1).daily.find((q) => q.id === "daily_trigger_1").completed, true);
assert.deepEqual(questCreditGrants, [15, 15, 15], "+15 AP quest grant from daily_trigger_1");
unsubQuestCr();
unsubQuestXp();

// Metric 4: escapes (HUMANS_ESCAPED counts alive humans; HUMANS_SURVIVED ignored; bots ignored)
core.emit("round_end", { reason: core.WinReason.HUMANS_SURVIVED });
assert.equal(retention.getPlayerQuestProgress(1).daily.find((q) => q.id === "daily_escape_1").progress, 0);
core.emit("round_end", { reason: core.WinReason.HUMANS_ESCAPED });
core.emit("round_end", { reason: core.WinReason.HUMANS_ESCAPED });
assert.equal(retention.getPlayerQuestProgress(1).daily.find((q) => q.id === "daily_escape_1").completed, true);
assert.equal(retention.getPlayerQuestProgress(1).weekly.find((q) => q.id === "weekly_escape_1").progress, 2);
assert.equal(retention.getPlayerQuestProgress(3), null, "bots never track quests");

// Metric 5: boss_kills via both boss_defeated_participants and boss_killed
core.emit("boss_defeated_participants", {
  entId: 99,
  presetKey: "gargantua",
  killerId: 1,
  participants: [1, 2],
});
assert.equal(retention.getPlayerQuestProgress(1).daily.find((q) => q.id === "daily_boss_1").completed, true);
assert.equal(retention.getPlayerQuestProgress(2).daily.find((q) => q.id === "daily_boss_1").completed, true);
core.emit("boss_killed", { ent: 100, killerId: 1, name: "MapBoss" });
assert.equal(retention.getPlayerQuestProgress(1).weekly.find((q) => q.id === "weekly_boss_1").progress, 2);

// 4. Profile persistence + daily/weekly rollover
const prof1 = profiles.getProfileForPlayerId(1);
assert.equal(prof1.extensions.retention_quests.dailyKey, "2026-12-09");
assert.equal(prof1.extensions.retention_quests.weeklyKey, "2026-W50");
assert.equal(prof1.extensions.retention_quests.daily.daily_boss_1.completed, true);
profiles.flushAllProfiles(0);

// Simulated reload preserves progress
retention.cleanupRetention();
retention.initRetention();
assert.equal(retention.getPlayerQuestProgress(1).daily.find((q) => q.id === "daily_boss_1").completed, true);
assert.equal(retention.getPlayerQuestProgress(1).weekly.find((q) => q.id === "weekly_boss_1").progress, 2);

// Advance to next UTC day (same ISO week): daily resets, weekly kept!
testNowMs = THU_14_UTC;
prog = retention.getPlayerQuestProgress(1);
assert.equal(prog.dateKey, "2026-12-10");
assert.equal(prog.weekKey, "2026-W50");
assert.equal(prog.daily.every((q) => q.progress === 0 && !q.completed), true, "daily quests reset on new UTC day");
assert.equal(prog.weekly.find((q) => q.id === "weekly_boss_1").progress, 2, "weekly progress preserved across days");

// Advance to next ISO week: weekly resets too!
testNowMs = NEXT_WEEK_MON_UTC;
prog = retention.getPlayerQuestProgress(1);
assert.equal(prog.weekKey, "2026-W51");
assert.equal(prog.weekly.every((q) => q.progress === 0 && !q.completed), true, "weekly quests reset on new ISO week");
unsubQuestEv();

// Restore default retention.json for Happy Hour & /quests checks
harness.mock.addVirtualFile(
  "addons/reze/configs/retention.json",
  fs.readFileSync(path.join(REPO_ROOT, "configs/reze/retention.json"), "utf8")
);
cfg.reloadConfig();

// 5. /quests, /daily, /challenges interactive menu
const menusBefore = player1.menus.length;
harness.mock.emit("client_command", {
  player: player1,
  command: "say",
  args: '"/quests"',
  cancelled: false,
  cancel() { this.cancelled = true; },
});
assert.equal(player1.menus.length, menusBefore + 1, "/quests opens quest menu");
const qMenu = player1.menus.at(-1);
assert.equal(qMenu.spec.items.length, 5, "3 daily + 2 weekly entries shown");
assert.match(qMenu.spec.items[0].label, /\[DAILY\]/);
assert.match(qMenu.spec.items[3].label, /\[WEEKLY\]/);
qMenu.cb(0, qMenu.spec.items[0].id);

for (const alias of ["/daily", "/challenges"]) {
  const n = player1.menus.length;
  harness.mock.emit("client_command", {
    player: player1,
    command: "say",
    args: `"${alias}"`,
    cancelled: false,
    cancel() { this.cancelled = true; },
  });
  assert.equal(player1.menus.length, n + 1, `${alias} opens quest menu`);
}

// 6. Happy Hour window evaluation: normal, full-day, overnight wrap, timezone offset
const stWed14 = retention.evaluateHappyHourAt(WED_14_UTC);
assert.equal(stWed14.active, false);
assert.equal(stWed14.freeVipFlags, "");
assert.equal(stWed14.xpMult, 1.0);
assert.equal(stWed14.apMult, 1.0);

const stWed23 = retention.evaluateHappyHourAt(WED_23_UTC);
assert.equal(stWed23.active, true);
assert.deepEqual(stWed23.windowIds, ["night_free_vip"]);
assert.equal(stWed23.freeVipFlags, "t");
assert.equal(stWed23.xpMult, 1.25);
assert.equal(stWed23.apMult, 1.25);

const stThu03 = retention.evaluateHappyHourAt(THU_03_UTC);
assert.equal(stThu03.active, true, "overnight wrap active at 03:00 UTC");
assert.deepEqual(stThu03.windowIds, ["night_free_vip"]);
assert.equal(stThu03.freeVipFlags, "t");

const stSat14 = retention.evaluateHappyHourAt(SAT_14_UTC);
assert.equal(stSat14.active, true);
assert.deepEqual(stSat14.windowIds, ["weekend_boost"]);
assert.equal(stSat14.freeVipFlags, "");
assert.equal(stSat14.xpMult, 1.5);
assert.equal(stSat14.apMult, 1.25);

const stSat23 = retention.evaluateHappyHourAt(SAT_23_UTC);
assert.equal(stSat23.active, true);
assert.deepEqual(stSat23.windowIds, ["night_free_vip", "weekend_boost"]);
assert.equal(stSat23.freeVipFlags, "t", "union of free_vip_flags across active windows");
assert.equal(stSat23.xpMult, 1.5, "max xp_mult across active windows");
assert.equal(stSat23.apMult, 1.25, "max ap_mult across active windows");

// Custom schedule: timezone_offset_hours + normal range (18..22) + Friday-only overnight wrap (22..4)
const customRetention = {
  ...allMetricsRetention,
  happy_hour: {
    enabled: true,
    timezone_offset_hours: 2,
    announce: false,
    windows: [
      {
        id: "evening_normal",
        name: "Evening Normal",
        days: [3],
        start_hour: 18,
        end_hour: 22,
        free_vip_flags: "b",
        xp_mult: 1.2,
        ap_mult: 1.1,
      },
      {
        id: "fri_late",
        name: "Friday Late",
        days: [5],
        start_hour: 22,
        end_hour: 4,
        free_vip_flags: "t",
        xp_mult: 1.4,
        ap_mult: 1.3,
      },
    ],
  },
};
harness.mock.addVirtualFile("addons/reze/configs/retention.json", JSON.stringify(customRetention));
cfg.reloadConfig();
// Wed 16:30 UTC -> 18:30 shifted (matches 18..22 on Wed)
assert.deepEqual(retention.evaluateHappyHourAt(Date.UTC(2026, 11, 9, 16, 30, 0)).windowIds, ["evening_normal"]);
// Fri 20:30 UTC -> Fri 22:30 shifted (matches Fri 22..4)
assert.deepEqual(retention.evaluateHappyHourAt(Date.UTC(2026, 11, 11, 20, 30, 0)).windowIds, ["fri_late"]);
// Sat 00:30 UTC -> Sat 02:30 shifted (matches prevDay=Fri 22..4)
assert.deepEqual(retention.evaluateHappyHourAt(Date.UTC(2026, 11, 12, 0, 30, 0)).windowIds, ["fri_late"]);
// Sat 02:30 UTC -> Sat 04:30 shifted (past end_hour=4 -> inactive)
assert.equal(retention.evaluateHappyHourAt(Date.UTC(2026, 11, 12, 2, 30, 0)).active, false);

// Restore default retention.json
harness.mock.addVirtualFile(
  "addons/reze/configs/retention.json",
  fs.readFileSync(path.join(REPO_ROOT, "configs/reze/retention.json"), "utf8")
);
cfg.reloadConfig();

// 7. Dynamic VIP Flag Provider & Allowlist Security
testNowMs = WED_14_UTC;
assert.equal(admin.hasAllFlags(1, "t"), false, "no VIP outside happy hour");
assert.equal(admin.isAdmin(1), false);

// Transition into Night Free-VIP via tick_1hz
const hhChanges = [];
const unsubHh = core.on("happy_hour_changed", (st) => hhChanges.push(st));
testNowMs = WED_23_UTC;
harness.globalChats.length = 0;
harness.mock.emit("tick_1hz", 101.0);
assert.equal(hhChanges.length, 1, "happy_hour_changed emitted on window entry");
assert.equal(hhChanges[0].active, true);
assert.ok(harness.globalChats.some((m) => m.includes("Night Free-VIP")), "Happy Hour announced in chat");

assert.equal(admin.hasAllFlags(1, "t"), true, "player 1 gets Free-VIP flag 't' during Happy Hour");
assert.equal(admin.isAdmin(1, "t"), true, "explicit VIP flag check sees 't'");
assert.equal(admin.isAdmin(1), false, "Free-VIP player is NEVER an admin");
assert.equal(admin.isAdmin(1, "e"), false, "Free-VIP player lacks 'e'");
assert.equal(admin.hasAllFlags(1, "e"), false);
assert.equal(admin.hasAllFlags(1, "l"), false);
assert.equal(admin.hasAllFlags(3, "t"), false, "bots never receive Free-VIP flags");
assert.equal(admin.hasAllFlags(4, "t"), false, "HLTV never receives Free-VIP flags");

// Malicious/over-broad dynamic flag provider test: only SAFE_DYNAMIC_VIP_FLAGS ("bopqrst") allowed
const unregMalicious = admin.registerDynamicFlagProvider("malicious_test", () => "acdefghijklmnbt");
assert.equal(admin.getEffectiveUserFlags(1), "tb", "only allowlisted bopqrst flags retained");
assert.equal(admin.hasAllFlags(1, "b"), true);
assert.equal(admin.hasAllFlags(1, "a"), false);
assert.equal(admin.hasAllFlags(1, "l"), false);
assert.equal(admin.isAdmin(1), false, "dynamic provider can NEVER grant admin");
assert.equal(admin.isAdmin(1, "e"), false);
unregMalicious();

// Misconfigured admin.flag = "t" in core.json MUST still NOT turn Free-VIP into admin
harness.mock.addVirtualFile("addons/reze/configs/core.local.json", JSON.stringify({ admin: { flag: "t" } }));
cfg.reloadConfig();
assert.equal(admin.isAdmin(1), false, "misconfigured admin.flag='t' still rejects Free-VIP from admin");
assert.equal(admin.isAdmin(2), true, "real users.ini admin remains admin");
harness.mock._files.delete("addons/reze/configs/core.local.json");
cfg.reloadConfig();

// 8. Economy scaling + SKIP_MULT_REASONS + xp_change_pre + CREDIT_REASON_LABELS
assert.equal(CREDIT_REASON_LABELS.quest, "Quest Reward");
assert.equal(CREDIT_REASON_LABELS.happy_hour, "Happy Hour");

testNowMs = SAT_23_UTC; // 1.5x XP, 1.25x AP
harness.mock.emit("tick_1hz", 101.5);
assert.equal(hhChanges.at(-1).xpMult, 1.5, "tick_1hz detects transition into weekend_boost");
economy.setCredits(1, 100);
economy.setXp(1, 0);

economy.addCredits(1, 20, "escape", false);
assert.equal(economy.getCredits(1), 125, "20 AP * 1.25 = 25 AP on gameplay escape");

economy.addXp(1, 100, "escape", false);
assert.equal(economy.getXp(1), 150, "100 XP * 1.5 = 150 XP on gameplay escape");

for (const skipReason of ["purchase", "admin", "quest", "refund", "api"]) {
  const crBefore = economy.getCredits(1);
  const xpBefore = economy.getXp(1);
  economy.addCredits(1, 20, skipReason, false);
  economy.addXp(1, 100, skipReason, false);
  assert.equal(economy.getCredits(1), crBefore + 20, `${skipReason} AP not multiplied`);
  assert.equal(economy.getXp(1), xpBefore + 100, `${skipReason} XP not multiplied`);
}

// Verify xp_change_pre cancel & delta mutation
const xpBeforeCancel = economy.getXp(1);
const unsubCancelXp = core.on("xp_change_pre", (ev) => ev.cancel());
economy.addXp(1, 50, "api", false);
unsubCancelXp();
assert.equal(economy.getXp(1), xpBeforeCancel, "cancelled xp_change_pre prevents XP change");

const unsubMutateXp = core.on("xp_change_pre", (ev) => {
  ev.delta = 42;
});
economy.addXp(1, 10, "api", false);
unsubMutateXp();
assert.equal(economy.getXp(1), xpBeforeCancel + 42, "mutated xp_change_pre delta honored");

// 9. /vipstatus and reze_happyhour_status commands
player1.chatLog.length = 0;
harness.mock.emit("client_command", {
  player: player1,
  command: "say",
  args: '"/vipstatus"',
  cancelled: false,
  cancel() { this.cancelled = true; },
});
assert.match(player1.chatLog.join("\n"), /Happy Hour .*ACTIVE/i);
assert.match(player1.chatLog.join("\n"), /VIP=YES/);

// Non-admin Free-VIP player DENIED from reze_happyhour_status
player1.consoleLog.length = 0;
harness.mock.emit("client_command", {
  player: player1,
  command: "reze_happyhour_status",
  args: "",
  cancelled: false,
  cancel() { this.cancelled = true; },
});
assert.match(player1.consoleLog.join(""), /permission/i, "Free-VIP denied admin command");

// Real admin & RCON allowed reze_happyhour_status
adminPlayer.consoleLog.length = 0;
harness.mock.emit("client_command", {
  player: adminPlayer,
  command: "reze_happyhour_status",
  args: "",
  cancelled: false,
  cancel() { this.cancelled = true; },
});
assert.match(adminPlayer.consoleLog.join(""), /Active:\s*YES/);

harness.mock._prints.length = 0;
harness.mock.runServerCommand("reze_happyhour_status", []);
assert.match(harness.mock._prints.join(""), /xp=1\.5x \| ap=1\.25x/);

// 10. Snapshot & restore across simulated hot-reload prevents duplicate Happy Hour announcement
retention.snapshotRetention();
retention.cleanupRetention();
retention.initRetention();
retention.restoreRetention();
const changesBeforeReloadTick = hhChanges.length;
harness.mock.emit("tick_1hz", 102.0);
assert.equal(hhChanges.length, changesBeforeReloadTick, "no duplicate happy_hour_changed after reload restore");

// Transition back to inactive at Wed 14:00
testNowMs = WED_14_UTC;
harness.mock.emit("tick_1hz", 103.0);
assert.equal(hhChanges.at(-1).active, false, "transition back to inactive emits happy_hour_changed");
assert.equal(admin.hasAllFlags(1, "t"), false, "Free-VIP revoked when Happy Hour ends");

unsubHh();
retention.setClockForTesting(null);
retention.cleanupRetention();
console.log("PASS: Retention Quests, Free-VIP Happy Hour & Dynamic VIP Security");
