# Orchestrator Core

Node.js orchestrator core that keeps task state, agent threads, and human guardrails inside `/projects/*` so the core stays stateless. It wires together the ChatGPT planner, Codex executor, a file-backed state store, structured logging, and a token-gated HTTP surface with optional real-time mode/mode switches.

## Quick start
1. `npm install`
2. `npm run dev` (starts Express + WebSocket server on `http://localhost:4000` by default; the WS endpoint is `ws://localhost:4000/ws`)
3. Use `GET /health`, `GET /projects/:project/tasks`, or the provided UI to watch tasks and mode transitions.

## State, logging, and projects
- Every project lives under `/projects/<project-slug>` (default) with the slug validated to `[a-z0-9_-]+` to avoid traversal.
- The project registry tracks named projects, their `projectRoot`, and the currently active project so the UI can create, select, and switch projects without mixing state.
- `DELETE /projects/:project` removes only the Orchestrator-managed project state for that slug (tasks, memory, threads, snapshots, backups, logs). It is intentionally blocked if the configured source-of-truth path overlaps the Orchestrator storage folder, so deleting a project cannot silently remove user source files.
- Tasks are stored in `/projects/<project-slug>/tasks.json`. Each task keeps history entries, Codex summaries, risk metadata, failure counts, and correlation IDs.
- Logs live in `/projects/logs/<project-slug>.log` and include structured fields (timestamp, correlationId, projectSlug, taskId, mode, riskLevel, retryCount, decisionSource, outcome, failureReason) so you can grep and replay guardrail decisions.
- Threads for `chatgpt` and `codex` are persisted per project to keep each agent�s context across prompts.

## Environment variables
| Name | Purpose |
| --- | --- |
| `ORCHESTRATOR_TOKEN` | Secures the HTTP API. Clients must send `X-Orchestrator-Token` or `Authorization: Bearer` with this value. Omit to disable token checks (not recommended in production). |
| `ORCHESTRATOR_PROJECTS_DIR` | Overrides the `projects` folder location. Defaults to `<repo-root>/projects` and is used for task, log, and thread files. |
| `ORCHESTRATOR_DRY_RUN` | When set to `true`, no project files or threads are written and agent prompts/responses are stubbed; guardrail decisions are still logged so you can see what *would* happen. |
| `CHATGPT_API_URL` / `CHATGPT_API_KEY` | Configure the legacy ChatGPT planner connector. Without them, the planner falls back to a bounded local response built from the selected task/source context. |
| `CODEX_API_URL` / `CODEX_API_KEY` | Configure the legacy Codex executor connector. Without them, the executor falls back to a bounded local response built from the selected task/source context. |
| `PORT` | Overrides the HTTP/WS port (default `4000`).

## Task lifecycle & modes
- **Statuses**: `pending ? proposed ? approved ? executing ? complete` with `failed`, `blocked`, and `paused` as terminal or intermediate states when something needs attention.
- **Dual-agent flow**: ChatGPT proposes tasks; Codex confirms alignment; the orchestrator enqueues new tasks only when both agents agree and avoids duplicates.
- **Modes**:
  - `manual`: medium/high-risk tasks (detected by keywords like `delete`, `overwrite`, `upgrade`, etc.) wait for human approval.
  - `auto`: the engine auto-advances tasks through approve/execute/complete without extra human touches.
  - `remote`: the same API/UI can be used from mobile/Render once `ORCHESTRATOR_TOKEN` is supplied.
- **Guardrails**:
  - Risk-aware approval: manual mode blocks medium/high risk tasks until `POST /projects/:project/tasks/:taskId/approve` is called.
  - Pausing/resuming: only `APPROVED` or `EXECUTING` tasks can be paused; resume returns them to `EXECUTING`.
  - Duplicate suppression: the engine deduplicates ChatGPT suggestions per project by title/description.
  - Block on repeated failures: when `failureCount >= 3`, the task transitions to `blocked` and logs the failure reason.
  - Advisory drift fail-closed: Codex `success` results that contain only analysis-only guidance and no file changes, commands, or write proposal are reclassified as failure and marked `executionClassification: advisory_drift`.
  - Dry run: `ORCHESTRATOR_DRY_RUN=true` evaluates guardrails, logs decisions, and stubs agent prompts without touching disk or APIs.

## Real Codex execution path
- Task-bound Codex runs now prefer a local executor path when available.
- The executor module is `src/local-codex-executor.js`.
- It launches `codex exec` with the resolved repo root via `--cd`, a structured output schema, and a captured last-message file for normalization.
- If the executor cannot run, the orchestrator returns a structured blocker packet instead of advisory-only text.
- The execution result now carries `classification`, `repoRoot`, `mode`, `model`, `commandsAttempted`, `filesystem`, `execution`, `validation`, and `blocker`.

## APIs
- `GET /mode`, `POST /mode` � inspect or change between `manual`, `auto`, and `remote`.
- `GET /projects/:project/tasks` � list tasks sorted by priority.
- `DELETE /projects/:project` � delete the Orchestrator-managed state for a project after operator confirmation in the UI; source-of-truth files outside the storage folder are preserved.
- `POST /projects/:project/tasks/propose` � propose a task (validation enforced; malformed payloads now return HTTP 400 and log schema violations).
- `POST /projects/:project/tasks/:taskId/{approve,reject,execute,complete,fail,pause,resume}` � control workflow.
- `GET /agents`, `POST /agents/:agentId/prompt`, `GET /agents/:agentId/thread/:projectSlug` � interact with agent threads; `:agentId` must be `chatgpt` or `codex` and slugs must pass validation.
- All API routes (under `/mode`, `/projects`, `/agents`) honor `ORCHESTRATOR_TOKEN` when it is set.

## Dry-run mode
Set `ORCHESTRATOR_DRY_RUN=true` before starting the server and it:
1. Stops writing to `/projects/*` (use in-memory caches instead).
2. Stubs agent responses and logs `source: 'dry-run'` with the intended prompts.
3. Still enforces guardrails, approvals, and duplicate detection so you can verify behavior without causing side effects.

## Running tests
```
npm test
```
The test suite covers:
- Task engine guardrails (risk gating, approvals, pause/resume, duplicate suppression, dry-run, retry-to-block, logger resilience).
- API surface (token enforcement, approve/reject/pause/resume, slug validation, payload validation, agent prompt/thread guards).

## Known limitations & risks
- No database: state is file-based; keep `/projects` backed up and mounted per environment.
- Token-based auth is static; rotate `ORCHESTRATOR_TOKEN` manually when needed.
- Agent connectors are stubbed until real `CHATGPT_API_*` and `CODEX_API_*` values are provided; ensure credentials stay outside this repo.

## Observability
- Logs include correlation IDs, decision sources, modes, risk levels, retry counts, and failure reasons to help replay what happened.
- Every prompt, approval, retry, failure, pause, and resume is logged both in the task history and the project log file for auditability.

## Source directory inventory
Call `GET /projects/:project/source-directory/inventory` after you set `memory.sourceDirectory` to surface a vetted recursive listing of the folder you point the orchestrator at. The listing stays bounded, keeps directories plus supported file types, and now includes nested `.md`, `.ts`, `.tsx`, `.js`, `.jsx`, `.json`, `.yaml`, `.yml`, and config files so the UI can pin real source files instead of only top-level labels. Missing directories return 404 and invalid (out-of-tree) paths return 400 so the UI can show a safe source-of-truth reference.

The bounded source package used by live trials and task runs now includes compact file excerpts for the selected files. That excerpt set is what reaches prompt builders and the OpenAI Responses adapter, so summaries and follow-up task proposals are grounded in actual source content instead of raw inventory metadata.

Normal `run` / `rerun` task execution now uses the same bounded file excerpts plus the schema-driven executor prompt contract. When Codex returns a valid execution result, the orchestrator records the structured outcome back into task state, activity, and follow-up task suggestions instead of leaving the run as a generic thread-only response.

Live Codex task execution remains explicit. The UI and API only use the Responses adapter when the operator sends `liveRun: true` for that preview/run/rerun path and the feature flags are enabled.

Codex run previews can still show the bounded local-analysis package when `liveRun` is off, but manual `run` / `rerun` now fail closed with `codex_live_required` when only the grounded local fallback is available. That prevents the manual task lane from silently pretending an execution-capable Codex path exists when it does not.

## Execution contracts & validation

### Task proposal schema
The engine now expects every task proposal to contain:
- `id`, `title`, `description`, `objective`
- `status`, `priority`, `riskLevel`, `suggestedAgent`
- `dependencies`, `approvalRequired`, `createdAt`, `updatedAt`
Optional fields such as `fileTargets`, `commandTargets`, `expectedOutcome`, `rollbackNotes`, and `metadata` are also validated. Malformed proposals are rejected before touching disk or mutating the task state.

### Execution result schema
Execution results must carry:
- `taskId`, `agent`, `outcome` (`success | failed | blocked | needs_approval | dry_run`)
- `summary`, `actionsTaken`, `filesCreated`, `filesModified`, `filesDeleted`
- `commandsRun`, `retryRecommended`, `failureReason`, `timestamp`, `correlationId`
- `classification`, `repoRoot`, `mode`, `model`
- `commandsAttempted`, `filesystem`, `execution`, `validation`, `blocker`
Optional metadata, suggestions, or approval requests are also vetted. Invalid agent outputs are logged and ignored so actual task state cannot be corrupted.

### Model routing policy
- The orchestrator is mini-first by default.
- Effective policy is read from project memory metadata at `memory.metadata.modelRouting`.
- Current configurable fields: `cheapModel`, `plannerDefaultModel`, `codexDefaultModel`, `escalationModel`, `escalationCap`.
- Status now exposes the effective routing policy and the current GPT/Codex selected defaults.
- Task runs log model selection or escalation decisions before execution.

### Approval packet schema
Approval packets require:
- `taskId`, `agent`, `reason`, `riskLevel`, `intendedActions`
- `affectedFiles`, `affectedCommands`, `requestedAt`, `correlationId`
Packets are validated before they are surfaced via API/UI and every violation is logged for auditing.

### Risk escalation rules
The orchestrator automatically bumps `riskLevel` when:
- Files are deleted (low risk becomes at least medium).
- Commands hint at system-level or out-of-project activity (e.g., `sudo`, `/etc`, `systemctl`).
- Intention strings contain ambiguous phrases such as `maybe`, `possibly`, or questions.
Out-of-scope paths block execution and force manual approval, and every escalation is captured in the structured logs.

### Validation failure handling
Malformed proposals, execution results, and approval packets now surface a schema.violation entry (with project slug, taskId, correlationId, and payload type) and return HTTP 400 through the API so invalid payloads are logged and never mutate persisted state.




## Prompt contracts

The orchestrator orchestrates its ChatGPT and Codex interactions through `src/utils/prompt-contracts.js`. This module builds the structured prompts that demand schema-compliant JSON outputs and reinforce risk, dependency, and dry-run guidance.

- GPT-to-Codex preparation is now explicitly framed as a bounded operator/developer directive with `Current state`, `Objective`, `Constraints`, `Required outputs`, and `Safety and approval notes`.
- Prompt contexts now carry the configured Codex target profile/model so GPT can tailor executor-bound directives to the active `OPENAI_RESPONSES_CODEX_MODEL` value.
- The UI now stages that Codex-bound directive in an editable handoff preview before it is appended to the Codex thread, so operators can review the exact downstream payload without weakening backend safety gates.

### Planner contract
- Requires Task Proposal schema fields (id, title, description, objective, status, priority, riskLevel, suggestedAgent, dependencies, approvalRequired, createdAt, updatedAt).
- Allows optional fields (`fileTargets`, `commandTargets`, `expectedOutcome`, `rollbackNotes`, `metadata`) only when they clarify a proposal.
- Forces explicit riskLevel, suggested agent, dependencies, and approvalRequired values and reminds planners not to duplicate completed/blocked work.
- Injects project context (goal, blocked tasks, recent failures, mode, dry-run flag) before hitting ChatGPT so the output respects current constraints.
- Builds a specialized �next task� variant that emphasizes dependency tracking, duplicate avoidance, and minimal viable scope for the goal.

### Executor contract
- Demands Execution Result schema compliance (taskId, agent, outcome, summary, actionsTaken, filesCreated/filesModified/filesDeleted, commandsRun, retryRecommended, failureReason, timestamp, correlationId).
- Emphasizes JSON-only replies, mentions approvalRequest when execution cannot proceed, and insists on failureReason text even when empty.
- Adds dry-run reminders so Codex only describes intended actions during simulations.
- Explicitly tells executor paths not to claim file writes unless a write-capable step actually applied them. If the path is analysis-only, file arrays should stay empty and the summary should say so.
- Allows an optional structured `writeProposal` payload for explicit file edits. When a write proposal is present, the executor should return `outcome: "needs_approval"` and describe the pending file operations instead of pretending the files were already changed.

### Write proposal contract
- Top-level required fields: `taskId`, `agent`, `summary`, `riskLevel`, `proposedAt`, `correlationId`, `changes`.
- Each `changes[]` entry requires: `filePath`, `action` (`create`, `update`, `delete`, `rename`), `summary`, `riskLevel`.
- `create` / `update` changes should include full `content` when they are meant to be applyable by the orchestrator. `patch` can be included as supplemental review context.
- `rename` changes require `newPath`.
- Optional fields include `reason`, `rollbackNotes`, `backupNotes`, and `metadata`.

### Approval and failure helpers
- `buildApprovalPrompt` strings describe the Approval Packet schema, highlight risk/intended actions, and mention the dry-run status.
- `buildFailurePrompt` strings reference retry guidance, failureReason, and nextTaskSuggestion etiquette so any follow-up tasks avoid repeated failures.

These prompt contracts work alongside `src/utils/schemas.js` so any malformed proposal or execution response is rejected before it mutates project state.
## Timeline replay

The orchestrator exposes a timeline/replay layer that lets operators inspect lifecycle events without leaving the dashboard. The backend provides the following token-protected endpoints:

- `GET /projects/:project/timeline` � returns structured timeline entries plus filtering by `taskId`, `correlationId`, `outcome`, or `eventType` (limit defaults to 40 entries).
- `GET /projects/:project/tasks/:taskId/timeline` � shortcuts the filter by a specific task.
- `GET /projects/:project/correlations/:correlationId` � surfaces every log entry sharing the same correlation ID (entries include schema violations, approvals, retries, and block transitions).

The dashboard surfaces that data inside the �Run timeline� panel (near the Activity Log). It shows timestamps, event type, decision source, risk, outcomes, and failure reasons. Filter controls let you focus on a single task, correlation, or outcome even on mobile.

## Execution path clarity

- `POST /projects/:project/tasks/:taskId/run` and `/rerun`
  - build a bounded prompt from the selected task, operator notes, approval context, and real source excerpts
  - send that prompt to either the explicit live Responses adapter (`liveRun: true`) or the grounded local fallback / legacy connector path
  - record structured execution results when the response matches the execution-result schema
- Analysis-only vs file-writing
- The local fallback remains analysis-only and never applies edits to the selected source directory.
- Analysis-only fallback results now omit `nextTaskSuggestion` when no concrete follow-up is available instead of emitting an empty placeholder string.
- Manual Codex task execution no longer silently treats advisory fallback as success. If the local executor is disabled/unavailable and no other execution-capable path exists, the run fails closed.
- Live/local executor responses may now include a structured `writeProposal`, but that still does not write files by itself.
  - Real file modification happens only through the explicit apply path (`/projects/:project/tasks/:taskId/apply-preview` then `/apply`) when `ORCHESTRATOR_WRITE_APPLY_ENABLED=true`.
- The stronger GPT→Codex handoff does not bypass approval, schema validation, source bounds, or the explicit apply gate.
- Staged write proposals also surface in the operator approval view so pending apply work is visible before the task workbench opens the full write preview.
- Practical implication
  - If `filesCreated`, `filesModified`, and `filesDeleted` are empty, the run did not change source files yet.
  - If a `writeProposal` exists, the task has a pending apply-ready change package that still requires explicit operator review and approval.
  - The apply engine is project-scoped: it only writes inside the configured source directory, rejects unsafe paths, writes backups by default, and currently requires full file `content` for create/update actions.
