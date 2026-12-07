/**
 * In-memory deterministic mock of the embedded `"reze"` C++ bridge for
 * offline Node.js testing without HLDS.
 */

export const CsTeam = { Unassigned: 0, Terrorist: 1, CT: 2, Spectator: 3 };
export const ArmorType = { None: 0, Kevlar: 1, VestHelm: 2 };
export const GiveType = { Append: 0, Replace: 1, DropAndReplace: 2 };
export const WinStatus = { None: 0, CTs: 1, Terrorists: 2, Draw: 3 };
export const GrenadeSlot = { HE: 0, Flash: 1, Smoke: 2 };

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
    health: Number(opts.health ?? 100),
    maxHealth: Number(opts.maxHealth ?? 100),
    armor: Number(opts.armor ?? 0),
    armorType: Number(opts.armorType ?? ArmorType.None),
    gravity: Number(opts.gravity ?? 1.0),
    maxSpeed: Number(opts.maxSpeed ?? 250.0),
    origin: Array.isArray(opts.origin) ? opts.origin.slice(0, 3) : [0, 0, 0],
    velocity: Array.isArray(opts.velocity) ? opts.velocity.slice(0, 3) : [0, 0, 0],
    angles: Array.isArray(opts.angles) ? opts.angles.slice(0, 3) : [0, 0, 0],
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
    get isBot() {
      return this.bot;
    },
    chat(msg) {
      this.chatLog.push(String(msg ?? ""));
    },
    consolePrint(msg) {
      this.consoleLog.push(String(msg ?? ""));
    },
    dhud(msg, opts2) {
      this.hudLog.push({ kind: "dhud", msg: String(msg ?? ""), opts: opts2 || null });
    },
    hud(msg, opts2) {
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
      this.origin = [Number(pos[0] || 0), Number(pos[1] || 0), Number(pos[2] || 0)];
    },
    setVelocity(vel) {
      this.velocity = [Number(vel[0] || 0), Number(vel[1] || 0), Number(vel[2] || 0)];
    },
    applyKnockback(vel, opts2) {
      this.knockbacks.push({ vel: vel.slice(0, 3), opts: opts2 || null });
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
      changeMap(nextMap) { mapName = String(nextMap); },
      endRound(status) { mock.emit("round_end", { status: Number(status ?? 0) }); },
      vmStats() {
        return {
          listeners: [...listeners.values()].reduce((s, a) => s + a.length, 0),
          timers: timers.size,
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
    },
    hud: { showSync() {}, clear() {} },
    sound: { play() {}, emit() {} },
    fx: { beamPoints() {}, explosion() {}, sprite() {}, particle() {} },
    vec: {
      add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; },
      sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; },
      scale(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; },
      length(a) { return Math.hypot(a[0], a[1], a[2]); },
      distance(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); },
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
