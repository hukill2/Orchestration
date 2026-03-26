const TASK_PROPOSAL_FIELDS = [
  'id',
  'title',
  'description',
  'objective',
  'status',
  'isReady',
  'isApproved',
  'priority',
  'riskLevel',
  'suggestedAgent',
  'dependencies',
  'createdAt',
  'updatedAt'
];

const TASK_PROPOSAL_OPTIONAL = [
  'fileTargets',
  'commandTargets',
  'expectedOutcome',
  'rollbackNotes',
  'metadata'
];

const EXECUTION_RESULT_FIELDS = [
  'taskId',
  'agent',
  'outcome',
  'summary',
  'actionsTaken',
  'filesCreated',
  'filesModified',
  'filesDeleted',
  'commandsRun',
  'retryRecommended',
  'failureReason',
  'timestamp',
  'correlationId',
  'classification',
  'repoRoot',
  'mode',
  'model',
  'commandsAttempted',
  'filesystem',
  'execution',
  'validation',
  'blocker'
];

const APPROVAL_PACKET_FIELDS = [
  'taskId',
  'agent',
  'reason',
  'riskLevel',
  'intendedActions',
  'affectedFiles',
  'affectedCommands',
  'requestedAt',
  'correlationId'
];

const WRITE_PROPOSAL_FIELDS = [
  'taskId',
  'agent',
  'summary',
  'riskLevel',
  'proposedAt',
  'correlationId',
  'changes'
];

function toBullets(items) {
  return items.map((item) => `- ${item}`).join('\n');
}

function buildContextLines(context = {}) {
  const lines = [];
  if (context.projectGoal) {
    lines.push(`Project goal: ${context.projectGoal}`);
  }
  if (context.constraints) {
    lines.push(`Constraints: ${context.constraints}`);
  }
  if (context.currentTask) {
    lines.push(`Current task: ${context.currentTask.title} (${context.currentTask.id})`);
  }
  if (context.historySnapshot?.length) {
    lines.push(`Recent notes: ${context.historySnapshot.join(' | ')}`);
  }
  if (context.sourceContextSummary) {
    lines.push(`Bounded source context: ${context.sourceContextSummary}`);
  }
  if (context.sourceHighlights?.length) {
    lines.push(`Source highlights: ${context.sourceHighlights.join(' | ')}`);
  }
  if (context.mode) {
    lines.push(`Mode: ${context.mode}`);
  }
  if (context.dryRun) {
    lines.push('Dry-run mode is active: do not claim side effects.');
  }
  if (context.approvalPending) {
    lines.push('Awaiting a human approval decision.');
  }
  if (context.recentFailures?.length) {
    lines.push(`Recent failures: ${context.recentFailures.join(' | ')}`);
  }
  if (context.blockedTasks?.length) {
    lines.push(`Blocked tasks: ${context.blockedTasks.join(', ')}`);
  }
  if (context.targetAgent) {
    lines.push(`Active target agent: ${context.targetAgent}`);
  }
  if (context.targetProfile) {
    lines.push(`Active target profile: ${context.targetProfile}`);
  }
  if (context.targetModel) {
    lines.push(`Active target model: ${context.targetModel}`);
  }
  if (context.handoffTargetAgent) {
    lines.push(`Downstream handoff target: ${context.handoffTargetAgent}`);
  }
  if (context.handoffTargetProfile) {
    lines.push(`Downstream handoff profile: ${context.handoffTargetProfile}`);
  }
  if (context.handoffTargetModel) {
    lines.push(`Downstream handoff model: ${context.handoffTargetModel}`);
  }
  return lines;
}

function buildPlannerPrompt(context = {}) {
  const lines = [
    'You are the orchestrator planner. Respond with one JSON object that matches the Task Proposal schema.',
    'Return JSON only; no markdown fences, code blocks, or narrative commentary.'
  ];
  const contextLines = buildContextLines(context);
  if (contextLines.length) {
    lines.push('Context:');
    lines.push(...contextLines);
  }
  lines.push('Required Task Proposal schema fields:');
  lines.push(toBullets(TASK_PROPOSAL_FIELDS));
  lines.push('Optional fields you may include when they clarify the work:');
  lines.push(toBullets(TASK_PROPOSAL_OPTIONAL));
  if (context.handoffTargetAgent === 'claude-code' || context.handoffTargetProfile === 'executor') {
    lines.push('You are preparing a downstream handoff for Claude Code. Shape the proposal like an execution-ready operator/developer directive.');
    lines.push('Within title, description, objective, expectedOutcome, and metadata, organize the handoff around: Current state, Objective, Constraints, Required outputs, and Safety and approval notes.');
    if (context.handoffTargetModel) {
      lines.push(`Tailor the directive for the configured Claude Code model: ${context.handoffTargetModel} (${context.handoffTargetProfile ?? 'executor'} profile).`);
    }
  }
  lines.push('Ensure isReady, isApproved, riskLevel, suggestedAgent, dependencies, and expectedOutcome (when relevant) are explicitly populated.');
  lines.push('IMPORTANT: dependencies must be a flat array of task ID strings (e.g. ["abc-123", "def-456"]). Do NOT use objects inside dependencies — plain string IDs only.');
  lines.push('Ground the proposal in the bounded source excerpts and task context provided here, not only filenames or directory labels.');
  if (context.guidance?.length) {
    lines.push('Additional guidance:');
    lines.push(...context.guidance);
  }
  lines.push('Do not propose tasks that duplicate completed, failed, or blocked work.');
  lines.push('Account for dependencies and list any prior task IDs inside the dependencies array as plain strings.');
  return lines.join('\n\n');
}

function buildNextTaskPrompt(context = {}) {
  const nextGuidance = [
    'Focus on the next highest-value step toward the project goal that can run safely.',
    'Avoid repeating titles or descriptions already in the project.',
    'Include dependency references when the work relies on other tasks.'
  ];
  const guidance = [...(context.guidance ?? []), ...nextGuidance];
  const merged = { ...context, guidance };
  return buildPlannerPrompt(merged);
}

function buildExecutorPrompt(context = {}) {
  const lines = [
    'You are the orchestrator executor. Respond with one JSON object that matches the Execution Result schema.',
    'Return JSON only; do not include markdown, code blocks, or unrelated prose.'
  ];
  const contextLines = buildContextLines(context);
  if (contextLines.length) {
    lines.push('Context:');
    lines.push(...contextLines);
  }
  lines.push('Execution Result schema fields (required):');
  lines.push(toBullets(EXECUTION_RESULT_FIELDS));
  lines.push('Optional structured write proposal fields:');
  lines.push(toBullets(WRITE_PROPOSAL_FIELDS));
  lines.push('Use an execution-oriented directive structure internally: Current state, Objective, Constraints, Required outputs, and Safety and approval notes.');
  if (context.targetProfile === 'executor' || context.targetAgent === 'claude-code') {
    lines.push('This response is for the Claude Code executor path. Prefer concrete implementation steps over conversational summaries.');
    if (context.targetModel) {
      lines.push(`The configured Claude Code model/profile for this path is ${context.targetModel} (${context.targetProfile ?? 'executor'}).`);
    }
    lines.push('For active execution tasks, work directly inside the provided repo root. Inspect files, modify files in place, and run relevant validation commands when permitted.');
    lines.push('Do not return generic "run this locally" instructions. If blocked, return a structured blocker packet with classification, blocker.type, blocker.reason, and blocker.evidence.');
  }
  lines.push('Always include actionsTaken, filesCreated, filesModified, filesDeleted, commandsRun, retryRecommended, failureReason, timestamp, and correlationId.');
  lines.push('Always include classification, repoRoot, mode, model, commandsAttempted, filesystem, execution, validation, and blocker.');
  lines.push('Include approvalRequest when execution cannot safely proceed.');
  lines.push('If you are proposing file changes instead of applying them directly, return outcome as needs_approval and include writeProposal with one or more explicit file operations.');
  lines.push('Offer nextTaskSuggestion only with a concrete follow-up idea.');
  lines.push('When dryRun is active, describe intended actions but state that side effects are simulated.');
  lines.push('Provide failureReason even if it is an empty string when nothing failed.');
  lines.push('Ground the result in the bounded source excerpts provided here, not only filenames or directory labels.');
  lines.push('If this execution path cannot directly write files, do not claim file changes. Keep file arrays empty and explain that the result is analysis or guidance only.');
  lines.push('For create/update actions, prefer full file content in writeProposal.changes[].content. Use patch only as supplemental context when needed.');
  return lines.join('\n\n');
}

function buildApprovalPrompt(context = {}) {
  const lines = [
    'You are explaining why a task needs approval. Reference the Approval Packet schema fields in your explanation.',
    'Focus on risk, intended actions, affected files or commands, and what approval unlocks.'
  ];
  const contextLines = buildContextLines(context);
  if (contextLines.length) {
    lines.push('Context:');
    lines.push(...contextLines);
  }
  lines.push('Approval packet expectation:');
  lines.push(toBullets(APPROVAL_PACKET_FIELDS));
  lines.push('Mention what happens if approved versus rejected.');
  lines.push('If dryRun mode is active, clarify that the work is simulated until approval is granted.');
  return lines.join('\n\n');
}

function buildFailurePrompt(context = {}) {
  const lines = [
    'You are summarizing a failure or retry recommendation. Explain the failure reason, impacted artifacts, and what a retry would do.',
    'Use the same schema language as the Execution Result contract for retryRecommended and failureReason.'
  ];
  const contextLines = buildContextLines(context);
  if (contextLines.length) {
    lines.push('Context:');
    lines.push(...contextLines);
  }
  lines.push('Mention whether retryRecommended is true or false, and include failureReason even if it is empty.');
  lines.push('If the task should be blocked rather than retried, state that decision clearly.');
  lines.push('Offer a nextTaskSuggestion only when you have a follow-up that avoids repeated failure.');
  return lines.join('\n\n');
}

module.exports = {
  buildPlannerPrompt,
  buildExecutorPrompt,
  buildNextTaskPrompt,
  buildApprovalPrompt,
  buildFailurePrompt
};
