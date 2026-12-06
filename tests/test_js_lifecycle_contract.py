import pathlib
import subprocess
import unittest


ROOT = pathlib.Path(__file__).resolve().parents[1]


class JsLifecycleContractTests(unittest.TestCase):
    def test_registry_behavior(self):
        script = r"""
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const source = readFileSync("native/scripts/core/lifecycle.js", "utf8");
const url = `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
const { createLifecycleRegistry } = await import(url);

{
  const registry = createLifecycleRegistry();
  const calls = [];
  registry.register({
    id: "dependent",
    dependencies: ["base"],
    initialize: () => calls.push("dependent:init"),
  });
  registry.register({
    id: "base",
    dependencies: [],
    initialize: () => calls.push("base:init"),
  });
  registry.initializeAll();
  registry.initializeAll();
  assert.deepEqual(calls, ["base:init", "dependent:init"]);
  assert.throws(
    () => registry.register({ id: "base", initialize: () => {} }),
    /Duplicate lifecycle module/
  );
}

{
  const registry = createLifecycleRegistry();
  const calls = [];
  const snapshots = new Map([["base", "before"]]);
  registry.register({
    id: "base",
    dependencies: [],
    initialize: () => calls.push("init"),
    snapshot: () => {
      calls.push("snapshot");
      snapshots.set("base", "persisted");
    },
    restore: () => {
      calls.push(`restore:${snapshots.get("base")}`);
      snapshots.delete("base");
    },
  });
  registry.initializeAll();
  assert.equal(registry.snapshotAll(), 1);
  assert.equal(registry.restoreAll(), 1);
  assert.equal(registry.restoreAll(), 0);
  assert.deepEqual(calls, ["init", "snapshot", "restore:persisted"]);
}

{
  const registry = createLifecycleRegistry();
  const calls = [];
  registry.register({
    id: "base",
    dependencies: [],
    initialize: () => calls.push("base:init"),
    cleanup: () => calls.push("base:cleanup"),
  });
  registry.register({
    id: "broken",
    dependencies: ["base"],
    initialize: () => {
      calls.push("broken:init");
      throw new Error("candidate rejected");
    },
    cleanup: () => calls.push("broken:cleanup"),
  });
  assert.throws(() => registry.initializeAll(), /candidate rejected/);
  assert.deepEqual(
    calls,
    ["base:init", "broken:init", "broken:cleanup", "base:cleanup"]
  );
  assert.equal(
    registry.diagnostics().modules.every((module) => !module.initialized),
    true
  );
  assert.match(
    registry.diagnostics().modules.find((module) => module.id === "broken").error,
    /candidate rejected/
  );
}
"""
        result = subprocess.run(
            [
                "node",
                "--input-type=module",
                "--eval",
                script,
            ],
            cwd=ROOT,
            text=True,
            capture_output=True,
            check=False,
        )
        self.assertEqual(result.returncode, 0, result.stderr or result.stdout)

    def test_migrated_modules_use_the_registry_surface(self):
        main = (ROOT / "native/scripts/main.js").read_text()
        migrated = [
            ROOT / "native/scripts/core/engine/runtime.js",
            ROOT / "native/scripts/modules/combat/lifecycle.js",
            ROOT / "native/scripts/modules/economy/listeners.js",
            ROOT / "native/scripts/modules/profiles/runtime.js",
            ROOT / "native/scripts/modules/shop.js",
            ROOT / "native/scripts/addons/rpg/web.js",
        ]
        migrated_source = "\n".join(path.read_text() for path in migrated)

        for module_id in ("core", "combat", "profiles", "economy", "shop", "rpg"):
            self.assertIn(f'id: "{module_id}"', main)
        self.assertIn("stackLifecycle.initializeAll()", main)
        self.assertIn("stackLifecycle.snapshotAll()", main)
        self.assertIn("stackLifecycle.restoreAll()", main)
        self.assertIn("stackLifecycle.cleanupAll()", main)
        self.assertNotIn('reze.on("prepare_reload"', migrated_source)
        self.assertNotIn('reze.on("after_reload"', migrated_source)
        self.assertNotIn('reze.on("before_reload"', migrated_source)


if __name__ == "__main__":
    unittest.main()
