#!/usr/bin/env python3
"""Unit & contract tests for Modder QoL Phase 3."""

import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest

REPO_ROOT = Path(__file__).resolve().parents[1]
TESTING_MJS = REPO_ROOT / "scripts" / "modder" / "testing.mjs"
REZE_MOD_PY = REPO_ROOT / "scripts" / "reze_mod.py"


class ModderPhase3Tests(unittest.TestCase):
    def test_offline_runtime_and_hot_reload(self):
        script = f"""
import assert from "node:assert/strict";
import {{ createTestRuntime }} from {json.dumps(TESTING_MJS.as_uri())};

const rt = await createTestRuntime();
try {{
  let hookCalls = 0;
  let cleanupCalls = 0;
  let timerFired = 0;
  let reloadEvents = 0;

  await rt.loadPlugin({{
    id: "phase3_sim",
    version: "1.0.0",
    configSchema: {{
      type: "object",
      properties: {{
        bonusDamage: rt.sdk.config.rules.number(),
        modelPath: rt.sdk.config.rules.string(),
      }},
    }},
    setup(ctx) {{
      ctx.config.onReload(() => {{
        reloadEvents += 1;
      }});
      ctx.on("player_spawn", () => {{
        hookCalls += 1;
      }});
      ctx.on("player_take_damage", (ev) => {{
        const bonus = ctx.config.getFloat("bonusDamage", 10);
        ev.damage += bonus;
        if (ev.cancelRequested) ev.cancel();
      }});
      ctx.setInterval(() => {{
        timerFired += 1;
      }}, 500);
      ctx.registerCommand({{
        id: "phase3_sim.ping",
        chat: "pingme",
        console: "reze_pingme",
        server: true,
        team: "human",
        aliveOnly: true,
        cooldown: 5.0,
        handler(cmd) {{
          if (cmd.source === "server") {{
            cmd.reply("pong:server:" + cmd.args.join(","));
            return true;
          }}
          const n = (ctx.state.get("pings") || 0) + 1;
          ctx.state.set("pings", n);
          cmd.reply(`pong:${{cmd.source}}:${{n}}`);
          return true;
        }},
      }});
    }},
    snapshot(ctx) {{
      ctx.state.set("snap", (ctx.state.get("snap") || 0) + 1);
    }},
    restore(ctx) {{
      ctx.state.set("restored", ctx.state.get("snap"));
    }},
    cleanup() {{
      cleanupCalls += 1;
    }},
  }}, {{
    config: {{ bonusDamage: 25, modelPath: "models/reze/custom.mdl" }},
  }});

  // Map start precache window opens & closes cleanly
  rt.mapStart("ze_phase3_test");
  const precacheBefore = rt.sdk.assets.declare({{ models: ["models/v_knife.mdl"] }});
  assert.equal(precacheBefore.models[0].deferred, true, "window closed after mapStart finishes");

  // Add players & test commands + gating
  const human = rt.addPlayer({{ id: 1, name: "Human", team: rt.CsTeam.CT, alive: true }});
  const zombie = rt.addPlayer({{ id: 2, name: "Zombie", team: rt.CsTeam.Terrorist, alive: true }});
  rt.spawn(human);
  assert.equal(hookCalls, 1);

  const chat1 = rt.chat(human, "/pingme");
  assert.equal(chat1.replies[0], "pong:chat:1");

  // Cooldown should block immediate second chat trigger
  const chat2 = rt.chat(human, "!pingme");
  assert.match(chat2.replies[0], /Please wait/i);

  // Team gate blocks zombie
  const zChat = rt.chat(zombie, "/pingme");
  assert.match(zChat.replies[0], /human/i);

  // Advance clock past cooldown & fire 500ms interval ticks (6000ms -> 12 ticks)
  rt.advanceTime(6000);
  assert.equal(timerFired, 12);

  const conRes = rt.console(human, "reze_pingme");
  assert.equal(conRes.replies[0].trim(), "pong:console:2");

  const srvPrints = rt.serverCommand("reze_pingme", ["alpha", "beta"]);
  assert.match(srvPrints[0], /pong:server:alpha,beta/);

  // Damage mutation and cancellation
  const dmg1 = rt.damage(zombie, human, 50);
  assert.equal(dmg1.damage, 75);
  assert.equal(dmg1.cancelled, false);
  const dmg2 = rt.damage(zombie, human, 50, {{ cancelRequested: true }});
  assert.equal(dmg2.cancelled, true);

  // Reload config notifies listener and updates values
  rt.reloadConfig({{ "custom/phase3_sim.json": {{ bonusDamage: 40 }} }});
  assert.equal(reloadEvents, 1);
  assert.equal(rt.damage(zombie, human, 10).damage, 50);

  // Hot-reload runs snapshot -> cleanup -> setup -> restore without leaking listeners/timers
  await rt.hotReload();
  assert.equal(cleanupCalls, 1);
  assert.equal(rt.mock.state.get("plugin.phase3_sim.restored"), 1);

  rt.spawn(human);
  assert.equal(hookCalls, 2, "must not duplicate player_spawn listener across hotReload");
  rt.advanceTime(500);
  assert.equal(timerFired, 13, "must not duplicate 500ms timer across hotReload");
}} finally {{
  rt.dispose();
}}
"""
        proc = subprocess.run(
            ["node", "--input-type=module", "-e", script],
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, f"stderr:\n{proc.stderr}\nstdout:\n{proc.stdout}")

    def _make_temp_workspace(self) -> Path:
        tmp = Path(tempfile.mkdtemp(prefix="reze_phase3_ws_"))
        self.addCleanup(shutil.rmtree, tmp, True)

        (tmp / "native" / "scripts" / "custom").mkdir(parents=True)
        for sub in ("core", "modules", "addons", "sdk", "types", "tests"):
            os.symlink(REPO_ROOT / "native" / "scripts" / sub, tmp / "native" / "scripts" / sub)
        os.symlink(REPO_ROOT / "native" / "scripts" / "main.js", tmp / "native" / "scripts" / "main.js")

        (tmp / "configs" / "reze" / "custom").mkdir(parents=True)
        os.symlink(REPO_ROOT / "configs" / "schemas", tmp / "configs" / "schemas")
        shutil.copy2(REPO_ROOT / "configs" / "reze" / "core.json", tmp / "configs" / "reze" / "core.json")

        (tmp / "scripts").mkdir(parents=True)
        os.symlink(REPO_ROOT / "scripts" / "modder", tmp / "scripts" / "modder")
        os.symlink(REPO_ROOT / "scripts" / "check_js_modules.py", tmp / "scripts" / "check_js_modules.py")
        (tmp / "tests" / "custom").mkdir(parents=True)
        return tmp

    def test_reze_mod_cli_scaffold_check_test_list_watch(self):
        ws = self._make_temp_workspace()
        templates = ("basic", "shop-item", "command", "boss-ability", "hud-widget")

        for idx, tmpl in enumerate(templates):
            pid = f"sample_{idx}_{tmpl.replace('-', '_')}"
            proc = subprocess.run(
                ["python3", str(REZE_MOD_PY), "--root", str(ws), "new", pid, "--template", tmpl],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr + proc.stdout)
            self.assertTrue((ws / "native" / "scripts" / "custom" / f"{pid}.js").is_file())
            self.assertTrue((ws / "configs" / "reze" / "custom" / f"{pid}.json").is_file())
            self.assertTrue((ws / "tests" / "custom" / f"{pid}.test.mjs").is_file())

        check_proc = subprocess.run(
            ["python3", str(REZE_MOD_PY), "--root", str(ws), "check", "--json"],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(check_proc.returncode, 0, check_proc.stderr + check_proc.stdout)
        summary = json.loads(check_proc.stdout)
        self.assertTrue(summary["ok"])
        self.assertEqual(summary["errors"], [])
        self.assertGreaterEqual(summary["checked"]["js_syntax"], 10)

        test_proc = subprocess.run(
            ["python3", str(REZE_MOD_PY), "--root", str(ws), "test"],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(test_proc.returncode, 0, test_proc.stderr + test_proc.stdout)

        list_proc = subprocess.run(
            ["python3", str(REZE_MOD_PY), "--root", str(ws), "list"],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(list_proc.returncode, 0, list_proc.stderr)
        for idx, tmpl in enumerate(templates):
            pid = f"sample_{idx}_{tmpl.replace('-', '_')}"
            self.assertIn(pid, list_proc.stdout)

        watch_proc = subprocess.run(
            ["python3", str(REZE_MOD_PY), "--root", str(ws), "watch", "--once"],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(watch_proc.returncode, 0, watch_proc.stderr + watch_proc.stdout)

    def test_reze_mod_check_catches_quickjs_traps_and_bad_json(self):
        ws = self._make_temp_workspace()

        bad_js = ws / "native" / "scripts" / "custom" / "bad_plugin.js"
        bad_js.write_text(
            'import fs from "node:fs";\n'
            'const r = require("x");\n'
            'setTimeout(() => {}, 100);\n',
            encoding="utf-8",
        )
        (ws / "configs" / "reze" / "custom" / "broken.json").write_text("{bad json", encoding="utf-8")
        (ws / "native" / "scripts" / "custom" / "plugins.json").write_text(
            json.dumps({"unknownKey": True}),
            encoding="utf-8",
        )

        proc = subprocess.run(
            ["python3", str(REZE_MOD_PY), "--root", str(ws), "check", "--json"],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertNotEqual(proc.returncode, 0)
        result = json.loads(proc.stdout)
        joined = "\n".join(result["errors"])
        self.assertIn("node:fs", joined)
        self.assertIn("require()", joined)
        self.assertIn("bare global setTimeout()", joined)
        self.assertIn("plugin entrypoint", joined)
        self.assertIn("invalid JSON", joined)
        self.assertIn("unknownKey", joined)

    def test_cookbook_and_docs_integrity(self):
        agents_md = REPO_ROOT / "native" / "scripts" / "custom" / "AGENTS.md"
        cookbook_md = REPO_ROOT / "docs" / "MODDING_COOKBOOK.md"
        guide_md = REPO_ROOT / "docs" / "MODDING_GUIDE.md"

        self.assertTrue(agents_md.is_file())
        self.assertTrue(cookbook_md.is_file())
        self.assertTrue(guide_md.is_file())

        cookbook_src = cookbook_md.read_text(encoding="utf-8")
        js_blocks = re.findall(r"```js\n(.*?)```", cookbook_src, flags=re.S)
        self.assertGreaterEqual(len(js_blocks), 10, "Cookbook must include all 10 JS recipes")

        for idx, block in enumerate(js_blocks, start=1):
            proc = subprocess.run(
                ["node", "--input-type=module", "--check"],
                input=block.encode("utf-8"),
                capture_output=True,
                check=False,
            )
            self.assertEqual(
                proc.returncode,
                0,
                f"Cookbook JS block #{idx} failed syntax check:\n{proc.stderr.decode('utf-8', errors='replace')}",
            )


if __name__ == "__main__":
    unittest.main()
