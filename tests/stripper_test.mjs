import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { register } from "node:module";
import { fileURLToPath } from "node:url";
import { createMockPlayer, createRezeMock, CsTeam } from "../scripts/modder/mock_reze.mjs";

register("../scripts/modder/loader.mjs", import.meta.url);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");

function createStripperTestMock() {
  const mock = createRezeMock({ mapName: "ze_jurassicpark4", gameTime: 100.0 });
  let reloadStripperCalls = 0;
  let stripperStatsValue = {
    enabled: true,
    patched: true,
    mapName: "ze_jurassicpark4",
    filterRules: 1,
    modifyRules: 2,
    addRules: 1,
    filteredCount: 1,
    modifiedCount: 2,
    addedCount: 1,
  };

  for (const fn of ["core.json", "weapons.json", "classes.json", "items.json", "rpg.json", "bots.json"]) {
    const raw = fs.readFileSync(path.join(REPO_ROOT, "configs/reze", fn), "utf8");
    mock.addVirtualFile(`addons/reze/configs/${fn}`, raw);
  }
  mock.addVirtualFile(
    "addons/reze/configs/stripper.json",
    JSON.stringify({
      enabled: true,
      log_actions: false,
      filter: [{ classname: "env_beam", targetname: "old_laser" }],
      modify: [],
      add: [],
    })
  );
  mock.addVirtualFile(
    "addons/reze/configs/maps/ze_jurassicpark4.json",
    JSON.stringify({
      stripper: {
        modify: [
          {
            match: { classname: "func_button", targetname: "btn_gate" },
            replace: { wait: "12" },
            delete: ["message"],
            insert: { delay: "1.5" },
          },
        ],
        add: [{ classname: "info_player_start", origin: "0 0 64" }],
      },
    })
  );

  const bspEntities = [
    {
      bspIndex: 10,
      classname: "func_button",
      targetname: "btn_gate",
      target: "door_main",
      message: "HOLD GATE",
      model: "*4",
      spawnflags: 1,
      wait: 5,
      delay: 0,
      health: 0,
      origin: { x: 0, y: 0, z: 0 },
      centroid: { x: 120, y: 340, z: 64 },
      hasBrushBounds: true,
      props: {
        classname: "func_button",
        targetname: "btn_gate",
        target: "door_main",
        message: "HOLD GATE",
        model: "*4",
        wait: "5",
        delay: "0",
      },
    },
    {
      bspIndex: 11,
      classname: "func_door",
      targetname: "",
      target: "",
      message: "",
      model: "*14",
      spawnflags: 0,
      wait: 4,
      delay: 0,
      health: 0,
      origin: { x: 0, y: 0, z: 0 },
      centroid: { x: 512, y: -128, z: 96 },
      hasBrushBounds: true,
      props: {
        classname: "func_door",
        model: "*14",
        wait: "4",
      },
    },
    {
      bspIndex: 12,
      classname: "info_player_start",
      targetname: "",
      target: "",
      message: "",
      model: "",
      spawnflags: 0,
      wait: 0,
      delay: 0,
      health: 0,
      origin: { x: 256, y: -64, z: 32 },
      centroid: { x: 256, y: -64, z: 32 },
      hasBrushBounds: false,
      props: {
        classname: "info_player_start",
        origin: "256 -64 32",
      },
    },
    {
      bspIndex: 13,
      classname: "game_text",
      targetname: "txt_defend",
      target: "relay_win",
      message: "DEFEND HELIPAD 20s",
      model: "",
      spawnflags: 0,
      wait: 0,
      delay: 2.5,
      health: 0,
      origin: { x: 10, y: 20, z: 30 },
      centroid: { x: 10, y: 20, z: 30 },
      hasBrushBounds: false,
      props: {
        classname: "game_text",
        targetname: "txt_defend",
        target: "relay_win",
        message: "DEFEND HELIPAD 20s",
        delay: "2.5",
        origin: "10 20 30",
      },
    },
  ];

  mock.server.realTime = 100.0;
  mock.server.apiVersions = { rehldsMajor: 3, rehldsMinor: 14, regameMajor: 5, regameMinor: 28 };
  mock.server.setCvarFloat = (k, v) => mock._cvars.set(k, String(v));
  mock.server.setCvarString = (k, v) => mock._cvars.set(k, String(v));
  mock.server.reloadStripperRules = () => {
    reloadStripperCalls += 1;
    return true;
  };
  mock.server.stripperStats = () => ({ ...stripperStatsValue });
  mock.bsp.getMapData = () => ({
    mapName: "ze_jurassicpark4",
    bspPath: "maps/ze_jurassicpark4.bsp",
    valid: true,
    bspVersion: 30,
    parseTimeMs: 1.25,
    entities: bspEntities,
    objectives: [],
  });

  return {
    mock,
    bspEntities,
    getReloadStripperCalls: () => reloadStripperCalls,
    setStripperStats: (next) => {
      stripperStatsValue = next;
    },
  };
}

const harness = createStripperTestMock();
globalThis.__REZE_MOCK__ = harness.mock;

const cfg = await import("../native/scripts/core/config.js");
const { validateEffectiveConfig } = await import("../native/scripts/core/config_validation.js");
const commands = await import("../native/scripts/core/commands.js");
const { createLifecycleRegistry } = await import("../native/scripts/core/lifecycle.js");
const stripper = await import("../native/scripts/addons/stripper.js");
const sdk = await import("../native/scripts/sdk/index.js");

// 1. Config domain loading & reloadConfig() -> reloadStripperRules()
const callsBefore = harness.getReloadStripperCalls();
cfg.loadConfig();
assert.equal(harness.getReloadStripperCalls(), callsBefore + 1, "loadConfig invokes reloadStripperRules");
cfg.reloadConfig();
assert.equal(harness.getReloadStripperCalls(), callsBefore + 2, "reloadConfig invokes reloadStripperRules");
assert.equal(cfg.getDiagnostics().length, 0, "valid base + map stripper config produces zero diagnostics");

const stripperDomain = cfg.getDomain("stripper");
assert.equal(stripperDomain.enabled, true);
assert.equal(stripperDomain.filter.length, 1);
assert.equal(stripperDomain.modify.length, 1);
assert.equal(stripperDomain.add.length, 1);

// Older binary/mock without reloadStripperRules must remain safe
const savedReloadFn = harness.mock.server.reloadStripperRules;
delete harness.mock.server.reloadStripperRules;
assert.doesNotThrow(() => cfg.reloadConfig());
harness.mock.server.reloadStripperRules = savedReloadFn;

// 2. validateEffectiveConfig accepts valid rules & flags invalid ones
const validCheck = validateEffectiveConfig({
  stripper: {
    enabled: true,
    log_actions: true,
    filter: [{ classname: "env_beam", targetname: "bad_beam" }],
    modify: [
      {
        match: { classname: "func_button", targetname: "btn_gate" },
        delete: ["message"],
        replace: { wait: "10" },
        insert: { delay: "2" },
      },
    ],
    add: [{ classname: "info_player_start", origin: "0 0 64" }],
  },
});
assert.equal(validCheck.diagnostics.length, 0, "valid stripper rules pass validation");

const invalidCheck = validateEffectiveConfig({
  stripper: {
    enabled: "yes",
    filter: [{ classname: 42 }],
    modify: [
      { replace: { wait: "8" } },
      { match: { classname: "func_door" }, delete: [""] },
    ],
    add: [{ origin: 100 }],
  },
});
const invalidPaths = new Set(invalidCheck.diagnostics.map((d) => d.path));
assert.equal(invalidPaths.has("stripper.enabled"), true, "invalid enabled flagged");
assert.equal(invalidPaths.has("stripper.filter.0.classname"), true, "invalid filter value flagged");
assert.equal(invalidPaths.has("stripper.modify.0.match"), true, "modify missing match flagged");
assert.equal(invalidPaths.has("stripper.modify.1.delete.0"), true, "empty delete entry flagged");
assert.equal(invalidPaths.has("stripper.add.0.origin"), true, "invalid add value flagged");

// 3. SDK namespace & pure helpers
assert.equal(Object.isFrozen(sdk.stripper), true, "sdk.stripper namespace is frozen");
assert.deepEqual(
  Object.keys(sdk.stripper).sort(),
  ["buildFilterSnippet", "buildModifySnippet", "getStats", "inspectEntities"]
);
assert.equal(sdk.stripper.getStats().modifiedCount, 2);

const savedStatsFn = harness.mock.server.stripperStats;
delete harness.mock.server.stripperStats;
assert.deepEqual(stripper.getStripperStats(), {
  enabled: true,
  patched: false,
  mapName: "ze_jurassicpark4",
  filterRules: 0,
  modifyRules: 0,
  addRules: 0,
  filteredCount: 0,
  modifiedCount: 0,
  addedCount: 0,
});
harness.mock.server.stripperStats = savedStatsFn;

assert.equal(stripper.inspectEntities("").length, 4, "empty query returns all up to limit");
assert.equal(stripper.inspectEntities("", 2).length, 2, "limit caps returned entities");
assert.deepEqual(
  stripper.inspectEntities("func_*").map((e) => e.bspIndex),
  [10, 11],
  "wildcard query matches prefix"
);
assert.deepEqual(
  stripper.inspectEntities("*HELIPAD*").map((e) => e.bspIndex),
  [13],
  "case-insensitive wildcard matches message"
);
assert.deepEqual(
  stripper.inspectEntities("*14").map((e) => e.bspIndex),
  [11],
  "wildcard matches brush model"
);
assert.deepEqual(
  stripper.inspectEntities("relay_win").map((e) => e.bspIndex),
  [13],
  "substring matches target"
);

// Snippet builders
const namedFilter = sdk.stripper.buildFilterSnippet(harness.bspEntities[0]);
assert.deepEqual(namedFilter, {
  filter: [{ classname: "func_button", targetname: "btn_gate" }],
});
assert.equal(validateEffectiveConfig({ stripper: namedFilter }).diagnostics.length, 0);

const brushFilter = sdk.stripper.buildFilterSnippet(harness.bspEntities[1]);
assert.deepEqual(brushFilter, {
  filter: [{ classname: "func_door", model: "*14" }],
});

const pointFilter = sdk.stripper.buildFilterSnippet(harness.bspEntities[2]);
assert.deepEqual(pointFilter, {
  filter: [{ classname: "info_player_start", origin: "256 -64 32" }],
});

const modifyDefault = sdk.stripper.buildModifySnippet(harness.bspEntities[0]);
assert.deepEqual(modifyDefault, {
  modify: [
    {
      match: { classname: "func_button", targetname: "btn_gate" },
      replace: {},
      delete: [],
      insert: {},
    },
  ],
});
assert.equal(validateEffectiveConfig({ stripper: modifyDefault }).diagnostics.length, 0);

const modifyWithOverrides = sdk.stripper.buildModifySnippet(harness.bspEntities[1], {
  replace: { wait: "15" },
  delete: ["spawnflags"],
  insert: { targetname: "door_named" },
});
assert.deepEqual(modifyWithOverrides, {
  modify: [
    {
      match: { classname: "func_door", model: "*14" },
      replace: { wait: "15" },
      delete: ["spawnflags"],
      insert: { targetname: "door_named" },
    },
  ],
});
assert.equal(validateEffectiveConfig({ stripper: modifyWithOverrides }).diagnostics.length, 0);

// 4. Lifecycle registration + reze_stripper_* commands
const registry = createLifecycleRegistry();
let coreInit = false;
registry.register({ id: "core", dependencies: [], initialize: () => { coreInit = true; } });
registry.register({
  id: "commands",
  dependencies: ["core"],
  initialize: commands.initCommands,
  cleanup: commands.cleanupCommands,
});
registry.register({
  id: "stripper",
  dependencies: ["core", "commands"],
  initialize: stripper.initStripper,
  cleanup: stripper.cleanupStripper,
});
registry.initializeAll();
assert.equal(coreInit, true);

const adminPlayer = createMockPlayer({ id: 1, name: "Admin", team: CsTeam.CT, adminFlags: "a" });
const guestPlayer = createMockPlayer({ id: 2, name: "Guest", team: CsTeam.CT, adminFlags: "" });
harness.mock._players.push(adminPlayer, guestPlayer);
commands.setAdminChecker((id) => id === 1);

// Non-admin console denied
harness.mock.emit("client_command", {
  player: guestPlayer,
  command: "reze_stripper_status",
  args: "",
  cancelled: false,
  cancel() { this.cancelled = true; },
});
assert.match(guestPlayer.consoleLog.join(""), /permission/i);

// Admin console status allowed
harness.mock.emit("client_command", {
  player: adminPlayer,
  command: "reze_stripper_status",
  args: "",
  cancelled: false,
  cancel() { this.cancelled = true; },
});
const adminStatusOut = adminPlayer.consoleLog.join("");
assert.match(adminStatusOut, /Status\s*:\s*ENABLED \| Patched: YES/);
assert.match(adminStatusOut, /Map\s*:\s*ze_jurassicpark4/);

// Server RCON status
harness.mock._prints.length = 0;
harness.mock.runServerCommand("reze_stripper_status", []);
const serverStatusOut = harness.mock._prints.join("");
assert.match(serverStatusOut, /Rules\s*:\s*filter=1 modify=2 add=1/);
assert.match(serverStatusOut, /Applied\s*:\s*filtered=1 modified=2 added=1/);

// reze_stripper_inspect
harness.mock._prints.length = 0;
harness.mock.runServerCommand("reze_stripper_inspect", ["func_*"]);
const inspectOut = harness.mock._prints.join("");
assert.match(
  inspectOut,
  /#10 func_button targetname=btn_gate target=door_main model=\*4 delay=0 wait=5 origin="0 0 0"/
);
assert.match(
  inspectOut,
  /#11 func_door targetname=- target=- model=\*14 delay=0 wait=4 origin="0 0 0"/
);

// reze_stripper_export filter
harness.mock._prints.length = 0;
harness.mock.runServerCommand("reze_stripper_export", ["filter", "btn_gate"]);
const filterJson = JSON.parse(harness.mock._prints.join(""));
assert.deepEqual(filterJson, {
  filter: [{ classname: "func_button", targetname: "btn_gate" }],
});
assert.equal(validateEffectiveConfig({ stripper: filterJson }).diagnostics.length, 0);

// reze_stripper_export modify
harness.mock._prints.length = 0;
harness.mock.runServerCommand("reze_stripper_export", ["modify", "info_player_start"]);
const modifyJson = JSON.parse(harness.mock._prints.join(""));
assert.deepEqual(modifyJson, {
  modify: [
    {
      match: { classname: "info_player_start", origin: "256 -64 32" },
      replace: {},
      delete: [],
      insert: {},
    },
  ],
});
assert.equal(validateEffectiveConfig({ stripper: modifyJson }).diagnostics.length, 0);

// reze_stripper_export error paths
harness.mock._prints.length = 0;
harness.mock.runServerCommand("reze_stripper_export", ["badmode", "btn_gate"]);
assert.match(harness.mock._prints.join(""), /Usage: reze_stripper_export/);

harness.mock._prints.length = 0;
harness.mock.runServerCommand("reze_stripper_export", ["filter", "does_not_exist"]);
assert.match(harness.mock._prints.join(""), /No BSP entity matched/);

// Cleanup unregisters commands
registry.cleanupAll();
assert.equal(commands.listCommands({ helpCategory: "custom" }).length, 0);

console.log("PASS: Native Stripper Tools, Config Schemas & SDK");
