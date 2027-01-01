/**
 * In-memory deterministic mock of the embedded `"reze"` C++ bridge for
 * offline Node.js testing without HLDS.
 */

import { createHash, randomBytes } from "node:crypto";

export const CsTeam = { Unassigned: 0, Terrorist: 1, CT: 2, Spectator: 3 };
export const ArmorType = { None: 0, Kevlar: 1, VestHelm: 2 };
export const GiveType = { Append: 0, Replace: 1, DropAndReplace: 2 };
export const WinStatus = { None: 0, CTs: 1, Terrorists: 2, Draw: 3 };
export const GrenadeSlot = { HE: 0, Flash: 1, Smoke: 2 };

/** Normalize legacy `[x, y, z]` arrays or `{x, y, z}` objects to a Vec3 object. */
function toVec3(v, fallback = { x: 0, y: 0, z: 0 }) {
  if (Array.isArray(v)) {
    return { x: Number(v[0]) || 0, y: Number(v[1]) || 0, z: Number(v[2]) || 0 };
  }
  if (v && typeof v === "object") {
    return { x: Number(v.x) || 0, y: Number(v.y) || 0, z: Number(v.z) || 0 };
  }
  return { ...fallback };
}

function parseSemVer(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version || ""));
  return m
    ? { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) }
    : { major: 0, minor: 0, patch: 0 };
}

function normalizeNextClient(spec) {
  if (!spec || typeof spec !== "object") {
    return { active: false, verified: false, version: "", major: 0, minor: 0, patch: 0, platform: "", hwid: "" };
  }
  const active = Boolean(spec.active ?? false);
  const verified = Boolean(spec.verified ?? false);
  const version = String(spec.version ?? (active ? "2.4.0" : ""));
  const parsed = parseSemVer(version);
  return {
    active,
    verified,
    version,
    major: spec.major !== undefined ? Number(spec.major) : parsed.major,
    minor: spec.minor !== undefined ? Number(spec.minor) : parsed.minor,
    patch: spec.patch !== undefined ? Number(spec.patch) : parsed.patch,
    platform: String(spec.platform ?? ""),
    hwid: String(spec.hwid ?? "").trim().toLowerCase(),
  };
}

function isValidRelativeAssetPath(relPath) {
  if (typeof relPath !== "string" || relPath.length === 0) return false;
  if (relPath.startsWith("/") || relPath.endsWith("/")) return false;
  if (relPath.includes("\\") || relPath.includes("..") || relPath.includes(":")) return false;
  if (/[\0\r\n]/.test(relPath)) return false;
  if (relPath === "." || relPath.startsWith("./") || relPath.includes("/./")) return false;
  return true;
}

export function createMockPlayer(opts = {}) {
  const id = Number(opts.id ?? 1);
  const player = {
    id,
    name: String(opts.name ?? `Player${id}`),
    authId: String(opts.authId ?? `STEAM_0:0:${1000 + id}`),
    steamId: String(opts.steamId ?? opts.authId ?? `STEAM_0:0:${1000 + id}`),
    team: Number(opts.team ?? CsTeam.CT),
    alive: opts.alive !== undefined ? Boolean(opts.alive) : true,
    connected: opts.connected !== undefined ? Boolean(opts.connected) : true,
    bot: Boolean(opts.bot ?? false),
    hltv: Boolean(opts.hltv ?? false),
    health: Number(opts.health ?? 100),
    maxHealth: Number(opts.maxHealth ?? 100),
    armor: Number(opts.armor ?? 0),
    armorType: Number(opts.armorType ?? ArmorType.None),
    gravity: Number(opts.gravity ?? 1.0),
    maxSpeed: Number(opts.maxSpeed ?? 250.0),
    origin: toVec3(opts.origin),
    velocity: toVec3(opts.velocity),
    angles: toVec3(opts.angles),
    flags: Number(opts.flags ?? 0),
    activeWeapon: String(opts.activeWeapon ?? "weapon_m4a1"),
    adminFlags: String(opts.adminFlags ?? ""),
    model: String(opts.model ?? ""),
    viewModel: "",
    weaponModel: "",
    weaponAnims: [],
    chatLog: [],
    consoleLog: [],
    hudLog: [],
    menus: [],
    givenItems: [],
    sounds: [],
    knockbacks: [],
    nextClient: normalizeNextClient(opts.nextClient),
    sandboxCvars: {},
    sandboxCvarLog: [],
    hudSprites: new Map(),
    hudSpriteLog: [],
    get isBot() {
      return this.bot;
    },
    chat(msg) {
      this.chatLog.push(String(msg ?? ""));
    },
    consolePrint(msg) {
      this.consoleLog.push(String(msg ?? ""));
    },
    dhud(a, b) {
      // Real native order is (opts, text); legacy mock callers pass (text, opts).
      const [opts2, msg] = typeof a === "string" ? [b, a] : [a, b];
      this.hudLog.push({ kind: "dhud", msg: String(msg ?? ""), opts: opts2 || null });
    },
    hud(a, b) {
      // Real native order is (opts, text); legacy mock callers pass (text, opts).
      const [opts2, msg] = typeof a === "string" ? [b, a] : [a, b];
      this.hudLog.push({ kind: "hud", msg: String(msg ?? ""), opts: opts2 || null });
    },
    centerPrint(msg) {
      this.hudLog.push({ kind: "center", msg: String(msg ?? "") });
    },
    showMenu(spec, cb) {
      this.menus.push({ spec, cb });
    },
    giveItem(itemName) {
      this.givenItems.push(String(itemName));
      return true;
    },
    stripWeapons() {
      this.givenItems.length = 0;
    },
    setHealth(hp) {
      this.health = Number(hp);
      if (this.health > this.maxHealth) this.maxHealth = this.health;
    },
    setMaxHealth(hp) {
      this.maxHealth = Number(hp);
    },
    setArmor(val, type = ArmorType.Kevlar) {
      this.armor = Number(val);
      this.armorType = Number(type);
    },
    setSpeed(spd) {
      this.maxSpeed = Number(spd);
    },
    setGravity(g) {
      this.gravity = Number(g);
    },
    setOrigin(pos) {
      this.origin = toVec3(pos);
    },
    setVelocity(vel) {
      this.velocity = toVec3(vel);
    },
    applyKnockback(vel, opts2) {
      this.knockbacks.push({ vel: toVec3(vel), opts: opts2 || null });
    },
    slay() {
      this.alive = false;
      this.health = 0;
    },
    respawn() {
      this.alive = true;
      this.health = this.maxHealth || 100;
    },
    setTeam(team) {
      this.team = Number(team);
    },
    setModel(mdl) {
      this.model = String(mdl || "");
      return Boolean(this.model);
    },
    resetModel() {
      this.model = "";
      return true;
    },
    setViewModel(mdl) {
      this.viewModel = String(mdl || "");
    },
    setWeaponModel(mdl) {
      this.weaponModel = String(mdl || "");
    },
    sendWeaponAnim(anim, body = 0) {
      this.weaponAnims.push({ anim: Number(anim) || 0, body: Number(body) || 0 });
    },
    playSound(path) {
      this.sounds.push(String(path));
    },
    screenFade() {},
    screenShake() {},
    getAdminFlags() {
      return this.adminFlags;
    },
    setSandboxCvars(cvars) {
      if (!this.connected || this.bot || this.hltv || !this.nextClient?.active) return false;
      if (!cvars || typeof cvars !== "object" || Array.isArray(cvars)) return false;
      const batch = {};
      for (const [k, v] of Object.entries(cvars)) {
        const strVal = String(v ?? "");
        this.sandboxCvars[k] = strVal;
        batch[k] = strVal;
      }
      this.sandboxCvarLog.push(batch);
      return true;
    },
    sendHudSprite(spec) {
      if (!this.connected || this.bot || this.hltv || !this.nextClient?.active) return false;
      if (!spec || typeof spec !== "object" || !spec.sprite) return false;
      const channel = Number(spec.channel ?? 0);
      if (!Number.isFinite(channel) || channel < 0 || channel > 255) return false;
      const entry = { ...spec, channel, sprite: String(spec.sprite) };
      this.hudSprites.set(channel, entry);
      this.hudSpriteLog.push({ op: "send", channel, spec: entry });
      return true;
    },
    clearHudSprite(channel) {
      if (!this.connected || this.bot || this.hltv || !this.nextClient?.active) return false;
      const ch = Number(channel);
      if (!Number.isFinite(ch) || ch < 0 || ch > 255) return false;
      this.hudSprites.delete(ch);
      this.hudSpriteLog.push({ op: "clear", channel: ch });
      return true;
    },
  };
  return player;
}

export function createRezeMock(options = {}) {
  const listeners = new Map();
  const serverCmds = new Map();
  const stateMap = new Map();
  const storageMap = new Map();
  const files = new Map();
  const dirs = new Map();
  const timers = new Map();
  const cvars = new Map(Object.entries(options.cvars || {}));
  const prints = [];
  const warns = [];
  const errors = [];
  const commandsRun = [];
  const entitiesList = [];
  const playerList = [];
  const modelMap = new Map();
  const soundMap = new Map();
  const genericMap = new Map();
  const lateBlocked = [];
  const nextClientAssets = [];
  const sandboxCvarMsgId = Number(options.sandboxCvarMsgId ?? 101);
  const hudSpriteMsgId = Number(options.hudSpriteMsgId ?? 102);

  let nextTimerId = 1;
  let nextEntityId = 100;
  let precacheOpen = options.precacheOpen !== undefined ? Boolean(options.precacheOpen) : true;
  let gameTime = Number(options.gameTime ?? 100.0);
  let mapName = String(options.mapName ?? "ze_mock_map");
  let maxPlayers = Number(options.maxPlayers ?? 32);

  function addDirEntry(filePath) {
    const clean = String(filePath).replace(/\/+$/, "");
    const parts = clean.split("/");
    for (let i = 1; i < parts.length; i++) {
      const parent = parts.slice(0, i).join("/");
      const child = parts[i];
      if (!dirs.has(parent)) dirs.set(parent, []);
      const list = dirs.get(parent);
      if (!list.includes(child)) list.push(child);
    }
  }

  function precacheInto(map, path, fallbackPrefix) {
    const key = String(path || "");
    if (!key) return 0;
    if (map.has(key)) return map.get(key);
    if (!precacheOpen) {
      lateBlocked.push({ kind: fallbackPrefix, path: key });
      return 0;
    }
    const idx = map.size + 1;
    map.set(key, idx);
    return idx;
  }

  const mock = {
    _listeners: listeners,
    _serverCmds: serverCmds,
    _files: files,
    _dirs: dirs,
    _prints: prints,
    _warns: warns,
    _errors: errors,
    _commandsRun: commandsRun,
    _players: playerList,
    _entities: entitiesList,
    _timers: timers,
    _cvars: cvars,
    _precachedModels: modelMap,
    _precachedSounds: soundMap,
    _precachedGeneric: genericMap,
    _lateBlocked: lateBlocked,
    _nextClientAssets: nextClientAssets,
    _setPlayerNextClient(playerOrId, spec = {}) {
      const p = typeof playerOrId === "number" ? mock.players.byId(playerOrId) : playerOrId;
      if (!p) return null;
      p.nextClient = normalizeNextClient(spec);
      return p.nextClient;
    },
    _emitNextClientReady(playerOrId, opts2 = {}) {
      const p = typeof playerOrId === "number" ? mock.players.byId(playerOrId) : playerOrId;
      if (!p) return null;
      p.nextClient = normalizeNextClient({ ...(p.nextClient || {}), ...opts2, active: opts2.active ?? true });
      const ev = {
        player: p,
        version: p.nextClient.version,
        verified: p.nextClient.verified,
        platform: p.nextClient.platform,
        hwid: p.nextClient.hwid,
      };
      mock.emit("nextclient_ready", ev);
      return ev;
    },
    _emitNextClientHwid(playerOrId, hwid) {
      const p = typeof playerOrId === "number" ? mock.players.byId(playerOrId) : playerOrId;
      if (!p) return null;
      const norm = String(hwid ?? "").trim().toLowerCase();
      p.nextClient = normalizeNextClient({ ...(p.nextClient || {}), active: true, verified: true, hwid: norm });
      const ev = { player: p, hwid: norm };
      mock.emit("nextclient_hwid", ev);
      return ev;
    },
    get _gameTime() {
      return gameTime;
    },
    set _gameTime(v) {
      gameTime = Number(v);
    },
    get _precacheOpen() {
      return precacheOpen;
    },
    set _precacheOpen(v) {
      precacheOpen = Boolean(v);
    },
    addVirtualFile(filePath, content) {
      const key = String(filePath);
      files.set(key, String(content));
      addDirEntry(key);
    },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(fn);
      return () => mock.off(event, fn);
    },
    off(event, fn) {
      const arr = listeners.get(event);
      if (!arr) return false;
      const idx = arr.indexOf(fn);
      if (idx >= 0) {
        arr.splice(idx, 1);
        return true;
      }
      return false;
    },
    emit(event, ...args) {
      for (const fn of (listeners.get(event) || []).slice()) {
        fn(...args);
      }
    },
    registerCommand(name, fn) {
      serverCmds.set(name, fn);
    },
    runServerCommand(name, args = []) {
      const fn = serverCmds.get(name);
      if (fn) fn(args);
    },
    setTimeout(fn, ms) {
      const delaySec = Math.max(0, Number(ms) || 0) / 1000;
      const id = nextTimerId++;
      timers.set(id, { id, fn, ms: Number(ms) || 0, dueAt: gameTime + delaySec, repeat: false });
      return id;
    },
    setInterval(fn, ms) {
      const intervalSec = Math.max(0.001, (Number(ms) || 1) / 1000);
      const id = nextTimerId++;
      timers.set(id, { id, fn, ms: Number(ms) || 1, dueAt: gameTime + intervalSec, repeat: true });
      return id;
    },
    clearTimer(id) {
      return timers.delete(id);
    },
    advanceTime(ms) {
      const target = gameTime + Math.max(0, Number(ms) || 0) / 1000;
      for (let guard = 0; guard < 10000; guard++) {
        let next = null;
        for (const t of timers.values()) {
          if (t.dueAt <= target + 1e-9 && (!next || t.dueAt < next.dueAt || (t.dueAt === next.dueAt && t.id < next.id))) {
            next = t;
          }
        }
        if (!next) break;
        gameTime = next.dueAt;
        if (next.repeat) {
          next.dueAt += Math.max(0.001, next.ms / 1000);
        } else {
          timers.delete(next.id);
        }
        next.fn();
      }
      gameTime = target;
    },
    server: {
      print(msg) { prints.push(String(msg ?? "")); },
      log(msg) { prints.push(String(msg ?? "")); },
      warn(msg) { warns.push(String(msg ?? "")); },
      error(msg) { errors.push(String(msg ?? "")); },
      command(cmd) { commandsRun.push(String(cmd ?? "")); },
      get gameTime() { return gameTime; },
      get mapName() { return mapName; },
      set mapName(v) { mapName = String(v); },
      get maxPlayers() { return maxPlayers; },
      get version() { return "mock-3.0"; },
      fileExists(p) { return files.has(String(p)); },
      readFile(p) { return files.has(String(p)) ? files.get(String(p)) : null; },
      writeFile(p, content) {
        mock.addVirtualFile(p, content);
        return true;
      },
      writeFileAtomic(p, content) {
        mock.addVirtualFile(p, content);
        return true;
      },
      writeFileAtomicAsync(p, content) {
        mock.addVirtualFile(p, content);
        return true;
      },
      flushFileWrites() {},
      deleteFile(p) { return files.delete(String(p)); },
      sha256(text) { return createHash("sha256").update(String(text ?? "")).digest("hex"); },
      randomHex(bytes = 16) {
        const n = Math.min(64, Math.max(1, Math.trunc(Number(bytes)) || 16));
        return randomBytes(n).toString("hex");
      },
      listDir(d) { return (dirs.get(String(d).replace(/\/+$/, "")) || []).slice(); },
      precacheModel(p) { return precacheInto(modelMap, p, "model"); },
      precacheSound(p) { return precacheInto(soundMap, p, "sound"); },
      precacheGeneric(p) { return precacheInto(genericMap, p, "generic"); },
      isPrecacheOpen() { return precacheOpen; },
      precacheStats() {
        return {
          open: precacheOpen,
          models: modelMap.size,
          sounds: soundMap.size,
          generic: genericMap.size,
          maxModels: 512,
          maxSounds: 512,
          maxGeneric: 512,
          lateBlocked: lateBlocked.length,
          engineModels: modelMap.size,
          engineSounds: soundMap.size,
          engineGeneric: genericMap.size,
          unprecacherEnabled: true,
          unprecacherRules: 0,
          blockedModels: 0,
          blockedSounds: 0,
          blockedGeneric: 0,
          replacedModels: 0,
          replacedSounds: 0,
          replacedGeneric: 0,
        };
      },
      reloadPrecacheRules() { return true; },
      stripperStats() {
        return {
          enabled: true,
          patched: false,
          mapName,
          filterRules: 0,
          modifyRules: 0,
          addRules: 0,
          filteredCount: 0,
          modifiedCount: 0,
          addedCount: 0,
        };
      },
      reloadStripperRules() { return true; },
      getCvarString(name) { return String(cvars.get(name) ?? ""); },
      getCvarFloat(name) { return Number(cvars.get(name) ?? 0) || 0; },
      getCvarInt(name) { return Math.trunc(Number(cvars.get(name) ?? 0) || 0); },
      setCvar(name, value) { cvars.set(name, String(value)); },
      setCvarFloat(name, value) { cvars.set(String(name), String(Number(value) || 0)); },
      setCvarString(name, value) { cvars.set(String(name), String(value ?? "")); },
      changeMap(nextMap) { mapName = String(nextMap); },
      endRound(status) { mock.emit("round_end", { status: Number(status ?? 0) }); },
      vmStats() {
        return {
          listeners: [...listeners.values()].reduce((s, a) => s + a.length, 0),
          timers: timers.size,
        };
      },
      registerNextClientAsset(origPath, nclPath, replace = false) {
        if (!isValidRelativeAssetPath(origPath) || !isValidRelativeAssetPath(nclPath)) return false;
        if (files.has(nclPath) && String(files.get(nclPath)).length === 0) return false;
        const idx = nextClientAssets.findIndex((a) => a.origPath === origPath && a.nclPath === nclPath);
        const rec = { origPath, nclPath, replace: Boolean(replace) };
        if (idx >= 0) nextClientAssets[idx] = rec;
        else nextClientAssets.push(rec);
        return true;
      },
      nextClientStats() {
        return {
          activeClients: playerList.filter((p) => p.connected && !p.bot && !p.hltv && p.nextClient?.active).length,
          sandboxCvarMsgId,
          hudSpriteMsgId,
          privateAssets: nextClientAssets.length,
        };
      },
    },
    players: {
      all() { return playerList.slice(); },
      alive() { return playerList.filter((p) => p.connected && p.alive); },
      byId(id) { return playerList.find((p) => p.id === id) || null; },
      byAuthId(authId) { return playerList.find((p) => p.authId === authId) || null; },
      count() { return playerList.filter((p) => p.connected).length; },
      chat(msg) {
        for (const p of playerList) {
          if (p.connected && !p.bot) p.chat(msg);
        }
      },
      dhud(msg, opts2) {
        for (const p of playerList) {
          if (p.connected && !p.bot) p.dhud(msg, opts2);
        }
      },
      hud(msg, opts2) {
        for (const p of playerList) {
          if (p.connected && !p.bot) p.hud(msg, opts2);
        }
      },
      centerPrint(msg) {
        for (const p of playerList) {
          if (p.connected && !p.bot) p.centerPrint(msg);
        }
      },
    },
    entities: {
      create(classname) {
        const ent = {
          id: nextEntityId++,
          classname: String(classname || "info_target"),
          targetname: "",
          model: "",
          origin: [0, 0, 0],
          body: 0,
          skin: 0,
          valid: true,
        };
        entitiesList.push(ent);
        return ent;
      },
      remove(entOrId) {
        const id = typeof entOrId === "number" ? entOrId : entOrId?.id;
        const idx = entitiesList.findIndex((e) => e.id === id);
        if (idx >= 0) {
          entitiesList[idx].valid = false;
          entitiesList.splice(idx, 1);
          return true;
        }
        return false;
      },
      findByClass(classname) {
        return entitiesList.filter((e) => e.classname === classname);
      },
      findInSphere() { return []; },
      traceLine() { return { fraction: 1.0, hit: null, endPos: [0, 0, 0] }; },
      isHullVacant() { return true; },
    },
    state: {
      get(k) { return stateMap.get(k); },
      set(k, v) { stateMap.set(k, v); },
      del(k) { return stateMap.delete(k); },
      has(k) { return stateMap.has(k); },
      clear() { stateMap.clear(); },
    },
    storage: {
      load(ns, k) {
        const nsMap = storageMap.get(ns);
        return nsMap && nsMap.has(k) ? nsMap.get(k) : null;
      },
      save(ns, k, v) {
        if (!storageMap.has(ns)) storageMap.set(ns, new Map());
        storageMap.get(ns).set(k, v);
        return true;
      },
      remove(ns, k) {
        const nsMap = storageMap.get(ns);
        return nsMap ? nsMap.delete(k) : false;
      },
      keys(ns) {
        const nsMap = storageMap.get(ns);
        return nsMap ? [...nsMap.keys()] : [];
      },
      // Native aliases (js_bindings.cpp): storage.get/set/del mirror load/save/remove.
      get(ns, k) { return this.load(ns, k); },
      set(ns, k, v) { return this.save(ns, k, v); },
      del(ns, k) { return this.remove(ns, k); },
    },
    // Native convenience alias (js_bindings.cpp): cvar.getFloat/getString/setFloat/setString.
    cvar: {
      getFloat(name) { return Number(cvars.get(String(name)) ?? 0) || 0; },
      getString(name) { return String(cvars.get(String(name)) ?? ""); },
      setFloat(name, value) { cvars.set(String(name), String(Number(value) || 0)); },
      setString(name, value) { cvars.set(String(name), String(value ?? "")); },
    },
    hud: { showSync() {}, clear() {} },
    sound: { play() {}, emit() {} },
    fx: { beamPoints() {}, explosion() {}, sprite() {}, particle() {} },
    vec: {
      // Native Vec3 values are {x, y, z} objects; legacy [x, y, z] arrays are
      // accepted for compatibility but normalized to objects.
      add(a, b) { const x = toVec3(a), y = toVec3(b); return { x: x.x + y.x, y: x.y + y.y, z: x.z + y.z }; },
      sub(a, b) { const x = toVec3(a), y = toVec3(b); return { x: x.x - y.x, y: x.y - y.y, z: x.z - y.z }; },
      scale(a, s) { const x = toVec3(a); return { x: x.x * s, y: x.y * s, z: x.z * s }; },
      length(a) { const x = toVec3(a); return Math.hypot(x.x, x.y, x.z); },
      distance(a, b) { const x = toVec3(a), y = toVec3(b); return Math.hypot(x.x - y.x, x.y - y.y, x.z - y.z); },
    },
    bsp: {
      getMapData() {
        return { mapName, entities: [], bosses: [], triggers: [], escapeZones: [] };
      },
    },
    perf: { stats() { return {}; }, begin() {}, end() {} },
    lasers: { clear() {}, spawn() { return 0; } },
    bossMotor: { register() {}, remove() {}, step() {} },
    bots: {
      backend() { return "unavailable"; },
      available() { return false; },
      version() { return ""; },
      list() { return []; },
      count() { return 0; },
      isBot() { return false; },
      add() { return false; },
      kick() { return false; },
      quota() { return 0; },
      setQuota() { return false; },
      setGoal() { return false; },
      setGoalNode() { return false; },
      setMovement() { return false; },
      setLookAt() { return false; },
      setCombatOverride() { return false; },
      getPathNode() { return -1; },
      setDifficulty() { return false; },
      setPersonality() { return false; },
      getState() { return null; },
      hasGraph() { return false; },
      nodeCount() { return 0; },
      findNearestNode() { return -1; },
      getNodeOrigin() { return null; },
      getNodeFlags() { return 0; },
      isNodeReachable() { return false; },
      getNodeDistance() { return -1; },
      setChatMode() { return false; },
      getChatMode() { return "invalid"; },
      sendChat() { return false; },
    },
    hide: { setHidden() {}, isHidden() { return false; } },
    semiclip: { setEnabled() {}, isEnabled() { return true; } },
    physics: { setSolid() {} },
    lighting: { setLightStyle() {} },
    worldUi: { createBar() { return 0; }, remove() {} },
    radar: { clear() {}, ping() {} },
    ezCompat: { isAvailable() { return false; }, forward() {} },
  };

  return mock;
}
