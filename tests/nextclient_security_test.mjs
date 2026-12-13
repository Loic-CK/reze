import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { register } from "node:module";
import { fileURLToPath } from "node:url";
import { createMockPlayer, createRezeMock, CsTeam } from "../scripts/modder/mock_reze.mjs";

register("../scripts/modder/loader.mjs", import.meta.url);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");

const HWID_A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const HWID_B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

function buildMock() {
  const mock = createRezeMock({ mapName: "ze_jurassicpark4", gameTime: 50.0 });
  for (const fn of ["core.json", "weapons.json", "classes.json", "items.json", "rpg.json", "bots.json", "nextclient.json"]) {
    const raw = fs.readFileSync(path.join(REPO_ROOT, "configs/reze", fn), "utf8");
    mock.addVirtualFile(`addons/reze/configs/${fn}`, raw);
  }
  mock.addVirtualFile(
    "addons/reze/configs/nextclient.local.json",
    JSON.stringify({
      enabled: true,
      welcome_message: true,
      verified_free_vip_flags: "atleop", // admin flags a,e,l must be stripped -> only safe VIP "top" / "opt"
      hwid_bans_enabled: true,
    })
  );
  mock.server.realTime = 1734100000;
  mock.server.log = (msg) => mock._prints.push(String(msg ?? ""));
  mock.server.writeFileAtomic = (p, c) => mock.server.writeFile(p, c);
  mock.server.deleteFile = (p) => mock._files.delete(p);
  mock.server.sha256 = (s) => `sha256_${s}`;

  function addPlayer(opts) {
    const p = createMockPlayer(opts);
    p.userId = opts.userId ?? 100 + opts.id;
    p.ip = opts.ip || `10.0.0.${opts.id}`;
    p.hltv = false;
    p.infoKeys = {};
    p.getInfoKey = (k) => p.infoKeys[k] || "";
    p.nextClient = opts.nextClient || { active: false, verified: false, version: "", platform: "", hwid: "" };
    mock._players.push(p);
    return p;
  }

  return { mock, addPlayer };
}

const { mock, addPlayer } = buildMock();
globalThis.__REZE_MOCK__ = mock;

const cfg = await import("../native/scripts/core/config.js");
const core = await import("../native/scripts/core/engine.js");
const commands = await import("../native/scripts/core/commands.js");
const admin = await import("../native/scripts/modules/admin.js");
const { createLifecycleRegistry } = await import("../native/scripts/core/lifecycle.js");
const nextclient = await import("../native/scripts/addons/nextclient.js");

cfg.loadConfig();

const registry = createLifecycleRegistry();
registry.register({ id: "core", dependencies: [], initialize: core.initCore });
registry.register({
  id: "commands",
  dependencies: ["core"],
  initialize: commands.initCommands,
  cleanup: commands.cleanupCommands,
});
registry.register({ id: "admin", dependencies: ["core", "commands"], initialize: admin.initAdmin });
registry.register({
  id: "nextclient",
  dependencies: ["core", "commands", "admin"],
  initialize: nextclient.initNextClient,
  cleanup: nextclient.cleanupNextClient,
});
registry.initializeAll();

const verifiedPlayer = addPlayer({
  id: 1,
  userId: 201,
  name: "VerifiedNcl",
  authId: "STEAM_0:0:201",
  team: CsTeam.CT,
  nextClient: { active: true, verified: true, version: "2.5.1", platform: "windows", hwid: HWID_A },
});
const spoofedPlayer = addPlayer({
  id: 2,
  userId: 202,
  name: "SpoofedUserinfo",
  authId: "STEAM_0:0:202",
  team: CsTeam.CT,
  nextClient: { active: true, verified: false, version: "2.4.0", platform: "", hwid: "" },
});
const vanillaPlayer = addPlayer({
  id: 3,
  userId: 203,
  name: "VanillaSteam",
  authId: "STEAM_0:0:203",
  team: CsTeam.CT,
  nextClient: { active: false, verified: false, version: "", platform: "", hwid: "" },
});
const adminPlayer = addPlayer({
  id: 4,
  userId: 204,
  name: "ServerAdmin",
  authId: "STEAM_0:0:204",
  team: CsTeam.CT,
  nextClient: { active: false, verified: false, version: "", platform: "", hwid: "" },
});
commands.setAdminChecker((id) => id === 4);

// 1. Verified Free-VIP grants ONLY safe VIP flags to verified NextClient; spoofed & vanilla get zero.
const verifiedFlags = admin.getEffectiveUserFlags(verifiedPlayer.id);
assert.equal(verifiedFlags.includes("t"), true, "verified NextClient receives VIP flag t");
assert.equal(verifiedFlags.includes("o"), true, "verified NextClient receives safe flag o");
assert.equal(verifiedFlags.includes("p"), true, "verified NextClient receives safe flag p");
assert.equal(verifiedFlags.includes("a"), false, "unsafe admin flag a must be stripped");
assert.equal(verifiedFlags.includes("e"), false, "unsafe admin flag e must be stripped");
assert.equal(verifiedFlags.includes("l"), false, "unsafe RCON flag l must be stripped");

assert.equal(
  admin.getEffectiveUserFlags(spoofedPlayer.id),
  "",
  "unverified/spoofed NextClient gets zero Free-VIP flags"
);
assert.equal(
  admin.getEffectiveUserFlags(vanillaPlayer.id),
  "",
  "vanilla client gets zero Free-VIP flags"
);

// 2. nextclient_hwid event emits cleanly for non-banned HWID and triggers no kick.
const hwidEvents = [];
const unsubHwid = core.on("nextclient_hwid", (ev) => hwidEvents.push(ev));
mock._commandsRun.length = 0;
mock.emit("nextclient_hwid", { player: verifiedPlayer, hwid: HWID_A });
assert.deepEqual(hwidEvents, [{ playerId: 1, hwid: HWID_A }]);
assert.equal(mock._commandsRun.length, 0);

// 3. reze_ban_hwid by player name persists to addons/reze/data/hwid_bans.json and kicks immediately.
mock._prints.length = 0;
mock._commandsRun.length = 0;
mock.runServerCommand("reze_ban_hwid", ["VerifiedNcl", 'Griefing; "quit"']);
assert.equal(nextclient.isHwidBanned(HWID_A), true);
assert.equal(mock._commandsRun.length, 1);
assert.equal(
  mock._commandsRun[0],
  'kick #201 "HWID banned: Griefing quit"',
  "kick command must target #userid and sanitize quotes/semicolons"
);
const persistedRaw = mock.server.readFile("addons/reze/data/hwid_bans.json");
assert.ok(persistedRaw, "hwid_bans.json persisted atomically");
const persistedJson = JSON.parse(persistedRaw);
assert.equal(persistedJson.version, 1);
assert.equal(persistedJson.bans[HWID_A].playerName, "VerifiedNcl");
assert.equal(persistedJson.bans[HWID_A].authId, "STEAM_0:0:201");

// Refuses banning player without verified HWID
mock._prints.length = 0;
mock.runServerCommand("reze_ban_hwid", ["SpoofedUserinfo", "test"]);
assert.match(mock._prints.join("\n"), /no verified NextClient HWID/i);

// 4. Persistence across addon reload + automatic kick on reconnect / nextclient_hwid.
nextclient.cleanupNextClient();
nextclient.initNextClient();
assert.equal(nextclient.isHwidBanned(HWID_A), true, "HWID ban reloads from addons/reze/data/hwid_bans.json");

const reconnectingGriefer = addPlayer({
  id: 5,
  userId: 255,
  name: "NewAltAccount",
  authId: "VALVE_0:0:99999",
  team: CsTeam.CT,
  nextClient: { active: true, verified: true, version: "2.5.1", platform: "windows", hwid: HWID_A },
});
mock._commandsRun.length = 0;
mock.emit("nextclient_hwid", { player: reconnectingGriefer, hwid: HWID_A });
assert.equal(mock._commandsRun.length, 1, "reconnecting banned HWID is automatically kicked");
assert.match(mock._commandsRun[0], /^kick #255 "HWID banned:/);

// 5. reze_list_hwid_bans & reze_unban_hwid (by unique prefix) restore access.
mock._prints.length = 0;
mock.runServerCommand("reze_list_hwid_bans", []);
assert.match(mock._prints.join("\n"), new RegExp(HWID_A));

// Direct raw HWID ban + unban
const directBan = nextclient.banHwid(HWID_B, { reason: "Macro abuse", bannedBy: "ServerAdmin" });
assert.equal(directBan.ok, true);
assert.equal(nextclient.listHwidBans().length, 2);

mock._prints.length = 0;
mock.runServerCommand("reze_unban_hwid", [HWID_A.slice(0, 12)]);
assert.match(mock._prints.join("\n"), new RegExp(`Unbanned HWID ${HWID_A}`));
assert.equal(nextclient.isHwidBanned(HWID_A), false);

mock._commandsRun.length = 0;
mock.emit("nextclient_hwid", { player: reconnectingGriefer, hwid: HWID_A });
assert.equal(mock._commandsRun.length, 0, "unbanned HWID can connect freely");

// Non-admin cannot execute reze_ban_hwid
vanillaPlayer.consoleLog.length = 0;
mock.emit("client_command", {
  player: vanillaPlayer,
  command: "reze_ban_hwid",
  args: HWID_A,
  cancelled: false,
  cancel() { this.cancelled = true; },
});
assert.match(vanillaPlayer.consoleLog.join(""), /permission/i);
assert.equal(nextclient.isHwidBanned(HWID_A), false);

unsubHwid();
registry.cleanupAll();
assert.equal(
  admin.getEffectiveUserFlags(verifiedPlayer.id),
  "",
  "cleanupNextClient unregisters nextclient_verified dynamic flag provider"
);

console.log("PASS: NextClient Verified Free-VIP & HWID Bans");
