# Legacy Removal Assessment
## `E:\Teach.Ai\Tools\Crawler\projects\freecad\orchestration\`
**Date:** 2026-03-26
**Session:** Orchestrator ↔ Crawler Gap Analysis

---

## What Does This Directory Contain?

The `orchestration/` directory is a self-contained Node.js orchestration layer that predates the current `E:\Orchestrator` system. It was built specifically for driving the FreeCAD crawler via Codex CLI, using OpenAI for planning and Telegram for notifications and control.

### Source files (in `src/`):
| File | Purpose |
|---|---|
| `index.js` | Entry point; exports all commands |
| `approval-gate.js` | Reads and writes `11-approval-status.json` |
| `codex-runner.js` | Spawns Codex CLI with probe-based flag detection |
| `config.js` | Reads `.env` and resolves all settings |
| `failure-categories.js` | Classifies Codex execution failure types |
| `file-writer.js` | Writes shared-state files atomically |
| `gpt-context.js` | Builds context for OpenAI planning calls |
| `gpt-decision.js` | Calls OpenAI Responses API for advisory decisions |
| `planner.js` | Generates next task using OpenAI |
| `planner-inputs.js` | Reads and normalizes shared-state for planner |
| `planner-output.js` | Writes planner results to shared-state |
| `post-completion-planner.js` | Runs post-task planning after Codex completion |
| `runtime-control.js` | Persists daemon runtime state (pause/stop/resume) |
| `runtime-recovery.js` | Handles crashed/stale lock recovery |
| `state-loader.js` | Loads the allowlisted shared-state files |
| `status-report.js` | Generates human-readable status report |
| `supervision-lock.js` | JSON-based multi-instance lock |
| `telegram.js` | Polls Telegram bot for operator commands |
| `thread-phase.js` | Manages canonical Codex thread identity |
| `types.js` | Type definitions |
| `apply-gpt-decision.js` | Applies a GPT propose_next_task decision |

### The Shared-State Layer (`../shared-state/`):
This directory contains the live operational state for the legacy orchestration. The `orchestration/` code reads and writes these files:

| File | Content |
|---|---|
| `00-project-brief.md` | Project description |
| `01-constraints.md` | Operational constraints |
| `02-architecture.md` | Architecture notes |
| `03-roadmap.md` | Roadmap |
| `04-current-state.md` | Current crawler state (volatile, rewritten each run) |
| `05-known-issues.md` | Known issues |
| `06-decision-log.md` | Decision history |
| `07-active-task.md` | Active bounded task (volatile) |
| `08-last-codex-summary.md` | Last Codex thread response (volatile) |
| `09-next-prompt.md` | Next execution prompt (volatile) |
| `10-escalation-rules.md` | When to escalate |
| `11-approval-status.json` | Gate status: ready_to_run/blocked/needs_user_approval (volatile) |
| `12-last-execution-result.json` | Last run result (volatile) |
| `13-last-codex-thread-id.txt` | Active Codex thread ID (volatile) |
| `14-canonical-thread-state.json` | Canonical thread metadata (volatile) |
| `15-thread-handoff-summary.md` | Latest thread rotation handoff (volatile) |
| `16-planner-output.json` | Latest planner output (volatile) |

---

## Is Anything in This Directory Referenced by Current Code or Tests?

**Direct references found:**

1. `AGENTS.md` (in `projects/freecad/`) explicitly says:
   > "Keep `projects/freecad/orchestration/` isolated from the existing runner until a later approved integration task."
   This implies the directory is known to and intentionally managed by the current architecture.

2. `projects/freecad/project_code/session_harness.py` references `shared-state/` indirectly via the shared-state file convention, but does NOT directly import from `orchestration/src/`.

3. The `orchestration/` directory's own `node_modules/` and `package.json` are self-contained — no references from the main crawler Python code or the new `E:\Orchestrator` Node.js code.

4. No test files reference `orchestration/`.

5. The `orchestration/` code uses `CODEX_EXECUTABLE` (Codex CLI) and `OPENAI_API_KEY` (OpenAI), not the `claude.exe` and `ANTHROPIC_API_KEY` used by the new orchestrator. They are completely separate systems.

**Conclusion:** The `orchestration/` source code is not imported or called by any current Python or Node.js code outside its own directory. It is self-contained.

---

## Is Anything in Shared-State Still Valuable?

The `shared-state/` files represent the operational history of the legacy orchestration system. Key question: is this still the source of truth for the current FreeCAD crawler work?

**Evidence that shared-state IS still being actively used:**
- The files exist with real content (not placeholder templates)
- The AGENTS.md rules explicitly reference them: "Use the shared-state files as the current continuity layer for planning, summaries, and approval state"
- `shared-state/04-current-state.md`, `07-active-task.md`, `08-last-codex-summary.md`, etc. contain operational state

**Evidence that shared-state MIGHT be stale:**
- The active architectural pivot has moved to the new `E:\Orchestrator` system
- The gap analysis prompt itself describes the orchestration directory as "legacy first-attempt"
- The Architect docs (`E:\Teach.Ai\Architect\crawler\`) are now the intended continuity layer

**Risk if removed while active:** If anyone is still running `npm run supervise` or `npm run run-once` from the orchestration directory, removing it would break that process immediately. The shared-state files contain the canonical thread state and approval gate — losing these mid-session would cause disorientation.

---

## Should Anything Be Migrated Before Removal?

If removal is decided, the following should be migrated first:

1. **`shared-state/03-roadmap.md`** and **`shared-state/02-architecture.md`** — check whether these contain information not already captured in `E:\Teach.Ai\Architect\crawler\`. If they contain unique decisions or context, migrate to the Architect docs.

2. **`shared-state/06-decision-log.md`** — review for architectural decisions that should be captured as ADRs in `E:\Teach.Ai\Architect\crawler\03-decisions\`.

3. **`shared-state/07-active-task.md`** and **`shared-state/11-approval-status.json`** — check whether there is a current in-progress task that should be formally acknowledged in the new orchestrator before the legacy system is removed.

4. The **Telegram bot token** in the legacy `.env` file — if Telegram notifications are still desired, carry this forward to the new orchestrator's configuration.

---

## Recommendation

**Do NOT remove during this session** (as specified in the operating rules).

**After human review, the recommended path is:**

1. Confirm that no active `npm run supervise` process is running from this directory.
2. Confirm that `shared-state/11-approval-status.json` does not show a pending `ready_to_run` task.
3. Review `shared-state/06-decision-log.md` for any decisions not captured in Architect docs.
4. Archive the directory (e.g., rename to `orchestration-legacy-archive-20260326/`) rather than deleting, preserving the shared-state history.
5. Update `AGENTS.md` to remove the reference to `orchestration/`.
6. Create a task in the new orchestrator to formally onboard the FreeCAD crawler as a project, replacing the shared-state continuity layer.

**Is it SAFE to remove?** Yes, from a code perspective — no current Python or Node.js code imports from it. But it carries operational history that should be reviewed and either migrated or explicitly discarded before removal. The AGENTS.md rule should be respected: this requires an explicitly approved task, not a silent removal.

---

## Files That Could Be Deleted Immediately (low risk)

These files in the orchestration directory are development artifacts with no lasting value:
- `package-lock.json` (regenerated from package.json)
- `node_modules/` (can be reinstalled)

These should be left until the directory decision is made, to preserve a working state.
