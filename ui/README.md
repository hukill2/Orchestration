# UI Shell

Lightweight dashboard shell built with Vite + React + Tailwind. It connects to orchestrator-core via WebSocket (ws://localhost:4000/ws by default) for live status updates and previews.

## Quick start
1. `npm install`
2. `npm run dev`
3. Navigate to the served URL (usually http://localhost:5173).

Update VITE_WS_URL in .env or inline environment variables to point to a different backend while you develop. Tailwind & Vite deliver a fast feedback loop.

## Terminal workflow notes

- Newest-Entry Highlighting: Each stream rings the latest prompt/response so operators can spot fresh context instantly.
- Terminal Controls: ChatGPT and Codex panes each keep their own approve/deny/send buttons plus dedicated inputs so actions stay scoped per agent.
- Codex-to-GPT Handoff: Approving a Codex summary forwards that summary plus any operator notes into the ChatGPT stream while deny keeps it local.
- GPT Feedback Loop: ChatGPT send keeps text in the planner, approve pushes the output onward to Codex, and deny blocks the handoff.
- Task-bound terminal approve/send now routes through the backend task run/rerun pipeline instead of bypassing it through direct agent chat.
- Project Source Directory: Settings records a directory reference and saves it through project memory instead of ingesting uploads.
- Source Preference Controls: Operators can pin or exclude inventory entries directly in Settings.
- Model Routing Controls: Settings now exposes per-project model routing fields for cheap/default, GPT planner, Codex executor, escalation model, and escalation cap.
- Task Operable View: Task details support create-from-link actions, bounded run-preview transparency, explicit run/send, retry-with-adjustments, task-level source overrides, unified activity replay, and lightweight run comparisons.
- Rerun Safety: retry-with-adjustments does not auto-approve medium/high-risk work; reruns still require explicit approval when policy requires it.
- Approval-Required UX: when rerun is blocked by policy, the UI displays the structured backend response (including risk level) instead of a generic failure.
- Approval Queue: a dedicated sidebar view lists pending run/rerun approvals with filters (risk, task, agent, run type) and inline approve/reject actions.
- Approval Detail Block: task panel previews now surface structured approval reasons (taskId, risk, reason, target agent/thread, selected files, overrides, run type).
- Approval Queue Execution Signals: approval cards now surface `Advisory drift`, `Operator action required`, and the latest execution failure reason when a Codex rerun previously failed without implementation evidence.
