# Spec: Community Server Operator Playtest Sign-Off & Blocker Resolution (`rc-community-playtest`)

- **Milestone:** `v3.0.0-rc.1`
- **Horizon:** `present-proof`
- **Area:** `ops`
- **Playtest Required:** Yes (multi-client community server playtest sign-off before `v3.0.0` GA)

---

## 1. Goal & Market Signal

Before promoting `v3.0.0` stable GA and advancing `:latest`, `v3.0.0-rc.1` must be validated by real operators and players across all three CS 1.6 Zombie Escape client ecosystems (Steam, Non-Steam/ReUnion + ReVoice, and NextClient). Structured sign-off catches real-world friction that headless `27099` bots cannot reproduce — voice transcoding, RSA/HWID handshake quirks, localized menus, and live upgrade ergonomics.

## 2. Non-Goals

- Strict RC freeze: do **not** add new gameplay features, new config domains, or speculative refactors.
- Do **not** touch live port `27015` during automated tests or staging rehearsals.
- Only fix confirmed release blockers or regressions discovered on `v3.0.0-rc.1`, pairing every fix with a regression test. Defer non-blocking polish to `v3.1.0`.

## 3. Affected Files & Verification Matrix

- **Client Matrix:**
  1. **Steam CS 1.6:** Connect, download assets via plain-HTTP FastDL, play full rounds, confirm HUD/menus/weapons/RPG progression, test `/hide`, `/lang`, `/report`, and `/linkdiscord`.
  2. **Non-Steam Dual-Protocol 47/48 (ReUnion + ReVoice):** Verify `reunion.cfg` preserves `SteamIdHashSalt` and `cid_*` identity stability, and confirm bidirectional Steam Opus ↔ Non-Steam Speex voice via `revoice_mm_i386.so`.
  3. **NextClient:** Confirm RSA verification (`nextclient.json`), HWID tracking, verified Free-VIP flag assignment (checking no collision with donor flag `"t"` when overridden), and `reze_ban_hwid` behavior.
- **Operator Matrix:**
  1. Fresh install (`install.sh` / Docker) and `v3.0.0-beta.4` → `v3.0.0-rc.1` upgrade preserving `server.cfg` (`0600`), `users.ini`, `*.local.json`, and profiles.
  2. Admin access via `users.ini` (and startup summary line `[ReZE] Config: ...`).
  3. Localization across `/lang` (`en`/`es`/`pt`/`tr`/`ro`/`fr`) and `/rpg` web UI language selector (`?lang=` / `#lang-select`) + Sticker Drop layout.
  4. RPG tuning via `rpg.local.json` `node_overrides` / `feat_overrides` (confirming full 52-node tree preservation).
  5. AMXX coexistence (`configs/plugins-metamod-coexistence.ini` + `reze_ez_amxx_i386.so`) and `scripts/migrate_ez_profiles.py` dry-run/apply (verifying `--vault-format` and XP-lift warnings).
- **Files touched (only if blockers surface):** targeted fix files + regression tests in `tests/` + `CHANGELOG.md` `## [Unreleased]`.

## 4. Implementation Plan

1. Deploy `v3.0.0-rc.1` (`server:rc` or release tarball) to staging / community playtest server(s).
2. Execute every item in the Client and Operator matrices above and log feedback, crashes, voice/auth anomalies, or migration snags.
3. Triage findings:
   - **Blocker / regression:** Fix on a targeted branch/MR with a regression test and re-run §5 checks. If fixes land, cut `v3.0.0-rc.2` (with maintainer approval) and re-verify the affected matrix row(s).
   - **Non-blocker / enhancement:** File or queue for `v3.1.0` without expanding RC scope.
4. Record written playtest sign-off referencing the accepted RC tag, unlocking `ga-stable-promotion` (`#10`).

## 5. Automated Verification (`AGENTS.md §3`)

For any blocker-fix MR during the RC cycle, run the smallest applicable `AGENTS.md` §3 loop plus all three isolated port-`27099` scenarios:

- `./scripts/gitops-check.sh` (use `--skip-build` for docs/JS-only; run `./scripts/deploy.sh --build-native --clean` for C++ or `VERSION` changes)
- `python3 -m unittest discover -s tests -p "test_*.py"`
- `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_standalone.scenario`
- `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_jurassicpark4.scenario`
- `FASTDL=0 ./tests/run_server_test.sh tests/reze_native_phase_a.scenario`

## 6. Human Playtest Gate

- Written sign-off from the maintainer and participating community server operator(s) confirming clean rounds across **Steam**, **Non-Steam/ReUnion + ReVoice**, and **NextClient** on the accepted RC tag, with zero open release blockers (unlocking `ga-stable-promotion` `#10`).
