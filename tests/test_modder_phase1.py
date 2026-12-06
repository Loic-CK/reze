#!/usr/bin/env python3
"""Unit & integration tests for Modder QoL Phase 1."""

import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

REPO_ROOT = Path(__file__).resolve().parents[1]

REZE_LOADER_HOOK = r"""
export async function resolve(specifier, context, nextResolve) {
  if (specifier === "reze") {
    return { shortCircuit: true, url: "reze:mock" };
  }
  return nextResolve(specifier, context);
}
export async function load(url, context, nextLoad) {
  if (url === "reze:mock") {
    return {
      shortCircuit: true,
      format: "module",
      source: `
        const m = () => globalThis.__REZE_MOCK__;
        export const CsTeam = { Unassigned: 0, Terrorist: 1, CT: 2, Spectator: 3 };
        export const ArmorType = { None: 0, Kevlar: 1, VestHelm: 2 };
        export const GiveType = { Append: 0, Replace: 1, DropAndReplace: 2 };
        export const WinStatus = { None: 0, CTs: 1, Terrorists: 2, Draw: 3 };
        export const GrenadeSlot = { HE: 0, Flash: 1, Smoke: 2 };
        export const on = (...a) => m().on(...a);
        export const off = (...a) => m().off(...a);
        export const registerCommand = (...a) => m().registerCommand(...a);
        export const registerServerCommand = (...a) => m().registerCommand(...a);
        export const setTimeout = (...a) => m().setTimeout(...a);
        export const setInterval = (...a) => m().setInterval(...a);
        export const clearTimer = (...a) => m().clearTimer(...a);
        export const server = new Proxy({}, { get: (_, k) => m().server[k] });
        export const players = new Proxy({}, { get: (_, k) => m().players[k] });
        export const entities = new Proxy({}, { get: (_, k) => m().entities[k] });
        export const hud = new Proxy({}, { get: (_, k) => m().hud[k] });
        export const sound = new Proxy({}, { get: (_, k) => m().sound[k] });
        export const fx = new Proxy({}, { get: (_, k) => m().fx[k] });
        export const vec = new Proxy({}, { get: (_, k) => m().vec[k] });
        export const bsp = new Proxy({}, { get: (_, k) => m().bsp[k] });
        export const state = new Proxy({}, { get: (_, k) => m().state[k] });
        export const storage = new Proxy({}, { get: (_, k) => m().storage[k] });
        export const perf = new Proxy({}, { get: (_, k) => m().perf[k] });
        export const lasers = new Proxy({}, { get: (_, k) => m().lasers[k] });
        export const bossMotor = new Proxy({}, { get: (_, k) => m().bossMotor[k] });
        export const bots = new Proxy({}, { get: (_, k) => m().bots[k] });
        export const hide = new Proxy({}, { get: (_, k) => m().hide[k] });
        export const semiclip = new Proxy({}, { get: (_, k) => m().semiclip[k] });
        export const physics = new Proxy({}, { get: (_, k) => m().physics[k] });
        export const lighting = new Proxy({}, { get: (_, k) => m().lighting[k] });
        export const worldUi = new Proxy({}, { get: (_, k) => m().worldUi[k] });
        export const radar = new Proxy({}, { get: (_, k) => m().radar[k] });
        export const ezCompat = new Proxy({}, { get: (_, k) => m().ezCompat[k] });
      `,
    };
  }
  return nextLoad(url, context);
}
"""


def run_node_with_mock(js_body: str) -> subprocess.CompletedProcess:
    loader_url = (
        "data:text/javascript;base64,"
        + __import__("base64").b64encode(REZE_LOADER_HOOK.encode("utf-8")).decode("ascii")
    )
    harness = f"""
import {{ register }} from "node:module";
import assert from "node:assert/strict";

register({repr(loader_url)});

function makeDefaultMock() {{
  const listeners = new Map();
  const serverCmds = new Map();
  const stateMap = new Map();
  const storageMap = new Map();
  const files = new Map();
  const dirs = new Map();
  const timers = new Map();
  let nextTimerId = 1;
  const prints = [];
  const errors = [];
  const playerList = [];

  const mock = {{
    _listeners: listeners,
    _serverCmds: serverCmds,
    _files: files,
    _dirs: dirs,
    _prints: prints,
    _errors: errors,
    _players: playerList,
    _gameTime: 100.0,
    on(event, fn) {{
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(fn);
      return () => mock.off(event, fn);
    }},
    off(event, fn) {{
      const arr = listeners.get(event);
      if (!arr) return false;
      const idx = arr.indexOf(fn);
      if (idx >= 0) {{ arr.splice(idx, 1); return true; }}
      return false;
    }},
    emit(event, ...args) {{
      for (const fn of (listeners.get(event) || []).slice()) fn(...args);
    }},
    registerCommand(name, fn) {{
      serverCmds.set(name, fn);
    }},
    runServerCommand(name, args = []) {{
      const fn = serverCmds.get(name);
      if (fn) fn(args);
    }},
    setTimeout(fn, ms) {{
      const id = nextTimerId++;
      timers.set(id, {{ fn, ms, repeat: false }});
      return id;
    }},
    setInterval(fn, ms) {{
      const id = nextTimerId++;
      timers.set(id, {{ fn, ms, repeat: true }});
      return id;
    }},
    clearTimer(id) {{
      timers.delete(id);
    }},
    _activeTimerCount() {{ return timers.size; }},
    server: {{
      version: "3.0.0-test",
      mapName: "ze_test",
      get gameTime() {{ return mock._gameTime; }},
      realTime: 100.0,
      maxPlayers: 32,
      print(msg) {{ prints.push(String(msg)); }},
      log(msg) {{ prints.push(String(msg)); }},
      error(msg) {{ errors.push(String(msg)); }},
      command() {{}},
      getCvarString: () => "",
      getCvarFloat: () => 0,
      setCvarFloat() {{}},
      setCvarString() {{}},
      precacheModel: () => 1,
      precacheSound: () => 1,
      fileExists: (p) => files.has(p),
      readFile: (p) => (files.has(p) ? files.get(p) : null),
      writeFile: (p, c) => {{ files.set(p, c); return true; }},
      writeFileAtomic: (p, c) => {{ files.set(p, c); return true; }},
      listDir: (d) => (dirs.get(d) || []).slice().sort(),
      deleteFile: (p) => files.delete(p),
      sha256: (s) => "sha_" + s,
    }},
    players: {{
      all: () => playerList.slice(),
      alive: () => playerList.filter((p) => p.connected && p.alive),
      byId: (id) => playerList.find((p) => p.id === id) || null,
    }},
    entities: {{
      byId: () => null,
      findByClass: () => [],
      findInSphere: () => [],
      traceLine: () => ({{ fraction: 1.0, allSolid: false, endPos: {{ x: 0, y: 0, z: 0 }} }}),
      createTriggerBox: () => ({{ id: 99, valid: true, remove() {{}} }}),
    }},
    hud: {{ chat() {{}}, centerText() {{}}, hud() {{}}, dhud() {{}}, barTime2() {{}}, statusIcon() {{}}, money() {{}}, screenFade() {{}}, screenShake() {{}}, statusText() {{}}, deathMessage() {{}} }},
    sound: {{ emit() {{ return true; }}, emitAt() {{ return true; }}, sendAudio() {{}} }},
    fx: {{ beamCylinder() {{}}, beamFollow() {{}}, beamPoints() {{}}, beamPointsTo() {{}}, beamEnts() {{}}, killBeam() {{}}, dlight() {{}}, tempSprite() {{}}, sparks() {{}} }},
    vec: {{
      add: (a, b) => ({{ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z }}),
      sub: (a, b) => ({{ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }}),
      scale: (a, s) => ({{ x: a.x * s, y: a.y * s, z: a.z * s }}),
      dot: (a, b) => a.x * b.x + a.y * b.y + a.z * b.z,
      length: (a) => Math.hypot(a.x, a.y, a.z),
      length2D: (a) => Math.hypot(a.x, a.y),
      distance: (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z),
      normalize: (a) => {{ const l = Math.hypot(a.x, a.y, a.z) || 1; return {{ x: a.x / l, y: a.y / l, z: a.z / l }}; }},
    }},
    bsp: {{ getMapData: () => ({{ valid: false, entities: [], objectives: [], parseTimeMs: 0 }}) }},
    state: {{
      get: (k) => stateMap.get(k),
      set: (k, v) => stateMap.set(k, v),
      del: (k) => stateMap.delete(k),
      has: (k) => stateMap.has(k),
      clear: () => stateMap.clear(),
    }},
    storage: {{
      load: (ns, k) => storageMap.get(`${{ns}}:${{k}}`) ?? null,
      save: (ns, k, v) => {{ storageMap.set(`${{ns}}:${{k}}`, v); return true; }},
      remove: (ns, k) => storageMap.delete(`${{ns}}:${{k}}`),
      get: (ns, k) => storageMap.get(`${{ns}}:${{k}}`) ?? null,
      set: (ns, k, v) => {{ storageMap.set(`${{ns}}:${{k}}`, v); return true; }},
      del: (ns, k) => storageMap.delete(`${{ns}}:${{k}}`),
    }},
    perf: {{ nowMs: () => 0, begin: () => 0, end: () => 0, snapshot: () => ({{}}), reset() {{}}, report: () => ({{}}) }},
    lasers: {{ spawn: () => 1, remove: () => true, clear() {{}}, count: () => 0, list: () => [] }},
    bossMotor: {{ register: () => true, unregister() {{}}, clear() {{}}, setCommand: () => true, getState: () => null, pushNearby() {{}} }},
    bots: {{ backend: () => "unavailable", available: () => false, isBot: () => false }},
    hide: {{ setMode() {{}}, getMode: () => ({{ mode: "off", radius: 0 }}), refresh() {{}} }},
    semiclip: {{ setMode() {{}}, getMode: () => "humans", setPlayerTeam() {{}} }},
    physics: {{ setFastBhop() {{}}, isFastBhop: () => false, setNoJumpSlowdown() {{}}, isNoJumpSlowdown: () => false, setDoubleJump() {{}} }},
    lighting: {{ setGlobal() {{}}, setPlayer() {{}}, reset() {{}} }},
    worldUi: {{ precache: () => false, setBossBar: () => false, removeBossBar() {{}}, recordBossDamage() {{}}, setPlayerEnabled() {{}}, isPlayerEnabled: () => true, clear() {{}}, stats: () => ({{}}) }},
    radar: {{ hostagePos() {{}}, hostageKill() {{}}, hostageAlert() {{}}, bombDrop() {{}}, bombPickup() {{}} }},
    ezCompat: {{ isAttached: () => false }},
  }};
  return mock;
}}

const mock = makeDefaultMock();
globalThis.__REZE_MOCK__ = mock;

{js_body}
"""
    return subprocess.run(
        ["node", "--input-type=module", "--eval", harness],
        cwd=REPO_ROOT,
        text=True,
        capture_output=True,
        check=False,
        timeout=30,
    )


class ModderPhase1Tests(unittest.TestCase):
    def test_commands_registry_chat_console_server_guards_and_unregister(self):
        res = run_node_with_mock(r"""
const commands = await import("./native/scripts/core/commands.js");
const core = await import("./native/scripts/core/engine.js");
const { live, Team } = await import("./native/scripts/core/engine/state.js");

commands.initCommands();
const chats = [];
const consolePrints = [];
const human = {
  id: 1, userId: 1, name: "Alice", connected: true, alive: true, bot: false, hltv: false,
  chat: (m) => chats.push(m),
  consolePrint: (m) => consolePrints.push(m),
};
const zombieDead = {
  id: 2, userId: 2, name: "Bob", connected: true, alive: false, bot: false, hltv: false,
  chat: (m) => chats.push("bob:" + m),
  consolePrint: (m) => consolePrints.push("bob:" + m),
};
mock._players.push(human, zombieDead);
live.playerTeam[1] = Team.HUMAN;
live.playerTeam[2] = Team.ZOMBIE;

commands.setAdminChecker((id) => id === 1, (id, flags) => id === 1 && flags.includes("a"));

const calls = [];
const unsub = commands.registerCommand({
  id: "vip_boost",
  chat: ["/vip", "boost"],
  console: ["reze_vip"],
  server: true,
  description: "Trigger VIP boost",
  helpCategory: "custom",
  adminOnly: true,
  adminFlags: "a",
  team: "human",
  aliveOnly: true,
  cooldown: 5,
  handler(ctx) {
    calls.push({ source: ctx.source, args: ctx.args, playerId: ctx.playerId });
    ctx.reply("boosted:" + ctx.args.join(","));
  },
});

const evSay = { player: human, command: "say", args: `"/vip arg1 "two words""`, cancelled: false, cancel() { this.cancelled = true; } };
mock.emit("client_command", evSay);
assert.equal(evSay.cancelled, true);
assert.deepEqual(calls[0], { source: "chat", args: ["arg1", "two words"], playerId: 1 });
assert.equal(chats[0], "boosted:arg1,two words");

// Cooldown blocks immediate !boost in say_team
const evTeam = { player: human, command: "say_team", args: '"!boost"', cancelled: false, cancel() { this.cancelled = true; } };
mock.emit("client_command", evTeam);
assert.equal(calls.length, 1);
assert.match(chats[1], /Please wait/);

// Disconnect clears cooldown
mock.emit("player_disconnect", { playerId: 1 });
const evCon = { player: human, command: "reze_vip", args: "fast", cancelled: false, cancel() { this.cancelled = true; } };
mock.emit("client_command", evCon);
assert.equal(evCon.cancelled, true);
assert.equal(calls.length, 2);
assert.equal(calls[1].source, "console");
assert.match(consolePrints[0], /boosted:fast/);

// Permission guard blocks non-admin
const evDenied = { player: zombieDead, command: "say", args: '"/vip"', cancelled: false, cancel() { this.cancelled = true; } };
mock.emit("client_command", evDenied);
assert.equal(calls.length, 2);
assert.match(chats[chats.length - 1], /bob:.*permission/);

// Server command works
mock.runServerCommand("reze_vip", ["rcon"]);
assert.equal(calls.length, 3);
assert.equal(calls[2].source, "server");

// Help entries & unregister
assert.equal(commands.getHelpEntries("custom").length, 1);
unsub();
assert.equal(commands.getHelpEntries("custom").length, 0);
mock.runServerCommand("reze_vip", ["after"]);
assert.equal(calls.length, 3);
commands.cleanupCommands();
""")
        self.assertEqual(res.returncode, 0, res.stderr + res.stdout)

    def test_plugins_discovery_ordering_isolation_and_context(self):
        res = run_node_with_mock(r"""
const commands = await import("./native/scripts/core/commands.js");
const plugins = await import("./native/scripts/core/plugins.js");
const cfg = await import("./native/scripts/core/config.js");

commands.initCommands();
mock._dirs.set("addons/reze/scripts/custom", [
  "_helper.js",
  "broken.js",
  "alpha.js",
  "beta",
  "needs_missing.js",
  "cycle_a.js",
  "cycle_b.js",
  "ignored.test.js",
  "disabled_mod.js",
  "plugins.json",
]);
mock._files.set("addons/reze/scripts/custom/beta/index.js", "");
mock._files.set("addons/reze/scripts/custom/plugins.json", JSON.stringify({
  autoDiscover: true,
  disabled: ["disabled_mod"],
  order: ["beta", "alpha"],
}));
mock._dirs.set("addons/reze/configs/custom", ["beta.json"]);
mock._files.set("addons/reze/configs/custom/beta.json", JSON.stringify({ multiplier: 3 }));
cfg.loadConfig();

const discovered = plugins.discoverCustomPlugins();
assert.equal(discovered[0].defaultId, "beta");
assert.equal(discovered[0].specifier, "../custom/beta/index.js");
assert.equal(discovered[1].defaultId, "alpha");
assert.equal(discovered.some((d) => d.defaultId === "_helper" || d.defaultId === "ignored.test"), false);
assert.equal(discovered.find((d) => d.defaultId === "disabled_mod").disabled, true);

const order = [];
const snapCalls = [];
const fakeMods = {
  "../custom/alpha.js": {
    default: plugins.definePlugin({
      id: "alpha",
      dependencies: ["core", "beta"],
      setup(ctx) {
        order.push("alpha");
        ctx.state.set("counter", 42);
      },
    }),
  },
  "../custom/beta/index.js": {
    default: plugins.definePlugin({
      id: "beta",
      configSchema: { multiplier: { type: "number", min: 1 } },
      setup(ctx) {
        order.push("beta:" + ctx.config.getInt("multiplier", 1));
        const pdata = ctx.playerState(() => ({ hits: 0 }));
        pdata.patch(1, { hits: 5 });
        assert.equal(pdata.get(1).hits, 5);
        mock.emit("player_disconnect", { playerId: 1 });
        assert.equal(pdata.get(1).hits, 0);
        ctx.setInterval(() => {}, 1000);
        ctx.registerCommand({ id: "beta_cmd", chat: "/betacmd", handler() {} });
        ctx.registerCleanup(() => snapCalls.push("beta:cleanup"));
      },
      snapshot() { snapCalls.push("beta:snapshot"); },
      restore() { snapCalls.push("beta:restore"); },
    }),
  },
  "../custom/broken.js": {
    setup(ctx) {
      ctx.setTimeout(() => {}, 500);
      ctx.registerCommand({ id: "broken_cmd", chat: "/brokencmd", handler() {} });
      throw new Error("boom in broken");
    },
  },
  "../custom/needs_missing.js": {
    default: plugins.definePlugin({
      id: "needs_missing",
      dependencies: ["nonexistent_dep"],
      setup() { order.push("needs_missing"); },
    }),
  },
  "../custom/cycle_a.js": {
    default: plugins.definePlugin({
      id: "cycle_a",
      dependencies: ["cycle_b"],
      setup() { order.push("cycle_a"); },
    }),
  },
  "../custom/cycle_b.js": {
    default: plugins.definePlugin({
      id: "cycle_b",
      dependencies: ["cycle_a"],
      setup() { order.push("cycle_b"); },
    }),
  },
};

await plugins.loadCustomPlugins({
  builtInIds: ["core", "commands"],
  importer: async (spec) => fakeMods[spec],
});

assert.deepEqual(order, ["beta:3", "alpha"]);
assert.equal(plugins.getPlugin("beta").status, "active");
assert.equal(plugins.getPlugin("alpha").status, "active");
assert.equal(plugins.getPlugin("broken").status, "error");
assert.match(plugins.getPlugin("broken").error, /boom in broken/);
assert.equal(plugins.getPlugin("needs_missing").status, "skipped");
assert.equal(plugins.getPlugin("cycle_a").status, "skipped");
assert.equal(plugins.getPlugin("cycle_b").status, "skipped");
assert.equal(plugins.getPlugin("disabled_mod").status, "disabled");
assert.equal(mock.state.get("plugin.alpha.counter"), 42);
// Broken plugin's timer & command were rolled back immediately
assert.equal(mock._activeTimerCount(), 1);
assert.equal(commands.listCommands({ pluginId: "broken" }).length, 0);
assert.equal(commands.listCommands({ pluginId: "beta" }).length, 1);

plugins.snapshotCustomPlugins();
plugins.restoreCustomPlugins();
plugins.cleanupCustomPlugins();
assert.deepEqual(snapCalls, ["beta:snapshot", "beta:restore", "beta:cleanup"]);
assert.equal(mock._activeTimerCount(), 0);
assert.equal(commands.listCommands({ pluginId: "beta" }).length, 0);
commands.cleanupCommands();
""")
        self.assertEqual(res.returncode, 0, res.stderr + res.stdout)

    def test_config_local_and_custom_overlays_with_schemas(self):
        res = run_node_with_mock(r"""
const cfg = await import("./native/scripts/core/config.js");
const val = await import("./native/scripts/core/config_validation.js");

mock._files.set("addons/reze/configs/core.json", JSON.stringify({ core: { min_players: 2 } }));
mock._files.set("addons/reze/configs/core.local.json", JSON.stringify({ core: { min_players: 6 } }));
mock._files.set("addons/reze/configs/classes.json", JSON.stringify({ allow_menu: true, zombies: [] }));
mock._files.set("addons/reze/configs/classes.local.json", JSON.stringify({ allow_menu: false }));
mock._dirs.set("addons/reze/configs/custom", ["vip.local.json", "vip.json", "extra.json"]);
mock._files.set("addons/reze/configs/custom/vip.json", JSON.stringify({ bonus_ap: 10, bad_num: "oops" }));
mock._files.set("addons/reze/configs/custom/vip.local.json", JSON.stringify({ bonus_ap: 25 }));
mock._files.set("addons/reze/configs/custom/extra.json", JSON.stringify({ note: "kept" }));

const b = val.getSchemaRuleBuilders();
const unreg = cfg.registerSchema("vip", {
  bonus_ap: b.nonNegativeInteger(),
  bad_num: b.positiveNumber(),
});

cfg.loadConfig();
assert.equal(cfg.getInt("core.min_players"), 6);
assert.equal(cfg.getBool("classes.allow_menu"), false);
assert.equal(cfg.getInt("custom.vip.bonus_ap"), 25);
assert.equal(cfg.get("custom.vip.bad_num", 99), 99);
assert.equal(cfg.getString("custom.extra.note"), "kept");
const diags = cfg.getDiagnostics();
assert.equal(diags.some((d) => d.path === "custom.vip.bad_num" && d.file === "addons/reze/configs/custom/vip.json"), true);
unreg();
""")
        self.assertEqual(res.returncode, 0, res.stderr + res.stdout)

    def test_profile_extensions_and_merge(self):
        res = run_node_with_mock(r"""
const profiles = await import("./native/scripts/modules/profiles.js");
const { makeDefaultProfile, normalizeProfile } = await import("./native/scripts/modules/profiles/schema.js");

const unreg = profiles.registerExtension("vip_perks", { tier: 0, badges: [] }, {
  merge(a, b) {
    return { tier: Math.max(a?.tier || 0, b?.tier || 0), badges: [...new Set([...(a?.badges || []), ...(b?.badges || [])])] };
  },
});

const raw = {
  profileId: "steam_1",
  extensions: {
    vip_perks: { tier: 2 },
    other_unloaded_plugin: { preserved: "yes" },
  },
};
const p1 = normalizeProfile(raw, "steam_1");
assert.deepEqual(p1.extensions.vip_perks, { tier: 2, badges: [] });
assert.deepEqual(p1.extensions.other_unloaded_plugin, { preserved: "yes" });

profiles.updateExtension(p1, "vip_perks", (cur) => ({ ...cur, badges: ["founder"] }));
assert.deepEqual(profiles.getExtension(p1, "vip_perks"), { tier: 2, badges: ["founder"] });

const p2 = makeDefaultProfile("steam_2");
profiles.setExtension(p2, "vip_perks", { tier: 5, badges: ["hero"] });
profiles.saveProfileNow(p1);
profiles.saveProfileNow(p2);

const merged = profiles.mergeProfiles("steam_2", "steam_1");
assert.equal(merged.ok, true);
const targetAfter = profiles.getProfileById("steam_1");
assert.deepEqual(targetAfter.extensions.vip_perks, { tier: 5, badges: ["founder", "hero"] });
unreg();
""")
        self.assertEqual(res.returncode, 0, res.stderr + res.stdout)

    def test_extension_seams_menus_bosses_materia_and_hud(self):
        res = run_node_with_mock(r"""
const shop = await import("./native/scripts/modules/shop.js");
const admin = await import("./native/scripts/modules/admin.js");
const bosses = await import("./native/scripts/addons/bosses.js");
const bossAbilities = await import("./native/scripts/addons/boss_abilities.js");
const { selectBestAbility } = await import("./native/scripts/addons/boss_ai/ability_selection.js");
const materia = await import("./native/scripts/addons/materia.js");
const materiaFx = await import("./native/scripts/addons/materia_effects.js");
const hud = await import("./native/scripts/modules/hud.js");
const { renderAllHuds } = await import("./native/scripts/modules/hud/renderers.js");

const shownMenus = [];
const p1 = {
  id: 1, userId: 1, name: "Tester", connected: true, alive: true, bot: false, hltv: false,
  team: 2, health: 100, origin: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 },
  chat() {}, hud(opts, text) { shownMenus.push({ hud: text }); },
  money() {}, statusIcon() {}, barTime2() {},
  showMenu(spec, cb) { shownMenus.push({ spec, cb }); },
};
mock._players.push(p1);

// 1. Shop Main & More menus
const picked = [];
const uMain = shop.registerMainMenuItem({ id: "vip_shop", label: "\\yVIP Perks", onSelect: (id) => picked.push("main:" + id) });
const uMore = shop.registerMoreMenuItem({ id: "custom_info", label: "\\wCustom Info", onSelect: (id) => picked.push("more:" + id) });
shop.openMainMenu(1);
const mainMenu = shownMenus[shownMenus.length - 1];
assert.equal(mainMenu.spec.items.some((i) => i.id === "custom:vip_shop"), true);
mainMenu.cb(0, "custom:vip_shop");
assert.deepEqual(picked, ["main:1"]);
uMain();
uMore();

// 2. Admin custom menu item
admin.setAdminChecker?.(() => true);
shop.setAdminChecker(() => true);
const admCalls = [];
const uAdm = admin.registerAdminMenuItem({ id: "my_tool", label: "My Tool", category: "custom", onSelect: (id) => admCalls.push(id) });
mock._files.set("addons/reze/configs/users.ini", '"STEAM_0:0:1" "" "abcdefghijklmnopqrstu" "ce"');
const { initAdminPermissions } = await import("./native/scripts/modules/admin/permissions.js");
initAdminPermissions();
p1.authId = "STEAM_0:0:1";
admin.openAdminMenu(1);
const admRoot = shownMenus[shownMenus.length - 1];
assert.equal(admRoot.spec.items.some((i) => i.id === "custom"), true);
admRoot.cb(0, "custom");
const admCustom = shownMenus[shownMenus.length - 1];
admCustom.cb(0, "custom:my_tool");
assert.deepEqual(admCalls, [1]);
uAdm();

// 3. Boss preset + ability
const uPreset = bosses.registerBossPreset("hydra", {
  name: "Hydra",
  model: "models/garg.mdl",
  abilities: ["acid_spit"],
});
const abilityEvents = [];
const uAbil = bossAbilities.registerBossAbility("acid_spit", {
  start(boss) { abilityEvents.push("start:" + boss.entId); },
  cleanup(entId) { abilityEvents.push("cleanup:" + entId); },
});
assert.equal(bosses.PRESET_KEYS.includes("hydra"), true);
assert.equal(bossAbilities.getAbilityKeys().includes("acid_spit"), true);
const fakeBoss = { entId: 50, state: "active", presetKey: "hydra", arenaRadius: 400, origin: { x: 0, y: 0, z: 0 } };
assert.equal(selectBestAbility(fakeBoss, { x: 0, y: 0, z: 0 }, p1, ["acid_spit"], 100, null) === null, true);
assert.equal(bossAbilities.triggerBossAbility(fakeBoss, "acid_spit", p1), true);
bossAbilities.cleanupBossAbilities(50);
assert.deepEqual(abilityEvents, ["start:50", "cleanup:50"]);
uAbil();
uPreset();

// 4. Custom Materia
const matLog = [];
const uMat = materia.registerMateriaType("holy", {
  name: "Holy",
  code: "HOLY",
  color: { r: 255, g: 255, b: 180 },
  onCast: () => { matLog.push("cast"); return { ok: true, summary: "Holy cast", affectedCount: 1 }; },
  onTick: () => matLog.push("tick"),
  onClearPlayer: (id) => matLog.push("clearP:" + id),
  onClearAll: () => matLog.push("clearAll"),
});
assert.equal(materia.MATERIA_TYPES.includes("holy"), true);
const castRes = materiaFx.castMateriaEffect(1, { type: "holy" });
assert.equal(castRes.ok, true);
materiaFx.tickMateriaEffects10Hz(100);
materiaFx.clearPlayerEffectState(1);
materiaFx.clearAllMateriaEffects();
assert.deepEqual(matLog, ["cast", "tick", "clearP:1", "clearAll"]);
uMat();
assert.equal(materia.MATERIA_TYPES.includes("holy"), false);

// 5. HUD status segment provider
const uSeg = hud.registerStatusSegmentProvider((id) => `VIP#${id}`);
const fakeRuntime = {
  reze: globalThis.__REZE_MOCK__,
  cfg: await import("./native/scripts/core/config.js"),
  core: await import("./native/scripts/core/engine.js"),
  classes: await import("./native/scripts/modules/classes.js"),
  director: await import("./native/scripts/modules/director.js"),
  econ: await import("./native/scripts/modules/economy.js"),
  maxSlots: 32,
  hudEnabled: true,
  refreshHz: 2,
  showDefendBar: false,
  showBossBar: false,
  freezeUntilSeconds: 10,
  colorHuman: [90, 200, 255],
  colorZombie: [255, 90, 70],
  statusChannel: 1,
  objectiveChannel: 2,
  speedChannel: 4,
  slotPrefs: { 1: { preset: 1, speed: false, icons: false, bartime: false } },
  hadTopObjective: [false, false],
  personalBarUntil: [0, 0],
  lastDefendBarSent: [false, false],
  lastMoneySent: [-1, -1],
  sentStatusIcons: [new Map(), new Map()],
  bossSummaryProviders: [],
  escalationSummaryProviders: [],
  statusEffectProviders: [],
  statusSegmentProviders: [(id) => `VIP#${id}`],
  playerClassOverrides: [null, null],
  countdownState: { active: false, secondsLeft: 0 },
  defendTotal: 1,
};
renderAllHuds(fakeRuntime, [p1], false, 0, 1);
assert.equal(shownMenus.some((m) => typeof m.hud === "string" && m.hud.includes("VIP#1")), true);
uSeg();
""")
        self.assertEqual(res.returncode, 0, res.stderr + res.stdout)

    def test_deploy_sh_and_docker_protect_custom_and_local_files(self):
        entrypoint = (REPO_ROOT / "scripts/docker/production-entrypoint.sh").read_text(encoding="utf-8")
        self.assertIn('--exclude="/cstrike/addons/reze/scripts/custom/"', entrypoint)

        with tempfile.TemporaryDirectory() as tmp:
            hlds_root = Path(tmp)
            cstrike = hlds_root / "hlds" / "cstrike"
            reze_dir = cstrike / "addons" / "reze"
            (reze_dir / "configs" / "custom").mkdir(parents=True)
            (reze_dir / "configs" / "maps").mkdir(parents=True)
            (reze_dir / "scripts" / "custom" / "sub").mkdir(parents=True)
            (reze_dir / "scripts" / "addons").mkdir(parents=True)

            protected_files = [
                reze_dir / "configs" / "users.ini",
                reze_dir / "configs" / "core.local.json",
                reze_dir / "configs" / "maps" / "ze_test.local.json",
                reze_dir / "configs" / "custom" / "owner_mod.json",
                reze_dir / "scripts" / "custom" / "owner_mod.js",
                reze_dir / "scripts" / "custom" / "sub" / "helper.js",
            ]
            for pf in protected_files:
                pf.write_text("owner-owned", encoding="utf-8")

            stale_files = [
                reze_dir / "configs" / "stale_unmanaged.json",
                reze_dir / "scripts" / "addons" / "stale_addon.js",
            ]
            for sf in stale_files:
                sf.write_text("stale", encoding="utf-8")

            env = os.environ.copy()
            env["REZE_HLDS_ROOT"] = str(hlds_root)
            res = subprocess.run(
                ["bash", str(REPO_ROOT / "scripts/deploy.sh"), "--clean"],
                cwd=REPO_ROOT,
                env=env,
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            for pf in protected_files:
                self.assertTrue(pf.exists(), f"Protected file deleted by deploy.sh --clean: {pf}")
                self.assertEqual(pf.read_text(encoding="utf-8"), "owner-owned")
            for sf in stale_files:
                self.assertFalse(sf.exists(), f"Stale file was not removed by deploy.sh --clean: {sf}")

            # Also verify the non-rsync fallback path by stripping rsync from PATH
            for sf in stale_files:
                sf.parent.mkdir(parents=True, exist_ok=True)
                sf.write_text("stale-fallback", encoding="utf-8")
            no_rsync_bin = Path(tmp) / "no_rsync_bin"
            no_rsync_bin.mkdir()
            for tool in ("bash", "mkdir", "find", "install", "rm", "dirname", "basename", "wc", "tr", "cat", "grep", "python3", "realpath"):
                found = shutil.which(tool)
                if found:
                    os.symlink(found, no_rsync_bin / tool)
            env_no_rsync = os.environ.copy()
            env_no_rsync["REZE_HLDS_ROOT"] = str(hlds_root)
            env_no_rsync["PATH"] = str(no_rsync_bin)
            res_fb = subprocess.run(
                ["bash", str(REPO_ROOT / "scripts/deploy.sh"), "--clean"],
                cwd=REPO_ROOT,
                env=env_no_rsync,
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(res_fb.returncode, 0, res_fb.stdout + res_fb.stderr)
            for pf in protected_files:
                self.assertTrue(pf.exists(), f"Protected file deleted in non-rsync fallback: {pf}")
            for sf in stale_files:
                self.assertFalse(sf.exists(), f"Stale file not removed in non-rsync fallback: {sf}")


if __name__ == "__main__":
    unittest.main()
