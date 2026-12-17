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
const INDEX_PATH = "addons/reze/data/discord_links_index.json";

function createTestMock() {
  const mock = createRezeMock({ mapName: "ze_jurassicpark4", gameTime: 100.0 });
  for (const fn of ["core.json", "weapons.json", "classes.json", "items.json", "rpg.json", "bots.json", "retention.json"]) {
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
  return mock;
}

const mock = createTestMock();
globalThis.__REZE_MOCK__ = mock;

const cfg = await import("../native/scripts/core/config.js");
const i18n = await import("../native/scripts/core/i18n.js");
const commands = await import("../native/scripts/core/commands.js");
const admin = await import("../native/scripts/modules/admin.js");
const profiles = await import("../native/scripts/modules/profiles.js");
const { createLifecycleRegistry } = await import("../native/scripts/core/lifecycle.js");
const discordBridge = await import("../native/scripts/addons/discord_bridge.js");

cfg.loadConfig();
i18n.initI18n();

const registry = createLifecycleRegistry();
registry.register({ id: "core", dependencies: [], initialize: () => {} });
registry.register({
  id: "commands",
  dependencies: ["core"],
  initialize: commands.initCommands,
  cleanup: commands.cleanupCommands,
});
registry.register({ id: "profiles", dependencies: ["core"], initialize: profiles.initProfiles });
registry.register({ id: "admin", dependencies: ["core", "commands"], initialize: admin.initAdmin });
registry.register({
  id: "discordBridge",
  dependencies: ["core", "commands", "profiles", "admin"],
  initialize: discordBridge.initDiscordBridge,
  cleanup: discordBridge.cleanupDiscordBridge,
});
registry.initializeAll();

const alice = createMockPlayer({ id: 1, userId: 101, name: "Alice", authId: "STEAM_0:1:1111" });
const bob = createMockPlayer({ id: 2, userId: 102, name: "Bob", authId: "STEAM_0:1:2222" });
mock._players.push(alice, bob);
mock.emit("player_putinserver", alice);
mock.emit("player_putinserver", bob);
const aliceProfile = profiles.resolvePlayerProfile(alice);
const bobProfile = profiles.resolvePlayerProfile(bob);
assert.ok(aliceProfile?.profileId && bobProfile?.profileId);

const codeA = discordBridge.createDiscordLinkCode(1, { nowSec: 1000 });
const codeB = discordBridge.createDiscordLinkCode(2, { nowSec: 1000 });
assert.equal(codeA.ok, true);
assert.equal(codeB.ok, true);

// 1. Atomic inbox confirm binds Alice and populates reverse index
const discordId1 = "123456789012345678";
mock.server.writeFile(
  `${INBOX_DIR}/req_confirm001.json`,
  JSON.stringify({ action: "confirm", code: codeA.code, discordId: discordId1 })
);
assert.equal(discordBridge.pollDiscordLinkInbox({ nowSec: 1005 }), 1);
assert.equal(mock.server.readFile(`${INBOX_DIR}/req_confirm001.json`), null, "request file consumed");

const confirmRes = JSON.parse(mock.server.readFile(`${INBOX_DIR}/res_confirm001.json`));
assert.equal(confirmRes.ok, true);
assert.equal(confirmRes.profileId, aliceProfile.profileId);
assert.equal(confirmRes.freeVipFlags, "t");
assert.equal(admin.hasAllFlags(1, "t"), true);

const indexDoc = JSON.parse(mock.server.readFile(INDEX_PATH));
assert.equal(indexDoc.byDiscordId[discordId1], aliceProfile.profileId);

// 2. 1-to-1 enforcement prevents Bob from binding Alice's Discord ID and preserves Bob's code
mock.server.writeFile(
  `${INBOX_DIR}/req_dup00002.json`,
  JSON.stringify({ action: "confirm", code: codeB.code, discordId: discordId1 })
);
assert.equal(discordBridge.pollDiscordLinkInbox({ nowSec: 1006 }), 1);
const dupRes = JSON.parse(mock.server.readFile(`${INBOX_DIR}/res_dup00002.json`));
assert.equal(dupRes.ok, false);
assert.equal(dupRes.reason, "discord_already_linked");
assert.equal(admin.hasAllFlags(2, "t"), false);

// 3. Offline status & offline unlink via reverse index
mock.emit("player_disconnect", alice);
alice.connected = false;
mock._players.splice(mock._players.indexOf(alice), 1);

mock.server.writeFile(
  `${INBOX_DIR}/req_status003.json`,
  JSON.stringify({ action: "status", discordId: discordId1 })
);
discordBridge.pollDiscordLinkInbox({ nowSec: 1007 });
const statusRes = JSON.parse(mock.server.readFile(`${INBOX_DIR}/res_status003.json`));
assert.equal(statusRes.ok, true);
assert.equal(statusRes.linked, true);
assert.equal(statusRes.profileId, aliceProfile.profileId);
assert.equal(statusRes.freeVipFlags, "t");

mock.server.writeFile(
  `${INBOX_DIR}/req_unlink004.json`,
  JSON.stringify({ action: "unlink", discordId: discordId1 })
);
discordBridge.pollDiscordLinkInbox({ nowSec: 1008 });
const unlinkRes = JSON.parse(mock.server.readFile(`${INBOX_DIR}/res_unlink004.json`));
assert.equal(unlinkRes.ok, true);
assert.equal(unlinkRes.previousDiscordId, discordId1);
assert.equal(discordBridge.getDiscordLinkByDiscordId(discordId1).linked, false);
assert.equal(JSON.parse(mock.server.readFile(INDEX_PATH)).byDiscordId[discordId1], undefined);

// 4. Bob's preserved code now works with the freed discordId1
mock.server.writeFile(
  `${INBOX_DIR}/req_rebind005.json`,
  JSON.stringify({ action: "confirm", code: codeB.code, discordId: discordId1 })
);
discordBridge.pollDiscordLinkInbox({ nowSec: 1009 });
const rebindRes = JSON.parse(mock.server.readFile(`${INBOX_DIR}/res_rebind005.json`));
assert.equal(rebindRes.ok, true);
assert.equal(rebindRes.profileId, bobProfile.profileId);
assert.equal(admin.hasAllFlags(2, "t"), true);

// 5. noReply skips writing response; bad JSON & unknown action return clean errors
mock.server.writeFile(
  `${INBOX_DIR}/req_noreply06.json`,
  JSON.stringify({ action: "unlink", discordId: discordId1, noReply: true })
);
mock.server.writeFile(`${INBOX_DIR}/req_badjson07.json`, "{not valid json");
mock.server.writeFile(
  `${INBOX_DIR}/req_unknown08.json`,
  JSON.stringify({ action: "grant_admin" })
);
assert.equal(discordBridge.pollDiscordLinkInbox({ nowSec: 1010 }), 3);
assert.equal(mock.server.readFile(`${INBOX_DIR}/res_noreply06.json`), null);
assert.equal(JSON.parse(mock.server.readFile(`${INBOX_DIR}/res_badjson07.json`)).reason, "bad_request");
assert.equal(JSON.parse(mock.server.readFile(`${INBOX_DIR}/res_unknown08.json`)).reason, "unknown_action");
assert.equal(discordBridge.getDiscordLinkByDiscordId(discordId1).linked, false);

// 6. Stale index self-healing when profile extension was cleared outside index
const codeB2 = discordBridge.createDiscordLinkCode(2, { nowSec: 1020 });
assert.equal(discordBridge.confirmDiscordLink(codeB2.code, discordId1, { nowSec: 1021 }).ok, true);
profiles.setExtension(bobProfile, "discord", { discordId: "", linkedAt: 0 });
assert.equal(discordBridge.getDiscordLinkByDiscordId(discordId1).linked, false);
assert.equal(JSON.parse(mock.server.readFile(INDEX_PATH)).byDiscordId[discordId1], undefined);

// 7. Response TTL sweep cleans old responses while preserving fresh ones
mock.server.writeFile(
  `${INBOX_DIR}/res_stale9999.json`,
  JSON.stringify({ ok: true, createdAt: 900 })
);
mock.server.writeFile(
  `${INBOX_DIR}/res_fresh9999.json`,
  JSON.stringify({ ok: true, createdAt: 1050 })
);
discordBridge.pollDiscordLinkInbox({ nowSec: 1060, sweepResponses: true });
assert.equal(mock.server.readFile(`${INBOX_DIR}/res_stale9999.json`), null);
assert.notEqual(mock.server.readFile(`${INBOX_DIR}/res_fresh9999.json`), null);

// 8. Regression: calling createDiscordLinkCode and pollDiscordLinkInbox with NO nowSec
// must use real Date.now() wall-clock epoch (never coerce default null to 0)
const wallCode = discordBridge.createDiscordLinkCode(2);
assert.equal(wallCode.ok, true);
assert.ok(wallCode.expiresAt > 1_700_000_000, `expected real epoch expiresAt, got ${wallCode.expiresAt}`);
mock.server.writeFile(
  `${INBOX_DIR}/req_wallclock9.json`,
  JSON.stringify({ action: "confirm", code: wallCode.code, discordId: discordId1 })
);
assert.equal(discordBridge.pollDiscordLinkInbox(), 1);
const wallRes = JSON.parse(mock.server.readFile(`${INBOX_DIR}/res_wallclock9.json`));
assert.equal(wallRes.ok, true, `expected wall-clock confirmation to succeed, got ${JSON.stringify(wallRes)}`);

registry.cleanupAll();
console.log("PASS: Discord Link Index & Atomic Inbox Poller");
