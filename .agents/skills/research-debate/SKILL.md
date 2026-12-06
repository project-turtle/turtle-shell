---
name: research-debate
description: |
  How to run the user's multi-round adversarial research workflow: pairing two different models (e.g. Claude Opus and Gemini Neon) to independently investigate a hard shell/Mutter problem, challenge each other's claims with source citations and VM experiments, and produce a consolidated SUMMARY.md.
---

# Adversarial research debate

Use this workflow when the user asks to compare approaches or deeply investigate a risky Mutter/GNOME Shell problem with two independent agents.

## Setup

1. Create a topic folder under `docs/turtle/research/<topic>/` and write a short `brief.md` stating:
   - the problem, constraints (e.g. stock Fedora Mutter preferred unless justified; keep upstream diff small),
   - local source trees to inspect (`gnome-shell/`, `ref/mutter/`, `ref/dash-to-dock/`, `ref/paperwm/`, `ref/desktop-icons-ng/`),
   - evidence rule: every factual claim must be tagged `[verified: file:line]` or `[unverified]`,
   - safety rule: **never run or install `gnome-shell`/`mutter` on the desktop host**; VM experiments only via `./turtle vm` (holding a lock!).

## Round structure

- **Round 1 (source-only, independent):**
  - Spawn two delegates (different providers/models via `delegate_task`) writing `r1-<modelA>.md` and `r1-<modelB>.md`.
  - Neither sees the other's report.
- **Consolidation between rounds:**
  - Read both reports, verify key source claims yourself, and write `disagreements-r<N>.md` listing every concrete conflict, unverified claim, and missing failure case.
- **Rounds 2–3 (challenge + VM verification):**
  - Give each agent the other's report and `disagreements-r<N>.md`.
  - Anti-sycophancy rule: **do not be agreeable for its own sake.** For every disagreement, either (a) defend with source lines or VM evidence, (b) concede and state what convinced you, (c) propose a middle ground, or (d) propose a better alternative.
  - End every round with a **Position summary** tagging each stance `UNCHANGED`, `CHANGED (why)`, or `NEW`.
  - Allow VM experiments in rounds 2+ using the 2-VM pool (`./turtle lock acquire vm --wait 300` so both agents can run in parallel on `vm1` and `vm2` without colliding!). Each agent works in its own VM folder `~/exp/<topic>-<model>/` and leaves `~/gnome-shell` untouched.
- **Stop condition:** stop when both converge, stall, or reach round 3. If one model hits a usage quota mid-round, preserve all completed reports and note clearly what remains unaddressed.

## Deliverable

Write `docs/turtle/research/<topic>/SUMMARY.md` with:
- bottom-line recommendation,
- comparison table of tradeoffs and VM-measured evidence,
- remaining open risks / day-one must-fix list,
- concrete next steps.
