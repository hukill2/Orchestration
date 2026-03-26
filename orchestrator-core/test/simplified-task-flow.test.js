const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');
const { test } = require('node:test');

const TaskEngine = require('../src/task-engine');
const StateManager = require('../src/state-manager');
const ProjectMemory = require('../src/project-memory');
const { STATUSES } = require('../src/constants');

async function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestrator-simplified-flow-'));
  try {
    await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function createEngine(projectsDir, options = {}) {
  const stateManager = new StateManager(projectsDir);
  const projectMemory = new ProjectMemory(projectsDir);
  const eventBus = new EventEmitter();
  const logger = { log: async () => {} };
  const buildCodexResponse = (taskId = 'placeholder') =>
    JSON.stringify({
      taskId,
      agent: 'codex',
      outcome: 'success',
      summary: 'Updated files',
      actionsTaken: ['Edited workspace files'],
      filesCreated: [],
      filesModified: ['src/example.ts'],
      filesDeleted: [],
      commandsRun: ['npm test'],
      retryRecommended: false,
      failureReason: '',
      timestamp: new Date().toISOString(),
      correlationId: 'corr-1',
      classification: 'success',
      repoRoot: options.repoRoot ?? projectsDir,
      mode: 'active_execution_required',
      model: 'gpt-5.4-mini',
      commandsAttempted: [
        {
          command: 'npm test',
          cwd: options.repoRoot ?? projectsDir,
          launched: true,
          stdoutPresent: true,
          stderrPresent: false,
          exitCode: 0,
          timedOut: false
        }
      ],
      filesystem: { readAccess: true, writeAccess: true },
      execution: { shellAvailable: true, processExecutionAvailable: true },
      validation: { buildAttempted: false, buildPassed: null, testsAttempted: true, testsPassed: true },
      blocker: null
    });
  const chatgptAgent = {
    sourceContextService: null,
    sendPrompt: async () => ({ text: 'planner response' }),
    maintainThread: async () => ({ agentId: 'chatgpt', history: [] })
  };
  const codexAgent = {
    sourceContextService: null,
    apiUrl: 'http://codex.local',
    liveRunsEnabled: false,
    supportsTaskExecutionWithoutLiveRun: true,
    sendPrompt: async (_projectSlug, _prompt, meta = {}) => ({
      text: typeof options.codexResponse === 'function'
        ? options.codexResponse(meta)
        : (options.codexResponse ?? buildCodexResponse(meta?.runContext?.taskId))
    }),
    maintainThread: async () => ({ agentId: 'codex', history: [] })
  };

  return {
    engine: new TaskEngine({
      stateManager,
      eventBus,
      agentLayer: { chatgptAgent, codexAgent },
      logger,
      projectMemory
    }),
    stateManager
  };
}

test('new tasks default to draft with ready/approved false', async () => {
  await withTempDir(async (dir) => {
    const { engine, stateManager } = createEngine(dir);
    const task = await engine.proposeTask('demo', { title: 'Build task flow' });
    const stored = await stateManager.getTask('demo', task.id);
    assert.strictEqual(stored.status, STATUSES.DRAFT);
    assert.strictEqual(stored.isReady, false);
    assert.strictEqual(stored.isApproved, false);
  });
});

test('editing ready and approve state persists simplified lifecycle', async () => {
  await withTempDir(async (dir) => {
    const { engine, stateManager } = createEngine(dir);
    const task = await engine.proposeTask('demo', { title: 'Prepare task' });
    await engine.editTask('demo', task.id, { isReady: true });
    await engine.approveTask('demo', task.id);
    const stored = await stateManager.getTask('demo', task.id);
    assert.strictEqual(stored.status, STATUSES.READY);
    assert.strictEqual(stored.isReady, true);
    assert.strictEqual(stored.isApproved, true);
  });
});

test('runTask requires ready+approved and records a done result with file changes', async () => {
  await withTempDir(async (dir) => {
    const repoRoot = path.join(dir, 'workspace');
    fs.mkdirSync(repoRoot, { recursive: true });
    const { engine, stateManager } = createEngine(dir, { repoRoot });
    await projectMemorySeed(dir, 'demo', repoRoot);
    const task = await engine.proposeTask('demo', {
      title: 'Implement change',
      metadata: { suggestedAgent: 'codex' }
    });
    await engine.editTask('demo', task.id, { isReady: true });
    await engine.approveTask('demo', task.id);
    const result = await engine.runTask('demo', task.id, { actor: 'human' });
    const stored = await stateManager.getTask('demo', task.id);
    assert.strictEqual(result.executionResult.filesModified[0], 'src/example.ts');
    assert.strictEqual(stored.status, STATUSES.DONE);
    assert.strictEqual(stored.metadata.executionRepoRoot, repoRoot);
  });
});

test('state manager normalizes legacy task statuses into simplified statuses', async () => {
  await withTempDir(async (dir) => {
    const stateManager = new StateManager(dir);
    const projectDir = stateManager.resolveProjectDir('demo');
    await fs.promises.writeFile(
      path.join(projectDir, 'tasks.json'),
      JSON.stringify([
        {
          id: 'legacy-1',
          title: 'Legacy',
          status: 'approved',
          metadata: { approved: true }
        }
      ], null, 2),
      'utf8'
    );
    const tasks = await stateManager.readTasks('demo');
    assert.strictEqual(tasks[0].status, STATUSES.READY);
    assert.strictEqual(tasks[0].isReady, true);
    assert.strictEqual(tasks[0].isApproved, true);
  });
});

async function projectMemorySeed(projectsDir, projectSlug, projectRoot) {
  const memoryPath = path.join(projectsDir, projectSlug, 'memory.json');
  await fs.promises.mkdir(path.dirname(memoryPath), { recursive: true });
  await fs.promises.writeFile(
    memoryPath,
    JSON.stringify({ projectName: projectSlug, projectRoot }, null, 2),
    'utf8'
  );
}
