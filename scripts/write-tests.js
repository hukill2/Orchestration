const fs = require('fs');
const path = require('path');

const taskEngineTest = `
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');
const { test } = require('node:test');
const TaskEngine = require('../src/task-engine');
const StateManager = require('../src/state-manager');
const { STATUSES, MODES } = require('../src/constants');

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
  const eventBus = new EventEmitter();
  const logs = [];
  let chatCalls = 0;
  let codexCalls = 0;
  const logger = options.logger ?? {
    log: async (_projectSlug, entry) => {
      if (options.loggerThrows) {
        throw new Error('logger failure');
      }
      logs.push(entry);
    }
  };
  const chatgptAgent = {
    sendPrompt: async () => {
      chatCalls += 1;
      if (options.chatThrows) {
        throw new Error('chat agent failure');
      }
      return { text: options.chatResponse ?? 'Next agent step' };
    },
    maintainThread: async () => ({ agentId: 'chatgpt', history: [] })
  };
  const codexAgent = {
    sendPrompt: async () => {
      codexCalls += 1;
      return { text: options.codexResponse ?? 'I agree' };
    },
    maintainThread: async () => ({ agentId: 'codex', history: [] })
  };
  const engine = new TaskEngine({
    stateManager,
    eventBus,
    agentLayer: { chatgptAgent, codexAgent },
    logger,
    dryRun: Boolean(options.dryRun)
  });
  return {
    engine,
    stateManager,
    logs,
    getChatCalls: () => chatCalls,
    getCodexCalls: () => codexCalls
  };
}

test('auto mode allows low-risk tasks to start executing', async () => {
  await withTempDir(async (dir) => {
    const { engine, stateManager } = createEngine(dir);
    engine.setMode(MODES.AUTO);
    const task = await engine.proposeTask('demo', { title: 'Review documentation' });
    const stored = await stateManager.getTask('demo', task.id);
    assert.strictEqual(stored.status, STATUSES.EXECUTING);
  });
});

test('manual mode blocks medium risk tasks until approval', async () => {
  await withTempDir(async (dir) => {
    const { engine } = createEngine(dir);
    const task = await engine.proposeTask('demo', { title: 'Overwrite sensitive config' });
    await assert.rejects(() => engine.startExecution('demo', task.id), { message: /Manual approval required/ });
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
    await assert.rejects(() => engine.startExecution('demo', task.id), { message: /Cannot transition/ });
  });
});

test('repeated failures move task to blocked', async () => {
  await withTempDir(async (dir) => {
    const { engine, stateManager } = createEngine(dir);
    const task = await engine.proposeTask('demo', { title: 'Clean cache' });
    for (let i = 0; i < 3; i += 1) {
      await engine.failTask('demo', task.id, `fail-${i}`);
    }
    const updated = await stateManager.getTask('demo', task.id);
    assert.strictEqual(updated.status, STATUSES.BLOCKED);
  });
});

test('pause prevents execution and resume restores', async () => {
  await withTempDir(async (dir) => {
    const { engine } = createEngine(dir);
    const task = await engine.proposeTask('demo', { title: 'Safe edit' });
    await engine.pauseTask('demo', task.id);
    await assert.rejects(() => engine.startExecution('demo', task.id), { message: /paused/ });
    const resumed = await engine.resumeTask('demo', task.id);
    assert.strictEqual(resumed.status, STATUSES.EXECUTING);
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
`;

const apiTest = `
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const supertest = require('supertest');
const { test } = require('node:test');
const { createApp } = require('../src/create-app');
const { STATUSES } = require('../src/constants');

const TOKEN = 'test-token';

async function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestrator-api-test-'));
  try {
    await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function buildRequest(dir) {
  const { app } = createApp({ projectsDir: dir, orchestratorToken: TOKEN });
  return supertest(app);
}

test('token enforcement blocks unauthenticated requests', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);
    const missing = await request.get('/projects/demo/tasks');
    assert.strictEqual(missing.status, 401);
    const invalid = await request.get('/projects/demo/tasks').set('X-Orchestrator-Token', 'bad');
    assert.strictEqual(invalid.status, 401);
    const allowed = await request.get('/projects/demo/tasks').set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(allowed.status, 200);
  });
});

test('approve, reject, pause, resume endpoints honor state', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);
    const propose = await request
      .post('/projects/demo/tasks/propose')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ title: 'First task' });
    assert.strictEqual(propose.status, 201);
    const approve = await request
      .post(`/projects/demo/tasks/${propose.body.id}/approve`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(approve.status, 200);
    assert.strictEqual(approve.body.status, STATUSES.APPROVED);
    const second = await request
      .post('/projects/demo/tasks/propose')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ title: 'Reject me' });
    const rejected = await request
      .post(`/projects/demo/tasks/${second.body.id}/reject`)
      .set('X-Orchestrator-Token', TOKEN)
      .send({ reason: 'nope' });
    assert.strictEqual(rejected.status, 200);
    assert.strictEqual(rejected.body.status, STATUSES.FAILED);
    const paused = await request
      .post(`/projects/demo/tasks/${propose.body.id}/pause`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(paused.status, 200);
    assert.strictEqual(paused.body.status, STATUSES.PAUSED);
    const resumed = await request
      .post(`/projects/demo/tasks/${propose.body.id}/resume`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(resumed.status, 200);
    assert.strictEqual(resumed.body.status, STATUSES.EXECUTING);
  });
});

test('slug validation and payload guards respond with errors', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);
    const badSlug = await request.get('/projects/Bad!/tasks').set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(badSlug.status, 400);
    const malformed = await request
      .post('/projects/demo/tasks/propose')
      .set('X-Orchestrator-Token', TOKEN)
      .send({});
    assert.strictEqual(malformed.status, 500);
    assert.match(malformed.body.error, /Task must include a title/);
  });
});

test('agent prompt and thread endpoints validate payloads', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);
    const prompt = await request
      .post('/agents/chatgpt/prompt')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ project: 'demo', prompt: 'plan the next step' });
    assert.strictEqual(prompt.status, 200);
    const threadResponse = await request
      .get('/agents/chatgpt/thread/demo')
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(threadResponse.status, 200);
    const missingPrompt = await request
      .post('/agents/chatgpt/prompt')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ project: 'demo' });
    assert.strictEqual(missingPrompt.status, 400);
    const invalidAgent = await request
      .post('/agents/alien/prompt')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ project: 'demo', prompt: 'hello' });
    assert.strictEqual(invalidAgent.status, 400);
    const invalidSlug = await request
      .post('/agents/chatgpt/prompt')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ project: 'Bad!', prompt: 'hi' });
    assert.strictEqual(invalidSlug.status, 400);
  });
});
`;

const baseDir = path.join(__dirname, '..');
fs.writeFileSync(path.join(baseDir, 'test', 'task-engine.test.js'), taskEngineTest.trimStart(), 'utf8');
fs.writeFileSync(path.join(baseDir, 'test', 'api.test.js'), apiTest.trimStart(), 'utf8');
console.log('tests updated');
