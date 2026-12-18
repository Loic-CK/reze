import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { register } from "node:module";
import { fileURLToPath } from "node:url";
import { createMockPlayer, createRezeMock } from "../scripts/modder/mock_reze.mjs";

register("../scripts/modder/loader.mjs", import.meta.url);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const INBOX_DIR = "addons/reze/data/discord_links_inbox";
const STATE_PATH = "addons/reze/data/discord_server_state.json";
const OUTBOX_DIR = "addons/reze/data/webhook_bridge/outbox";

function createTestMock() {
  const mock = createRezeMock({ mapName: "ze_jurassicpark4", gameTime: 100.0 });
  const changedMaps = [];
  for (const fn of ["core.json", "weapons.json", "classes.json", "items.json", "rpg.json", "bots.json", "retention.json", "nextclient.json"]) {
    mock.addVirtualFile(
      `addons/reze/configs/${fn}`,
      fs.readFileSync(path.join(REPO_ROOT, "configs/reze", fn), "utf8")
    );
  }
  mock.addVirtualFile(
    "addons/reze/configs/lang/en.json",
    fs.readFileSync(path.join(REPO_ROOT, "configs/reze/lang/en.json"), "utf8")
  );
  mock.addVirtualFile(
    "addons/reze/configs/retention.local.json",
    JSON.stringify({
      discord: {
        enabled: true,
        link: { enabled: true, code_ttl_seconds: 600, code_length: 8, free_vip_flags: "at" },
      },
    })
  );
  mock.addVirtualFile("mapcycle.txt", "ze_jurassicpark4\nze_icecap_escape_v1\n");

  mock.server.realTime = 100.0;
  mock.server.setCvarFloat = (k, v) => mock._cvars.set(k, String(v));
  mock.server.setCvarString = (k, v) => mock._cvars.set(k, String(v));
  mock.server.writeFileAtomic = (relPath, content) => mock.server.writeFile(relPath, content);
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
  mock.server.changeMap = (m) => { changedMaps.push(String(m)); };
  return { mock, changedMaps };
}

const { mock, changedMaps } = createTestMock();
globalThis.__REZE_MOCK__ = mock;

const cfg = await import("../native/scripts/core/config.js");
const i18n = await import("../native/scripts/core/i18n.js");
const commands = await import("../native/scripts/core/commands.js");
const admin = await import("../native/scripts/modules/admin.js");
const profiles = await import("../native/scripts/modules/profiles.js");
const mapvote = await import("../native/scripts/addons/mapvote.js");
const rpg = await import("../native/scripts/addons/rpg.js");
const nextclient = await import("../native/scripts/addons/nextclient.js");
const { createLifecycleRegistry } = await import("../native/scripts/core/lifecycle.js");
const discordBridge = await import("../native/scripts/addons/discord_bridge.js");

cfg.loadConfig();
i18n.initI18n();

// Installed after cfg.loadConfig() because readJsonFile gates on fileExists;
// map pool discovery needs only the two BSPs to validate.
mock.server.fileExists = (p) => p === "maps/ze_jurassicpark4.bsp" || p === "maps/ze_icecap_escape_v1.bsp";

const alice = createMockPlayer({ id: 1, userId: 101, name: "Alice", authId: "STEAM_0:1:1111" });
alice.userId = 101;
const bob = createMockPlayer({ id: 2, userId: 102, name: "Bob", authId: "STEAM_0:1:2222" });
bob.userId = 102;
const zombieBot = createMockPlayer({ id: 3, userId: 0, name: "ZombieBot", bot: true });
zombieBot.userId = 0;
mock._players.push(alice, bob, zombieBot);

const registry = createLifecycleRegistry();
registry.register({ id: "core", dependencies: [], initialize: () => {} });
registry.register({
  id: "commands",
  dependencies: ["core"],
  initialize: commands.initCommands,
  cleanup: commands.cleanupCommands,
});
registry.register({ id: "profiles", dependencies: ["core"], initialize: profiles.initProfiles });
registry.register({
  id: "admin",
  dependencies: ["core", "commands"],
  initialize: admin.initAdmin,
});
registry.register({ id: "mapvote", dependencies: ["core"], initialize: mapvote.initMapVote });
registry.register({
  id: "rpg",
  dependencies: ["core", "commands", "profiles"],
  initialize: rpg.initRpg,
  cleanup: rpg.cleanupRpgWebSessions,
});
registry.register({
  id: "nextclient",
  dependencies: ["core", "commands", "profiles", "admin"],
  initialize: nextclient.initNextClient,
  cleanup: nextclient.cleanupNextClient,
});
registry.register({
  id: "discordBridge",
  dependencies: ["core", "commands", "profiles", "admin"],
  initialize: discordBridge.initDiscordBridge,
  cleanup: discordBridge.cleanupDiscordBridge,
});
registry.initializeAll();

mock.emit("player_putinserver", alice);
mock.emit("player_putinserver", bob);
const aliceProfile = profiles.resolvePlayerProfile(alice);
const bobProfile = profiles.resolvePlayerProfile(bob);
assert.ok(aliceProfile?.profileId && bobProfile?.profileId);

let reqCounter = 0;
function sendReq(payload, nowSec) {
  reqCounter += 1;
  const id = `v2${String(reqCounter).padStart(6, "0")}`;
  mock.server.writeFile(`${INBOX_DIR}/req_${id}.json`, JSON.stringify(payload));
  assert.equal(discordBridge.pollDiscordLinkInbox({ nowSec: nowSec ?? 2000 + reqCounter }), 1);
  return JSON.parse(mock.server.readFile(`${INBOX_DIR}/res_${id}.json`));
}

// 1. Server state snapshot written on init with accurate counts and map pool
const state = JSON.parse(mock.server.readFile(STATE_PATH));
assert.ok(state, "discord_server_state.json written on init");
assert.equal(state.mapName, "ze_jurassicpark4");
assert.equal(state.humanCount, 2);
assert.equal(state.botCount, 1);
assert.deepEqual(state.availableMaps, ["ze_jurassicpark4", "ze_icecap_escape_v1"]);

// 2. submitPlayerReport attaches a unique reportId in reportMeta and the result
function readLastReport() {
  const files = mock.server.listDir(OUTBOX_DIR).sort();
  assert.ok(files.length > 0, "report enqueued into outbox");
  return JSON.parse(mock.server.readFile(`${OUTBOX_DIR}/${files[files.length - 1]}`));
}
const rep1 = discordBridge.submitPlayerReport(alice, "#2", "griefing the escape route", { nowSec: 1000 });
const rep2 = discordBridge.submitPlayerReport(alice, "#2", "still blocking the door", { nowSec: 1100 });
assert.equal(rep1.ok, true);
assert.equal(rep2.ok, true);
assert.match(rep1.reportId, /^[0-9a-f]{12}$/);
assert.match(rep2.reportId, /^[0-9a-f]{12}$/);
assert.notEqual(rep1.reportId, rep2.reportId, "reportIds must be unique");
const repDoc = readLastReport();
assert.equal(repDoc.eventType, "player_report");
assert.equal(repDoc.reportMeta.reportId, rep2.reportId);

// 3. Bot inbox actions dispatched through the atomic link inbox
const statusRes = sendReq({ action: "server_status" });
assert.equal(statusRes.ok, true);
assert.equal(statusRes.state.mapName, "ze_jurassicpark4");
assert.equal(statusRes.state.humanCount, 2);
assert.equal(statusRes.state.botCount, 1);

const statsRes = sendReq({ action: "profile_stats", query: "Alice" });
assert.equal(statsRes.ok, true);
assert.equal(statsRes.profile.profileId, aliceProfile.profileId);
const statsJson = JSON.stringify(statsRes);
assert.ok(!statsJson.includes("salt"), "salt must never leak");
assert.ok(!statsJson.includes("passHash"), "passHash must never leak");
assert.ok(!statsJson.includes("tokenHashes"), "tokenHashes must never leak");

const boardRes = sendReq({ action: "leaderboard", metric: "level", limit: 5 });
assert.equal(boardRes.ok, true);
assert.equal(boardRes.metric, "level");
assert.ok(Array.isArray(boardRes.entries));

const discordId1 = "123456789012345678";
const codeA = discordBridge.createDiscordLinkCode(1, { nowSec: 3000 });
assert.equal(discordBridge.confirmDiscordLink(codeA.code, discordId1, { nowSec: 3001 }).ok, true);

const rpgRes = sendReq({ action: "rpg_info", discordId: discordId1 });
assert.equal(rpgRes.ok, true);
assert.equal(rpgRes.profileId, aliceProfile.profileId);
assert.equal(rpgRes.online, true);

const kickRes = sendReq({ action: "mod_kick", target: "Bob", reason: 'griefing"; rm -rf /`x`', actor: "ModUser" });
assert.equal(kickRes.ok, true);
assert.equal(kickRes.targetId, 2);
assert.ok(!/[;"`]/g.test(kickRes.reason), `reason must be sanitized, got "${kickRes.reason}"`);
const kickCmd = mock._commandsRun.find((c) => c.startsWith("kick #102 "));
assert.ok(kickCmd, "kick command issued");
assert.ok(!kickCmd.includes(";"), "kick command must not contain injected semicolons");

const hwid = "ab".repeat(32);
const banRes = sendReq({ action: "mod_ban_hwid", hwid, reason: "griefing", actor: "ModUser" });
assert.equal(banRes.ok, true);
assert.equal(banRes.hwid, hwid);
const unbanRes = sendReq({ action: "mod_unban_hwid", hwid, actor: "ModUser" });
assert.equal(unbanRes.ok, true);
assert.equal(unbanRes.removed, true);
const unbanMissing = sendReq({ action: "mod_unban_hwid", hwid, actor: "ModUser" });
assert.equal(unbanMissing.ok, false);
assert.equal(unbanMissing.reason, "not_found");

// mod_map: rejects invalid and unavailable maps, accepts via both `map` and `mapName`
const badMapRes = sendReq({ action: "mod_map", map: "bad map!;" });
assert.equal(badMapRes.ok, false);
assert.equal(badMapRes.reason, "invalid_map");
const missingMapRes = sendReq({ action: "mod_map", map: "ze_not_installed" });
assert.equal(missingMapRes.ok, false);
assert.equal(missingMapRes.reason, "map_not_available");

const mapRes1 = sendReq({ action: "mod_map", map: "ze_icecap_escape_v1", actor: "ModUser" });
assert.equal(mapRes1.ok, true);
assert.equal(mapRes1.mapName, "ze_icecap_escape_v1");
const mapRes2 = sendReq({ action: "mod_map", mapName: "ze_jurassicpark4", actor: "ModUser" });
assert.equal(mapRes2.ok, true);
assert.equal(mapRes2.mapName, "ze_jurassicpark4");
await new Promise((resolve) => setTimeout(resolve, 0));
mock.advanceTime(10);
assert.deepEqual(changedMaps, ["ze_icecap_escape_v1", "ze_jurassicpark4"]);

const annRes = sendReq({ action: "mod_announce", message: "Hello\nWorld  test", actor: "ModUser" });
assert.equal(annRes.ok, true);
assert.equal(annRes.message, "Hello World test");

const lookupRes = sendReq({ action: "mod_lookup", query: "Alice" });
assert.equal(lookupRes.ok, true);
assert.equal(lookupRes.matches.length, 1);
assert.equal(lookupRes.matches[0].profileId, aliceProfile.profileId);
assert.equal(lookupRes.matches[0].online, true);

const syncRes = sendReq({ action: "role_sync", discordId: discordId1, flags: "abrlm" });
assert.equal(syncRes.ok, true);
assert.equal(syncRes.roleFlags, "br", "unsafe flags a/l/m stripped, b/r kept");
assert.equal(admin.hasAllFlags(1, "b"), true);
assert.equal(admin.hasAllFlags(1, "r"), true);
assert.equal(admin.hasAllFlags(1, "a"), false, "role_sync must never grant admin flag a");
assert.equal(admin.hasAllFlags(1, "l"), false, "role_sync must never grant rcon flag l");
assert.equal(admin.hasAllFlags(1, "m"), false, "role_sync must never grant flag m");

// 4. Unlink clears roleFlags too
const unlinkRes = sendReq({ action: "unlink", discordId: discordId1 });
assert.equal(unlinkRes.ok, true);
const linkInfo = discordBridge.getDiscordLinkByDiscordId(discordId1);
assert.equal(linkInfo.linked, false);
assert.equal(linkInfo.roleFlags, "");
assert.equal(admin.hasAllFlags(1, "b"), false, "unlink revokes synced role flags");

registry.cleanupAll();
console.log("PASS: Discord Inbox v2 Bot Actions, Server State & Report IDs");
