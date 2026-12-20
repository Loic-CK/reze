---
name: reze-diff-critic
description: >-
  Automatic token-efficient 1-shot fresh-context code review of a git diff or branch.
  Auto-trigger before committing or reporting done on any non-trivial feature, fix,
  or MR (>1 file or runtime/security/CI code) — do not wait for the user to ask or
  spin up multi-agent swarms on routine work.
---

# ReZE Automatic 1-Shot Diff Critic

An authoring agent has confirmation bias toward code it just wrote. **Automatically** run **one** fresh read-only review pass before committing or reporting done on any non-trivial change — never ask the user to remember or run review commands.

## 1. How to Run (Pick Your Agent Runtime)
- **Antigravity:** Invoke one read-only `research` subagent (prefer `Model: "flash"` if available) with only `git diff --stat` + `git diff` (or `main..HEAD`).
- **Claude Code:** Invoke one read-only `Explore` / review subagent on a fast model (e.g., `haiku`) with only `git diff --stat` + `git diff`.
- **OpenCode / Codex (or no subagents):** Run `git diff --stat && git diff` and execute a strict isolated self-audit against the 6-item checklist below, checking every changed hunk objectively.

## 2. Prompt / Checklist
Instruct the critic: *"Review strictly read-only against the 6-item ReZE checklist. Do not edit files. Return at most 10 concise `file:line` bullets ranked by severity (`P0`/`P1`/`P2`), or `CLEAN` if no real issues exist."*

1. **Main-thread blocking:** Any sync `::fsync`, PBKDF2, heavy I/O, or per-event heap allocation on the 1000 Hz HLDS loop?
2. **Lifecycle & teardown:** Any leaked listener/timer/config hook, missing `cleanup()`/`restore()`, `PT_NEVER` unjoined thread, or `JSValue` freed after `JS_FreeContext`?
3. **Trust boundaries & TOCTOU:** Any raw `open()`/`islink`+`open`, missing `O_NOFOLLOW`/`fstat(S_ISREG)`/size cap, command injection, unauthenticated crypto, or `testMode` reward leak?
4. **Silent failures & poison pills:** Any swallowed exception leaving `.inflight`/temp files stranded, silent unlink on error, false-green `/readyz`, or exit `0` on build failure?
5. **Doc, schema & CI parity:** Any stale doc/comment contradicting code, un-uploaded CI artifact, mutable CI tag, or missing `CHANGELOG.md` entry?
6. **Test honesty & ratchet:** Any brittle exact-name source-grep test replacing a real behavioral/compiled invariant? Any bug fix missing a regression test or structural invariant rule?

## 3. Acting on Output
- Fix every `P0` and `P1` item before committing, and apply the **Ratchet Rule** (1 regression test + 1 invariant rule in `scripts/check_arch_invariants.py` or `.ast-grep/` if structural).
- Reserve full multi-agent swarms strictly for rare repo-wide audits or large cross-cutting migrations.
