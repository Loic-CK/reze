import * as reze from "reze";
import * as cfg from "../../core/config.js";
import * as core from "../../core/engine.js";
import * as classes from "../../modules/classes.js";
import * as econ from "../../modules/economy.js";
import * as profiles from "../../modules/profiles.js";
import * as rpg from "../../addons/rpg.js";
import * as mapvote from "../../addons/mapvote.js";
import * as weapons from "../../addons/weapons.js";

export function runRpgMenuTests(runner) {
  const { record, runSync, assert, num2, findAliveHumanBot } = runner;

  record(
    runSync("rpg_poe_tree_feats_modifiers_and_respec", () => {
      // --- tree graph integrity (config or embedded fallback) ---
      const humanTree = rpg.getTree("human");
      const zombieTree = rpg.getTree("zombie");
      assert(humanTree && Array.isArray(humanTree.nodes) && humanTree.nodes.length >= 50, `human tree nodes=${humanTree && humanTree.nodes ? humanTree.nodes.length : 0}`);
      assert(zombieTree && Array.isArray(zombieTree.nodes) && zombieTree.nodes.length >= 50, `zombie tree nodes=${zombieTree && zombieTree.nodes ? zombieTree.nodes.length : 0}`);
      assert(rpg.getFeatDefs().length >= 18, `expected >= 18 feat defs, got ${rpg.getFeatDefs().length}`);

      for (const t of [humanTree, zombieTree]) {
        for (const n of t.nodes) {
          for (const e of n.edges || []) {
            const m = t.byId.get(e);
            assert(m, `edge ${n.id} -> ${e} has no target node`);
            assert(m.edges.includes(n.id), `edge not symmetric: ${n.id} -> ${e} but ${e} !-> ${n.id}`);
          }
        }
        // 100% BFS reachable from the hub
        const visited = new Set([t.hubId]);
        const queue = [t.hubId];
        while (queue.length > 0) {
          const cur = queue.shift();
          const cn = t.byId.get(cur);
          for (const e of (cn && cn.edges) || []) {
            if (!visited.has(e)) {
              visited.add(e);
              queue.push(e);
            }
          }
        }
        assert(visited.size === t.nodes.length, `tree '${t.key}' not fully reachable from hub (${visited.size}/${t.nodes.length})`);
      }

      const hb = findAliveHumanBot();
      assert(hb !== null, "no alive human bot for rpg test");
      const id = hb.id;
      // bots get a dedicated temporary profile bound for the duration of this test
      const tempProfile = profiles.createOrLoadProfileById("slft_rpg_bot", "BotRpg");
      assert(
        tempProfile && (tempProfile.profileId === "slft_rpg_bot" || tempProfile.id === "slft_rpg_bot"),
        "createOrLoadProfileById(slft_rpg_bot) failed"
      );
      profiles.bindProfileForTest(id, "slft_rpg_bot");
      const profile = profiles.getProfile(id);
      assert(profile, "no profile bound for test bot");
      const origBonusH = profile.rpg.bonusHumanSp;

      // small helper: set the specific career field a feat tracks to just above its target
      function setCareerForFeat(prof, feat) {
        const c = prof.career;
        const t = num2(feat.target, 1) + 1;
        switch (feat.stat) {
          case "escapes":
            c.escapes = t;
            break;
          case "map_escape":
            c.mapEscapes = c.mapEscapes || {};
            c.mapEscapes[String(feat.map || "ze_selftest")] = t;
            break;
          case "boss_kills":
            c.bossKills = t;
            break;
          case "boss_preset_kill":
            c.bossKillsByPreset = c.bossKillsByPreset || {};
            c.bossKillsByPreset[String(feat.preset || "gargantua")] = t;
            break;
          case "boss_damage":
            c.bossDamage = t;
            break;
          case "laser_survivals":
            c.laserSurvivals = t;
            break;
          case "materia_casts":
            c.materiaCasts = t;
            break;
          case "kills":
            c.kills = t;
            break;
          case "headshots":
            c.headshots = t;
            break;
          case "total_damage":
            c.totalDamage = t;
            break;
          case "infects":
            c.infects = t;
            break;
          case "best_round_infects":
            c.bestRoundInfects = t;
            break;
          default:
            break;
        }
      }

      try {
        // --- snapshot shape (Milestone 2 web UI contract) ---
        const snap = rpg.getRpgSnapshot(id);
        assert(snap && snap.human && snap.zombie && Array.isArray(snap.feats) && snap.profile, "getRpgSnapshot shape broken");
        assert(Array.isArray(snap.human.nodes) && snap.human.nodes.length >= 50, "snapshot human nodes missing");
        assert(typeof snap.human.sp === "number" && Array.isArray(snap.human.allocated), "snapshot human sp/allocated broken");

        // --- SP calculation: (level-1)*spPerLevel + bonus - spent (hub costs 0) ---
        profile.economy.level = 12;
        profile.rpg.humanAllocated = [humanTree.hubId];
        const sp = rpg.getAvailableSp(profile, "human");
        assert(sp === 11 + origBonusH, `SP mismatch at level 12: got ${sp}, expected ${11 + origBonusH}`);

        // --- non-adjacent allocation blocked ---
        const farNode = humanTree.nodes.find(
          (n) => n.kind !== "hub" && !n.reqFeat && (n.reqLevel || 1) <= 12 && !(n.edges || []).includes(humanTree.hubId)
        );
        assert(farNode, "no non-adjacent low-level node found in human tree");
        const blocked = rpg.canAllocateNode(profile, "human", farNode.id);
        assert(blocked.ok === false && blocked.reason === "not_adjacent", `expected not_adjacent, got '${blocked.reason}'`);
        const allocBlocked = rpg.allocateNode(id, "human", farNode.id);
        assert(allocBlocked.ok === false, "allocateNode succeeded on a non-adjacent node");

        // --- adjacent core node allocation allowed ---
        const adjNode = humanTree.nodes.find((n) => n.kind !== "hub" && (n.edges || []).includes(humanTree.hubId));
        assert(adjNode, "no hub-adjacent node found");
        const allocRes = rpg.allocateNode(id, "human", adjNode.id);
        assert(allocRes.ok === true, `adjacent allocation failed: ${allocRes.reason}`);
        assert(profile.rpg.humanAllocated.includes(adjNode.id), "allocated node missing from humanAllocated");

        // --- applyPlayerRpgStats adds "rpg_tree" modifiers on the live bot ---
        classes.clearModifiers(id, "rpg_tree", false);
        rpg.applyPlayerRpgStats(id);
        const adjStats = adjNode.stats || {};
        if (adjStats.damage_dealt) {
          assert(classes.hasModifier(id, "damage_dealt", "rpg_tree"), 'missing "rpg_tree" damage_dealt modifier');
        }
        if (adjStats.speed) {
          assert(classes.hasModifier(id, "speed", "rpg_tree"), 'missing "rpg_tree" speed modifier');
        }
        assert(
          classes.hasModifier(id, "speed", "rpg_tree") ||
            classes.hasModifier(id, "damage_dealt", "rpg_tree") ||
            classes.hasModifier(id, "knockback_dealt", "rpg_tree") ||
            classes.hasModifier(id, "max_health", "rpg_tree") ||
            classes.hasModifier(id, "gravity", "rpg_tree"),
          'no "rpg_tree" modifiers applied'
        );

        // --- feat-gated keystone: blocked before feat, feat gate lifts after career bump ---
        profile.economy.level = 30; // satisfy reqLevel so the feat gate is what blocks
        const keystone = humanTree.nodes.find((n) => n.kind === "keystone" && n.reqFeat) || humanTree.nodes.find((n) => n.reqFeat);
        assert(keystone, "no feat-gated keystone in human tree");
        const featDef = rpg.getFeatDefs().find((f) => f.id === keystone.reqFeat);
        assert(featDef, `reqFeat '${keystone.reqFeat}' not present in feat defs`);
        const kBlock = rpg.canAllocateNode(profile, "human", keystone.id);
        assert(kBlock.ok === false && kBlock.reason === "feat_required", `expected feat_required, got '${kBlock.reason}'`);
        assert(rpg.isFeatSatisfied(profile, featDef.id) === false, "feat should not be satisfied yet");

        // meet the feat threshold directly in the matching career stat
        setCareerForFeat(profile, featDef);
        assert(rpg.isFeatSatisfied(profile, featDef.id) === true, "feat not satisfied after career bump");
        const prog = rpg.getFeatProgress(profile, featDef.id);
        assert(prog.unlocked === true && prog.current >= prog.target && prog.feat && prog.feat.id === featDef.id, "getFeatProgress shape broken");
        const kAfter = rpg.canAllocateNode(profile, "human", keystone.id);
        assert(kAfter.reason !== "feat_required", `feat gate still blocking after career bump: '${kAfter.reason}'`);

        // --- evaluateFeats awards bonusSp permanently ---
        const bonusBefore = profile.rpg.bonusHumanSp + profile.rpg.bonusZombieSp;
        const unlocked = rpg.evaluateFeats(id);
        assert(unlocked.some((u) => u.id === featDef.id), "evaluateFeats did not unlock the satisfied feat");
        assert(profile.featsUnlocked.includes(featDef.id), "feat not recorded in featsUnlocked");
        const bonusAfter = profile.rpg.bonusHumanSp + profile.rpg.bonusZombieSp;
        const expectedGain = num2(featDef.bonusSp) * (featDef.tree === "both" ? 2 : 1);
        assert(bonusAfter >= bonusBefore + expectedGain, `bonusSp not awarded (${bonusBefore} -> ${bonusAfter}, expected +${expectedGain})`);

        // --- computeTreeBonuses caps against rpg caps ---
        const cfgCaps = rpg.getRpgConfig().caps;
        const synth = JSON.parse(JSON.stringify(profile));
        synth.rpg.humanAllocated = humanTree.nodes
          .filter((n) => n.stats && (n.stats.dmg_mult || n.stats.damage_dealt))
          .map((n) => n.id);
        assert(synth.rpg.humanAllocated.length > 0, "no dmg_mult/damage_dealt nodes found for cap test");
        const savedCap = cfgCaps.human_dmg_max;
        cfgCaps.human_dmg_max = 0.1;
        const capped = rpg.computeTreeBonuses(synth, "human");
        cfgCaps.human_dmg_max = savedCap;
        assert(
          Math.abs((capped.stats.damage_dealt || 0) - 0.1) < 1e-9,
          `damage_dealt not capped at 0.1 (got ${capped.stats.damage_dealt})`
        );
        assert(capped.perks instanceof Set || Array.isArray(capped.perks), "computeTreeBonuses perks missing");

        // --- mid-round respec/refund gate ---
        const rs = rpg.canRespecNow(id);
        if (core.getState() === core.State.ACTIVE && hb.alive) {
          assert(rs.ok === false, "canRespecNow should block mid-round for an alive player");
          const liveRefund = rpg.refundNode(id, "human", adjNode.id);
          assert(liveRefund.ok === false, "live refundNode allowed mid-round");
        }

        // --- BFS connectivity: bridge node cannot be refunded while children depend on it ---
        const off = JSON.parse(JSON.stringify(profile)); // profileOverride = offline, bypasses respec gate/AP
        const childNode = humanTree.nodes.find(
          (n) =>
            n.id !== humanTree.hubId &&
            (n.edges || []).includes(adjNode.id) &&
            !(n.edges || []).includes(humanTree.hubId)
        );
        assert(childNode, "no non-hub-adjacent child node found for the adjacency chain");
        off.rpg.humanAllocated = [humanTree.hubId, adjNode.id, childNode.id];
        const bridgeCheck = rpg.canRefundNode(off, "human", adjNode.id);
        assert(bridgeCheck.ok === false && bridgeCheck.reason === "would_disconnect", `bridge refund should be blocked, got '${bridgeCheck.reason}'`);
        const leafCheck = rpg.canRefundNode(off, "human", childNode.id);
        assert(leafCheck.ok === true, `leaf refund should be allowed, got '${leafCheck.reason}'`);
        const hubCheck = rpg.canRefundNode(off, "human", humanTree.hubId);
        assert(hubCheck.ok === false && hubCheck.reason === "hub_locked", "hub refund must be blocked");
        const leafRefund = rpg.refundNode(id, "human", childNode.id, off);
        assert(leafRefund.ok === true, `offline leaf refund failed: ${leafRefund.reason}`);
        assert(!off.rpg.humanAllocated.includes(childNode.id), "leaf still allocated after refund");

        // --- respecTree resets to hub only ---
        off.rpg.humanAllocated = [humanTree.hubId, adjNode.id, childNode.id];
        const respecRes = rpg.respecTree(id, "human", off);
        assert(respecRes.ok === true, `offline respecTree failed: ${respecRes.reason}`);
        assert(
          off.rpg.humanAllocated.length === 1 && off.rpg.humanAllocated[0] === humanTree.hubId,
          "respecTree did not reset the tree to the hub"
        );

        return `nodes=${humanTree.nodes.length}/${zombieTree.nodes.length} sp=${rpg.getAvailableSp(profile, "human")} feat=${featDef.id} bridge=blocked respec=ok`;
      } finally {
        // --- cleanup: remove test modifiers, unbind + delete the temporary profile ---
        try {
          classes.clearModifiers(id, "rpg_tree", false);
          classes.clearModifiers(id, "rpg_adrenaline", false);
          classes.clearModifiers(id, "rpg_blood_rush", false);
        } catch (_e) {}
        try {
          if (typeof profiles.bindProfileForTest === "function") profiles.bindProfileForTest(id, null);
        } catch (_e) {}
        try {
          rpg.applyPlayerRpgStats(id);
        } catch (_e) {}
        try {
          profiles.deleteProfileById("slft_rpg_bot");
        } catch (_e) {}
        try {
          profiles.rebuildIndex();
        } catch (_e) {}
      }
    })
  );

  record(
    runSync("rpg_web_bridge_and_motd_binding", () => {
      const hb = findAliveHumanBot();
      assert(hb !== null, "no alive human bot for web bridge test");
      const id = hb.id;

      // --- native showMotd binding: a bot must safely return false, never crash ---
      assert(typeof hb.showMotd === "function", "Player.showMotd binding missing");
      assert(hb.showMotd("Title", "<b>hi</b>") === false, "showMotd on a bot must return false");

      // --- web base url resolution ---
      const baseUrl = rpg.resolveWebBaseUrl({ ip: "127.0.0.1" });
      assert(typeof baseUrl === "string" && baseUrl.startsWith("http"), `resolveWebBaseUrl must return an http(s) URL, got '${baseUrl}'`);

      const bridgeDir = "addons/reze/data/rpg_bridge";
      const sessionsDir = "addons/reze/data/rpg_bridge/sessions";

      // --- bind a temporary level-5 profile to the bot slot ---
      const tempProfile = profiles.createOrLoadProfileById("slft_rpg_bridge", "BotBridge");
      assert(tempProfile, "createOrLoadProfileById(slft_rpg_bridge) failed");
      tempProfile.economy.level = 5;
      profiles.bindProfileForTest(id, "slft_rpg_bridge");

      const humanTree = rpg.getTree("human");
      const adjNode = humanTree.nodes.find(
        (n) => n.kind !== "hub" && (n.edges || []).includes(humanTree.hubId) && (n.reqLevel || 1) <= 5
      );
      assert(adjNode, "no hub-adjacent low-level node found in human tree");

      let sess = null;
      const tempFiles = [];
      try {
        // --- create a web session: token + url + persisted snapshot file ---
        sess = rpg.createWebSession(id);
        assert(sess && typeof sess.token === "string" && sess.token.length === 32, "createWebSession did not return a 32-char token");
        assert(typeof sess.url === "string" && sess.url.includes("/rpg#t="), `session url missing /rpg#t= (${sess && sess.url})`);

        const sessPath = `${sessionsDir}/${sess.token}.json`;
        tempFiles.push(sessPath);
        const rawSess = reze.server.readFile(sessPath);
        assert(rawSess, "session file was not written under rpg_bridge/sessions");
        const sessJson = JSON.parse(rawSess);
        assert(
          sessJson.snapshot && sessJson.snapshot.human && Array.isArray(sessJson.snapshot.human.nodes),
          "session snapshot missing the human tree"
        );
        assert(
          Array.isArray(sessJson.snapshot.human.nodes[0].edges) && sessJson.snapshot.human.nodes[0].edges.length >= 1,
          "snapshot.human.nodes[0].edges must be a non-empty array"
        );
        assert(
          !("passHash" in sessJson.snapshot.profile) &&
            !("salt" in sessJson.snapshot.profile) &&
            !("tokenHashes" in sessJson.snapshot.profile),
          "snapshot.profile leaks account secrets (passHash/salt/tokenHashes)"
        );

        // --- allocate a node through the file bridge ---
        const req1Path = `${bridgeDir}/req_selftest1.json`;
        const res1Path = `${bridgeDir}/res_selftest1.json`;
        tempFiles.push(req1Path, res1Path);
        reze.server.writeFileAtomic(
          req1Path,
          JSON.stringify({ reqId: "selftest1", token: sess.token, action: "allocate", treeKey: "human", nodeId: adjNode.id }),
          false
        );
        rpg.pollWebBridge();
        const rawRes1 = reze.server.readFile(res1Path);
        assert(rawRes1, "res_selftest1.json was not written by pollWebBridge");
        const res1 = JSON.parse(rawRes1);
        assert(res1.ok === true, `bridge allocate failed: ${res1.reason}`);
        assert(
          res1.snapshot && res1.snapshot.human.allocated.includes(adjNode.id),
          "allocated node missing from the bridge response snapshot"
        );

        // --- an invalid token must be rejected ---
        const req2Path = `${bridgeDir}/req_selftest2.json`;
        const res2Path = `${bridgeDir}/res_selftest2.json`;
        tempFiles.push(req2Path, res2Path);
        reze.server.writeFileAtomic(
          req2Path,
          JSON.stringify({ reqId: "selftest2", token: "deadbeef".repeat(4), action: "refresh" }),
          false
        );
        rpg.pollWebBridge();
        const rawRes2 = reze.server.readFile(res2Path);
        assert(rawRes2, "res_selftest2.json was not written by pollWebBridge");
        const res2 = JSON.parse(rawRes2);
        assert(res2.ok === false, "an invalid session token must yield ok === false");

        return `token=${sess.token.slice(0, 8)}... baseUrl=${baseUrl} allocated=${adjNode.id} invalidTokenRejected=true`;
      } finally {
        for (const f of tempFiles) {
          try {
            reze.server.deleteFile(f);
          } catch (_e) {}
        }
        try {
          profiles.bindProfileForTest(id, null);
        } catch (_e) {}
        try {
          profiles.deleteProfileById("slft_rpg_bridge");
        } catch (_e) {}
        try {
          profiles.rebuildIndex();
        } catch (_e) {}
      }
    })
  );

  // ==========================================================================
  // 8b. Audit Hardening Regressions (H6 refund AP safety, pruned/stale node
  //     IDs, password min-length, C++ enum & deathMessage validation)
  // ==========================================================================

  record(
    runSync("audit_hardening_regressions", () => {
      const stamp = String(Math.floor(reze.server.gameTime * 1000) % 1000000);
      const tmpId = `selftest_h6_${stamp}`;
      const slot = (findAliveHumanBot() || reze.players.all()[0] || { id: 1 }).id;
      const tree = rpg.getTree("human");
      const hubId = tree.hubId;

      // Dynamic hub -> bridge -> leaf chain; the leaf is NOT hub-adjacent, so
      // refunding the bridge node would disconnect it (would_disconnect).
      const bridgeNode =
        tree.byId.get("h_firepower_r1_0") ||
        tree.nodes.find((n) => n.kind !== "hub" && (n.edges || []).includes(hubId));
      assert(bridgeNode && (bridgeNode.edges || []).includes(hubId), "no hub-adjacent bridge node found in human tree");
      const bridgeId = bridgeNode.id;
      const leafNode = tree.nodes.find(
        (n) =>
          n.id !== hubId &&
          n.id !== bridgeId &&
          (n.edges || []).includes(bridgeId) &&
          !(n.edges || []).includes(hubId)
      );
      assert(leafNode, "no non-hub-adjacent leaf node found for the bridge chain");
      const leafId = leafNode.id;
      const unallocNode = tree.nodes.find(
        (n) => n.id !== hubId && n.id !== bridgeId && n.id !== leafId && !(n.edges || []).includes(hubId)
      );
      assert(unallocNode, "no unallocated node found for the refund rejection check");
      const staleId = "h_obsolete_pruned_node";

      const prevCredits = econ.getCredits(slot);
      let prevBinding = null;
      let tmpProfile = null;
      try {
        // --- temp profile at level 15 so a node respec costs AP (free_until_level=10) ---
        tmpProfile = profiles.createOrLoadProfileById(tmpId, "H6Tester");
        assert(
          tmpProfile && (tmpProfile.profileId === tmpId || tmpProfile.id === tmpId),
          "createOrLoadProfileById(selftest_h6) failed"
        );
        tmpProfile.economy.level = 15;
        tmpProfile.rpg.humanAllocated = [hubId, bridgeId, leafId];

        // --- fund slot 1 with 500 AP and bind the temp profile to it ---
        econ.setCredits(slot, 500, "selftest_h6");
        assert(econ.getCredits(slot) === 500, `setCredits(500) failed (got ${econ.getCredits(slot)})`);
        prevBinding = profiles.bindProfileForTest(slot, tmpId);
        const bound = profiles.getProfile(slot);
        assert(bound && (bound.profileId === tmpId || bound.id === tmpId), "bindProfileForTest(1) did not bind the temp profile");
        assert(bound.rpg.humanAllocated.includes(bridgeId), "bridge node missing from bound profile allocation");

        // --- H6: hub / unallocated / bridge refunds must fail AND never deduct AP ---
        // Live path (no profileOverride): canRefundNode rejects BEFORE the respec
        // gate and the AP charge, so this holds regardless of round state.
        const bridgeCheck = rpg.canRefundNode(bound, "human", bridgeId);
        assert(
          bridgeCheck.ok === false && bridgeCheck.reason === "would_disconnect",
          `bridge refund should be would_disconnect, got '${bridgeCheck.reason}'`
        );
        const attempts = [
          ["hub", hubId],
          ["unallocated", unallocNode.id],
          ["bridge", bridgeId],
        ];
        for (const [label, nodeId] of attempts) {
          const res = rpg.refundNode(slot, "human", nodeId);
          assert(res && res.ok === false, `refundNode(${label}=${nodeId}) should fail, got ${JSON.stringify(res)}`);
          assert(
            econ.getCredits(slot) === 500,
            `credits changed after failed ${label} refund: ${econ.getCredits(slot)}`
          );
        }

        // --- when respec IS allowed (not mid-round), a valid live refund must
        //     deduct exactly node_cost_ap, proving the live AP path works ---
        const rs = rpg.canRespecNow(slot);
        if (rs.ok) {
          const respecCfg = rpg.getRpgConfig().respec;
          const cost = 15 >= num2(respecCfg.free_until_level, 10) ? num2(respecCfg.node_cost_ap, 50) : 0;
          const liveOk = rpg.refundNode(slot, "human", leafId);
          assert(liveOk.ok === true, `live leaf refund failed while respec allowed: ${liveOk.reason}`);
          assert(
            econ.getCredits(slot) === 500 - cost,
            `live refund did not deduct ${cost} AP (credits=${econ.getCredits(slot)})`
          );
          // restore allocation + credits for the stale-node checks below
          tmpProfile.rpg.humanAllocated = [hubId, bridgeId, leafId];
          econ.setCredits(slot, 500, "selftest_h6");
        }

        // --- pruned/stale node ID safety: an unknown allocated id must not
        //     corrupt refund checks or be allocatable ---
        tmpProfile.rpg.humanAllocated = [hubId, bridgeId, leafId, staleId];
        const staleRefund = rpg.canRefundNode(tmpProfile, "human", leafId);
        assert(staleRefund.ok === true, `stale allocated id broke canRefundNode: '${staleRefund.reason}'`);
        const staleAlloc = rpg.canAllocateNode(tmpProfile, "human", staleId);
        assert(staleAlloc.ok === false, "canAllocateNode accepted a pruned/stale node id");

        // --- password min-length >= 6 ---
        const minLen = Math.floor(Number(cfg.get("rpg.identity.min_password_len", 4)));
        assert(minLen >= 6, `rpg.identity.min_password_len must be >= 6 (got ${minLen})`);
        const u6 = `h6u_${stamp}`;
        const rej5 = profiles.registerProfileAccount(tmpId, u6, "12345");
        assert(rej5 && rej5.ok === false, "registerProfileAccount accepted a 5-char password");
        const acc6 = profiles.registerProfileAccount(tmpId, u6, "123456");
        assert(acc6 && acc6.ok === true, `registerProfileAccount rejected a 6-char password: ${acc6 && acc6.reason}`);

        // --- computeTreeBonuses: finite, cap-bounded stats; stale ids ignored ---
        const caps = rpg.getRpgConfig().caps;
        const allIds = tree.nodes.map((n) => n.id);
        const synth = JSON.parse(JSON.stringify(tmpProfile));
        synth.rpg.humanAllocated = allIds.slice();
        const bonuses = rpg.computeTreeBonuses(synth, "human");
        for (const [k, v] of Object.entries(bonuses.stats)) {
          assert(Number.isFinite(v), `human stat '${k}' not finite: ${v}`);
        }
        assert(
          bonuses.stats.damage_dealt === undefined || bonuses.stats.damage_dealt <= num2(caps.human_dmg_max, Infinity) + 1e-9,
          `damage_dealt above cap: ${bonuses.stats.damage_dealt}`
        );
        assert(
          bonuses.stats.speed === undefined || bonuses.stats.speed <= num2(caps.human_speed_max, Infinity) + 1e-9,
          `speed above cap: ${bonuses.stats.speed}`
        );
        assert(
          bonuses.stats.knockback_dealt === undefined || bonuses.stats.knockback_dealt <= num2(caps.human_kb_max, Infinity) + 1e-9,
          `knockback_dealt above cap: ${bonuses.stats.knockback_dealt}`
        );
        assert(
          bonuses.stats.max_health === undefined || bonuses.stats.max_health <= num2(caps.human_hp_max, Infinity) + 1e-9,
          `max_health above cap: ${bonuses.stats.max_health}`
        );
        assert(
          bonuses.stats.armor === undefined || bonuses.stats.armor <= num2(caps.human_armor_max, Infinity) + 1e-9,
          `armor above cap: ${bonuses.stats.armor}`
        );
        assert(
          bonuses.stats.damage_taken === undefined || bonuses.stats.damage_taken >= -0.5 - 1e-9,
          `damage_taken below floor: ${bonuses.stats.damage_taken}`
        );
        assert(
          bonuses.stats.gravity === undefined || bonuses.stats.gravity >= -0.8 - 1e-9,
          `gravity below floor: ${bonuses.stats.gravity}`
        );
        const zTree = rpg.getTree("zombie");
        const zSynth = JSON.parse(JSON.stringify(tmpProfile));
        zSynth.rpg.zombieAllocated = zTree.nodes.map((n) => n.id);
        const zBonuses = rpg.computeTreeBonuses(zSynth, "zombie");
        for (const [k, v] of Object.entries(zBonuses.stats)) {
          assert(Number.isFinite(v), `zombie stat '${k}' not finite: ${v}`);
        }
        // a stale allocated id must not change the computed bonuses
        const withStale = JSON.parse(JSON.stringify(synth));
        withStale.rpg.humanAllocated = allIds.concat([staleId]);
        const staleBonuses = rpg.computeTreeBonuses(withStale, "human");
        assert(
          JSON.stringify(staleBonuses.stats) === JSON.stringify(bonuses.stats),
          "stale node id changed computeTreeBonuses output"
        );

        // --- C++ enum & deathMessage validation ---
        const p = reze.players.all().find((pl) => pl && pl.connected);
        assert(p, "no connected player for C++ enum validation checks");
        assert(p.setTeam(99) === false, "setTeam(99) must return false for an invalid CsTeam");
        assert(reze.server.endRound(99, 0, 5) === false, "endRound(99, 0, 5) must return false for an invalid WinStatus");
        let dmThrew = null;
        try {
          reze.hud.deathMessage(999, -5, false, "knife");
        } catch (e) {
          dmThrew = e;
        }
        assert(
          dmThrew === null,
          `deathMessage(999, -5, false, "knife") threw: ${dmThrew instanceof Error ? dmThrew.message : String(dmThrew)}`
        );

        return `h6RefundsRejected creditsIntact staleId=ignored minPw=${minLen} bonusesCapped setTeam99=false endRound99=false deathMsg=clean`;
      } finally {
        try {
          profiles.bindProfileForTest(slot, prevBinding);
        } catch (_e) {}
        try {
          econ.setCredits(slot, prevCredits, "selftest_h6_restore");
        } catch (_e) {}
        try {
          profiles.deleteProfileById(tmpId);
        } catch (_e) {}
        try {
          profiles.rebuildIndex();
        } catch (_e) {}
      }
    })
  );

  // ==========================================================================
  // 8c. Admin Menu Commands & MapVote/Weapons Cross-Worker APIs
  //     (econ.setLevel/addXp admin path, rpg admin respec/unlock/grantSP,
  //      profiles.changePassword validation, mapvote pool/rtv/next structures,
  //      weapons auto-rebuy toggle)
  // ==========================================================================

  record(
    runSync("menus_commands_and_mapvote", () => {
      const stamp = String(Math.floor(reze.server.gameTime * 1000) % 1000000);
      const slot = (findAliveHumanBot() || reze.players.all()[0] || { id: 1 }).id;
      const details = [];

      // --- 1. economy setLevel + addXp (the admin menu / reze_setlevel path) ---
      const prevLevel = econ.getLevel(slot);
      const prevXp = econ.getXp(slot);
      try {
        assert(typeof econ.setLevel === "function", "econ.setLevel is not exported");
        econ.setLevel(slot, 12, "selftest");
        assert(econ.getLevel(slot) === 12, `setLevel(1,12) failed (level=${econ.getLevel(slot)})`);
        const xpBefore = econ.getXp(slot);
        econ.addXp(slot, 500, "admin");
        assert(
          econ.getXp(slot) === xpBefore + 500,
          `addXp(1,500,'admin') failed (${xpBefore} -> ${econ.getXp(slot)})`
        );
        details.push(`level ${prevLevel}->12, xp +500 (restored)`);
      } finally {
        try {
          econ.setLevel(slot, prevLevel, "selftest_restore");
        } catch (_e) {}
        try {
          const dxp = prevXp - econ.getXp(slot);
          if (dxp !== 0) econ.addXp(slot, dxp, "selftest_restore");
        } catch (_e) {}
        try {
          econ.setLevel(slot, prevLevel, "selftest_restore");
        } catch (_e) {}
      }

      // --- 2. RPG admin APIs on a temp profile bound to slot 1 ---
      const rpgId = `selftest_menu_rpg_${stamp}`;
      let rpgPrevBinding = null;
      try {
        const tmpProfile = profiles.createOrLoadProfileById(rpgId, "MenuRpgTester");
        assert(
          tmpProfile && (tmpProfile.profileId === rpgId || tmpProfile.id === rpgId),
          "createOrLoadProfileById(menu_rpg) failed"
        );
        rpgPrevBinding = profiles.bindProfileForTest(slot, rpgId);

        const sp0 = num2(((profiles.getProfile(slot) || {}).rpg || {}).bonusHumanSp, 0);
        rpg.grantBonusSp(slot, "human", 5);
        const sp1 = num2(((profiles.getProfile(slot) || {}).rpg || {}).bonusHumanSp, 0);
        assert(sp1 === sp0 + 5, `grantBonusSp(human,+5) failed (${sp0} -> ${sp1})`);

        const featDefs = rpg.getFeatDefs();
        assert(Array.isArray(featDefs) && featDefs.length > 0, "no feat defs available");
        const featId = featDefs[0].id;
        rpg.adminUnlockFeat(slot, featId);
        let prof = profiles.getProfile(slot);
        assert(
          (prof.featsUnlocked || []).includes(featId),
          `adminUnlockFeat('${featId}') did not record the feat in featsUnlocked`
        );
        rpg.adminUnlockFeat(slot, "all");
        prof = profiles.getProfile(slot);
        for (const f of featDefs) {
          assert((prof.featsUnlocked || []).includes(f.id), `adminUnlockFeat('all') missed feat '${f.id}'`);
        }

        const tree = rpg.getTree("human");
        const node = tree.nodes.find((n) => n.kind !== "hub");
        assert(node, "no non-hub node in the human tree for the respec test");
        prof = profiles.getProfile(slot);
        if (!prof.rpg.humanAllocated.includes(node.id)) prof.rpg.humanAllocated.push(node.id);
        rpg.adminRespecPlayer(slot, "human");
        prof = profiles.getProfile(slot);
        assert(
          !prof.rpg.humanAllocated.includes(node.id),
          "adminRespecPlayer did not clear the allocated node"
        );
        details.push(`bonusSp ${sp0}->${sp1}, feats ${featDefs.length}/${featDefs.length}, respec cleared '${node.id}'`);
      } finally {
        try {
          profiles.bindProfileForTest(slot, rpgPrevBinding);
        } catch (_e) {}
        try {
          profiles.deleteProfileById(rpgId);
        } catch (_e) {}
        try {
          profiles.rebuildIndex();
        } catch (_e) {}
      }

      // --- 3. profiles.changePassword validation (temp account on slot 1) ---
      const pwId = `selftest_menu_pw_${stamp}`;
      let pwPrevBinding = null;
      try {
        const pwProfile = profiles.createOrLoadProfileById(pwId, "MenuPwTester");
        assert(
          pwProfile && (pwProfile.profileId === pwId || pwProfile.id === pwId),
          "createOrLoadProfileById(menu_pw) failed"
        );
        const user = `menu_${stamp}`;
        const reg = profiles.registerProfileAccount(pwId, user, "oldpass123");
        assert(reg && reg.ok === true, `registerProfileAccount failed: ${reg && reg.reason}`);
        pwPrevBinding = profiles.bindProfileForTest(slot, pwId);

        const wrongOld = profiles.changePassword(slot, "definitely_wrong_pw", "newpass456");
        assert(wrongOld && wrongOld.ok === false, "changePassword accepted a wrong old password");
        const tooShort = profiles.changePassword(slot, "oldpass123", "12345");
        assert(tooShort && tooShort.ok === false, "changePassword accepted a <6 char new password");
        const okChange = profiles.changePassword(slot, "oldpass123", "newpass456");
        assert(
          okChange && okChange.ok === true,
          `changePassword(valid) failed: ${okChange && okChange.reason}`
        );
        const verifyNew = profiles.verifyAccountLogin(user, "newpass456");
        assert(verifyNew && verifyNew.ok === true, "verifyAccountLogin failed after successful changePassword");
        const verifyOld = profiles.verifyAccountLogin(user, "oldpass123");
        assert(verifyOld && verifyOld.ok === false, "old password still valid after changePassword");
        details.push("changePassword: wrong-old rejected, <6 rejected, valid ok");
      } finally {
        try {
          profiles.bindProfileForTest(slot, pwPrevBinding);
        } catch (_e) {}
        try {
          profiles.deleteProfileById(pwId);
        } catch (_e) {}
        try {
          profiles.rebuildIndex();
        } catch (_e) {}
      }

      // --- 4. mapvote structures (pool / rtv status / next map) ---
      assert(typeof mapvote.getAvailableMaps === "function", "mapvote.getAvailableMaps missing");
      assert(typeof mapvote.getRtvStatus === "function", "mapvote.getRtvStatus missing");
      assert(typeof mapvote.getNextMap === "function", "mapvote.getNextMap missing");
      const maps = mapvote.getAvailableMaps();
      assert(Array.isArray(maps), `mapvote.getAvailableMaps() must return an Array (got ${typeof maps})`);
      const rtv = mapvote.getRtvStatus();
      assert(
        rtv && typeof rtv === "object" && "votes" in rtv && "needed" in rtv && "active" in rtv,
        `mapvote.getRtvStatus() must return {votes, needed, active} (got ${JSON.stringify(rtv)})`
      );
      const nextMap = mapvote.getNextMap();
      assert(typeof nextMap === "string", `mapvote.getNextMap() must return a string (got ${typeof nextMap})`);
      details.push(`maps=${maps.length}, rtv={votes:${rtv.votes},needed:${rtv.needed},active:${rtv.active}}, next='${nextMap}'`);

      // --- 5. weapons auto-rebuy toggle (restored cleanly) ---
      assert(typeof weapons.isAutoRebuyEnabled === "function", "weapons.isAutoRebuyEnabled missing");
      assert(typeof weapons.toggleAutoRebuy === "function", "weapons.toggleAutoRebuy missing");
      const autoBefore = Boolean(weapons.isAutoRebuyEnabled(slot));
      weapons.toggleAutoRebuy(slot);
      const autoAfter = Boolean(weapons.isAutoRebuyEnabled(slot));
      assert(autoAfter === !autoBefore, `toggleAutoRebuy did not flip state (${autoBefore} -> ${autoAfter})`);
      weapons.toggleAutoRebuy(slot);
      assert(
        Boolean(weapons.isAutoRebuyEnabled(slot)) === autoBefore,
        "auto-rebuy state was not restored by the second toggle"
      );
      details.push(`autorebuy ${autoBefore} -> ${autoAfter} -> restored`);

      return details.join(" | ");
    })
  );

}
