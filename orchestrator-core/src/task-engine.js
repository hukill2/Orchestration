const crypto = require('crypto');
const { STATUSES, LIFECYCLE, MODES, AGENTS } = require('./constants');
const { validateTaskPayload } = require('./utils/validation');
const {
  validateTaskProposal,
  validateExecutionResult,
  validateApprovalPacket,
  validateWriteProposal,
  escalateRiskFromExecution,
  buildStructuredLogEntry,
  buildSchemaViolationEntry
} = require('./utils/schemas');
const {
  buildPlannerPrompt,
  buildExecutorPrompt,
  buildNextTaskPrompt,
  buildApprovalPrompt,
  buildFailurePrompt
} = require('./utils/prompt-contracts');
const { DEFAULT_POLICY, normalizePolicy, resolveModelRoute } = require('./model-routing-policy');

const HIGH_RISK_TERMS = ['delete', 'destroy', 'format', 'shutdown', 'erase', 'reset', 'wipe', 'remove'];
const MEDIUM_RISK_TERMS = ['overwrite', 'replace', 'update', 'modify', 'upgrade', 'install', 'deploy', 'build'];

class ApprovalRequiredError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = 'ApprovalRequiredError';
    this.code = options.code ?? 'approval_required';
    this.approvalRequired = options.approvalRequired ?? true;
    this.riskLevel = options.riskLevel ?? 'medium';
    this.taskId = options.taskId ?? null;
    this.details = options.details ?? null;
  }
}

class TaskEngine {
  constructor({
    stateManager,
    eventBus,
    agentLayer,
    logger,
    dryRun = false,
    writeApplyService = null,
    targetProfiles = {},
    projectMemory = null,
    modelRoutingPolicy = {}
  }) {
    this.stateManager = stateManager;
    this.eventBus = eventBus;
    this.mode = MODES.MANUAL;
    this.agents = agentLayer ?? {};
    this.logger = logger;
    this.dryRun = Boolean(dryRun);
    this.writeApplyService = writeApplyService;
    this.projectMemory = projectMemory;
    this.modelRoutingPolicy = normalizePolicy({ ...DEFAULT_POLICY, ...modelRoutingPolicy });
    this.targetProfiles = {
      [AGENTS.CLAUDE]: {
        profile: targetProfiles?.[AGENTS.CLAUDE]?.profile ?? 'planner',
        model: targetProfiles?.[AGENTS.CLAUDE]?.model ?? ''
      },
      [AGENTS.CLAUDE_CODE]: {
        profile: targetProfiles?.[AGENTS.CLAUDE_CODE]?.profile ?? 'executor',
        model: targetProfiles?.[AGENTS.CLAUDE_CODE]?.model ?? ''
      }
    };
    this.correlationTaskMap = new Map();
    this.eventBus?.on('agent.prompt', (event) => this.handleAgentEvent(event));
    this.eventBus?.on('agent.response', (event) => this.handleAgentEvent(event));
  }

  generateCorrelationId(meta = {}) {
    return meta.correlationId ?? crypto.randomUUID();
  }

  buildLogPayload(projectSlug, taskId, type, message, meta = {}) {
    const correlationId = this.generateCorrelationId(meta);
    const structured = buildStructuredLogEntry({
      projectSlug,
      taskId,
      correlationId,
      mode: this.mode,
      riskLevel: meta.riskLevel ?? meta.risk ?? '',
      retryCount: meta.retryCount ?? meta.retry ?? meta.failureCount ?? 0,
      decisionSource: meta.source ?? 'system',
      outcome: meta.outcome ?? 'pending',
      failureReason: meta.failureReason ?? '',
      metadata: meta.metadata ?? {}
    });
    const payload = { ...structured, ...meta };
    payload.type = type;
    payload.message = message;
    return payload;
  }

  async logAction(projectSlug, taskId, type, message, meta = {}) {
    const payload = this.buildLogPayload(projectSlug, taskId, type, message, meta);
    if (taskId) {
      if (payload.correlationId) {
        this.correlationTaskMap.set(this.correlationKey(projectSlug, payload.correlationId), taskId);
      }
      try {
        const existingTask = await this.stateManager.getTask(projectSlug, taskId);
        if (existingTask) {
          await this.stateManager.addHistoryEntry(projectSlug, taskId, { ...payload, note: message });
        }
      } catch (historyError) {
        console.warn('History log failed', historyError.message, projectSlug, taskId);
      }
    }
    if (this.logger) {
      try {
        await this.logger.log(projectSlug, payload);
      } catch (loggerError) {
        console.warn('Logger failed', loggerError.message, projectSlug, taskId);
      }
    }
    return payload;
  }

  async reportSchemaViolation(projectSlug, taskId, error, context = {}) {
    let historyTarget = 'project-log';
    if (taskId) {
      try {
        const existingTask = await this.stateManager.getTask(projectSlug, taskId);
        if (existingTask) {
          historyTarget = 'task-history';
        }
      } catch (lookupError) {
        console.warn('Schema violation task lookup failed', lookupError.message, projectSlug, taskId);
      }
    }
    const entry = buildSchemaViolationEntry(
      {
        projectSlug,
        taskId,
        correlationId: context.correlationId ?? error?.correlationId ?? '',
        payloadType: context.payloadType ?? error?.payloadType,
        source: context.source ?? 'validation',
        details: {
          ...(context.details ?? {}),
          historyTarget
        },
        context: context.context ?? {}
      },
      error
    );
    try {
      if (this.logger) {
        await this.logger.log(projectSlug, entry);
      }
    } catch (loggerError) {
      console.warn('Logger failed for schema violation', loggerError.message, projectSlug, taskId);
    }
    if (historyTarget === 'task-history' && taskId) {
      try {
        await this.stateManager.addHistoryEntry(projectSlug, taskId, entry);
      } catch (historyError) {
        console.warn('History log failed for schema violation', historyError.message, projectSlug, taskId);
      }
    }
  }

  parseStructuredPayload(text) {
    const raw = typeof text === 'string' ? text.trim() : '';
    if (!raw) {
      throw new Error('Empty structured payload');
    }
    try {
      return JSON.parse(raw);
    } catch (error) {
      const firstBrace = raw.indexOf('{');
      const lastBrace = raw.lastIndexOf('}');
      if (firstBrace >= 0 && lastBrace > firstBrace) {
        return JSON.parse(raw.slice(firstBrace, lastBrace + 1));
      }
      throw error;
    }
  }

  normalizePlannerProposal(candidate) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
      return candidate;
    }
    const normalizedStatus = String(candidate.status ?? '')
      .trim()
      .toLowerCase();
    let status = candidate.status;
    if (normalizedStatus === 'pending' || normalizedStatus === 'proposed') {
      status = STATUSES.DRAFT;
    }
    const isReady =
      candidate.isReady === undefined
        ? normalizedStatus === STATUSES.READY || normalizedStatus === STATUSES.RUNNING || normalizedStatus === STATUSES.DONE
        : candidate.isReady;
    const isApproved =
      candidate.isApproved === undefined
        ? candidate.approvalRequired === false
        : candidate.isApproved;
    // The schema validator requires dependencies to be an array of strings (task IDs).
    // Claude sometimes returns richer objects like { taskId, title, status, note }.
    // Normalize each dependency entry to a plain string so validation passes.
    const rawDeps = Array.isArray(candidate.dependencies) ? candidate.dependencies : [];
    const dependencies = rawDeps.map((dep) => {
      if (typeof dep === 'string') {
        return dep;
      }
      if (dep && typeof dep === 'object') {
        return String(dep.taskId ?? dep.id ?? dep.title ?? '').trim();
      }
      return String(dep ?? '').trim();
    }).filter(Boolean);
    const { approvalRequired, ...rest } = candidate;
    return {
      ...rest,
      status,
      isReady,
      isApproved,
      dependencies
    };
  }

  async parsePlannerProposal(projectSlug, text) {
    if (!text) {
      return null;
    }
    let parsed;
    try {
      parsed = this.normalizePlannerProposal(this.parseStructuredPayload(text));
    } catch (error) {
      await this.reportSchemaViolation(projectSlug, null, error, {
        payloadType: 'taskProposal',
        source: 'planner',
        context: { raw: text }
      });
      return null;
    }
    try {
      return validateTaskProposal(parsed);
    } catch (error) {
      await this.reportSchemaViolation(projectSlug, parsed?.id ?? null, error, {
        payloadType: 'taskProposal',
        source: 'planner',
        context: { raw: parsed }
      });
      return null;
    }
  }

  async parseExecutorResponse(projectSlug, text) {
    if (!text) {
      return null;
    }
    let parsed;
    try {
      parsed = this.parseStructuredPayload(text);
    } catch (error) {
      await this.reportSchemaViolation(projectSlug, null, error, {
        payloadType: 'executionResult',
        source: 'executor',
        context: { raw: text }
      });
      return null;
    }
    try {
      return validateExecutionResult(parsed);
    } catch (error) {
      await this.reportSchemaViolation(projectSlug, parsed?.taskId ?? null, error, {
        payloadType: 'executionResult',
        source: 'executor',
        context: { raw: parsed }
      });
      return null;
    }
  }

  async createTaskFromPlannerPayload(projectSlug, proposal) {
    if (!proposal?.id) {
      return null;
    }
    const tasks = await this.stateManager.readTasks(projectSlug);
    if (tasks.some((task) => task.id === proposal.id || task.title === proposal.title)) {
      return null;
    }
    const task = {
      ...proposal,
      isReady: Boolean(proposal.isReady),
      isApproved: Boolean(proposal.isApproved),
      agent: AGENTS.CLAUDE,
      payload: {},
      history: []
    };
    validateTaskPayload(task);
    await this.stateManager.upsertTask(projectSlug, task);
    await this.logAction(projectSlug, task.id, 'task.proposed', task.title, {
      riskLevel: task.riskLevel,
      outcome: 'proposed',
      source: 'planner',
      metadata: task.metadata
    });
    this.eventBus?.emit('task.planner.added', { projectSlug, task });
    return task;
  }

  async callAgentPrompt(agent, projectSlug, prompt, meta = {}) {
    if (!agent) {
      return null;
    }
    const agentId = agent.agentId ?? meta.agentId ?? '';
    let selectedModel = meta.model ?? '';
    let modelRoute = null;
    if (!selectedModel && agentId) {
      modelRoute = await this.resolveTaskModel(projectSlug, agentId, meta.task ?? meta.currentTask ?? {}, {
        actor: meta.source ?? 'auto',
        operatorOverride: null
      });
      selectedModel = modelRoute.model;
    }
    const correlationId = this.generateCorrelationId(meta);
    const baseMeta = {
      ...meta,
      correlationId,
      source: meta.source ?? 'auto',
      outcome: 'requested',
      model: selectedModel
    };
    await this.logAction(projectSlug, null, 'agent.prompt', prompt, baseMeta);
    if (this.dryRun) {
      const stub = { text: `[dry-run] ${prompt}` };
      await this.logAction(projectSlug, null, 'agent.response', stub.text, {
        ...baseMeta,
        source: 'dry-run',
        outcome: 'skipped'
      });
      return stub;
    }
    const response = await agent.sendPrompt(projectSlug, prompt, baseMeta);
    await this.logAction(projectSlug, null, 'agent.response', response?.text ?? '', {
      ...baseMeta,
      source: 'agent',
      outcome: response?.text ? 'success' : 'empty'
    });
    return response;
  }

  getAgentExecutionContext(agentId) {
    const normalizedAgent = agentId === AGENTS.CLAUDE_CODE ? AGENTS.CLAUDE_CODE : agentId === AGENTS.CLAUDE ? AGENTS.CLAUDE : '';
    if (!normalizedAgent) {
      return {};
    }
    const profile = this.targetProfiles?.[normalizedAgent] ?? {};
    return {
      targetAgent: normalizedAgent,
      targetProfile: profile.profile ?? '',
      targetModel: profile.model ?? ''
    };
  }

  async getProjectModelRoutingPolicy(projectSlug) {
    if (!this.projectMemory?.readMemory) {
      return this.modelRoutingPolicy;
    }
    try {
      const memory = await this.projectMemory.readMemory(projectSlug);
      return normalizePolicy({
        ...this.modelRoutingPolicy,
        ...(memory?.metadata?.modelRouting ?? {})
      });
    } catch (_error) {
      return this.modelRoutingPolicy;
    }
  }

  async resolveRepoRoot(projectSlug, sourceContext = null) {
    if (this.projectMemory?.readMemory) {
      try {
        const memory = await this.projectMemory.readMemory(projectSlug);
        const candidate = String(memory?.projectRoot || memory?.sourceDirectory || '').trim();
        if (candidate) {
          return candidate;
        }
      } catch (_error) {}
    }
    return String(sourceContext?.resolvedPath ?? '').trim();
  }

  async resolveTaskModel(projectSlug, agentId, task, options = {}) {
    const policy = await this.getProjectModelRoutingPolicy(projectSlug);
    const route = resolveModelRoute({
      agentId,
      task,
      policy,
      operatorOverride: options.operatorOverride ?? null
    });
    if (task?.id && options.skipLogging !== true) {
      if (options.operatorOverride?.model) {
        await this.logAction(
          projectSlug,
          task.id,
          'model.route.operator_override',
          `Operator forced ${agentId} to use ${route.model}`,
          {
            source: options.actor ?? 'system',
            outcome: 'selected',
            metadata: {
              agentId,
              taskId: task.id,
              requestedModel: options.operatorOverride.model,
              requestedReason: options.operatorOverride.reason ?? '',
              selectedModel: route.model,
              defaultModel: route.defaultModel
            }
          }
        );
      }
      await this.logAction(
        projectSlug,
        task.id,
        route.escalated ? 'model.route.escalated' : 'model.route.selected',
        route.escalated
          ? `Escalated ${agentId} from ${route.defaultModel} to ${route.model}`
          : `Selected ${route.model} for ${agentId}`,
        {
          source: options.actor ?? 'system',
          outcome: route.escalated ? 'escalated' : 'selected',
          metadata: {
            agentId,
            taskId: task.id,
            taskClassification: route.classification,
            originalModel: route.defaultModel,
            selectedModel: route.model,
            escalated: route.escalated,
            reasonCategory: route.reasonCategory,
            evidence: route.evidence,
            priorAttempts: route.priorAttempts,
            operatorOverride: Boolean(options.operatorOverride?.model)
          }
        }
      );
    }
    return route;
  }

  agentSupportsNonLiveExecution(agent) {
    if (!agent || typeof agent !== 'object') {
      return false;
    }
    if (typeof agent.supportsTaskExecutionWithoutLiveRun === 'function') {
      try {
        return Boolean(agent.supportsTaskExecutionWithoutLiveRun());
      } catch (_error) {
        return false;
      }
    }
    if (typeof agent.supportsTaskExecutionWithoutLiveRun === 'boolean') {
      return agent.supportsTaskExecutionWithoutLiveRun;
    }
    const apiUrl = typeof agent.apiUrl === 'string' ? agent.apiUrl.trim() : '';
    return Boolean(apiUrl);
  }

  resolveExecutionPath(targetAgent, liveRunRequested = false) {
    const normalizedTarget = targetAgent === AGENTS.CLAUDE ? AGENTS.CLAUDE : AGENTS.CLAUDE_CODE;
    const profile = this.getAgentExecutionContext(normalizedTarget);
    const agent = normalizedTarget === AGENTS.CLAUDE ? this.agents?.claudeAgent : this.agents?.claudeCodeAgent;
    const liveRunAvailable = Boolean(agent?.liveRunsEnabled);
    const nonLiveExecutionAvailable = this.agentSupportsNonLiveExecution(agent);

    if (liveRunRequested) {
      return {
        mode: 'live_provider',
        liveRunRequired: false,
        liveRunAvailable,
        nonLiveExecutionAvailable,
        localFallbackOnly: false,
        warning: '',
        ...profile
      };
    }

    if (normalizedTarget === AGENTS.CLAUDE_CODE) {
      if (nonLiveExecutionAvailable) {
        return {
          mode: 'connector_provider',
          liveRunRequired: false,
          liveRunAvailable,
          nonLiveExecutionAvailable,
          localFallbackOnly: false,
          warning: '',
          ...profile
        };
      }

      return {
        mode: 'local_fallback_only',
        liveRunRequired: true,
        liveRunAvailable,
        nonLiveExecutionAvailable: false,
        localFallbackOnly: true,
        warning: liveRunAvailable
          ? 'This Claude Code task would use grounded local analysis only. Enable live Claude Code before sending or rerunning it.'
          : 'This Claude Code task would use grounded local analysis only, and live Claude Code is currently disabled. Enable the live Claude Code feature flags before sending or rerunning it.',
        ...profile
      };
    }

    return {
      mode: nonLiveExecutionAvailable ? 'connector_provider' : 'local_fallback',
      liveRunRequired: false,
      liveRunAvailable,
      nonLiveExecutionAvailable,
      localFallbackOnly: !nonLiveExecutionAvailable,
      warning: '',
      ...profile
    };
  }

  buildClaudeCodeLiveRequiredError(taskId, executionPath, requestType = 'run') {
    const message =
      executionPath?.warning ||
      executionPath?.executionWarning ||
      'This Claude Code task would use grounded local analysis only. Enable live Claude Code before sending or rerunning it.';
    const error = new Error(message);
    error.code = 'claude_code_live_required';
    error.operatorMessage = message;
    error.taskId = taskId;
    error.targetAgent = AGENTS.CLAUDE_CODE;
    error.liveRunRequired = true;
    error.details = {
      requestType,
      targetAgent: AGENTS.CLAUDE_CODE,
      targetProfile: executionPath?.targetProfile ?? this.targetProfiles?.[AGENTS.CLAUDE_CODE]?.profile ?? 'executor',
      targetModel: executionPath?.targetModel ?? this.targetProfiles?.[AGENTS.CLAUDE_CODE]?.model ?? '',
      executionPath: executionPath?.mode ?? executionPath?.executionPath ?? 'local_fallback_only',
      executionMode: 'analysis_only',
      liveRunAvailable: Boolean(executionPath?.liveRunAvailable),
      localFallbackOnly: true
    };
    return error;
  }

  getClaudeCodeHandoffContext() {
    const profile = this.targetProfiles?.[AGENTS.CLAUDE_CODE] ?? {};
    return {
      handoffTargetAgent: AGENTS.CLAUDE_CODE,
      handoffTargetProfile: profile.profile ?? 'executor',
      handoffTargetModel: profile.model ?? ''
    };
  }

  async buildPlannerContext(projectSlug, overrides = {}) {
    const candidateTasks = overrides.tasks ?? (await this.stateManager.readTasks(projectSlug));
    const blockedTasks = candidateTasks
      .filter((task) => [STATUSES.BLOCKED, STATUSES.FAILED].includes(task.status))
      .map((task) => `${task.title} (${task.status})`);
    const recentFailures = candidateTasks
      .filter((task) => task.failureReason)
      .sort((a, b) => {
        const aTime = new Date(a.updatedAt ?? a.createdAt ?? 0).getTime();
        const bTime = new Date(b.updatedAt ?? b.createdAt ?? 0).getTime();
        return bTime - aTime;
      })
      .map((task) => `${task.title}: ${task.failureReason}`)
      .slice(0, 5);
    const historySnapshot = [];
    candidateTasks.forEach((task) => {
      (task.history ?? [])
        .slice(-2)
        .forEach((entry) => {
          if (entry.note) {
            historySnapshot.push(`${task.title}: ${entry.note}`);
          }
        });
    });
    const defaults = {
      projectGoal: overrides.projectGoal ?? "Keep the orchestrator project moving forward.",
      mode: this.mode,
      dryRun: this.dryRun,
      blockedTasks,
      recentFailures,
      historySnapshot: historySnapshot.slice(-3)
    };
    const sourceContext =
      overrides.sourceContext ??
      (this.agents?.claudeAgent?.sourceContextService
        ? await this.agents.claudeAgent.sourceContextService.collect(projectSlug)
        : null);
    if (sourceContext?.selectedEntries?.length) {
      defaults.sourceContextSummary = this.describeSourceContext(sourceContext);
      defaults.sourceHighlights = this.buildSourceHighlights(sourceContext, 3);
    }
    const activeTargetAgent =
      overrides.targetAgent ??
      overrides.currentTask?.suggestedAgent ??
      overrides.currentTask?.metadata?.suggestedAgent ??
      '';
    const activeTargetContext = this.getAgentExecutionContext(activeTargetAgent);
    const handoffTargetAgent =
      overrides.handoffTargetAgent ??
      (activeTargetAgent === AGENTS.CLAUDE_CODE ? AGENTS.CLAUDE_CODE : '');
    const handoffTargetContext =
      handoffTargetAgent === AGENTS.CLAUDE_CODE ? this.getClaudeCodeHandoffContext() : {};
    const { tasks, ...cleanOverrides } = overrides;
    return { ...defaults, ...activeTargetContext, ...handoffTargetContext, ...cleanOverrides };
  }

  describeSourceContext(sourceContext) {
    const selectedEntries = Array.isArray(sourceContext?.selectedEntries) ? sourceContext.selectedEntries : [];
    if (selectedEntries.length === 0) {
      return 'No bounded source files selected.';
    }
    const files = selectedEntries
      .filter((entry) => entry.type === 'file')
      .map((entry) => entry.relativePath ?? entry.name)
      .filter(Boolean);
    if (files.length === 0) {
      return `${selectedEntries.length} source entries selected from ${sourceContext.resolvedPath ?? 'source'}.`;
    }
    return `${files.length} bounded source files from ${sourceContext.resolvedPath ?? 'source'}: ${files.slice(0, 4).join(', ')}`;
  }

  buildSourceHighlights(sourceContext, limit = 3) {
    return (sourceContext?.contentEntries ?? [])
      .slice(0, limit)
      .map((entry) => {
        const excerpt = String(entry.excerpt ?? '').replace(/\s+/g, ' ').trim();
        const compact = excerpt.length > 180 ? `${excerpt.slice(0, 180)}...` : excerpt;
        return `${entry.relativePath ?? entry.name}: ${compact}`;
      })
      .filter(Boolean);
  }

  buildTaskHistorySnapshot(task, limit = 4) {
    return (task?.history ?? [])
      .slice(-limit)
      .map((entry) => entry?.note ?? entry?.message ?? '')
      .filter(Boolean);
  }

  buildTaskRunPrompt(task, options = {}) {
    const sourceContext = options.sourceContext ?? null;
    const targetAgent = options.targetAgent ?? this.resolveTargetAgent(task);
    const baseTargetContext = this.getAgentExecutionContext(targetAgent);
    const targetContext = {
      ...baseTargetContext,
      targetModel: options.targetModel ?? baseTargetContext.targetModel
    };
    const handoffTargetContext =
      targetAgent === AGENTS.CLAUDE &&
      (task.suggestedAgent === AGENTS.CLAUDE_CODE || task.metadata?.suggestedAgent === AGENTS.CLAUDE_CODE)
        ? this.getCodexHandoffContext()
        : {};
    const sourceContextSummary = sourceContext?.selectedEntries?.length
      ? this.describeSourceContext(sourceContext)
      : 'No bounded source files selected.';
    const sourceHighlights = this.buildSourceHighlights(sourceContext, 3);
    const guidance = [
      options.operatorNote ? `Operator note: ${options.operatorNote}` : '',
      options.approvalComment ? `Approval comment: ${options.approvalComment}` : '',
      sourceContext?.contentEntries?.length
        ? 'Ground the response in the bounded source excerpts below, not just filenames.'
        : 'No bounded source excerpts are available; state that limitation explicitly.',
      targetAgent === AGENTS.CLAUDE_CODE
        ? 'If you are proposing file changes, return outcome needs_approval and include a structured writeProposal. If no file-writing tool is available on this path, do not claim filesCreated/filesModified/filesDeleted. Keep those arrays empty and explain that the result is analysis or guidance only.'
        : 'Return one grounded task proposal JSON object only and base it on the bounded task and source context.'
    ].filter(Boolean);

    const context = {
      projectGoal: options.projectGoal ?? `Advance task ${task.title} safely.`,
      currentTask: {
        id: task.id,
        title: task.title
      },
      mode: this.mode,
      dryRun: this.dryRun,
      historySnapshot: this.buildTaskHistorySnapshot(task),
      recentFailures: task.failureReason ? [task.failureReason] : [],
      sourceContextSummary,
      sourceHighlights,
      ...targetContext,
      ...handoffTargetContext,
      guidance
    };

    if (targetAgent === AGENTS.CLAUDE) {
      return buildPlannerPrompt(context);
    }
    return buildExecutorPrompt(context);
  }

  formatSourceContextForPrompt(sourceContext) {
    const contentEntries = Array.isArray(sourceContext?.contentEntries) ? sourceContext.contentEntries : [];
    if (contentEntries.length === 0) {
      return '';
    }
    const sections = contentEntries.slice(0, 3).map((entry) => {
      const label = entry.relativePath ?? entry.name;
      return `Source excerpt (${label}):\n${entry.excerpt}`;
    });
    return sections.join('\n\n');
  }
  evaluateRisk(task) {
    if (!task) {
      return 'low';
    }
    if (task.metadata?.riskLevel) {
      return task.metadata.riskLevel;
    }
    const text = `${task.title ?? ''} ${task.description ?? ''} ${task.metadata?.notes ?? ''}`.toLowerCase();
    if (HIGH_RISK_TERMS.some((term) => text.includes(term))) {
      return 'high';
    }
    if (MEDIUM_RISK_TERMS.some((term) => text.includes(term))) {
      return 'medium';
    }
    return 'low';
  }

  needsApproval(task) {
    return !(task?.isReady === true && task?.isApproved === true);
  }

  deriveTaskStatus(task, fallback = STATUSES.DRAFT) {
    const currentStatus = String(task?.status ?? '').trim().toLowerCase();
    if ([STATUSES.RUNNING, STATUSES.FAILED, STATUSES.BLOCKED, STATUSES.DONE].includes(currentStatus)) {
      return currentStatus;
    }
    if (task?.isReady === true) {
      return STATUSES.READY;
    }
    return fallback;
  }

  ensureTaskFlags(task) {
    if (!task || typeof task !== 'object') {
      return task;
    }
    if (typeof task.isReady !== 'boolean') {
      task.isReady = this.deriveTaskStatus(task) !== STATUSES.DRAFT;
    }
    if (typeof task.isApproved !== 'boolean') {
      task.isApproved = Boolean(task.metadata?.approved);
    }
    return task;
  }

  async ensureApproval(projectSlug, task, action) {
    if (!task || (task.isReady === true && task.isApproved === true)) {
      return;
    }
    const message = `Task ${task.id} must be marked Ready and Approved before ${action}`;
    await this.logAction(projectSlug, task.id, 'task.run.blocked', message, {
      riskLevel: this.evaluateRisk(task),
      outcome: 'blocked',
      source: 'guardrail',
      failureReason: message
    });
    throw new ApprovalRequiredError(message, {
      code: 'task_not_runnable',
      taskId: task.id,
      riskLevel: this.evaluateRisk(task),
      approvalRequired: false,
      details: {
        isReady: Boolean(task.isReady),
        isApproved: Boolean(task.isApproved)
      }
    });
  }

  setMode(mode) {
    if (!Object.values(MODES).includes(mode)) {
      throw new Error(`Unsupported mode: ${mode}`);
    }
    this.mode = mode;
    this.eventBus?.emit('mode.changed', { mode });
    return this.mode;
  }

  getMode() {
    return this.mode;
  }

  buildProposalPayload(projectSlug, data = {}) {
    const now = new Date().toISOString();
    const metadata = data.metadata ?? {};
    const title = data.title ?? 'New orchestrator task';
    const description = data.description ?? 'Generated from Claude planning';
    const objective = data.objective ?? metadata.objective ?? `${title} ${description}`;
    const riskLevel = metadata.riskLevel ?? this.evaluateRisk({ title, description, metadata });
    const dependencies = Array.isArray(metadata.dependencies) ? metadata.dependencies : [];
    return {
      id: crypto.randomUUID(),
      title,
      description,
      objective,
      status: STATUSES.DRAFT,
      isReady: false,
      isApproved: false,
      priority: typeof metadata.priority === 'number' ? metadata.priority : 5,
      riskLevel,
      suggestedAgent: metadata.suggestedAgent ?? AGENTS.CLAUDE,
      dependencies,
      createdAt: now,
      updatedAt: now,
      fileTargets: Array.isArray(metadata.fileTargets) ? metadata.fileTargets : [],
      commandTargets: Array.isArray(metadata.commandTargets) ? metadata.commandTargets : [],
      expectedOutcome: metadata.expectedOutcome,
      rollbackNotes: metadata.rollbackNotes,
      metadata
    };
  }

  async proposeTask(projectSlug, data = {}) {
    const proposal = this.buildProposalPayload(projectSlug, data);
    try {
      validateTaskProposal(proposal);
    } catch (error) {
      await this.reportSchemaViolation(projectSlug, proposal.id, error, { payloadType: 'taskProposal' });
      throw error;
    }
    const taskRecord = {
      ...proposal,
      agent: AGENTS.CLAUDE,
      payload: data.payload ?? {},
      history: []
    };
    validateTaskPayload(taskRecord);
    await this.stateManager.upsertTask(projectSlug, taskRecord);
    await this.logAction(projectSlug, proposal.id, 'task.created', proposal.title, {
      riskLevel: proposal.riskLevel,
      outcome: 'created',
      source: 'claude'
    });
    const created = await this.stateManager.getTask(projectSlug, proposal.id);
    if (this.mode === MODES.AUTO) {
      await this.editTask(projectSlug, proposal.id, { isReady: true, isApproved: true }, 'system');
      await this.decideNextStep(projectSlug, proposal.id);
      return this.stateManager.getTask(projectSlug, proposal.id);
    }
    return created;
  }

  async proposePendingTask(projectSlug, taskId) {
    const task = await this.stateManager.getTask(projectSlug, taskId);
    if (!task) {
      throw new Error(`Task ${taskId} not found for project ${projectSlug}`);
    }
    return this.editTask(projectSlug, taskId, { isReady: true }, 'operator');
  }

  async createApprovalPacket(projectSlug, taskId, overrides = {}) {
    const task = await this.stateManager.getTask(projectSlug, taskId);
    if (!task) {
      throw new Error(`Task ${taskId} not found for project ${projectSlug}`);
    }
    const packet = {
      taskId,
      agent: overrides.agent ?? task.agent ?? AGENTS.CLAUDE_CODE,
      reason: overrides.reason ?? `Approval requested for ${task.title}`,
      riskLevel: task.metadata?.riskLevel ?? 'low',
      intendedActions: overrides.intendedActions ?? [`Execute ${task.title}`],
      affectedFiles: overrides.affectedFiles ?? task.fileTargets ?? [],
      affectedCommands: overrides.affectedCommands ?? task.commandTargets ?? [],
      requestedAt: new Date().toISOString(),
      correlationId: crypto.randomUUID(),
      metadata: overrides.metadata ?? {}
    };
    try {
      validateApprovalPacket(packet);
    } catch (error) {
      await this.reportSchemaViolation(projectSlug, taskId, error, { payloadType: 'approvalPacket' });
      throw error;
    }
    await this.logAction(projectSlug, taskId, 'approval.packet', 'Approval packet generated', {
      source: 'system',
      outcome: 'requested',
      riskLevel: packet.riskLevel
    });
    return packet;
  }

  buildWriteProposalApprovalDetails(task, writeProposal) {
    return {
      taskId: task.id,
      riskLevel: writeProposal.derivedRisk ?? writeProposal.riskLevel,
      reason: `Structured file changes were proposed for ${task.title} and require explicit approval before apply.`,
      targetAgent: writeProposal.agent,
      targetThread: `${writeProposal.agent}-thread`,
      selectedSourceFiles: writeProposal.changes.map((change) => change.filePath),
      sourceOverrides: this.getTaskSourceOverrides(task),
      requestType: 'apply'
    };
  }

  async stageWriteProposal(projectSlug, taskId, writeProposal, options = {}) {
    const validatedProposal = validateWriteProposal(writeProposal);
    const task = await this.stateManager.getTask(projectSlug, taskId);
    if (!task) {
      throw new Error(`Task ${taskId} not found for project ${projectSlug}`);
    }
    const approvalDetails = this.buildWriteProposalApprovalDetails(task, validatedProposal);
    const stagedAt = new Date().toISOString();
    const staged = {
      ...validatedProposal,
      stagedAt,
      requestType: 'apply',
      approvalRequired: true,
      approvalDetails,
      operatorNote: String(options.operatorNote ?? '').trim(),
      approvalComment: String(options.approvalComment ?? '').trim()
    };
    await this.stateManager.mutateTask(projectSlug, taskId, (draft) => {
      draft.metadata = {
        ...(draft.metadata ?? {}),
        pendingWriteProposal: staged
      };
    });
    await this.logAction(projectSlug, taskId, 'task.write.proposed', validatedProposal.summary, {
      source: options.source ?? 'agent',
      outcome: 'needs_apply_approval',
      correlationId: validatedProposal.correlationId,
      riskLevel: validatedProposal.derivedRisk ?? validatedProposal.riskLevel,
      metadata: {
        requestType: 'apply',
        changes: validatedProposal.changes.map((change) => ({
          filePath: change.filePath,
          action: change.action,
          newPath: change.newPath ?? '',
          riskLevel: change.riskLevel
        }))
      }
    });
    return staged;
  }

  async getPendingWriteProposal(projectSlug, taskId) {
    const task = await this.stateManager.getTask(projectSlug, taskId);
    if (!task) {
      throw new Error(`Task ${taskId} not found for project ${projectSlug}`);
    }
    const pending = task.metadata?.pendingWriteProposal;
    if (!pending) {
      return { task, proposal: null };
    }
    let proposal;
    try {
      proposal = validateWriteProposal(pending);
    } catch (error) {
      await this.reportSchemaViolation(projectSlug, taskId, error, {
        payloadType: 'writeProposal',
        source: 'task-metadata',
        context: { raw: pending }
      });
      throw error;
    }
    return { task, proposal: { ...proposal, stagedAt: pending.stagedAt, approvalDetails: pending.approvalDetails } };
  }

  async listTasks(projectSlug) {
    await this.fillQueueIfEmpty(projectSlug);
    const tasks = await this.stateManager.readTasks(projectSlug);
    return this.sortTasks(tasks);
  }

  normalizeSourceOverrides(overrides = {}) {
    const normalizeList = (values) => {
      if (!Array.isArray(values)) {
        return [];
      }
      const seen = new Set();
      const result = [];
      values.forEach((value) => {
        if (typeof value !== 'string') {
          return;
        }
        const normalized = value.trim();
        const key = normalized.toLowerCase();
        if (!normalized || seen.has(key)) {
          return;
        }
        seen.add(key);
        result.push(normalized);
      });
      return result;
    };
    return {
      pinned: normalizeList(overrides.pinned),
      excluded: normalizeList(overrides.excluded)
    };
  }

  getTaskSourceOverrides(task) {
    return this.normalizeSourceOverrides(task?.sourceOverrides ?? task?.metadata?.sourceOverrides ?? {});
  }

  mergeSourceOverrides(baseOverrides = {}, overrideOverrides = {}) {
    const hasPinned = overrideOverrides && Object.prototype.hasOwnProperty.call(overrideOverrides, 'pinned');
    const hasExcluded = overrideOverrides && Object.prototype.hasOwnProperty.call(overrideOverrides, 'excluded');
    const normalizedBase = this.normalizeSourceOverrides(baseOverrides);
    const normalizedOverride = this.normalizeSourceOverrides(overrideOverrides);
    return {
      pinned: hasPinned ? normalizedOverride.pinned : normalizedBase.pinned,
      excluded: hasExcluded ? normalizedOverride.excluded : normalizedBase.excluded
    };
  }

  resolveTargetThread(targetAgent) {
    return targetAgent === AGENTS.CLAUDE ? 'claude-thread' : 'claude-code-thread';
  }

  buildPromptPackage(task, options = {}) {
    const operatorNote = String(options.operatorNote ?? '').trim();
    const approvalComment = String(options.approvalComment ?? '').trim();
    const sourceContext = options.sourceContext ?? null;
    const sourceOverrides = options.sourceOverrides ?? { pinned: [], excluded: [] };
    const targetAgent = options.targetAgent ?? this.resolveTargetAgent(task);
    const targetThread = this.resolveTargetThread(targetAgent);
    const prompt = this.buildTaskRunPrompt(task, {
      targetAgent,
      operatorNote,
      approvalComment,
      sourceContext,
      targetModel: options.targetModel
    });
    const promptLines = prompt.split('\n').filter(Boolean);
    const sourceEntries = (sourceContext?.selectedEntries ?? []).map((entry) => ({
      name: entry?.name ?? '',
      relativePath: entry?.relativePath ?? entry?.name ?? '',
      type: entry?.type ?? 'unknown'
    }));
    const compactPromptSummary = {
      lineCount: promptLines.length,
      characterCount: prompt.length,
      promptPreview: prompt.length > 220 ? `${prompt.slice(0, 220)}...` : prompt,
      sourceContextSummary: sourceEntries.length
        ? `${sourceEntries.length} entries from ${sourceContext?.resolvedPath ?? 'source'}`
        : 'No source entries selected'
    };
    return {
      targetAgent,
      targetThread,
      prompt,
      operatorNote,
      approvalComment,
      sourceEntries,
      sourceOverrides,
      compactPromptSummary
    };
  }

  async appendRunSnapshot(projectSlug, taskId, snapshot) {
    return this.stateManager.appendRunSnapshot(projectSlug, taskId, snapshot);
  }

  async getLatestRunId(projectSlug, taskId) {
    const snapshots = await this.getTaskRuns(projectSlug, taskId);
    return snapshots.find((entry) => entry?.runId)?.runId ?? null;
  }

  async resolveRunLineage(projectSlug, task, options = {}) {
    const explicitAttemptType = ['initial', 'retry', 'resume'].includes(String(options.attemptType ?? '').trim().toLowerCase())
      ? String(options.attemptType).trim().toLowerCase()
      : '';
    const pendingLineage =
      task?.metadata?.pendingRunLineage && typeof task.metadata.pendingRunLineage === 'object'
        ? task.metadata.pendingRunLineage
        : null;
    const previousRunId =
      options.parentRunId ??
      pendingLineage?.parentRunId ??
      (await this.getLatestRunId(projectSlug, task.id));

    if (explicitAttemptType === 'resume') {
      return {
        attemptType: 'resume',
        parentRunId: previousRunId ?? null
      };
    }
    if (
      explicitAttemptType === 'retry' ||
      options.requestType === 'rerun' ||
      options.retryOnRun ||
      options.rerun
    ) {
      return {
        attemptType: 'retry',
        parentRunId: previousRunId ?? null
      };
    }
    if (pendingLineage?.attemptType === 'resume') {
      return {
        attemptType: 'resume',
        parentRunId: previousRunId ?? null
      };
    }
    return {
      attemptType: 'initial',
      parentRunId: null
    };
  }

  getComparableRunEntry(snapshots = [], runId) {
    const runEntries = snapshots.filter((entry) => entry.runId === runId);
    if (runEntries.length === 0) {
      return null;
    }
    const sendEntry = runEntries.find((entry) => entry.kind === 'send');
    return sendEntry ?? runEntries[runEntries.length - 1];
  }

  resolveTargetAgent(task) {
    const requestedAgent = String(task?.suggestedAgent ?? task?.agent ?? AGENTS.CLAUDE_CODE).toLowerCase();
    if (requestedAgent === AGENTS.CLAUDE) {
      return AGENTS.CLAUDE;
    }
    return AGENTS.CLAUDE_CODE;
  }

  async getTaskRunPreview(projectSlug, taskId, options = {}) {
    const task = await this.stateManager.getTask(projectSlug, taskId);
    if (!task) {
      throw new Error(`Task ${taskId} not found for project ${projectSlug}`);
    }
    const targetAgent = this.resolveTargetAgent(task);
    const modelRoute = await this.resolveTaskModel(projectSlug, targetAgent, task, {
      actor: options.actor ?? 'human',
      skipLogging: true,
      operatorOverride:
        options.modelOverride ??
        (options.model
          ? { model: options.model, reason: 'Operator requested an explicit task-run model.' }
          : null)
    });
    const liveRunRequested = Boolean(options.liveRun);
    const executionPath = this.resolveExecutionPath(targetAgent, liveRunRequested);
    const sourceOverrides = this.mergeSourceOverrides(this.getTaskSourceOverrides(task), options.sourceOverrides ?? {});
    const sourceContext = this.agents?.claudeAgent?.sourceContextService
      ? await this.agents.claudeAgent.sourceContextService.collect(projectSlug, { preferences: sourceOverrides })
      : null;
    const requiresApproval = !(task.isReady === true && task.isApproved === true);
    const requestType = options.requestType === 'rerun' ? 'rerun' : 'run';
    const selectedSourceEntries = (sourceContext?.selectedEntries ?? []).map((entry) => ({
      name: entry.name,
      relativePath: entry.relativePath ?? entry.name,
      type: entry.type,
      excerpt: entry.excerpt ?? '',
      truncated: Boolean(entry.truncated)
    }));
    const promptPackage = this.buildPromptPackage(task, {
      targetAgent,
      operatorNote: options.operatorNote,
      approvalComment: options.approvalComment,
      sourceContext,
      sourceOverrides
    });
    const runId = options.runId ?? crypto.randomUUID();
    const runLineage = await this.resolveRunLineage(projectSlug, task, options);
    const approvalDetails = requiresApproval
      ? {
          taskId: task.id,
          riskLevel: task.riskLevel ?? task.metadata?.riskLevel ?? this.evaluateRisk(task),
          reason: options.reason ?? `Manual mode requires explicit approval before ${requestType}`,
          targetAgent,
          targetThread: promptPackage.targetThread,
          selectedSourceFiles: selectedSourceEntries.map((entry) => entry.name),
          sourceOverrides,
          requestType
        }
      : null;

    const preview = {
      runId,
      attemptType: runLineage.attemptType,
      parentRunId: runLineage.parentRunId,
      previewGeneratedAt: new Date().toISOString(),
      taskId: task.id,
      liveRunRequested,
      targetAgent,
      targetProfile: executionPath.targetProfile,
      targetModel: executionPath.targetModel,
      modelRouting: {
        classification: modelRoute.classification,
        defaultModel: modelRoute.defaultModel,
        selectedModel: modelRoute.model,
        escalated: modelRoute.escalated,
        reasonCategory: modelRoute.reasonCategory,
        evidence: modelRoute.evidence,
        priorAttempts: modelRoute.priorAttempts,
        operatorOverride: Boolean(
          options.modelOverride?.model ?? options.model
        )
      },
      targetThread: promptPackage.targetThread,
      executionPath: executionPath.mode,
      liveRunRequired: executionPath.liveRunRequired,
      liveRunAvailable: executionPath.liveRunAvailable,
      executionWarning: executionPath.warning,
      taskSummary: {
        id: task.id,
        title: task.title,
        description: task.description,
        objective: task.objective,
        status: task.status,
        priority: task.priority ?? 0,
        riskLevel: task.riskLevel ?? task.metadata?.riskLevel ?? this.evaluateRisk(task)
      },
      approvalState: {
        required: requiresApproval,
        approved: Boolean(task.isApproved),
        comment: String(options.approvalComment ?? '').trim()
      },
      approvalDetails,
      sourceContext: {
        resolvedPath: sourceContext?.resolvedPath ?? '',
        totalInventory: sourceContext?.totalInventory ?? 0,
        limited: Boolean(sourceContext?.limited),
        selectedEntries: selectedSourceEntries,
        contentEntries: (sourceContext?.contentEntries ?? []).map((entry) => ({
          name: entry.name,
          relativePath: entry.relativePath ?? entry.name,
          excerpt: entry.excerpt,
          truncated: Boolean(entry.truncated)
        })),
        preferences: sourceOverrides
      },
      compactPromptSummary: promptPackage.compactPromptSummary,
      sendPackage: {
        targetAgent,
        targetThread: promptPackage.targetThread,
        operatorNote: promptPackage.operatorNote,
        approvalComment: promptPackage.approvalComment,
        selectedSourceFiles: selectedSourceEntries.map((entry) => entry.name),
        sourceOverrides
      }
    };

    if (options.record) {
      await this.appendRunSnapshot(projectSlug, task.id, {
        runId,
        attemptType: runLineage.attemptType,
        parentRunId: runLineage.parentRunId,
        kind: 'preview',
        outcome: 'preview_generated',
        targetAgent,
        targetThread: promptPackage.targetThread,
        operatorNote: promptPackage.operatorNote,
        approvalComment: promptPackage.approvalComment,
          approvalState: preview.approvalState,
          approvalDetails,
        sourceFiles: selectedSourceEntries.map((entry) => entry.name),
        sourceOverrides,
        compactPromptSummary: promptPackage.compactPromptSummary,
        modelRouting: preview.modelRouting,
        liveRun: preview.liveRunRequested
      });
      await this.logAction(projectSlug, task.id, 'task.run.preview_generated', `Run preview generated for ${targetAgent}`, {
        correlationId: runId,
        source: options.actor ?? 'human',
        outcome: 'preview_generated',
        riskLevel: preview.taskSummary.riskLevel,
          metadata: {
            targetAgent,
            targetProfile: executionPath.targetProfile,
            targetModel: executionPath.targetModel,
            targetThread: promptPackage.targetThread,
            requestType,
            executionPath: executionPath.mode,
            liveRunRequired: executionPath.liveRunRequired,
            selectedModel: modelRoute.model,
            modelRouting: preview.modelRouting,
            sourceFiles: selectedSourceEntries.map((entry) => entry.name),
            sourceOverrides,
            operatorNote: promptPackage.operatorNote,
          approvalComment: promptPackage.approvalComment,
          liveRun: preview.liveRunRequested
        }
      });
    }
    return preview;
  }

  async getWriteApplyPreview(projectSlug, taskId, options = {}) {
    if (!this.writeApplyService) {
      throw new Error('Structured write/apply service is unavailable.');
    }
    const { task, proposal } = await this.getPendingWriteProposal(projectSlug, taskId);
    if (!proposal) {
      const error = new Error(`Task ${taskId} does not have a pending write proposal.`);
      error.code = 'write_apply_missing_proposal';
      throw error;
    }
    const preview = await this.writeApplyService.buildPreview(projectSlug, taskId, proposal, options);
    if (options.record) {
      await this.appendRunSnapshot(projectSlug, taskId, {
        runId: proposal.correlationId,
        kind: 'apply_preview',
        outcome: 'apply_preview_generated',
        correlationId: proposal.correlationId,
        targetAgent: proposal.agent,
        sourceFiles: proposal.changes.map((change) => change.filePath),
        sourceOverrides: this.getTaskSourceOverrides(task),
        operatorNote: preview.operatorNote,
        approvalComment: preview.approvalComment,
        compactPromptSummary: preview.writeProposal.summary
      });
      await this.logAction(projectSlug, taskId, 'task.write.preview_generated', `Apply preview generated for ${proposal.changes.length} file change(s)`, {
        source: options.actor ?? 'human',
        outcome: 'apply_preview_generated',
        correlationId: proposal.correlationId,
        riskLevel: preview.writeProposal.riskLevel,
        metadata: {
          requestType: 'apply',
          changes: preview.changes.map((change) => ({
            filePath: change.filePath,
            action: change.action,
            newPath: change.newPath ?? ''
          }))
        }
      });
    }
    return preview;
  }

  async applyWriteProposal(projectSlug, taskId, options = {}) {
    if (!this.writeApplyService) {
      throw new Error('Structured write/apply service is unavailable.');
    }
    if (options.approved !== true) {
      throw new ApprovalRequiredError(`Task ${taskId} requires explicit approval before apply`, {
        code: 'write_apply_approval_required',
        taskId,
        riskLevel: 'medium',
        details: { requestType: 'apply' }
      });
    }
    const { task, proposal } = await this.getPendingWriteProposal(projectSlug, taskId);
    if (!proposal) {
      const error = new Error(`Task ${taskId} does not have a pending write proposal.`);
      error.code = 'write_apply_missing_proposal';
      throw error;
    }
    const preview = await this.getWriteApplyPreview(projectSlug, taskId, {
      operatorNote: options.operatorNote,
      approvalComment: options.approvalComment,
      actor: options.actor ?? 'human',
      record: false
    });
    const applied = await this.writeApplyService.apply(projectSlug, taskId, proposal, {
      applyId: proposal.correlationId
    });
    const currentTask = await this.stateManager.getTask(projectSlug, taskId);
    if (currentTask && currentTask.status === STATUSES.RUNNING) {
      await this.completeTask(projectSlug, taskId, {
        note: `Structured file apply completed for ${applied.changes.length} file change(s)`,
        result: {
          applyId: applied.applyId,
          backupRoot: applied.backupRoot,
          manifestPath: applied.manifestPath,
          changes: applied.changes
        }
      });
    }
    const updated = await this.stateManager.mutateTask(projectSlug, taskId, (draft) => {
      draft.metadata = {
        ...(draft.metadata ?? {}),
        lastAppliedWriteProposal: {
          applyId: applied.applyId,
          appliedAt: applied.appliedAt,
          changeCount: applied.changes.length,
          backupRoot: applied.backupRoot,
          manifestPath: applied.manifestPath
        }
      };
      delete draft.metadata.pendingWriteProposal;
    });
    await this.appendRunSnapshot(projectSlug, taskId, {
      runId: applied.applyId,
      kind: 'apply',
      outcome: 'applied',
      correlationId: proposal.correlationId,
      targetAgent: proposal.agent,
      sourceFiles: applied.changes.map((change) => change.filePath),
      sourceOverrides: this.getTaskSourceOverrides(updated),
      operatorNote: String(options.operatorNote ?? '').trim(),
      approvalComment: String(options.approvalComment ?? '').trim(),
      compactPromptSummary: preview.writeProposal.summary,
      providerResponse: {
        provider: 'filesystem',
        targetProfile: proposal.agent,
        externalResponseId: applied.applyId,
        status: 'applied',
        metadata: {
          backupRoot: applied.backupRoot,
          manifestPath: applied.manifestPath
        }
      }
    });
    await this.logAction(projectSlug, taskId, 'task.write.applied', `Applied ${applied.changes.length} structured file change(s)`, {
      source: options.actor ?? 'human',
      outcome: 'applied',
      correlationId: proposal.correlationId,
      riskLevel: proposal.derivedRisk ?? proposal.riskLevel,
      metadata: {
        requestType: 'apply',
        applyId: applied.applyId,
        backupRoot: applied.backupRoot,
        manifestPath: applied.manifestPath,
        changes: applied.changes
      }
    });
    return {
      taskId,
      status: updated.status,
      applyId: applied.applyId,
      approvalRequired: false,
      appliedAt: applied.appliedAt,
      writeProposal: preview.writeProposal,
      changes: applied.changes,
      backupRoot: applied.backupRoot,
      manifestPath: applied.manifestPath
    };
  }

  async setTaskSourceOverrides(projectSlug, taskId, overrides = {}, actor = 'human') {
    const normalized = this.normalizeSourceOverrides(overrides);
    const updated = await this.stateManager.mutateTask(projectSlug, taskId, (task) => {
      task.sourceOverrides = normalized;
    });
    await this.logAction(projectSlug, taskId, 'task.source_overrides', 'Task source overrides updated', {
      source: actor,
      outcome: 'updated',
      metadata: normalized
    });
    return updated;
  }

  async editTask(projectSlug, taskId, changes = {}, actor = 'human') {
    const safeUpdates = ['title', 'description', 'objective', 'metadata', 'payload', 'priority', 'suggestedAgent', 'status'];
    const updated = await this.stateManager.mutateTask(projectSlug, taskId, (task) => {
      safeUpdates.forEach((field) => {
        if (changes[field] !== undefined) {
          if (field === 'metadata' && changes.metadata && typeof changes.metadata === 'object') {
            task.metadata = {
              ...(task.metadata ?? {}),
              ...changes.metadata
            };
            return;
          }
          task[field] = changes[field];
        }
      });
      if (changes.notes !== undefined) {
        task.metadata = {
          ...(task.metadata ?? {}),
          notes: typeof changes.notes === 'string' ? changes.notes : ''
        };
      }
      if (typeof changes.isReady === 'boolean') {
        task.isReady = changes.isReady;
      }
      if (typeof changes.isApproved === 'boolean') {
        task.isApproved = changes.isApproved;
        task.metadata = {
          ...(task.metadata ?? {}),
          approved: changes.isApproved,
          approvedAt: changes.isApproved ? new Date().toISOString() : ''
        };
      }
      if (![STATUSES.RUNNING, STATUSES.FAILED, STATUSES.BLOCKED, STATUSES.DONE].includes(String(task.status ?? '').trim().toLowerCase())) {
        task.status = this.deriveTaskStatus(task, STATUSES.DRAFT);
      }
      task.history = task.history ?? [];
      task.history.push({
        status: task.status,
        actor,
        note: 'Task updated',
        mode: this.mode,
        timestamp: new Date().toISOString()
      });
    });
    this.eventBus?.emit('task.edited', { projectSlug, taskId });
    await this.logAction(projectSlug, taskId, 'task.edited', 'Task metadata updated', {
      outcome: 'edited',
      source: actor
    });
    return updated;
  }

  async approveTask(projectSlug, taskId, options = {}) {
    const task = await this.stateManager.getTask(projectSlug, taskId);
    if (!task) {
      throw new Error(`Task ${taskId} not found for project ${projectSlug}`);
    }
    const approved = await this.stateManager.mutateTask(projectSlug, taskId, (draft) => {
      draft.isReady = true;
      draft.isApproved = true;
      draft.status = this.deriveTaskStatus(draft, STATUSES.READY);
      draft.metadata = {
        ...(draft.metadata ?? {}),
        approved: true,
        approvedAt: new Date().toISOString(),
        approvalComment: typeof options.comment === 'string' ? options.comment.trim() : draft.metadata?.approvalComment ?? ''
      };
      delete draft.metadata.pendingApproval;
    });
    await this.logAction(projectSlug, taskId, 'task.approved', 'Task approved by user', {
      source: 'human',
      outcome: approved.status
    });
    this.eventBus?.emit('task.approved', { projectSlug, taskId });
    if (this.mode === MODES.AUTO && !options.skipAuto) {
      await this.decideNextStep(projectSlug, taskId);
    }
    return approved;
  }

  async rejectTask(projectSlug, taskId, reason = 'Rejected by human') {
    const rejected = await this.stateManager.mutateTask(projectSlug, taskId, (task) => {
      task.isApproved = false;
      task.status = this.deriveTaskStatus(task, STATUSES.DRAFT);
      task.metadata = { ...(task.metadata ?? {}), approved: false };
      delete task.metadata.pendingApproval;
    });
    await this.logAction(projectSlug, taskId, 'task.unapproved', reason, {
      source: 'human',
      outcome: rejected.status
    });
    this.eventBus?.emit('task.rejected', { projectSlug, taskId });
    return rejected;
  }

  async retryTask(projectSlug, taskId, options = {}) {
    const task = await this.stateManager.getTask(projectSlug, taskId);
    if (!task) {
      throw new Error(`Task ${taskId} not found for project ${projectSlug}`);
    }
    if (![STATUSES.FAILED, STATUSES.BLOCKED].includes(task.status)) {
      throw new Error(`Task ${taskId} cannot be retried from status ${task.status}`);
    }

    const riskLevel = this.evaluateRisk(task);
    const nextStatus = task.isReady ? STATUSES.READY : STATUSES.DRAFT;
    const retryReason = options.reason ?? 'Retry requested by operator';

    const retried = await this.stateManager.mutateTask(projectSlug, taskId, (draft) => {
      draft.status = nextStatus;
      draft.failureReason = '';
      draft.lastNote = retryReason;
      draft.metadata = {
        ...(draft.metadata ?? {}),
        retryRequestedAt: new Date().toISOString(),
        retryRequestedBy: options.actor ?? 'human'
      };
    });

    await this.logAction(projectSlug, taskId, 'task.retry', retryReason, {
      riskLevel,
      source: options.actor ?? 'human',
      outcome: nextStatus,
      metadata: {
        previousStatus: task.status,
        nextStatus
      }
    });
    this.eventBus?.emit('task.retried', { projectSlug, taskId, status: nextStatus });
    return retried;
  }

  async startExecution(projectSlug, taskId, options = {}) {
    const task = await this.stateManager.getTask(projectSlug, taskId);
    if (!task) {
      throw new Error(`Task ${taskId} not found for project ${projectSlug}`);
    }
    await this.ensureApproval(projectSlug, task, 'execution');
    const executionAgent = options.targetAgent ?? this.resolveTargetAgent(task);
    const executionNote =
      options.note ??
      `${executionAgent === AGENTS.CLAUDE ? 'Claude' : 'Claude Code'} started execution`;
    const executing = await this.transitionStatus(projectSlug, taskId, STATUSES.RUNNING, executionAgent, executionNote, {
      source: executionAgent,
      outcome: 'running'
    });
    this.eventBus?.emit('task.executing', { projectSlug, taskId });
    if (this.mode === MODES.AUTO && !options.skipAuto) {
      await this.decideNextStep(projectSlug, taskId);
    }
    return executing;
  }

  async runTask(projectSlug, taskId, options = {}) {
    let task = await this.stateManager.getTask(projectSlug, taskId);
    if (!task) {
      throw new Error(`Task ${taskId} not found for project ${projectSlug}`);
    }

    const sourceOverridesInput = options.sourceOverrides ?? null;
    if (sourceOverridesInput && options.persistOverrides !== false) {
      const updatedTask = await this.setTaskSourceOverrides(projectSlug, taskId, sourceOverridesInput, options.actor ?? 'human');
      task = updatedTask;
    }

    if ([STATUSES.FAILED, STATUSES.BLOCKED].includes(task.status)) {
      if (!options.retryOnRun) {
        throw new Error(`Task ${taskId} cannot run from status ${task.status}`);
      }
      task = await this.retryTask(projectSlug, taskId, {
        reason: options.retryReason ?? 'Retry with adjustments',
        actor: options.actor ?? 'human'
      });
    }

    const runId = options.runId ?? crypto.randomUUID();
    const runLineage = await this.resolveRunLineage(projectSlug, task, options);
    const preview = await this.getTaskRunPreview(projectSlug, taskId, {
      runId,
      attemptType: runLineage.attemptType,
      parentRunId: runLineage.parentRunId,
      record: true,
      operatorNote: options.operatorNote,
      approvalComment: options.approvalComment,
      requestType: options.requestType === 'rerun' ? 'rerun' : 'run',
      sourceOverrides: sourceOverridesInput ?? undefined,
      actor: options.actor ?? 'human'
    });

    if (!task.isReady || !task.isApproved) {
      throw new ApprovalRequiredError(`Task ${taskId} must be marked Ready and Approved before run`, {
        code: 'task_not_runnable',
        taskId,
        approvalRequired: false,
        riskLevel: preview.taskSummary.riskLevel,
        details: {
          isReady: Boolean(task.isReady),
          isApproved: Boolean(task.isApproved)
        }
      });
    }

    const targetAgent = preview.targetAgent;
    const agent = targetAgent === AGENTS.CLAUDE ? this.agents?.claudeAgent : this.agents?.claudeCodeAgent;
    if (!agent) {
      throw new Error(`Agent ${targetAgent} is not available`);
    }
    const modelRoute = await this.resolveTaskModel(projectSlug, targetAgent, task, {
      actor: options.actor ?? 'human',
      operatorOverride:
        options.modelOverride ??
        (options.model
          ? { model: options.model, reason: 'Operator requested an explicit task-run model.' }
          : null)
    });
    const repoRoot = await this.resolveRepoRoot(projectSlug, preview.sourceContext);

    const liveRunRequested = Boolean(options.liveRun);
    const correlationId = crypto.randomUUID();
    this.correlationTaskMap.set(this.correlationKey(projectSlug, correlationId), taskId);

    if (targetAgent === AGENTS.CLAUDE_CODE && preview.liveRunRequired && !liveRunRequested) {
      const error = this.buildCodexLiveRequiredError(taskId, preview, options.requestType === 'rerun' ? 'rerun' : 'run');
      await this.appendRunSnapshot(projectSlug, taskId, {
        runId,
        attemptType: runLineage.attemptType,
        parentRunId: runLineage.parentRunId,
        kind: 'send_blocked',
        outcome: 'live_run_required',
        correlationId,
        targetAgent,
        targetThread: preview.targetThread,
        operatorNote: options.operatorNote ?? '',
        approvalComment: options.approvalComment ?? '',
        sourceFiles: preview.sendPackage?.selectedSourceFiles ?? [],
        sourceOverrides: preview.sourceContext.preferences,
        compactPromptSummary: preview.compactPromptSummary,
        failureReason: error.operatorMessage,
        liveRun: false
      });
      await this.logAction(projectSlug, taskId, 'task.run.live_required', error.operatorMessage, {
        source: options.actor ?? 'human',
        outcome: 'blocked',
        correlationId,
        riskLevel: preview.taskSummary.riskLevel,
        failureReason: error.operatorMessage,
        metadata: {
          runId,
          targetAgent,
          targetThread: preview.targetThread,
          executionPath: preview.executionPath,
          liveRunRequired: true
        }
      });
      throw error;
    }

    let preparedTask = await this.stateManager.getTask(projectSlug, taskId);
    if (preparedTask.status === STATUSES.READY) {
      preparedTask = await this.startExecution(projectSlug, taskId, { skipAuto: true, targetAgent });
    }
    if (preparedTask.status !== STATUSES.RUNNING) {
      throw new Error(`Task ${taskId} cannot run from status ${preparedTask.status}`);
    }
    preparedTask = await this.stateManager.mutateTask(projectSlug, taskId, (draft) => {
      draft.metadata = {
        ...(draft.metadata ?? {}),
        modelRouting: {
          classification: modelRoute.classification,
          defaultModel: modelRoute.defaultModel,
          selectedModel: modelRoute.model,
          escalated: modelRoute.escalated,
          reasonCategory: modelRoute.reasonCategory,
          evidence: modelRoute.evidence,
          priorAttempts: modelRoute.priorAttempts,
          operatorOverride: Boolean(
            options.modelOverride?.model ?? options.model
          )
        }
      };
      if (draft.metadata && typeof draft.metadata === 'object') {
        delete draft.metadata.pendingRunLineage;
      }
    });

    const promptPackage = this.buildPromptPackage(preparedTask, {
      targetAgent,
      operatorNote: options.operatorNote,
      approvalComment: options.approvalComment,
      sourceContext: preview.sourceContext,
      sourceOverrides: preview.sourceContext.preferences,
      targetModel: modelRoute.model
    });

    const runContext = {
      taskId: task.id,
      runId,
      attemptType: runLineage.attemptType,
      parentRunId: runLineage.parentRunId,
      mode: this.mode,
      dryRun: this.dryRun,
      prompt: promptPackage.prompt,
      taskSummary: preview.taskSummary,
      approvalState: preview.approvalState,
      approvalDetails: preview.approvalDetails,
      sourceContext: preview.sourceContext,
      compactPromptSummary: preview.compactPromptSummary,
      sendPackage: preview.sendPackage,
      repoRoot,
      targetModel: modelRoute.model,
      modelRouting: {
        classification: modelRoute.classification,
        defaultModel: modelRoute.defaultModel,
        selectedModel: modelRoute.model,
        escalated: modelRoute.escalated,
        reasonCategory: modelRoute.reasonCategory,
        evidence: modelRoute.evidence,
        priorAttempts: modelRoute.priorAttempts
      }
    };

    let response;
    try {
      response = await agent.sendPrompt(projectSlug, promptPackage.prompt, {
        correlationId,
        sourcePreferences: preview.sourceContext.preferences,
        liveRun: liveRunRequested,
        runContext,
        model: modelRoute.model
      });
    } catch (error) {
      await this.appendRunSnapshot(projectSlug, taskId, {
        runId,
        attemptType: runLineage.attemptType,
        parentRunId: runLineage.parentRunId,
        kind: liveRunRequested ? 'provider_failed' : 'send_failed',
        outcome: liveRunRequested ? 'provider_failed' : 'failed',
        correlationId,
        targetAgent,
        targetThread: preview.targetThread,
        operatorNote: promptPackage.operatorNote,
        approvalComment: promptPackage.approvalComment,
        sourceFiles: promptPackage.sourceEntries.map((entry) => entry.name),
        sourceOverrides: preview.sourceContext.preferences,
        failureReason: error?.operatorMessage ?? error?.message ?? 'Run send failed',
        liveRun: liveRunRequested
      });
      await this.logAction(
        projectSlug,
        taskId,
        liveRunRequested ? 'task.run.provider_failed' : 'task.run.send_failed',
        error?.operatorMessage ?? error?.message ?? 'Run send failed',
        {
          source: options.actor ?? 'human',
          outcome: liveRunRequested ? 'provider_failed' : 'failed',
          correlationId,
          riskLevel: preview.taskSummary.riskLevel,
          failureReason: error?.operatorMessage ?? error?.message ?? 'Run send failed',
          metadata: {
            runId,
            targetAgent,
            targetThread: preview.targetThread,
            liveRunRequested
          }
        }
      );
      throw error;
    }

    await this.stateManager.mutateTask(projectSlug, taskId, (draft) => {
      if (draft.metadata && typeof draft.metadata === 'object') {
        delete draft.metadata.pendingApproval;
      }
    });

    const providerMetadata = response?.provider
      ? {
          provider: response.provider,
          targetProfile: response.targetProfile ?? targetAgent,
          externalResponseId: response.externalResponseId ?? '',
          status: response.status ?? '',
          metadata: response.metadata ?? {}
        }
      : null;
    let executionResult = null;
    let followUpTask = null;

    if (targetAgent === AGENTS.CLAUDE_CODE) {
      executionResult = await this.parseExecutorResponse(projectSlug, response?.text ?? '');
      if (executionResult) {
        preparedTask = await this.recordExecutionResult(projectSlug, executionResult);
        const advisoryDrift = preparedTask?.metadata?.executionClassification === 'advisory_drift';
        if (executionResult.writeProposal) {
          await this.appendRunSnapshot(projectSlug, taskId, {
            runId,
            attemptType: runLineage.attemptType,
            parentRunId: runLineage.parentRunId,
            kind: 'write_proposal',
            outcome: 'needs_apply_approval',
            correlationId,
            targetAgent,
            targetThread: preview.targetThread,
            sourceFiles: executionResult.writeProposal.changes.map((change) => change.filePath),
            filesCreated: executionResult.filesCreated,
            filesModified: executionResult.filesModified,
            filesDeleted: executionResult.filesDeleted,
            sourceOverrides: preview.sourceContext.preferences,
            compactPromptSummary: executionResult.writeProposal.summary,
            providerResponse: providerMetadata,
            summary: executionResult.writeProposal.summary
          });
        }
        if (executionResult.nextTaskSuggestion && !advisoryDrift) {
          followUpTask = await this.createFollowUpTaskFromSuggestion(
            projectSlug,
            preparedTask,
            executionResult.nextTaskSuggestion,
            {
              generatedBy: 'claude-code-execution-result',
              sourceSummary: this.describeSourceContext(preview.sourceContext),
              expectedOutcome: this.describeSourceContext(preview.sourceContext)
            }
          );
        }
        await this.logAction(projectSlug, taskId, 'task.run.execution_result', `Execution result recorded for ${targetAgent}`, {
          source: 'agent',
          outcome: executionResult.writeProposal ? 'needs_approval' : executionResult.outcome,
          correlationId,
          riskLevel: executionResult.derivedRisk ?? preview.taskSummary.riskLevel,
          failureReason: executionResult.failureReason,
          metadata: {
            runId,
            targetAgent,
            targetThread: preview.targetThread,
            filesCreated: executionResult.filesCreated,
            filesModified: executionResult.filesModified,
            filesDeleted: executionResult.filesDeleted,
            commandsRun: executionResult.commandsRun,
            localFallback: Boolean(response?.localFallback),
            writeProposalChangeCount: executionResult.writeProposal?.changes?.length ?? 0,
            followUpTaskId: followUpTask?.id ?? ''
          }
        });
      } else {
        await this.logAction(projectSlug, taskId, 'task.run.unstructured_response', `Execution response from ${targetAgent} could not be validated`, {
          source: 'agent',
          outcome: 'invalid_response',
          correlationId,
          riskLevel: preview.taskSummary.riskLevel,
          failureReason: 'Executor response did not match the execution-result schema',
          metadata: {
            runId,
            targetAgent,
            targetThread: preview.targetThread,
            liveRun: liveRunRequested
          }
        });
      }
    } else if (targetAgent === AGENTS.CLAUDE) {
      const plannerPayload = await this.parsePlannerProposal(projectSlug, response?.text ?? '');
      if (plannerPayload) {
        const mirrorsCurrentTask =
          plannerPayload.id === preparedTask.id ||
          String(plannerPayload.title ?? '').trim().toLowerCase() ===
            String(preparedTask.title ?? '').trim().toLowerCase();
        if (!mirrorsCurrentTask) {
          followUpTask = await this.createTaskFromPlannerPayload(projectSlug, plannerPayload);
        }
        preparedTask = await this.stateManager.mutateTask(projectSlug, taskId, (draft) => {
          draft.metadata = {
            ...(draft.metadata ?? {}),
            lastPlannerProposal: plannerPayload,
            lastPlannerProposalAt: new Date().toISOString()
          };
        });
      }
    }

    await this.appendRunSnapshot(projectSlug, taskId, {
      runId,
      attemptType: runLineage.attemptType,
      parentRunId: runLineage.parentRunId,
      kind: 'send',
      outcome: this.dryRun ? 'dry_run' : providerMetadata ? 'live_sent' : 'sent',
      correlationId,
      targetAgent,
      targetThread: preview.targetThread,
      operatorNote: promptPackage.operatorNote,
      approvalComment: promptPackage.approvalComment,
      approvalState: preview.approvalState,
      sourceFiles: promptPackage.sourceEntries.map((entry) => entry.name),
      filesCreated: executionResult?.filesCreated ?? [],
      filesModified: executionResult?.filesModified ?? [],
      filesDeleted: executionResult?.filesDeleted ?? [],
      sourceOverrides: preview.sourceContext.preferences,
      compactPromptSummary: promptPackage.compactPromptSummary,
      liveRun: liveRunRequested,
      providerResponse: providerMetadata,
      executionIssue:
        executionResult?.metadata?.writeFailureReason ??
        executionResult?.failureReason ??
        executionResult?.blocker?.reason ??
        ''
    });

    if (providerMetadata) {
      await this.appendRunSnapshot(projectSlug, taskId, {
        runId,
        attemptType: runLineage.attemptType,
        parentRunId: runLineage.parentRunId,
        kind: 'provider_response',
        outcome: providerMetadata.status || 'completed',
        correlationId,
        targetAgent,
        targetThread: preview.targetThread,
        providerResponse: providerMetadata,
        summary: response.summary ?? response.text ?? '',
        filesCreated: executionResult?.filesCreated ?? [],
        filesModified: executionResult?.filesModified ?? [],
        filesDeleted: executionResult?.filesDeleted ?? [],
        executionIssue:
          executionResult?.metadata?.writeFailureReason ??
          executionResult?.failureReason ??
          executionResult?.blocker?.reason ??
          ''
      });
      await this.logAction(projectSlug, taskId, 'task.run.provider_response', `Provider response received from ${providerMetadata.provider}`, {
        source: options.actor ?? 'human',
        outcome: providerMetadata.status || 'completed',
        correlationId,
        riskLevel: preview.taskSummary.riskLevel,
        metadata: {
          runId,
          targetAgent,
          targetThread: preview.targetThread,
          providerResponse: providerMetadata
        }
      });
    }

    await this.logAction(projectSlug, taskId, 'task.run.send_confirmed', `Task sent to ${targetAgent}`, {
      source: options.actor ?? 'human',
      outcome: this.dryRun ? 'dry_run' : providerMetadata ? 'live_sent' : 'sent',
      correlationId,
      riskLevel: preview.taskSummary.riskLevel,
      metadata: {
        runId,
        rerun: Boolean(options.retryOnRun || options.rerun),
        targetAgent,
        targetThread: preview.targetThread,
        operatorNote: promptPackage.operatorNote,
        approvalComment: promptPackage.approvalComment,
        sourceEntries: promptPackage.sourceEntries.map((entry) => entry.name),
        sourceOverrides: preview.sourceContext.preferences,
        liveRun: liveRunRequested,
        providerResponse: providerMetadata,
        executionOutcome: executionResult?.outcome ?? '',
        followUpTaskId: followUpTask?.id ?? ''
      }
    });

    if (targetAgent === AGENTS.CLAUDE) {
      preparedTask = await this.completeTask(projectSlug, taskId, {
        note: followUpTask
          ? `Planner response complete; created follow-up task ${followUpTask.title}`
          : 'Planner response complete',
        actor: AGENTS.CLAUDE,
        source: 'agent',
        summary: response?.summary ?? response?.text ?? ''
      });
    } else if (
      targetAgent === AGENTS.CLAUDE_CODE &&
      preparedTask?.status === STATUSES.DONE &&
      !followUpTask
    ) {
      // Claude Code completed successfully and no follow-up was created from its own suggestion.
      // Fire the planner queue check asynchronously so the run response is not delayed, but the
      // planner can immediately propose the next directive once the task is done.
      setImmediate(() =>
        this.orchestrateQueue(projectSlug).catch((err) =>
          this.logger?.warn?.('[task-engine] orchestrateQueue post-execution error', {
            projectSlug,
            taskId,
            error: err?.message ?? String(err)
          })
        )
      );
    }

    return {
      taskId,
      status: preparedTask.status,
      targetAgent,
      targetThread: preview.targetThread,
      runId,
      attemptType: runLineage.attemptType,
      parentRunId: runLineage.parentRunId,
      correlationId,
      liveRun: liveRunRequested,
      providerResponse: providerMetadata,
      response: response ?? null,
      executionResult,
      writeProposal: executionResult?.writeProposal ?? null,
      followUpTask
    };
  }

  async rerunTask(projectSlug, taskId, options = {}) {
    return this.runTask(projectSlug, taskId, {
      ...options,
      retryOnRun: true,
      rerun: true,
      requestType: 'rerun',
      persistOverrides: options.persistOverrides ?? true
    });
  }

  async completeTask(projectSlug, taskId, options = {}) {
    const extra = {};
    if (options.result !== undefined) {
      extra.result = options.result;
    }
    if (options.summary !== undefined) {
      extra.summary = options.summary;
    }
    const actor = options.actor ?? AGENTS.CLAUDE_CODE;
    const completed = await this.transitionStatus(projectSlug, taskId, STATUSES.DONE, actor, options.note ?? 'Execution complete', {
      ...extra,
      source: options.source ?? actor,
      outcome: 'done'
    });
    this.eventBus?.emit('task.completed', { projectSlug, taskId });
    await this.orchestrateQueue(projectSlug);
    return completed;
  }

  async failTask(projectSlug, taskId, reason = 'Task failed') {
    const failed = await this.transitionStatus(projectSlug, taskId, STATUSES.FAILED, AGENTS.CLAUDE_CODE, reason, {
      source: 'claude-code',
      outcome: 'failed',
      failureReason: reason
    });
    this.eventBus?.emit('task.failed', { projectSlug, taskId });
    if ((failed.failureCount ?? 0) >= 3) {
      await this.transitionStatus(projectSlug, taskId, STATUSES.BLOCKED, AGENTS.CLAUDE_CODE, 'Marked blocked after repeated failures', {
        source: 'guardrail',
        outcome: 'blocked'
      });
      await this.logAction(projectSlug, taskId, 'task.blocked', 'Task marked blocked after repeated failures', {
        outcome: 'blocked',
        source: 'guardrail',
        failureReason: 'Repeated failures'
      });
    }
    return failed;
  }

  async pauseTask(projectSlug, taskId) {
    const paused = await this.transitionStatus(projectSlug, taskId, STATUSES.BLOCKED, 'human', 'Execution paused', {
      metadata: { pausedFrom: STATUSES.RUNNING },
      source: 'human',
      outcome: 'blocked'
    });
    this.eventBus?.emit('task.paused', { projectSlug, taskId });
    return paused;
  }

  async resumeTask(projectSlug, taskId) {
    const task = await this.stateManager.getTask(projectSlug, taskId);
    if (!task) {
      throw new Error(`Task ${taskId} not found for project ${projectSlug}`);
    }
    if (![STATUSES.BLOCKED, STATUSES.FAILED].includes(task.status)) {
      throw new Error(`Task ${taskId} is not blocked or failed`);
    }
    const parentRunId = await this.getLatestRunId(projectSlug, taskId);
    const resumed = await this.transitionStatus(projectSlug, taskId, task.isReady ? STATUSES.READY : STATUSES.DRAFT, 'human', 'Execution resumed', {
      metadata: {
        pendingRunLineage: {
          attemptType: 'resume',
          parentRunId
        }
      },
      source: 'human',
      outcome: 'resumed'
    });
    this.eventBus?.emit('task.resumed', { projectSlug, taskId });
    return resumed;
  }

  claudeCodeResultNeedsExecutionEvidenceFailure(result) {
    if (!result || result.agent !== AGENTS.CLAUDE_CODE || result.outcome !== 'success') {
      return false;
    }
    const executionMode = String(result.metadata?.executionMode ?? '').trim().toLowerCase();
    if (executionMode !== 'analysis_only') {
      return false;
    }
    const hasFileChanges =
      result.filesCreated.length > 0 ||
      result.filesModified.length > 0 ||
      result.filesDeleted.length > 0;
    const hasCommands = result.commandsRun.length > 0;
    const hasWriteProposal = Boolean(result.writeProposal);
    return !hasFileChanges && !hasCommands && !hasWriteProposal;
  }

  async recordExecutionResult(projectSlug, executionResult) {
    let validatedResult;
    try {
      validatedResult = validateExecutionResult(executionResult);
    } catch (error) {
      await this.reportSchemaViolation(projectSlug, executionResult?.taskId ?? null, error, { payloadType: 'executionResult' });
      throw error;
    }
    const task = await this.stateManager.getTask(projectSlug, validatedResult.taskId);
    if (!task) {
      throw new Error(`Task ${validatedResult.taskId} not found for project ${projectSlug}`);
    }
    const currentRisk = task.metadata?.riskLevel ?? 'low';
    const escalated = validatedResult.derivedRisk ?? escalateRiskFromExecution(validatedResult, currentRisk);
    const metadata = {
      ...(task.metadata ?? {}),
      ...(validatedResult.metadata ?? {}),
      riskLevel: escalated,
      lastExecutionSummary: validatedResult.summary,
      lastExecutionOutcome: validatedResult.outcome,
      executionClassification:
        validatedResult.classification ??
        validatedResult.metadata?.executionClassification ??
        task.metadata?.executionClassification ??
        '',
      executionRepoRoot: validatedResult.repoRoot ?? task.metadata?.executionRepoRoot ?? '',
      executionMode:
        validatedResult.mode ??
        validatedResult.metadata?.executionMode ??
        task.metadata?.executionMode ??
        '',
      executionModel: validatedResult.model ?? task.metadata?.executionModel ?? '',
      modelRouting:
        validatedResult.metadata?.modelRouting ??
        task.metadata?.modelRouting ??
        null,
      commandsAttempted: Array.isArray(validatedResult.commandsAttempted) ? validatedResult.commandsAttempted : [],
      executionCapabilities: validatedResult.execution ?? task.metadata?.executionCapabilities ?? null,
      filesystemAccess: validatedResult.filesystem ?? task.metadata?.filesystemAccess ?? null,
      validationSummary: validatedResult.validation ?? task.metadata?.validationSummary ?? null,
      executionBlocker: validatedResult.blocker ?? null,
      filesCreated: validatedResult.filesCreated,
      filesModified: validatedResult.filesModified,
      filesDeleted: validatedResult.filesDeleted,
      filesChanged: [
        ...validatedResult.filesCreated,
        ...validatedResult.filesModified,
        ...validatedResult.filesDeleted
      ],
      noFileChangeReason: validatedResult.metadata?.noFileChangeReason ?? '',
      writeFailureReason:
        validatedResult.metadata?.writeFailureReason ??
        validatedResult.blocker?.reason ??
        validatedResult.failureReason ??
        '',
      fileWritesApplied:
        validatedResult.filesCreated.length > 0 ||
        validatedResult.filesModified.length > 0 ||
        validatedResult.filesDeleted.length > 0
    };
    const stagedWriteProposal =
      validatedResult.outcome !== 'dry_run' && validatedResult.writeProposal
        ? await this.stageWriteProposal(projectSlug, task.id, validatedResult.writeProposal, {
            source: 'agent'
          })
        : null;
    const advisoryDrift = this.claudeCodeResultNeedsExecutionEvidenceFailure({
      ...validatedResult,
      writeProposal: stagedWriteProposal ?? validatedResult.writeProposal
    });
    const effectiveOutcome = advisoryDrift
      ? 'failed'
      : stagedWriteProposal
        ? 'needs_approval'
        : validatedResult.outcome;
    if (advisoryDrift) {
      metadata.executionClassification = 'advisory_drift';
      metadata.operatorActionRequired = true;
      metadata.failureReason =
        'Claude Code returned analysis-only guidance without file changes, commands, or a write proposal.';
      await this.logAction(
        projectSlug,
        task.id,
        'execution.advisory_drift',
        'Claude Code returned analysis-only guidance without execution evidence',
        {
          source: 'guardrail',
          outcome: 'failed',
          riskLevel: escalated,
          failureReason: metadata.failureReason,
          metadata: {
            executionMode: validatedResult.metadata?.executionMode ?? '',
            filesCreated: validatedResult.filesCreated,
            filesModified: validatedResult.filesModified,
            filesDeleted: validatedResult.filesDeleted,
            commandsRun: validatedResult.commandsRun
          }
        }
      );
    } else if (metadata.executionClassification === 'advisory_drift') {
      // Claude Code self-reported advisory_drift in its classification field, but the workspace
      // diff proves files were actually created/modified/deleted. Override the false positive.
      const detectedCreated = (validatedResult.metadata?.detectedFilesCreated ?? []).length;
      const detectedModified = (validatedResult.metadata?.detectedFilesModified ?? []).length;
      const detectedDeleted = (validatedResult.metadata?.detectedFilesDeleted ?? []).length;
      if (detectedCreated > 0 || detectedModified > 0 || detectedDeleted > 0) {
        metadata.executionClassification = 'partial_success';
        metadata.operatorActionRequired = false;
      }
    }
    if (escalated !== currentRisk) {
      await this.logAction(projectSlug, task.id, 'risk.escalation', 'Risk escalated after execution result', {
        riskLevel: escalated,
        source: 'system',
        outcome: 'escalated'
      });
    }
    if (effectiveOutcome === 'dry_run') {
      const updated = await this.stateManager.mutateTask(projectSlug, task.id, (draft) => {
        draft.metadata = { ...(draft.metadata ?? {}), ...metadata };
      });
      await this.logAction(projectSlug, task.id, 'execution.dry_run', 'Dry-run execution result recorded', {
        ...metadata,
        source: 'dry-run',
        outcome: 'dry_run'
      });
      return updated;
    }
    if (effectiveOutcome === 'needs_approval') {
      const updated = await this.stateManager.mutateTask(projectSlug, task.id, (draft) => {
        draft.metadata = { ...(draft.metadata ?? {}), ...metadata };
      });
      await this.logAction(projectSlug, task.id, 'execution.needs_approval', 'Execution result requested approval', {
        ...metadata,
        source: 'agent',
        outcome: 'needs_approval',
        metadata: {
          stagedWriteProposal: Boolean(stagedWriteProposal),
          writeProposalSummary: stagedWriteProposal?.summary ?? '',
          writeProposalChangeCount: stagedWriteProposal?.changes?.length ?? 0
        }
      });
      return updated;
    }
    const statusMap = {
      success: STATUSES.DONE,
      failed: STATUSES.FAILED,
      blocked: STATUSES.BLOCKED
    };
    const nextStatus = statusMap[effectiveOutcome];
    const extra = {
      metadata,
      source: 'agent',
      outcome: effectiveOutcome,
      failureReason: advisoryDrift ? metadata.failureReason : validatedResult.failureReason,
      actions: validatedResult.actionsTaken,
      filesCreated: validatedResult.filesCreated,
      filesModified: validatedResult.filesModified,
      filesDeleted: validatedResult.filesDeleted,
      commandsRun: validatedResult.commandsRun,
      summary: validatedResult.summary
    };
    return this.transitionStatus(projectSlug, task.id, nextStatus, validatedResult.agent, `Execution result: ${validatedResult.summary}`, extra);
  }

  async decideNextStep(projectSlug, taskId) {
    if (this.mode !== MODES.AUTO) {
      return;
    }
    const task = await this.stateManager.getTask(projectSlug, taskId);
    if (!task) {
      throw new Error(`Task ${taskId} not found for project ${projectSlug}`);
    }
    switch (task.status) {
      case STATUSES.READY:
        await this.startExecution(projectSlug, taskId, { skipAuto: true });
        break;
      case STATUSES.RUNNING:
        await this.completeTask(projectSlug, taskId, { skipAuto: true });
        break;
      default:
        break;
    }
  }

  correlationKey(projectSlug, correlationId) {
    return `${projectSlug}:${correlationId}`;
  }

  async handleAgentEvent(event) {
    const { projectSlug, agentId, entryId, correlationId, sourceContext, sourceContextSummary, providerMetadata, type } = event ?? {};
    if (!projectSlug || !agentId || !entryId || !correlationId) {
      return;
    }
    const taskId = this.correlationTaskMap.get(this.correlationKey(projectSlug, correlationId));
    if (!taskId) {
      return;
    }
    const category = agentId === AGENTS.CLAUDE ? 'claudeThreadEntries' : 'claudeCodeThreadEntries';
    await this.stateManager.addLink(projectSlug, taskId, category, {
      id: entryId,
      type,
      timestamp: new Date().toISOString(),
      metadata: {
        summary: sourceContextSummary ?? '',
        providerResponse: providerMetadata ?? null
      }
    });
    const contextSummary = sourceContextSummary ?? '';
    if (sourceContext || contextSummary) {
      await this.stateManager.addLink(projectSlug, taskId, 'sourceContexts', {
        id: `${entryId}-ctx`,
        timestamp: new Date().toISOString(),
        resolvedPath: sourceContext?.resolvedPath ?? '',
        summary: contextSummary ?? '',
        entries: (sourceContext?.selectedEntries ?? []).map((entry) => entry?.name ?? '')
      });
    }
  }

  async recordApprovalLink(projectSlug, taskId, payload) {
    if (!payload || !payload.correlationId) {
      return;
    }
    await this.stateManager.addLink(projectSlug, taskId, 'approvalActions', {
      id: payload.correlationId,
      type: payload.type,
      timestamp: new Date().toISOString(),
      summary: payload.message,
      metadata: payload.metadata ?? {}
    });
  }

  async transitionStatus(projectSlug, taskId, nextStatus, actor, note, extra = {}) {
    const task = await this.stateManager.getTask(projectSlug, taskId);
    if (!task) {
      throw new Error(`Task ${taskId} not found for project ${projectSlug}`);
    }
    const allowed = LIFECYCLE[task.status] ?? [];
    if (!allowed.includes(nextStatus)) {
      throw new Error(`Cannot transition from ${task.status} to ${nextStatus}`);
    }
    const metadataPatch = extra.metadata ? { ...extra.metadata } : null;
    const rest = { ...extra };
    delete rest.metadata;
    const updated = await this.stateManager.mutateTask(projectSlug, taskId, (draft) => {
      draft.status = nextStatus;
      draft.agent = actor;
      draft.lastNote = note ?? draft.lastNote;
      if (metadataPatch) {
        draft.metadata = { ...(draft.metadata ?? {}), ...metadataPatch };
      }
      Object.assign(draft, rest);
      if (nextStatus === STATUSES.FAILED) {
        draft.failureCount = (draft.failureCount ?? 0) + 1;
        draft.failureReason = note ?? draft.failureReason;
      }
    });
    const payload = await this.logAction(projectSlug, taskId, 'task.status', note ?? `${nextStatus} transition`, {
      status: updated.status,
      actor,
      riskLevel: this.evaluateRisk(updated),
      source: extra.source ?? 'system',
      outcome: updated.status.toLowerCase(),
      failureReason: updated.failureReason ?? ''
    });
    this.eventBus?.emit('task.transitioned', {
      projectSlug,
      taskId,
      status: updated.status,
      actor
    });
    if ([STATUSES.READY, STATUSES.FAILED, STATUSES.BLOCKED, STATUSES.DONE].includes(nextStatus) && actor === 'human') {
      await this.recordApprovalLink(projectSlug, taskId, payload);
    }
    return updated;
  }

  async orchestrateQueue(projectSlug) {
    await this.fillQueueIfEmpty(projectSlug);
  }

  async fillQueueIfEmpty(projectSlug) {
    if (!this.agents?.claudeAgent) {
      return;
    }
    const tasks = await this.stateManager.readTasks(projectSlug);
    const active = tasks.filter((task) => ![STATUSES.DONE, STATUSES.FAILED, STATUSES.BLOCKED].includes(task.status));
    if (active.length === 0) {
      await this.askClaudeForNextTask(projectSlug);
    }
  }

  async askClaudeForNextTask(projectSlug) {
    if (!this.agents?.claudeAgent) {
      return;
    }
    const existingTasks = await this.stateManager.readTasks(projectSlug);

    // Resolve the project goal from memory.json instead of a hardcoded generic fallback.
    let projectGoal = null;
    let projectName = null;
    if (this.projectMemory?.readMemory) {
      try {
        const memory = await this.projectMemory.readMemory(projectSlug);
        projectGoal = String(memory?.projectGoal ?? '').trim() || null;
        projectName = String(memory?.projectName ?? '').trim() || null;
      } catch (_err) {}
    }
    if (!projectGoal) {
      projectGoal = projectName
        ? `Complete the ${projectName} project.`
        : 'Keep the project moving forward.';
    }

    // Build a summary of recently completed tasks so the planner can issue
    // a meaningful follow-up directive rather than repeating prior work.
    const recentDone = existingTasks
      .filter((t) => t.status === STATUSES.DONE)
      .sort(
        (a, b) =>
          new Date(b.updatedAt ?? b.createdAt ?? 0) - new Date(a.updatedAt ?? a.createdAt ?? 0)
      )
      .slice(0, 5);

    const completedGuidance =
      recentDone.length > 0
        ? [
            'Recently completed tasks (most recent first — do NOT repeat this work):',
            ...recentDone.map((t) => {
              const agent = t.suggestedAgent ?? t.metadata?.suggestedAgent ?? 'agent';
              const execSummary = String(t.metadata?.lastExecutionSummary ?? '').trim();
              const filesCreated = [
                ...(t.metadata?.detectedFilesCreated ?? []),
                ...(t.metadata?.filesCreated ?? [])
              ]
                .filter((v, i, a) => v && a.indexOf(v) === i)
                .slice(0, 6);
              const filesModified = [
                ...(t.metadata?.detectedFilesModified ?? []),
                ...(t.metadata?.filesModified ?? [])
              ]
                .filter((v, i, a) => v && a.indexOf(v) === i)
                .slice(0, 4);
              const parts = [`- [${agent}] ${t.title}`];
              if (execSummary) {
                parts.push(`  Summary: ${execSummary.slice(0, 300)}`);
              }
              if (filesCreated.length) {
                parts.push(`  Created: ${filesCreated.join(', ')}`);
              }
              if (filesModified.length) {
                parts.push(`  Modified: ${filesModified.join(', ')}`);
              }
              return parts.join('\n');
            }),
            'Propose the next concrete implementation step that advances the project goal. Ground it in what was already done and what logically comes next.'
          ]
        : [];

    const context = await this.buildPlannerContext(projectSlug, {
      projectGoal,
      tasks: existingTasks,
      handoffTargetAgent: AGENTS.CLAUDE_CODE,
      ...(completedGuidance.length ? { guidance: completedGuidance } : {})
    });
    const prompt = buildNextTaskPrompt(context);
    const response = await this.callAgentPrompt(this.agents.claudeAgent, projectSlug, prompt, {
      source: 'auto',
      currentTask: context.currentTask ?? null,
      liveRun: true
    });
    await this.alignAndInject(projectSlug, response);
  }
  async alignAndInject(projectSlug, chatResponse) {
    if (!chatResponse?.text) {
      return;
    }
    const plannerPayload = await this.parsePlannerProposal(projectSlug, chatResponse.text);
    if (!plannerPayload) {
      await this.createTaskFromClaude(projectSlug, chatResponse.text);
      return;
    }
    await this.createTaskFromPlannerPayload(projectSlug, plannerPayload);
  }

  async createFollowUpTaskFromSuggestion(projectSlug, sourceTask, suggestion, options = {}) {
    const trimmed = String(suggestion ?? '').trim();
    if (!trimmed) {
      return null;
    }
    const tasks = await this.stateManager.readTasks(projectSlug);
    const title = trimmed.split('\n')[0].slice(0, 80).trim() || `Follow-up from ${sourceTask.title}`;
    if (tasks.some((task) => task.title === title)) {
      return null;
    }
    const metadata = {
      generatedBy: options.generatedBy ?? 'executor-follow-up',
      riskLevel: options.riskLevel ?? sourceTask.riskLevel ?? sourceTask.metadata?.riskLevel ?? 'medium',
      suggestedAgent: options.suggestedAgent ?? this.resolveTargetAgent(sourceTask),
      dependencies: [sourceTask.id],
      sourceSummary: options.sourceSummary ?? ''
    };
    if (options.expectedOutcome) {
      metadata.expectedOutcome = options.expectedOutcome;
    }
    return this.proposeTask(projectSlug, {
      title,
      description: trimmed,
      objective: options.objective ?? `Follow up on ${sourceTask.title}`,
      metadata
    });
  }

  async createTaskFromClaude(projectSlug, text, options = {}) {
    const trimmed = text?.trim();
    if (!trimmed) {
      return;
    }
    const tasks = await this.stateManager.readTasks(projectSlug);
    const title = trimmed.split('\n')[0].slice(0, 80).trim() || 'Next task';
    if (tasks.some((task) => task.title === title)) {
      return;
    }
    const sourceSummary = options.sourceContext ? this.describeSourceContext(options.sourceContext) : '';
    const metadata = {
      generatedBy: 'auto',
      riskLevel: this.evaluateRisk({ title, description: trimmed }),
      suggestedAgent: options.suggestedAgent ?? options.parentTask?.suggestedAgent ?? AGENTS.CLAUDE_CODE,
      dependencies: options.parentTask?.id ? [options.parentTask.id] : []
    };
    if (sourceSummary) {
      metadata.expectedOutcome = sourceSummary;
    }
    const proposal = this.buildProposalPayload(projectSlug, {
      title,
      description: sourceSummary ? `${trimmed}\n\nGrounding: ${sourceSummary}` : trimmed,
      objective: options.parentTask?.title ? `Follow up on ${options.parentTask.title}` : undefined,
      metadata,
      payload: {}
    });
    try {
      validateTaskProposal(proposal);
    } catch (error) {
      await this.reportSchemaViolation(projectSlug, proposal.id, error, {
        payloadType: 'taskProposal',
        source: 'auto',
        details: { origin: 'claude-auto' }
      });
      return;
    }
    const task = {
      ...proposal,
      agent: AGENTS.CLAUDE,
      payload: {},
      history: []
    };
    validateTaskPayload(task);
    await this.stateManager.upsertTask(projectSlug, task);
    await this.logAction(projectSlug, task.id, 'task.auto', 'Auto-added task from agents', {
      priority: task.priority,
      description: task.description,
      outcome: 'proposed',
      source: 'auto'
    });
    this.eventBus?.emit('task.auto.added', { projectSlug, task });
  }

  async getTaskRuns(projectSlug, taskId) {
    const task = await this.stateManager.getTask(projectSlug, taskId);
    if (!task) {
      throw new Error(`Task ${taskId} not found for project ${projectSlug}`);
    }
    const legacySnapshots = Array.isArray(task.runSnapshots) ? task.runSnapshots : [];
    const externalSnapshots = await this.stateManager.readRunSnapshots(projectSlug, taskId);
    const allSnapshots = [...externalSnapshots, ...legacySnapshots];
    const deduped = [];
    const seen = new Set();
    allSnapshots.forEach((entry) => {
      const key = `${entry.runId ?? ''}:${entry.kind ?? ''}:${entry.timestamp ?? ''}:${entry.correlationId ?? ''}`;
      if (seen.has(key)) {
        return;
      }
      seen.add(key);
      deduped.push(entry);
    });
    deduped.sort((a, b) => new Date(b.timestamp ?? 0).getTime() - new Date(a.timestamp ?? 0).getTime());
    return deduped;
  }

  buildListDiff(leftList = [], rightList = []) {
    const leftSet = new Set(leftList);
    const rightSet = new Set(rightList);
    return {
      added: rightList.filter((value) => !leftSet.has(value)),
      removed: leftList.filter((value) => !rightSet.has(value))
    };
  }

  async compareTaskRuns(projectSlug, taskId, leftRunId, rightRunId) {
    const snapshots = await this.getTaskRuns(projectSlug, taskId);
    const runIds = [...new Set(snapshots.map((entry) => entry.runId).filter(Boolean))];
    if (runIds.length < 2 && (!leftRunId || !rightRunId)) {
      return null;
    }
    const fallbackLeft = leftRunId ?? runIds[Math.max(runIds.length - 2, 0)];
    const fallbackRight = rightRunId ?? runIds[runIds.length - 1];
    const left = this.getComparableRunEntry(snapshots, fallbackLeft);
    const right = this.getComparableRunEntry(snapshots, fallbackRight);
    if (!left || !right) {
      return null;
    }
    const sourceFilesDiff = this.buildListDiff(left.sourceFiles ?? [], right.sourceFiles ?? []);
    const pinnedDiff = this.buildListDiff(
      left.sourceOverrides?.pinned ?? [],
      right.sourceOverrides?.pinned ?? []
    );
    const excludedDiff = this.buildListDiff(
      left.sourceOverrides?.excluded ?? [],
      right.sourceOverrides?.excluded ?? []
    );
    return {
      taskId,
      leftRunId: fallbackLeft,
      rightRunId: fallbackRight,
      left: {
        runId: fallbackLeft,
        timestamp: left.timestamp ?? '',
        targetAgent: left.targetAgent ?? '',
        targetThread: left.targetThread ?? '',
        operatorNote: left.operatorNote ?? '',
        approvalComment: left.approvalComment ?? '',
        sourceFiles: left.sourceFiles ?? [],
        sourceOverrides: left.sourceOverrides ?? { pinned: [], excluded: [] }
      },
      right: {
        runId: fallbackRight,
        timestamp: right.timestamp ?? '',
        targetAgent: right.targetAgent ?? '',
        targetThread: right.targetThread ?? '',
        operatorNote: right.operatorNote ?? '',
        approvalComment: right.approvalComment ?? '',
        sourceFiles: right.sourceFiles ?? [],
        sourceOverrides: right.sourceOverrides ?? { pinned: [], excluded: [] }
      },
      diff: {
        sourceFiles: sourceFilesDiff,
        overrides: {
          pinned: pinnedDiff,
          excluded: excludedDiff
        },
        operatorNoteChanged: (left.operatorNote ?? '') !== (right.operatorNote ?? ''),
        approvalCommentChanged: (left.approvalComment ?? '') !== (right.approvalComment ?? ''),
        targetAgentChanged: (left.targetAgent ?? '') !== (right.targetAgent ?? '')
      }
    };
  }

  async migrateLegacyRunSnapshots(projectSlug, options = {}) {
    const summary = await this.stateManager.migrateLegacyRunSnapshots(projectSlug, options);
    await this.logAction(projectSlug, null, 'task.run.migration', 'Legacy run snapshots migration completed', {
      source: options.actor ?? 'system',
      outcome: 'migration_complete',
      metadata: summary
    });
    return summary;
  }

  sortTasks(tasks = []) {
    return [...tasks].sort((a, b) => {
      const priorityDiff = (b.priority ?? 0) - (a.priority ?? 0);
      if (priorityDiff !== 0) {
        return priorityDiff;
      }
      return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    });
  }
}

module.exports = TaskEngine;
module.exports.ApprovalRequiredError = ApprovalRequiredError;
