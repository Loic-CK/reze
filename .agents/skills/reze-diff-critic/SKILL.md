---
name: reze-diff-critic
description: >-
  Token-efficient 1-shot fresh-context code review of a git diff or branch.
  Use instead of spinning up multi-agent swarms on routine features, fixes, or MRs.
---

# ReZE 1-Shot Diff Critic

An authoring agent has confirmation bias toward code it just wrote. Instead of running a multi-agent swarm for routine changes, delegate **one** fresh read-only review pass (e.g., `research` subagent on a fast model such as `flash`) containing **only** the diff and the checklist below.

## 1. Input to Give the Critic
```bash
git diff --stat
git diff
```
Pass the diff (or branch diff `main..HEAD`) plus: *"Review strictly read-only against the 6-item ReZE checklist. Do not edit files. Return at most 10 concise `file:line` bullets ranked by severity (`P0`/`P1`/`P2`), or `CLEAN` if no real issues exist."*

## 2. 6-Item Checklist
1. **Main-thread blocking:** Any sync `::fsync`, PBKDF2, heavy I/O, or per-event heap allocation on the 1000 Hz HLDS loop?
2. **Lifecycle & teardown:** Any leaked listener/timer/config hook, missing `cleanup()`/`restore()`, `PT_NEVER` unjoined thread, or `JSValue` freed after `JS_FreeContext`?
3. **Trust boundaries & TOCTOU:** Any raw `open()`/`islink`+`open`, missing `O_NOFOLLOW`/`fstat(S_ISREG)`/size cap, command injection, unauthenticated crypto, or `testMode` reward leak?
4. **Silent failures & poison pills:** Any swallowed exception leaving `.inflight`/temp files stranded, silent unlink on error, false-green `/readyz`, or exit `0` on build failure?
5. **Doc, schema & CI parity:** Any stale doc/comment contradicting code, un-uploaded CI artifact, mutable CI tag, or missing `CHANGELOG.md` entry?
6. **Test honesty & ratchet:** Any brittle exact-name source-grep test replacing a real behavioral/compiled invariant? Any new rule/bug missing a deterministic regression test?

## 3. Acting on Output
- Fix every `P0` and `P1` item, plus add 1 regression test or AST invariant rule (`scripts/check_arch_invariants.py`) so the class of bug cannot recur.
- Reserve full multi-agent swarms strictly for rare repo-wide audits or large cross-cutting migrations.
