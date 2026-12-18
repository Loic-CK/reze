import { runBossLifecycleTests } from "./bosses_lifecycle.js";
import { runBossObjectivesTests } from "./bosses_objectives.js";
import { runBossAiTests } from "./bosses_ai.js";

export function runBossTests(runner) {
  runBossLifecycleTests(runner);
  runBossObjectivesTests(runner);
  runBossAiTests(runner);
}
