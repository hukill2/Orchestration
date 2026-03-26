# Ambiguity Register

**Date:** 2026-03-26 **Session:** Orchestrator ↔ Crawler Gap Analysis

Each entry below represents a question that is unclear, under-specified, or
requires a human decision before implementation can proceed.

---

## AMB-001: Orchestrator Project Slug for Crawler

**Question:** What should the project slug be when registering the crawler
project in the orchestrator? Options: `crawler`, `freecad`, `crawler-freecad`.

**Why it matters:** The slug determines the file path under
`E:\Orchestrator\projects\<slug>\`, the API route `/projects/<slug>/`, and how
tasks are identified in logs and the UI. If FreeCAD is one of many future
targets, `freecad` makes sense. If the orchestrator manages the entire crawler
system (all targets), `crawler` is more appropriate.

**Option:**

1. `freecad` — target-specific, natural for the active workstream, but would
   need a new project for each future target (blender, etc.)
2. `crawler` — system-level, represents the full crawler infrastructure, but
   loses target specificity in task titles
3. `crawler-freecad` — explicit but verbose

**Default assumption if no human input:** Use `crawler` as the top-level project
and encode the target (freecad) in task titles and metadata rather than as a
separate project slug.

---

## AMB-002: Venv Location for the Crawler

**Question:** Where exactly is the Python virtual environment for the crawler?
The inspection found the package and source code but did not confirm the venv
path.

**Why it matters:** The orchestrator's subprocess invoker must activate the
correct venv before running the crawler CLI. The wrong venv path causes a silent
import failure.

**Options:**

1. `E:\Teach.Ai\Tools\Crawler\.venv\` — standard convention
2. `E:\Teach.Ai\Tools\Crawler\venv\` — alternate convention
3. A system Python with the package installed globally
4. A conda environment

**Default assumption if no human input:** Try `.venv\Scripts\python.exe` first,
then `venv\Scripts\python.exe`, then fall back to system `python.exe` with a
warning.

**How to verify:** Run `where python` inside the Crawler directory or check for
`E:\Teach.Ai\Tools\Crawler\.venv\pyvenv.cfg`.

---

## AMB-003: FreeCAD Executable Path

**Question:** What is the full path to the FreeCAD executable on this machine?

**Why it matters:** The session harness (`FREECAD_SESSION_EXECUTABLE`) needs
this path to start FreeCAD automatically before a run. Without it, the UI lane
can only observe an already-running FreeCAD, not start a clean session.

**Options:**

1. `C:\Program Files\FreeCAD 1.0\bin\FreeCAD.exe` (typical install)
2. `C:\Program Files\FreeCAD 0.21\bin\FreeCAD.exe` (older version)
3. A custom/portable install path

**Default assumption if no human input:** Do not set
`FREECAD_SESSION_EXECUTABLE` by default. Require the operator to configure it
explicitly before enabling autonomous session management.

---

## AMB-004: Legacy Orchestration Removal Intent

**Question:** Should `E:\Teach.Ai\Tools\Crawler\projects\freecad\orchestration\`
be removed, archived, or integrated?

**Why it matters:** AGENTS.md says "Keep `projects/freecad/orchestration/`
isolated from the existing runner until a later approved integration task." The
gap analysis prompt describes it as "legacy first-attempt at orchestration."
These are different intents. Removal before understanding the shared-state
dependency could break ongoing work.

**Options:**

1. **Remove** — archive to a zip or delete; the new orchestrator at
   `E:\Orchestrator` supersedes it.
2. **Keep isolated** — honor AGENTS.md; treat it as a candidate for future
   integration or removal after an explicit approved task.
3. **Migrate shared-state** — move the 16 shared-state files into the new
   orchestrator's project memory before removal.

**Why it matters now:** The `shared-state/` directory contains live operational
state (approval-status.json, canonical-thread-state.json, etc.) that may reflect
the current work-in-progress for the FreeCAD crawler seam. If anyone is running
`npm run supervise` or `npm run run-once` from that directory, removing it would
break their workflow.

**Default assumption if no human input:** Keep isolated. Do not remove. Document
in `legacy-removal.md` with a recommendation but await explicit human approval
before any removal.

---

## AMB-005: Run-Summary.json — Single File vs Timestamped Archive

**Question:** Should `run-summary.json` be a single overwritten file (latest run
only) or a timestamped archive (full history)?

**Why it matters:** A single file is simpler for the orchestrator to poll. A
timestamped archive preserves history for debugging. The orchestrator's
run-snapshots system already handles history — the crawler doesn't need to
duplicate it.

**Options:**

1. Single overwritten file at a canonical path (simpler, recommended)
2. Timestamped files alongside existing manifests (consistent with current
   crawler output pattern, but harder to poll)
3. Both: a `run-summary.json` (latest) + `run-summary-history.jsonl`
   (append-only log)

**Default assumption if no human input:** Single overwritten file at
`projects/freecad/run-summary.json`.

---

## AMB-006: Gate Clearing Validity Duration

**Question:** How long is a human-cleared gate (e.g., the workbench switch
proof) considered valid?

**Why it matters:** If the human demonstrates the Part Design switch works
today, does that proof still apply next week after a FreeCAD update? If the gate
is cleared indefinitely, the orchestrator may attempt seams that have regressed.
If cleared gates expire too quickly, the human has to re-prove them frequently.

**Options:**

1. Valid indefinitely until explicitly invalidated (simplest, requires manual
   management)
2. Valid for N days (requires configuration)
3. Valid until FreeCAD version changes (requires FreeCAD version tracking)
4. Valid for the current work session only (most conservative)

**Default assumption if no human input:** Valid for 7 days from clearing, with a
warning when approaching expiry. Require re-clearing after a FreeCAD version
change.

---

## AMB-007: Crawler Invocation — Direct Module vs CrawlerAgent

**Question:** Should the crawler subprocess invoker be a standalone module
(`src/crawler-invoker.js`) or a full agent class (`CrawlerAgent`) following the
existing `BaseAgent` pattern?

**Why it matters:** A `CrawlerAgent` would integrate cleanly with the existing
agent layer, task engine, and thread store. But the crawler is not an AI agent —
it's a deterministic pipeline. Using the `BaseAgent` pattern for it may add
unnecessary abstraction.

**Options:**

1. Standalone module invoked directly from task engine action handlers
2. `CrawlerAgent` class extending `BaseAgent` — fits existing architecture,
   supports threading and history
3. A CLI-style tool registered as an allowed action for Claude Code — uses
   Claude Code CLI as intermediary (fragile)

**Default assumption if no human input:** Standalone module first (simpler),
with a migration path to `CrawlerAgent` if the task engine needs to treat
crawler runs as agent interactions.

---

## AMB-008: Contracts.md Agent Names Inconsistency

**Question:** The `orchestrator-core/docs/stable-v1/contracts.md` file lists
`suggestedAgent: "chatgpt or codex"` but the active codebase uses `claude` and
`claude-code`. Should `contracts.md` be updated or is it intentionally kept as a
historical reference?

**Why it matters:** If the contracts doc is authoritative, future
implementations might use the wrong agent IDs. If it's a historical artifact, it
should be clearly marked as such.

**Options:**

1. Update `contracts.md` to reflect current agent IDs (`claude`, `claude-code`)
2. Mark `contracts.md` as historical/deprecated and create a new authoritative
   contracts doc
3. Leave as-is (accept the inconsistency)

**Default assumption if no human input:** Update `contracts.md` to reflect
current agent IDs. The codebase is the authority.

---

## AMB-009: Source Context Service Handling of Markdown Files

**Question:** Does the orchestrator's source context service correctly index and
excerpt markdown (.md) files from the Architect docs directory?

**Why it matters:** If the source context service only handles code files (JS,
Python, etc.) and skips markdown, setting `extraSourceDirectories` to the
Architect docs directory will have no effect on the planner context.

**Options:**

1. Source context service already handles markdown (no change needed)
2. Source context service needs explicit markdown file type support added
3. Markdown files must be in `extraSourceFiles` as individual entries rather
   than a directory

**Default assumption if no human input:** Test empirically before TASK-005. If
markdown files are not surfaced, add markdown to the source inventory file type
list.

---

## AMB-010: Session Harness FreeCAD Restart Policy

**Question:** Should the session harness
(`FREECAD_SESSION_RESTART_BETWEEN_RUNS=true`) be enabled by default for
orchestrator-driven runs?

**Why it matters:** Restarting FreeCAD between runs ensures a clean session (no
leftover documents). But restarting takes time and may not be necessary if the
previous run ended cleanly. Forcing restarts reduces throughput but eliminates
the mixed-session problem.

**Options:**

1. Always restart (conservative, cleanest, slower)
2. Never restart (fastest, but risks mixed sessions accumulating)
3. Restart only when the previous run ended with session_blocked classification
4. Let the operator configure this per-run via orchestrator task metadata

**Default assumption if no human input:** Restart between runs
(`FREECAD_SESSION_RESTART_BETWEEN_RUNS=true`) for all orchestrator-driven runs
until the session management system is proven reliable in non-restart mode.
