const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');
const { test } = require('node:test');
const TaskEngine = require('../src/task-engine');
const StateManager = require('../src/state-manager');
const ProjectMemory = require('../src/project-memory');
const { WriteApplyService } = require('../src/write-apply-service');
const { STATUSES, MODES, AGENTS } = require('../src/constants');
const {
  validateTaskProposal,
  validateExecutionResult,
  validateApprovalPacket,
  validateWriteProposal
} = require('../src/utils/schemas');

async function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestrator-task-engine-'));
  try {
    await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function createEngine(projectsDir, options = {}) {
  const stateManager = new StateManager(projectsDir, { dryRun: options.dryRun });
  const projectMemory = new ProjectMemory(projectsDir);
  const eventBus = new EventEmitter();
  const logs = [];
  let chatCalls = 0;
  let codexCalls = 0;
  const chatPrompts = [];
  const codexPrompts = [];
  const logger = options.logger ?? {
    log: async (_projectSlug, entry) => {
      if (options.loggerThrows) {
        throw new Error('logger failure');
      }
      logs.push(entry);
    }
  };
  const writeApplyService =
    options.writeApplyService ??
    new WriteApplyService({
      stateManager,
      projectMemory,
      logger,
      enabled: Boolean(options.writeApplyEnabled),
      backupsEnabled: options.writeApplyBackupsEnabled ?? true
    });
  const chatgptAgent = {
    sourceContextService: options.sourceContextService ?? null,
    sendPrompt: async (_projectSlug, prompt) => {
      chatCalls += 1;
      chatPrompts.push(prompt);
      if (options.chatThrows) {
        throw new Error('chat agent failure');
      }
      return { text: options.chatResponse ?? 'Next agent step' };
    },
    maintainThread: async () => ({ agentId: 'chatgpt', history: [] })
  };
  const codexAgent = {
    sourceContextService: options.sourceContextService ?? null,
    apiUrl: options.codexApiUrl ?? null,
    liveRunsEnabled: options.codexLiveRunsEnabled ?? false,
    supportsTaskExecutionWithoutLiveRun: options.codexSupportsTaskExecutionWithoutLiveRun ?? true,
    sendPrompt: async (_projectSlug, prompt) => {
      codexCalls += 1;
      codexPrompts.push(prompt);
      return { text: options.codexResponse ?? 'I agree' };
    },
    maintainThread: async () => ({ agentId: 'codex', history: [] })
  };
  const engine = new TaskEngine({
    stateManager,
    eventBus,
    agentLayer: { chatgptAgent, codexAgent },
    logger,
    dryRun: Boolean(options.dryRun),
    writeApplyService,
    targetProfiles: options.targetProfiles
  });
  return {
    engine,
    stateManager,
    projectMemory,
    logs,
    getChatCalls: () => chatCalls,
    getCodexCalls: () => codexCalls,
    getChatPrompts: () => [...chatPrompts],
    getCodexPrompts: () => [...codexPrompts]
  };
}

test('auto mode advances low-risk tasks into execution without manual input', async () => {
  await withTempDir(async (dir) => {
    const { engine, stateManager } = createEngine(dir);
    engine.setMode(MODES.AUTO);
    const task = await engine.proposeTask('demo', { title: 'Review documentation' });
    const stored = await stateManager.getTask('demo', task.id);
    assert.strictEqual(stored.status, STATUSES.RUNNING);
    assert.strictEqual(stored.isReady, true);
    assert.strictEqual(stored.isApproved, true);
  });
});

test('manual mode blocks medium risk tasks until ready and approved', async () => {
  await withTempDir(async (dir) => {
    const { engine, stateManager } = createEngine(dir);
    const task = await engine.proposeTask('demo', { title: 'Overwrite sensitive config' });
    await assert.rejects(() => engine.startExecution('demo', task.id), {
      message: /must be marked Ready and Approved/
    });
    const stored = await stateManager.getTask('demo', task.id);
    assert.strictEqual(stored.isReady, false);
    assert.strictEqual(stored.isApproved, false);
  });
});

test('approved tasks proceed in manual mode', async () => {
  await withTempDir(async (dir) => {
    const { engine } = createEngine(dir);
    const task = await engine.proposeTask('demo', { title: 'Overwrite sensitive config' });
    await engine.approveTask('demo', task.id);
    const executing = await engine.startExecution('demo', task.id);
    assert.strictEqual(executing.status, STATUSES.EXECUTING);
  });
});

test('rejected tasks cannot be executed', async () => {
  await withTempDir(async (dir) => {
    const { engine } = createEngine(dir);
    const task = await engine.proposeTask('demo', { title: 'Delete placeholder' });
    await engine.rejectTask('demo', task.id, 'not required');
    engine.setMode(MODES.AUTO);
    await assert.rejects(() => engine.startExecution('demo', task.id), {
      message: /must be marked Ready and Approved/
    });
  });
});

test('repeated failures move tasks to blocked', async () => {
  await withTempDir(async (dir) => {
    const { engine, stateManager } = createEngine(dir);
    const task = await engine.proposeTask('demo', { title: 'Clean cache' });
    await stateManager.mutateTask('demo', task.id, (draft) => {
      draft.status = STATUSES.EXECUTING;
      draft.failureCount = 2;
    });
    await engine.failTask('demo', task.id, 'third failure');
    const updated = await stateManager.getTask('demo', task.id);
    assert.strictEqual(updated.status, STATUSES.BLOCKED);
  });
});

test('pause marks the task blocked and resume restores it to a runnable state', async () => {
  await withTempDir(async (dir) => {
    const { engine } = createEngine(dir);
    const task = await engine.proposeTask('demo', { title: 'Safe edit' });
    await engine.approveTask('demo', task.id);
    const paused = await engine.pauseTask('demo', task.id);
    assert.strictEqual(paused.status, STATUSES.BLOCKED);
    const resumed = await engine.resumeTask('demo', task.id);
    assert.strictEqual(resumed.status, STATUSES.READY);
  });
});

test('idle auto prompting does not duplicate tasks', async () => {
  await withTempDir(async (dir) => {
    const { engine, stateManager } = createEngine(dir, { chatResponse: 'Continue pipeline' });
    await engine.orchestrateQueue('demo');
    const tasks = await stateManager.readTasks('demo');
    assert.strictEqual(tasks.length, 1);
    await engine.orchestrateQueue('demo');
    const tasksAgain = await stateManager.readTasks('demo');
    assert.strictEqual(tasksAgain.length, 1);
  });
});

test('duplicate agent suggestions are ignored', async () => {
  await withTempDir(async (dir) => {
    const { engine, stateManager } = createEngine(dir);
    await engine.alignAndInject('demo', { text: 'Next unique task' });
    await engine.alignAndInject('demo', { text: 'Next unique task' });
    const tasks = await stateManager.readTasks('demo');
    assert.strictEqual(tasks.length, 1);
  });
});

test('planner proposals are stored directly without codex pre-validation', async () => {
  await withTempDir(async (dir) => {
    const plannerProposal = {
      id: 'planner-task-1',
      title: 'Implement bounded bookkeeping task',
      description: 'Use the truth docs to define the next bounded implementation step.',
      objective: 'Turn the current GPT plan into a concrete Codex task.',
      status: STATUSES.PENDING,
      priority: 3,
      riskLevel: 'medium',
      suggestedAgent: AGENTS.CODEX,
      dependencies: [],
      approvalRequired: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    const { engine, stateManager, getCodexCalls } = createEngine(dir);
    await engine.alignAndInject('demo', { text: JSON.stringify(plannerProposal) });
    const stored = await stateManager.getTask('demo', plannerProposal.id);
    assert.ok(stored);
    assert.strictEqual(stored.title, plannerProposal.title);
    assert.strictEqual(getCodexCalls(), 0);
  });
});

test('legacy planner proposals with pending status are normalized instead of falling back to raw text tasks', async () => {
  await withTempDir(async (dir) => {
    const legacyProposal = {
      id: 'legacy-planner-task',
      title: 'Review README.txt for implementation follow-up',
      description: 'Ground the next task in README.txt and the bounded source excerpts already attached.',
      objective: 'Advance Orchestrator task using the bounded project context.',
      status: 'pending',
      priority: 4,
      riskLevel: 'medium',
      suggestedAgent: AGENTS.CODEX,
      dependencies: ['local-seed-task'],
      approvalRequired: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    const { engine, stateManager } = createEngine(dir);

    await engine.alignAndInject('demo', { text: JSON.stringify(legacyProposal) });

    const stored = await stateManager.getTask('demo', legacyProposal.id);
    assert.ok(stored);
    assert.strictEqual(stored.status, STATUSES.DRAFT);
    assert.strictEqual(stored.isReady, false);
    assert.strictEqual(stored.isApproved, false);
    assert.strictEqual(stored.description, legacyProposal.description);
    assert.strictEqual(stored.objective, legacyProposal.objective);
  });
});

test('gpt-targeted planner runs mark the task done and create a follow-up task when the planner returns a new proposal', async () => {
  await withTempDir(async (dir) => {
    const plannerProposal = {
      id: 'task-follow-up-1',
      title: 'Implement transactions page',
      description: 'Build the transaction list and entry flow from the bookkeeping docs.',
      objective: 'Turn the planner step into a concrete implementation task.',
      status: STATUSES.DRAFT,
      isReady: false,
      isApproved: false,
      priority: 4,
      riskLevel: 'medium',
      suggestedAgent: AGENTS.CODEX,
      dependencies: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    const { engine, stateManager } = createEngine(dir, {
      chatResponse: JSON.stringify(plannerProposal)
    });
    const task = await engine.proposeTask('demo', {
      title: 'Generate orchestration plan',
      metadata: { suggestedAgent: AGENTS.CHATGPT, riskLevel: 'medium' }
    });
    await engine.approveTask('demo', task.id);

    const result = await engine.runTask('demo', task.id, { liveRun: true });

    const updatedTask = await stateManager.getTask('demo', task.id);
    const followUpTask = await stateManager.getTask('demo', plannerProposal.id);
    assert.strictEqual(result.targetAgent, AGENTS.CHATGPT);
    assert.strictEqual(updatedTask.status, STATUSES.DONE);
    assert.ok(followUpTask);
    assert.strictEqual(result.followUpTask?.id, plannerProposal.id);
  });
});

test('gpt-targeted planner runs still mark the task done when the planner echoes the current task', async () => {
  await withTempDir(async (dir) => {
    const { engine, stateManager } = createEngine(dir);
    const task = await engine.proposeTask('demo', {
      title: 'Generate orchestration plan',
      metadata: { suggestedAgent: AGENTS.CHATGPT, riskLevel: 'medium' }
    });
    await engine.approveTask('demo', task.id);

    const echoedProposal = {
      id: task.id,
      title: task.title,
      description: 'Planner restated the current task.',
      objective: 'Prepare the next bounded run package and execution steps.',
      status: STATUSES.READY,
      isReady: true,
      isApproved: true,
      priority: 5,
      riskLevel: 'medium',
      suggestedAgent: AGENTS.CHATGPT,
      dependencies: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    engine.agents.chatgptAgent.sendPrompt = async () => ({ text: JSON.stringify(echoedProposal) });

    await engine.runTask('demo', task.id, { liveRun: true });

    const updatedTask = await stateManager.getTask('demo', task.id);
    const tasks = await stateManager.readTasks('demo');
    assert.strictEqual(updatedTask.status, STATUSES.DONE);
    assert.strictEqual(tasks.filter((entry) => entry.title === task.title).length, 1);
  });
});

test('dry-run logs intent without calling agents', async () => {
  await withTempDir(async (dir) => {
    const { engine, logs, getChatCalls, getCodexCalls } = createEngine(dir, { dryRun: true });
    await engine.askChatGPTForNextTask('demo');
    assert.strictEqual(getChatCalls(), 0);
    assert.strictEqual(getCodexCalls(), 0);
    assert.ok(logs.some((entry) => entry.source === 'dry-run'));
  });
});

test('logger failures do not crash task creation', async () => {
  await withTempDir(async (dir) => {
    const { engine, stateManager } = createEngine(dir, { loggerThrows: true });
    const task = await engine.proposeTask('demo', { title: 'Document review' });
    const stored = await stateManager.getTask('demo', task.id);
    assert.strictEqual(stored.status, STATUSES.PROPOSED);
  });
});

test('valid proposals hit schema validation', () => {
  const proposal = {
    id: 'abc',
    title: 'Build API',
    description: 'Add API endpoints',
    objective: 'Surface orchestrator state',
    status: STATUSES.PENDING,
    priority: 3,
    riskLevel: 'low',
    suggestedAgent: 'chatgpt',
    dependencies: [],
    approvalRequired: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    fileTargets: [],
    commandTargets: [],
    expectedOutcome: 'API ready',
    rollbackNotes: 'Revert config',
    metadata: {}
  };
  assert.doesNotThrow(() => validateTaskProposal(proposal));
});

test('invalid proposals are rejected by schema', () => {
  const proposal = { id: 'abc', title: 'Incomplete' };
  assert.throws(() => validateTaskProposal(proposal), { message: /description is required/ });
});

test('execution results escalate risk and obey schema', async () => {
  await withTempDir(async (dir) => {
    const { engine, stateManager } = createEngine(dir);
    const task = await engine.proposeTask('demo', { title: 'Prepare release' });
    await engine.approveTask('demo', task.id);
    await engine.startExecution('demo', task.id);
    const result = {
      taskId: task.id,
      agent: 'codex',
      outcome: 'success',
      summary: 'Cleaned and deployed',
      actionsTaken: ['Removed obsolete file'],
      filesCreated: [],
      filesModified: ['README.md'],
      filesDeleted: ['secret.log'],
      commandsRun: ['sudo rm /etc/hosts'],
      retryRecommended: false,
      failureReason: 'none',
      timestamp: new Date().toISOString(),
      correlationId: 'corr-1'
    };
    await engine.recordExecutionResult('demo', result);
    const updated = await stateManager.getTask('demo', task.id);
    assert.strictEqual(updated.metadata.riskLevel, 'high');
    assert.strictEqual(updated.status, STATUSES.COMPLETE);
    assert.deepStrictEqual(updated.metadata.filesChanged, ['README.md', 'secret.log']);
    assert.deepStrictEqual(updated.metadata.filesModified, ['README.md']);
    assert.deepStrictEqual(updated.metadata.filesDeleted, ['secret.log']);
  });
});

test('execution results persist no-change reasons and write failure details for the UI summary', async () => {
  await withTempDir(async (dir) => {
    const { engine, stateManager } = createEngine(dir);
    const task = await engine.proposeTask('demo', { title: 'Observe write results' });
    await engine.approveTask('demo', task.id);
    await engine.startExecution('demo', task.id);
    await engine.recordExecutionResult('demo', {
      taskId: task.id,
      agent: 'codex',
      outcome: 'failed',
      summary: 'Workspace root was wrong',
      actionsTaken: ['Attempted execution'],
      filesCreated: [],
      filesModified: [],
      filesDeleted: [],
      commandsRun: [],
      retryRecommended: true,
      failureReason: 'Wrong workspace root',
      timestamp: new Date().toISOString(),
      correlationId: 'corr-observe',
      classification: 'repo_not_found',
      repoRoot: '/wrong/root',
      mode: 'active_execution',
      model: 'gpt-5.4-mini',
      commandsAttempted: [],
      filesystem: { readAccess: true, writeAccess: true },
      execution: { shellAvailable: true, processExecutionAvailable: true },
      validation: { buildAttempted: false, buildPassed: null, testsAttempted: false, testsPassed: null },
      blocker: { type: 'workspace_path_invalid', reason: 'Wrong workspace root', evidence: ['/wrong/root'] },
      metadata: {
        noFileChangeReason: 'Codex completed without creating, modifying, or deleting files in the configured workspace.',
        writeFailureReason: 'Wrong workspace root'
      }
    });
    const updated = await stateManager.getTask('demo', task.id);
    assert.strictEqual(updated.metadata.noFileChangeReason, 'Codex completed without creating, modifying, or deleting files in the configured workspace.');
    assert.strictEqual(updated.metadata.writeFailureReason, 'Wrong workspace root');
    assert.deepStrictEqual(updated.metadata.filesChanged, []);
  });
});

test('invalid execution results do not corrupt state', async () => {
  await withTempDir(async (dir) => {
    const { engine, stateManager } = createEngine(dir);
    const task = await engine.proposeTask('demo', { title: 'Validate schema' });
    const before = await stateManager.getTask('demo', task.id);
    await assert.rejects(() =>
      engine.recordExecutionResult('demo', {
        taskId: task.id,
        agent: 'codex',
        outcome: 'success'
        // missing required fields
      })
    );
    const after = await stateManager.getTask('demo', task.id);
    assert.strictEqual(after.status, before.status);
  });
});

test('approval packets validate before use', () => {
  const packet = {
    taskId: '123',
    agent: 'codex',
    reason: 'Approve risky action',
    riskLevel: 'medium',
    intendedActions: ['Update onboarding docs'],
    affectedFiles: ['docs/guide.md'],
    affectedCommands: ['npm run docs'],
    requestedAt: new Date().toISOString(),
    correlationId: 'corr-2',
    metadata: {}
  };
  assert.doesNotThrow(() => validateApprovalPacket(packet));
  assert.throws(() => validateApprovalPacket({}), { message: /taskId is required/ });
});

test('planner prompt includes configured Codex handoff model when preparing Codex-bound work', async () => {
  await withTempDir(async (dir) => {
    const { engine } = createEngine(dir, {
      targetProfiles: {
        [AGENTS.CHATGPT]: { profile: 'gpt', model: 'gpt-5.4' },
        [AGENTS.CODEX]: { profile: 'codex', model: 'codex-5.4' }
      }
    });
    const prompt = engine.buildTaskRunPrompt({
      id: 'task-1',
      title: 'Prepare implementation handoff',
      status: STATUSES.PROPOSED,
      suggestedAgent: AGENTS.CODEX,
      metadata: {
        suggestedAgent: AGENTS.CODEX,
        objective: 'Hand work to Codex clearly'
      },
      history: []
    }, {
      targetAgent: AGENTS.CHATGPT,
      sourceContext: {
        selectedEntries: [{ name: 'README.md', relativePath: 'README.md', type: 'file' }],
        contentEntries: [{ name: 'README.md', relativePath: 'README.md', excerpt: 'Project summary', truncated: false }]
      }
    });

    assert.match(prompt, /downstream handoff for Codex/i);
    assert.match(prompt, /codex-5\.4/);
  });
});

test('write proposals validate and unsafe paths are rejected', () => {
  const proposal = {
    taskId: 'task-1',
    agent: 'codex',
    summary: 'Update the demo file',
    riskLevel: 'medium',
    proposedAt: new Date().toISOString(),
    correlationId: 'corr-write-1',
    changes: [
      {
        filePath: 'src/demo.txt',
        action: 'update',
        content: 'updated demo content',
        summary: 'Refresh demo content',
        riskLevel: 'medium'
      }
    ]
  };
  assert.doesNotThrow(() => validateWriteProposal(proposal));
  assert.throws(
    () =>
      validateWriteProposal({
        ...proposal,
        changes: [
          {
            filePath: '../outside.txt',
            action: 'update',
            content: 'bad',
            summary: 'Unsafe path',
            riskLevel: 'high'
          }
        ]
      }),
    { message: /unsafe path/i }
  );
});


test('schema violations are logged when execution results fail', async () => {
  await withTempDir(async (dir) => {
    const { engine, logs, stateManager } = createEngine(dir);
    const task = await engine.proposeTask('demo', { title: 'Validate schema' });
    await assert.rejects(() =>
      engine.recordExecutionResult('demo', {
        taskId: task.id,
        agent: 'codex',
        outcome: 'success',
        summary: 'Incomplete result',
        actionsTaken: [],
        filesCreated: [],
        filesModified: [],
        commandsRun: [],
        retryRecommended: false,
        failureReason: '',
        timestamp: new Date().toISOString(),
        correlationId: 'corr-2'
      })
    );
    const violation = logs.find((entry) => entry.type === 'schema.violation');
    assert.ok(violation, 'schema violation should be logged');
    assert.strictEqual(violation.payloadType, 'executionResult');
    assert.match(violation.message, /filesDeleted/);
    assert.strictEqual(violation.details.historyTarget, 'task-history');
    const storedTask = await stateManager.getTask('demo', task.id);
    assert.ok(storedTask.history.some((entry) => entry.type === 'schema.violation'));
  });
});

test('schema violations before task creation fall back to project-level logging without history warnings', async () => {
  await withTempDir(async (dir) => {
    const { engine, logs, stateManager } = createEngine(dir);
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(' '));
    try {
      const result = await engine.parsePlannerProposal(
        'demo',
        JSON.stringify({
          id: 'draft-task-1',
          title: 'Incomplete draft'
        })
      );
      assert.strictEqual(result, null);
    } finally {
      console.warn = originalWarn;
    }

    const violation = logs.find((entry) => entry.type === 'schema.violation');
    assert.ok(violation, 'schema violation should be logged');
    assert.strictEqual(violation.taskId, 'draft-task-1');
    assert.strictEqual(violation.payloadType, 'taskProposal');
    assert.strictEqual(violation.details.historyTarget, 'project-log');
    assert.deepStrictEqual(await stateManager.readTasks('demo'), []);
    assert.ok(!warnings.some((entry) => entry.includes('History log failed for schema violation')));
  });
});

test('schema violations use project-level logging when the referenced task is missing', async () => {
  await withTempDir(async (dir) => {
    const { engine, logs } = createEngine(dir);
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(' '));
    try {
      await engine.reportSchemaViolation('demo', 'missing-task-1', new Error('Missing field'), {
        payloadType: 'executionResult',
        source: 'executor',
        context: { raw: { taskId: 'missing-task-1' } }
      });
    } finally {
      console.warn = originalWarn;
    }

    const violation = logs.find((entry) => entry.type === 'schema.violation');
    assert.ok(violation, 'schema violation should be logged');
    assert.strictEqual(violation.taskId, 'missing-task-1');
    assert.strictEqual(violation.details.historyTarget, 'project-log');
    assert.ok(!warnings.some((entry) => entry.includes('History log failed for schema violation')));
  });
});

test('invalid nested approval requests are rejected without state changes', async () => {
  await withTempDir(async (dir) => {
    const { engine, stateManager, logs } = createEngine(dir);
    const task = await engine.proposeTask('demo', { title: 'Strict approval' });
    const before = await stateManager.getTask('demo', task.id);
    await assert.rejects(() =>
      engine.recordExecutionResult('demo', {
        taskId: task.id,
        agent: 'codex',
        outcome: 'needs_approval',
        summary: 'Need approval',
        actionsTaken: [],
        filesCreated: [],
        filesModified: [],
        filesDeleted: [],
        commandsRun: [],
        retryRecommended: false,
        failureReason: '',
        timestamp: new Date().toISOString(),
        correlationId: 'corr-3',
        approvalRequest: {
          taskId: task.id
        }
      })
    );
    const after = await stateManager.getTask('demo', task.id);
    assert.strictEqual(after.status, before.status);
    const violation = logs.find((entry) => entry.type === 'schema.violation');
    assert.ok(violation);
  });
});

test('follow-up task prompting is grounded in bounded source excerpts', async () => {
  await withTempDir(async (dir) => {
    const sourceContextService = {
      collect: async () => ({
        resolvedPath: '/demo/reference',
        totalInventory: 2,
        selectedEntries: [
          { name: 'README.md', relativePath: 'README.md', type: 'file' }
        ],
        contentEntries: [
          {
            name: 'README.md',
            relativePath: 'README.md',
            excerpt: '# Ledger\nThe app tracks expenses and monthly summaries.'
          }
        ],
        limited: false,
        reason: 'selected'
      })
    };
    const { engine, getChatPrompts } = createEngine(dir, {
      chatResponse: 'Continue pipeline',
      sourceContextService
    });
    await engine.askChatGPTForNextTask('demo');
    const prompt = getChatPrompts()[0];
    assert.match(prompt, /tracks expenses and monthly summaries/i);
    assert.match(prompt, /Bounded source context/i);
  });
});

test('run task records preview/send snapshots and exposes run comparison metadata', async () => {
  await withTempDir(async (dir) => {
    const { engine } = createEngine(dir);
    const task = await engine.proposeTask('demo', {
      title: 'Compare runs',
      metadata: { riskLevel: 'low', suggestedAgent: 'codex' }
    });
    await engine.approveTask('demo', task.id);
    await engine.runTask('demo', task.id, {
      operatorNote: 'first pass',
      approvalComment: 'ok to execute',
      sourceOverrides: { pinned: ['README.md'], excluded: [] },
      actor: 'human'
    });
    await engine.runTask('demo', task.id, {
      operatorNote: 'second pass',
      approvalComment: 'adjusted approval context',
      sourceOverrides: { pinned: ['CHANGELOG.md'], excluded: ['README.md'] },
      actor: 'human'
    });

    const snapshots = await engine.getTaskRuns('demo', task.id);
    assert.ok(snapshots.some((entry) => entry.kind === 'preview'));
    assert.ok(snapshots.some((entry) => entry.kind === 'send'));

    const runIds = [...new Set(snapshots.map((entry) => entry.runId).filter(Boolean))];
    assert.ok(runIds.length >= 2);
    const comparison = await engine.compareTaskRuns('demo', task.id, runIds[runIds.length - 2], runIds[runIds.length - 1]);
    assert.ok(comparison);
    assert.strictEqual(comparison.diff.operatorNoteChanged, true);
    assert.strictEqual(comparison.diff.approvalCommentChanged, true);
    assert.ok(comparison.diff.sourceFiles.added.length >= 0);
  });
});

test('analysis-only Codex runs fail closed instead of completing or spawning follow-up tasks', async () => {
  await withTempDir(async (dir) => {
    const sourceContextService = {
      collect: async () => ({
        resolvedPath: '/demo/reference',
        totalInventory: 2,
        selectedEntries: [
          { name: 'README.md', relativePath: 'README.md', type: 'file' }
        ],
        contentEntries: [
          {
            name: 'README.md',
            relativePath: 'README.md',
            excerpt: '# Ledger\nThe bookkeeping app tracks expenses and monthly summaries.'
          }
        ],
        limited: false,
        reason: 'selected',
        preferences: { pinned: ['README.md'], excluded: [] }
      })
    };
    const codexResponse = JSON.stringify({
      taskId: 'task-123',
      agent: 'codex',
      outcome: 'success',
      summary: 'Reviewed README.md and outlined the bookkeeping update path.',
      actionsTaken: ['Reviewed bounded source excerpts', 'Produced grounded implementation guidance without applying file changes'],
      filesCreated: [],
      filesModified: [],
      filesDeleted: [],
      commandsRun: [],
      retryRecommended: false,
      failureReason: '',
      timestamp: new Date().toISOString(),
      correlationId: 'corr-run-1',
      nextTaskSuggestion: 'Apply the planned changes to README.md using a write-capable execution step.',
      metadata: {
        executionMode: 'analysis_only',
        fileWritesApplied: false,
        sourceFiles: ['README.md']
      }
    });
    const { engine, stateManager, getCodexPrompts } = createEngine(dir, {
      sourceContextService,
      codexResponse
    });
    const task = await engine.proposeTask('demo', {
      title: 'Implement bookkeeping updates',
      description: 'Update the bookkeeping flow',
      objective: 'Ground the next implementation step in source excerpts',
      metadata: { riskLevel: 'low', suggestedAgent: 'codex' }
    });
    await stateManager.mutateTask('demo', task.id, (draft) => {
      draft.id = 'task-123';
      draft.isReady = true;
      draft.isApproved = true;
      draft.status = STATUSES.READY;
    });

    const result = await engine.runTask('demo', 'task-123', {
      operatorNote: 'focus on README grounding',
      sourceOverrides: { pinned: ['README.md'], excluded: [] },
      actor: 'human'
    });

    const updated = await stateManager.getTask('demo', 'task-123');
    const tasks = await stateManager.readTasks('demo');
    assert.strictEqual(updated.status, STATUSES.FAILED);
    assert.strictEqual(updated.metadata.executionMode, 'analysis_only');
    assert.strictEqual(updated.metadata.fileWritesApplied, false);
    assert.strictEqual(updated.metadata.executionClassification, 'advisory_drift');
    assert.strictEqual(updated.metadata.operatorActionRequired, true);
    assert.ok(result.executionResult);
    assert.strictEqual(result.followUpTask, null);
    assert.strictEqual(tasks.length, 1);
    assert.match(getCodexPrompts()[0], /Execution Result schema/i);
    assert.match(getCodexPrompts()[0], /bookkeeping app tracks expenses and monthly summaries/i);
  });
});

test('Codex task runs fail closed when live execution is required and only local fallback is available', async () => {
  await withTempDir(async (dir) => {
    const sourceContextService = {
      collect: async () => ({
        resolvedPath: '/demo/reference',
        totalInventory: 1,
        selectedEntries: [{ name: 'README.md', relativePath: 'README.md', type: 'file' }],
        contentEntries: [
          {
            name: 'README.md',
            relativePath: 'README.md',
            type: 'file',
            excerpt: 'The bookkeeping app tracks expenses and monthly summaries.',
            truncated: false
          }
        ],
        preferences: { pinned: [], excluded: [] }
      })
    };
    const { engine, stateManager, logs, getCodexCalls } = createEngine(dir, {
      sourceContextService,
      codexSupportsTaskExecutionWithoutLiveRun: false,
      codexLiveRunsEnabled: true
    });
    const task = await engine.proposeTask('demo', {
      title: 'Implement bookkeeping updates',
      metadata: { riskLevel: 'low', suggestedAgent: 'codex' }
    });
    await engine.approveTask('demo', task.id);

    await assert.rejects(
      () => engine.runTask('demo', task.id, { actor: 'human' }),
      (error) => {
        assert.strictEqual(error.code, 'codex_live_required');
        assert.strictEqual(error.liveRunRequired, true);
        assert.strictEqual(error.details.requestType, 'run');
        assert.strictEqual(error.details.executionMode, 'analysis_only');
        return true;
      }
    );

    const stored = await stateManager.getTask('demo', task.id);
    assert.strictEqual(stored.status, STATUSES.READY);
    assert.strictEqual(stored.isReady, true);
    assert.strictEqual(stored.isApproved, true);
    assert.strictEqual(getCodexCalls(), 0);
    assert.ok(logs.some((entry) => entry.type === 'task.run.live_required'));
  });
});

test('unstructured codex run responses leave the task executable but log the validation failure', async () => {
  await withTempDir(async (dir) => {
    const sourceContextService = {
      collect: async () => ({
        resolvedPath: '/demo/reference',
        totalInventory: 1,
        selectedEntries: [
          { name: 'README.md', relativePath: 'README.md', type: 'file' }
        ],
        contentEntries: [
          {
            name: 'README.md',
            relativePath: 'README.md',
            excerpt: '# Ledger\nThe bookkeeping app tracks expenses and monthly summaries.'
          }
        ],
        limited: false,
        reason: 'selected',
        preferences: { pinned: ['README.md'], excluded: [] }
      })
    };
    const { engine, stateManager, logs } = createEngine(dir, {
      sourceContextService,
      codexResponse: 'plain text guidance without JSON'
    });
    const task = await engine.proposeTask('demo', {
      title: 'Implement bookkeeping updates',
      metadata: { riskLevel: 'low', suggestedAgent: 'codex' }
    });
    await engine.approveTask('demo', task.id);

    const result = await engine.runTask('demo', task.id, { actor: 'human' });
    const updated = await stateManager.getTask('demo', task.id);
    assert.strictEqual(updated.status, STATUSES.EXECUTING);
    assert.strictEqual(result.executionResult, null);
    assert.ok(logs.some((entry) => entry.type === 'task.run.unstructured_response'));
    assert.ok(logs.some((entry) => entry.type === 'schema.violation' && entry.payloadType === 'executionResult'));
  });
});

test('rerun task supports retry with adjustments while preserving prior snapshots', async () => {
  await withTempDir(async (dir) => {
    const { engine } = createEngine(dir);
    const task = await engine.proposeTask('demo', {
      title: 'Retry task with adjustments',
      metadata: { riskLevel: 'low', suggestedAgent: 'codex' }
    });
    await engine.approveTask('demo', task.id);
    const initialRun = await engine.runTask('demo', task.id, {
      operatorNote: 'first pass',
      actor: 'human'
    });
    await engine.failTask('demo', task.id, 'test failure');

    const rerun = await engine.rerunTask('demo', task.id, {
      operatorNote: 'retry note',
      approvalComment: 'retry approval',
      sourceOverrides: { pinned: ['docs.md'], excluded: [] },
      actor: 'human'
    });
    assert.strictEqual(rerun.taskId, task.id);
    const snapshots = await engine.getTaskRuns('demo', task.id);
    assert.ok(Array.isArray(snapshots));
    assert.ok(snapshots.length >= 2);
    const sendSnapshot = snapshots.find(
      (entry) => entry.kind === 'send' && entry.runId === rerun.runId
    );
    assert.ok(sendSnapshot);
    assert.strictEqual(sendSnapshot.operatorNote, 'retry note');
    assert.strictEqual(sendSnapshot.approvalComment, 'retry approval');
    assert.strictEqual(sendSnapshot.attemptType, 'retry');
    assert.strictEqual(sendSnapshot.parentRunId, initialRun.runId);
  });
});

test('run snapshots persist explicit initial, retry, and resume lineage', async () => {
  await withTempDir(async (dir) => {
    const { engine } = createEngine(dir);
    const task = await engine.proposeTask('demo', {
      title: 'Lineage tracking',
      metadata: { riskLevel: 'low', suggestedAgent: 'codex' }
    });
    await engine.approveTask('demo', task.id);

    const initialRun = await engine.runTask('demo', task.id, {
      operatorNote: 'initial',
      actor: 'human'
    });
    assert.strictEqual(initialRun.attemptType, 'initial');
    assert.strictEqual(initialRun.parentRunId, null);

    await engine.failTask('demo', task.id, 'needs retry');
    const retryRun = await engine.rerunTask('demo', task.id, {
      operatorNote: 'retry',
      actor: 'human'
    });
    assert.strictEqual(retryRun.attemptType, 'retry');
    assert.strictEqual(retryRun.parentRunId, initialRun.runId);

    await engine.pauseTask('demo', task.id);
    await engine.resumeTask('demo', task.id);
    const resumedRun = await engine.runTask('demo', task.id, {
      operatorNote: 'resume',
      actor: 'human'
    });
    assert.strictEqual(resumedRun.attemptType, 'resume');
    assert.strictEqual(resumedRun.parentRunId, retryRun.runId);

    const snapshots = await engine.getTaskRuns('demo', task.id);
    const initialSnapshot = snapshots.find((entry) => entry.runId === initialRun.runId && entry.kind === 'send');
    const retrySnapshot = snapshots.find((entry) => entry.runId === retryRun.runId && entry.kind === 'send');
    const resumeSnapshot = snapshots.find((entry) => entry.runId === resumedRun.runId && entry.kind === 'send');
    assert.strictEqual(initialSnapshot.attemptType, 'initial');
    assert.strictEqual(initialSnapshot.parentRunId, null);
    assert.strictEqual(retrySnapshot.attemptType, 'retry');
    assert.strictEqual(retrySnapshot.parentRunId, initialRun.runId);
    assert.strictEqual(resumeSnapshot.attemptType, 'resume');
    assert.strictEqual(resumeSnapshot.parentRunId, retryRun.runId);
  });
});

test('structured write proposals require preview and explicit approval before apply', async () => {
  await withTempDir(async (dir) => {
    const sourceDir = path.join(dir, 'truth');
    fs.mkdirSync(sourceDir, { recursive: true });
    fs.writeFileSync(path.join(sourceDir, 'app.js'), 'module.exports = "before";\n', 'utf8');

    const sourceContextService = {
      collect: async () => ({
        resolvedPath: sourceDir,
        totalInventory: 1,
        selectedEntries: [{ name: 'app.js', relativePath: 'app.js', type: 'file' }],
        contentEntries: [
          {
            name: 'app.js',
            relativePath: 'app.js',
            excerpt: 'module.exports = "before";'
          }
        ],
        limited: false,
        reason: 'selected',
        preferences: { pinned: ['app.js'], excluded: [] }
      })
    };
    const codexResponse = JSON.stringify({
      taskId: 'task-write-1',
      agent: 'codex',
      outcome: 'needs_approval',
      summary: 'Prepared a safe update for app.js and need approval before applying it.',
      actionsTaken: ['Reviewed bounded source excerpts', 'Prepared a structured file update proposal'],
      filesCreated: [],
      filesModified: [],
      filesDeleted: [],
      commandsRun: [],
      retryRecommended: false,
      failureReason: '',
      timestamp: new Date().toISOString(),
      correlationId: 'corr-write-1',
      approvalRequest: {
        taskId: 'task-write-1',
        agent: 'codex',
        reason: 'Applying app.js requires explicit approval.',
        riskLevel: 'medium',
        intendedActions: ['Update app.js'],
        affectedFiles: ['app.js'],
        affectedCommands: [],
        requestedAt: new Date().toISOString(),
        correlationId: 'corr-write-1'
      },
      writeProposal: {
        taskId: 'task-write-1',
        agent: 'codex',
        summary: 'Update app.js with the approved export.',
        riskLevel: 'medium',
        proposedAt: new Date().toISOString(),
        correlationId: 'corr-write-1',
        changes: [
          {
            filePath: 'app.js',
            action: 'update',
            content: 'module.exports = "after";\n',
            summary: 'Replace the exported value',
            riskLevel: 'medium'
          }
        ]
      },
      metadata: {
        executionMode: 'write_proposal'
      }
    });
    const { engine, stateManager, projectMemory, logs } = createEngine(dir, {
      sourceContextService,
      codexResponse,
      writeApplyEnabled: true
    });
    await projectMemory.updateMemory('demo', { sourceDirectory: sourceDir });

    const task = await engine.proposeTask('demo', {
      title: 'Update app export',
      description: 'Prepare a safe write proposal',
      objective: 'Change the exported value in app.js',
      metadata: { riskLevel: 'low', suggestedAgent: 'codex' }
    });
    await stateManager.mutateTask('demo', task.id, (draft) => {
      draft.id = 'task-write-1';
      draft.isReady = true;
      draft.isApproved = true;
      draft.status = STATUSES.READY;
    });

    const runResult = await engine.runTask('demo', 'task-write-1', { actor: 'human' });
    const afterRun = await stateManager.getTask('demo', 'task-write-1');
    assert.strictEqual(afterRun.status, STATUSES.EXECUTING);
    assert.ok(afterRun.metadata.pendingWriteProposal);
    assert.ok(runResult.writeProposal);

    const preview = await engine.getWriteApplyPreview('demo', 'task-write-1', {
      operatorNote: 'inspect update',
      approvalComment: 'ready after review',
      record: true,
      actor: 'human'
    });
    assert.strictEqual(preview.changes[0].filePath, 'app.js');
    assert.match(preview.changes[0].currentExcerpt, /before/);
    assert.match(preview.changes[0].proposedExcerpt, /after/);

    await assert.rejects(
      () => engine.applyWriteProposal('demo', 'task-write-1', { approved: false, actor: 'human' }),
      { name: 'ApprovalRequiredError' }
    );

    const applied = await engine.applyWriteProposal('demo', 'task-write-1', {
      approved: true,
      approvalComment: 'approved for apply',
      actor: 'human'
    });
    const updated = await stateManager.getTask('demo', 'task-write-1');
    const fileContent = fs.readFileSync(path.join(sourceDir, 'app.js'), 'utf8');
    assert.strictEqual(updated.status, STATUSES.COMPLETE);
    assert.strictEqual(updated.metadata.pendingWriteProposal, undefined);
    assert.match(fileContent, /after/);
    assert.strictEqual(applied.changes.length, 1);
    assert.ok(fs.existsSync(applied.manifestPath));
    assert.ok(logs.some((entry) => entry.type === 'task.write.applied'));
  });
});
