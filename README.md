# Desktop-First Orchestrator

This workspace hosts a file-based orchestrator that coordinates ChatGPT as planner and Codex as executor. The backend stays project-scoped under [`E:\Orchestrator\projects`](E:\Orchestrator\projects), the API is served from [`E:\Orchestrator\orchestrator-core`](E:\Orchestrator\orchestrator-core), and the dashboard lives in [`E:\Orchestrator\ui`](E:\Orchestrator\ui).

## Run
- Backend: `cd orchestrator-core && npm install && npm run dev`
- UI: `cd ui && npm install && npm run dev`
- Core tests: `cd orchestrator-core && npm test`
- UI production check: `cd ui && npm run build`

## Project workflow
- One backend-backed project workspace is shared across desktop and tailnet/mobile clients. If both clients are pointed at the same backend, they see the same tasks, chats, runs, and project state.
- Use the shell header to create a project, switch the active project, and confirm which project the current workbench is using.
- Project creation collects:
  - project name
  - project root directory
  - a safe slug derived from the name
- Switching projects refreshes project-scoped state instead of mixing it:
  - source-of-truth configuration
  - tasks and approvals
  - timeline and activity
  - GPT/Codex thread context
- Deleting a project from the shell removes only the Orchestrator-managed state for that project:
  - tasks
  - approvals
  - thread history
  - run snapshots / apply backups
  - logs
- Deleting a project does **not** delete your source-of-truth files or existing project files outside the Orchestrator storage folder. The UI asks for confirmation before it proceeds.
- Before a remote queue is synced, the task workbench can show starter/local content. The UI now labels starter/local versus synced/remote task origin explicitly so first-run operators know what they are looking at.

## Project root vs source-of-truth inputs
- `projectRoot` is the main directory selected when the project is created.
- `sourceDirectory` is the primary source-of-truth directory used for inventory and bounded context packaging.
- Each project can also include:
  - extra source folders
  - extra individual source files
- Settings keeps these roles visible:
  - main project directory
  - primary source directory
  - extra source folders
  - extra source files
- Inventory and bounded packaging use the primary source directory plus all extra folders/files, with duplicate files removed before packaging.
- Project-level source preferences and task-level source overrides still apply on top of the aggregated inputs.

## Core contracts
- Stable v1 contract docs live in [`E:\Orchestrator\orchestrator-core\docs\stable-v1\contracts.md`](E:\Orchestrator\orchestrator-core\docs\stable-v1\contracts.md).
- Example payloads live in [`E:\Orchestrator\orchestrator-core\docs\stable-v1\examples`](E:\Orchestrator\orchestrator-core\docs\stable-v1\examples).
- The orchestrator validates task proposals, execution results, approval packets, project memory, and API payloads before they mutate state.

### OpenAI Responses adapter (backend)
- Adapter module: `orchestrator-core/src/openai-responses-adapter.js`.
- Purpose: normalize a live Responses API bridge behind a stable orchestrator-facing request/response contract.
- Target profiles:
  - `gpt` profile for planner-oriented prompts (`OPENAI_RESPONSES_GPT_MODEL`)
  - `codex` profile for executor-oriented prompts (`OPENAI_RESPONSES_CODEX_MODEL`)
- Required environment variables:
  - `OPENAI_API_KEY`
  - `OPENAI_RESPONSES_GPT_MODEL`
  - `OPENAI_RESPONSES_CODEX_MODEL`
- Optional:
  - `OPENAI_BASE_URL` (defaults to `https://api.openai.com/v1`)
  - `OPENAI_RESPONSES_TIMEOUT_MS` (defaults to `25000`)
- Live-run feature flags:
  - `OPENAI_LIVE_RUNS_ENABLED=true` (global)
  - `OPENAI_GPT_LIVE_RUNS_ENABLED=true` (GPT target)
  - `OPENAI_CODEX_LIVE_RUNS_ENABLED=true` (Codex target)
- Structured write/apply flags:
  - `ORCHESTRATOR_WRITE_APPLY_ENABLED=true` (enables explicit file apply after approval)
  - `ORCHESTRATOR_WRITE_APPLY_BACKUPS=false` (optional; backups are enabled by default)
- Live runs are opt-in per request: task run/rerun must include `liveRun: true` in the request body.
- Failure semantics (structured):
  - configuration errors (`responses_adapter_config_error`)
  - provider/network errors (`responses_adapter_request_error`)
  - timeout-like errors (`responses_adapter_timeout`)
  - malformed provider response (`responses_adapter_response_error`)
- Live task runs and reruns are wired, but still non-default and explicit (`liveRun: true` per request).
- Bounded live trial exercises are available through dedicated APIs and UI controls; these are also explicit operator actions.
- Non-live planner and executor paths now fall back to grounded local responses when the legacy per-agent HTTP connectors are unset, so normal task flows no longer degrade to generic `"stub response"` strings.

### Local Codex executor
- Task-bound Codex runs can now use a real local executor path instead of advisory-only fallback.
- Backend module: `orchestrator-core/src/local-codex-executor.js`.
- The executor launches `codex exec` with `--cd <repoRoot>` and requires structured execution output.
- On Windows, the executor now resolves common `codex` wrappers (`.exe`, `.cmd`, `.ps1`) automatically so local runs do not fail just because the CLI was installed through a shell shim.
- Environment variables:
  - `ORCHESTRATOR_CODEX_EXECUTOR_ENABLED=true|false`
  - `ORCHESTRATOR_CODEX_EXECUTOR_COMMAND` (defaults to `codex`)
  - `ORCHESTRATOR_CODEX_EXECUTOR_TIMEOUT_MS`
  - `ORCHESTRATOR_CODEX_EXECUTOR_SANDBOX` (defaults to `workspace-write`)
- External execution is also supported through `CODEX_API_URL` when you have a separate Codex-compatible worker that can edit inside the repo.
- The external connector now receives full run context, including:
  - `executionMode`
  - `runContext.repoRoot`
  - `runContext.targetModel`
  - bounded source context and task metadata
- Backend status now exposes which Codex execution backend is active:
  - `local_codex_cli`
  - `external_codex_api`
  - `local_fallback`
- If the local executor is unavailable or the repo root is missing, the orchestrator now fails closed with a structured blocker packet instead of treating advisory text as implementation.

### Planner routing
- Originating plans stay GPT-owned.
- New projects seed a first task named `Generate orchestration plan`, and that first planner handoff routes to GPT.
- Auto-planned task proposals are stored directly as tasks instead of being sent to Codex for pre-validation first.
- Codex only receives the implementation handoff after a task exists and is explicitly routed for execution.

### Simplified task lifecycle
- Tasks now use a live-first lifecycle:
  - `draft`
  - `ready`
  - `running`
  - `blocked`
  - `failed`
  - `done`
- Each task also carries:
  - `isReady`
  - `isApproved`
- New tasks default to:
  - `status: draft`
  - `isReady: false`
  - `isApproved: false`
- A task can run when both booleans are `true`.
- Failed or blocked tasks can be retried or resumed without recreating the task, and prior run snapshots remain attached to the task.
- Legacy task files using older statuses are normalized on load so older persisted state does not break the server.

### Source context / thread contracts
- Configure `memory.sourceDirectory` through `POST /projects/:project/memory` (dashboard Settings saves it automatically).
- Project creation and switching use:
  - `GET /projects` to list known projects and the active project
  - `POST /projects` to create a project with `name`, `slug`, and `projectRoot`
  - `POST /projects/active` to switch the active project
- Directory picker behavior: when the browser exposes an absolute local path, the UI saves that path directly; if the picker only returns relative browser-safe metadata, the UI now prompts for manual path entry instead of saving a broken relative value.
- The new `SourceContextService` inventories the source directory recursively (bounded depth), applies whitelists (markdown, text, JSON, YAML, JS/TS/TSX/JSX, config files), caps the selection to 8 entries, and logs why each context was included or rejected.
- Source packaging can aggregate more than one input:
  - one primary source directory
  - additional source folders
  - additional individual source files
- Extra inputs are persisted in project memory as `extraSourceDirectories` and `extraSourceFiles`, and inventory responses now expose grouped source inputs so the UI can show where each file came from.
- The bounded source package now includes compact file excerpts for the selected files, so live trials, task runs, and follow-up proposals are grounded in actual file contents rather than directory labels alone.
- Normal task `run` / `rerun` prompts now use the same bounded file excerpts and schema-driven planner/executor contracts, so downstream Codex execution sees actual source content instead of inventory-only metadata.
- GPT approvals that hand work to Codex are now reformatted into a structured directive with `Current state`, `Objective`, `Constraints`, `Required outputs`, and `Safety and approval notes` sections so Codex receives bounded, execution-oriented instructions instead of freeform chat.
- Before GPT-approved content reaches Codex, the UI stages that structured directive in an editable handoff preview so the operator can review and adjust the exact payload before sending it onward.
- The planner/executor prompt builders and the UI handoff layer both receive the configured Codex profile/model (`codex`, `OPENAI_RESPONSES_CODEX_MODEL`) so GPT can tailor Codex-bound directives to the actual executor target.
- Codex execution can now return a structured `writeProposal` alongside the normal execution result when it wants to propose real file changes instead of only analysis. Those proposals stay pending until the operator previews and applies them explicitly.
- ChatGPT/Codex prompts now collect that bounded context, attach it to both prompt/response thread entries, and emit timeline events (`agent.prompt`, `agent.response`) with `sourceContext` summaries so operators can trace what files influenced each handoff.
- Thread entries now persist `projectId`, `taskId`, and `runId` context when available so task conversations survive refreshes and can be correlated back to runs.
- Approval remains the gate: Codex summaries only reach GPT when approved, and GPT output only reaches Codex after an explicit approve action. Inline UI controls mirror the review workflow.
- Operators can pin preferred source files or exclude noise via `memory.sourcePreferences`. Pinned entries always appear in the bounded context selection (up to the limit), and excluded files are never included, keeping the packaging predictable.
- Tasks can now define `sourceOverrides` (`pinned`/`excluded`) that layer on top of project-level preferences for run previews and task-triggered sends.
- Tasks now link to GPT/Codex thread entries plus approval events and source snapshots, letting the timeline/timeline-detail endpoints expose the exact agent inputs, decisions, and cached source context associated with each task.

### Source preference and task linkage tests
- `orchestrator-core/test/source-context.test.js` covers preference-aware packaging, hidden file filtering, pin ordering, exclusion behavior, and limit enforcement.
- `orchestrator-core/test/project-memory.test.js` ensures `sourcePreferences` persist correctly and reject malformed submissions.
- Existing task/thread/linkage suites now assert that task entities reference GPT/Codex threads, approvals, and context snapshots for easier replay.
- `orchestrator-core/test/api.test.js` adds route coverage for source-directory absolute paths, linked-task creation, task run preview/run, task activity, and task-level source overrides.

## API surface
- `GET /status?project=<slug>` returns mode, dry-run state, paused state, last run summary, alert summaries, and system availability flags.
- `GET /status?project=<slug>` now also exposes the configured live-run target profiles/models (`gptProfile`, `gptModel`, `codexProfile`, `codexModel`) so the UI can label Codex-bound handoffs accurately.
- `GET /status?project=<slug>` also exposes the effective project model-routing policy plus `liveRunSummary.localCodexExecutorEnabled`.
- `GET /projects` lists available projects plus the active project slug.
- `POST /projects` creates a new project registry entry and initializes project-scoped memory/state.
- `POST /projects/active` switches the active project used by the shell and subsequent project-scoped requests.
- `GET/POST /projects/:project/memory` reads and updates project memory.
- `GET /projects/:project/timeline` and related task/correlation endpoints expose replay data from logs and task history.
- `GET /projects/:project/tasks/:taskId/activity` returns a unified task-centric activity stream (task history + thread linkage + approvals + source snapshots + timeline events).
- `GET /projects/:project/export` and `POST /projects/:project/import` move project tasks and memory in one payload.
- `POST /projects/:project/tasks/from-linked` creates a follow-up task from a linked GPT/Codex/approval/source entry and preserves linkage metadata.
- `POST /projects/:project/tasks/:taskId/ready` toggles task readiness directly.
- `GET /projects/:project/tasks/:taskId/run-preview` and `POST /projects/:project/tasks/:taskId/run-preview` return the bounded send package (target thread, ready/approved state, selected files, overrides, compact prompt summary) before execution.
- `POST /projects/:project/tasks/:taskId/run` performs explicit operator-triggered send for a task.
- `POST /projects/:project/tasks/:taskId/rerun` retries failed/blocked tasks with adjustments (`operatorNote`, `approvalComment`, `sourceOverrides`) and preserves prior run snapshots.
- `run`/`rerun` also support `liveRun: true` to route that specific run through the Responses adapter when feature flags allow it.
- In the task workbench, live provider-backed Codex runs stay opt-in: operators must explicitly enable the live provider toggle for preview/run/rerun.
- Codex run previews still show the bounded local-analysis package when live is off, but manual `run`/`rerun` now fail closed with `409 codex_live_required` instead of silently sending a local fallback execution.
- The grounded local fallback remains available for live-trial previews, agent-thread review, and other non-execution surfaces; it is no longer treated as a normal manual Codex execution path.
- `GET/POST /projects/:project/tasks/:taskId/apply-preview` returns the pending structured write proposal with compact current/proposed excerpts before anything is written.
- `POST /projects/:project/tasks/:taskId/apply` applies a previously proposed write package only after explicit approval (`{ approved: true }`) and records backups plus task activity.
- `GET /projects/:project/live-trials` lists bounded provider-backed trial actions and live-gating state.
- `POST /projects/:project/live-trials/preview` builds a bounded live trial preview package (target, approval state, selected source files, prompt summary) without sending to provider.
- `POST /projects/:project/live-trials/execute` sends an explicitly approved live trial through the Responses adapter and records trial activity/timeline events.
- `GET /projects/:project/tasks/:taskId/runs` lists preview/send snapshots for audit and replay.
- `GET /projects/:project/tasks/:taskId/run-comparison` returns a metadata diff between two runs (selected files, overrides, operator notes, target agent/thread).
- `POST /projects/:project/run-snapshots/migrate` explicitly migrates legacy inline `task.runSnapshots` into external storage with optional `pruneInline`.
- `GET /projects/:project/approvals` returns pending approval-required run/rerun entries with filters (`riskLevel`, `task`, `agent`, `requestType`).
- `GET /projects/:project/approvals/:taskId` returns one approval queue detail item.
- `POST /projects/:project/approvals/:taskId/approve` and `/reject` allow direct queue decisions.
- Approval queue items now include `executionClassification`, `operatorActionRequired`, and `executionFailureReason` so blocked Codex reruns are visible before approval.
- `POST /projects/:project/tasks/:taskId/source-overrides` persists task-level source `pinned`/`excluded` overrides.
- `POST /projects/:project/tasks/:taskId/propose` is retained as a compatibility route and now marks the task ready.
- `GET /projects/:project/alerts` lists actionable alerts derived from status, timeline, and project files.
- `GET /projects/:project/alerts/:alertId` resolves an alert to linked task and correlation context.
- `POST /projects/:project/alerts/:alertId/approve`
- `POST /projects/:project/alerts/:alertId/reject`
- `POST /projects/:project/alerts/:alertId/retry`
- `POST /projects/:project/alerts/:alertId/acknowledge`
- `POST /projects/:project/tasks/:taskId/retry` retries failed or blocked tasks directly when allowed.
- `POST /projects/:project/chat-thread` and `/projects/:project/codex-thread` append operator remarks to the persisted agent threads.
- `GET /projects/:project/timeline` now surfaces `agent.prompt` and `agent.response` events so you can audit handoffs, source-context metadata, and approval decisions.


### Alert payload samples
- `GET /projects/:project/alerts` returns the JSON list root shown in `docs/stable-v1/examples/alerts.samples.json` under the `list` key.
- `GET /projects/:project/alerts/:alertId` and `POST /projects/:project/alerts/:alertId/:action` return the `detail` and `action` samples from the same file, illustrating the approved/rejected response bodies.
- Approval queue payload examples live in `orchestrator-core/docs/stable-v1/examples/approval-queue.samples.json` (`list`, `detail`, `approveAction`, `rejectAction`).

## Auth and state
- Set `ORCHESTRATOR_TOKEN` in the backend environment to require `X-Orchestrator-Token` or `Authorization: Bearer <token>`.
- Set `ORCHESTRATOR_DRY_RUN=true` to keep orchestration decisions and logs without executing agent actions.
- Project data remains file-based: `tasks.json`, `memory.json`, and per-project log files stay under the project directory or project log directory.

## Operator panel
- The dashboard status surface shows current mode, dry-run, paused state, last blocked task, last failure summary, and actionable alerts.
- The shell header now shows the active project, supports immediate project switching, and opens the project-creation modal for first-run setup.
- In manual mode, the Tasks workbench now presents a staged operator lane over the existing backend lifecycle:
  - `Draft`
  - `Ready for approval`
  - `Approved`
  - `In GPT`
  - `In Codex`
  - `Awaiting file apply`
  - `Done`
- The selected task now defaults to one current stage, one primary action, and at most one secondary action so operators do not have to navigate raw backend concepts first.
- Advanced mechanics remain available behind `Inspect details`, including:
  - thread panes and linkage
  - handoff payload internals
  - run preview/send/retry controls
  - raw activity and comparison history
  - write/apply review machinery
- Backend task states and approvals are unchanged under the hood; the staged lane is a UI abstraction only.
- Alerts can open task details, jump the timeline to a task or correlation, retry blocked or failed work, approve or reject pending tasks, and acknowledge non-critical alerts.
- A dedicated Approvals view now shows a queue of pending run/rerun approvals with filters (risk, task, agent, run type) and inline approve/reject actions.
- Approval queue cards now call out advisory-only Codex failures directly:
  - `Advisory drift`
  - `Operator action required`
  - the prior execution failure reason
- The Approvals view also surfaces staged write proposals in a separate review list so operators can jump directly into the write preview/apply review flow from one place.
- The timeline panel filters by task, correlation, outcome, and event type, and the task panel uses the live remote queue when available.
- Pending tasks now surface an explicit `Propose` action before `Approve`, so operators keep the `pending → proposed → approved` lifecycle intentional.
- Task runs now separate preview vs execution: operators can inspect a compact bounded package first, then confirm run or rerun with adjustments.
- Staged write proposals now have a dedicated operator review step in the task workbench: the UI shows the target file, action type, approval requirement, compact change summary, and a bounded before/after apply preview before `Approve and apply changes` becomes available.
- Write/apply activity is grouped in the task activity tab so operators can distinguish proposal staged, preview generated, and write applied without losing the underlying audit types.
- Failed or rejected tasks can be archived from the active workbench view without deleting them. The default task list hides archived items, and `Show cleared` restores them for audit review or re-activation.
- Cleared tasks remain project-scoped: switching projects refreshes the active-list visibility state from that project's memory, so one project's archived failures do not leak into another project's workbench.
- Settings now separates project setup from runtime work:
  - source-of-truth configuration
  - extra source folders/files
  - source inventory and pin/exclude preferences
  - model routing policy
  - live trial controls
  - global orchestrator controls
  - remote orchestration configuration
- Settings now persists a per-project model-routing policy in project memory metadata:
  - cheap/default model
  - GPT planner model
  - Codex executor model
  - escalation model
  - escalation cap
- Live-provider runs now show explicit activity/timeline differentiation between preview, live send, provider response, and provider failure.
- Live trial exercises are clearly labeled provider-backed in Settings and stay explicit/non-default (preview and send are separate actions).
- Live trial activities emit `trial.preview_generated`, `trial.send_confirmed`, `trial.provider_response`, and `trial.provider_failed` timeline events.
- Task run history stores both `preview_generated` and `send_confirmed` snapshots so replay clearly distinguishes intent from actual send.
- Task details include run-comparison metadata for selected files, source overrides, operator notes, approval comments, and target agent changes.
- Reruns no longer bypass approval gates: if a rerun is medium/high risk in manual mode, operators must approve explicitly again before send.
- Approval-blocked reruns return structured `409` responses with `{ code, message, approvalRequired, riskLevel, taskId, details }` so the UI can render a reason block (target, source files, overrides, run/rerun type).

## Current limitations
- The UI still carries some legacy layout noise from earlier iterations, but the alert actions and task/timeline wiring build cleanly.
- Alert acknowledgement is stored in project memory metadata, so dismissals are project-scoped rather than user-scoped.
- Project switching is file-based and intended for a single operator environment; the active-project registry is not a multi-user session store.
- Extra source inputs must still resolve to safe local paths and remain subject to bounded inventory/package limits; this pass does not add full indexing or search across arbitrary external trees.
- Clearing a task from the active view is only a visibility flag stored project-scoped. The task record, activity, approvals, and timeline remain intact for audit/history use.
- The structured GPT→Codex handoff improves directive quality, but it does not bypass approval, source-bounding, or write/apply safety checks; Codex still only writes when a validated `writeProposal` is explicitly approved and applied.
- Editing a GPT→Codex handoff in the UI changes the downstream directive text only; it does not change the active source bounds, approval requirements, or explicit apply gate.
- Retry resets a failed or blocked task into `approved` or `proposed` based on current risk and mode; it does not auto-execute the retried task.
- Run snapshots are now stored externally in `projects/<slug>/run-snapshots.json`; legacy inline snapshots in `tasks.json` are still read for compatibility.
- Live-provider metadata (`provider`, `targetProfile`, `externalResponseId`, status, run linkage) is persisted in run snapshots, task linkage metadata, and timeline logs.
- Live trial sends currently return normalized provider metadata and compact summaries; streaming responses are not implemented yet.
- The Responses-backed GPT path remains analysis/planning oriented.
- Task-bound Codex runs can now use the local executor path to perform real repo work when `codex` is installed and the executor is enabled.
- Advisory/local fallback still exists, but it now fails closed for task execution instead of being treated as completed implementation.
- Real file changes now require a separate explicit apply phase: the executor must return a validated `writeProposal`, the project must have `ORCHESTRATOR_WRITE_APPLY_ENABLED=true`, and the operator must review `/apply-preview` and then call `/apply` with `approved: true`.
- The local fallback path remains analysis-only and will not emit writable file changes.
- The current apply engine only supports file-scoped `create`, `update`, `delete`, and `rename` operations inside the configured source directory. For `create` and `update`, full file `content` is required; patch-only proposals can be previewed but are not applied.
- Snapshot retention policy is now explicit (`maxSnapshotsPerTask`, archive plan metadata) but archival writes are still future work.
- Legacy snapshot migration is explicit via API and dedupes safely before optional inline pruning.
- Source contexts rely on valid limit-sized inventories; missing/invalid directories gracefully degrade to contextual warnings in the timeline logs.
