const fs = require('fs');
const path = require('path');
const createAppContent = `const fs = require('fs');
const path = require('path');
const express = require('express');
const cors = require('cors');
const TaskEngine = require('./task-engine');
const StateManager = require('./state-manager');
const eventBus = require('./event-bus');
const { createAgentLayer } = require('./agents');
const ProjectLogger = require('./logger');
const ProjectMemory = require('./project-memory');
const { sanitizeProjectSlug, validateAgentId } = require('./utils/validation');
const TimelineService = require('./timeline-service');
const { SchemaValidationError } = require('./utils/schemas');
const { STATUSES } = require('./constants');

const DEFAULT_PROJECTS_PATH = path.resolve(__dirname, '../..', 'projects');

function createApp(options = {}) {
  const orchestratorToken = options.orchestratorToken ?? process.env.ORCHESTRATOR_TOKEN;
  const projectsDir =
    options.projectsDir && options.projectsDir.length
      ? path.resolve(options.projectsDir)
      : process.env.ORCHESTRATOR_PROJECTS_DIR && process.env.ORCHESTRATOR_PROJECTS_DIR.length
      ? path.resolve(process.env.ORCHESTRATOR_PROJECTS_DIR)
      : DEFAULT_PROJECTS_PATH;
  const dryRun = options.dryRun ?? process.env.ORCHESTRATOR_DRY_RUN === 'true';

  const stateManager = new StateManager(projectsDir, { dryRun });
  const agents = createAgentLayer({ projectsDir, eventBus, dryRun });
  const logger = new ProjectLogger(projectsDir, { dryRun });
  const projectMemory = new ProjectMemory(projectsDir);
  const timelineService = new TimelineService({ projectsDir, stateManager });
  const taskEngine = new TaskEngine({
    stateManager,
    eventBus,
    agentLayer: agents,
    logger,
    dryRun
  });

  const agentMap = {
    chatgpt: agents.chatgptAgent,
    codex: agents.codexAgent
  };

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

  const withProject = (handler) =>
    wrapAsync(async (req, res) => {
      const projectSlug = resolveProjectSlugParam(req, res);
      if (!projectSlug) {
        return;
      }
      try {
        await handler(req, res, projectSlug);
      } catch (error) {
        if (error instanceof SchemaValidationError) {
          await handleSchemaError(error, res, { projectSlug, taskId: req.params.taskId });
          return;
        }
        throw error;
      }
    });

  app.use('/mode', requireToken);
  app.use('/projects', requireToken);
  app.use('/agents', requireToken);
  app.use('/status', requireToken);

  app.get('/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  const ensureStatusPayload = async (projectSlug) => {
    const tasks = await stateManager.readTasks(projectSlug);
    const memory = await projectMemory.readMemory(projectSlug);
    const timeline = await timelineService.getTimeline(projectSlug, {}, 40);
    const blockedTasks = tasks
      .filter((task) => task.status === STATUSES.BLOCKED)
      .slice(0, 3)
      .map((task) => ({ id: task.id, title: task.title, failureReason: task.failureReason ?? '' }));
    const repeatedFailures = tasks
      .filter((task) => (task.failureCount ?? 0) >= 3)
      .map((task) => ({ id: task.id, title: task.title, failureCount: task.failureCount ?? 0 }));
    const schemaViolations = timeline.filter((entry) => entry.type === 'schema.violation');
    const missingFiles = [];
    try {
      const tasksFile = stateManager.resolveTasksFile(projectSlug);
      if (!fs.existsSync(tasksFile)) {
        missingFiles.push('tasks.json');
      }
    } catch (error) {}
    try {
      const memoryFile = projectMemory.resolveMemoryFile(projectSlug);
      if (!fs.existsSync(memoryFile)) {
        missingFiles.push('memory.json');
      }
    } catch (error) {}
    const pausedCount = tasks.filter((task) => (task.status ?? '').toLowerCase() === 'paused').length;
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
        projectGoal: memory.projectGoal ?? '',
        architectureRules: memory.architectureRules ?? '',
        blockedPatterns: memory.blockedPatterns?.length ?? 0
      },
      alerts: {
        blockedTasks,
        repeatedFailures,
        schemaViolations: { count: schemaViolations.length, last: schemaViolations[0] ?? null },
        missingFiles
      },
      timestamp: new Date().toISOString()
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

  app.get('/agents', (req, res) => {
    res.json({ agents: ['chatgpt', 'codex'], mode: taskEngine.getMode() });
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
    const { prompt } = req.body ?? {};
    if (!prompt) {
      return res.status(400).json({ error: 'prompt is required' });
    }
    const projectSlug = resolveProjectSlugBody(req, res);
    if (!projectSlug) {
      return;
    }
    const response = await agent.sendPrompt(projectSlug, prompt);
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
    res.json(task);
  }));

  app.post('/projects/:project/tasks/propose', withProject(async (req, res, projectSlug) => {
    const task = await taskEngine.proposeTask(projectSlug, req.body);
    res.status(201).json(task);
  }));

  app.post('/projects/:project/tasks/:taskId/edit', withProject(async (req, res, projectSlug) => {
    const task = await taskEngine.editTask(projectSlug, req.params.taskId, req.body ?? {});
    res.json(task);
  }));

  app.post('/projects/:project/tasks/:taskId/approve', withProject(async (req, res, projectSlug) => {
    const task = await taskEngine.approveTask(projectSlug, req.params.taskId);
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

  app.get('/projects/:project/timeline', withProject(async (req, res, projectSlug) => {
    const { taskId, correlationId, outcome, eventType } = req.query ?? {};
    const limit = Math.min(Math.max(Number(req.query?.limit) || 50, 1), 200);
    const entries = await timelineService.getTimeline(projectSlug, { taskId, correlationId, outcome, eventType }, limit);
    res.json({ entries });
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
    console.error(err);
    res.status(500).json({ error: err.message ?? 'Internal server error' });
  });

  return { app, taskEngine, stateManager, agents };
}

module.exports = { createApp };
`;
const targetPath = path.join(__dirname, 'src', 'create-app.js');
fs.writeFileSync(targetPath, createAppContent, 'utf8');
