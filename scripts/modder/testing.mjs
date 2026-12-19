/**
 * Offline Node.js simulation harness for testing custom ReZE plugins without HLDS.
 *
 * Works either with `--import ./scripts/modder/register.mjs` or standalone via
 * `import { createTestRuntime } from ".../scripts/modder/testing.mjs"`.
 */

import fs from "node:fs";
import path from "node:path";
import { register, registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createMockPlayer, createRezeMock, CsTeam, WinStatus } from "./mock_reze.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", "..");
const NATIVE_SCRIPTS_ROOT = path.join(REPO_ROOT, "native", "scripts");
const SDK_ENTRY_URL = pathToFileURL(path.join(NATIVE_SCRIPTS_ROOT, "sdk", "index.js")).href;

const REZE_MOCK_SOURCE = `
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
const ns = (key) => new Proxy({}, {
  get(_, prop) {
    const obj = m()?.[key];
    if (!obj) return undefined;
    const val = obj[prop];
    return typeof val === "function" ? val.bind(obj) : val;
  },
  set(_, prop, val) {
    const obj = m()?.[key];
    if (!obj) return false;
    obj[prop] = val;
    return true;
  },
  has(_, prop) {
    const obj = m()?.[key];
    return obj ? (prop in obj) : false;
  },
  ownKeys() {
    const obj = m()?.[key];
    return obj ? Reflect.ownKeys(obj) : [];
  },
  getOwnPropertyDescriptor(_, prop) {
    const obj = m()?.[key];
    return obj ? Reflect.getOwnPropertyDescriptor(obj, prop) : undefined;
  },
});
export const server = ns("server");
export const cvar = ns("cvar");
export const players = ns("players");
export const entities = ns("entities");
export const hud = ns("hud");
export const sound = ns("sound");
export const fx = ns("fx");
export const vec = ns("vec");
export const bsp = ns("bsp");
export const state = ns("state");
export const storage = ns("storage");
export const perf = ns("perf");
export const lasers = ns("lasers");
export const bossMotor = ns("bossMotor");
export const bots = ns("bots");
export const hide = ns("hide");
export const semiclip = ns("semiclip");
export const physics = ns("physics");
export const lighting = ns("lighting");
export const worldUi = ns("worldUi");
export const radar = ns("radar");
export const ezCompat = ns("ezCompat");
`;

export function ensureRezeLoader() {
  if (!globalThis.__REZE_MOCK__) {
    globalThis.__REZE_MOCK__ = createRezeMock();
  }
  if (!globalThis.__REZE_LOADER_REGISTERED__) {
    if (typeof registerHooks === "function") {
      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === "reze") {
            return { shortCircuit: true, url: "reze:mock" };
          }
          if (specifier === "reze/sdk") {
            return { shortCircuit: true, url: SDK_ENTRY_URL };
          }
          return nextResolve(specifier, context);
        },
        load(url, context, nextLoad) {
          if (url === "reze:mock") {
            return { shortCircuit: true, format: "module", source: REZE_MOCK_SOURCE };
          }
          if (url.startsWith("file://") && url.endsWith(".js")) {
            const fsPath = fileURLToPath(url);
            const rel = path.relative(NATIVE_SCRIPTS_ROOT, fsPath);
            const isNativeScripts = (!rel.startsWith("..") && !path.isAbsolute(rel))
              || fsPath.includes(`${path.sep}native${path.sep}scripts${path.sep}`);
            if (isNativeScripts) {
              return { shortCircuit: true, format: "module", source: fs.readFileSync(fsPath, "utf8") };
            }
          }
          return nextLoad(url, context);
        },
      });
    } else {
      register("./loader.mjs", import.meta.url);
    }
    globalThis.__REZE_LOADER_REGISTERED__ = true;
  }
}

function resolvePlayer(mock, playerOrId) {
  if (!playerOrId) return null;
  if (typeof playerOrId === "number") return mock.players.byId(playerOrId);
  return playerOrId;
}

function extractPluginDescriptor(mod, fallbackId) {
  if (!mod || typeof mod !== "object") {
    throw new Error("Plugin module did not return an export object");
  }
  if (mod.default && typeof mod.default === "object" && typeof mod.default.setup === "function") {
    return mod.default.__rezePluginDef
      ? mod.default
      : { id: fallbackId, ...mod.default };
  }
  if (typeof mod.default === "function") {
    return { id: fallbackId, setup: mod.default };
  }
  if (mod.plugin && typeof mod.plugin === "object" && typeof mod.plugin.setup === "function") {
    return mod.plugin.__rezePluginDef ? mod.plugin : { id: fallbackId, ...mod.plugin };
  }
  if (typeof mod.setup === "function" || typeof mod.init === "function") {
    return {
      id: String(mod.id || fallbackId),
      name: mod.name,
      version: mod.version,
      description: mod.description,
      dependencies: mod.dependencies,
      configSchema: mod.configSchema,
      setup: mod.setup || mod.init,
      cleanup: mod.cleanup,
      snapshot: mod.snapshot,
      restore: mod.restore,
    };
  }
  throw new Error("Plugin must export default definePlugin(...), plugin, or setup(ctx)");
}

export async function createTestRuntime(options = {}) {
  ensureRezeLoader();

  const mock = createRezeMock(options);
  globalThis.__REZE_MOCK__ = mock;

  // Seed default core.json and canonical English locale so config validation
  // and i18n lookups behave like HLDS.
  mock.addVirtualFile("addons/reze/configs/core.json", JSON.stringify(options.coreConfig || {}));
  const enLangPath = path.join(REPO_ROOT, "configs/reze/lang/en.json");
  if (fs.existsSync(enLangPath)) {
    mock.addVirtualFile("addons/reze/configs/lang/en.json", fs.readFileSync(enLangPath, "utf8"));
  }
  if (options.configs && typeof options.configs === "object") {
    for (const [relPath, value] of Object.entries(options.configs)) {
      const full = relPath.startsWith("addons/")
        ? relPath
        : `addons/reze/configs/${relPath.replace(/^\/+/, "")}`;
      mock.addVirtualFile(full, typeof value === "string" ? value : JSON.stringify(value));
    }
  }

  const sdkUrl = pathToFileURL(path.join(REPO_ROOT, "native/scripts/sdk/index.js")).href;
  const pluginsUrl = pathToFileURL(path.join(REPO_ROOT, "native/scripts/core/plugins.js")).href;
  const commandsUrl = pathToFileURL(path.join(REPO_ROOT, "native/scripts/core/commands.js")).href;
  const assetsUrl = pathToFileURL(path.join(REPO_ROOT, "native/scripts/core/assets.js")).href;
  const configUrl = pathToFileURL(path.join(REPO_ROOT, "native/scripts/core/config.js")).href;
  const i18nUrl = pathToFileURL(path.join(REPO_ROOT, "native/scripts/core/i18n.js")).href;
  const coreUrl = pathToFileURL(path.join(REPO_ROOT, "native/scripts/core/engine.js")).href;

  const [sdk, pluginsMod, commandsMod, assetsMod, configMod, i18nMod, coreMod] = await Promise.all([
    import(sdkUrl),
    import(pluginsUrl),
    import(commandsUrl),
    import(assetsUrl),
    import(configUrl),
    import(i18nUrl),
    import(coreUrl),
  ]);

  pluginsMod.cleanupCustomPlugins();
  commandsMod.cleanupCommands();
  assetsMod.cleanupAssets();
  i18nMod.cleanupI18n();

  commandsMod.setAdminChecker(
    (p) => Boolean(p && p.adminFlags && String(p.adminFlags).length > 0),
    (p, required) => {
      if (!p || !p.adminFlags) return false;
      const owned = new Set(String(p.adminFlags).split(""));
      return String(required || "").split("").every((f) => owned.has(f));
    }
  );

  configMod.loadConfig();
  commandsMod.initCommands();
  assetsMod.initAssets();
  pluginsMod.registerPluginsCommand();

  const loaded = [];
  let nextPlayerId = 1;
  let reloadCount = 0;

  async function loadPlugin(defOrPath, opts = {}) {
    let rawDef;
    let defaultId = opts.id || "custom_plugin";

    if (typeof defOrPath === "string") {
      const absPath = path.resolve(opts.cwd || REPO_ROOT, defOrPath);
      const base = path.basename(absPath, path.extname(absPath));
      if (!opts.id) {
        defaultId = base === "index" ? path.basename(path.dirname(absPath)) : base;
      }
      const mod = await import(`${pathToFileURL(absPath).href}?t=${Date.now()}_${Math.random()}`);
      rawDef = extractPluginDescriptor(mod, defaultId);
    } else {
      rawDef = defOrPath;
    }

    const def = sdk.definePlugin(rawDef);

    if (opts.config && typeof opts.config === "object") {
      mock.addVirtualFile(`addons/reze/configs/custom/${def.id}.json`, JSON.stringify(opts.config));
    }

    let schemaUnsub = null;
    if (def.configSchema) {
      schemaUnsub = configMod.registerSchema(def.id, def.configSchema);
    }
    configMod.loadConfig();

    const { ctx, dispose } = pluginsMod.createPluginContext(def.id);
    const entry = {
      id: def.id,
      def,
      ctx,
      dispose,
      schemaUnsub,
      active: true,
    };
    loaded.push(entry);

    await def.setup(ctx);
    return {
      id: def.id,
      def,
      ctx,
      dispose() {
        if (!entry.active) return;
        entry.active = false;
        if (typeof def.cleanup === "function") def.cleanup(ctx);
        dispose();
        if (typeof schemaUnsub === "function") schemaUnsub();
      },
    };
  }

  function syncPlayerCoreTeam(player) {
    if (!player) return;
    if (player.team === CsTeam.Terrorist) {
      coreMod.setRole(player.id, coreMod.Role.ZOMBIE);
    } else if (player.team === CsTeam.CT) {
      coreMod.setRole(player.id, coreMod.Role.HUMAN);
    }
  }

  function addPlayer(opts = {}) {
    const id = Number(opts.id ?? nextPlayerId++);
    if (id >= nextPlayerId) nextPlayerId = id + 1;
    const player = createMockPlayer({ ...opts, id });
    mock._players.push(player);
    syncPlayerCoreTeam(player);
    mock.emit("player_connect", player);
    mock.emit("player_putinserver", player);
    return player;
  }

  function removePlayer(playerOrId) {
    const player = resolvePlayer(mock, playerOrId);
    if (!player) return false;
    mock.emit("player_disconnect", { playerId: player.id, player });
    const idx = mock._players.indexOf(player);
    if (idx >= 0) mock._players.splice(idx, 1);
    return true;
  }

  function spawn(playerOrId) {
    const player = resolvePlayer(mock, playerOrId);
    if (!player) throw new Error("spawn: unknown player");
    player.alive = true;
    syncPlayerCoreTeam(player);
    mock.emit("player_spawn", player);
    return player;
  }

  function damage(victimOrId, attackerOrId, amount, extra = {}) {
    const victim = resolvePlayer(mock, victimOrId);
    const attacker = resolvePlayer(mock, attackerOrId);
    const event = {
      victim,
      attacker,
      damage: Number(amount),
      cancelled: false,
      cancel() {
        this.cancelled = true;
      },
      ...extra,
    };
    mock.emit("player_take_damage", event);
    return event;
  }

  function chat(playerOrId, text, { teamChat = false } = {}) {
    const player = resolvePlayer(mock, playerOrId);
    if (!player) throw new Error("chat: unknown player");
    const before = player.chatLog.length;
    const event = {
      player,
      command: teamChat ? "say_team" : "say",
      args: String(text ?? ""),
      cancelled: false,
      cancel() {
        this.cancelled = true;
      },
    };
    mock.emit("client_command", event);
    return {
      event,
      replies: player.chatLog.slice(before),
    };
  }

  function consoleCmd(playerOrId, command, rawArgs = "") {
    const player = resolvePlayer(mock, playerOrId);
    if (!player) throw new Error("console: unknown player");
    const before = player.consoleLog.length;
    const event = {
      player,
      command: String(command ?? ""),
      args: String(rawArgs ?? ""),
      cancelled: false,
      cancel() {
        this.cancelled = true;
      },
    };
    mock.emit("client_command", event);
    return {
      event,
      replies: player.consoleLog.slice(before),
    };
  }

  function serverCommand(command, args = []) {
    const before = mock._prints.length;
    mock.runServerCommand(command, args);
    return mock._prints.slice(before);
  }

  function mapStart(mapName = "ze_mock_map") {
    mock.server.mapName = String(mapName);
    mock._precacheOpen = true;
    // The native host dispatches map_start with the plain map name string.
    mock.emit("map_start", mock.server.mapName);
    mock._precacheOpen = false;
    return mock.server.mapName;
  }

  function roundStart() {
    mock.emit("round_start", {});
  }

  function roundEnd(winStatus = WinStatus.CTs) {
    mock.emit("round_end", { status: winStatus });
  }

  function advanceTime(ms) {
    mock.advanceTime(ms);
  }

  function reloadConfig(overrides = {}) {
    for (const [relPath, value] of Object.entries(overrides)) {
      const full = relPath.startsWith("addons/")
        ? relPath
        : `addons/reze/configs/${relPath.replace(/^\/+/, "")}`;
      mock.addVirtualFile(full, typeof value === "string" ? value : JSON.stringify(value));
    }
    return configMod.reloadConfig();
  }

  async function hotReload() {
    // Mirror the native js_host.cpp sequence: prepare_reload snapshots on the
    // old context, before_reload cleans it up, and after_reload restores on
    // the fresh context with the numeric reload count.
    mock.emit("prepare_reload");
    mock.emit("before_reload", {});
    for (let i = loaded.length - 1; i >= 0; i--) {
      const entry = loaded[i];
      if (!entry.active) continue;
      if (typeof entry.def.snapshot === "function") entry.def.snapshot(entry.ctx);
    }
    for (let i = loaded.length - 1; i >= 0; i--) {
      const entry = loaded[i];
      if (!entry.active) continue;
      if (typeof entry.def.cleanup === "function") entry.def.cleanup(entry.ctx);
      entry.dispose();
      if (typeof entry.schemaUnsub === "function") {
        entry.schemaUnsub();
        entry.schemaUnsub = null;
      }
    }

    commandsMod.cleanupCommands();
    assetsMod.cleanupAssets();
    commandsMod.setAdminChecker(
      (p) => Boolean(p && p.adminFlags && String(p.adminFlags).length > 0),
      (p, required) => {
        if (!p || !p.adminFlags) return false;
        const owned = new Set(String(p.adminFlags).split(""));
        return String(required || "").split("").every((f) => owned.has(f));
      }
    );
    commandsMod.initCommands();
    assetsMod.initAssets();
    pluginsMod.registerPluginsCommand();

    for (const entry of loaded) {
      if (!entry.active) continue;
      if (entry.def.configSchema) {
        entry.schemaUnsub = configMod.registerSchema(entry.id, entry.def.configSchema);
      }
    }
    configMod.loadConfig();

    for (const entry of loaded) {
      if (!entry.active) continue;
      const next = pluginsMod.createPluginContext(entry.id);
      entry.ctx = next.ctx;
      entry.dispose = next.dispose;
      await entry.def.setup(entry.ctx);
      if (typeof entry.def.restore === "function") entry.def.restore(entry.ctx);
    }
    reloadCount += 1;
    mock.emit("after_reload", reloadCount);
  }

  function dispose() {
    for (let i = loaded.length - 1; i >= 0; i--) {
      const entry = loaded[i];
      if (!entry.active) continue;
      entry.active = false;
      if (typeof entry.def.cleanup === "function") entry.def.cleanup(entry.ctx);
      entry.dispose();
      if (typeof entry.schemaUnsub === "function") {
        entry.schemaUnsub();
        entry.schemaUnsub = null;
      }
    }
    pluginsMod.cleanupCustomPlugins();
    commandsMod.cleanupCommands();
    assetsMod.cleanupAssets();
  }

  return {
    mock,
    sdk,
    CsTeam,
    WinStatus,
    config: configMod,
    commands: commandsMod,
    assets: assetsMod,
    core: coreMod,
    loadPlugin,
    addPlayer,
    removePlayer,
    spawn,
    damage,
    chat,
    console: consoleCmd,
    serverCommand,
    mapStart,
    roundStart,
    roundEnd,
    advanceTime,
    reloadConfig,
    hotReload,
    dispose,
  };
}
