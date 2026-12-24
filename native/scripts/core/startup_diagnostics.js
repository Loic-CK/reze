/**
 * ReZE Native — Startup Diagnostics & Console Inspection Helpers
 * (`core/startup_diagnostics.js`)
 *
 * Extracted from `main.js` so the entrypoint focuses on runtime mode
 * detection, lifecycle manifest wiring, and hot-reload coordination.
 */
import * as reze from "reze";
import { fmtVec3, tokenizeArgs } from "./utils.js";
import * as cfg from "./config.js";
import { CONFIG_DIRS, DOMAINS, SAFE_LOCAL_CUSTOM_RE } from "./config.js";

const DEFAULT_BSP_CLASSES = new Set([
  "func_button",
  "trigger_once",
  "trigger_multiple",
  "func_breakable",
  "game_text",
  "multi_manager",
]);

const USERS_INI_PATHS = [
  "addons/amxmodx/configs/users.ini",
  "addons/reze/configs/users.ini",
];

/**
 * List sorted `*.local.json` config overlays currently present across all
 * canonical config directories.
 */
export function collectActiveLocalOverlays(mapName, defaultLang) {
  if (typeof reze.server?.fileExists !== "function") return [];
  const active = new Set();
  const check = (relPath, label) => {
    if (reze.server.fileExists(relPath)) active.add(label);
  };
  const mapKey = String(mapName || "").trim().toLowerCase();
  const langKey = String(defaultLang || "").trim().toLowerCase();

  for (const dir of CONFIG_DIRS) {
    check(`${dir}/core.local.json`, "core.local.json");
    for (const domain of DOMAINS) {
      check(`${dir}/${domain}.local.json`, `${domain}.local.json`);
    }
    if (typeof reze.server?.listDir === "function") {
      for (const fileName of reze.server.listDir(`${dir}/custom`) || []) {
        if (typeof fileName === "string" && SAFE_LOCAL_CUSTOM_RE.test(fileName)) {
          active.add(`custom/${fileName}`);
        }
      }
    }
    if (mapKey) {
      check(`${dir}/maps/${mapKey}.local.json`, `maps/${mapKey}.local.json`);
    }
    if (langKey) {
      check(`${dir}/lang/${langKey}.local.json`, `lang/${langKey}.local.json`);
    }
  }
  return [...active].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Count unique configured admin identities across JSON config and `users.ini`.
 */
export function countConfiguredAdmins() {
  const identities = new Set();
  const list = cfg.get("admin.steamids", cfg.get("admin.admins", []));
  if (Array.isArray(list)) {
    for (const entry of list) {
      const id = String(entry || "").trim().toUpperCase();
      if (id) identities.add(`steam:${id}`);
    }
  }

  const allowNameNoPassword = cfg.get("admin.allow_name_no_password", false) === true;
  if (typeof reze.server?.fileExists === "function" && typeof reze.server?.readFile === "function") {
    for (const relPath of USERS_INI_PATHS) {
      if (!reze.server.fileExists(relPath)) continue;
      const raw = reze.server.readFile(relPath);
      if (!raw) continue;
      for (const rawLine of String(raw).split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith(";") || line.startsWith("//") || line.startsWith("#")) {
          continue;
        }
        const fields = tokenizeArgs(line);
        if (fields.length < 3) continue;
        const identity = String(fields[0] || "").trim();
        const accessFlags = String(fields[2] || "").trim().toLowerCase();
        const connFlags = String(fields[3] || "").trim().toLowerCase();
        if (!identity || !accessFlags || accessFlags === "z") continue;

        if (connFlags.includes("c") || /^STEAM_|^VALVE_|^BOT$/i.test(identity)) {
          identities.add(`steam:${identity.toUpperCase()}`);
        } else if (connFlags.includes("d") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(identity)) {
          identities.add(`ip:${identity.toLowerCase()}`);
        } else if (!connFlags.includes("e") || allowNameNoPassword) {
          identities.add(`name:${identity.toLowerCase()}`);
        }
      }
    }
  }
  return identities.size;
}

/**
 * Return the clamped effective bot target total (`0..32`, default `15`).
 */
export function getEffectiveBotsTarget() {
  const raw = Number(cfg.get("bots.target_total", 15));
  if (!Number.isFinite(raw)) return 15;
  return Math.trunc(Math.max(0, Math.min(32, raw)));
}

/**
 * Build startup banner and console diagnostic handlers bound to the active
 * runtime mode and lifecycle registry.
 */
export function createStartupDiagnostics({
  runtimeMode,
  modeLabel,
  stackLifecycle,
  i18n,
  mapprofile,
}) {
  function logStartupSummary(reason) {
    const mapName = reze.server.mapName || "(none)";
    const api = reze.server.apiVersions;
    const bspData = reze.bsp.getMapData();
    const bootCount = reze.state.get("reze.bootCount") ?? 1;
    const reloadCount = reze.state.get("reze.reloadCount") ?? 0;

    reze.server.print(
      `[ReZE-JS] ========================================================\n` +
        `[ReZE-JS] ReZE Native (${reze.server.version}) — ${reason}\n` +
        `[ReZE-JS] Mode: ${modeLabel}\n` +
        `[ReZE-JS] APIs: ReHLDS ${api.rehldsMajor}.${api.rehldsMinor} | ReGameDLL ${api.regameMajor}.${api.regameMinor}\n` +
        `[ReZE-JS] Map: ${mapName} | Boots: ${bootCount} | Reloads: ${reloadCount}\n` +
        `[ReZE-JS] BSP v${bspData.bspVersion}: valid=${bspData.valid}, ` +
        `entities=${bspData.entities.length}, objectives=${bspData.objectives.length} ` +
        `(${bspData.parseTimeMs.toFixed(2)} ms)\n` +
        `[ReZE-JS] ========================================================`
    );

    // Profile and effective-config summary are standalone-only: coexistence mode
    // never loads the ReZE config/i18n/admin/BSP profiling stack.
    if (runtimeMode.standalone) {
      const lang = i18n.getDefaultLang();
      const adminCount = countConfiguredAdmins();
      const botsTarget = getEffectiveBotsTarget();
      const overlays = collectActiveLocalOverlays(
        mapName === "(none)" ? "" : mapName,
        lang
      );
      reze.server.print(
        `[ReZE] Config: lang=${lang} admins=${adminCount} bots_target=${botsTarget} overlays=${overlays.length > 0 ? overlays.join(",") : "none"}`
      );

      const prof = mapprofile.ensureProfile();
      if (prof && prof.valid) {
        const balance = prof.balance || mapprofile.getBalance(prof) || {};
        reze.server.print(
          `[ReZE-JS] Profile: win=${balance.winCondition ?? "unknown"} ` +
            `stages=${(prof.stages || []).length} escape=${balance.escapeCount ?? 0} ` +
            `defend=${balance.totalDefendSeconds ?? 0}s spawns=${prof.spawns ? prof.spawns.count : 0} ` +
            `difficulty=${balance.difficultyScore ?? 0}`
        );
      }
    }
  }

  function handleLifecycleStatus() {
    const snapshot = stackLifecycle.diagnostics();
    reze.server.print("=============== ReZE JS Lifecycle ===============");
    reze.server.print(`Order: ${snapshot.initializationOrder.join(" -> ") || "(none)"}`);
    for (const module of snapshot.modules) {
      const state = module.initialized ? "ready" : "inactive";
      const deps = module.dependencies.join(",") || "-";
      const restore = module.restored ? " restored" : "";
      const error = module.error ? ` error=${module.error}` : "";
      reze.server.print(`${module.id}: ${state}${restore} deps=${deps}${error}`);
    }
    reze.server.print("=================================================");
  }

  function handleNativeStatus() {
    const api = reze.server.apiVersions;
    const bspData = reze.bsp.getMapData();
    const allPlayers = reze.players.all();
    const alivePlayers = reze.players.alive();
    const perfSnap = reze.perf.snapshot();

    const bootCount = reze.state.get("reze.bootCount") ?? 1;
    const reloadCount = reze.state.get("reze.reloadCount") ?? 0;
    const semiMode = reze.semiclip.getMode();

    let hiddenUsers = 0;
    for (const p of allPlayers) {
      const hm = reze.hide.getMode(p.id);
      if (hm && hm.mode !== "off") {
        hiddenUsers += 1;
      }
    }

    reze.server.print("================ ReZE Native Status ================");
    reze.server.print(
      `Engine       : ${reze.server.version} | ReHLDS ${api.rehldsMajor}.${api.rehldsMinor} | ReGameDLL ${api.regameMajor}.${api.regameMinor}`
    );
    reze.server.print(`Mode         : ${modeLabel}`);
    reze.server.print(
      `Map          : ${reze.server.mapName} | GameTime: ${reze.server.gameTime.toFixed(1)}s | MaxPlayers: ${reze.server.maxPlayers}`
    );
    reze.server.print(
      `VM Lifecycle : Boots=${bootCount} | Reloads=${reloadCount} | Semiclip=${semiMode} | FastBhop=${reze.physics.isFastBhop()}`
    );
    reze.server.print(
      `BSP Graph    : valid=${bspData.valid} (v${bspData.bspVersion}, ${bspData.parseTimeMs.toFixed(2)} ms) | Entities=${bspData.entities.length} | Objectives=${bspData.objectives.length}`
    );
    reze.server.print(
      `Players      : Connected=${allPlayers.length} | Alive=${alivePlayers.length} | Active /hide=${hiddenUsers}`
    );

    const perfKeys = Object.keys(perfSnap);
    if (perfKeys.length > 0) {
      reze.server.print("---- Native Profiler Snapshot ----");
      for (const key of perfKeys) {
        const m = perfSnap[key];
        reze.server.print(
          `  ${key.padEnd(28)} calls=${String(m.calls).padEnd(6)} avg=${m.avgMs.toFixed(3)}ms  max=${m.maxMs.toFixed(3)}ms`
        );
      }
    }

    if (allPlayers.length > 0) {
      reze.server.print(`---- Connected Players (${allPlayers.length}) ----`);
      for (const p of allPlayers) {
        const hm = reze.hide.getMode(p.id);
        const hideStr =
          hm.mode === "distance" ? `distance(${Math.round(hm.radius)}u)` : hm.mode;
        reze.server.print(
          `  #${String(p.id).padEnd(2)} ${p.name.padEnd(20)} team=${p.team} alive=${p.alive ? 1 : 0} bot=${p.bot ? 1 : 0} hp=${Math.round(p.health)} hide=${hideStr} pos=(${fmtVec3(p.origin)})`
        );
      }
    }

    reze.server.print("=======================================================");
  }

  function handleBspDump(args) {
    const filter = (args && args.length > 0 ? String(args[0]).trim().toLowerCase() : "");
    const bspData = reze.bsp.getMapData();

    if (!bspData || !bspData.valid) {
      reze.server.print(
        `[ReZE-BSP] No valid BSP data loaded for map '${reze.server.mapName}' (path='${bspData ? bspData.bspPath : ""}').`
      );
      return;
    }

    reze.server.print(
      `=== ReZE BSP v${bspData.bspVersion} Entity Dump: ${bspData.mapName} (filter='${filter || "ZE defaults"}', parse=${bspData.parseTimeMs.toFixed(2)} ms) ===`
    );

    let matched = 0;
    for (const ent of bspData.entities) {
      const cls = (ent.classname || "").toLowerCase();
      const tn = (ent.targetname || "").toLowerCase();
      const tgt = (ent.target || "").toLowerCase();
      const msg = (ent.message || "").toLowerCase();

      if (filter) {
        const match =
          cls.includes(filter) ||
          tn.includes(filter) ||
          tgt.includes(filter) ||
          msg.includes(filter);
        if (!match) continue;
      } else if (!DEFAULT_BSP_CLASSES.has(cls)) {
        continue;
      }

      const pos = ent.hasBrushBounds ? ent.centroid : ent.origin;
      let extra = "";
      if (ent.message) {
        extra += ` msg="${ent.message}"`;
      }
      if (ent.health > 0) {
        extra += ` hp=${Math.round(ent.health)}`;
      }
      if (ent.outputs && ent.outputs.length > 0) {
        const chains = ent.outputs
          .slice(0, 6)
          .map((o) => `${o.target}@${o.delaySec}s`)
          .join(", ");
        extra += ` outputs=[${chains}${ent.outputs.length > 6 ? ", ..." : ""}]`;
      }

      reze.server.print(
        `  [${String(ent.bspIndex).padStart(3)}] ${ent.classname.padEnd(18)} tn=${(ent.targetname || "-").padEnd(20)} tgt=${(ent.target || "-").padEnd(18)} pos=(${fmtVec3(pos)})${extra}`
      );
      matched += 1;
    }

    reze.server.print(`--- Matched Entities: ${matched} / ${bspData.entities.length} total ---`);

    if (bspData.objectives && bspData.objectives.length > 0) {
      reze.server.print(`--- Auto-Detected ZE Objectives (${bspData.objectives.length}) ---`);
      for (const obj of bspData.objectives) {
        const flags = [];
        if (obj.defendSeconds > 0) flags.push(`defend=${obj.defendSeconds}s`);
        if (obj.isEscape) flags.push("ESCAPE");
        reze.server.print(
          `  #${obj.order} [${obj.classname}] tn=${obj.targetname || "-"} label="${obj.label}" pos=(${fmtVec3(obj.position)})${flags.length ? " (" + flags.join(", ") + ")" : ""}`
        );
      }
    }
  }

  function handleMapProfile(args) {
    const argList = Array.isArray(args) ? args : [];
    const force = argList.some((a) => a === "rebuild");
    const prof = mapprofile.profileCurrentMap(force);

    if (!prof) {
      reze.server.print(
        "[ReZE-JS] Map profile: <unavailable — BSP invalid or profiler disabled>"
      );
      return;
    }

    const balance = prof.balance || mapprofile.getBalance(prof) || {};
    const spawns = prof.spawns || { human: [], zombie: [], count: 0 };
    const bosses = (prof.breakables || []).filter((b) => b.isBossCandidate);

    reze.server.print(
      `=== ReZE Map Profile: ${prof.mapName} (BSP v${prof.bspVersion}, valid=${prof.valid}, ` +
        `${prof.entityCount} entities, parse=${prof.parseTimeMs.toFixed(2)} ms) ===`
    );
    reze.server.print(
      `Win          : ${balance.winCondition ?? "unknown"} | Difficulty: ${balance.difficultyScore ?? 0} | ` +
        `Map diameter: ${Math.round(balance.mapDiameter ?? 0)}u | Total breakable HP: ${balance.totalBreakableHp ?? 0}`
    );
    reze.server.print(
      `Spawns       : human=${spawns.human.length} zombie=${spawns.zombie.length} total=${spawns.count}`
    );
    reze.server.print(
      `Teleports    : ${(prof.teleports || []).length} | Breakables: ${(prof.breakables || []).length} ` +
        `(${bosses.length} boss candidates) | Escape zones: ${(prof.escapeZones || []).length}`
    );

    const stages = prof.stages || [];
    if (stages.length > 0) {
      reze.server.print(`--- Stages (${stages.length}) ---`);
      for (const s of stages) {
        const flags = [];
        if (s.defendSeconds > 0) flags.push(`defend=${s.defendSeconds}s`);
        if (s.isEscape) flags.push("ESCAPE");
        reze.server.print(
          `  #${s.order} [${s.classname}] tn=${s.targetname || "-"} label="${s.label}" ` +
            `pos=(${fmtVec3(s.position)})${flags.length ? " (" + flags.join(", ") + ")" : ""}`
        );
      }
    }

    if (bosses.length > 0) {
      reze.server.print(`--- Boss Candidates (${bosses.length}) ---`);
      for (const b of bosses) {
        reze.server.print(
          `  [${b.bspIndex}] tn=${b.targetname || "-"} hp=${Math.round(b.health)} pos=(${fmtVec3(b.centroid)})`
        );
      }
    }

    if (argList.some((a) => a === "json")) {
      reze.server.print(JSON.stringify(prof, null, 2));
    }
  }

  return {
    logStartupSummary,
    handleLifecycleStatus,
    handleNativeStatus,
    handleBspDump,
    handleMapProfile,
  };
}
