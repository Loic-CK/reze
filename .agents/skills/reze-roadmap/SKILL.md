---
name: reze-roadmap
description: >-
  Continue working on the ReZE CS 1.6 Zombie Escape roadmap automatically.
  Activate whenever the user says "continue working on the roadmap", "work on
  the roadmap", "next roadmap item", "implement <roadmap-id>", or asks to
  promote the next ReZE milestone. Picks the next unblocked spec-ready item
  from roadmap/roadmap.json, executes strictly per its Just-in-Time spec on a
  feat/<id> branch, runs AGENTS.md §3 verification, and opens a GitHub PR.
---

# ReZE Roadmap Execution Workflow

Use this runbook whenever the user asks to continue working on the ReZE roadmap (either generically or naming a specific item ID).

## 1. Locate Repository & Pick Target Item

1. Work inside the ReZE repository root (current workspace if it contains `roadmap/roadmap.json`; otherwise locate the local `reze` checkout, e.g. `~/Dev/reze`). If the spec calls for coordinated website updates, also locate the sibling `reze-website` checkout.
2. Read `AGENTS.md` and `docs/GITOPS.md` before changing any files.
3. Determine the target roadmap item:
   - If the user named a specific `<id>` or GitHub `#<issue>`, select that item from `roadmap/roadmap.json`.
   - Otherwise, run:
     ```bash
     python3 -B scripts/generate_roadmap.py --next
     ```
     to deterministically select the next unblocked `spec-ready` item in the earliest active milestone (or detect when the current milestone is waiting on PRs/playtest or ready to promote the next milestone).
4. Verify git working tree is clean on `main` (`git status`, `git pull --ff-only origin main`) before creating a branch. Stop and report if unrelated uncommitted work blocks switching branches.

## 2. Respect the Just-in-Time Spec Gate

- If the selected item has `spec_path` set (`status: "spec-ready"`):
  - Read `roadmap/specs/<id>.md` in full before editing code.
  - Check that every ID in `depends_on` has `status: "done"`. If blocked, pick the next unblocked item or stop and ask the user.
- If **no** `spec-ready` items remain in the earliest active milestone and the next items are `status: "planned"` (`spec_path: null`):
  - **Do NOT write feature code yet.**
  - Author the Just-in-Time spec file(s) under `roadmap/specs/<id>.md` containing all 6 required sections (`## 1. Goal`, `## 2. Non-Goals`, `## 3. Affected Files`, `## 4. Implementation Plan`, `## 5. Automated Verification`, `## 6. Human Playtest Gate`), update `roadmap/roadmap.json`, run `python3 -B scripts/generate_roadmap.py`, and ask the user to approve the spec(s) before coding.

## 3. Implement on Feature Branch (`feat/<id>`)

1. Create branch `feat/<id>` from `main`:
   ```bash
   git checkout -b feat/<id>
   ```
2. Implement strictly within the spec's **Goal**, **Affected Files**, and **Non-Goals** (no drive-by scope creep).
3. Follow `AGENTS.md §6` hygiene rules:
   - Reuse canonical JS/C++/shell helpers instead of duplicating code.
   - Keep hand-authored files within the 500–700 line target (never >1,000 lines).
   - Regenerate config schemas (`scripts/generate_config_schemas.py`) or API docs (`scripts/generate_reze_api.py`) if their inputs changed.
4. Add a concise entry under `CHANGELOG.md` `## [Unreleased]`.
5. Never bump `VERSION`, never create tags, never touch live port `27015`, and never use `--no-verify`.

## 4. Verify (`AGENTS.md §3`)

Run every verification command listed in Section 5 of `roadmap/specs/<id>.md`:
- Docs/config/ops only: `./scripts/gitops-check.sh --skip-build` and `python3 -m unittest discover -s tests -p "test_*.py"`.
- JS/JSON runtime changes: `./scripts/deploy.sh --clean`, `./scripts/gitops-check.sh --skip-build`, unit tests, and all 3 port-`27099` scenarios (`reze_native_standalone`, `reze_native_jurassicpark4`, `reze_native_phase_a`).
- C++ native changes: `./scripts/deploy.sh --build-native --clean`, full `./scripts/gitops-check.sh`, unit tests, all 3 port-`27099` scenarios, and `scripts/ci/check-glibc.sh` if applicable.
- Non-trivial changes: automatically run the 1-shot fresh read-only diff review in `.agents/skills/reze-diff-critic/SKILL.md` before §5 commit/PR (fix any `P0`/`P1` findings).

Fix every failure before committing.

## 5. Commit, Push Branch & Open GitHub PR

1. Verify repository-local identity is `ReZE Dev <reze-dev@localhost>`:
   ```bash
   git config user.name "ReZE Dev"
   git config user.email "reze-dev@localhost"
   ```
2. Stage only intended files and commit with a Conventional Commit message (e.g. `feat(<area>): ...`).
3. Push the feature branch (never force-push):
   ```bash
   git push -u origin feat/<id>
   ```
4. Open a GitHub Pull Request via `gh pr create` targeting `main`, referencing `Closes #<github_issue>` in the description and summarizing checks/tests + the spec's Human Playtest Gate.
5. **Do NOT merge the PR yourself.**

## 6. Concise Handoff

Report back with:
- Selected roadmap item (`<id>`, milestone, GitHub Issue `#<github_issue>`) and **PR URL**,
- Summary of changes and exact verification commands/results,
- If `playtest_required: true`, the exact **Human Playtest Gate** checklist from Section 6 of the spec,
- Offer to mark the item `needs-playtest` or `done` in `roadmap/roadmap.json` and run `python3 -B scripts/sync_roadmap_github.py --apply` once merged.
