const fs = require('fs');
const path = require('path');
const express = require('express');
const cors = require('cors');

const TaskEngine = require('./task-engine');
const { ApprovalRequiredError } = TaskEngine;
const StateManager = require('./state-manager');
const eventBus = require('./event-bus');
eventBus.setMaxListeners(50);
const { createAgentLayer } = require('./agents');
const ProjectLogger = require('./logger');
const ProjectMemory = require('./project-memory');
const ProjectRegistry = require('./project-registry');
const { sanitizeProjectSlug, validateAgentId } = require('./utils/validation');
const TimelineService = require('./timeline-service');
const { SchemaValidationError } = require('./utils/schemas');
const { STATUSES, AGENTS } = require('./constants');
const SourceContextService = require('./source-context-service');
const { resolveProjectSourceConfig, buildSourceInventoryFromInputs } = require('./project-sources');
const { ClaudeAdapter } = require('./claude-adapter');
const { LiveTrialService } = require('./live-trial-service');
const { WriteApplyService } = require('./write-apply-service');
const { LocalCodexExecutor } = require('./local-codex-executor');
const { normalizePolicy } = require('./model-routing-policy');

const DEFAULT_PROJECTS_PATH = path.resolve(__dirname, '../..', 'projects');

function parseTaskModelOverride(input = {}) {
  const directModel = typeof input?.model === 'string' ? input.model : '';
  const nestedModel = typeof input?.modelOverride?.model === 'string' ? input.modelOverride.model : '';
  const directReason =
    typeof input?.modelOverrideReason === 'string'
      ? input.modelOverrideReason
      : typeof input?.reason === 'string'
      ? input.reason
      : '';
  const nestedReason = typeof input?.modelOverride?.reason === 'string' ? input.modelOverride.reason : '';
  const model = String(nestedModel || directModel || '').trim();
  const reason = String(nestedReason || directReason || '').trim();
  if (!model) {
    return null;
  }
  return {
    model,
    reason: reason || 'Operator requested a one-off task model override.'
  };
}

function createApp(options = {}) {
  const orchestratorToken = options.orchestratorToken ?? process.env.ORCHESTRATOR_TOKEN;
  const projectsDir =
    options.projectsDir && options.projectsDir.length
      ? path.resolve(options.projectsDir)
      : process.env.ORCHESTRATOR_PROJECTS_DIR && process.env.ORCHESTRATOR_PROJECTS_DIR.length
      ? path.resolve(process.env.ORCHESTRATOR_PROJECTS_DIR)
      : DEFAULT_PROJECTS_PATH;
  const dryRun = options.dryRun ?? process.env.ORCHESTRATOR_DRY_RUN === 'true';
  const liveRunConfig = {
    enabled: options.liveRunConfig?.enabled ?? process.env.ANTHROPIC_LIVE_RUNS_ENABLED === 'true',
    plannerEnabled: options.liveRunConfig?.plannerEnabled ?? process.env.ANTHROPIC_PLANNER_LIVE_RUNS_ENABLED === 'true',
    executorEnabled: options.liveRunConfig?.executorEnabled ?? process.env.ANTHROPIC_EXECUTOR_LIVE_RUNS_ENABLED === 'true'
  };
  const writeApplyConfig = {
    enabled: options.writeApplyConfig?.enabled ?? process.env.ORCHESTRATOR_WRITE_APPLY_ENABLED === 'true',
    backupsEnabled: options.writeApplyConfig?.backupsEnabled ?? process.env.ORCHESTRATOR_WRITE_APPLY_BACKUPS !== 'false'
  };
  const modelRoutingPolicy = normalizePolicy({
    plannerDefaultModel: options.responsesAdapter?.models?.planner,
    codexDefaultModel: options.responsesAdapter?.models?.executor,
    ...(options.modelRoutingPolicy ?? {})
  });

  const stateManager = new StateManager(projectsDir, { dryRun });
  const logger = new ProjectLogger(projectsDir, { dryRun });
  const projectMemory = new ProjectMemory(projectsDir);
  const projectRegistry = new ProjectRegistry(projectsDir, { projectMemory, stateManager });
  const sourceContextService = new SourceContextService({ stateManager, projectMemory, logger });
  const responsesAdapter = options.responsesAdapter ?? new ClaudeAdapter();
  const timelineService = new TimelineService({ projectsDir, stateManager });
  const writeApplyService = new WriteApplyService({
    stateManager,
    projectMemory,
    logger,
    enabled: writeApplyConfig.enabled,
    backupsEnabled: writeApplyConfig.backupsEnabled
  });
  const localCodexExecutor = options.localCodexExecutor ?? new LocalCodexExecutor(options.localCodexExecutorConfig ?? {});
  const agents = createAgentLayer({
    projectsDir,
    eventBus,
    dryRun,
    sourceContextService,
    logger,
    responsesAdapter,
    liveRunConfig,
    localCodexExecutor
  });
  if (typeof localCodexExecutor?.logStartupDiagnostic === 'function') {
    Promise.resolve(
      localCodexExecutor.logStartupDiagnostic(
        modelRoutingPolicy.codexDefaultModel || responsesAdapter.models?.executor || ''
      )
    ).catch((error) => {
      console.warn(`[local-claude-executor] startup diagnostic failed: ${error.message}`);
    });
  }
  const taskEngine = new TaskEngine({
    stateManager,
    eventBus,
    agentLayer: agents,
    logger,
    dryRun,
    projectMemory,
    modelRoutingPolicy,
    writeApplyService,
    targetProfiles: {
      claude: {
        profile: 'planner',
        model: modelRoutingPolicy.plannerDefaultModel || responsesAdapter.models?.planner || ''
      },
      'claude-code': {
        profile: 'executor',
        model: modelRoutingPolicy.codexDefaultModel || responsesAdapter.models?.executor || ''
      }
    }
  });
  const liveTrialService = new LiveTrialService({
    taskEngine,
    stateManager,
    sourceContextService,
    projectMemory,
    agents,
    liveRunConfig,
    approvalRequiredErrorClass: ApprovalRequiredError
  });
  const agentMap = {
    claude: agents.claudeAgent,
    'claude-code': agents.claudeCodeAgent
  };
  const codexExecutionBackend = localCodexExecutor?.isAvailable?.()
    ? 'local_claude_cli'
    : String(agents.claudeCodeAgent?.apiUrl ?? '').trim()
    ? 'external_claude_code_api'
    : 'local_fallback';

  const app = express();
  app.use(cors());
  app.use(express.json());

  const requireToken = (req, res, next) => {
    if (!orchestratorToken) {
      return next();
    }
    const header = (req.headers['x-orchestrator-token'] ?? req.headers['authorization'] ?? '').trim();
    if (!header) {
      return res.status(401).json({ error: 'Missing orchestration token' });
    }
    const token = header.replace(/^Bearer\s+/i, '');
    if (token !== orchestratorToken) {
      return res.status(401).json({ error: 'Invalid orchestration token' });
    }
    return next();
  };

  const wrapAsync = (handler) => (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };

  const handleSchemaError = async (error, res, context = {}) => {
    try {
      await taskEngine.reportSchemaViolation(
        context.projectSlug ?? 'default',
        context.taskId ?? null,
        error,
        {
          payloadType: context.payloadType ?? 'request',
          source: 'api',
          details: context.details ?? {}
        }
      );
    } catch (logError) {
      console.warn('Schema violation logging failed', logError.message);
    }
    res.status(400).json({ error: error.message });
  };

  const resolveProjectSlugParam = (req, res) => {
    const slugTarget = req.params.project ?? req.params.projectSlug;
    try {
      return sanitizeProjectSlug(slugTarget);
    } catch (error) {
      res.status(400).json({ error: error.message });
      return null;
    }
  };

  const resolveProjectSlugBody = (req, res) => {
    try {
      const slug = req.body?.project ?? 'default';
      return sanitizeProjectSlug(slug);
    } catch (error) {
      res.status(400).json({ error: error.message });
      return null;
    }
  };

  const resolveProjectSlugQuery = (req, res) => {
    try {
      const slug = req.query?.project ?? req.query?.projectSlug ?? 'default';
      return sanitizeProjectSlug(slug);
    } catch (error) {
      res.status(400).json({ error: error.message });
      return null;
    }
  };

  const resolveAgent = (req, res) => {
    try {
      return validateAgentId(req.params.agentId);
    } catch (error) {
      res.status(400).json({ error: error.message });
      return null;
    }
  };

  const buildAlertId = (type, subject) => `${type}:${subject}`;

  const readAlertAcks = (memory) => {
    const acknowledgements = memory?.metadata?.alertAcknowledgements;
    if (!acknowledgements || typeof acknowledgements !== 'object') {
      return {};
    }
    return acknowledgements;
  };

  const buildAlert = ({ type, severity, message, taskId = null, correlationId = '', detail = '', actions = [], extra = {} }) => {
    const subject = taskId ?? correlationId ?? extra.file ?? extra.key ?? 'summary';
    return {
      id: buildAlertId(type, subject),
      type,
      severity,
      message,
      detail,
      taskId,
      correlationId,
      actions,
      ...extra
    };
  };

  const flattenAlerts = (alerts = {}) => {
    const items = [];
    if (Array.isArray(alerts.blockedTasks)) {
      items.push(...alerts.blockedTasks);
    }
    if (Array.isArray(alerts.pendingApprovals)) {
      items.push(...alerts.pendingApprovals);
    }
    if (Array.isArray(alerts.repeatedFailures)) {
      items.push(...alerts.repeatedFailures);
    }
    if (Array.isArray(alerts.schemaViolations?.items)) {
      items.push(...alerts.schemaViolations.items);
    }
    if (Array.isArray(alerts.missingFiles)) {
      items.push(...alerts.missingFiles);
    }
    return items;
  };

  const updateAlertAcknowledgement = async (projectSlug, alertId, acknowledged = true) => {
    const memory = await projectMemory.readMemory(projectSlug);
    const alertAcknowledgements = {
      ...readAlertAcks(memory)
    };
    if (acknowledged) {
      alertAcknowledgements[alertId] = new Date().toISOString();
    } else {
      delete alertAcknowledgements[alertId];
    }
    return projectMemory.updateMemory(projectSlug, {
      metadata: {
        ...memory.metadata,
        alertAcknowledgements
      }
    });
  };

  const resolveAlert = async (projectSlug, alertId) => {
    const status = await ensureStatusPayload(projectSlug);
    return flattenAlerts(status.alerts).find((alert) => alert.id === alertId) ?? null;
  };

  const mapOperationalError = (error, fallbackTaskId = null) => {
    const message = String(error?.message ?? 'Operational error');
    if (error?.code === 'live_trial_invalid_action') {
      return { status: 400, code: error.code, message: error.operatorMessage ?? message, taskId: fallbackTaskId };
    }
    if (error?.code === 'live_trial_agent_unavailable') {
      return { status: 503, code: error.code, message: error.operatorMessage ?? message, taskId: fallbackTaskId };
    }
    if (error?.code === 'live_trial_disabled') {
      return { status: 409, code: 'live_run_disabled', message: error.operatorMessage ?? message, taskId: fallbackTaskId };
    }
    if (error?.code === 'claude_code_live_required') {
      return {
        status: 409,
        code: error.code,
        message: error.operatorMessage ?? message,
        taskId: error.taskId ?? fallbackTaskId,
        targetAgent: error.targetAgent ?? 'claude-code',
        liveRunRequired: true,
        details: error.details ?? {}
      };
    }
    if (typeof error?.code === 'string' && error.code.startsWith('responses_adapter_')) {
      if (error.code === 'responses_adapter_config_error') {
        return {
          status: 400,
          code: error.code,
          message: error.operatorMessage ?? message,
          taskId: fallbackTaskId,
          details: error.details ?? {}
        };
      }
      if (error.code === 'responses_adapter_timeout') {
        return {
          status: 504,
          code: error.code,
          message: error.operatorMessage ?? message,
          taskId: fallbackTaskId,
          details: error.details ?? {}
        };
      }
      if (error.code === 'responses_adapter_request_error') {
        const status = typeof error.statusCode === 'number' && error.statusCode > 0 ? error.statusCode : 502;
        return {
          status,
          code: error.code,
          message: error.operatorMessage ?? message,
          taskId: fallbackTaskId,
          details: error.details ?? {}
        };
      }
      return {
        status: 502,
        code: error.code,
        message: error.operatorMessage ?? message,
        taskId: fallbackTaskId,
        details: error.details ?? {}
      };
    }
    if (/live claude planner runs are disabled/i.test(message) || /live claude code runs are disabled/i.test(message)) {
      return { status: 409, code: 'live_run_disabled', message, taskId: fallbackTaskId };
    }
    if (/not found for project/i.test(message) || /task not found/i.test(message)) {
      return { status: 404, code: 'not_found', message, taskId: fallbackTaskId };
    }
    if (/cannot be retried from status/i.test(message)) {
      return { status: 409, code: 'retry_not_allowed', message, taskId: fallbackTaskId };
    }
    if (/cannot run from status/i.test(message) || /cannot transition/i.test(message) || /paused/i.test(message)) {
      return { status: 409, code: 'invalid_task_state', message, taskId: fallbackTaskId };
    }
    if (/manual approval required/i.test(message)) {
      return { status: 409, code: 'approval_required', message, approvalRequired: true, taskId: fallbackTaskId };
    }
    if (error?.code === 'write_apply_approval_required') {
      return {
        status: 409,
        code: error.code,
        message,
        approvalRequired: true,
        taskId: fallbackTaskId,
        details: error.details ?? {}
      };
    }
    if (
      error?.code === 'write_apply_disabled' ||
      error?.code === 'write_apply_missing_proposal' ||
      error?.code === 'write_apply_missing_source_directory' ||
      error?.code === 'write_apply_invalid_source_directory'
    ) {
      return {
        status: error.code === 'write_apply_missing_proposal' ? 404 : 409,
        code: error.code,
        message,
        taskId: fallbackTaskId,
        details: error.details ?? {}
      };
    }
    if (
      error?.code === 'write_apply_conflict' ||
      error?.code === 'write_apply_missing_target' ||
      error?.code === 'write_apply_invalid_target' ||
      error?.code === 'write_apply_content_required'
    ) {
      return {
        status: 400,
        code: error.code,
        message,
        taskId: fallbackTaskId,
        details: error.details ?? {}
      };
    }
    if (/unknown agent/i.test(message)) {
      return { status: 400, code: 'invalid_agent', message };
    }
    if (/path traversal detected/i.test(message) || /invalid source directory/i.test(message)) {
      return { status: 400, code: 'invalid_path', message };
    }
    return null;
  };

  const normalizeRiskLevel = (value) => {
    const normalized = String(value ?? '').trim().toLowerCase();
    if (normalized === 'high' || normalized === 'medium' || normalized === 'low') {
      return normalized;
    }
    return 'medium';
  };

  const normalizeRequestType = (value) => (String(value ?? '').toLowerCase() === 'rerun' ? 'rerun' : 'run');

  const normalizeSourceOverrides = (value) => ({
    pinned: Array.isArray(value?.pinned) ? value.pinned.filter((item) => typeof item === 'string' && item.trim()) : [],
    excluded: Array.isArray(value?.excluded) ? value.excluded.filter((item) => typeof item === 'string' && item.trim()) : []
  });

  const toApprovalQueueItem = (task) => {
    const pending = task?.metadata?.pendingApproval;
    const hasPendingRequest = Boolean(pending && typeof pending === 'object');
    const proposalNeedsApproval = task.status !== STATUSES.DONE && !(task.isReady === true && task.isApproved === true);
    if (!hasPendingRequest && !proposalNeedsApproval) {
      return null;
    }
    const riskLevel = normalizeRiskLevel(
      pending?.riskLevel ?? task.riskLevel ?? task.metadata?.riskLevel ?? taskEngine.evaluateRisk(task)
    );
    const targetAgent = String(
      pending?.targetAgent ??
        task.suggestedAgent ??
        task.metadata?.suggestedAgent ??
        taskEngine.resolveTargetAgent(task)
    ).toLowerCase();
    const requestType = hasPendingRequest ? normalizeRequestType(pending?.requestType) : 'run';
    const sourceOverrides = normalizeSourceOverrides(pending?.sourceOverrides ?? task.sourceOverrides ?? {});
    const selectedSourceFiles = Array.isArray(pending?.selectedSourceFiles)
      ? pending.selectedSourceFiles.filter((entry) => typeof entry === 'string' && entry.trim())
      : [];
    const reason = String(
      pending?.reason ??
        (proposalNeedsApproval
          ? 'Manual mode requires explicit approval before execution'
          : 'Manual mode requires explicit approval before run')
    );
      const targetThread = String(pending?.targetThread ?? `${targetAgent}-thread`);
      const requestedAt = pending?.requestedAt ?? task.updatedAt ?? task.createdAt ?? new Date().toISOString();
      const executionClassification = String(task?.metadata?.executionClassification ?? '').trim().toLowerCase();
      const operatorActionRequired = Boolean(task?.metadata?.operatorActionRequired);
      const executionFailureReason = String(task?.metadata?.failureReason ?? '').trim();
      const filesCreated = Array.isArray(task?.metadata?.filesCreated) ? task.metadata.filesCreated : [];
      const filesModified = Array.isArray(task?.metadata?.filesModified) ? task.metadata.filesModified : [];
      const filesDeleted = Array.isArray(task?.metadata?.filesDeleted) ? task.metadata.filesDeleted : [];
      const filesChanged = Array.isArray(task?.metadata?.filesChanged) ? task.metadata.filesChanged : [];
      const noFileChangeReason = String(task?.metadata?.noFileChangeReason ?? '').trim();
      const writeFailureReason = String(task?.metadata?.writeFailureReason ?? '').trim();
      const executionMode = String(task?.metadata?.executionMode ?? '').trim();
      return {
        id: `approval:${task.id}:${requestType}`,
        taskId: task.id,
        taskTitle: task.title ?? '',
        agent: targetAgent,
      requestType,
      approvalType: hasPendingRequest ? requestType : 'proposal',
      riskLevel,
      approvalRequired: true,
        requestedAt,
        updatedAt: task.updatedAt ?? requestedAt,
        reason,
        executionClassification,
        operatorActionRequired,
        executionFailureReason,
        filesCreated,
        filesModified,
        filesDeleted,
        filesChanged,
        noFileChangeReason,
        writeFailureReason,
        executionMode,
        targetThread,
        selectedSourceFiles,
        sourceOverrides,
        approvalDetails: {
          taskId: task.id,
        riskLevel,
        reason,
        targetAgent,
          targetThread,
          selectedSourceFiles,
          sourceOverrides,
          requestType,
          executionClassification,
          operatorActionRequired,
          executionFailureReason,
          filesCreated,
          filesModified,
          filesDeleted,
          filesChanged,
          noFileChangeReason,
          writeFailureReason,
          executionMode
        }
      };
    };

  const buildApprovalQueue = async (projectSlug, filters = {}, preloadedTasks = null) => {
    const tasks = Array.isArray(preloadedTasks) ? preloadedTasks : await stateManager.readTasks(projectSlug);
    const taskFilter = String(filters.task ?? filters.taskId ?? '').trim().toLowerCase();
    const riskFilter = String(filters.riskLevel ?? '').trim().toLowerCase();
    const agentFilter = String(filters.agent ?? '').trim().toLowerCase();
    const requestTypeFilter = String(filters.requestType ?? '').trim().toLowerCase();

    const approvals = tasks
      .map((task) => toApprovalQueueItem(task))
      .filter(Boolean)
      .filter((entry) => {
        if (riskFilter && entry.riskLevel !== riskFilter) {
          return false;
        }
        if (agentFilter && entry.agent !== agentFilter) {
          return false;
        }
        if (requestTypeFilter && entry.requestType !== requestTypeFilter) {
          return false;
        }
        if (taskFilter) {
          const haystack = `${entry.taskId} ${entry.taskTitle}`.toLowerCase();
          if (!haystack.includes(taskFilter)) {
            return false;
          }
        }
        return true;
      })
      .sort((left, right) => new Date(right.requestedAt).getTime() - new Date(left.requestedAt).getTime());

    return {
      approvals,
      total: approvals.length,
      filters: {
        riskLevel: riskFilter,
        task: taskFilter,
        agent: agentFilter,
        requestType: requestTypeFilter
      }
    };
  };

  const withProject = (handler) =>
    wrapAsync(async (req, res) => {
      const projectSlug = resolveProjectSlugParam(req, res);
      if (!projectSlug) {
        return;
      }
      try {
        await handler(req, res, projectSlug);
      } catch (error) {
        if (error instanceof ApprovalRequiredError) {
          res.status(409).json({
            code: error.code ?? 'approval_required',
            message: error.message,
            approvalRequired: Boolean(error.approvalRequired),
            riskLevel: error.riskLevel ?? 'medium',
            taskId: error.taskId ?? req.params.taskId ?? null,
            details: error.details ?? null
          });
          return;
        }
        if (error instanceof SchemaValidationError) {
          await handleSchemaError(error, res, { projectSlug, taskId: req.params.taskId });
          return;
        }
        const mapped = mapOperationalError(error, req.params.taskId ?? null);
        if (mapped) {
          res.status(mapped.status).json(mapped);
          return;
        }
        throw error;
      }
    });

  app.use('/mode', requireToken);
  app.use('/projects', requireToken);
  app.use('/agents', requireToken);
  app.use('/status', requireToken);

  app.get('/projects', wrapAsync(async (req, res) => {
    const payload = await projectRegistry.listProjects();
    res.json(payload);
  }));

  app.post('/projects', wrapAsync(async (req, res) => {
    try {
      const project = await projectRegistry.createProject({
        name: req.body?.name,
        projectRoot: req.body?.projectRoot,
        sourceDirectory: req.body?.sourceDirectory
      });
      try {
        await taskEngine.proposeTask(project.slug, {
          title: 'Generate orchestration plan',
          description: 'Draft an execution-oriented orchestration plan from the current project context.',
          objective: 'Prepare the next bounded run package and execution steps.',
          metadata: {
            suggestedAgent: AGENTS.CLAUDE,
            riskLevel: 'medium'
          }
        });
      } catch (seedError) {
        console.warn(`[project-create] failed to seed initial planning task for ${project.slug}: ${seedError.message}`);
      }
      const payload = await projectRegistry.listProjects();
      res.status(201).json({
        project,
        activeProject: payload.activeProject,
        projects: payload.projects
      });
    } catch (error) {
      const status = error.code === 'project_exists' ? 409 : 400;
      res.status(status).json({ error: error.message, code: error.code ?? 'project_create_failed' });
    }
  }));

  app.post('/projects/active', wrapAsync(async (req, res) => {
    try {
      const activeProject = await projectRegistry.setActiveProject(req.body?.project);
      const payload = await projectRegistry.listProjects();
      res.json({
        project: activeProject,
        activeProject: payload.activeProject,
        projects: payload.projects
      });
    } catch (error) {
      const status = error.code === 'project_not_found' ? 404 : 400;
      res.status(status).json({ error: error.message, code: error.code ?? 'project_select_failed' });
    }
  }));

  app.delete('/projects/:project', withProject(async (req, res, projectSlug) => {
    try {
      const deletedProject = await projectRegistry.deleteProject(projectSlug);
      const payload = await projectRegistry.listProjects();
      res.json({
        deletedProject,
        activeProject: payload.activeProject,
        projects: payload.projects
      });
    } catch (error) {
      const status =
        error.code === 'project_not_found'
          ? 404
          : error.code === 'project_storage_overlaps_source'
            ? 409
            : 400;
      res.status(status).json({ error: error.message, code: error.code ?? 'project_delete_failed' });
    }
  }));

  app.get('/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  const ensureStatusPayload = async (projectSlug) => {
    const tasks = await stateManager.readTasks(projectSlug);
    const memory = await projectMemory.readMemory(projectSlug);
    const timeline = await timelineService.getTimeline(projectSlug, {}, 40);
    const alertAcknowledgements = readAlertAcks(memory);
    const findCorrelationIdForTask = (taskId) =>
      timeline.find((entry) => entry.taskId === taskId && entry.correlationId)?.correlationId ?? '';
    const blockedTasks = tasks
      .filter((task) => task.status === STATUSES.BLOCKED)
      .slice(0, 3)
      .map((task) =>
        buildAlert({
          type: 'blocked-task',
          severity: 'high',
          taskId: task.id,
          correlationId: findCorrelationIdForTask(task.id),
          message: task.title,
          detail: task.failureReason ?? '',
          actions: ['open_task', 'retry', 'open_timeline'],
          extra: {
            title: task.title,
            failureReason: task.failureReason ?? ''
          }
        })
      );
    const approvalQueue = await buildApprovalQueue(projectSlug, {}, tasks);
    const pendingApprovals = approvalQueue.approvals
      .slice(0, 3)
      .map((entry) =>
        buildAlert({
          type: 'pending-approval',
          severity: 'medium',
          taskId: entry.taskId,
          correlationId: findCorrelationIdForTask(entry.taskId),
          message: entry.taskTitle,
          detail: entry.reason,
          actions: ['open_task', 'approve', 'reject', 'open_timeline'],
          extra: {
            title: entry.taskTitle,
            riskLevel: entry.riskLevel,
            requestType: entry.requestType,
            approvalType: entry.approvalType,
            approvalDetails: entry.approvalDetails
          }
        })
      );
    const repeatedFailures = tasks
      .filter((task) => (task.failureCount ?? 0) >= 3)
      .map((task) =>
        buildAlert({
          type: 'repeated-failure',
          severity: 'medium',
          taskId: task.id,
          correlationId: findCorrelationIdForTask(task.id),
          message: task.title,
          detail: `Failure count ${task.failureCount ?? 0}`,
          actions: ['open_task', 'retry', 'open_timeline', 'acknowledge'],
          extra: {
            title: task.title,
            failureCount: task.failureCount ?? 0,
            failureReason: task.failureReason ?? ''
          }
        })
      )
      .filter((alert) => !alertAcknowledgements[alert.id]);
    const schemaViolations = timeline.filter((entry) => entry.type === 'schema.violation');
    const schemaViolationItems = schemaViolations
      .slice(0, 3)
      .map((entry, index) =>
        buildAlert({
          type: 'schema-violation',
          severity: 'medium',
          taskId: entry.taskId ?? null,
          correlationId: entry.correlationId ?? '',
          message: entry.message || 'Schema violation',
          detail: entry.failureReason || entry.metadata?.details?.message || '',
          actions: ['open_timeline', 'acknowledge'],
          extra: { key: `${entry.correlationId || entry.taskId || index}` }
        })
      )
      .filter((alert) => !alertAcknowledgements[alert.id]);
    const missingFiles = [];
    try {
      const tasksFile = stateManager.resolveTasksFile(projectSlug);
      if (!fs.existsSync(tasksFile)) {
        missingFiles.push(
          buildAlert({
            type: 'missing-file',
            severity: 'low',
            message: 'tasks.json missing',
            detail: 'Task state file is not present',
            actions: ['acknowledge'],
            extra: { file: 'tasks.json' }
          })
        );
      }
    } catch (error) {}
    try {
      const memoryFile = projectMemory.resolveMemoryFile(projectSlug);
      if (!fs.existsSync(memoryFile)) {
        missingFiles.push(
          buildAlert({
            type: 'missing-file',
            severity: 'low',
            message: 'memory.json missing',
            detail: 'Project memory file is not present',
            actions: ['acknowledge'],
            extra: { file: 'memory.json' }
          })
        );
      }
    } catch (error) {}
    const visibleMissingFiles = missingFiles.filter((alert) => !alertAcknowledgements[alert.id]);
    const pausedCount = tasks.filter((task) => (task.status ?? '').toLowerCase() === 'paused').length;
    const projectModelRouting = normalizePolicy({
      ...modelRoutingPolicy,
      ...(memory.metadata?.modelRouting ?? {})
    });
    return {
      apiReachable: true,
      authRequired: Boolean(orchestratorToken),
      project: projectSlug,
      mode: taskEngine.getMode(),
      dryRun,
      paused: pausedCount > 0,
      stateAvailable: true,
      memoryAvailable: true,
      logsAvailable: true,
      lastRunSummary: timeline[0] ?? null,
      lastBlockedTask: blockedTasks[0] ?? null,
      lastFailureSummary: timeline.find((entry) => entry.outcome === 'failed' || entry.failureReason) ?? null,
      stateSummary: { totalTasks: tasks.length, pausedCount },
      memorySummary: {
        projectName: memory.projectName ?? projectSlug,
        projectRoot: memory.projectRoot ?? '',
        projectGoal: memory.projectGoal ?? '',
        architectureRules: memory.architectureRules ?? '',
        blockedPatterns: memory.blockedPatterns?.length ?? 0,
        sourceDirectory: memory.sourceDirectory ?? '',
        extraSourceDirectories: memory.extraSourceDirectories ?? [],
        extraSourceFiles: memory.extraSourceFiles ?? [],
        sourcePreferences: {
          pinned: memory.sourcePreferences?.pinned ?? [],
          excluded: memory.sourcePreferences?.excluded ?? []
        }
      },
      modelRoutingPolicy: projectModelRouting,
      liveRunSummary: {
        enabled: Boolean(liveRunConfig.enabled),
        plannerEnabled: Boolean(liveRunConfig.plannerEnabled),
        executorEnabled: Boolean(liveRunConfig.executorEnabled),
        plannerProfile: 'planner',
        plannerModel: projectModelRouting.plannerDefaultModel || responsesAdapter.models?.planner || '',
        executorProfile: 'executor',
        executorModel: projectModelRouting.codexDefaultModel || responsesAdapter.models?.executor || '',
        escalationModel: projectModelRouting.escalationModel,
        localClaudeExecutorEnabled: Boolean(localCodexExecutor?.isAvailable?.()),
        localClaudeExecutorCommand: localCodexExecutor?.command ?? '',
        externalClaudeCodeApiConfigured: Boolean(String(agents.claudeCodeAgent?.apiUrl ?? '').trim()),
        claudeExecutionBackend: codexExecutionBackend
      },
      liveTrialSummary: {
        actions: liveTrialService.listActions().map((action) => ({
          id: action.id,
          label: action.label,
          defaultTargetAgent: action.defaultTargetAgent,
          riskLevel: action.riskLevel,
          liveEnabled: action.liveEnabled
        })),
        ...liveTrialService.getLiveSummary()
      },
      approvalQueueSummary: {
        total: approvalQueue.total,
        pending: pendingApprovals.length
      },
      snapshotRetention: stateManager.getSnapshotRetentionPolicy(),
      alerts: {
        blockedTasks,
        pendingApprovals,
        repeatedFailures,
        schemaViolations: {
          count: schemaViolations.length,
          last: schemaViolations[0] ?? null,
          items: schemaViolationItems
        },
        missingFiles: visibleMissingFiles,
        items: [
          ...blockedTasks,
          ...pendingApprovals,
          ...repeatedFailures,
          ...schemaViolationItems,
          ...visibleMissingFiles
        ]
      },
      timestamp: new Date().toISOString()
    };
  };

  const resolveProjectSources = async (projectSlug) => {
    const memory = await projectMemory.readMemory(projectSlug);
    const projectDir = stateManager.resolveProjectDir(projectSlug);
    return {
      memory,
      sourceConfig: resolveProjectSourceConfig(projectDir, memory)
    };
  };

  const LINKAGE_CATEGORY_MAP = {
    gpt: 'gptThreadEntries',
    'claude-code': 'claudeCodeThreadEntries',
    approval: 'approvalActions',
    source: 'sourceContexts'
  };

  const LINKAGE_DEFAULTS = {
    planner: { suggestedAgent: 'claude-code', riskLevel: 'medium' },
    executor: { suggestedAgent: 'claude', riskLevel: 'medium' },
    approval: { suggestedAgent: 'claude', riskLevel: 'medium' },
    source: { suggestedAgent: 'claude', riskLevel: 'low' }
  };

  const resolveLinkageEntry = (task, linkType, linkId) => {
    const category = LINKAGE_CATEGORY_MAP[linkType];
    if (!category) {
      return { category: null, entry: null };
    }
    const list = task?.linkage?.[category] ?? [];
    const entry = list.find((item) => item.id === linkId) ?? null;
    return { category, entry };
  };

  const buildLinkedTaskSeed = (sourceTask, linkType, entry, payload = {}) => {
    const fallbackLabel = entry?.summary ?? entry?.metadata?.summary ?? entry?.id ?? 'linked item';
    const base = LINKAGE_DEFAULTS[linkType] ?? LINKAGE_DEFAULTS.executor;
    const title = payload.title ?? `Follow-up from ${linkType}: ${String(fallbackLabel).slice(0, 60)}`;
    const description =
      payload.description ??
      (entry?.summary || entry?.metadata?.summary || `Created from ${linkType} linkage ${entry?.id ?? ''}`);
    const objective = payload.objective ?? `Follow up on ${sourceTask.title}`;
    const baseSeed = {
      title,
      description,
      objective,
      metadata: {
        riskLevel: payload.riskLevel ?? base.riskLevel,
        suggestedAgent: payload.suggestedAgent ?? base.suggestedAgent,
        dependencies: Array.isArray(payload.dependencies) ? payload.dependencies : [],
        linkedFrom: {
          taskId: sourceTask.id,
          linkType,
          linkId: entry?.id ?? ''
        }
      }
    };
    if (typeof payload.expectedOutcome === 'string' && payload.expectedOutcome.trim()) {
      baseSeed.metadata.expectedOutcome = payload.expectedOutcome.trim();
    }
    return baseSeed;
  };

  const buildTaskActivity = async (projectSlug, taskId, limit = 100) => {
    const task = await stateManager.getTask(projectSlug, taskId);
    if (!task) {
      return null;
    }
    const timeline = await timelineService.getTimeline(projectSlug, { taskId }, limit);
    const historyEntries = (task.history ?? []).map((entry, index) => ({
      source: 'task.history',
      type: entry.type ?? 'task.history',
      timestamp: entry.timestamp ?? task.updatedAt ?? task.createdAt ?? new Date().toISOString(),
      taskId,
      correlationId: entry.correlationId ?? '',
      decisionSource: entry.source ?? entry.actor ?? 'system',
      riskLevel: entry.riskLevel ?? task.metadata?.riskLevel ?? '',
      outcome: entry.outcome ?? '',
      failureReason: entry.failureReason ?? '',
      message: entry.note ?? entry.message ?? `History entry ${index + 1}`,
      metadata: entry.metadata ?? {}
    }));
    const linkageEntries = [];
    const appendLinkage = (type, items = [], mapper) => {
      items.forEach((entry, index) => {
        linkageEntries.push(
          mapper(entry, index) ?? {
            source: 'task.linkage',
            type,
            timestamp: entry.timestamp ?? task.updatedAt ?? task.createdAt ?? new Date().toISOString(),
            taskId,
            correlationId: entry.correlationId ?? '',
            decisionSource: 'system',
            riskLevel: task.metadata?.riskLevel ?? '',
            outcome: '',
            failureReason: '',
            message: entry.summary ?? entry.id ?? type,
            metadata: entry.metadata ?? {}
          }
        );
      });
    };
    appendLinkage('linkage.gpt', task.linkage?.gptThreadEntries, (entry) => ({
      source: 'task.linkage',
      type: 'linkage.gpt',
      timestamp: entry.timestamp ?? task.updatedAt ?? task.createdAt ?? new Date().toISOString(),
      taskId,
      correlationId: entry.correlationId ?? '',
      decisionSource: 'agent',
      riskLevel: task.metadata?.riskLevel ?? '',
      outcome: '',
      failureReason: '',
      message: entry.metadata?.summary || entry.id || 'Linked Claude entry',
      metadata: { ...entry.metadata, entryId: entry.id }
    }));
    appendLinkage('linkage.claude-code', task.linkage?.claudeCodeThreadEntries, (entry) => ({
      source: 'task.linkage',
      type: 'linkage.claude-code',
      timestamp: entry.timestamp ?? task.updatedAt ?? task.createdAt ?? new Date().toISOString(),
      taskId,
      correlationId: entry.correlationId ?? '',
      decisionSource: 'agent',
      riskLevel: task.metadata?.riskLevel ?? '',
      outcome: '',
      failureReason: '',
      message: entry.metadata?.summary || entry.id || 'Linked Claude Code entry',
      metadata: { ...entry.metadata, entryId: entry.id }
    }));
    appendLinkage('linkage.approval', task.linkage?.approvalActions, (entry) => ({
      source: 'task.linkage',
      type: 'linkage.approval',
      timestamp: entry.timestamp ?? task.updatedAt ?? task.createdAt ?? new Date().toISOString(),
      taskId,
      correlationId: entry.id ?? '',
      decisionSource: entry.metadata?.decisionSource ?? 'human',
      riskLevel: task.metadata?.riskLevel ?? '',
      outcome: entry.metadata?.outcome ?? '',
      failureReason: '',
      message: entry.summary || 'Approval action',
      metadata: { ...entry.metadata, entryId: entry.id }
    }));
    appendLinkage('linkage.source', task.linkage?.sourceContexts, (entry) => ({
      source: 'task.linkage',
      type: 'linkage.source',
      timestamp: entry.timestamp ?? task.updatedAt ?? task.createdAt ?? new Date().toISOString(),
      taskId,
      correlationId: '',
      decisionSource: 'system',
      riskLevel: task.metadata?.riskLevel ?? '',
      outcome: '',
      failureReason: '',
      message: entry.summary || `Source snapshot ${entry.id ?? ''}`,
      metadata: {
        resolvedPath: entry.resolvedPath ?? '',
        entries: entry.entries ?? [],
        entryId: entry.id
      }
    }));
    const snapshots = await taskEngine.getTaskRuns(projectSlug, taskId);
    const runEntries = snapshots.map((entry) => ({
      source: 'task.run',
      type:
        entry.kind === 'preview'
          ? 'task.run.preview_generated'
          : entry.kind === 'apply_preview'
          ? 'task.write.preview_generated'
          : entry.kind === 'write_proposal'
          ? 'task.write.proposed'
          : entry.kind === 'apply'
          ? 'task.write.applied'
          : entry.kind === 'provider_response'
          ? 'task.run.provider_response'
          : entry.kind === 'provider_failed'
          ? 'task.run.provider_failed'
          : entry.kind === 'send_failed'
          ? 'task.run.send_failed'
          : 'task.run.send_confirmed',
      timestamp: entry.timestamp ?? task.updatedAt ?? task.createdAt ?? new Date().toISOString(),
      taskId,
      correlationId: entry.correlationId ?? entry.runId ?? '',
      decisionSource: 'human',
      riskLevel: task.metadata?.riskLevel ?? '',
      outcome: entry.outcome ?? '',
      failureReason: entry.failureReason ?? '',
      message:
        entry.kind === 'preview'
          ? `Preview generated for ${entry.targetAgent ?? 'agent'}`
          : entry.kind === 'apply_preview'
          ? `Apply preview generated for ${entry.targetAgent ?? 'agent'}`
          : entry.kind === 'write_proposal'
          ? `Structured write proposal recorded for ${entry.targetAgent ?? 'agent'}`
          : entry.kind === 'apply'
          ? `Structured file changes applied for ${entry.targetAgent ?? 'agent'}`
          : entry.kind === 'provider_response'
          ? `Provider response received for ${entry.targetAgent ?? 'agent'}`
          : entry.kind === 'provider_failed'
          ? `Provider send failed for ${entry.targetAgent ?? 'agent'}`
          : entry.kind === 'send_failed'
          ? `Send failed for ${entry.targetAgent ?? 'agent'}`
          : `Final send confirmed for ${entry.targetAgent ?? 'agent'}`,
      metadata: {
        runId: entry.runId ?? '',
        attemptType: entry.attemptType ?? '',
        parentRunId: entry.parentRunId ?? '',
        kind: entry.kind ?? '',
        targetAgent: entry.targetAgent ?? '',
        targetThread: entry.targetThread ?? '',
        sourceFiles: entry.sourceFiles ?? [],
        sourceOverrides: entry.sourceOverrides ?? { pinned: [], excluded: [] },
        operatorNote: entry.operatorNote ?? '',
        approvalComment: entry.approvalComment ?? '',
        linkedEntries: entry.linkedEntries ?? [],
        liveRun: Boolean(entry.liveRun),
        providerResponse: entry.providerResponse ?? null,
        filesCreated: entry.filesCreated ?? [],
        filesModified: entry.filesModified ?? [],
        filesDeleted: entry.filesDeleted ?? [],
        filesChanged: [
          ...(entry.filesCreated ?? []),
          ...(entry.filesModified ?? []),
          ...(entry.filesDeleted ?? [])
        ],
        noFileChangeReason: entry.noFileChangeReason ?? '',
        writeFailureReason: entry.writeFailureReason ?? '',
        executionIssue: entry.executionIssue ?? ''
      },
      attemptType: entry.attemptType ?? '',
      parentRunId: entry.parentRunId ?? ''
    }));
    const merged = [...timeline, ...historyEntries, ...linkageEntries, ...runEntries]
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
      .slice(0, limit);
    return { taskId, entries: merged };
  };

  const listDirectoryInventory = async (projectSlug) => {
    const { memory, sourceConfig } = await resolveProjectSources(projectSlug);
    const inventoryPayload = await buildSourceInventoryFromInputs(sourceConfig, {
      maxEntries: 200,
      maxDepth: 4
    });
    return {
      memory,
      sourceConfig,
      ...inventoryPayload
    };
  };

  app.get('/status', wrapAsync(async (req, res) => {
    const projectSlug = resolveProjectSlugQuery(req, res);
    if (!projectSlug) {
      return;
    }
    const payload = await ensureStatusPayload(projectSlug);
    res.json(payload);
  }));

  app.get('/mode', (req, res) => {
    res.json({ mode: taskEngine.getMode() });
  });

  app.post('/mode', wrapAsync(async (req, res) => {
    const { mode } = req.body ?? {};
    if (!mode) {
      return res.status(400).json({ error: 'mode is required' });
    }
    const nextMode = taskEngine.setMode(mode);
    res.json({ mode: nextMode });
  }));

  app.get('/projects/:project/tasks', withProject(async (req, res, projectSlug) => {
    const tasks = await taskEngine.listTasks(projectSlug);
    res.json({ tasks });
  }));

  app.get('/projects/:project/approvals', withProject(async (req, res, projectSlug) => {
    const queue = await buildApprovalQueue(projectSlug, req.query ?? {});
    res.json({
      approvals: queue.approvals,
      total: queue.total,
      filters: queue.filters
    });
  }));

  app.get('/projects/:project/approvals/:taskId', withProject(async (req, res, projectSlug) => {
    const queue = await buildApprovalQueue(projectSlug, { taskId: req.params.taskId });
    const item = queue.approvals.find((entry) => entry.taskId === req.params.taskId) ?? null;
    if (!item) {
      return res.status(404).json({ error: 'Approval item not found', code: 'approval_not_found', taskId: req.params.taskId });
    }
    res.json({ approval: item });
  }));

  app.post('/projects/:project/approvals/:taskId/approve', withProject(async (req, res, projectSlug) => {
    const comment = typeof req.body?.comment === 'string' ? req.body.comment : '';
    const task = await taskEngine.approveTask(projectSlug, req.params.taskId, { comment, skipAuto: true });
    const queue = await buildApprovalQueue(projectSlug, { taskId: req.params.taskId });
    res.json({
      approval: queue.approvals.find((entry) => entry.taskId === req.params.taskId) ?? null,
      task
    });
  }));

  app.post('/projects/:project/approvals/:taskId/reject', withProject(async (req, res, projectSlug) => {
    const reason =
      typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim()
        : 'Rejected from approval queue';
    const task = await taskEngine.rejectTask(projectSlug, req.params.taskId, reason);
    res.json({ approval: null, task });
  }));

  app.get('/agents', (req, res) => {
    res.json({ agents: ['claude', 'claude-code'], mode: taskEngine.getMode() });
  });

  app.post('/agents/:agentId/prompt', wrapAsync(async (req, res) => {
    const normalizedAgentId = resolveAgent(req, res);
    if (!normalizedAgentId) {
      return;
    }
    const agent = agentMap[normalizedAgentId];
    if (!agent) {
      return res.status(404).json({ error: 'agent not registered' });
    }
    const {
      prompt,
      liveRun = false,
      runContext = null,
      preferences = null,
      correlationId = null
    } = req.body ?? {};
    if (!prompt) {
      return res.status(400).json({ error: 'prompt is required' });
    }
    const projectSlug = resolveProjectSlugBody(req, res);
    if (!projectSlug) {
      return;
    }
    const response = await agent.sendPrompt(projectSlug, prompt, {
      liveRun: Boolean(liveRun),
      runContext:
        runContext && typeof runContext === 'object'
          ? {
              ...runContext,
              prompt: runContext.prompt ?? prompt
            }
          : {
              prompt
            },
      preferences:
        preferences && typeof preferences === 'object'
          ? {
              pinned: Array.isArray(preferences.pinned) ? preferences.pinned : [],
              excluded: Array.isArray(preferences.excluded) ? preferences.excluded : []
            }
          : undefined,
      correlationId: typeof correlationId === 'string' && correlationId.trim() ? correlationId.trim() : undefined
    });
    res.json({ agentId: normalizedAgentId, project: projectSlug, response });
  }));

  app.get('/agents/:agentId/thread/:projectSlug', wrapAsync(async (req, res) => {
    const normalizedAgentId = resolveAgent(req, res);
    if (!normalizedAgentId) {
      return;
    }
    const agent = agentMap[normalizedAgentId];
    if (!agent) {
      return res.status(404).json({ error: 'agent not registered' });
    }
    const projectSlug = resolveProjectSlugParam(req, res);
    if (!projectSlug) {
      return;
    }
    const thread = await agent.maintainThread(projectSlug);
    res.json({ agentId: normalizedAgentId, project: projectSlug, thread });
  }));

  app.get('/projects/:project/tasks/:taskId', withProject(async (req, res, projectSlug) => {
    const task = await stateManager.getTask(projectSlug, req.params.taskId);
    if (!task) {
      return res.status(404).json({ error: 'Task not found' });
    }
    const runSnapshots = await taskEngine.getTaskRuns(projectSlug, req.params.taskId);
    res.json({ ...task, runSnapshots });
  }));

  app.post('/projects/:project/tasks/propose', withProject(async (req, res, projectSlug) => {
    const task = await taskEngine.proposeTask(projectSlug, req.body);
    res.status(201).json(task);
  }));

  app.post('/projects/:project/tasks/:taskId/propose', withProject(async (req, res, projectSlug) => {
    const taskId = req.params.taskId;
    try {
      const proposed = await taskEngine.proposePendingTask(projectSlug, taskId);
      res.json(proposed);
    } catch (error) {
      if (error.message?.includes('must be pending')) {
        return res.status(409).json({
          code: 'invalid_task_state',
          message: error.message,
          taskId
        });
      }
      res.status(404).json({ error: error.message });
    }
  }));

  app.post('/projects/:project/tasks/from-linked', withProject(async (req, res, projectSlug) => {
    const sourceTaskId = String(req.body?.sourceTaskId ?? '').trim();
    const linkType = String(req.body?.linkType ?? '').trim().toLowerCase();
    const linkId = String(req.body?.linkId ?? '').trim();
    if (!sourceTaskId || !linkType || !linkId) {
      return res.status(400).json({ error: 'sourceTaskId, linkType, and linkId are required' });
    }
    const sourceTask = await stateManager.getTask(projectSlug, sourceTaskId);
    if (!sourceTask) {
      return res.status(404).json({ error: 'Source task not found' });
    }
    const { category, entry } = resolveLinkageEntry(sourceTask, linkType, linkId);
    if (!category || !entry) {
      return res.status(404).json({ error: 'Linked item not found' });
    }
    const seed = buildLinkedTaskSeed(sourceTask, linkType, entry, req.body ?? {});
    const created = await taskEngine.proposeTask(projectSlug, seed);
    await stateManager.addLink(projectSlug, created.id, category, {
      ...entry,
      id: entry.id ?? linkId,
      timestamp: new Date().toISOString()
    });
    await stateManager.mutateTask(projectSlug, created.id, (draft) => {
      draft.metadata = {
        ...(draft.metadata ?? {}),
        linkedFrom: {
          taskId: sourceTaskId,
          linkType,
          linkId
        }
      };
      if (linkType === 'source' && Array.isArray(entry.entries) && entry.entries.length > 0) {
        draft.sourceOverrides = {
          pinned: entry.entries.slice(0, 8),
          excluded: []
        };
      }
    });
    const updated = await stateManager.getTask(projectSlug, created.id);
    res.status(201).json(updated);
  }));

  app.post('/projects/:project/tasks/:taskId/edit', withProject(async (req, res, projectSlug) => {
    const task = await taskEngine.editTask(projectSlug, req.params.taskId, req.body ?? {});
    res.json(task);
  }));

  app.post('/projects/:project/tasks/:taskId/ready', withProject(async (req, res, projectSlug) => {
    const ready = req.body?.ready !== false;
    const task = await taskEngine.editTask(projectSlug, req.params.taskId, { isReady: ready });
    res.json(task);
  }));

  app.post('/projects/:project/tasks/:taskId/approve', withProject(async (req, res, projectSlug) => {
    const comment = typeof req.body?.comment === 'string' ? req.body.comment : '';
    const task = await taskEngine.approveTask(projectSlug, req.params.taskId, { comment });
    res.json(task);
  }));

  app.post('/projects/:project/tasks/:taskId/reject', withProject(async (req, res, projectSlug) => {
    const { reason } = req.body ?? {};
    const task = await taskEngine.rejectTask(projectSlug, req.params.taskId, reason);
    res.json(task);
  }));

  app.post('/projects/:project/tasks/:taskId/execute', withProject(async (req, res, projectSlug) => {
    const task = await taskEngine.startExecution(projectSlug, req.params.taskId);
    res.json(task);
  }));

  app.post('/projects/:project/tasks/:taskId/complete', withProject(async (req, res, projectSlug) => {
    const { result, note } = req.body ?? {};
    const task = await taskEngine.completeTask(projectSlug, req.params.taskId, { result, note });
    res.json(task);
  }));

  app.post('/projects/:project/tasks/:taskId/fail', withProject(async (req, res, projectSlug) => {
    const { reason } = req.body ?? {};
    const task = await taskEngine.failTask(projectSlug, req.params.taskId, reason);
    res.json(task);
  }));

  app.post('/projects/:project/tasks/:taskId/pause', withProject(async (req, res, projectSlug) => {
    const task = await taskEngine.pauseTask(projectSlug, req.params.taskId);
    res.json(task);
  }));

  app.post('/projects/:project/tasks/:taskId/resume', withProject(async (req, res, projectSlug) => {
    const task = await taskEngine.resumeTask(projectSlug, req.params.taskId);
    res.json(task);
  }));

  app.post('/projects/:project/tasks/:taskId/retry', withProject(async (req, res, projectSlug) => {
    const { reason } = req.body ?? {};
    const task = await taskEngine.retryTask(projectSlug, req.params.taskId, { reason, actor: 'human' });
    res.json(task);
  }));

  app.get('/projects/:project/tasks/:taskId/run-preview', withProject(async (req, res, projectSlug) => {
    const preview = await taskEngine.getTaskRunPreview(projectSlug, req.params.taskId, {
      operatorNote: typeof req.query?.operatorNote === 'string' ? req.query.operatorNote : '',
      approvalComment: typeof req.query?.approvalComment === 'string' ? req.query.approvalComment : '',
      liveRun: req.query?.liveRun === 'true',
      modelOverride: parseTaskModelOverride(req.query ?? {}),
      record: req.query?.record === 'true',
      actor: 'human'
    });
    res.json(preview);
  }));

  app.post('/projects/:project/tasks/:taskId/run-preview', withProject(async (req, res, projectSlug) => {
    const preview = await taskEngine.getTaskRunPreview(projectSlug, req.params.taskId, {
      operatorNote: typeof req.body?.operatorNote === 'string' ? req.body.operatorNote : '',
      approvalComment: typeof req.body?.approvalComment === 'string' ? req.body.approvalComment : '',
      sourceOverrides: req.body?.sourceOverrides ?? undefined,
      liveRun: Boolean(req.body?.liveRun),
      modelOverride: parseTaskModelOverride(req.body ?? {}),
      record: Boolean(req.body?.record),
      actor: 'human'
    });
    res.json(preview);
  }));

  app.post('/projects/:project/tasks/:taskId/run', withProject(async (req, res, projectSlug) => {
    const operatorNote = typeof req.body?.operatorNote === 'string' ? req.body.operatorNote : '';
    const approvalComment = typeof req.body?.approvalComment === 'string' ? req.body.approvalComment : '';
    const sourceOverrides = req.body?.sourceOverrides ?? undefined;
    const liveRun = Boolean(req.body?.liveRun);
    const result = await taskEngine.runTask(projectSlug, req.params.taskId, {
      operatorNote,
      approvalComment,
      sourceOverrides,
      liveRun,
      model: parseTaskModelOverride(req.body ?? {})?.model ?? '',
      modelOverride: parseTaskModelOverride(req.body ?? {}),
      actor: 'human'
    });
    res.json(result);
  }));

  app.post('/projects/:project/tasks/:taskId/rerun', withProject(async (req, res, projectSlug) => {
    const operatorNote = typeof req.body?.operatorNote === 'string' ? req.body.operatorNote : '';
    const approvalComment = typeof req.body?.approvalComment === 'string' ? req.body.approvalComment : '';
    const sourceOverrides = req.body?.sourceOverrides ?? undefined;
    const retryReason = typeof req.body?.retryReason === 'string' ? req.body.retryReason : 'Retry with adjustments';
    const liveRun = Boolean(req.body?.liveRun);
    const result = await taskEngine.rerunTask(projectSlug, req.params.taskId, {
      operatorNote,
      approvalComment,
      sourceOverrides,
      retryReason,
      liveRun,
      model: parseTaskModelOverride(req.body ?? {})?.model ?? '',
      modelOverride: parseTaskModelOverride(req.body ?? {}),
      actor: 'human'
    });
    res.json(result);
  }));

  app.get('/projects/:project/tasks/:taskId/apply-preview', withProject(async (req, res, projectSlug) => {
    const preview = await taskEngine.getWriteApplyPreview(projectSlug, req.params.taskId, {
      operatorNote: typeof req.query?.operatorNote === 'string' ? req.query.operatorNote : '',
      approvalComment: typeof req.query?.approvalComment === 'string' ? req.query.approvalComment : '',
      record: req.query?.record === 'true',
      actor: 'human'
    });
    res.json(preview);
  }));

  app.post('/projects/:project/tasks/:taskId/apply-preview', withProject(async (req, res, projectSlug) => {
    const preview = await taskEngine.getWriteApplyPreview(projectSlug, req.params.taskId, {
      operatorNote: typeof req.body?.operatorNote === 'string' ? req.body.operatorNote : '',
      approvalComment: typeof req.body?.approvalComment === 'string' ? req.body.approvalComment : '',
      record: Boolean(req.body?.record),
      actor: 'human'
    });
    res.json(preview);
  }));

  app.post('/projects/:project/tasks/:taskId/apply', withProject(async (req, res, projectSlug) => {
    const result = await taskEngine.applyWriteProposal(projectSlug, req.params.taskId, {
      approved: req.body?.approved === true,
      operatorNote: typeof req.body?.operatorNote === 'string' ? req.body.operatorNote : '',
      approvalComment: typeof req.body?.approvalComment === 'string' ? req.body.approvalComment : '',
      actor: 'human'
    });
    res.json(result);
  }));

  app.get('/projects/:project/live-trials', withProject(async (req, res) => {
    const actions = liveTrialService.listActions().map((entry) => ({
      id: entry.id,
      label: entry.label,
      description: entry.description,
      defaultTargetAgent: entry.defaultTargetAgent,
      riskLevel: entry.riskLevel,
      liveEnabled: entry.liveEnabled
    }));
    res.json({
      actions,
      liveRunSummary: liveTrialService.getLiveSummary(),
      explicitOptIn: true
    });
  }));

  app.post('/projects/:project/live-trials/preview', withProject(async (req, res, projectSlug) => {
    const preview = await liveTrialService.previewTrial(projectSlug, {
      ...(req.body ?? {}),
      actor: 'human'
    });
    res.json(preview);
  }));

  app.post('/projects/:project/live-trials/execute', withProject(async (req, res, projectSlug) => {
    const result = await liveTrialService.executeTrial(projectSlug, {
      ...(req.body ?? {}),
      actor: 'human'
    });
    res.json(result);
  }));

  app.post('/projects/:project/run-snapshots/migrate', withProject(async (req, res, projectSlug) => {
    const pruneInline = Boolean(req.body?.pruneInline);
    const summary = await taskEngine.migrateLegacyRunSnapshots(projectSlug, {
      pruneInline,
      actor: 'human'
    });
    res.json({ ok: true, summary });
  }));

  app.post('/projects/:project/tasks/:taskId/source-overrides', withProject(async (req, res, projectSlug) => {
    const overrides = req.body?.sourceOverrides ?? {};
    const updated = await taskEngine.setTaskSourceOverrides(projectSlug, req.params.taskId, overrides, 'human');
    res.json(updated);
  }));

  app.get('/projects/:project/tasks/:taskId/activity', withProject(async (req, res, projectSlug) => {
    const limit = Math.min(Math.max(Number(req.query?.limit) || 100, 1), 300);
    const payload = await buildTaskActivity(projectSlug, req.params.taskId, limit);
    if (!payload) {
      return res.status(404).json({ error: 'Task not found' });
    }
    res.json(payload);
  }));

  app.get('/projects/:project/tasks/:taskId/runs', withProject(async (req, res, projectSlug) => {
    const runs = await taskEngine.getTaskRuns(projectSlug, req.params.taskId);
    res.json({ taskId: req.params.taskId, runs });
  }));

  app.get('/projects/:project/tasks/:taskId/run-comparison', withProject(async (req, res, projectSlug) => {
    const leftRunId = typeof req.query?.leftRunId === 'string' ? req.query.leftRunId : undefined;
    const rightRunId = typeof req.query?.rightRunId === 'string' ? req.query.rightRunId : undefined;
    const comparison = await taskEngine.compareTaskRuns(projectSlug, req.params.taskId, leftRunId, rightRunId);
    if (!comparison) {
      return res.status(404).json({ error: 'Not enough run snapshots for comparison' });
    }
    res.json(comparison);
  }));

  app.get('/projects/:project/timeline', withProject(async (req, res, projectSlug) => {
    const { taskId, correlationId, outcome, eventType } = req.query ?? {};
    const limit = Math.min(Math.max(Number(req.query?.limit) || 50, 1), 200);
    const entries = await timelineService.getTimeline(projectSlug, { taskId, correlationId, outcome, eventType }, limit);
    res.json({ entries });
  }));

  app.get('/projects/:project/source-directory/inventory', withProject(async (req, res, projectSlug) => {
    const memory = await projectMemory.readMemory(projectSlug);
    const rawDirectory = (memory.sourceDirectory ?? '').trim();
    if (!rawDirectory) {
      return res.json({
        sourceDirectory: '',
        inventory: [],
        inventoryGroups: [],
        sourceInputs: [],
        message: 'Source directory not configured'
      });
    }
    try {
      const inventoryPayload = await listDirectoryInventory(projectSlug);
      const activeGroups = inventoryPayload.groups.filter((entry) => entry.status === 'active');
      const primaryGroup =
        activeGroups.find((entry) => entry.kind === 'primary-directory') ??
        inventoryPayload.groups.find((entry) => entry.kind === 'primary-directory') ??
        null;
      const hasMissing = inventoryPayload.groups.some((entry) => entry.status === 'missing');
      const primaryMissing =
        primaryGroup &&
        primaryGroup.kind === 'primary-directory' &&
        primaryGroup.status === 'missing';
      if (primaryMissing && activeGroups.length === 0) {
        return res.status(404).json({
          projectRoot: memory.projectRoot ?? '',
          sourceDirectory: rawDirectory,
          resolvedPath: primaryGroup.resolvedPath ?? '',
          inventory: [],
          inventoryGroups: inventoryPayload.groups,
          sourceInputs: inventoryPayload.groups.map((entry) => ({
            id: entry.id,
            kind: entry.kind,
            type: entry.type,
            label: entry.label,
            rawPath: entry.rawPath,
            resolvedPath: entry.resolvedPath,
            status: entry.status,
            error: entry.error
          })),
          message: 'Directory not found'
        });
      }
      return res.json({
        projectRoot: memory.projectRoot ?? '',
        sourceDirectory: rawDirectory,
        resolvedPath: primaryGroup?.resolvedPath ?? '',
        extraSourceDirectories: memory.extraSourceDirectories ?? [],
        extraSourceFiles: memory.extraSourceFiles ?? [],
        sourceInputs: inventoryPayload.groups.map((entry) => ({
          id: entry.id,
          kind: entry.kind,
          type: entry.type,
          label: entry.label,
          rawPath: entry.rawPath,
          resolvedPath: entry.resolvedPath,
          status: entry.status,
          error: entry.error
        })),
        inventoryGroups: inventoryPayload.groups,
        inventory: inventoryPayload.inventory,
        message: hasMissing ? 'One or more configured source inputs could not be read.' : ''
      });
    } catch (error) {
      if (error.code === 'ENOENT') {
        return res.status(404).json({
          sourceDirectory: rawDirectory,
          resolvedPath: '',
          inventory: [],
          inventoryGroups: [],
          sourceInputs: [],
          message: 'Directory not found'
        });
      }
      console.warn('Source directory inventory failed', error.message);
      return res.status(500).json({ error: 'Unable to read source directory inventory', detail: error.message });
    }
  }));

  app.post('/projects/:project/claude-thread', withProject(async (req, res, projectSlug) => {
    const text = (req.body?.text ?? '').trim();
    if (!text) {
      return res.status(400).json({ error: 'text is required' });
    }
    const type = req.body?.type ?? 'operator';
    const metadata = req.body?.metadata ?? {};
    const agent = agentMap.claude;
    const thread = await agent.maintainThread(projectSlug);
    thread.history = thread.history ?? [];
    const entry = {
      id: req.body?.id || `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`,
      type,
      text,
      metadata,
      correlationId: req.body?.correlationId ?? '',
      timestamp: new Date().toISOString()
    };
    thread.history.push(entry);
    const savedThread = await agent.persistThread(projectSlug, thread);
    const linkedTaskId = typeof metadata.linkedTaskId === 'string' ? metadata.linkedTaskId : '';
    if (linkedTaskId) {
      await stateManager.addLink(projectSlug, linkedTaskId, 'claudeThreadEntries', {
        id: entry.id,
        type: `manual.${type}`,
        correlationId: entry.correlationId,
        timestamp: entry.timestamp,
        metadata: {
          summary: text
        }
      });
    }
    res.json({ thread: savedThread, entry });
  }));

  app.post('/projects/:project/claude-code-thread', withProject(async (req, res, projectSlug) => {
    const text = (req.body?.text ?? '').trim();
    if (!text) {
      return res.status(400).json({ error: 'text is required' });
    }
    const type = req.body?.type ?? 'operator';
    const metadata = req.body?.metadata ?? {};
    const agent = agentMap['claude-code'];
    const thread = await agent.maintainThread(projectSlug);
    thread.history = thread.history ?? [];
    const entry = {
      id: req.body?.id || `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`,
      type,
      text,
      metadata,
      correlationId: req.body?.correlationId ?? '',
      timestamp: new Date().toISOString()
    };
    thread.history.push(entry);
    const savedThread = await agent.persistThread(projectSlug, thread);
    const linkedTaskId = typeof metadata.linkedTaskId === 'string' ? metadata.linkedTaskId : '';
    if (linkedTaskId) {
      await stateManager.addLink(projectSlug, linkedTaskId, 'claudeCodeThreadEntries', {
        id: entry.id,
        type: `manual.${type}`,
        correlationId: entry.correlationId,
        timestamp: entry.timestamp,
        metadata: {
          summary: text
        }
      });
    }
    res.json({ thread: savedThread, entry });
  }));

  app.get('/projects/:project/alerts', withProject(async (req, res, projectSlug) => {
    const payload = await ensureStatusPayload(projectSlug);
    res.json({ alerts: flattenAlerts(payload.alerts) });
  }));

  app.get('/projects/:project/alerts/:alertId', withProject(async (req, res, projectSlug) => {
    const alertId = decodeURIComponent(req.params.alertId);
    const alert = await resolveAlert(projectSlug, alertId);
    if (!alert) {
      return res.status(404).json({ error: 'Alert not found' });
    }
    const task = alert.taskId ? await stateManager.getTask(projectSlug, alert.taskId) : null;
    const correlationEntries = alert.correlationId
      ? await timelineService.getTimeline(projectSlug, { correlationId: alert.correlationId }, 25)
      : [];
    res.json({ alert, task, correlationEntries });
  }));

  app.get('/projects/:project/alerts/:alertId/task', withProject(async (req, res, projectSlug) => {
    const alertId = decodeURIComponent(req.params.alertId);
    const alert = await resolveAlert(projectSlug, alertId);
    if (!alert?.taskId) {
      return res.status(404).json({ error: 'Alert task not found' });
    }
    const task = await stateManager.getTask(projectSlug, alert.taskId);
    if (!task) {
      return res.status(404).json({ error: 'Alert task not found' });
    }
    res.json({ alert, task });
  }));

  app.get('/projects/:project/alerts/:alertId/correlation', withProject(async (req, res, projectSlug) => {
    const alertId = decodeURIComponent(req.params.alertId);
    const alert = await resolveAlert(projectSlug, alertId);
    if (!alert?.correlationId) {
      return res.status(404).json({ error: 'Alert correlation not found' });
    }
    const entries = await timelineService.getTimeline(projectSlug, { correlationId: alert.correlationId }, 25);
    res.json({ alert, correlationId: alert.correlationId, entries });
  }));

  app.post('/projects/:project/alerts/:alertId/approve', withProject(async (req, res, projectSlug) => {
    const alertId = decodeURIComponent(req.params.alertId);
    const alert = await resolveAlert(projectSlug, alertId);
    if (!alert?.taskId) {
      return res.status(404).json({ error: 'Alert task not found' });
    }
    const task = await taskEngine.approveTask(projectSlug, alert.taskId, { skipAuto: true });
    res.json({ alert, task });
  }));

  app.post('/projects/:project/alerts/:alertId/reject', withProject(async (req, res, projectSlug) => {
    const alertId = decodeURIComponent(req.params.alertId);
    const alert = await resolveAlert(projectSlug, alertId);
    if (!alert?.taskId) {
      return res.status(404).json({ error: 'Alert task not found' });
    }
    const { reason } = req.body ?? {};
    const task = await taskEngine.rejectTask(projectSlug, alert.taskId, reason ?? 'Rejected from alert');
    res.json({ alert, task });
  }));

  app.post('/projects/:project/alerts/:alertId/retry', withProject(async (req, res, projectSlug) => {
    const alertId = decodeURIComponent(req.params.alertId);
    const alert = await resolveAlert(projectSlug, alertId);
    if (!alert?.taskId) {
      return res.status(404).json({ error: 'Alert task not found' });
    }
    const { reason } = req.body ?? {};
    const task = await taskEngine.retryTask(projectSlug, alert.taskId, { reason, actor: 'human' });
    res.json({ alert, task });
  }));

  app.post('/projects/:project/alerts/:alertId/acknowledge', withProject(async (req, res, projectSlug) => {
    const alertId = decodeURIComponent(req.params.alertId);
    const alert = await resolveAlert(projectSlug, alertId);
    if (!alert) {
      return res.status(404).json({ error: 'Alert not found' });
    }
    if (!alert.actions.includes('acknowledge')) {
      return res.status(400).json({ error: 'Alert cannot be acknowledged' });
    }
    await updateAlertAcknowledgement(projectSlug, alert.id, true);
    res.json({ ok: true, alertId: alert.id });
  }));

  app.get('/projects/:project/tasks/:taskId/timeline', withProject(async (req, res, projectSlug) => {
    const limit = Math.min(Math.max(Number(req.query?.limit) || 50, 1), 200);
    const entries = await timelineService.getTimeline(projectSlug, { taskId: req.params.taskId }, limit);
    res.json({ entries });
  }));

  app.get('/projects/:project/correlations/:correlationId', withProject(async (req, res, projectSlug) => {
    const { correlationId } = req.params;
    if (!correlationId) {
      return res.status(400).json({ error: 'correlationId is required' });
    }
    const limit = Math.min(Math.max(Number(req.query?.limit) || 50, 1), 200);
    const entries = await timelineService.getTimeline(projectSlug, { correlationId }, limit);
    res.json({ entries });
  }));

  app.get('/projects/:project/memory', withProject(async (req, res, projectSlug) => {
    const memory = await projectMemory.readMemory(projectSlug);
    res.json({ memory });
  }));

  app.post('/projects/:project/memory', withProject(async (req, res, projectSlug) => {
    const updates = req.body ?? {};
    const memory = await projectMemory.updateMemory(projectSlug, updates);
    res.json({ memory });
  }));

  app.get('/projects/:project/export', withProject(async (req, res, projectSlug) => {
    const tasks = await stateManager.readTasks(projectSlug);
    const memory = await projectMemory.readMemory(projectSlug);
    res.json({ tasks, memory });
  }));

  app.post('/projects/:project/import', withProject(async (req, res, projectSlug) => {
    const { tasks, memory } = req.body ?? {};
    if (tasks !== undefined && !Array.isArray(tasks)) {
      return res.status(400).json({ error: 'tasks must be an array' });
    }
    if (memory !== undefined) {
      projectMemory.validatePayload(memory);
      await projectMemory.writeMemory(projectSlug, memory);
    }
    if (tasks !== undefined) {
      await stateManager.writeTasks(projectSlug, tasks);
    }
    const currentTasks = await stateManager.readTasks(projectSlug);
    const currentMemory = await projectMemory.readMemory(projectSlug);
    res.json({ tasks: currentTasks, memory: currentMemory });
  }));

  app.use((err, req, res, next) => {
    const mapped = mapOperationalError(err, req.params?.taskId ?? null);
    if (mapped) {
      res.status(mapped.status).json(mapped);
      return;
    }
    console.error(err);
    res.status(500).json({ error: err.message ?? 'Internal server error' });
  });

  return { app, taskEngine, stateManager, agents, responsesAdapter, liveTrialService };
}

module.exports = { createApp };
