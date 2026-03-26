const crypto = require('crypto');

function firstSentence(text = '') {
  const normalized = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return '';
  }
  const match = normalized.match(/(.+?[.!?])(\s|$)/);
  if (match) {
    return match[1].trim();
  }
  return normalized.slice(0, 180);
}

function summarizeSourceContent(sourceContext = {}) {
  const entries = Array.isArray(sourceContext?.contentEntries) ? sourceContext.contentEntries : [];
  if (entries.length === 0) {
    return {
      summary: 'No bounded file contents were attached.',
      files: [],
      excerptBlock: ''
    };
  }
  const files = entries.slice(0, 3).map((entry) => entry.relativePath ?? entry.name).filter(Boolean);
  const summary = entries
    .slice(0, 3)
    .map((entry) => `${entry.relativePath ?? entry.name}: ${firstSentence(entry.excerpt)}`)
    .join(' | ');
  const excerptBlock = entries
    .slice(0, 2)
    .map((entry) => `File ${entry.relativePath ?? entry.name}:\n${entry.excerpt}`)
    .join('\n\n');
  return { summary, files, excerptBlock };
}

function extractCurrentTask(prompt = '', runContext = {}) {
  if (runContext?.taskSummary?.id || runContext?.taskId) {
    return {
      id: runContext.taskId ?? runContext.taskSummary.id ?? '',
      title: runContext.taskSummary?.title ?? 'Orchestrator task'
    };
  }
  const taskMatch = String(prompt).match(/Current task:\s*(.+?)\s*\(([^)]+)\)/i);
  if (taskMatch) {
    return { title: taskMatch[1].trim(), id: taskMatch[2].trim() };
  }
  const taskLine = String(prompt).match(/^Task:\s*(.+)$/im);
  return {
    id: `local-${crypto.randomUUID()}`,
    title: taskLine?.[1]?.trim() || 'Orchestrator task'
  };
}

function taskLooksWriteOriented(prompt = '', runContext = {}) {
  const extractedTask = extractCurrentTask(prompt, runContext);
  const haystack = [
    extractedTask.title ?? '',
    runContext?.taskSummary?.title ?? '',
    runContext?.taskSummary?.objective ?? '',
    runContext?.taskSummary?.description ?? ''
  ]
    .join(' ')
    .toLowerCase();
  return ['implement', 'write', 'modify', 'update', 'edit', 'create', 'add', 'change', 'refactor', 'fix']
    .some((term) => haystack.includes(term));
}

function buildTaskProposalResponse(agentId, projectSlug, prompt, options = {}) {
  const now = new Date().toISOString();
  const task = extractCurrentTask(prompt, options.runContext);
  const sourceSummary = summarizeSourceContent(options.sourceContext ?? options.runContext?.sourceContext);
  const title = sourceSummary.files[0]
    ? `Review ${sourceSummary.files[0]} for implementation follow-up`
    : `Review next step for ${projectSlug}`;
  const description = sourceSummary.files[0]
    ? `Ground the next task in ${sourceSummary.files[0]} and the bounded source excerpts already attached.`
    : 'Ground the next task in the current bounded project context.';
  return {
    text: JSON.stringify({
      id: crypto.randomUUID(),
      title,
      description,
      objective: task.title ? `Advance ${task.title} using the bounded project context.` : 'Advance the project safely.',
      status: 'draft',
      isReady: false,
      isApproved: false,
      priority: 4,
      riskLevel: 'medium',
      suggestedAgent: agentId === 'claude' ? 'claude-code' : 'claude',
      dependencies: task.id ? [task.id] : [],
      createdAt: now,
      updatedAt: now,
      expectedOutcome: sourceSummary.summary,
      metadata: {
        generatedBy: 'local-fallback',
        sourceSummary: sourceSummary.summary
      }
    }),
    summary: sourceSummary.summary || description,
    localFallback: true
  };
}

function buildExecutionResultResponse(agentId, prompt, options = {}) {
  const now = new Date().toISOString();
  const task = extractCurrentTask(prompt, options.runContext);
  const sourceSummary = summarizeSourceContent(options.sourceContext ?? options.runContext?.sourceContext);
  const dryRun = Boolean(options.runContext?.dryRun);
  const writeIntent = taskLooksWriteOriented(prompt, options.runContext);
  const repoRoot = String(options.runContext?.repoRoot ?? '').trim();
  const model = String(options.runContext?.targetModel ?? options.model ?? '').trim();
  const nextTaskSuggestion =
    writeIntent && sourceSummary.files.length
      ? `Apply the planned changes to ${sourceSummary.files.join(', ')} using a write-capable execution step.`
      : null;
  const summary = dryRun
    ? `[dry-run] Reviewed ${task.title} using bounded source context.`
    : writeIntent
      ? `${sourceSummary.summary || `Reviewed ${task.title} using bounded source context.`} No file changes were applied on this execution path; this result is grounded analysis only.`
      : sourceSummary.summary || `Reviewed ${task.title} using local bounded context.`;
  const executionResult = {
    taskId: task.id,
    agent: agentId,
    outcome: dryRun ? 'dry_run' : 'success',
    summary,
    actionsTaken: dryRun
      ? [`Would review bounded source context for ${task.title}`]
      : [
          `Reviewed bounded source context for ${task.title}`,
          writeIntent
            ? 'Produced grounded implementation guidance without applying file changes'
            : 'Produced grounded analysis from the bounded source excerpts'
        ],
    filesCreated: [],
    filesModified: [],
    filesDeleted: [],
    commandsRun: [],
    retryRecommended: false,
    failureReason: '',
    timestamp: now,
    correlationId: options.correlationId ?? crypto.randomUUID(),
    classification: writeIntent && !dryRun ? 'advisory_drift' : 'partial_success',
    repoRoot,
    mode: dryRun ? 'dry_run' : 'analysis_only',
    model,
    commandsAttempted: [],
    filesystem: {
      readAccess: true,
      writeAccess: false
    },
    execution: {
      shellAvailable: false,
      processExecutionAvailable: false
    },
    validation: {
      buildAttempted: false,
      buildPassed: null,
      testsAttempted: false,
      testsPassed: null
    },
    blocker:
      writeIntent && !dryRun
        ? {
            type: 'execution_unavailable',
            reason: 'This execution path can only provide grounded analysis and cannot modify the workspace.',
            evidence: ['Local fallback path does not expose filesystem writes or shell execution.']
          }
        : null,
    metadata: {
      localFallback: true,
      sourceFiles: sourceSummary.files,
      executionMode: 'analysis_only',
      fileWritesApplied: false,
      executionClassification: writeIntent && !dryRun ? 'advisory_drift' : 'partial_success'
    }
  };
  if (nextTaskSuggestion) {
    executionResult.nextTaskSuggestion = nextTaskSuggestion;
  }
  return {
    text: JSON.stringify(executionResult),
    summary,
    localFallback: true
  };
}

function buildGenericResponse(agentId, projectSlug, prompt, options = {}) {
  const task = extractCurrentTask(prompt, options.runContext);
  const sourceSummary = summarizeSourceContent(options.sourceContext ?? options.runContext?.sourceContext);
  const summary = sourceSummary.summary || `No bounded source contents were available for ${projectSlug}.`;
  const content = [
    `${agentId === 'claude' ? 'Planner' : 'Executor'} local fallback response for ${task.title}.`,
    summary,
    sourceSummary.excerptBlock ? `Bounded excerpts:\n${sourceSummary.excerptBlock}` : ''
  ]
    .filter(Boolean)
    .join('\n\n');
  return {
    text: content,
    summary,
    localFallback: true
  };
}

function buildLocalAgentResponse(agentId, projectSlug, prompt, options = {}) {
  const normalizedPrompt = String(prompt ?? '');
  if (/task proposal schema/i.test(normalizedPrompt)) {
    return buildTaskProposalResponse(agentId, projectSlug, normalizedPrompt, options);
  }
  if (/execution result schema/i.test(normalizedPrompt)) {
    return buildExecutionResultResponse(agentId, normalizedPrompt, options);
  }
  return buildGenericResponse(agentId, projectSlug, normalizedPrompt, options);
}

module.exports = { buildLocalAgentResponse };
