# Stable v1 Contracts

This document freezes the orchestrator v1 contracts. All schema validation and API behavior is project-scoped and file-based.

## Task Proposal Schema
| Field | Type | Notes |
| --- | --- | --- |
| id | string | required, unique task identifier |
| title | string | required, human-friendly summary |
| description | string | required, detailed context |
| objective | string | required, task goal |
| status | string | required, pending/proposed/approved/executing/complete/failed |
| priority | number | required, higher runs first |
| riskLevel | string | required, low/medium/high |
| suggestedAgent | string | required, claude or claude-code (formerly: chatgpt or codex — updated 2026-03-26 after Claude migration) |
| dependencies | array | required, dependent task ids |
| approvalRequired | boolean | required |
| createdAt | string | required ISO timestamp |
| updatedAt | string | required ISO timestamp |
| fileTargets | array | optional safe relative paths |
| commandTargets | array | optional commands |
| expectedOutcome | string | optional |
| rollbackNotes | string | optional |
| metadata | object | optional |

## Execution Result Schema
| Field | Type | Notes |
| --- | --- | --- |
| taskId | string | required |
| agent | string | required, claude or claude-code (formerly: chatgpt or codex — updated 2026-03-26 after Claude migration) |
| outcome | string | required, success/failed/blocked/needs_approval/dry_run |
| summary | string | required |
| actionsTaken | array | required |
| filesCreated | array | required |
| filesModified | array | required |
| filesDeleted | array | required |
| commandsRun | array | required |
| retryRecommended | boolean | required |
| failureReason | string | required, empty string allowed |
| timestamp | string | required ISO timestamp |
| correlationId | string | required |
| classification | string | optional but expected for active execution; success/partial_success/environment_failure/permission_failure/session_unhealthy/repo_not_found/validation_failure/advisory_drift/policy_blocked |
| repoRoot | string | optional but expected for active execution |
| mode | string | optional but expected for active execution |
| model | string | optional but expected for active execution |
| commandsAttempted | array | optional but expected for active execution |
| filesystem | object | optional but expected for active execution |
| execution | object | optional but expected for active execution |
| validation | object | optional but expected for active execution |
| blocker | object/null | optional but expected for blocked active execution |
| nextTaskSuggestion | string | optional |
| approvalRequest | object | optional, must match approval packet schema |
| metadata | object | optional |

## Approval Packet Schema
| Field | Type | Notes |
| --- | --- | --- |
| taskId | string | required |
| agent | string | required |
| reason | string | required |
| riskLevel | string | required, low/medium/high |
| intendedActions | array | required |
| affectedFiles | array | required |
| affectedCommands | array | required |
| requestedAt | string | required ISO timestamp |
| correlationId | string | required |
| metadata | object | optional |

## Timeline Event Shape
Timeline entries merge structured logs and task history:
- `timestamp`
- `type` / `eventType`
- `taskId`
- `correlationId`
- `decisionSource`
- `riskLevel`
- `outcome`
- `failureReason`
- `message`
- `metadata`

## Project Memory Shape
Persisted at `projects/<slug>/memory.json`:
- `projectGoal`, `projectConstraints`, `architectureRules`, `operatingNotes`, `preferredWorkflow`
- `sourceDirectory`
- `sourceDocumentRefs`, `blockedPatterns`, `completedPatterns`
- `sourcePreferences` (`pinned`, `excluded`)
- `metadata`

## Run Preview and Execution Audit Contracts
- `GET|POST /projects/:project/tasks/:taskId/run-preview` returns a bounded send package:
  - target agent/thread
  - task summary/objective
  - approval state
  - selected source files and effective overrides
  - compact prompt/context summary
- `POST /projects/:project/tasks/:taskId/run` confirms a run send.
- `POST /projects/:project/tasks/:taskId/rerun` retries with adjustments (`operatorNote`, `approvalComment`, `sourceOverrides`).
- Rerun safety gate: reruns follow the same approval rules as fresh runs. If approval is still required, rerun returns a preview and waits for explicit approval.
- Approval-required reruns return `409` with:
  - `code` (`approval_required`)
  - `message`
  - `approvalRequired` (`true`)
  - `riskLevel`
  - `taskId`
  - `details` (`approvalDetails` payload with reason, target, selected source files, overrides, and run/rerun type)
- Task run snapshots persist in task state as:
  - `kind: preview` with `outcome: preview_generated`
  - `kind: send` with `outcome: sent|dry_run`
- New snapshot writes go to `projects/<slug>/run-snapshots.json`. Legacy inline `task.runSnapshots` entries are still read for backward compatibility.
- Explicit migration endpoint: `POST /projects/:project/run-snapshots/migrate` with `{ pruneInline?: boolean }`.
- `GET /projects/:project/tasks/:taskId/runs` returns persisted snapshots.
- `GET /projects/:project/tasks/:taskId/run-comparison` returns metadata diffs:
  - selected file additions/removals
  - source override additions/removals
  - operator note change
  - approval comment change
  - target agent change

## Approval Queue Contract
- `GET /projects/:project/approvals` returns pending approval-required items with filters:
  - `riskLevel`
  - `task` (task id/title substring)
  - `agent`
  - `requestType` (`run|rerun`)
- `GET /projects/:project/approvals/:taskId` returns one queue item for task-focused approvals.
- `POST /projects/:project/approvals/:taskId/approve` applies approval directly from queue context.
- `POST /projects/:project/approvals/:taskId/reject` rejects directly from queue context.
- Queue items include a structured `approvalDetails` block:
  - `taskId`
  - `riskLevel`
  - `reason`
  - `targetAgent`
  - `targetThread`
  - `selectedSourceFiles`
  - `sourceOverrides`
  - `requestType`
  - `executionClassification`
  - `operatorActionRequired`
  - `executionFailureReason`

## Local Codex Executor Contract
- Task-bound Codex runs may be executed by the local CLI executor instead of a provider-only text path.
- The executor must operate inside the resolved repo root.
- If execution cannot proceed, it must return a structured blocker packet instead of advisory-only prose.
- Analysis-only fallback is not a valid completion path for active Codex execution.

## Snapshot Retention Groundwork
- Run snapshots are still file-based at `projects/<slug>/run-snapshots.json`.
- Retention policy shape is now explicit via state manager config:
  - `maxSnapshotsPerTask` (default `120`)
  - `archive` (`enabled`, `mode`, `targetFile`) for future archival work
  - `projectScoped: true`
- Current behavior trims oldest snapshots beyond the configured max; no automatic archive write is performed yet.

## Standard API Response Format
- Success responses return JSON resource payloads.
- Validation/client errors return `4xx` with `{ "error": "<message>" }`.
- Server failures return `500` with `{ "error": "<message>" }`.

## OpenAI Responses Adapter Contract (Isolated Layer)
- Module: `src/openai-responses-adapter.js`
- Purpose: convert orchestrator run-preview/run context into OpenAI Responses requests and normalize provider output into a stable internal shape.
- Target profiles:
  - `gpt`
  - `codex`
- Required env vars:
  - `OPENAI_API_KEY`
  - `OPENAI_RESPONSES_GPT_MODEL`
  - `OPENAI_RESPONSES_CODEX_MODEL`
- Optional env vars:
  - `OPENAI_BASE_URL`
  - `OPENAI_RESPONSES_TIMEOUT_MS`
- Normalized output shape:
  - `provider`
  - `targetProfile`
  - `externalResponseId`
  - `status`
  - `summary`
  - `content`
  - `metadata` (model/usage/finishReason/output count)
- Structured failure classes:
  - `responses_adapter_config_error`
  - `responses_adapter_request_error`
  - `responses_adapter_timeout`
  - `responses_adapter_response_error`

## Live Run Gating and Persistence
- Live execution remains opt-in and gated:
  - global flag: `OPENAI_LIVE_RUNS_ENABLED`
  - profile flags: `OPENAI_GPT_LIVE_RUNS_ENABLED`, `OPENAI_CODEX_LIVE_RUNS_ENABLED`
  - per-run request opt-in: `liveRun: true` on `POST /projects/:project/tasks/:taskId/run` or `/rerun`
- If `liveRun` is not requested or flags are disabled, orchestrator preserves existing non-live path.
- Live run snapshots now include explicit metadata:
  - `kind: send` with `outcome: live_sent`
  - `kind: provider_response` with normalized provider payload metadata
  - `kind: provider_failed` on provider-send failures
- Provider response metadata persisted in project-scoped storage includes:
  - `provider`
  - `targetProfile`
  - `externalResponseId`
  - run/task linkage through `runId`, `taskId`, `correlationId`, and timeline/task-link records

## Bounded Live Trial Contract
- Trial APIs stay explicit and non-default:
  - `GET /projects/:project/live-trials`
  - `POST /projects/:project/live-trials/preview`
  - `POST /projects/:project/live-trials/execute`
- Supported bounded trial actions:
  - `summarize_source`
  - `propose_next_task`
  - `review_task_context`
  - `implementation_guidance`
  - `analyze_code_region`
- Preview response shape (compact):
  - `trialId`
  - `actionId` / `actionLabel`
  - `liveProviderBacked` (`true`)
  - `previewOnly` (`true`)
  - `targetAgent` / `targetThread`
  - `riskLevel`
  - `approvalState`
  - `sourceContext` (bounded selected entries + effective overrides + selection reason)
  - `sendPackage` (selected files, overrides, operator notes)
  - `compactPromptSummary`
- Execute response shape (compact):
  - all preview fields, with `previewOnly: false`
  - `liveRun: true`
  - `correlationId`
  - normalized `providerResponse` metadata
  - normalized `response` summary/content/status
- Approval behavior:
  - medium/high trial risk in manual mode requires explicit approval
  - blocked sends return structured `409 approval_required`
- Timeline events for trial flow:
  - `trial.preview_generated`
  - `trial.needs_approval`
  - `trial.send_confirmed`
  - `trial.provider_response`
  - `trial.provider_failed`
