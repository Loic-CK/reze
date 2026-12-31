# Architecture Decision Records (ADRs)

Short records capturing significant architectural choices in ReZE, why each option was selected over realistic alternatives, and the trade-offs we accept.

## Index

| ADR | Title | Status | Date |
| --- | --- | --- | --- |
| [0001](0001-quickjs-ng-runtime.md) | Embed QuickJS-ng (ES2023) for gameplay scripting | Accepted | 2026-12-18 |
| [0002](0002-cloud-build-always-free-ci.md) | Use GCP Cloud Build 2nd-gen Always Free CI with pre-baked images | Superseded by [0005](0005-github-actions-ghcr-ci.md) | 2026-12-18 |
| [0003](0003-file-based-ipc-bridges.md) | Use atomic file-based IPC bridges between HLDS and sidecars | Accepted | 2026-12-18 |
| [0004](0004-nextclient-rsa-hwid-auth.md) | Implement built-in NextClient RSA-2048/HWID auth with vanilla fallback | Accepted | 2026-12-18 |
| [0005](0005-github-actions-ghcr-ci.md) | Migrate CI/CD, container registry, and releases to GitHub Actions & GHCR | Accepted | 2026-12-31 |

## Adding a New ADR

Copy the template below into `docs/adr/NNNN-short-kebab-title.md`, keep it concise (under 150 lines), link only to verified repository paths, and add a row to the table above.

```markdown
# ADR NNNN: <Decision Title>

- **Status:** Proposed | Accepted | Superseded by [NNNN](NNNN-title.md)
- **Date:** YYYY-MM-DD

## Context

What constraints, forces, or problems forced a decision?

## Decision

What did we choose, and how is it implemented in this repository?

## Consequences

- **Positive:** benefits we gain.
- **Negative / Trade-offs:** costs, limits, or follow-up obligations we accept.
```
