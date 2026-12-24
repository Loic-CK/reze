"""Regression tests for the client ShowMenu latch fix (menu lifecycle).

Covers two layers:
- C++ bridge invariants: the client menu close (ShowMenu keys=0 plus
  m_iMenu = Menu_OFF) must be sent on menu timeout, after a menu choice with
  no replacement menu, on round restart, on player kill, and before MOTD, so
  slots 1-5 are not swallowed while a menu is latched.
- JS addon cleanup: weapons.js must cancel pending spawn menu timers and
  call p.closeMenu() when a connected human is infected, and cancel all
  pending spawn menu timers on round_start.
"""

import pathlib
import re
import shutil
import subprocess
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
BRIDGE = ROOT / "native" / "src" / "bridge"


def _read(path):
    return path.read_text(encoding="utf-8")


def _function_body(source, signature):
    """Extract the braced body of the function whose declaration contains
    `signature` (naive brace matching; sufficient for these bridge files)."""
    idx = source.find(signature)
    if idx < 0:
        raise AssertionError(f"function not found: {signature}")
    start = source.find("{", idx)
    depth = 0
    for i in range(start, len(source)):
        if source[i] == "{":
            depth += 1
        elif source[i] == "}":
            depth -= 1
            if depth == 0:
                return source[start : i + 1]
    raise AssertionError(f"unbalanced braces for: {signature}")


class BridgeMenuCloseInvariantTests(unittest.TestCase):
    def test_tick10hz_timeout_closes_client_menu_not_silent(self):
        src = _read(BRIDGE / "regame_lifecycle.cpp")
        body = _function_body(src, "void OnBridgeTick10Hz(double gameTime)")
        self.assertIn("ClosePlayerMenu(id)", body)
        self.assertNotIn("CloseMenuSlotSilent", body)

    def test_menu_choice_without_replacement_closes_client_menu(self):
        src = _read(BRIDGE / "regame_lifecycle.cpp")
        body = _function_body(src, "bool HandlePlayerMenuChoice(int id, int slot)")
        # After a choice/exit, if the JS callback opened no replacement menu,
        # the client menu close must still be sent.
        self.assertRegex(body, r"if \(!g_PlayerMenus\[id\]\.active\) \{\s*SendCloseMenuToClient\(id\);")

    def test_restart_round_and_killed_close_active_menus(self):
        src = _read(BRIDGE / "regame_hooks.cpp")
        restart = _function_body(src, "void Hook_CSGameRules_RestartRound(")
        self.assertIn("ClosePlayerMenu(id)", restart)
        killed = _function_body(src, "void Hook_CBasePlayer_Killed(")
        self.assertIn("ClosePlayerMenu(victim)", killed)

    def test_showvgui_supercede_resets_m_iMenu_off(self):
        src = _read(BRIDGE / "regame_hooks.cpp")
        body = _function_body(src, "void Hook_ShowVGUIMenu(")
        self.assertRegex(body, r"m_iMenu\s*=\s*Menu_OFF")

    def test_motd_closes_menu_first_and_close_resets_m_iMenu_off(self):
        net = _read(BRIDGE / "engine_network.cpp")
        motd = _function_body(net, "bool ShowPlayerMotd(int target, const char* title, const char* content)")
        self.assertIn("ClosePlayerMenu(target)", motd)
        self.assertLess(motd.index("ClosePlayerMenu(target)"), motd.index("pfnWriteByte"))
        # ClosePlayerMenu must route through the client-close helper, which
        # resets m_iMenu = Menu_OFF and sends ShowMenu with keys=0.
        close = _function_body(net, "void ClosePlayerMenu(int target)")
        self.assertIn("CloseMenuSlotSilent(target)", close)
        self.assertIn("SendCloseMenuToClient(target)", close)
        support = _read(BRIDGE / "regame_support.cpp")
        send_close = _function_body(support, "void SendCloseMenuToClient(int target)")
        self.assertRegex(send_close, r"m_iMenu\s*=\s*Menu_OFF")
        self.assertIn("pfnWriteShort(0)", send_close)


NODE_STUBS = r"""
const clearedTimers = [];
const pendingTimers = new Map();
let nextTimerId = 1;
const coreHandlers = new Map();
const players = new Map();
const reze = {
  GiveType: { Replace: 1, Append: 2 },
  GrenadeSlot: { HE: 1, Flash: 2 },
  entities: { getWeaponIdByName: () => 0 },
  clearTimer: (id) => clearedTimers.push(id),
  setTimeout: (cb) => { const id = nextTimerId++; pendingTimers.set(id, cb); return id; },
  on: () => {},
  players: { byId: (id) => players.get(id) },
};
const cfg = { getDomain: () => ({}), get: (_k, d) => d, getBool: (_k, d) => d, onReload: () => {} };
const core = {
  Team: { HUMAN: 1, ZOMBIE: 2 },
  HumanReason: { SPAWN: 0 },
  isHuman: () => true,
  on: (name, fn) => coreHandlers.set(name, fn),
};
const i18n = { t: (_id, key) => key };
const CSW_FLASHBANG = 25, CSW_HEGRENADE = 4, CSW_P228 = 1;
const combat = { setPlayerGrenade: () => {} };
const shop = { setCanChooseGunsProvider: () => {}, registerMainMenuAction: () => {} };
const clearCustomWeaponSlot = () => {};
const getPlayerMateria = () => null;
const createSubscriptions = () => {
  const unsubs = [];
  return {
    track(fn) {
      if (typeof fn === "function") unsubs.push(fn);
      return fn;
    },
    drain() {
      while (unsubs.length > 0) unsubs.pop()();
    },
  };
};
"""

NODE_TEST_BODY = r"""
initWeapons();
assert.ok(coreHandlers.has("infect_post"), "infect_post handler registered");
assert.ok(coreHandlers.has("round_start_pre"), "round_start_pre handler registered");

function makeHuman(id) {
  const p = {
    id, connected: true, alive: true, bot: false,
    removedSlots: [], closedMenus: 0,
    removeSlot(slot) { this.removedSlots.push(slot); },
    closeMenu() { this.closedMenus++; },
    chat() {},
  };
  players.set(id, p);
  return p;
}

// Spawn of a human schedules a pending auto-open menu timer.
const p5 = makeHuman(5);
coreHandlers.get("player_spawn_post")({ id: 5, player: p5, team: core.Team.HUMAN });
assert.equal(pendingTimers.size, 1, "spawn scheduled one pending menu timer");
const [timerId] = pendingTimers.keys();

// Infection of a connected human cancels the pending timer AND closes the menu.
coreHandlers.get("infect_post")({ victim: 5 });
assert.deepEqual(clearedTimers, [timerId], "infect_post cancelled the pending spawn menu timer");
assert.equal(p5.closedMenus, 1, "infect_post called p.closeMenu() on the human");

// Infection of a bot must NOT call closeMenu (and has no timer to cancel).
const bot7 = makeHuman(7);
bot7.bot = true;
coreHandlers.get("infect_post")({ victim: 7 });
assert.equal(bot7.closedMenus, 0, "no closeMenu for bots");
assert.equal(clearedTimers.length, 1, "no extra timer cancelled for bot");

// round_start_pre cancels every pending spawn menu timer from the previous round
// without cancelling the new round's post-spawn timers.
const p9 = makeHuman(9);
coreHandlers.get("player_spawn_post")({ id: 5, player: p5, team: core.Team.HUMAN });
coreHandlers.get("player_spawn_post")({ id: 9, player: p9, team: core.Team.HUMAN });
assert.equal(pendingTimers.size, 3, "two new pending timers scheduled");
const before = clearedTimers.length;
coreHandlers.get("round_start_pre")();
assert.equal(clearedTimers.length, before + 2, "round_start_pre cancelled all pending spawn menu timers");

console.log("PASS: weapons.js cancels spawn menu timers and closes menus on infect_post/round_start_pre");
"""


class WeaponsMenuCleanupTests(unittest.TestCase):
    def test_weapons_js_infection_and_round_start_cleanup(self):
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node.js is required for the weapons.js menu cleanup test")
        src = _read(ROOT / "native" / "scripts" / "addons" / "weapons.js")
        # Strip the real import lines (NODE_STUBS replaces them), then append tests.
        module_source = (
            'import assert from "node:assert/strict";\n'
            + NODE_STUBS
            + re.sub(r"^import[^\n]*\n", "", src, flags=re.MULTILINE)
            + NODE_TEST_BODY
        )
        url = "data:text/javascript;base64," + __import__("base64").b64encode(
            module_source.encode("utf-8")
        ).decode("ascii")
        harness = f'const m = await import("{url}");\n'
        result = subprocess.run(
            [node, "--no-warnings", "--input-type=module", "--eval", harness],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("PASS:", result.stdout)

    def test_weapons_js_source_registers_cleanup_handlers(self):
        src = _read(ROOT / "native" / "scripts" / "addons" / "weapons.js")
        self.assertRegex(src, re.compile(r'core\.on\("infect_post"'))
        self.assertRegex(src, re.compile(r'core\.on\("round_start_pre"'))
        self.assertIn("closeMenu?.()", src)


if __name__ == "__main__":
    unittest.main()
