import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as items from "../../addons/items.js";
import * as director from "../../modules/director.js";
import * as hud from "../../modules/hud.js";
import * as los from "../../modules/los.js";
import * as mapprofile from "../../modules/mapprofile.js";
import * as stagehud from "../../modules/stagehud.js";

export function runMapHudLosTests(runner) {
  const {
    record,
    runSync,
    assert,
    findAliveHumanBot,
    withAliveZombieBot,
  } = runner;

  // 8. Zero-Config Map Profiler (modules/mapprofile.js over the live BSP graph)
  // ==========================================================================

  const mpProfile = mapprofile.buildProfile();

  record(
    runSync("mapprofile.buildProfile returns valid profile on live map", () => {
      const p = mpProfile;
      assert(
        p && p.valid === true && p.schemaVersion === 1 && p.mapName === String(reze.server.mapName || "").toLowerCase(),
        `invalid profile: ${p ? `valid=${p.valid} schema=${p.schemaVersion} map=${p.mapName}` : "null"}`
      );
      return `map=${p.mapName} ents=${p.entityCount} bspV${p.bspVersion}`;
    })
  );

  record(
    runSync("mapprofile stages derived from BSP objectives", () => {
      const p = mpProfile;
      assert(p && Array.isArray(p.stages), "profile missing stages array");
      const objectives = reze.bsp.getMapData().objectives;
      assert(
        p.stages.length === objectives.length,
        `stages=${p.stages.length} but BSP objectives=${objectives.length}`
      );
      for (const s of p.stages) {
        assert(
          typeof s.order === "number" &&
            typeof s.targetname === "string" &&
            typeof s.label === "string" &&
            s.position &&
            Number.isFinite(s.position.x) &&
            Number.isFinite(s.position.y) &&
            Number.isFinite(s.position.z),
          `bad stage entry: ${JSON.stringify(s)}`
        );
      }
      return `stages=${p.stages.length} objectives=${objectives.length}`;
    })
  );

  record(
    runSync("mapprofile trigger rules cover stage targetnames", () => {
      const p = mpProfile;
      assert(p, "no profile available");
      const rules = mapprofile.toTriggerRules(p);
      const withTarget = p.stages.filter((s) => s.targetname).length;
      assert(rules.length === withTarget, `rules=${rules.length} but stages with targetname=${withTarget}`);
      for (const r of rules) {
        assert(
          r.source === "bsp" && typeof r.defendSeconds === "number" && Number.isFinite(r.defendSeconds),
          `bad trigger rule: ${JSON.stringify(r)}`
        );
      }
      return `rules=${rules.length} covered=${withTarget}`;
    })
  );

  record(
    runSync("mapprofile escape zones have valid boxes", () => {
      const p = mpProfile;
      assert(p, "no profile available");
      const zones = mapprofile.toEscapeZones(p);
      assert(Array.isArray(zones), "toEscapeZones did not return an array");
      for (const z of zones) {
        assert(
          z.mins &&
            z.maxs &&
            z.mins.x <= z.maxs.x &&
            z.mins.y <= z.maxs.y &&
            z.mins.z <= z.maxs.z,
          `invalid escape zone box: ${JSON.stringify(z)}`
        );
      }
      return `zones=${zones.length} all boxes valid`;
    })
  );

  record(
    runSync("mapprofile balance block sane", () => {
      const p = mpProfile;
      assert(p, "no profile available");
      const b = mapprofile.getBalance(p);
      assert(
        b && ["escape", "defend", "boss", "mixed", "unknown"].includes(b.winCondition),
        `bad balance block: ${JSON.stringify(b)}`
      );
      assert(b.stageCount === p.stages.length, `stageCount=${b.stageCount} != stages=${p.stages.length}`);
      assert(typeof b.difficultyScore === "number" && Number.isFinite(b.difficultyScore), "difficultyScore not a number");
      return `win=${b.winCondition} stages=${b.stageCount} difficulty=${b.difficultyScore}`;
    })
  );

  record(
    runSync("mapprofile persists to storage", () => {
      const p = mpProfile;
      assert(p, "no profile available");
      const prof = mapprofile.profileCurrentMap(true);
      assert(prof && prof.mapName === p.mapName, "profileCurrentMap(true) returned a different/null profile");
      const saved = reze.storage.load("maps", p.mapName);
      assert(
        saved && saved.mapName === p.mapName && saved.schemaVersion === 1,
        `storage persist mismatch: ${saved ? `map=${saved.mapName} schema=${saved.schemaVersion}` : "null"}`
      );
      return `persisted maps/${p.mapName} schema=1`;
    })
  );

  record(
    runSync("mapprofile cached in reze.state", () => {
      const p = mpProfile;
      assert(p, "no profile available");
      const st = reze.state.get("mapprofile");
      assert(st && st.mapName === p.mapName, `state.mapprofile mismatch: ${st ? st.mapName : "null"}`);
      return `state.mapprofile=${st.mapName}`;
    })
  );

  record(
    runSync("mapprofile.isEnabled respects config", () => {
      const expected = Boolean(cfg.get("map_profiler.enabled", true));
      assert(mapprofile.isEnabled() === expected, `isEnabled=${mapprofile.isEnabled()} but config=${expected}`);
      return `enabled=${expected}`;
    })
  );

  record(
    runSync("mapprofile spawns parsed", () => {
      const p = mpProfile;
      assert(p && p.spawns && p.spawns.count >= 1 && Array.isArray(p.spawns.human), `bad spawns block: ${JSON.stringify(p && p.spawns)}`);
      return `spawns=${p.spawns.count} human=${p.spawns.human.length} zombie=${p.spawns.zombie.length}`;
    })
  );

  // ==========================================================================
  // 8b. Stage-Flow HUD (modules/stagehud.js)
  // ==========================================================================

  record(
    runSync("stagehud.formatProgressBar partial", () => {
      const b = stagehud.formatProgressBar(30, 60, 16);
      assert(b.startsWith("["), `expected leading '[', got '${b}'`);
      assert(b.endsWith("] 30s"), `expected trailing '] 30s', got '${b}'`);
      const inner = b.slice(1, b.indexOf("]"));
      const hashes = inner.split("#").length - 1;
      const dashes = inner.split("-").length - 1;
      assert(hashes === 8, `expected 8 '#' inside brackets, got ${hashes} in '${b}'`);
      assert(dashes === 8, `expected 8 '-' inside brackets, got ${dashes} in '${b}'`);
      return b;
    })
  );

  record(
    runSync("stagehud.formatProgressBar edges", () => {
      const b0 = stagehud.formatProgressBar(0, 60, 16);
      assert(b0.split("#").length - 1 === 0, `expected 0 '#', got '${b0}'`);
      assert(b0.endsWith("] 0s"), `expected trailing '] 0s', got '${b0}'`);

      const bFull = stagehud.formatProgressBar(60, 60, 16);
      assert(bFull.split("#").length - 1 === 16, `expected 16 '#', got '${bFull}'`);

      const bNoTotal = stagehud.formatProgressBar(10, 0, 16);
      const innerNoTotal = bNoTotal.slice(1, bNoTotal.indexOf("]"));
      assert(innerNoTotal.length === 16 && /^-+$/.test(innerNoTotal), `expected all '-', got '${bNoTotal}'`);
      // total <= 0 -> seconds clamp to 0 per the pinned stagehud contract
      assert(bNoTotal.endsWith("] 0s"), `expected trailing '] 0s', got '${bNoTotal}'`);

      const bClamp = stagehud.formatProgressBar(5, 10, 4);
      const innerClamp = bClamp.slice(1, bClamp.indexOf("]"));
      assert(innerClamp.length === 4, `expected width clamped to 4 chars between brackets, got '${bClamp}'`);

      return `zero='${b0}' full='${bFull}' noTotal='${bNoTotal}' clamp='${bClamp}'`;
    })
  );

  record(
    runSync("stagehud.formatStageLine", () => {
      const l1 = stagehud.formatStageLine(2, 6, "HELIPAD");
      const l2 = stagehud.formatStageLine(2, 0, "");
      const l3 = stagehud.formatStageLine(3, 6, "");
      assert(l1 === "STAGE 2/6 - HELIPAD", `expected 'STAGE 2/6 - HELIPAD', got '${l1}'`);
      assert(l2 === "STAGE 2", `expected 'STAGE 2', got '${l2}'`);
      assert(l3 === "STAGE 3/6", `expected 'STAGE 3/6', got '${l3}'`);
      return `'${l1}' | '${l2}' | '${l3}'`;
    })
  );

  record(
    runSync("stagehud.formatNextStage from profile", () => {
      const synth = {
        stages: [
          { order: 1, label: "A", targetname: "a" },
          { order: 2, label: "B", targetname: "b" },
          { order: 3, label: "C", targetname: "c" },
        ],
      };
      const n1 = stagehud.formatNextStage(synth, 1);
      const n3 = stagehud.formatNextStage(synth, 3);
      const nNull = stagehud.formatNextStage(null, 1);
      assert(n1 === "NEXT: B", `expected 'NEXT: B', got '${n1}'`);
      assert(n3 === "", `expected '' at last stage, got '${n3}'`);
      assert(nNull === "", `expected '' on null profile, got '${nNull}'`);
      return `next(1)='${n1}' next(3)='${n3}' next(null)='${nNull}'`;
    })
  );

  record(
    runSync("stagehud.isEnabled respects config", () => {
      const expected = Boolean(cfg.get("stage_hud.enabled", true));
      assert(stagehud.isEnabled() === expected, `isEnabled=${stagehud.isEnabled()} but config=${expected}`);
      return `enabled=${expected}`;
    })
  );

  record(
    runSync("stagehud.getStageHudState shape", () => {
      const st = stagehud.getStageHudState();
      assert(st && typeof st === "object", "getStageHudState did not return an object");
      assert(typeof st.enabled === "boolean", `enabled is ${typeof st.enabled}, expected boolean`);
      assert(typeof st.stage === "number", `stage is ${typeof st.stage}, expected number`);
      assert(typeof st.total === "number", `total is ${typeof st.total}, expected number`);
      assert("defendActive" in st, "missing 'defendActive' key");
      assert("nextLabel" in st, "missing 'nextLabel' key");
      // Stage flow is opt-in: total comes from owner-configured map JSON stages,
      // NOT from the BSP profile (de_dust2 has no map JSON -> total must be 0)
      const expectedTotal = director.getStageFlow().total;
      assert(st.total === expectedTotal, `total=${st.total} but director stage flow total=${expectedTotal}`);
      return `enabled=${st.enabled} stage=${st.stage} total=${st.total} defendActive=${st.defendActive} nextLabel='${st.nextLabel}'`;
    })
  );

  record(
    runSync("stagehud stages are opt-in - profile never assigns stages", () => {
      const p = mpProfile;
      assert(p, "no profile available");
      const rules = mapprofile.toTriggerRules(p);
      assert(rules.length > 0, "no profile trigger rules on live map");
      assert(
        rules.every((r) => r.stage === 0),
        "BSP profile rules must never carry a stage number (stage flow is owner-defined)"
      );
      // de_dust2 ships no maps/de_dust2.json -> no configured stages -> hidden HUD
      const flow = director.getStageFlow();
      assert(flow.total === 0 && flow.stages.length === 0, `expected empty stage flow on de_dust2, got total=${flow.total}`);
      assert(stagehud.getStageHudState().nextLabel === "", "nextLabel must be empty without configured stages");
      return `profileRules=${rules.length} all stage=0, flow.total=0`;
    })
  );

  record(
    runSync("stagehud stage_changed carries totalStages", () => {
      director.setStage(2, "SELFTEST");
      const st = stagehud.getStageHudState();
      assert(st.stage === 2, `expected stage 2 after setStage(2, 'SELFTEST'), got ${st.stage}`);
      director.setStage(1, "Stage 1");
      assert(stagehud.getStageHudState().stage === 1, "failed to restore stage 1");
      return "stage 1 -> 2 -> 1 ok";
    })
  );

  // ==========================================================================
  // 8c. Software LOS (modules/los.js) + ESP Stalker skill (addons/items.js)
  // ==========================================================================

  record(
    runSync("los.isEnabled respects config", () => {
      const expected = Boolean(cfg.get("los.enabled", true));
      assert(los.isEnabled() === expected, `isEnabled=${los.isEnabled()} but config=${expected}`);
      return `enabled=${expected}`;
    })
  );

  record(
    runSync("los.eyeOf returns origin plus viewOfs", () => {
      const p = findAliveHumanBot();
      assert(p !== null, "no alive human bot for eyeOf test");
      const e = los.eyeOf(p);
      assert(e && typeof e === "object", "eyeOf(player) returned null");
      assert(Math.abs(e.x - (p.origin.x + p.viewOfs.x)) < 1e-6, `x mismatch: ${e.x} vs ${p.origin.x + p.viewOfs.x}`);
      assert(Math.abs(e.y - (p.origin.y + p.viewOfs.y)) < 1e-6, `y mismatch: ${e.y} vs ${p.origin.y + p.viewOfs.y}`);
      assert(Math.abs(e.z - (p.origin.z + p.viewOfs.z)) < 1e-6, `z mismatch: ${e.z} vs ${p.origin.z + p.viewOfs.z}`);
      const eById = los.eyeOf(p.id);
      assert(
        eById && Math.abs(eById.x - e.x) < 1e-6 && Math.abs(eById.y - e.y) < 1e-6 && Math.abs(eById.z - e.z) < 1e-6,
        "eyeOf(id) does not equal eyeOf(player)"
      );
      return `eye=(${e.x.toFixed(1)}, ${e.y.toFixed(1)}, ${e.z.toFixed(1)}) id-roundtrip ok`;
    })
  );

  record(
    runSync("los.hasLOS self-clear and far-clear", () => {
      const p = findAliveHumanBot();
      assert(p !== null, "no alive human bot for hasLOS test");
      const eye = los.eyeOf(p);
      assert(eye !== null, "eyeOf returned null");
      assert(los.hasLOS(eye, eye) === true, "zero-length segment not clear");
      const far = { x: eye.x, y: eye.y, z: eye.z + 10000 };
      assert(los.hasLOS(eye, far, { maxDist: 500 }) === true, "segment beyond maxDist not treated as clear");
      return "self=clear far(>maxDist)=clear";
    })
  );

  record(
    runSync("los.losInfo shape", () => {
      const p = findAliveHumanBot();
      assert(p !== null, "no alive human bot for losInfo test");
      const eye = los.eyeOf(p);
      assert(eye !== null, "eyeOf returned null");
      const info = los.losInfo(eye, { x: eye.x + 500, y: eye.y, z: eye.z });
      assert(info && typeof info === "object", "losInfo did not return an object");
      assert(typeof info.blocked === "boolean", `blocked is ${typeof info.blocked}, expected boolean`);
      assert(info.dist > 499 && info.dist < 501, `dist=${info.dist} outside (499, 501)`);
      assert(info.samples >= 2, `samples=${info.samples} < 2`);
      assert(
        info.blockedAt === null ||
          (typeof info.blockedAt.x === "number" && typeof info.blockedAt.y === "number" && typeof info.blockedAt.z === "number"),
        "blockedAt must be null or a Vec3"
      );
      return `blocked=${info.blocked} dist=${info.dist.toFixed(1)} samples=${info.samples}`;
    })
  );

  record(
    runSync("los.hasLOS detects world block", () => {
      const p = findAliveHumanBot();
      assert(p !== null, "no alive human bot for world-block test");
      const eye = los.eyeOf(p);
      assert(eye !== null, "eyeOf returned null");
      // Straight down through the floor: force the walk past the configured
      // max_dist so the sampler actually engages (dist 5000 > default 4096).
      const info = los.losInfo(eye, { x: eye.x, y: eye.y, z: eye.z - 5000 }, { maxDist: 10000 });
      assert(info && typeof info === "object", "losInfo did not return an object");
      assert(info.samples > 1, `sampler did not walk (samples=${info.samples})`);
      assert(info.blocked === true, `expected downward trace through floor to be blocked, got blocked=${info.blocked}`);
      assert(
        info.blockedAt !== null &&
          typeof info.blockedAt.x === "number" &&
          typeof info.blockedAt.z === "number",
        "blockedAt missing on blocked downward trace"
      );
      return `samples=${info.samples} blocked=${info.blocked}`;
    })
  );

  record(
    runSync("drop key skill selection - human gets none", () => {
      const hb = findAliveHumanBot();
      assert(hb !== null, "no alive human bot");
      const got = items.pickDropSkill(hb.id);
      assert(got === null, `pickDropSkill(human)=${got}, expected null (humans drop normally)`);
      return "human=null";
    })
  );

  record(
    runSync("drop key skill selection - zombie gets none when no skills registered", () =>
      withAliveZombieBot((zb) => {
        const got = items.pickDropSkill(zb.id);
        assert(got === null, `pickDropSkill(zombie)=${got}, expected null when no skills registered`);
        return `picked=${got}`;
      })
    )
  );

  // ==========================================================================
  // 8d. Centralized Hybrid HUD & 3D Boss UI (modules/hud.js + reze.worldUi)
  // ==========================================================================

  record(
    runSync("hud presets & speedometer default off", () => {
      const hb = findAliveHumanBot();
      assert(hb !== null, "no alive human bot");
      const initial = hud.getPlayerHudPrefs(hb.id);
      assert(initial.preset === "standard", `expected standard preset, got ${initial.preset}`);
      assert(initial.speed === false, `expected speedometer OFF by default, got ${initial.speed}`);
      assert(hud.isHudEnabled(hb.id) === true, "expected HUD enabled on standard");
      assert(reze.worldUi.isPlayerEnabled(hb.id) === true, "expected worldUi enabled on standard");

      hud.setHudPreset(hb.id, "minimal", false);
      assert(hud.getHudPreset(hb.id) === "minimal", "failed to switch to minimal");
      assert(hud.isHudEnabled(hb.id) === true, "minimal should keep HUD enabled");

      hud.setHudPreset(hb.id, "off", false);
      assert(hud.isHudEnabled(hb.id) === false, "off preset must disable HUD");
      assert(reze.worldUi.isPlayerEnabled(hb.id) === false, "off preset must disable worldUi");

      hud.setHudPreset(hb.id, "standard", false);
      assert(hud.isHudEnabled(hb.id) === true, "restore standard failed");
      assert(reze.worldUi.isPlayerEnabled(hb.id) === true, "restore worldUi failed");
      return "standard -> minimal -> off -> standard ok";
    })
  );

  record(
    runSync("hud strict 2-lane zero-overlap banners & toast", () => {
      const hb = findAliveHumanBot();
      assert(hb !== null, "no alive human bot");
      const prevSim = reze.state.get("reze.stress.simulateHumanBots");
      reze.state.set("reze.stress.simulateHumanBots", true);
      try {
        hud.setHudPreset(hb.id, "standard", false);
        const e1 = hud.showBanner(hb.id, "EVENT A", {
          priority: hud.BannerPriority.ROUND,
          holdTime: 2.0,
        });
        assert(e1 === 1, `expected eventLane shown=1, got ${e1}`);
        const e2 = hud.showBanner(hb.id, "EVENT B", {
          priority: hud.BannerPriority.OBJECTIVE,
          holdTime: 2.0,
        });
        assert(e2 === 0, `expected eventLane busy lock (0), got ${e2}`);
        const s1 = hud.showBanner(hb.id, "SURVIVAL TELEGRAPH", {
          priority: hud.BannerPriority.SURVIVAL,
          holdTime: 2.0,
        });
        assert(s1 === 1, `expected independent survivalLane shown=1, got ${s1}`);
        const s2 = hud.showBanner(hb.id, "SURVIVAL SECOND", {
          priority: hud.BannerPriority.SURVIVAL,
          holdTime: 0.5,
        });
        assert(s2 === 0, `expected survivalLane busy lock (0), got ${s2}`);
        const tCount = hud.showToast(hb.id, "LEVEL UP TOAST", 0.5);
        assert(tCount === 1, `expected toast count=1, got ${tCount}`);
        return "2-lane zero-overlap & toast ok";
      } finally {
        if (prevSim === undefined) reze.state.del("reze.stress.simulateHumanBots");
        else reze.state.set("reze.stress.simulateHumanBots", prevSim);
      }
    })
  );

  record(
    runSync("worldUi native API precache, boss bar & damage pool", () => {
      const hb = findAliveHumanBot();
      assert(hb !== null, "no alive human bot");
      const ok = reze.worldUi.precache();
      const st = reze.worldUi.stats();
      assert(ok === true && st.spritesReady === true, `worldUi sprites not ready: ${JSON.stringify(st)}`);
      const target = reze.entities.create("info_target");
      assert(target && target.valid, "failed to create test info_target");
      try {
        const setOk = reze.worldUi.setBossBar(target.id, hb.origin, 0.5, 96, 0.45);
        assert(setOk === true, "setBossBar returned false");
        const midStats = reze.worldUi.stats();
        assert(midStats.activeBars >= 1, `expected activeBars>=1, got ${midStats.activeBars}`);
        reze.worldUi.recordBossDamage(target.id, hb.origin, 420, true);
        reze.worldUi.removeBossBar(target.id);
        reze.worldUi.clear();
        reze.worldUi.precache();
        return `hp=${st.hpSpriteReady} dmg=${st.dmgSpriteReady} barOk=${setOk}`;
      } finally {
        if (target && target.valid) target.remove();
      }
    })
  );

}
