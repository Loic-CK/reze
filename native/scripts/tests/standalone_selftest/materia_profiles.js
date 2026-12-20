import * as reze from "reze";
import * as core from "../../core/engine.js";
import * as materia from "../../addons/materia.js";
import * as profiles from "../../modules/profiles.js";
import * as zoneEditor from "../../modules/zone_editor.js";

export function runMateriaProfilesTests(runner) {
  const {
    record,
    runSync,
    assert,
    findAliveHumanBot,
  } = runner;

  record(
    runSync("materia_studio_place_save_and_entwatch", () => {
      const hb = findAliveHumanBot();
      assert(hb !== null, "no alive human bot");
      const origPos = { x: hb.origin.x, y: hb.origin.y, z: hb.origin.z };
      const mapName = String(reze.server.mapName || "");
      const backup = mapName ? reze.storage.load("materia_zones", mapName) : null;
      let editorOpen = false;
      try {
        // Build a materia zone in the Zone Studio editor at the bot's position
        assert(zoneEditor.enterEditor(hb.id, "materia") === true, "enterEditor('materia') returned false");
        editorOpen = true;
        const em = zoneEditor.setDraftEmitter(hb.id, origPos);
        assert(em && Number.isFinite(em.x), "setDraftEmitter returned null/invalid");
        const zone = zoneEditor.setDraftEndAndBuild(hb.id, { x: origPos.x + 220, y: origPos.y, z: origPos.z });
        assert(zone && zone.id, "setDraftEndAndBuild returned null");

        // Nudges must be persisted to storage AND survive a reload
        const nType = zoneEditor.nudgeSelectedZone(hb.id, "materiaType", 1);
        assert(nType && nType.id === zone.id, "materiaType nudge failed");
        const nCd = zoneEditor.nudgeSelectedZone(hb.id, "cooldown", 5);
        assert(nCd && nCd.id === zone.id, "cooldown nudge failed");
        const reloaded = zoneEditor.loadZones("materia").find((z) => z.id === zone.id);
        assert(reloaded, `reloaded zone ${zone.id} missing after loadZones('materia')`);

        assert(zoneEditor.exitEditor(hb.id) === true, "exitEditor returned false");
        editorOpen = false;

        // Round spawn: the placed zone must yield at least one live instance
        materia.spawnRoundMateria();
        assert(
          materia.getActiveMateriaInstances().length >= 1,
          `getActiveMateriaInstances().length=${materia.getActiveMateriaInstances().length} < 1 after spawnRoundMateria`
        );

        // Give a materia and verify the EntWatch HUD shows it as [READY]
        materia.giveMateriaToPlayer(hb.id, "heal", { force: true });
        assert(
          materia.getPlayerMateria(hb.id)?.materiaType === "heal",
          `getPlayerMateria(#${hb.id})?.materiaType != 'heal'`
        );
        const ew = materia.formatEntWatchLines();
        assert(
          ew.some((l) => l.includes("[READY]") && l.includes(hb.name)),
          "formatEntWatchLines() missing a [READY] line with the player name"
        );

        // Per-player EntWatch toggle off -> on
        materia.setEntWatchEnabledFor(hb.id, false);
        assert(materia.isEntWatchEnabledFor(hb.id) === false, "isEntWatchEnabledFor true after disabling");
        materia.setEntWatchEnabledFor(hb.id, true);
        assert(materia.isEntWatchEnabledFor(hb.id) === true, "isEntWatchEnabledFor false after re-enabling");

        return `zone=${reloaded.id} instances=${materia.getActiveMateriaInstances().length} entwatch=READY toggle=ok`;
      } finally {
        materia.clearRoundMateria();
        if (editorOpen) zoneEditor.exitEditor(hb.id);
        const hEnt = reze.entities.byId(hb.id);
        if (hb.alive && hEnt && hEnt.valid) hEnt.origin = origPos;
        if (mapName) {
          if (backup !== null && backup !== undefined) {
            reze.storage.save("materia_zones", mapName, backup);
          } else {
            reze.storage.remove("materia_zones", mapName); // no leftover <map>.json
          }
        }
      }
    })
  );

  record(
    runSync("materia_effects_wall_wind_heal_and_drop", () => {
      const hb = findAliveHumanBot();
      const zb = reze.players.alive().find((p) => core.isZombie(p.id)) || null;
      assert(hb !== null, "no alive human bot");
      assert(zb !== null, "no alive zombie bot");
      const hbOrig = { x: hb.origin.x, y: hb.origin.y, z: hb.origin.z };
      const zbOrig = { x: zb.origin.x, y: zb.origin.y, z: zb.origin.z };
      const hbHealth = hb.health;
      const hEnt0 = reze.entities.byId(hb.id);
      const zEnt0 = reze.entities.byId(zb.id);
      const zbVel =
        zEnt0 && zEnt0.velocity
          ? { x: zEnt0.velocity.x, y: zEnt0.velocity.y, z: zEnt0.velocity.z }
          : null;
      try {
        // Materia is carried as a second pistol — make sure the loadout sidearm is present first
        if (!hb.hasItem("weapon_deagle")) {
          hb.giveItem("weapon_deagle", reze.GiveType.Append);
        }
        // --- wall: solid barrier spawns and puts the materia on cooldown ---
        materia.giveMateriaToPlayer(hb.id, "wall", { force: true });
        assert(
          hb.hasItem("weapon_p228") && hb.hasItem("weapon_deagle"),
          `expected hb to carry both weapon_p228 and weapon_deagle after giveMateriaToPlayer (p228=${hb.hasItem("weapon_p228")}, deagle=${hb.hasItem("weapon_deagle")})`
        );
        const wallRes = materia.castPlayerMateria(hb.id);
        assert(wallRes && wallRes.ok === true, `wall cast failed: ${JSON.stringify(wallRes)}`);
        const wallCount = materia.getActiveWallCount();
        assert(wallCount >= 1, `getActiveWallCount()=${wallCount} < 1 after wall cast`);
        assert(
          materia.formatEntWatchLines().some((l) => !l.includes("[READY]")),
          "formatEntWatchLines() still shows [READY] while the materia is on cooldown"
        );

        // --- wind: pushes the zombie placed 120u ahead of the human's facing ---
        if (hEnt0 && hEnt0.valid) hEnt0.angles = { x: 0, y: 0, z: 0 };
        hb.viewAngles = { x: 0, y: 0, z: 0 };
        if (zEnt0 && zEnt0.valid) {
          zEnt0.origin = { x: hb.origin.x + 120, y: hb.origin.y, z: hb.origin.z };
        }
        zb.viewAngles = { x: 0, y: 0, z: 0 };
        materia.giveMateriaToPlayer(hb.id, "wind", { force: true });
        const windRes = materia.castPlayerMateria(hb.id);
        assert(
          windRes && windRes.ok === true && windRes.affectedCount >= 1,
          `wind cast failed: ${JSON.stringify(windRes)}`
        );

        // --- heal: restores HP above the lowered 50 ---
        hb.health = 50;
        materia.giveMateriaToPlayer(hb.id, "heal", { force: true });
        const healRes = materia.castPlayerMateria(hb.id);
        assert(healRes && healRes.ok === true, `heal cast failed: ${JSON.stringify(healRes)}`);
        assert(hb.health > 50, `hb.health=${hb.health} not > 50 after heal cast`);

        // --- drop: removes the player's materia (and the Materia pistol), leaves a world instance ---
        assert(materia.dropPlayerMateria(hb.id) === true, "dropPlayerMateria returned false");
        assert(materia.getPlayerMateria(hb.id) === null, "getPlayerMateria not null after dropPlayerMateria");
        assert(!hb.hasItem("weapon_p228"), "hb still has weapon_p228 after dropPlayerMateria");
        assert(
          materia.getActiveMateriaInstances().some((i) => i.state === "world"),
          "no world materia instance after dropPlayerMateria"
        );

        // --- spawnMateriaAt: ad-hoc world spawn near the player, cleanly cleared ---
        const spawned = materia.spawnMateriaAt("ammo", { x: hb.origin.x + 32, y: hb.origin.y, z: hb.origin.z - 34 });
        assert(spawned !== null && spawned.state === "world", "spawnMateriaAt did not create an active world instance");
        assert(
          materia.getActiveMateriaInstances().some((i) => i.id === spawned.id && i.state === "world"),
          "spawnMateriaAt instance not listed among the active world instances"
        );
        materia.clearRoundMateria();
        assert(
          !materia.getActiveMateriaInstances().some((i) => i.id === spawned.id),
          "spawnMateriaAt instance survived clearRoundMateria()"
        );

        // --- round clear: all walls are removed ---
        materia.clearRoundMateria();
        assert(
          materia.getActiveWallCount() === 0,
          `getActiveWallCount()=${materia.getActiveWallCount()} != 0 after clearRoundMateria`
        );

        return `wall=ok walls=${wallCount} windAffected=${windRes.affectedCount} hp=${Math.round(hb.health)} drop=ok`;
      } finally {
        materia.clearRoundMateria();
        const hEnt = reze.entities.byId(hb.id);
        const zEnt = reze.entities.byId(zb.id);
        if (hEnt && hEnt.valid) hEnt.origin = hbOrig;
        if (zEnt && zEnt.valid) {
          zEnt.origin = zbOrig;
          if (zbVel) zEnt.velocity = zbVel;
        }
        hb.health = hbHealth;
      }
    })
  );

  // ==========================================================================
  // 8d. Wave 2: Profiles atomic persistence/auth + RPG PoE tree engine
  // ==========================================================================

  record(
    runSync("profiles_atomic_persistence_backup_and_auth", () => {
      // --- native crypto / fs primitives (Wave 1 native surface) ---
      assert(typeof reze.server.sha256 === "function", "reze.server.sha256 missing");
      const h1 = reze.server.sha256("reze-selftest");
      assert(typeof h1 === "string" && /^[0-9a-f]{64}$/i.test(h1), `sha256 not 64-hex (got ${h1})`);
      assert(reze.server.sha256("reze-selftest") === h1, "sha256 not deterministic");
      assert(
        typeof reze.server.hashPasswordPbkdf2 === "function",
        "reze.server.hashPasswordPbkdf2 missing"
      );
      assert(
        reze.server.hashPasswordPbkdf2("password", "salt", 2) ===
          "ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43",
        "hashPasswordPbkdf2 does not match the PBKDF2-HMAC-SHA-256 test vector"
      );
      if (typeof profiles.hashPassword === "function") {
        const hp = profiles.hashPassword("pw", "salt");
        assert(typeof hp === "string" && hp.length >= 32, "hashPassword produced a weak hash");
        assert(profiles.hashPassword("pw", "salt") === hp, "hashPassword not deterministic");
      }
      assert(typeof reze.server.writeFileAtomic === "function", "reze.server.writeFileAtomic missing");
      assert(typeof reze.server.listDir === "function", "reze.server.listDir missing");
      assert(typeof reze.server.deleteFile === "function", "reze.server.deleteFile missing");

      const dir = "addons/reze/data/reze_selftest_tmp";
      const file = `${dir}/profile_atomic_test.json`;
      const bak = `${file}.bak`;
      const PROF_A = "slft_prof_a";
      const PROF_B = "slft_prof_b";
      const DATA_ROOTS = ["addons/reze/data/profiles", "addons/reze/data/reze_profiles", "addons/reze/data"];
      let profFileB = null;
      let profFileBOriginal = null;

      function findFileByName(name) {
        for (const root of DATA_ROOTS) {
          let entries = [];
          try {
            entries = reze.server.listDir(root) || [];
          } catch (_e) {
            continue;
          }
          for (const e of entries) {
            if (String(e).includes(name)) return `${root}/${e}`;
          }
        }
        return null;
      }

      // Remove any .corrupt.* quarantine files / .bak sidecars / profiles_backups
      // entries that were created for our temporary slft_prof_* profiles during the test.
      function cleanQuarantineAndBackups() {
        for (const root of DATA_ROOTS) {
          let entries = [];
          try {
            entries = reze.server.listDir(root) || [];
          } catch (_e) {
            continue;
          }
          for (const e of entries) {
            const name = String(e);
            if (name.includes("slft_prof_") && (name.includes(".corrupt.") || name.includes(".bak"))) {
              try {
                reze.server.deleteFile(`${root}/${e}`);
              } catch (_e2) {}
            }
            if (name === "profiles_backups") {
              let backups = [];
              try {
                backups = reze.server.listDir(`${root}/${name}`) || [];
              } catch (_e2) {}
              for (const b of backups) {
                if (String(b).includes("slft_prof_")) {
                  try {
                    reze.server.deleteFile(`${root}/${name}/${b}`);
                  } catch (_e3) {}
                }
              }
            }
          }
        }
      }

      try {
        // --- atomic write + readback + listDir ---
        assert(reze.server.writeFileAtomic(file, JSON.stringify({ hello: "world", n: 42 })) === true, "writeFileAtomic failed");
        assert(reze.server.fileExists(file), "atomic-written file missing");
        const raw = reze.server.readFile(file);
        assert(raw && JSON.parse(raw).hello === "world", "atomic write readback mismatch");
        const listing = reze.server.listDir(dir);
        assert(
          Array.isArray(listing) && listing.some((n) => String(n).includes("profile_atomic_test.json")),
          "listDir did not list the temp file"
        );

        // --- corrupt main json, verify .bak recovery path on raw files ---
        assert(reze.server.writeFile(bak, JSON.stringify({ hello: "backup" })) === true, "writeFile(.bak) failed");
        assert(reze.server.writeFile(file, "{ this is not valid json") === true, "corrupt writeFile failed");
        let mainParsed = false;
        try {
          JSON.parse(reze.server.readFile(file));
          mainParsed = true;
        } catch (_e) {
          mainParsed = false;
        }
        assert(mainParsed === false, "corrupted file unexpectedly parsed as JSON");
        let recovered = null;
        try {
          recovered = JSON.parse(reze.server.readFile(bak));
        } catch (_e) {
          recovered = null;
        }
        assert(recovered && recovered.hello === "backup", ".bak recovery read failed");

        // --- temporary profiles via the Wave 1 profiles API ---
        const profA = profiles.createOrLoadProfileById(PROF_A, "TestA");
        const profB = profiles.createOrLoadProfileById(PROF_B, "TestB");
        assert(profA && (profA.profileId === PROF_A || profA.id === PROF_A), "createOrLoadProfileById(slft_prof_a) failed");
        assert(profB && (profB.profileId === PROF_B || profB.id === PROF_B), "createOrLoadProfileById(slft_prof_b) failed");
        const gotA = profiles.getProfileById(PROF_A);
        assert(gotA && (gotA.profileId === PROF_A || gotA.id === PROF_A), "getProfileById(slft_prof_a) failed");
        assert(typeof profiles.isProfileLocked(PROF_A) === "boolean", "isProfileLocked did not return boolean");

        // --- account auth bound to slft_prof_a ---
        const stamp = String(Math.floor(reze.server.gameTime * 1000) % 1000000);
        const u1 = `slft_a_${stamp}`;
        const pw = "pw-123456";
        const reg = profiles.registerProfileAccount(PROF_A, u1, pw);
        assert(reg !== false && !(reg && reg.ok === false), `registerProfileAccount failed: ${JSON.stringify(reg)}`);
        assert(profA.account.kdf === "pbkdf2-sha256", "registration did not select PBKDF2");
        assert(
          profiles.registerProfileAccount(PROF_A, `${u1}_2`, "pw-7654321").ok === false,
          "registerProfileAccount replaced an existing locked account"
        );
        profA.account.kdf = "";
        profA.account.iterations = 0;
        profA.account.salt = "legacy-selftest-salt";
        profA.account.passHash = reze.server.hashPassword(pw, profA.account.salt, 2000);
        profiles.saveProfileNow(profA);
        const bad = profiles.verifyAccountLogin(u1, "definitely-wrong-password");
        assert(bad === false || (bad && bad.ok === false), "verifyAccountLogin accepted a wrong password");
        const migrated = profiles.verifyAccountLogin(u1, pw);
        assert(
          migrated && migrated.ok &&
            migrated.profile.account.kdf === "pbkdf2-sha256" &&
            migrated.profile.account.iterations >= 100000,
          "legacy password hash was not migrated after successful login"
        );
        const migratedHash = migrated.profile.account.passHash;
        const rs = profiles.resetPassword(u1, "pw-654321");
        assert(rs === true || (rs && rs.ok !== false), "resetPassword failed");
        assert(
          profA.account.kdf === "pbkdf2-sha256" &&
            profA.account.iterations >= 100000 &&
            profA.account.passHash !== migratedHash,
          "resetPassword did not replace the migrated PBKDF2 hash"
        );

        // --- merge + leaderboard + full backup ---
        const merged = profiles.mergeProfiles(PROF_A, PROF_B);
        assert(merged !== false && !(merged && merged.ok === false), "mergeProfiles(slft_prof_a, slft_prof_b) failed");
        const lb = profiles.getLeaderboard();
        assert(Array.isArray(lb) || (lb && typeof lb === "object"), "getLeaderboard returned neither array nor object");
        const bakAll = profiles.backupAllProfiles();
        assert(bakAll !== false && !(bakAll && bakAll.ok === false), "backupAllProfiles failed");

        // --- corrupt slft_prof_b.json on disk: .bak recovery + .corrupt.* quarantine ---
        profFileB = findFileByName(`${PROF_B}.json`);
        if (profFileB) {
          const rootB = profFileB.slice(0, profFileB.lastIndexOf("/"));
          const bakB = `${profFileB}.bak`;
          profFileBOriginal = reze.server.readFile(profFileB);
          assert(profFileBOriginal !== null, "could not read original slft_prof_b.json");

          // Case 1: .bak sidecar present -> loadProfileFile must recover from it
          assert(reze.server.writeFile(profFileB, "{ corrupted !!!") === true, "corrupt profile file write failed");
          const loaded = profiles.loadProfileFile(PROF_B);
          assert(
            loaded && (loaded.profileId === PROF_B || loaded.ok !== false),
            "loadProfileFile did not recover slft_prof_b from .bak after on-disk corruption"
          );
          assert(reze.server.writeFileAtomic(profFileB, profFileBOriginal) === true, "restore of slft_prof_b.json failed");

          // Case 2: no .bak sidecar -> corrupt file must be quarantined as .corrupt.*
          const hadBak = reze.server.fileExists(bakB);
          if (hadBak) {
            try {
              reze.server.deleteFile(bakB);
            } catch (_e) {}
          }
          assert(reze.server.writeFile(profFileB, "{ corrupted again !!!") === true, "second corrupt write failed");
          profiles.loadProfileFile(PROF_B); // expected to fail/quarantine without .bak
          let entriesB = [];
          try {
            entriesB = reze.server.listDir(rootB) || [];
          } catch (_e) {}
          const quarantine = entriesB.filter((e) => String(e).includes(".corrupt.") && String(e).includes(PROF_B));
          assert(quarantine.length >= 1, `expected .corrupt.* quarantine for ${PROF_B}.json, dir listing: ${entriesB.join(",")}`);

          // restore original content (+ .bak sidecar) and verify clean load
          assert(reze.server.writeFileAtomic(profFileB, profFileBOriginal) === true, "final restore of slft_prof_b.json failed");
          if (hadBak) {
            try {
              reze.server.writeFileAtomic(bakB, profFileBOriginal);
            } catch (_e) {}
          }
          const loaded3 = profiles.loadProfileFile(PROF_B);
          assert(loaded3 && (loaded3.profileId === PROF_B || loaded3.ok !== false), "loadProfileFile failed after restore");
        }

        return `sha256+atomic+bak-recovery+auth+merge+backup ok${profFileB ? " (+disk .bak/.corrupt quarantine)" : ""}`;
      } finally {
        try {
          cleanQuarantineAndBackups();
        } catch (_e) {}
        try {
          if (profFileB && profFileBOriginal !== null) reze.server.writeFileAtomic(profFileB, profFileBOriginal);
        } catch (_e) {}
        try {
          if (profFileB) reze.server.deleteFile(`${profFileB}.bak`);
        } catch (_e) {}
        try {
          reze.server.deleteFile(file);
        } catch (_e) {}
        try {
          reze.server.deleteFile(bak);
        } catch (_e) {}
        try {
          profiles.deleteProfileById(PROF_A);
        } catch (_e) {}
        try {
          profiles.deleteProfileById(PROF_B);
        } catch (_e) {}
        try {
          cleanQuarantineAndBackups();
        } catch (_e) {}
        try {
          profiles.rebuildIndex();
        } catch (_e) {}
      }
    })
  );

  record(
    runSync("profiles_pbkdf2_async_exports", () => {
      assert(
        typeof reze.server.hashPasswordPbkdf2Async === "function",
        "reze.server.hashPasswordPbkdf2Async missing"
      );
      assert(
        typeof profiles.registerProfileAccountAsync === "function" &&
          typeof profiles.verifyAccountLoginAsync === "function" &&
          typeof profiles.registerAccountAsync === "function" &&
          typeof profiles.loginAccountAsync === "function" &&
          typeof profiles.resetPasswordAsync === "function" &&
          typeof profiles.changePasswordAsync === "function",
        "profiles.*Async exports missing"
      );
      return "hashPasswordPbkdf2Async + 6 profiles.*Async exports present";
    })
  );

  // Fire async PBKDF2 + auth + queue-bound checks so they complete on the
  // worker thread before async_runtime.js prints the standalone summary.
  if (typeof reze.server.hashPasswordPbkdf2Async === "function") {
    const ASYNC_PROF = "slft_prof_async";
    const asyncUser = `slft_as_${String(Math.floor(reze.server.gameTime * 1000) % 1000000)}`;
    const asyncPw = "async-pw-123456";
    const vectorPromise = reze.server.hashPasswordPbkdf2Async("password", "salt", 2);
    const flood = [];
    for (let i = 0; i < 33; i++) {
      flood.push(
        reze.server
          .hashPasswordPbkdf2Async("flood-pw", "flood-salt", 10000)
          .then(
            () => ({ ok: true }),
            (err) => ({ ok: false, err: String(err) })
          )
      );
    }

    Promise.all([vectorPromise, Promise.all(flood)])
      .then(async ([vec, floodRes]) => {
        assert(
          vec === "ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43",
          `hashPasswordPbkdf2Async vector mismatch (got ${vec})`
        );
        const queueFullCount = floodRes.filter(
          (r) => !r.ok && r.err === "pbkdf2_queue_full"
        ).length;
        assert(
          queueFullCount >= 1,
          `expected >=1 pbkdf2_queue_full rejection when submitting 34 concurrent jobs (got ${queueFullCount})`
        );

        const prof = profiles.createOrLoadProfileById(ASYNC_PROF, "AsyncTest");
        assert(prof && prof.profileId === ASYNC_PROF, "createOrLoadProfileById(slft_prof_async) failed");
        const regP1 = profiles.registerProfileAccountAsync(ASYNC_PROF, asyncUser, asyncPw);
        const regP2 = profiles.registerProfileAccountAsync(ASYNC_PROF, `${asyncUser}_dup`, asyncPw);
        const [r1, r2] = await Promise.all([regP1, regP2]);
        assert(r1 && r1.ok === true, `registerProfileAccountAsync failed: ${JSON.stringify(r1)}`);
        assert(r2 && r2.ok === false, "concurrent duplicate registerProfileAccountAsync succeeded");

        const bad = await profiles.verifyAccountLoginAsync(asyncUser, "wrong-async-pw");
        assert(bad && bad.ok === false, "verifyAccountLoginAsync accepted wrong password");
        const good = await profiles.verifyAccountLoginAsync(asyncUser, asyncPw);
        assert(good && good.ok === true, `verifyAccountLoginAsync failed: ${JSON.stringify(good)}`);
        const rs = await profiles.resetPasswordAsync(asyncUser, "async-pw-654321");
        assert(rs && rs.ok === true, `resetPasswordAsync failed: ${JSON.stringify(rs)}`);
        const afterReset = await profiles.verifyAccountLoginAsync(asyncUser, "async-pw-654321");
        assert(afterReset && afterReset.ok === true, "verifyAccountLoginAsync failed after resetPasswordAsync");

        runner.pass(
          "profiles_pbkdf2_async_and_queue_bound",
          `vector=ok queueFull=${queueFullCount} authAsync=ok`
        );
        record(true);
      })
      .catch((err) => {
        runner.fail("profiles_pbkdf2_async_and_queue_bound", err instanceof Error ? err.message : String(err));
        record(false);
      })
      .finally(() => {
        try {
          profiles.deleteProfileById(ASYNC_PROF);
        } catch (_e) {}
        try {
          profiles.rebuildIndex();
        } catch (_e) {}
      });
  }

}
