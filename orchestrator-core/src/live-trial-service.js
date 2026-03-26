const crypto = require('crypto');
const { AGENTS, MODES } = require('./constants');
const { validateAgentId } = require('./utils/validation');
const { buildNextTaskPrompt } = require('./utils/prompt-contracts');

const TRIAL_ACTIONS = Object.freeze([
  {
    id: 'summarize_source',
    label: 'Summarize selected source files',
    description: 'Summarize the currently selected bounded source context.',
    defaultTargetAgent: AGENTS.CLAUDE,
    riskLevel: 'low'
  },
  {
    id: 'propose_next_task',
    label: 'Propose next task from bounded context',
    description: 'Propose one next-best task using only bounded source context.',
    defaultTargetAgent: AGENTS.CLAUDE,
    riskLevel: 'medium'
  },
  {
    id: 'review_task_context',
    label: 'Review task context package',
    description: 'Review the current task package for clarity, risks, and missing context.',
    defaultTargetAgent: AGENTS.CLAUDE_CODE,
    riskLevel: 'low'
  },
  {
    id: 'implementation_guidance',
    label: 'Generate implementation guidance',
    description: 'Generate implementation guidance from selected bounded source context.',
    defaultTargetAgent: AGENTS.CLAUDE_CODE,
    riskLevel: 'medium'
  },
  {
    id: 'analyze_code_region',
    label: 'Analyze selected code region or file set',
    description: 'Analyze bounded file-set risks and implementation implications.',
    defaultTargetAgent: AGENTS.CLAUDE_CODE,
    riskLevel: 'medium'
  }
]);

const ACTION_MAP = Object.freeze(
  TRIAL_ACTIONS.reduce((acc, action) => {
    acc[action.id] = action;
    return acc;
  }, {})
);

function normalizeRiskLevel(value, fallback = 'medium') {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (normalized === 'low' || normalized === 'medium' || normalized === 'high') {
    return normalized;
  }
  return fallback;
}

function splitCsv(value) {
  if (!value) {
    return [];
  }
  if (Array.isArray(value)) {
    return value
      .map((entry) => String(entry ?? '').trim())
      .filter(Boolean);
  }
  if (typeof value !== 'string') {
    return [];
  }
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function dedupeList(values = []) {
  const seen = new Set();
  const result = [];
  values.forEach((entry) => {
    if (typeof entry !== 'string') {
      return;
    }
    const normalized = entry.trim();
    const key = normalized.toLowerCase();
    if (!normalized || seen.has(key)) {
      return;
    }
    seen.add(key);
    result.push(normalized);
  });
  return result;
}

class LiveTrialService {
  constructor({
    taskEngine,
    stateManager,
    sourceContextService,
    projectMemory,
    agents = {},
    liveRunConfig = {},
    approvalRequiredErrorClass
  } = {}) {
    this.taskEngine = taskEngine;
    this.stateManager = stateManager;
    this.sourceContextService = sourceContextService;
    this.projectMemory = projectMemory;
    this.agents = agents;
    this.liveRunConfig = liveRunConfig;
    this.ApprovalRequiredError = approvalRequiredErrorClass ?? Error;
  }

  listActions() {
    return TRIAL_ACTIONS.map((action) => ({
      ...action,
      liveEnabled: this.isLiveEnabledForAgent(action.defaultTargetAgent)
    }));
  }

  isLiveEnabledForAgent(agentId) {
    if (!this.liveRunConfig?.enabled) {
      return false;
    }
    if (agentId === AGENTS.CLAUDE) {
      return Boolean(this.liveRunConfig.plannerEnabled);
    }
    return Boolean(this.liveRunConfig.executorEnabled);
  }

  getLiveSummary() {
    return {
      enabled: Boolean(this.liveRunConfig?.enabled),
      plannerEnabled: Boolean(this.liveRunConfig?.plannerEnabled),
      executorEnabled: Boolean(this.liveRunConfig?.executorEnabled)
    };
  }

  normalizeOverrides(baseOverrides = {}, requestOverrides = {}, selectedEntries = []) {
    const base = this.taskEngine?.normalizeSourceOverrides
      ? this.taskEngine.normalizeSourceOverrides(baseOverrides)
      : { pinned: [], excluded: [] };
    const request = this.taskEngine?.normalizeSourceOverrides
      ? this.taskEngine.normalizeSourceOverrides(requestOverrides)
      : { pinned: [], excluded: [] };
    const merged = this.taskEngine?.mergeSourceOverrides
      ? this.taskEngine.mergeSourceOverrides(base, request)
      : {
          pinned: dedupeList([...(base.pinned ?? []), ...(request.pinned ?? [])]),
          excluded: dedupeList([...(base.excluded ?? []), ...(request.excluded ?? [])])
        };

    const selected = dedupeList(selectedEntries);
    if (selected.length > 0) {
      merged.pinned = dedupeList([...selected, ...(merged.pinned ?? [])]);
    }
    merged.excluded = dedupeList(merged.excluded ?? []);
    merged.pinned = (merged.pinned ?? []).filter(
      (entry) => !merged.excluded.some((excluded) => excluded.toLowerCase() === entry.toLowerCase())
    );
    return merged;
  }

  resolveAction(actionId) {
    const normalized = String(actionId ?? '').trim().toLowerCase();
    const action = ACTION_MAP[normalized];
    if (!action) {
      const error = new Error(`Unsupported live trial action: ${actionId}`);
      error.code = 'live_trial_invalid_action';
      error.operatorMessage = 'Unsupported live trial action.';
      throw error;
    }
    return action;
  }

  resolveTargetAgent(action, requestedAgent) {
    if (requestedAgent === undefined || requestedAgent === null || requestedAgent === '') {
      return action.defaultTargetAgent;
    }
    return validateAgentId(requestedAgent);
  }

  async resolveTask(projectSlug, taskId) {
    if (!taskId) {
      return null;
    }
    const task = await this.stateManager.getTask(projectSlug, taskId);
    if (!task) {
      const error = new Error(`Task ${taskId} not found for project ${projectSlug}`);
      error.code = 'not_found';
      throw error;
    }
    return task;
  }

  buildPrompt({ action, task, memory, sourceContext, targetAgent, operatorNote, approvalComment, riskLevel }) {
    const selectedNames = (sourceContext?.selectedEntries ?? []).map((entry) => entry?.name).filter(Boolean);
    const sourceHighlights = (sourceContext?.contentEntries ?? [])
      .slice(0, 3)
      .map((entry) => `${entry.relativePath ?? entry.name}: ${String(entry.excerpt ?? '').replace(/\s+/g, ' ').trim()}`);
    const excerptBlocks = (sourceContext?.contentEntries ?? [])
      .slice(0, 2)
      .map((entry) => `Source excerpt (${entry.relativePath ?? entry.name}):\n${entry.excerpt}`);
    const baseContextLines = [
      `Live trial action: ${action.label}`,
      `Target agent: ${targetAgent}`,
      `Risk level: ${riskLevel}`,
      `Project goal: ${memory?.projectGoal || 'not specified'}`,
      memory?.projectConstraints ? `Project constraints: ${memory.projectConstraints}` : '',
      memory?.architectureRules ? `Architecture rules: ${memory.architectureRules}` : '',
      memory?.operatingNotes ? `Operating notes: ${memory.operatingNotes}` : '',
      task ? `Linked task: ${task.id} (${task.title})` : '',
      selectedNames.length
        ? `Bounded source files/directories (${selectedNames.length}): ${selectedNames.join(', ')}`
        : 'Bounded source files/directories: none selected',
      sourceHighlights.length ? `Source highlights: ${sourceHighlights.join(' | ')}` : '',
      operatorNote ? `Operator note: ${operatorNote}` : '',
      approvalComment ? `Approval comment: ${approvalComment}` : '',
      this.taskEngine?.dryRun ? 'Dry-run mode active: describe intent without claiming real execution.' : '',
      'Do not assume files outside this bounded source selection.'
    ].filter(Boolean);

    if (action.id === 'propose_next_task') {
      return buildNextTaskPrompt({
        projectGoal: memory?.projectGoal || 'Advance the project safely with one next-best task.',
        constraints: [memory?.projectConstraints, memory?.architectureRules].filter(Boolean).join(' | '),
        mode: this.taskEngine?.getMode?.() ?? MODES.MANUAL,
        dryRun: Boolean(this.taskEngine?.dryRun),
        blockedTasks: Array.isArray(memory?.blockedPatterns) ? memory.blockedPatterns : [],
        recentFailures: [],
        historySnapshot: [
          `Live trial bounded selection: ${selectedNames.join(', ') || 'none'}`,
          task ? `Linked task context: ${task.id} ${task.title}` : 'No linked task context',
          ...sourceHighlights
        ],
        guidance: [
          'Return one task proposal JSON object only.',
          'Use only the bounded source context supplied in this trial.'
        ]
      });
    }

    const actionSpecificInstruction = {
      summarize_source:
        'Provide a concise summary of what these files indicate about current project state, risks, and immediate next steps.',
      review_task_context:
        'Review this task context package for missing details, ambiguous requirements, and high-risk assumptions.',
      implementation_guidance:
        'Generate implementation guidance with ordered steps, dependency notes, and likely failure points.',
      analyze_code_region:
        'Analyze the selected code/file region for behavior, risks, and safe change strategy.'
    }[action.id];

    return [
      'You are running a bounded live trial for the orchestrator.',
      ...baseContextLines,
      actionSpecificInstruction,
      ...excerptBlocks,
      'Keep output compact and operator-readable.',
      'If assumptions are required, list them explicitly.'
    ]
      .filter(Boolean)
      .join('\n');
  }

  async prepareTrial(projectSlug, payload = {}) {
    const action = this.resolveAction(payload.actionId);
    const targetAgent = this.resolveTargetAgent(action, payload.targetAgent);
    const task = await this.resolveTask(projectSlug, payload.taskId ? String(payload.taskId).trim() : '');
    const memory = this.projectMemory ? await this.projectMemory.readMemory(projectSlug) : {};
    const selectedEntries = splitCsv(payload.selectedEntries);
    const baseOverrides = task ? this.taskEngine.getTaskSourceOverrides(task) : {};
    const sourceOverrides = this.normalizeOverrides(baseOverrides, payload.sourceOverrides ?? {}, selectedEntries);
    const sourceContext = this.sourceContextService
      ? await this.sourceContextService.collect(projectSlug, { preferences: sourceOverrides })
      : { resolvedPath: '', totalInventory: 0, selectedEntries: [], limited: false, reason: 'unavailable' };
    const operatorNote = String(payload.operatorNote ?? '').trim();
    const approvalComment = String(payload.approvalComment ?? '').trim();
    const riskLevel = normalizeRiskLevel(payload.riskLevel, action.riskLevel);
    const requiresApproval =
      this.taskEngine?.getMode?.() === MODES.MANUAL && (riskLevel === 'medium' || riskLevel === 'high');
    const trialId = payload.trialId ?? crypto.randomUUID();
    const targetThread = targetAgent === AGENTS.CLAUDE ? 'claude-thread' : 'claude-code-thread';
    const prompt = this.buildPrompt({
      action,
      task,
      memory,
      sourceContext,
      targetAgent,
      operatorNote,
      approvalComment,
      riskLevel
    });
    const promptLines = prompt.split('\n').length;
    const selectedSourceFiles = (sourceContext.selectedEntries ?? []).map((entry) => entry.name);
    const sourceSelectionReason = sourceContext.reason === 'selected'
      ? 'Pinned entries prioritized, excluded entries omitted, and bounded selection limits applied.'
      : sourceContext.reason ?? 'No source selection';
    return {
      trialId,
      action,
      task,
      memory,
      prompt,
      targetAgent,
      targetThread,
      riskLevel,
      requiresApproval,
      operatorNote,
      approvalComment,
      sourceContext: {
        resolvedPath: sourceContext.resolvedPath ?? '',
        totalInventory: sourceContext.totalInventory ?? 0,
        limited: Boolean(sourceContext.limited),
        reason: sourceContext.reason ?? '',
        detail: sourceContext.detail ?? '',
        selectedEntries: (sourceContext.selectedEntries ?? []).map((entry) => ({
          name: entry.name,
          relativePath: entry.relativePath ?? entry.name,
          type: entry.type
        })),
        contentEntries: (sourceContext.contentEntries ?? []).map((entry) => ({
          name: entry.name,
          relativePath: entry.relativePath ?? entry.name,
          excerpt: entry.excerpt,
          truncated: Boolean(entry.truncated)
        })),
        preferences: sourceOverrides,
        selectionReason: sourceSelectionReason
      },
      compactPromptSummary: {
        lineCount: promptLines,
        characterCount: prompt.length,
        promptPreview: prompt.length > 280 ? `${prompt.slice(0, 280)}...` : prompt,
        sourceContextSummary: selectedSourceFiles.length
          ? `${selectedSourceFiles.length} selected entries from ${sourceContext.resolvedPath || 'source'}`
          : 'No source entries selected'
      },
      sendPackage: {
        targetAgent,
        targetThread,
        liveRun: true,
        operatorNote,
        approvalComment,
        selectedSourceFiles,
        sourceOverrides
      },
      approvalState: {
        required: requiresApproval,
        approved: Boolean(payload.approved),
        reason: requiresApproval ? 'Manual mode requires explicit approval before live trial send.' : ''
      }
    };
  }

  buildPreviewResponse(prepared) {
    return {
      trialId: prepared.trialId,
      actionId: prepared.action.id,
      actionLabel: prepared.action.label,
      actionDescription: prepared.action.description,
      liveProviderBacked: true,
      previewOnly: true,
      targetAgent: prepared.targetAgent,
      targetThread: prepared.targetThread,
      taskId: prepared.task?.id ?? '',
      taskSummary: prepared.task
        ? {
            id: prepared.task.id,
            title: prepared.task.title,
            objective: prepared.task.objective ?? '',
            status: prepared.task.status ?? '',
            riskLevel: prepared.task.riskLevel ?? prepared.riskLevel
          }
        : null,
      riskLevel: prepared.riskLevel,
      approvalState: prepared.approvalState,
      sourceContext: prepared.sourceContext,
      sendPackage: prepared.sendPackage,
      compactPromptSummary: prepared.compactPromptSummary
    };
  }

  async previewTrial(projectSlug, payload = {}) {
    const prepared = await this.prepareTrial(projectSlug, payload);
    const preview = this.buildPreviewResponse(prepared);
    await this.taskEngine.logAction(
      projectSlug,
      prepared.task?.id ?? null,
      'trial.preview_generated',
      `${prepared.action.label} preview generated for ${prepared.targetAgent}`,
      {
        correlationId: prepared.trialId,
        source: payload.actor ?? 'human',
        outcome: 'preview_generated',
        riskLevel: prepared.riskLevel,
        metadata: {
          trialId: prepared.trialId,
          actionId: prepared.action.id,
          targetAgent: prepared.targetAgent,
          targetThread: prepared.targetThread,
          sourceFiles: preview.sendPackage.selectedSourceFiles,
          sourceOverrides: preview.sendPackage.sourceOverrides,
          liveProviderBacked: true
        }
      }
    );
    return preview;
  }

  liveDisabledError(targetAgent) {
    const error = new Error(
      targetAgent === AGENTS.CLAUDE
        ? 'Live Claude planner runs are disabled. Enable ANTHROPIC_LIVE_RUNS_ENABLED and ANTHROPIC_PLANNER_LIVE_RUNS_ENABLED.'
        : 'Live Claude Code runs are disabled. Enable ANTHROPIC_LIVE_RUNS_ENABLED and ANTHROPIC_EXECUTOR_LIVE_RUNS_ENABLED.'
    );
    error.code = 'live_trial_disabled';
    return error;
  }

  async executeTrial(projectSlug, payload = {}) {
    const prepared = await this.prepareTrial(projectSlug, payload);
    const preview = this.buildPreviewResponse(prepared);
    const approved = Boolean(payload.approved);

    await this.taskEngine.logAction(
      projectSlug,
      prepared.task?.id ?? null,
      'trial.preview_generated',
      `${prepared.action.label} preview generated for ${prepared.targetAgent}`,
      {
        correlationId: prepared.trialId,
        source: payload.actor ?? 'human',
        outcome: 'preview_generated',
        riskLevel: prepared.riskLevel,
        metadata: {
          trialId: prepared.trialId,
          actionId: prepared.action.id,
          targetAgent: prepared.targetAgent,
          targetThread: prepared.targetThread,
          sourceFiles: preview.sendPackage.selectedSourceFiles,
          sourceOverrides: preview.sendPackage.sourceOverrides,
          liveProviderBacked: true
        }
      }
    );

    if (prepared.requiresApproval && !approved) {
      await this.taskEngine.logAction(
        projectSlug,
        prepared.task?.id ?? null,
        'trial.needs_approval',
        `${prepared.action.label} requires explicit approval before live send`,
        {
          correlationId: prepared.trialId,
          source: payload.actor ?? 'human',
          outcome: 'needs_approval',
          riskLevel: prepared.riskLevel,
          failureReason: 'Approval required before live trial send',
          metadata: {
            trialId: prepared.trialId,
            actionId: prepared.action.id,
            targetAgent: prepared.targetAgent,
            targetThread: prepared.targetThread
          }
        }
      );
      throw new this.ApprovalRequiredError(
        `Live trial ${prepared.action.id} requires explicit approval before send`,
        {
          taskId: prepared.task?.id ?? null,
          riskLevel: prepared.riskLevel,
          details: {
            trialId: prepared.trialId,
            actionId: prepared.action.id,
            targetAgent: prepared.targetAgent,
            targetThread: prepared.targetThread,
            selectedSourceFiles: preview.sendPackage.selectedSourceFiles,
            sourceOverrides: preview.sendPackage.sourceOverrides,
            requestType: 'live_trial'
          }
        }
      );
    }

    if (!this.isLiveEnabledForAgent(prepared.targetAgent)) {
      throw this.liveDisabledError(prepared.targetAgent);
    }

    const agent = prepared.targetAgent === AGENTS.CLAUDE ? this.agents.claudeAgent : this.agents.claudeCodeAgent;
    if (!agent) {
      const error = new Error(`Agent ${prepared.targetAgent} is not available`);
      error.code = 'live_trial_agent_unavailable';
      throw error;
    }

    const correlationId = crypto.randomUUID();
    if (prepared.task?.id) {
      this.taskEngine.correlationTaskMap.set(
        this.taskEngine.correlationKey(projectSlug, correlationId),
        prepared.task.id
      );
    }

    const runContext = {
      taskId: prepared.task?.id ?? '',
      runId: prepared.trialId,
      mode: this.taskEngine.getMode(),
      dryRun: this.taskEngine.dryRun,
      prompt: prepared.prompt,
      taskSummary: prepared.task
        ? {
            id: prepared.task.id,
            title: prepared.task.title,
            objective: prepared.task.objective ?? '',
            description: prepared.task.description ?? '',
            status: prepared.task.status ?? '',
            priority: prepared.task.priority ?? null,
            riskLevel: prepared.riskLevel
          }
        : {
            id: '',
            title: prepared.action.label,
            objective: prepared.action.description,
            description: prepared.action.description,
            status: 'live_trial',
            priority: null,
            riskLevel: prepared.riskLevel
          },
      approvalState: {
        required: prepared.requiresApproval,
        approved,
        comment: prepared.approvalComment
      },
      approvalDetails: {
        taskId: prepared.task?.id ?? '',
        riskLevel: prepared.riskLevel,
        reason: prepared.requiresApproval ? 'Manual approval required for live trial' : '',
        requestType: 'live_trial'
      },
      sourceContext: prepared.sourceContext,
      compactPromptSummary: prepared.compactPromptSummary,
      sendPackage: prepared.sendPackage
    };

    let response;
    if (this.taskEngine.dryRun) {
      response = {
        text: `[dry-run] ${prepared.action.label}`,
        summary: `[dry-run] ${prepared.action.label}`,
        status: 'dry_run',
        provider: null,
        targetProfile: prepared.targetAgent
      };
    } else {
      try {
        response = await agent.sendPrompt(projectSlug, prepared.prompt, {
          correlationId,
          sourcePreferences: prepared.sendPackage.sourceOverrides,
          liveRun: true,
          runContext
        });
      } catch (error) {
        await this.taskEngine.logAction(
          projectSlug,
          prepared.task?.id ?? null,
          'trial.provider_failed',
          error?.operatorMessage ?? error?.message ?? 'Live trial provider request failed',
          {
            correlationId,
            source: payload.actor ?? 'human',
            outcome: 'provider_failed',
            riskLevel: prepared.riskLevel,
            failureReason: error?.operatorMessage ?? error?.message ?? 'Live trial provider request failed',
            metadata: {
              trialId: prepared.trialId,
              actionId: prepared.action.id,
              targetAgent: prepared.targetAgent,
              targetThread: prepared.targetThread
            }
          }
        );
        throw error;
      }
    }

    const providerMetadata = response?.provider
      ? {
          provider: response.provider,
          targetProfile: response.targetProfile ?? prepared.targetAgent,
          externalResponseId: response.externalResponseId ?? '',
          status: response.status ?? '',
          metadata: response.metadata ?? {}
        }
      : null;

    await this.taskEngine.logAction(
      projectSlug,
      prepared.task?.id ?? null,
      'trial.send_confirmed',
      `${prepared.action.label} sent to ${prepared.targetAgent}`,
      {
        correlationId,
        source: payload.actor ?? 'human',
        outcome: this.taskEngine.dryRun ? 'dry_run' : providerMetadata ? 'live_sent' : 'sent',
        riskLevel: prepared.riskLevel,
        metadata: {
          trialId: prepared.trialId,
          actionId: prepared.action.id,
          targetAgent: prepared.targetAgent,
          targetThread: prepared.targetThread,
          sourceFiles: prepared.sendPackage.selectedSourceFiles,
          sourceOverrides: prepared.sendPackage.sourceOverrides,
          operatorNote: prepared.operatorNote,
          approvalComment: prepared.approvalComment,
          liveProviderBacked: true,
          providerResponse: providerMetadata
        }
      }
    );

    if (providerMetadata) {
      await this.taskEngine.logAction(
        projectSlug,
        prepared.task?.id ?? null,
        'trial.provider_response',
        `Provider response received from ${providerMetadata.provider}`,
        {
          correlationId,
          source: payload.actor ?? 'human',
          outcome: providerMetadata.status || 'completed',
          riskLevel: prepared.riskLevel,
          metadata: {
            trialId: prepared.trialId,
            actionId: prepared.action.id,
            providerResponse: providerMetadata
          }
        }
      );
    }

    if (prepared.task?.id) {
      await this.stateManager.addLink(projectSlug, prepared.task.id, 'sourceContexts', {
        id: `trial-${prepared.trialId}`,
        timestamp: new Date().toISOString(),
        resolvedPath: prepared.sourceContext.resolvedPath,
        summary: `Live trial ${prepared.action.id}`,
        entries: prepared.sendPackage.selectedSourceFiles
      });
    }

    return {
      ...preview,
      previewOnly: false,
      approvalState: {
        ...preview.approvalState,
        approved
      },
      correlationId,
      liveRun: true,
      providerResponse: providerMetadata,
      response: {
        summary: response?.summary ?? response?.text ?? '',
        content: response?.text ?? '',
        status: response?.status ?? (providerMetadata ? 'completed' : this.taskEngine.dryRun ? 'dry_run' : 'sent')
      }
    };
  }
}

module.exports = { LiveTrialService, TRIAL_ACTIONS };
