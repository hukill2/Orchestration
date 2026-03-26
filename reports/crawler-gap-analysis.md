# Crawler Gap Analysis
## Orchestrator ↔ Crawler Integration Assessment
**Date:** 2026-03-26
**Analyst:** Claude Sonnet 4.6 (automated inspection session)
**Scope:** Full gap analysis between `E:\Orchestrator` and `E:\Teach.Ai\Tools\Crawler`

---

## Executive Summary

The orchestrator and crawler are both operational in isolation but have **zero integration surface** between them. The orchestrator is a general-purpose Claude-backed task engine (Node.js, HTTP/WS server on port 4000) that can drive development via the Claude Code CLI subprocess. The crawler is a Python pipeline that ingests FreeCAD documentation, observes FreeCAD's running UI state, and produces coaching artifacts. To drive the crawler autonomously, the orchestrator needs: an invocation layer, a machine-readable result contract, a crawler-specific project in its state store, artifact readers for the crawler's output, a seam-aware planning model, and a human-gate tracking mechanism.

---

## 4A: Invocation Contract

### How should the orchestrator invoke the crawler?

**Subprocess invocation** is the right approach — the crawler is a Python package with a stable CLI.

Exact commands (from `E:\Teach.Ai\Tools\Crawler` as working directory):
```
# Option 1 — package CLI (preferred, requires venv activation):
E:\Teach.Ai\Tools\Crawler\.venv\Scripts\python.exe -m crawler run freecad

# Option 2 — direct script (same code path):
E:\Teach.Ai\Tools\Crawler\.venv\Scripts\python.exe scripts/run_project.py freecad

# Option 3 — with workspace-root override:
E:\Teach.Ai\Tools\Crawler\.venv\Scripts\python.exe -m crawler --workspace-root E:\Teach.Ai\Tools\Crawler run freecad
```

**Working directory required:** `E:\Teach.Ai\Tools\Crawler`

**Environment variables required per run:**
- Standard PATH/PYTHONPATH via venv activation
- `FREECAD_SESSION_HARNESS=true` to enable session lifecycle management
- `FREECAD_SESSION_EXECUTABLE=<path-to-FreeCAD.exe>` for session auto-start
- `FREECAD_SESSION_RESTART_BETWEEN_RUNS=true` for clean-state runs (optional but recommended for autonomous operation)
- `FREECAD_SESSION_REQUIRE_SAFE_CLOSE=true` (default true) — controls cleanup behavior
- `FREECAD_SESSION_ALLOW_FORCE_CLOSE=false` (safer) or `true` (more aggressive cleanup)
- `FREECAD_SESSION_READY_TIMEOUT_SECONDS=30` — max wait for FreeCAD to become ready

**What success looks like on stdout:**
```
Project: freecad
Project root: E:\Teach.Ai\Tools\Crawler\projects\freecad
Config file: E:\...\crawler-project.json
Pipeline: freecad-unified-observe
Status: ok
Message: Local FreeCAD docs lane wrote N raw page(s)...
Next: inspect generated artifacts and extend target-local stages only where the current contract is too weak.
```

**What failure looks like:**
- Exit code 0 is always returned by the current CLI (the CLI does not propagate non-zero exit codes for pipeline failures).
- `Status: partial` in stdout indicates partial success.
- Python tracebacks go to stderr.
- Pipeline errors surface only as text in the `Message:` line.

**Is the CLI stable enough for autonomous invocation?**
Not quite. Three issues:
1. Exit code is always 0 — the orchestrator cannot use exit code to detect pipeline failure.
2. The `Message:` field is a long free-text string, not structured JSON — parsing it is fragile.
3. There is no machine-readable summary file emitted at a predictable path after each run.

A thin wrapper or a post-run JSON summary file is needed before autonomous invocation is reliable.

---

## 4B: State & Context Handoff

### What does the orchestrator need to know about crawler state between runs?

The orchestrator needs to know:
- Whether the last run succeeded, partially failed, or refused
- Which lanes ran (docs, UI, fusion) and what their individual outcomes were
- The path to the latest coaching-state evaluation (so it can reason about crawl progress)
- The current transition status (what seam the crawler is blocked at)
- Whether FreeCAD was running and in what state
- The fresh-document establishment result

### Where does the crawler write outputs?

All outputs go under `E:\Teach.Ai\Tools\Crawler\projects\freecad\`:
```
crawl-output/         → raw fetched HTML/wiki files
manifests/            → per-run crawl manifests (JSON)
parsed/               → parsed document manifests
ui-captures/          → UI snapshot artifacts
lessons/              → lesson candidate manifests
exports/              → coaching export bundles
coaching-state/       → coaching-state evaluations
transitions/          → transition probe records + repeatability summaries
```

Within each output directory, runs are stored in timestamped subdirectories (e.g., `20260326-143200-xxxxxx/`).

### Can the orchestrator read these outputs?

**Currently: No.** The orchestrator's `ProjectMemory.sourceDirectory` for any crawler project would need to point to `E:\Teach.Ai\Tools\Crawler`, but:
- The orchestrator's source context service reads source code files, not crawler artifacts.
- The orchestrator has no concept of "latest run manifest" or "transition record path".
- The orchestrator has no module for reading JSON artifacts from a crawler output directory.

### What does the orchestrator need to pass INTO a crawler run?

Currently: nothing — the crawler resolves everything from `crawler-project.json` and environment variables. Future needs:
- Lane selection (docs only, UI only, full unified)
- Config overrides (e.g., disable session harness for a dry-run pass)
- Possibly: which seam to focus on

### Is there a machine-readable summary the crawler currently emits?

**No.** `PipelineResult` is returned in-process only. `render_run_summary()` produces human-readable text to stdout. There is no post-run JSON summary written to a canonical path that an orchestrator could poll.

**Minimum needed:**
A JSON file at a predictable path, e.g.:
```
E:\Teach.Ai\Tools\Crawler\projects\freecad\run-summary.json
```
Containing:
```json
{
  "run_id": "...",
  "timestamp": "...",
  "status": "ok | partial | failed | refused",
  "pipeline": "freecad-unified-observe",
  "lane_outcomes": {
    "docs": "ok | partial | refused | skipped",
    "ui": "ok | partial | refused | skipped",
    "fusion": "ok | partial | refused | skipped"
  },
  "transition_status": "...",
  "fresh_document_established": true | false,
  "disposition": "...",
  "artifact_paths": {
    "crawl_manifest": "...",
    "ui_manifest": "...",
    "coaching_state_manifest": "...",
    "transition_manifest": "..."
  }
}
```

---

## 4C: Planning & Task Decomposition

### Does the orchestrator understand the crawler's multi-lane structure?

**No.** The orchestrator's task model knows: `title`, `description`, `objective`, `riskLevel`, `dependencies`. It has no concept of:
- Docs lane / UI lane / fusion lane
- Seam-based progression (structural presence → visible-open → interaction-ready → activation)
- Refusal-first seam contracts
- Target onboarding tiers

### Can it reason about which lane to run next based on artifact state?

**No.** The orchestrator's planner prompt (`buildPlannerPrompt`) provides general project context but has no crawler-domain vocabulary. It would need:
- Knowledge of the current seam the crawler is blocked at (from the latest transition record)
- Knowledge of which seams are autonomously runnable vs require human proof
- Knowledge of the lane structure and which artifacts indicate progress

### What does the orchestrator need from the seam-based progression model?

The orchestrator needs a concept of **seam-state** in its task model:
- `autonomous`: can run without human intervention
- `diagnostic`: runs but produces diagnostic output, not progress
- `refusal_pending_human_proof`: blocked until a specific human action is confirmed

Without this, the orchestrator cannot distinguish "the crawler ran but needs human to perform the Part Design workbench switch" from "the crawler failed with an unrelated error".

### Does the orchestrator have a concept of "blocked pending human proof"?

**Partially.** It has `BLOCKED` and `FAILED` statuses, and an approval queue. But the approval queue is about code change approval, not domain-specific proof-of-human-action. There is no mechanism to say "this task is blocked until a human manually demonstrates the Part Design selector switch".

### What planning data does the orchestrator need from Architect docs?

The orchestrator's project memory has `architectureRules` (string) and `sourceDocumentRefs` (array of strings), both empty for any crawler project. It needs:
- `E:\Teach.Ai\Architect\crawler\04-roadmap\current-workstream.md` as a planning reference
- `E:\Teach.Ai\Architect\crawler\00-current-state\current-status.md` as state reference
- The ADR on target onboarding (ADR-004) as a policy constraint

---

## 4D: Shell & Environment Requirements

### What Windows-specific requirements does the crawler have?

1. **Python 3.x** with the crawler installed (via pip editable install or package install)
2. **Virtual environment** at `E:\Teach.Ai\Tools\Crawler\` (expected location needs verification)
3. **PowerShell execution policy** — the FreeCAD UI automation uses `Add-Type -TypeDefinition` (P/Invoke) for native click helpers; PowerShell must allow this
4. **Windows UI Automation API** — `ctypes.windll.user32`, `System.Windows.Automation` — requires Windows desktop session (not headless)
5. **FreeCAD running** — for UI lane; `FREECAD_SESSION_EXECUTABLE` points to FreeCAD.exe; FreeCAD must be in a foreground/interactive desktop session
6. **Interactive desktop** — UIA tree access requires a real desktop, not a service or remote session without GUI

### Does the orchestrator currently handle Python subprocess invocation?

**No.** The orchestrator's `LocalCodexExecutor` spawns `claude.exe` as a subprocess. There is no analogous module for spawning Python processes. The Claude Code agent can be instructed to run Python commands via Bash, but that is indirect and requires the claude.exe subprocess to understand the venv structure.

### Are there environment setup steps before each crawler run?

Yes:
1. Verify venv exists and Python is available
2. Verify FreeCAD.exe exists if UI lane is needed
3. Optionally: check FreeCAD is running and in foreground state
4. Set environment variables per-run

### What can be pre-checked programmatically vs what requires human setup?

**Can check programmatically:**
- Venv Python binary exists
- FreeCAD.exe path valid (if configured)
- `E:\Teach.Ai\Tools\Crawler\projects\freecad\crawler-project.json` exists
- Previous run summary JSON exists and is readable

**Requires human setup:**
- FreeCAD installed and configured
- FreeCAD running in foreground desktop session (for UI lane)
- Workbench switch manual proof (current blocker: Part Design selector does not commit via automation)
- Any FreeCAD document state cleanup if session is mixed

---

## 4E: Error Handling & Recovery

### What failure modes does the crawler currently emit?

1. **Python exception / traceback** → stderr, exit code 1 (rarely; most errors are caught)
2. **Pipeline status "partial"** → stdout, exit code 0, indicates some stages failed
3. **Refused artifacts** → JSON files in transition/session output with `status: "refused"` or `fresh_document_established: false` — the crawler writes these to disk but does not signal refusal via exit code
4. **Seam-specific refusal** → e.g., `workbench_switch_status: "no_observable_change"`, documented in transition manifest
5. **Missing FreeCAD window** → UI capture returns `capture_status: "no_freecad"` written to ui-captures/ artifact

### Does the orchestrator have logic to classify crawler failures?

**No.** The orchestrator's `classifyExecutionFailure()` in `local-codex-executor.js` handles Claude Code CLI failures (workspace_not_trusted, git_repo_check_blocked, restricted_permissions, etc.). None of these map to crawler failure modes.

### What is missing from the orchestrator's error handling?

The orchestrator needs a crawler-specific failure classifier:
- `ok`: all stages succeeded
- `partial_docs_only`: UI lane produced no capture or refused
- `refused_seam_human_required`: transition record shows a seam that needs human proof
- `freecad_not_running`: no FreeCAD window detected
- `session_blocked_mixed_documents`: non-crawler documents present, session not clean
- `environment_error`: Python import error, missing dependency, or similar
- `workbench_switch_blocked`: Part Design selector not committing (current active blocker)

### What should the orchestrator do when a crawler run produces a refused artifact?

1. Read the refusal artifact and extract the refusal reason.
2. Look up whether this seam has a human-proof record.
3. If no human proof exists: create a BLOCKED task in the orchestrator's queue explaining what the human must do.
4. If human proof exists but the seam is still refusing: escalate with a detailed diagnostic packet.
5. Do NOT retry the same run autonomously — refusals are diagnostic, not transient failures.

---

## 4F: Human Escalation Gates

### Which crawler operations require human proof before autonomous continuation?

Currently blocked seams (as of 2026-03-26):
1. **Part Design workbench selector activation** — human click commits the switch; automated click does not. This is the current active blocker. Manual proof that the selector commits when a human clicks has been demonstrated and recorded but the automated path cannot reproduce it.
2. **Fresh-document confirmation in mixed sessions** — when non-crawler documents are present, `New` is refused. Human must close or manage non-crawler documents before the run.
3. **Cleanup command verification** — `File > Close` submenu capture fails; cleanup refuses until the UIA submenu tree becomes readable. No human action is explicitly required, but the seam is diagnostic/refusal-first.
4. **Workbench-specific body/sketch creation** — `Create body` and `Create sketch` are gated behind the workbench switch, so they are transitively blocked.

### Does the orchestrator have a mechanism to pause and wait for human approval?

**Partially.** The orchestrator has:
- `ApprovalRequiredError` class
- Approval queue (`GET /projects/:project/approvals`)
- Task statuses `BLOCKED` and `FAILED`
- The UI has an `OperatorInputArea` component

But it lacks:
- A domain-specific "human proof required" gate type (distinct from code change approval)
- A way to track which crawler seams have been cleared by human action in past runs
- A structured escalation message describing exactly what the human must do in FreeCAD

### What is the minimum approval interface needed?

A structured gate record stored in the orchestrator's project state:
```json
{
  "gateId": "freecad-workbench-switch-proof",
  "seam": "workbench_selector_activation",
  "description": "Human must open Part Design dropdown and click Part Design to confirm selector commits",
  "status": "pending | cleared | expired",
  "clearedAt": null,
  "evidence": null
}
```

### How should the orchestrator track which gates have been manually cleared?

The orchestrator's `projectMemory.metadata` object can hold a `clearedGates` map. Each cleared gate entry should record: timestamp, who cleared it, and what artifact proves it (e.g., path to a `manual-workbench-click-diagnostic.json` that shows successful selector commit).

---

## 4G: Documentation & Spec Tracking

### Does the orchestrator have a way to read and act on Architect docs?

**Not directly.** The orchestrator's source context service (`SourceContextService`) reads files from a `sourceDirectory` and surfaces excerpts to the Claude planner. If `projectMemory.sourceDirectory` were set to `E:\Teach.Ai\Architect\crawler` and `extraSourceDirectories` included the roadmap and current-state files, the planner would receive these as grounding context.

This is mechanically possible but has not been configured for any crawler project.

### Can it maintain a living spec?

**Not currently.** The orchestrator has no concept of "spec drift". It tracks task history and run snapshots, but it does not compare documented state (Architect docs) against observed state (crawler artifacts).

### What needs to be added?

A periodic spec-check task type that:
1. Reads the Architect docs (`current-status.md`, `current-workstream.md`)
2. Reads the latest crawler run summary JSON
3. Asks Claude to identify discrepancies
4. Creates a task for each discovered drift item

---

## 4H: Orchestrator Structural Changes Needed

### Priority-ordered list

---

#### TASK-001: Create a crawler project in the orchestrator's state store
**What:** Create `E:\Orchestrator\projects\crawler\memory.json` with `projectRoot`, `sourceDirectory`, `architectureRules`, and `projectGoal` populated for the crawler.
**Why:** Without a project entry, the orchestrator has no way to associate tasks with the crawler context, surface Architect docs to the planner, or persist crawler-specific state.
**Scope:** Small (< 1 day)
**Dependency:** None
**Ambiguity:** Should the project slug be `crawler`, `freecad`, or `crawler-freecad`? The orchestrator's project slug is used for file paths and API routing.

---

#### TASK-002: Add a machine-readable run summary to the crawler
**What:** After each pipeline run, the FreeCAD target-local pipeline writes a `run-summary.json` at `E:\Teach.Ai\Tools\Crawler\projects\freecad\run-summary.json` with structured fields (status, lane outcomes, transition status, artifact paths).
**Why:** The orchestrator cannot reliably parse the current free-text `Message:` field in `render_run_summary()`. A structured file at a predictable path is the stable integration seam.
**Scope:** Small (< 1 day)
**Dependency:** None
**Ambiguity:** Should this be a single file (latest run only) or a timestamped archive? A single overwritten file is simpler for the orchestrator to poll.

---

#### TASK-003: Add a Python subprocess invoker to the orchestrator
**What:** A Node.js module `src/crawler-invoker.js` (or similar) that knows how to:
  - Validate the Python venv exists
  - Build the correct subprocess command
  - Set required environment variables
  - Run the crawler subprocess with the correct cwd
  - Stream stdout/stderr to the orchestrator's logger
  - Parse the run-summary.json after completion
  - Return a structured result with the classified outcome
**Why:** The orchestrator currently has no way to invoke Python processes. Without this, any autonomous crawler run requires the Claude Code CLI as an intermediary (fragile, slow, consumes token budget unnecessarily).
**Scope:** Medium (1–3 days)
**Dependency:** TASK-002 (for parsing results)
**Ambiguity:** Should this module be invoked directly from the task engine, or should it be wrapped as an agent (analogous to ClaudeCodeAgent)? A dedicated CrawlerAgent class would integrate cleanly with the existing agent layer.

---

#### TASK-004: Add a crawler artifact reader to the orchestrator
**What:** A Node.js module that reads key crawler output files:
  - `run-summary.json` (latest run outcome)
  - Latest `transitions/*/transition.json` (current seam status)
  - Latest `coaching-state/*/coaching-state.json` (lesson progress)
  - Latest `ui-captures/*/snapshot.json` (FreeCAD UI state)
**Why:** The orchestrator's planner cannot reason about crawler progress without reading these artifacts. Source context selection alone is insufficient — the orchestrator needs to surface specific artifact fields to the planner.
**Scope:** Medium (1–3 days)
**Dependency:** TASK-001, TASK-002
**Ambiguity:** How much artifact content should be surfaced to the planner? Full files are large; excerpts risk losing key fields. A structured summary extractor per artifact type is safer.

---

#### TASK-005: Populate crawler project memory with Architect doc references
**What:** Set `projectMemory.sourceDirectory` to `E:\Teach.Ai\Tools\Crawler`, `extraSourceDirectories` to include `E:\Teach.Ai\Architect\crawler\`, and `architectureRules` to a concise summary of the seam-based progression model and refusal-first policy.
**Why:** Without this, the Claude planner has no grounding context about the crawler's architecture when generating tasks. It will produce generic coding tasks rather than seam-aware crawler tasks.
**Scope:** Small (< 1 day)
**Dependency:** TASK-001
**Ambiguity:** The orchestrator's source context service reads files from `sourceDirectory` and surfaces excerpts. The Architect docs are markdown — will they be indexed correctly? The source inventory system may need to handle markdown files explicitly.

---

#### TASK-006: Add crawler-specific failure classification to the orchestrator
**What:** A failure classifier module that maps crawler run outcomes to orchestrator action categories:
  - `autonomous_retry`: transient environment issue, safe to retry
  - `human_proof_required`: seam is refusal-first, human action needed
  - `environment_blocked`: FreeCAD not running or not foreground
  - `session_blocked`: mixed documents, human must clean up
  - `architecture_blocked`: seam is unproven, diagnostic only
  - `partial_success`: docs lane ok, UI lane failed
**Why:** The current orchestrator failure categories (workspace_not_trusted, restricted_permissions, etc.) are meaningless for crawler failures. Without correct classification, the orchestrator will either retry indefinitely or escalate unnecessarily.
**Scope:** Medium (1–3 days)
**Dependency:** TASK-002, TASK-003
**Ambiguity:** Some failures are ambiguous even with the run-summary.json. The classifier will need heuristics or will need to fall back to `human_proof_required` when uncertain.

---

#### TASK-007: Add human-gate tracking to the orchestrator
**What:** A gate registry mechanism in `projectMemory.metadata.seam_gates` that tracks:
  - Which seams have been cleared by human proof
  - When they were cleared
  - What evidence was provided (e.g., path to manual-assist diagnostic)
  - Whether the clearing is still valid (e.g., has the crawler run since with a different FreeCAD version)
**Why:** Without this, the orchestrator cannot distinguish "this seam was cleared last week" from "this seam has never been proven". It will either attempt seams that are guaranteed to refuse, or block indefinitely on seams that have already been cleared.
**Scope:** Medium (1–3 days)
**Dependency:** TASK-001, TASK-006
**Ambiguity:** How long is a human gate clearing valid? The current workbench switch proof is FreeCAD-version-dependent. A validity window or invalidation condition is needed.

---

#### TASK-008: Add a seam-aware planner prompt extension
**What:** Extend the orchestrator's planner prompt context with crawler-domain vocabulary:
  - Current seam status (from transition record)
  - List of autonomously-runnable vs human-required seams
  - Lane outcome summary from last run
  - Active human gates and their status
**Why:** The generic planner prompt will generate generic tasks. The planner needs domain-specific grounding to propose seam-advancing tasks rather than generic "run the crawler" tasks.
**Scope:** Large (> 3 days)
**Dependency:** TASK-003, TASK-004, TASK-007
**Ambiguity:** This requires either a crawler-specific planner prompt template or a sufficiently detailed context injection into the existing template. The existing `buildPlannerPrompt()` function is extensible but not crawler-aware.

---

#### TASK-009: Add exit code propagation to the crawler CLI
**What:** Modify `crawler/cli.py` to return non-zero exit codes on pipeline failure:
  - 0: status `ok`
  - 1: status `partial` or any stage exception
  - 2: environment error (missing FreeCAD, missing corpus)
**Why:** The current CLI always returns 0, which means the orchestrator cannot use exit code to detect failure. This is the simplest fix to make the invocation contract reliable.
**Scope:** Small (< 1 day)
**Dependency:** None
**Ambiguity:** Returning non-zero for `partial` may break existing scripts that treat any non-zero as a hard failure. A dedicated exit code for `partial` (e.g., 2) vs exception (e.g., 1) would be cleaner.

---

#### TASK-010: Create the legacy orchestration removal assessment
**What:** (Separate from code changes) Document whether `projects/freecad/orchestration/` can be removed or archived. (See `legacy-removal.md` for full assessment.)
**Scope:** Small (< 1 day)
**Dependency:** Human decision required (see legacy-removal.md)

---

## Appendix: Discovered Code/Doc Disagreements

1. The `contracts.md` in `orchestrator-core/docs/stable-v1/` refers to `suggestedAgent: chatgpt or codex` but the constants file uses `claude` and `claude-code`. The contracts doc appears to be stale from an earlier OpenAI-based design.

2. The `Architect/crawler/02-architecture/folder-structure.md` contains only placeholder text — it has never been filled in with actual folder descriptions. This is a documentation gap.

3. The `Architect/crawler/00-current-state/known-bugs.md` and `known-gaps.md` contain only placeholder template text — never filled in. These are documentation gaps.

4. `AGENTS.md` in the FreeCAD project says: "Keep `projects/freecad/orchestration/` isolated from the existing runner until a later approved integration task" — but the Prompt instructions describe the orchestration directory as "legacy first-attempt at orchestration." These are not necessarily contradictory (AGENTS.md says isolated, not integrated), but the intent diverges: AGENTS.md treats it as future-integration-candidate, while the gap analysis brief treats it as legacy-removal-candidate.
