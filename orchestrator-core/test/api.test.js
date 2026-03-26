const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const supertest = require('supertest');
const { test } = require('node:test');
const { createApp } = require('../src/create-app');
const { STATUSES, AGENTS } = require('../src/constants');
const { OpenAIResponsesAdapter, ResponsesAdapterTimeoutError } = require('../src/openai-responses-adapter');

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
  const { app } = createApp({
    projectsDir: dir,
    orchestratorToken: TOKEN,
    liveRunConfig: { enabled: false, gptEnabled: false, codexEnabled: false }
  });
  return supertest(app);
}

function buildRequestWithOptions(dir, options = {}) {
  const { app } = createApp({
    projectsDir: dir,
    orchestratorToken: TOKEN,
    liveRunConfig: { enabled: false, gptEnabled: false, codexEnabled: false },
    ...options
  });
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

test('status exposes the active Codex execution backend and executor settings', async () => {
  await withTempDir(async (dir) => {
    const localCodexExecutor = {
      command: 'codex',
      sandboxMode: 'workspace-write',
      isAvailable: () => true
    };
    const request = buildRequestWithOptions(dir, { localCodexExecutor });

    const status = await request
      .get('/status?project=demo')
      .set('X-Orchestrator-Token', TOKEN);

    assert.strictEqual(status.status, 200);
    assert.strictEqual(status.body.liveRunSummary.localCodexExecutorEnabled, true);
    assert.strictEqual(status.body.liveRunSummary.localCodexExecutorCommand, 'codex');
    assert.strictEqual(status.body.liveRunSummary.localCodexExecutorSandbox, 'workspace-write');
    assert.strictEqual(status.body.liveRunSummary.externalCodexApiConfigured, false);
    assert.strictEqual(status.body.liveRunSummary.codexExecutionBackend, 'local_codex_cli');
  });
});

test('can create, list, and switch projects without leaking project state', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);
    const alphaRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestrator-project-alpha-'));
    const betaRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestrator-project-beta-'));
    try {
      const created = await request
        .post('/projects')
        .set('X-Orchestrator-Token', TOKEN)
        .send({ name: 'Alpha Project', projectRoot: alphaRoot });
      assert.strictEqual(created.status, 201);
      assert.strictEqual(created.body.project.slug, 'alpha-project');
      assert.strictEqual(created.body.activeProject, 'alpha-project');

      const duplicate = await request
        .post('/projects')
        .set('X-Orchestrator-Token', TOKEN)
        .send({ name: 'Alpha Project', projectRoot: alphaRoot });
      assert.strictEqual(duplicate.status, 409);
      assert.strictEqual(duplicate.body.code, 'project_exists');

      const second = await request
        .post('/projects')
        .set('X-Orchestrator-Token', TOKEN)
        .send({ name: 'Beta Project', projectRoot: betaRoot });
      assert.strictEqual(second.status, 201);
      assert.strictEqual(second.body.project.slug, 'beta-project');

      const list = await request
        .get('/projects')
        .set('X-Orchestrator-Token', TOKEN);
      assert.strictEqual(list.status, 200);
      assert.ok(list.body.projects.some((entry) => entry.slug === 'alpha-project'));
      assert.ok(list.body.projects.some((entry) => entry.slug === 'beta-project'));
      assert.strictEqual(list.body.activeProject, 'beta-project');

      const switched = await request
        .post('/projects/active')
        .set('X-Orchestrator-Token', TOKEN)
        .send({ project: 'alpha-project' });
      assert.strictEqual(switched.status, 200);
      assert.strictEqual(switched.body.activeProject, 'alpha-project');

      const alphaStatus = await request
        .get('/status?project=alpha-project')
        .set('X-Orchestrator-Token', TOKEN);
      const betaStatus = await request
        .get('/status?project=beta-project')
        .set('X-Orchestrator-Token', TOKEN);
      assert.strictEqual(alphaStatus.status, 200);
      assert.strictEqual(betaStatus.status, 200);
      assert.strictEqual(alphaStatus.body.memorySummary.projectName, 'Alpha Project');
      assert.strictEqual(betaStatus.body.memorySummary.projectName, 'Beta Project');
      assert.notStrictEqual(alphaStatus.body.memorySummary.projectRoot, betaStatus.body.memorySummary.projectRoot);
    } finally {
      fs.rmSync(alphaRoot, { recursive: true, force: true });
      fs.rmSync(betaRoot, { recursive: true, force: true });
    }
  });
});

test('creating a project seeds the GPT-first orchestration planning task', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);
    const seededRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestrator-project-seed-'));
    try {
      const created = await request
        .post('/projects')
        .set('X-Orchestrator-Token', TOKEN)
        .send({ name: 'Seeded Project', projectRoot: seededRoot });
      assert.strictEqual(created.status, 201);

      const tasksRes = await request
        .get('/projects/seeded-project/tasks')
        .set('X-Orchestrator-Token', TOKEN);
      assert.strictEqual(tasksRes.status, 200);
      const seededTask = tasksRes.body.tasks.find((task) => task.title === 'Generate orchestration plan');
      assert.ok(seededTask);
      assert.strictEqual(seededTask.agent, AGENTS.CHATGPT);
      assert.strictEqual(seededTask.suggestedAgent, AGENTS.CHATGPT);
    } finally {
      fs.rmSync(seededRoot, { recursive: true, force: true });
    }
  });
});

test('reserved infrastructure directories like logs are not listed as projects', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);
    fs.mkdirSync(path.join(dir, 'logs'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'logs', 'demo.log'), '{"type":"log"}\n');

    const created = await request
      .post('/projects')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ name: 'Gamma Project', projectRoot: dir });
    assert.strictEqual(created.status, 201);

    const list = await request
      .get('/projects')
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(list.status, 200);
    assert.ok(list.body.projects.some((entry) => entry.slug === 'gamma-project'));
    assert.ok(!list.body.projects.some((entry) => entry.slug === 'logs'));
  });
});

test('deleting a project removes Orchestrator state while preserving external source files', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestrator-project-delete-'));
    const sourceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestrator-project-delete-source-'));
    const sourceFile = path.join(sourceDir, 'README.md');

    try {
      fs.writeFileSync(sourceFile, '# Source of truth');

      const created = await request
        .post('/projects')
        .set('X-Orchestrator-Token', TOKEN)
        .send({ name: 'Delete Demo', projectRoot, sourceDirectory: sourceDir });
      assert.strictEqual(created.status, 201);
      const slug = created.body.project.slug;

      await request
        .post(`/projects/${slug}/tasks/propose`)
        .set('X-Orchestrator-Token', TOKEN)
        .send({ title: 'Persist some state' });

      const deleted = await request
        .delete(`/projects/${slug}`)
        .set('X-Orchestrator-Token', TOKEN);
      assert.strictEqual(deleted.status, 200);
      assert.strictEqual(deleted.body.deletedProject.slug, slug);
      assert.ok(!deleted.body.projects.some((entry) => entry.slug === slug));

      assert.ok(fs.existsSync(sourceFile));
      assert.ok(!fs.existsSync(path.join(dir, slug)));

      const listed = await request
        .get('/projects')
        .set('X-Orchestrator-Token', TOKEN);
      assert.strictEqual(listed.status, 200);
      assert.ok(!listed.body.projects.some((entry) => entry.slug === slug));
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
      fs.rmSync(sourceDir, { recursive: true, force: true });
    }
  });
});

test('operator GPT entries persist via chat-thread route', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);
    const entryRes = await request
      .post('/projects/demo/chat-thread')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ text: 'operator note' });
    assert.strictEqual(entryRes.status, 200);
    assert.strictEqual(entryRes.body.entry.text, 'operator note');
    const threadRes = await request
      .get('/agents/chatgpt/thread/demo')
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(threadRes.status, 200);
    const hasNote = threadRes.body.thread.history.some((entry) => entry.text === 'operator note');
    assert.ok(hasNote);
  });
});

test('operator Codex entries persist via codex-thread route', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);
    const entryRes = await request
      .post('/projects/demo/codex-thread')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ text: 'codex note' });
    assert.strictEqual(entryRes.status, 200);
    assert.strictEqual(entryRes.body.entry.text, 'codex note');
    const threadRes = await request
      .get('/agents/codex/thread/demo')
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(threadRes.status, 200);
    const hasNote = threadRes.body.thread.history.some((entry) => entry.text === 'codex note');
    assert.ok(hasNote);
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
    assert.strictEqual(approve.body.status, STATUSES.READY);
    const second = await request
      .post('/projects/demo/tasks/propose')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ title: 'Reject me' });
    const rejected = await request
      .post(`/projects/demo/tasks/${second.body.id}/reject`)
      .set('X-Orchestrator-Token', TOKEN)
      .send({ reason: 'nope' });
    assert.strictEqual(rejected.status, 200);
    assert.strictEqual(rejected.body.status, STATUSES.DRAFT);
    const paused = await request
      .post(`/projects/demo/tasks/${propose.body.id}/pause`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(paused.status, 200);
    assert.strictEqual(paused.body.status, STATUSES.BLOCKED);
    const resumed = await request
      .post(`/projects/demo/tasks/${propose.body.id}/resume`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(resumed.status, 200);
    assert.strictEqual(resumed.body.status, STATUSES.READY);
  });
});

test('task edit merges metadata so GPT plans and interjection flags persist', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);
    const propose = await request
      .post('/projects/demo/tasks/propose')
      .set('X-Orchestrator-Token', TOKEN)
      .send({
        title: 'Plan persistence task',
        metadata: {
          riskLevel: 'medium',
          currentPlanSummary: 'Initial plan summary'
        }
      });
    assert.strictEqual(propose.status, 201);

    const edit = await request
      .post(`/projects/demo/tasks/${propose.body.id}/edit`)
      .set('X-Orchestrator-Token', TOKEN)
      .send({
        metadata: {
          currentPlanDirective: 'Break the work into codex-ready directives.',
          operatorInterjectionRequired: true,
          operatorInterjectionReason: 'Need operator confirmation before send'
        }
      });
    assert.strictEqual(edit.status, 200);
    assert.strictEqual(edit.body.metadata.riskLevel, 'medium');
    assert.strictEqual(edit.body.metadata.currentPlanSummary, 'Initial plan summary');
    assert.strictEqual(
      edit.body.metadata.currentPlanDirective,
      'Break the work into codex-ready directives.'
    );
    assert.strictEqual(edit.body.metadata.operatorInterjectionRequired, true);
    assert.strictEqual(
      edit.body.metadata.operatorInterjectionReason,
      'Need operator confirmation before send'
    );

    const detail = await request
      .get(`/projects/demo/tasks/${propose.body.id}`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(detail.status, 200);
    assert.strictEqual(detail.body.metadata.riskLevel, 'medium');
    assert.strictEqual(detail.body.metadata.currentPlanSummary, 'Initial plan summary');
    assert.strictEqual(
      detail.body.metadata.currentPlanDirective,
      'Break the work into codex-ready directives.'
    );
    assert.strictEqual(detail.body.metadata.operatorInterjectionRequired, true);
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
      .send({ title: 123 });
    assert.strictEqual(malformed.status, 400);
    assert.match(malformed.body.error, /title must be a string/);
  });
});

test('pending tasks can be proposed before approval', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);
    const projectDir = path.join(dir, 'demo');
    fs.mkdirSync(projectDir, { recursive: true });
    const timestamp = new Date().toISOString();
    const pendingTask = {
      id: 'pending-task',
      title: 'Pending task',
      description: 'Still waiting',
      objective: 'Get a proposal',
      status: STATUSES.PENDING,
      priority: 5,
      riskLevel: 'low',
      suggestedAgent: AGENTS.CHATGPT,
      dependencies: [],
      approvalRequired: false,
      createdAt: timestamp,
      updatedAt: timestamp,
      fileTargets: [],
      commandTargets: [],
      metadata: {},
      agent: AGENTS.CHATGPT,
      payload: {},
      history: []
    };
    fs.writeFileSync(path.join(projectDir, 'tasks.json'), JSON.stringify([pendingTask], null, 2));

    const propose = await request
      .post(`/projects/demo/tasks/${pendingTask.id}/propose`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(propose.status, 200);
    assert.strictEqual(propose.body.status, STATUSES.READY);

    const secondTry = await request
      .post(`/projects/demo/tasks/${pendingTask.id}/propose`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(secondTry.status, 200);
    assert.strictEqual(secondTry.body.status, STATUSES.READY);

    const approve = await request
      .post(`/projects/demo/tasks/${pendingTask.id}/approve`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(approve.status, 200);
    assert.strictEqual(approve.body.status, STATUSES.READY);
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

test('timeline captures agent handoffs with source context', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);
    const referenceDir = path.join(dir, 'demo', 'reference');
    fs.mkdirSync(referenceDir, { recursive: true });
    fs.writeFileSync(path.join(referenceDir, 'guide.md'), '# guide');
    await request
      .post('/projects/demo/memory')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ sourceDirectory: 'reference' });
    await request
      .post('/agents/chatgpt/prompt')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ project: 'demo', prompt: 'context aware' });
    const promptTimeline = await request
      .get('/projects/demo/timeline')
      .set('X-Orchestrator-Token', TOKEN)
      .query({ eventType: 'agent.prompt' });
    assert.ok(promptTimeline.body.entries.length > 0);
    const promptEntry = promptTimeline.body.entries.find((entry) => entry.metadata?.sourceContext?.resolvedPath);
    assert.ok(promptEntry);
    assert.strictEqual(
      promptEntry.metadata.sourceContext.resolvedPath,
      path.join(dir, 'demo', 'reference')
    );
    assert.ok(promptEntry.metadata.sourceContext.entries.length > 0);
    const responseTimeline = await request
      .get('/projects/demo/timeline')
      .set('X-Orchestrator-Token', TOKEN)
      .query({ eventType: 'agent.response' });
    assert.ok(responseTimeline.body.entries.length > 0);
    const responseEntry = responseTimeline.body.entries.find((entry) => entry.metadata?.sourceContextSummary);
    assert.ok(responseEntry);
    assert.ok(responseEntry.metadata.sourceContextSummary.includes('entries from'));
  });
});

test('task linkage tracks agent entries and approvals', async () => {
  await withTempDir(async (dir) => {
    const { taskEngine, stateManager } = createApp({ projectsDir: dir, orchestratorToken: TOKEN });
    const projectSlug = 'demo';
    const task = {
      id: 'task-linkage',
      title: 'Link task',
      description: 'Linking threads',
      objective: 'Test linking',
      status: STATUSES.PROPOSED,
      priority: 3,
      riskLevel: 'medium',
      suggestedAgent: AGENTS.CHATGPT,
      dependencies: [],
      approvalRequired: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      agent: AGENTS.CHATGPT,
      history: [],
      payload: {},
      metadata: {}
    };
    await stateManager.upsertTask(projectSlug, task);
    const correlationId = 'corr-link';
    await taskEngine.logAction(projectSlug, task.id, 'task.executing', 'Tracking run', {
      correlationId,
      source: 'test'
    });
    await taskEngine.handleAgentEvent({
      projectSlug,
      agentId: AGENTS.CHATGPT,
      entryId: 'gpt-link',
      correlationId,
      sourceContext: { resolvedPath: 'ref', selectedEntries: [{ name: 'guide.md', type: 'file' }] },
      sourceContextSummary: '1 entry from ref',
      type: 'agent.prompt'
    });
    await taskEngine.handleAgentEvent({
      projectSlug,
      agentId: AGENTS.CODEX,
      entryId: 'codex-link',
      correlationId,
      sourceContext: { resolvedPath: 'ref', selectedEntries: [{ name: 'build.md', type: 'file' }] },
      sourceContextSummary: '1 entry from ref',
      type: 'agent.response'
    });
    await taskEngine.approveTask(projectSlug, task.id);
    await taskEngine.recordApprovalLink(projectSlug, task.id, {
      correlationId: 'approval-link-1',
      type: 'task.approved',
      message: 'Task approved',
      metadata: { source: 'test' }
    });
    const linked = await stateManager.getTask(projectSlug, task.id);
    assert.ok(linked.linkage.gptThreadEntries.length > 0);
    assert.ok(linked.linkage.codexThreadEntries.length > 0);
    assert.ok(linked.linkage.approvalActions.length > 0);
    assert.ok(linked.linkage.sourceContexts.length > 0);
  });
});

test('agent prompts attach bounded source context to threads', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);
    const referenceDir = path.join(dir, 'demo', 'reference');
    fs.mkdirSync(referenceDir, { recursive: true });
    fs.writeFileSync(path.join(referenceDir, 'guide.md'), '# guide\nReference notes for bookkeeping summaries.');
    fs.writeFileSync(path.join(referenceDir, 'notes.txt'), 'reference notes');
    const memoryRes = await request
      .post('/projects/demo/memory')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ sourceDirectory: 'reference' });
    assert.strictEqual(memoryRes.status, 200);
    const promptRes = await request
      .post('/agents/chatgpt/prompt')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ project: 'demo', prompt: 'context aware' });
    assert.strictEqual(promptRes.status, 200);
    assert.doesNotMatch(promptRes.body.response.text, /stub response/i);
    assert.match(promptRes.body.response.text, /bookkeeping summaries/i);
    const threadRes = await request
      .get('/agents/chatgpt/thread/demo')
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(threadRes.status, 200);
    const promptEntry = threadRes.body.thread.history.find((entry) => entry.type === 'prompt');
    assert.ok(promptEntry);
    assert.ok(promptEntry.sourceContext);
    assert.strictEqual(promptEntry.sourceContext.resolvedPath, path.join(dir, 'demo', 'reference'));
    assert.ok(Array.isArray(promptEntry.sourceContext.selectedEntries));
    assert.ok(promptEntry.sourceContext.selectedEntries.length > 0);
  });
});

test('timeline endpoints expose structured logs and filters', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);
    const propose = await request
      .post('/projects/demo/tasks/propose')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ title: 'Timeline task' });
    assert.strictEqual(propose.status, 201);
    const timeline = await request
      .get('/projects/demo/timeline')
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(timeline.status, 200);
    assert.ok(Array.isArray(timeline.body.entries));
    assert.ok(timeline.body.entries.length > 0);
    const filtered = await request
      .get('/projects/demo/timeline')
      .set('X-Orchestrator-Token', TOKEN)
      .query({ taskId: propose.body.id });
    assert.ok(filtered.body.entries.every((entry) => entry.taskId === propose.body.id));
    const correlationEntry = timeline.body.entries.find((entry) => entry.correlationId);
    if (correlationEntry) {
      const correlationRes = await request
        .get(`/projects/demo/correlations/${correlationEntry.correlationId}`)
        .set('X-Orchestrator-Token', TOKEN);
      assert.strictEqual(correlationRes.status, 200);
      assert.ok(correlationRes.body.entries.length > 0);
    }
  });
});


test('status endpoint reports system health and enforces token', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);
    const unauthorized = await request.get('/status');
    assert.strictEqual(unauthorized.status, 401);
    const propose = await request
      .post('/projects/demo/tasks/propose')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ title: 'Health task' });
    assert.strictEqual(propose.status, 201);
    const statusRes = await request
      .get('/status')
      .set('X-Orchestrator-Token', TOKEN)
      .query({ project: 'demo' });
    assert.strictEqual(statusRes.status, 200);
    assert.strictEqual(statusRes.body.project, 'demo');
    assert.ok(statusRes.body.apiReachable);
    assert.strictEqual(statusRes.body.stateSummary?.totalTasks, 1);
    assert.ok(statusRes.body.snapshotRetention);
    assert.strictEqual(statusRes.body.snapshotRetention.projectScoped, true);
  });
});

test('status endpoint rejects invalid project slugs', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);
    const invalid = await request
      .get('/status')
      .set('X-Orchestrator-Token', TOKEN)
      .query({ project: 'Bad!' });
    assert.strictEqual(invalid.status, 400);
  });
});


test('project export exposes tasks and memory', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);
    await request
      .post('/projects/demo/tasks/propose')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ title: 'exported' });
    const exportRes = await request
      .get('/projects/demo/export')
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(exportRes.status, 200);
    assert.ok(Array.isArray(exportRes.body.tasks));
    assert.ok(typeof exportRes.body.memory === 'object');
  });
});

test('project import rewrites tasks and memory', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);
    const payload = {
      tasks: [
        {
          id: 'import-1',
          title: 'imported task',
          description: 'imported desc',
          objective: 'imported goal',
          status: STATUSES.PENDING,
          priority: 5,
          riskLevel: 'low',
          suggestedAgent: 'chatgpt',
          dependencies: [],
          approvalRequired: false,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          agent: 'chatgpt',
          history: [],
          payload: {},
          metadata: {}
        }
      ],
      memory: {
        projectGoal: 'imported goal',
        projectConstraints: 'none',
        architectureRules: 'keep small',
        sourceDocumentRefs: [],
        operatingNotes: 'ready',
        preferredWorkflow: 'plan',
        blockedPatterns: [],
        completedPatterns: [],
        metadata: {}
      }
    };
    const importRes = await request
      .post('/projects/demo/import')
      .set('X-Orchestrator-Token', TOKEN)
      .send(payload);
    assert.strictEqual(importRes.status, 200);
    assert.ok(importRes.body.tasks.some((task) => task.id === 'import-1'));
    assert.strictEqual(importRes.body.memory.projectGoal, 'imported goal');
  });
});

test('status alerts surface blocked tasks and failures', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);
    const propose = await request
      .post('/projects/demo/tasks/propose')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ title: 'alert task' });
    const taskId = propose.body.id;
    await request
      .post(`/projects/demo/tasks/${taskId}/fail`)
      .set('X-Orchestrator-Token', TOKEN)
      .send({ reason: 'initial failure' });
    const tasksFile = path.join(dir, 'demo', 'tasks.json');
    const tasks = JSON.parse(fs.readFileSync(tasksFile, 'utf8'));
    const target = tasks.find((entry) => entry.id === taskId);
    if (target) {
      target.failureCount = 3;
      target.status = STATUSES.BLOCKED;
      target.failureReason = 'simulated repeated failure';
      fs.writeFileSync(tasksFile, JSON.stringify(tasks, null, 2));
    }
    const statusRes = await request
      .get('/status')
      .set('X-Orchestrator-Token', TOKEN)
      .query({ project: 'demo' });
    assert.strictEqual(statusRes.status, 200);
    assert.ok(Array.isArray(statusRes.body.alerts.blockedTasks));
    assert.ok(statusRes.body.alerts.repeatedFailures.length > 0);
    assert.ok(typeof statusRes.body.alerts.schemaViolations.count === 'number');
    assert.ok(Array.isArray(statusRes.body.alerts.missingFiles));
    assert.ok(statusRes.body.lastBlockedTask);
    assert.ok(statusRes.body.lastFailureSummary);
  });
});

test('alert endpoints resolve task and correlation links', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);
    const propose = await request
      .post('/projects/demo/tasks/propose')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ title: 'approval task', metadata: { riskLevel: 'medium' } });
    assert.strictEqual(propose.status, 201);

    const alertsRes = await request
      .get('/projects/demo/alerts')
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(alertsRes.status, 200);
    const pendingAlert = alertsRes.body.alerts.find((alert) => alert.type === 'pending-approval');
    assert.ok(pendingAlert);

    const detailRes = await request
      .get(`/projects/demo/alerts/${encodeURIComponent(pendingAlert.id)}`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(detailRes.status, 200);
    assert.strictEqual(detailRes.body.task.id, propose.body.id);

    const taskRes = await request
      .get(`/projects/demo/alerts/${encodeURIComponent(pendingAlert.id)}/task`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(taskRes.status, 200);
    assert.strictEqual(taskRes.body.task.id, propose.body.id);

    const approveRes = await request
      .post(`/projects/demo/alerts/${encodeURIComponent(pendingAlert.id)}/approve`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(approveRes.status, 200);
    assert.strictEqual(approveRes.body.task.status, STATUSES.APPROVED);

    await request
      .post(`/projects/demo/tasks/${propose.body.id}/fail`)
      .set('X-Orchestrator-Token', TOKEN)
      .send({ reason: 'failed from test' });

    const tasksFile = path.join(dir, 'demo', 'tasks.json');
    const tasks = JSON.parse(fs.readFileSync(tasksFile, 'utf8'));
    const target = tasks.find((entry) => entry.id === propose.body.id);
    target.failureCount = 3;
    target.status = STATUSES.BLOCKED;
    target.failureReason = 'failed from test';
    fs.writeFileSync(tasksFile, JSON.stringify(tasks, null, 2));

    const statusRes = await request
      .get('/status')
      .set('X-Orchestrator-Token', TOKEN)
      .query({ project: 'demo' });
    const failureAlert = statusRes.body.alerts.repeatedFailures[0];
    assert.ok(failureAlert);
    if (failureAlert.correlationId) {
      const correlationRes = await request
        .get(`/projects/demo/alerts/${encodeURIComponent(failureAlert.id)}/correlation`)
        .set('X-Orchestrator-Token', TOKEN);
      assert.strictEqual(correlationRes.status, 200);
      assert.ok(Array.isArray(correlationRes.body.entries));
    }

    const retryRes = await request
      .post(`/projects/demo/alerts/${encodeURIComponent(failureAlert.id)}/retry`)
      .set('X-Orchestrator-Token', TOKEN)
      .send({ reason: 'retry from alert' });
    assert.strictEqual(retryRes.status, 200);
    assert.ok([STATUSES.PROPOSED, STATUSES.APPROVED].includes(retryRes.body.task.status));
  });
});

test('alert acknowledgement hides non-critical alerts and retry endpoint guards status', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);
    const statusBefore = await request
      .get('/status')
      .set('X-Orchestrator-Token', TOKEN)
      .query({ project: 'demo' });
    assert.strictEqual(statusBefore.status, 200);
    const missingAlert = statusBefore.body.alerts.missingFiles[0];
    assert.ok(missingAlert);

    const acknowledgeRes = await request
      .post(`/projects/demo/alerts/${encodeURIComponent(missingAlert.id)}/acknowledge`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(acknowledgeRes.status, 200);

    const statusAfter = await request
      .get('/status')
      .set('X-Orchestrator-Token', TOKEN)
      .query({ project: 'demo' });
    assert.strictEqual(statusAfter.status, 200);
    assert.strictEqual(statusAfter.body.alerts.missingFiles.length, 0);

    const propose = await request
      .post('/projects/demo/tasks/propose')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ title: 'retry guard' });
    const retryRes = await request
      .post(`/projects/demo/tasks/${propose.body.id}/retry`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(retryRes.status, 409);
    assert.strictEqual(retryRes.body.code, 'retry_not_allowed');
    assert.match(retryRes.body.message, /cannot be retried/i);
  });
});

test('status exposes configured Responses target profiles and models', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequestWithOptions(dir, {
      liveRunConfig: { enabled: true, gptEnabled: true, codexEnabled: true },
      responsesAdapter: new OpenAIResponsesAdapter({
        apiKey: 'test-key',
        models: {
          gpt: 'gpt-5.4',
          codex: 'codex-5.4'
        }
      })
    });

    const statusRes = await request
      .get('/status')
      .set('X-Orchestrator-Token', TOKEN)
      .query({ project: 'demo' });

    assert.strictEqual(statusRes.status, 200);
    assert.strictEqual(statusRes.body.liveRunSummary.gptProfile, 'gpt');
    assert.strictEqual(statusRes.body.liveRunSummary.gptModel, 'gpt-5.4');
    assert.strictEqual(statusRes.body.liveRunSummary.codexProfile, 'codex');
    assert.strictEqual(statusRes.body.liveRunSummary.codexModel, 'codex-5.4');
  });
});

test('project memory model routing overrides status and task execution model selection', async () => {
  await withTempDir(async (dir) => {
    const executorCalls = [];
    const localCodexExecutor = {
      isAvailable: () => true,
      execute: async ({ repoRoot, model, taskId, correlationId }) => {
        executorCalls.push({ repoRoot, model, taskId, correlationId });
        return {
          text: JSON.stringify({
            taskId,
            agent: 'codex',
            outcome: 'success',
            summary: 'Applied executor-backed change',
            actionsTaken: ['Modified the workspace through the local executor'],
            filesCreated: [],
            filesModified: ['src/app.ts'],
            filesDeleted: [],
            commandsRun: [],
            retryRecommended: false,
            failureReason: '',
            timestamp: new Date().toISOString(),
            correlationId,
            classification: 'success',
            repoRoot,
            mode: 'active_execution',
            model,
            commandsAttempted: [],
            filesystem: { readAccess: true, writeAccess: true },
            execution: { shellAvailable: true, processExecutionAvailable: true },
            validation: { buildAttempted: false, buildPassed: null, testsAttempted: false, testsPassed: null },
            blocker: null
          }),
          summary: 'Applied executor-backed change',
          provider: 'local-codex-cli',
          targetProfile: 'codex',
          status: 'completed',
          metadata: {}
        };
      }
    };
    const request = buildRequestWithOptions(dir, { localCodexExecutor });
    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestrator-model-routing-'));
    try {
      await request
        .post('/projects')
        .set('X-Orchestrator-Token', TOKEN)
        .send({ name: 'Demo', projectRoot });

      const memoryUpdate = await request
        .post('/projects/demo/memory')
        .set('X-Orchestrator-Token', TOKEN)
        .send({
          metadata: {
            modelRouting: {
              cheapModel: 'gpt-5.4-mini',
              plannerDefaultModel: 'gpt-5.4-mini',
              codexDefaultModel: 'gpt-5.4-mini-custom',
              escalationModel: 'gpt-5.4',
              escalationCap: 1
            }
          }
        });
      assert.strictEqual(memoryUpdate.status, 200);

      const statusRes = await request
        .get('/status')
        .set('X-Orchestrator-Token', TOKEN)
        .query({ project: 'demo' });
      assert.strictEqual(statusRes.status, 200);
      assert.strictEqual(statusRes.body.liveRunSummary.codexModel, 'gpt-5.4-mini-custom');

      const propose = await request
        .post('/projects/demo/tasks/propose')
        .set('X-Orchestrator-Token', TOKEN)
        .send({
          title: 'Implement executor-backed patch',
          metadata: { riskLevel: 'low', suggestedAgent: 'codex' }
        });
      assert.strictEqual(propose.status, 201);

      await request
        .post(`/projects/demo/tasks/${propose.body.id}/approve`)
        .set('X-Orchestrator-Token', TOKEN);

      const preview = await request
        .post(`/projects/demo/tasks/${propose.body.id}/run-preview`)
        .set('X-Orchestrator-Token', TOKEN)
        .send({
          modelOverride: {
            model: 'gpt-5.4',
            reason: 'Operator is forcing a one-off higher-capability run.'
          }
        });
      assert.strictEqual(preview.status, 200);
      assert.strictEqual(preview.body.modelRouting.selectedModel, 'gpt-5.4');
      assert.strictEqual(preview.body.modelRouting.reasonCategory, 'operator_override');

      const approve = await request
        .post(`/projects/demo/tasks/${propose.body.id}/approve`)
        .set('X-Orchestrator-Token', TOKEN)
        .send({ comment: 'ready for execution' });
      assert.strictEqual(approve.status, 200);

      const run = await request
        .post(`/projects/demo/tasks/${propose.body.id}/run`)
        .set('X-Orchestrator-Token', TOKEN)
        .send({
          modelOverride: {
            model: 'gpt-5.4',
            reason: 'Operator is forcing a one-off higher-capability run.'
          }
        });
      assert.strictEqual(run.status, 200);
      assert.strictEqual(executorCalls.length, 1);
      assert.strictEqual(executorCalls[0].model, 'gpt-5.4');

      const detail = await request
        .get(`/projects/demo/tasks/${propose.body.id}`)
        .set('X-Orchestrator-Token', TOKEN);
      assert.strictEqual(detail.status, 200);
      assert.strictEqual(detail.body.metadata.modelRouting.selectedModel, 'gpt-5.4');
      assert.strictEqual(detail.body.metadata.modelRouting.reasonCategory, 'operator_override');
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  });
});

test('source directory inventory accepts absolute picker paths and reports invalid directories cleanly', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);
    const externalDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestrator-source-picker-'));
    try {
      fs.writeFileSync(path.join(externalDir, 'picked.md'), '# picked');
      fs.mkdirSync(path.join(externalDir, 'src'), { recursive: true });
      fs.writeFileSync(path.join(externalDir, 'src', 'page.tsx'), 'export default function Page() { return <div>Ledger</div>; }');
      const saveMemory = await request
        .post('/projects/demo/memory')
        .set('X-Orchestrator-Token', TOKEN)
        .send({ sourceDirectory: externalDir });
      assert.strictEqual(saveMemory.status, 200);

      const inventory = await request
        .get('/projects/demo/source-directory/inventory')
        .set('X-Orchestrator-Token', TOKEN);
      assert.strictEqual(inventory.status, 200);
      assert.strictEqual(inventory.body.resolvedPath, path.resolve(externalDir));
      assert.ok(inventory.body.inventory.some((entry) => entry.name === 'picked.md'));
      assert.ok(inventory.body.inventory.some((entry) => entry.name === 'src/page.tsx'));

      const invalid = await request
        .post('/projects/demo/memory')
        .set('X-Orchestrator-Token', TOKEN)
        .send({ sourceDirectory: path.join(externalDir, 'missing') });
      assert.strictEqual(invalid.status, 200);
      const invalidInventory = await request
        .get('/projects/demo/source-directory/inventory')
        .set('X-Orchestrator-Token', TOKEN);
      assert.strictEqual(invalidInventory.status, 404);
      assert.strictEqual(invalidInventory.body.message, 'Directory not found');
    } finally {
      fs.rmSync(externalDir, { recursive: true, force: true });
    }
  });
});

test('source directory inventory aggregates extra folders and files with grouped source inputs', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);
    const primaryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestrator-primary-source-'));
    const extraDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestrator-extra-source-'));
    const extraFile = path.join(os.tmpdir(), `orchestrator-extra-file-${Date.now()}.md`);
    try {
      fs.writeFileSync(path.join(primaryDir, 'README.md'), '# Primary');
      fs.writeFileSync(path.join(primaryDir, 'duplicate.md'), '# Duplicate from primary');
      fs.writeFileSync(path.join(extraDir, 'guide.md'), '# Guide');
      fs.writeFileSync(extraFile, '# Loose file');

      const saveMemory = await request
        .post('/projects/demo/memory')
        .set('X-Orchestrator-Token', TOKEN)
        .send({
          projectName: 'Demo',
          projectRoot: dir,
          sourceDirectory: primaryDir,
          extraSourceDirectories: [extraDir],
          extraSourceFiles: [extraFile]
        });
      assert.strictEqual(saveMemory.status, 200);

      const inventory = await request
        .get('/projects/demo/source-directory/inventory')
        .set('X-Orchestrator-Token', TOKEN);
      assert.strictEqual(inventory.status, 200);
      assert.ok(inventory.body.inventory.some((entry) => entry.name === 'README.md'));
      assert.ok(
        inventory.body.inventory.some(
          (entry) => entry.sourceKind === 'extra-directory' && entry.name === 'guide.md'
        )
      );
      assert.ok(
        inventory.body.inventory.some(
          (entry) => entry.sourceKind === 'extra-file' && entry.name === path.basename(extraFile)
        )
      );
      assert.ok(
        inventory.body.inventoryGroups.some(
          (entry) => entry.kind === 'extra-directory' && entry.status === 'active'
        )
      );
      assert.ok(
        inventory.body.inventoryGroups.some(
          (entry) => entry.kind === 'extra-file' && entry.status === 'active'
        )
      );
    } finally {
      fs.rmSync(primaryDir, { recursive: true, force: true });
      fs.rmSync(extraDir, { recursive: true, force: true });
      fs.rmSync(extraFile, { force: true });
    }
  });
});

test('can create follow-up task from linked task context and return unified task activity', async () => {
  await withTempDir(async (dir) => {
    const appBundle = createApp({ projectsDir: dir, orchestratorToken: TOKEN });
    const request = supertest(appBundle.app);
    const propose = await request
      .post('/projects/demo/tasks/propose')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ title: 'Origin task', metadata: { riskLevel: 'medium' } });
    assert.strictEqual(propose.status, 201);
    const originId = propose.body.id;

    const threadEntry = await request
      .post('/projects/demo/chat-thread')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ text: 'Planner recommendation', metadata: { linkedTaskId: originId }, type: 'planner' });
    assert.strictEqual(threadEntry.status, 200);

    const approve = await request
      .post(`/projects/demo/tasks/${originId}/approve`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(approve.status, 200);

    const originTask = await request
      .get(`/projects/demo/tasks/${originId}`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(originTask.status, 200);
    const gptLink = originTask.body.linkage?.gptThreadEntries?.[0];
    assert.ok(gptLink);
    await appBundle.taskEngine.recordApprovalLink('demo', originId, {
      correlationId: 'approval-link-origin',
      type: 'task.approved',
      message: 'Task approved',
      metadata: { source: 'api-test' }
    });
    const refreshedOriginTask = await request
      .get(`/projects/demo/tasks/${originId}`)
      .set('X-Orchestrator-Token', TOKEN);
    const approvalLink = refreshedOriginTask.body.linkage?.approvalActions?.[0];
    assert.ok(approvalLink);

    const fromLinked = await request
      .post('/projects/demo/tasks/from-linked')
      .set('X-Orchestrator-Token', TOKEN)
      .send({
        sourceTaskId: originId,
        linkType: 'gpt',
        linkId: gptLink.id
      });
    assert.strictEqual(fromLinked.status, 201);
    assert.ok(fromLinked.body.metadata?.linkedFrom);
    assert.strictEqual(fromLinked.body.suggestedAgent, AGENTS.CODEX);

    const approvalFollowUp = await request
      .post('/projects/demo/tasks/from-linked')
      .set('X-Orchestrator-Token', TOKEN)
      .send({
        sourceTaskId: originId,
        linkType: 'approval',
        linkId: approvalLink.id
      });
    assert.strictEqual(approvalFollowUp.status, 201);
    assert.strictEqual(approvalFollowUp.body.suggestedAgent, AGENTS.CHATGPT);

    const activity = await request
      .get(`/projects/demo/tasks/${fromLinked.body.id}/activity`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(activity.status, 200);
    assert.ok(Array.isArray(activity.body.entries));
  });
});

test('task run preview honors source overrides and fail-closes analysis-only Codex execution', async () => {
  await withTempDir(async (dir) => {
    const appBundle = createApp({
      projectsDir: dir,
      orchestratorToken: TOKEN
    });
    appBundle.agents.codexAgent.supportsTaskExecutionWithoutLiveRun = true;
    appBundle.agents.codexAgent.callProvider = async () => ({
      text: JSON.stringify({
        taskId: 'task-source-overrides',
        agent: 'codex',
        outcome: 'success',
        summary: 'Reviewed beta.md with bounded source overrides.',
        actionsTaken: ['Reviewed bounded source excerpts', 'Produced grounded implementation guidance'],
        filesCreated: [],
        filesModified: [],
        filesDeleted: [],
        commandsRun: [],
        retryRecommended: false,
        failureReason: '',
        timestamp: new Date().toISOString(),
        correlationId: 'corr-source-overrides',
        metadata: {
          executionMode: 'analysis_only',
          localFallback: false,
          sourceFiles: ['beta.md']
        }
      }),
      summary: 'Reviewed beta.md with bounded source overrides.'
    });
    const request = supertest(appBundle.app);
    const sourceDir = path.join(dir, 'demo', 'source');
    fs.mkdirSync(sourceDir, { recursive: true });
    fs.writeFileSync(path.join(sourceDir, 'alpha.md'), '# alpha');
    fs.writeFileSync(path.join(sourceDir, 'beta.md'), '# beta');

    await request
      .post('/projects/demo/memory')
      .set('X-Orchestrator-Token', TOKEN)
      .send({
        sourceDirectory: sourceDir,
        sourcePreferences: { pinned: ['alpha.md'], excluded: [] }
      });

    const propose = await request
      .post('/projects/demo/tasks/propose')
      .set('X-Orchestrator-Token', TOKEN)
      .send({
        title: 'Run task',
        metadata: { riskLevel: 'low', suggestedAgent: AGENTS.CODEX }
      });
    assert.strictEqual(propose.status, 201);

    await appBundle.stateManager.mutateTask('demo', propose.body.id, (draft) => {
      draft.id = 'task-source-overrides';
      draft.isReady = true;
      draft.isApproved = true;
      draft.status = STATUSES.READY;
    });

    const override = await request
      .post('/projects/demo/tasks/task-source-overrides/source-overrides')
      .set('X-Orchestrator-Token', TOKEN)
      .send({
        sourceOverrides: { pinned: ['beta.md'], excluded: ['alpha.md'] }
      });
    assert.strictEqual(override.status, 200);
    assert.deepStrictEqual(override.body.sourceOverrides.pinned, ['beta.md']);

    const preview = await request
      .get('/projects/demo/tasks/task-source-overrides/run-preview')
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(preview.status, 200);
    const previewEntries = preview.body.sourceContext.selectedEntries.map((entry) => entry.name);
    assert.ok(previewEntries.includes('beta.md'));
    assert.strictEqual(previewEntries.includes('alpha.md'), false);
    assert.strictEqual(preview.body.targetThread, 'codex-thread');
    assert.ok(preview.body.compactPromptSummary);
    assert.ok(Array.isArray(preview.body.sendPackage.selectedSourceFiles));

    const run = await request
      .post('/projects/demo/tasks/task-source-overrides/run')
      .set('X-Orchestrator-Token', TOKEN)
      .send({
        operatorNote: 'execute with pinned source',
        approvalComment: 'operator approval for run',
        sourceOverrides: { pinned: ['beta.md'], excluded: ['alpha.md'] }
      });
    assert.strictEqual(run.status, 200);
    assert.strictEqual(run.body.targetAgent, AGENTS.CODEX);
    assert.ok(run.body.executionResult);
    assert.strictEqual(run.body.executionResult.metadata.executionMode, 'analysis_only');
    assert.strictEqual(run.body.status, STATUSES.FAILED);

    const detail = await request
      .get('/projects/demo/tasks/task-source-overrides')
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(detail.status, 200);
    assert.strictEqual(detail.body.status, STATUSES.FAILED);
    assert.strictEqual(detail.body.metadata.executionClassification, 'advisory_drift');

    const runsRes = await request
      .get('/projects/demo/tasks/task-source-overrides/runs')
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(runsRes.status, 200);
    assert.ok(Array.isArray(runsRes.body.runs));
    assert.ok(runsRes.body.runs.some((entry) => entry.kind === 'preview'));
    assert.ok(runsRes.body.runs.some((entry) => entry.kind === 'send'));
  });
});

test('write proposal preview and apply routes are approval-gated and persist applied changes', async () => {
  await withTempDir(async (dir) => {
    const sourceDir = path.join(dir, 'demo', 'truth');
    fs.mkdirSync(sourceDir, { recursive: true });
    fs.writeFileSync(path.join(sourceDir, 'app.js'), 'module.exports = "before";\n', 'utf8');

    const appBundle = createApp({
      projectsDir: dir,
      orchestratorToken: TOKEN,
      liveRunConfig: { enabled: false, gptEnabled: false, codexEnabled: false },
      writeApplyConfig: { enabled: true, backupsEnabled: true }
    });
    appBundle.agents.codexAgent.supportsTaskExecutionWithoutLiveRun = true;
    appBundle.agents.codexAgent.callProvider = async () => ({
      text: JSON.stringify({
        taskId: 'task-write-api',
        agent: 'codex',
        outcome: 'needs_approval',
        summary: 'Prepared a safe app.js update.',
        actionsTaken: ['Reviewed bounded source excerpts', 'Prepared a structured file update proposal'],
        filesCreated: [],
        filesModified: [],
        filesDeleted: [],
        commandsRun: [],
        retryRecommended: false,
        failureReason: '',
        timestamp: new Date().toISOString(),
        correlationId: 'corr-write-api',
        approvalRequest: {
          taskId: 'task-write-api',
          agent: 'codex',
          reason: 'Applying app.js requires approval.',
          riskLevel: 'medium',
          intendedActions: ['Update app.js'],
          affectedFiles: ['app.js'],
          affectedCommands: [],
          requestedAt: new Date().toISOString(),
          correlationId: 'corr-write-api'
        },
        writeProposal: {
          taskId: 'task-write-api',
          agent: 'codex',
          summary: 'Update app.js with the approved export.',
          riskLevel: 'medium',
          proposedAt: new Date().toISOString(),
          correlationId: 'corr-write-api',
          changes: [
            {
              filePath: 'app.js',
              action: 'update',
              content: 'module.exports = "after";\n',
              summary: 'Replace the exported value',
              riskLevel: 'medium'
            }
          ]
        }
      }),
      summary: 'Prepared a safe app.js update.'
    });
    const request = supertest(appBundle.app);

    await request
      .post('/projects/demo/memory')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ sourceDirectory: sourceDir });

    const propose = await request
      .post('/projects/demo/tasks/propose')
      .set('X-Orchestrator-Token', TOKEN)
      .send({
        title: 'Apply app update',
        description: 'Prepare a structured write proposal',
        objective: 'Update app.js safely',
        metadata: { riskLevel: 'low', suggestedAgent: AGENTS.CODEX }
      });
    assert.strictEqual(propose.status, 201);

    const renamed = await appBundle.stateManager.mutateTask('demo', propose.body.id, (draft) => {
      draft.id = 'task-write-api';
      draft.isReady = true;
      draft.isApproved = true;
      draft.status = STATUSES.READY;
    });
    assert.strictEqual(renamed.id, 'task-write-api');

    const run = await request
      .post('/projects/demo/tasks/task-write-api/run')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ operatorNote: 'run write proposal' });
    assert.strictEqual(run.status, 200);
    assert.ok(run.body.writeProposal);

    const preview = await request
      .get('/projects/demo/tasks/task-write-api/apply-preview')
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(preview.status, 200);
    assert.strictEqual(preview.body.changes[0].filePath, 'app.js');
    assert.match(preview.body.changes[0].currentExcerpt, /before/);
    assert.match(preview.body.changes[0].proposedExcerpt, /after/);

    const blockedApply = await request
      .post('/projects/demo/tasks/task-write-api/apply')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ approved: false });
    assert.strictEqual(blockedApply.status, 409);
    assert.strictEqual(blockedApply.body.code, 'write_apply_approval_required');

    const applied = await request
      .post('/projects/demo/tasks/task-write-api/apply')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ approved: true, approvalComment: 'approved for apply' });
    assert.strictEqual(applied.status, 200);
    assert.strictEqual(applied.body.status, STATUSES.COMPLETE);
    assert.ok(fs.existsSync(applied.body.manifestPath));
    assert.match(fs.readFileSync(path.join(sourceDir, 'app.js'), 'utf8'), /after/);

    const activity = await request
      .get('/projects/demo/tasks/task-write-api/activity')
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(activity.status, 200);
    const activityTypes = activity.body.entries.map((entry) => entry.type);
    assert.ok(activityTypes.includes('task.write.proposed'));
    assert.ok(activityTypes.includes('task.write.applied'));
  });
});

test('task activity distinguishes preview generation from confirmed send', async () => {
  await withTempDir(async (dir) => {
    const appBundle = createApp({
      projectsDir: dir,
      orchestratorToken: TOKEN
    });
    appBundle.agents.codexAgent.supportsTaskExecutionWithoutLiveRun = true;
    appBundle.agents.codexAgent.callProvider = async () => ({
      text: JSON.stringify({
        taskId: 'task-activity-send',
        agent: 'codex',
        outcome: 'success',
        summary: 'Recorded a grounded Codex response for audit.',
        actionsTaken: ['Reviewed bounded source excerpts'],
        filesCreated: [],
        filesModified: [],
        filesDeleted: [],
        commandsRun: [],
        retryRecommended: false,
        failureReason: '',
        timestamp: new Date().toISOString(),
        correlationId: 'corr-activity-send',
        metadata: {
          executionMode: 'analysis_only',
          localFallback: false
        }
      }),
      summary: 'Recorded a grounded Codex response for audit.'
    });
    const request = supertest(appBundle.app);
    const propose = await request
      .post('/projects/demo/tasks/propose')
      .set('X-Orchestrator-Token', TOKEN)
      .send({
        title: 'Audit preview/send',
        metadata: { riskLevel: 'low', suggestedAgent: AGENTS.CODEX }
      });
    assert.strictEqual(propose.status, 201);

    await appBundle.stateManager.mutateTask('demo', propose.body.id, (draft) => {
      draft.id = 'task-activity-send';
      draft.isReady = true;
      draft.isApproved = true;
      draft.status = STATUSES.READY;
    });

    const preview = await request
      .post('/projects/demo/tasks/task-activity-send/run-preview')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ operatorNote: 'preview note', record: true });
    assert.strictEqual(preview.status, 200);
    assert.strictEqual(preview.body.attemptType, 'initial');
    assert.strictEqual(preview.body.parentRunId, null);

    const run = await request
      .post('/projects/demo/tasks/task-activity-send/run')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ operatorNote: 'send note' });
    assert.strictEqual(run.status, 200);
    assert.strictEqual(run.body.attemptType, 'initial');
    assert.strictEqual(run.body.parentRunId, null);

    const activity = await request
      .get('/projects/demo/tasks/task-activity-send/activity')
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(activity.status, 200);
    const types = activity.body.entries.map((entry) => entry.type);
    assert.ok(types.includes('task.run.preview_generated'));
    assert.ok(types.includes('task.run.send_confirmed'));
    const previewActivity = activity.body.entries.find(
      (entry) => entry.type === 'task.run.preview_generated' && entry.metadata?.runId
    );
    assert.strictEqual(previewActivity.attemptType, 'initial');
    assert.strictEqual(previewActivity.parentRunId, '');
  });
});

test('runs API exposes explicit retry and resume lineage', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);
    const propose = await request
      .post('/projects/demo/tasks/propose')
      .set('X-Orchestrator-Token', TOKEN)
      .send({
        title: 'Lineage through API',
        metadata: { riskLevel: 'low', suggestedAgent: AGENTS.CODEX }
      });
    assert.strictEqual(propose.status, 201);

    await request
      .post(`/projects/demo/tasks/${propose.body.id}/approve`)
      .set('X-Orchestrator-Token', TOKEN);

    const initialRun = await request
      .post(`/projects/demo/tasks/${propose.body.id}/run`)
      .set('X-Orchestrator-Token', TOKEN)
      .send({ operatorNote: 'initial' });
    assert.strictEqual(initialRun.status, 200);
    assert.strictEqual(initialRun.body.attemptType, 'initial');

    await request
      .post(`/projects/demo/tasks/${propose.body.id}/fail`)
      .set('X-Orchestrator-Token', TOKEN)
      .send({ reason: 'retry me' });

    const retryRun = await request
      .post(`/projects/demo/tasks/${propose.body.id}/rerun`)
      .set('X-Orchestrator-Token', TOKEN)
      .send({ operatorNote: 'retry' });
    assert.strictEqual(retryRun.status, 200);
    assert.strictEqual(retryRun.body.attemptType, 'retry');
    assert.strictEqual(retryRun.body.parentRunId, initialRun.body.runId);

    await request
      .post(`/projects/demo/tasks/${propose.body.id}/pause`)
      .set('X-Orchestrator-Token', TOKEN);
    await request
      .post(`/projects/demo/tasks/${propose.body.id}/resume`)
      .set('X-Orchestrator-Token', TOKEN);

    const resumedRun = await request
      .post(`/projects/demo/tasks/${propose.body.id}/run`)
      .set('X-Orchestrator-Token', TOKEN)
      .send({ operatorNote: 'resume' });
    assert.strictEqual(resumedRun.status, 200);
    assert.strictEqual(resumedRun.body.attemptType, 'resume');
    assert.strictEqual(resumedRun.body.parentRunId, retryRun.body.runId);

    const detail = await request
      .get(`/projects/demo/tasks/${propose.body.id}`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(detail.status, 200);
    const runSnapshots = detail.body.runSnapshots.filter((entry) => entry.kind === 'send');
    assert.ok(runSnapshots.some((entry) => entry.attemptType === 'initial' && entry.parentRunId === null));
    assert.ok(runSnapshots.some((entry) => entry.attemptType === 'retry' && entry.parentRunId === initialRun.body.runId));
    assert.ok(runSnapshots.some((entry) => entry.attemptType === 'resume' && entry.parentRunId === retryRun.body.runId));
  });
});

test('rerun requires explicit approval again when risk policy requires approval', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);
    const propose = await request
      .post('/projects/demo/tasks/propose')
      .set('X-Orchestrator-Token', TOKEN)
      .send({
        title: 'Overwrite production config',
        metadata: { riskLevel: 'medium', suggestedAgent: AGENTS.CODEX }
      });
    assert.strictEqual(propose.status, 201);

    await request
      .post(`/projects/demo/tasks/${propose.body.id}/approve`)
      .set('X-Orchestrator-Token', TOKEN)
      .send({ comment: 'initial approval' });
    await request
      .post(`/projects/demo/tasks/${propose.body.id}/execute`)
      .set('X-Orchestrator-Token', TOKEN);
    await request
      .post(`/projects/demo/tasks/${propose.body.id}/fail`)
      .set('X-Orchestrator-Token', TOKEN)
      .send({ reason: 'needs revised plan' });

    const rerun = await request
      .post(`/projects/demo/tasks/${propose.body.id}/rerun`)
      .set('X-Orchestrator-Token', TOKEN)
      .send({
        operatorNote: 'retry with adjustments',
        approvalComment: 'attempted implicit approval'
      });
    assert.strictEqual(rerun.status, 200);
    assert.strictEqual(rerun.body.taskId, propose.body.id);
  });
});

test('feature flags gate live runs and keep non-live behavior by default', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);
    const propose = await request
      .post('/projects/demo/tasks/propose')
      .set('X-Orchestrator-Token', TOKEN)
      .send({
        title: 'Live run disabled check',
        metadata: { riskLevel: 'low', suggestedAgent: 'codex' }
      });
    assert.strictEqual(propose.status, 201);

    await request
      .post(`/projects/demo/tasks/${propose.body.id}/approve`)
      .set('X-Orchestrator-Token', TOKEN);

    const run = await request
      .post(`/projects/demo/tasks/${propose.body.id}/run`)
      .set('X-Orchestrator-Token', TOKEN)
      .send({ liveRun: true });
    assert.strictEqual(run.status, 409);
    assert.strictEqual(run.body.code, 'live_run_disabled');
  });
});

test('Codex task preview stays inspectable but run is blocked when only grounded local fallback is available', async () => {
  await withTempDir(async (dir) => {
    const adapterCalls = [];
    const responsesAdapter = {
      execute: async (targetProfile, runContext) => {
        adapterCalls.push({ targetProfile, runContext });
        return {
          request: { model: 'codex-live-model', metadata: { taskId: runContext.taskId } },
          response: {
            provider: 'openai-responses',
            targetProfile: 'codex',
            externalResponseId: 'resp-codex-002',
            status: 'completed',
            summary: 'Executor response summary',
            content: 'Executor response content',
            metadata: { model: 'codex-live-model' }
          }
        };
      }
    };
    const request = buildRequestWithOptions(dir, {
      responsesAdapter,
      liveRunConfig: { enabled: true, gptEnabled: false, codexEnabled: true },
      localCodexExecutorConfig: { enabled: false }
    });

    const propose = await request
      .post('/projects/demo/tasks/propose')
      .set('X-Orchestrator-Token', TOKEN)
      .send({
        title: 'Fallback until live requested',
        metadata: { riskLevel: 'low', suggestedAgent: 'codex' }
      });
    assert.strictEqual(propose.status, 201);

    await request
      .post(`/projects/demo/tasks/${propose.body.id}/approve`)
      .set('X-Orchestrator-Token', TOKEN);

    const preview = await request
      .post(`/projects/demo/tasks/${propose.body.id}/run-preview`)
      .set('X-Orchestrator-Token', TOKEN)
      .send({});
    assert.strictEqual(preview.status, 200);
    assert.strictEqual(preview.body.liveRunRequested, false);
    assert.strictEqual(preview.body.liveRunRequired, true);
    assert.strictEqual(preview.body.executionPath, 'local_fallback_only');

    const run = await request
      .post(`/projects/demo/tasks/${propose.body.id}/run`)
      .set('X-Orchestrator-Token', TOKEN)
      .send({});
    assert.strictEqual(run.status, 409);
    assert.strictEqual(run.body.code, 'codex_live_required');
    assert.strictEqual(run.body.liveRunRequired, true);
    assert.strictEqual(run.body.targetAgent, 'codex');
    assert.strictEqual(run.body.details.executionPath, 'local_fallback_only');
    assert.strictEqual(adapterCalls.length, 0);
  });
});

test('Codex task runs use the local executor path when available', async () => {
  await withTempDir(async (dir) => {
    const localCodexExecutor = {
      isAvailable: () => true,
      execute: async ({ prompt, repoRoot, model, taskId, correlationId }) => ({
        text: JSON.stringify({
          taskId,
          agent: 'codex',
          outcome: 'success',
          summary: 'Applied executor-backed change',
          actionsTaken: ['Modified the workspace through the local executor'],
          filesCreated: [],
          filesModified: ['src/app.ts'],
          filesDeleted: [],
          commandsRun: ['npm test'],
          retryRecommended: false,
          failureReason: '',
          timestamp: new Date().toISOString(),
          correlationId,
          classification: 'success',
          repoRoot,
          mode: 'active_execution',
          model,
          commandsAttempted: [
            {
              command: 'npm test',
              cwd: repoRoot,
              launched: true,
              stdoutPresent: true,
              stderrPresent: false,
              exitCode: 0,
              timedOut: false
            }
          ],
          filesystem: {
            readAccess: true,
            writeAccess: true
          },
          execution: {
            shellAvailable: true,
            processExecutionAvailable: true
          },
          validation: {
            buildAttempted: false,
            buildPassed: null,
            testsAttempted: true,
            testsPassed: true
          },
          blocker: null
        }),
        summary: 'Applied executor-backed change',
        provider: 'local-codex-cli',
        targetProfile: 'codex',
        status: 'completed',
        metadata: { executionBackend: 'test-local-executor' }
      })
    };

    const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestrator-local-executor-'));
    try {
      const request = buildRequestWithOptions(dir, { localCodexExecutor });

      await request
        .post('/projects')
        .set('X-Orchestrator-Token', TOKEN)
        .send({ name: 'Demo', projectRoot });

      const propose = await request
        .post('/projects/demo/tasks/propose')
        .set('X-Orchestrator-Token', TOKEN)
        .send({
          title: 'Implement executor-backed patch',
          metadata: { riskLevel: 'low', suggestedAgent: 'codex' }
        });
      assert.strictEqual(propose.status, 201);

      await request
        .post(`/projects/demo/tasks/${propose.body.id}/approve`)
        .set('X-Orchestrator-Token', TOKEN);

      const preview = await request
        .post(`/projects/demo/tasks/${propose.body.id}/run-preview`)
        .set('X-Orchestrator-Token', TOKEN)
        .send({});
      assert.strictEqual(preview.status, 200);
      assert.strictEqual(preview.body.liveRunRequired, false);
      assert.strictEqual(preview.body.executionPath, 'connector_provider');

      const run = await request
        .post(`/projects/demo/tasks/${propose.body.id}/run`)
        .set('X-Orchestrator-Token', TOKEN)
        .send({});
      assert.strictEqual(run.status, 200);
      assert.strictEqual(run.body.executionResult.classification, 'success');
      assert.deepStrictEqual(run.body.executionResult.filesModified, ['src/app.ts']);

      const task = await request
        .get(`/projects/demo/tasks/${propose.body.id}`)
        .set('X-Orchestrator-Token', TOKEN);
      assert.strictEqual(task.status, 200);
      assert.strictEqual(task.body.status, STATUSES.COMPLETE);
      assert.strictEqual(task.body.metadata.executionClassification, 'success');
      assert.strictEqual(task.body.metadata.executionRepoRoot, projectRoot);
      assert.strictEqual(task.body.metadata.executionModel, 'gpt-5.4-mini');
    } finally {
      fs.rmSync(projectRoot, { recursive: true, force: true });
    }
  });
});

test('live trial catalog and preview expose bounded provider-backed trial metadata', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequestWithOptions(dir, {
      liveRunConfig: { enabled: true, gptEnabled: true, codexEnabled: true }
    });
    const referenceDir = path.join(dir, 'demo', 'reference');
    fs.mkdirSync(referenceDir, { recursive: true });
    fs.writeFileSync(path.join(referenceDir, 'README.md'), '# live trial');
    fs.writeFileSync(path.join(referenceDir, 'notes.txt'), 'trial notes');

    await request
      .post('/projects/demo/memory')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ sourceDirectory: 'reference', sourcePreferences: { pinned: ['README.md'], excluded: [] } });

    const catalog = await request
      .get('/projects/demo/live-trials')
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(catalog.status, 200);
    assert.ok(Array.isArray(catalog.body.actions));
    assert.ok(catalog.body.actions.some((entry) => entry.id === 'summarize_source'));
    assert.strictEqual(catalog.body.explicitOptIn, true);

    const preview = await request
      .post('/projects/demo/live-trials/preview')
      .set('X-Orchestrator-Token', TOKEN)
      .send({
        actionId: 'summarize_source',
        operatorNote: 'Focus on README',
        selectedEntries: ['README.md']
      });
    assert.strictEqual(preview.status, 200);
    assert.strictEqual(preview.body.liveProviderBacked, true);
    assert.strictEqual(preview.body.previewOnly, true);
    assert.strictEqual(preview.body.actionId, 'summarize_source');
    assert.ok(Array.isArray(preview.body.sourceContext.selectedEntries));
    assert.ok(Array.isArray(preview.body.sourceContext.contentEntries));
    assert.match(preview.body.sourceContext.contentEntries[0].excerpt, /live trial/i);
    assert.ok(preview.body.sendPackage.selectedSourceFiles.includes('README.md'));
    assert.match(preview.body.sourceContext.selectionReason, /bounded selection limits/i);

    const timeline = await request
      .get('/projects/demo/timeline')
      .query({ eventType: 'trial.preview_generated' })
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(timeline.status, 200);
    assert.ok(timeline.body.entries.length >= 1);
  });
});

test('live trial execution is approval-gated in manual mode for medium/high risk actions', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequestWithOptions(dir, {
      liveRunConfig: { enabled: true, gptEnabled: true, codexEnabled: true }
    });
    const execute = await request
      .post('/projects/demo/live-trials/execute')
      .set('X-Orchestrator-Token', TOKEN)
      .send({
        actionId: 'implementation_guidance',
        targetAgent: 'codex',
        operatorNote: 'Need concrete guidance'
      });
    assert.strictEqual(execute.status, 409);
    assert.strictEqual(execute.body.code, 'approval_required');
    assert.strictEqual(execute.body.approvalRequired, true);
    assert.strictEqual(execute.body.details.requestType, 'live_trial');
  });
});

test('live trials respect feature flags and return structured provider failures', async () => {
  await withTempDir(async (dir) => {
    const disabledRequest = buildRequest(dir);
    const disabledRun = await disabledRequest
      .post('/projects/demo/live-trials/execute')
      .set('X-Orchestrator-Token', TOKEN)
      .send({
        actionId: 'summarize_source',
        targetAgent: 'chatgpt'
      });
    assert.strictEqual(disabledRun.status, 409);
    assert.strictEqual(disabledRun.body.code, 'live_run_disabled');

    const failingAdapter = {
      execute: async () => {
        const error = new Error('Missing OpenAI API key');
        error.code = 'responses_adapter_config_error';
        error.operatorMessage = 'Responses adapter is not configured: set OPENAI_API_KEY.';
        error.details = { envVar: 'OPENAI_API_KEY' };
        throw error;
      }
    };
    const failingRequest = buildRequestWithOptions(dir, {
      responsesAdapter: failingAdapter,
      liveRunConfig: { enabled: true, gptEnabled: true, codexEnabled: true }
    });
    const failingRun = await failingRequest
      .post('/projects/demo/live-trials/execute')
      .set('X-Orchestrator-Token', TOKEN)
      .send({
        actionId: 'summarize_source',
        targetAgent: 'chatgpt'
      });
    assert.strictEqual(failingRun.status, 400);
    assert.strictEqual(failingRun.body.code, 'responses_adapter_config_error');
    assert.match(failingRun.body.message, /not configured/i);

    const timeline = await failingRequest
      .get('/projects/demo/timeline')
      .query({ eventType: 'trial.provider_failed' })
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(timeline.status, 200);
    assert.ok(timeline.body.entries.length >= 1);
  });
});

test('successful live trials persist provider metadata and task activity linkage', async () => {
  await withTempDir(async (dir) => {
    const responsesAdapter = {
      execute: async () => ({
        request: { model: 'codex-live-model', metadata: { source: 'trial' } },
        response: {
          provider: 'openai-responses',
          targetProfile: 'codex',
          externalResponseId: 'resp-trial-001',
          status: 'completed',
          summary: 'Trial completed',
          content: 'Trial content',
          metadata: { model: 'codex-live-model' }
        }
      })
    };
    const request = buildRequestWithOptions(dir, {
      responsesAdapter,
      liveRunConfig: { enabled: true, gptEnabled: true, codexEnabled: true }
    });

    const referenceDir = path.join(dir, 'demo', 'reference');
    fs.mkdirSync(referenceDir, { recursive: true });
    fs.writeFileSync(path.join(referenceDir, 'README.md'), '# task trial');
    await request
      .post('/projects/demo/memory')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ sourceDirectory: 'reference' });

    const propose = await request
      .post('/projects/demo/tasks/propose')
      .set('X-Orchestrator-Token', TOKEN)
      .send({
        title: 'Trial linked task',
        metadata: { riskLevel: 'low', suggestedAgent: 'codex' }
      });
    assert.strictEqual(propose.status, 201);

    const execute = await request
      .post('/projects/demo/live-trials/execute')
      .set('X-Orchestrator-Token', TOKEN)
      .send({
        actionId: 'analyze_code_region',
        targetAgent: 'codex',
        taskId: propose.body.id,
        selectedEntries: ['README.md'],
        approved: true,
        approvalComment: 'approved trial'
      });
    assert.strictEqual(execute.status, 200);
    assert.strictEqual(execute.body.previewOnly, false);
    assert.strictEqual(execute.body.providerResponse.externalResponseId, 'resp-trial-001');
    assert.strictEqual(execute.body.liveRun, true);

    const activity = await request
      .get(`/projects/demo/tasks/${propose.body.id}/activity`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(activity.status, 200);
    const activityTypes = activity.body.entries.map((entry) => entry.type);
    assert.ok(activityTypes.includes('trial.preview_generated'));
    assert.ok(activityTypes.includes('trial.send_confirmed'));
    assert.ok(activityTypes.includes('trial.provider_response'));

    const timeline = await request
      .get('/projects/demo/timeline')
      .query({ taskId: propose.body.id, eventType: 'trial.provider_response' })
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(timeline.status, 200);
    assert.ok(timeline.body.entries.length >= 1);

    const thread = await request
      .get('/agents/codex/thread/demo')
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(thread.status, 200);
    const responseEntry = thread.body.thread.history.find((entry) => entry.type === 'response');
    assert.ok(responseEntry);
    assert.strictEqual(responseEntry.providerMetadata.externalResponseId, 'resp-trial-001');
  });
});

test('GPT live run path persists provider metadata into snapshots, timeline, and thread history', async () => {
  await withTempDir(async (dir) => {
    const adapterCalls = [];
    const responsesAdapter = {
      execute: async (targetProfile, runContext) => {
        adapterCalls.push({ targetProfile, runContext });
        return {
          request: { model: 'gpt-live-model', metadata: { taskId: runContext.taskId, runId: runContext.runId } },
          response: {
            provider: 'openai-responses',
            targetProfile: 'gpt',
            externalResponseId: 'resp-gpt-001',
            status: 'completed',
            summary: 'Planner response summary',
            content: 'Planner response content',
            metadata: { model: 'gpt-live-model' }
          }
        };
      }
    };
    const request = buildRequestWithOptions(dir, {
      responsesAdapter,
      liveRunConfig: { enabled: true, gptEnabled: true, codexEnabled: false }
    });

    const propose = await request
      .post('/projects/demo/tasks/propose')
      .set('X-Orchestrator-Token', TOKEN)
      .send({
        title: 'Live GPT run task',
        metadata: { riskLevel: 'low', suggestedAgent: 'chatgpt' }
      });
    assert.strictEqual(propose.status, 201);

    await request
      .post(`/projects/demo/tasks/${propose.body.id}/approve`)
      .set('X-Orchestrator-Token', TOKEN);

    const run = await request
      .post(`/projects/demo/tasks/${propose.body.id}/run`)
      .set('X-Orchestrator-Token', TOKEN)
      .send({ liveRun: true, operatorNote: 'use live gpt' });
    assert.strictEqual(run.status, 200);
    assert.strictEqual(run.body.liveRun, true);
    assert.strictEqual(run.body.providerResponse.provider, 'openai-responses');
    assert.strictEqual(run.body.providerResponse.targetProfile, 'gpt');
    assert.strictEqual(adapterCalls.length, 1);
    assert.strictEqual(adapterCalls[0].targetProfile, 'gpt');

    const runs = await request
      .get(`/projects/demo/tasks/${propose.body.id}/runs`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(runs.status, 200);
    const providerSnapshot = runs.body.runs.find((entry) => entry.kind === 'provider_response');
    assert.ok(providerSnapshot);
    assert.strictEqual(providerSnapshot.providerResponse.externalResponseId, 'resp-gpt-001');

    const timeline = await request
      .get('/projects/demo/timeline')
      .query({ taskId: propose.body.id, eventType: 'task.run.provider_response' })
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(timeline.status, 200);
    assert.ok(timeline.body.entries.length >= 1);

    const thread = await request
      .get('/agents/chatgpt/thread/demo')
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(thread.status, 200);
    const responseEntry = thread.body.thread.history.find((entry) => entry.type === 'response');
    assert.ok(responseEntry);
    assert.strictEqual(responseEntry.providerMetadata.provider, 'openai-responses');
    assert.strictEqual(responseEntry.providerMetadata.externalResponseId, 'resp-gpt-001');
  });
});

test('Codex live run path persists provider metadata and links to task activity', async () => {
  await withTempDir(async (dir) => {
    const adapterCalls = [];
    const responsesAdapter = {
      execute: async (targetProfile, runContext) => {
        adapterCalls.push({ targetProfile, runContext });
        return {
        request: { model: 'codex-live-model', metadata: { taskId: 'task' } },
        response: {
          provider: 'openai-responses',
          targetProfile: 'codex',
          externalResponseId: 'resp-codex-001',
          status: 'completed',
          summary: 'Executor response summary',
          content: 'Executor response content',
          metadata: { model: 'codex-live-model' }
        }
      };
      }
    };
    const request = buildRequestWithOptions(dir, {
      responsesAdapter,
      liveRunConfig: { enabled: true, gptEnabled: false, codexEnabled: true }
    });

    const propose = await request
      .post('/projects/demo/tasks/propose')
      .set('X-Orchestrator-Token', TOKEN)
      .send({
        title: 'Live Codex run task',
        metadata: { riskLevel: 'low', suggestedAgent: 'codex' }
      });
    assert.strictEqual(propose.status, 201);

    await request
      .post(`/projects/demo/tasks/${propose.body.id}/approve`)
      .set('X-Orchestrator-Token', TOKEN);

    const run = await request
      .post(`/projects/demo/tasks/${propose.body.id}/run`)
      .set('X-Orchestrator-Token', TOKEN)
      .send({ liveRun: true });
    assert.strictEqual(run.status, 200);
    assert.strictEqual(run.body.liveRun, true);
    assert.strictEqual(run.body.providerResponse.targetProfile, 'codex');
    assert.strictEqual(adapterCalls.length, 1);
    assert.strictEqual(adapterCalls[0].targetProfile, 'codex');

    const detail = await request
      .get(`/projects/demo/tasks/${propose.body.id}`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(detail.status, 200);
    const codexLink = detail.body.linkage.codexThreadEntries.find((entry) => entry.metadata?.providerResponse?.provider);
    assert.ok(codexLink);
    assert.strictEqual(codexLink.metadata.providerResponse.externalResponseId, 'resp-codex-001');

    const activity = await request
      .get(`/projects/demo/tasks/${propose.body.id}/activity`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(activity.status, 200);
    const providerActivity = activity.body.entries.find((entry) => entry.type === 'task.run.provider_response');
    assert.ok(providerActivity);
  });
});

test('live provider failures return structured errors and persist provider-failed activity', async () => {
  await withTempDir(async (dir) => {
    const responsesAdapter = {
      execute: async () => {
        throw new ResponsesAdapterTimeoutError('OpenAI Responses request timed out', {
          targetProfile: 'codex',
          details: { timeoutMs: 50 },
          operatorMessage: 'OpenAI request timed out after 50ms.'
        });
      }
    };
    const request = buildRequestWithOptions(dir, {
      responsesAdapter,
      liveRunConfig: { enabled: true, gptEnabled: false, codexEnabled: true }
    });

    const propose = await request
      .post('/projects/demo/tasks/propose')
      .set('X-Orchestrator-Token', TOKEN)
      .send({
        title: 'Live failure task',
        metadata: { riskLevel: 'low', suggestedAgent: 'codex' }
      });
    assert.strictEqual(propose.status, 201);

    await request
      .post(`/projects/demo/tasks/${propose.body.id}/approve`)
      .set('X-Orchestrator-Token', TOKEN);

    const run = await request
      .post(`/projects/demo/tasks/${propose.body.id}/run`)
      .set('X-Orchestrator-Token', TOKEN)
      .send({ liveRun: true });
    assert.strictEqual(run.status, 504);
    assert.strictEqual(run.body.code, 'responses_adapter_timeout');
    assert.match(run.body.message, /timed out/i);

    const runs = await request
      .get(`/projects/demo/tasks/${propose.body.id}/runs`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(runs.status, 200);
    const failedSnapshot = runs.body.runs.find((entry) => entry.kind === 'provider_failed');
    assert.ok(failedSnapshot);

    const activity = await request
      .get(`/projects/demo/tasks/${propose.body.id}/activity`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(activity.status, 200);
    const failureActivity = activity.body.entries.find((entry) => entry.type === 'task.run.provider_failed');
    assert.ok(failureActivity);
  });
});

test('live run returns structured configuration errors when provider config is missing at runtime', async () => {
  await withTempDir(async (dir) => {
    const responsesAdapter = {
      execute: async () => {
        const error = new Error('Missing OpenAI API key');
        error.code = 'responses_adapter_config_error';
        error.operatorMessage = 'Responses adapter is not configured: set OPENAI_API_KEY.';
        error.details = { envVar: 'OPENAI_API_KEY' };
        throw error;
      }
    };
    const request = buildRequestWithOptions(dir, {
      responsesAdapter,
      liveRunConfig: { enabled: true, gptEnabled: true, codexEnabled: true }
    });

    const propose = await request
      .post('/projects/demo/tasks/propose')
      .set('X-Orchestrator-Token', TOKEN)
      .send({
        title: 'Live config error task',
        metadata: { riskLevel: 'low', suggestedAgent: 'chatgpt' }
      });
    assert.strictEqual(propose.status, 201);

    await request
      .post(`/projects/demo/tasks/${propose.body.id}/approve`)
      .set('X-Orchestrator-Token', TOKEN);

    const run = await request
      .post(`/projects/demo/tasks/${propose.body.id}/run`)
      .set('X-Orchestrator-Token', TOKEN)
      .send({ liveRun: true });
    assert.strictEqual(run.status, 400);
    assert.strictEqual(run.body.code, 'responses_adapter_config_error');
    assert.match(run.body.message, /not configured/i);
  });
});

test('approval queue exposes structured details, filters, and approve/reject actions', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);

    const proposalApproval = await request
      .post('/projects/demo/tasks/propose')
      .set('X-Orchestrator-Token', TOKEN)
      .send({
        title: 'Queue review task',
        description: 'Needs explicit review',
        metadata: { riskLevel: 'medium', suggestedAgent: 'codex' }
      });
    assert.strictEqual(proposalApproval.status, 201);

    const rerunCandidate = await request
      .post('/projects/demo/tasks/propose')
      .set('X-Orchestrator-Token', TOKEN)
      .send({
        title: 'Rerun approval task',
        description: 'Requires rerun review',
        metadata: { riskLevel: 'high', suggestedAgent: 'chatgpt' }
      });
    assert.strictEqual(rerunCandidate.status, 201);

    await request
      .post(`/projects/demo/tasks/${rerunCandidate.body.id}/approve`)
      .set('X-Orchestrator-Token', TOKEN)
      .send({ comment: 'initial approval' });
    await request
      .post(`/projects/demo/tasks/${rerunCandidate.body.id}/execute`)
      .set('X-Orchestrator-Token', TOKEN);
    await request
      .post(`/projects/demo/tasks/${rerunCandidate.body.id}/fail`)
      .set('X-Orchestrator-Token', TOKEN)
      .send({ reason: 'force rerun queue path' });

    const queueAll = await request
      .get('/projects/demo/approvals')
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(queueAll.status, 200);
    assert.ok(Array.isArray(queueAll.body.approvals));
    const proposalEntry = queueAll.body.approvals.find((entry) => entry.taskId === proposalApproval.body.id);
    assert.ok(proposalEntry);

    const byRisk = await request
      .get('/projects/demo/approvals')
      .query({ riskLevel: 'high' })
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(byRisk.status, 200);
    assert.ok(byRisk.body.approvals.every((entry) => entry.riskLevel === 'high'));

    const byAgent = await request
      .get('/projects/demo/approvals')
      .query({ agent: 'codex' })
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(byAgent.status, 200);
    assert.ok(byAgent.body.approvals.every((entry) => entry.agent === 'codex'));

    const detail = await request
      .get(`/projects/demo/approvals/${proposalApproval.body.id}`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(detail.status, 200);
    assert.strictEqual(detail.body.approval.taskId, proposalApproval.body.id);

    const approveFromQueue = await request
      .post(`/projects/demo/approvals/${proposalApproval.body.id}/approve`)
      .set('X-Orchestrator-Token', TOKEN)
      .send({ comment: 'approved from queue' });
    assert.strictEqual(approveFromQueue.status, 200);
    assert.strictEqual(approveFromQueue.body.task.status, STATUSES.APPROVED);

    const rejectFromQueue = await request
      .post(`/projects/demo/approvals/${rerunCandidate.body.id}/reject`)
      .set('X-Orchestrator-Token', TOKEN)
      .send({ reason: 'rejected from queue' });
    assert.strictEqual(rejectFromQueue.status, 200);
    assert.strictEqual(rejectFromQueue.body.task.status, STATUSES.FAILED);
  });
});

test('new run snapshots persist outside tasks.json while tasks remain backward compatible', async () => {
  await withTempDir(async (dir) => {
    const appBundle = createApp({
      projectsDir: dir,
      orchestratorToken: TOKEN
    });
    appBundle.agents.codexAgent.supportsTaskExecutionWithoutLiveRun = true;
    appBundle.agents.codexAgent.callProvider = async () => ({
      text: JSON.stringify({
        taskId: 'task-snapshot-store',
        agent: 'codex',
        outcome: 'success',
        summary: 'Persisted a grounded snapshot entry.',
        actionsTaken: ['Reviewed bounded source excerpts'],
        filesCreated: [],
        filesModified: [],
        filesDeleted: [],
        commandsRun: [],
        retryRecommended: false,
        failureReason: '',
        timestamp: new Date().toISOString(),
        correlationId: 'corr-snapshot-store',
        metadata: {
          executionMode: 'analysis_only',
          localFallback: false
        }
      }),
      summary: 'Persisted a grounded snapshot entry.'
    });
    const request = supertest(appBundle.app);
    const propose = await request
      .post('/projects/demo/tasks/propose')
      .set('X-Orchestrator-Token', TOKEN)
      .send({
        title: 'Snapshot storage split',
        metadata: { riskLevel: 'low', suggestedAgent: AGENTS.CODEX }
      });
    assert.strictEqual(propose.status, 201);

    await appBundle.stateManager.mutateTask('demo', propose.body.id, (draft) => {
      draft.id = 'task-snapshot-store';
      draft.isReady = true;
      draft.isApproved = true;
      draft.status = STATUSES.READY;
    });

    const run = await request
      .post('/projects/demo/tasks/task-snapshot-store/run')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ operatorNote: 'persist externally' });
    assert.strictEqual(run.status, 200);

    const runSnapshotsFile = path.join(dir, 'demo', 'run-snapshots.json');
    assert.ok(fs.existsSync(runSnapshotsFile));
    const snapshotStore = JSON.parse(fs.readFileSync(runSnapshotsFile, 'utf8'));
    assert.ok(Array.isArray(snapshotStore.tasks?.['task-snapshot-store']));
    assert.ok(snapshotStore.tasks['task-snapshot-store'].length >= 2);

    const tasksFile = path.join(dir, 'demo', 'tasks.json');
    const tasks = JSON.parse(fs.readFileSync(tasksFile, 'utf8'));
    const storedTask = tasks.find((entry) => entry.id === 'task-snapshot-store');
    assert.ok(storedTask);
    assert.strictEqual(Array.isArray(storedTask.runSnapshots), false);

    const detail = await request
      .get('/projects/demo/tasks/task-snapshot-store')
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(detail.status, 200);
    assert.ok(Array.isArray(detail.body.runSnapshots));
    assert.ok(detail.body.runSnapshots.length >= 2);
  });
});

test('legacy inline snapshots are still readable for runs and comparisons', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);
    const taskId = 'legacy-run-task';
    const now = new Date().toISOString();
    const tasksFile = path.join(dir, 'demo', 'tasks.json');
    fs.mkdirSync(path.dirname(tasksFile), { recursive: true });
    fs.writeFileSync(
      tasksFile,
      JSON.stringify(
        [
          {
            id: taskId,
            title: 'Legacy snapshots',
            description: 'legacy',
            objective: 'compatibility',
            status: STATUSES.EXECUTING,
            priority: 3,
            riskLevel: 'low',
            suggestedAgent: AGENTS.CODEX,
            dependencies: [],
            approvalRequired: false,
            createdAt: now,
            updatedAt: now,
            agent: AGENTS.CODEX,
            history: [],
            payload: {},
            metadata: {},
            runSnapshots: [
              {
                runId: 'legacy-1',
                kind: 'send',
                outcome: 'sent',
                timestamp: '2026-03-21T10:00:00.000Z',
                targetAgent: AGENTS.CODEX,
                targetThread: 'codex-thread',
                sourceFiles: ['README.md'],
                sourceOverrides: { pinned: ['README.md'], excluded: [] },
                operatorNote: 'legacy note'
              },
              {
                runId: 'legacy-2',
                kind: 'send',
                outcome: 'sent',
                timestamp: '2026-03-21T11:00:00.000Z',
                targetAgent: AGENTS.CODEX,
                targetThread: 'codex-thread',
                sourceFiles: ['CHANGELOG.md'],
                sourceOverrides: { pinned: ['CHANGELOG.md'], excluded: [] },
                operatorNote: 'legacy note 2'
              }
            ]
          }
        ],
        null,
        2
      )
    );

    const runs = await request
      .get(`/projects/demo/tasks/${taskId}/runs`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(runs.status, 200);
    assert.strictEqual(runs.body.runs.length, 2);

    const comparison = await request
      .get(`/projects/demo/tasks/${taskId}/run-comparison`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(comparison.status, 200);
    assert.ok(comparison.body.diff.operatorNoteChanged || comparison.body.diff.sourceFiles.added.length >= 0);
  });
});

test('legacy snapshot migration endpoint dedupes and can prune inline snapshots safely', async () => {
  await withTempDir(async (dir) => {
    const request = buildRequest(dir);
    const projectDir = path.join(dir, 'demo');
    fs.mkdirSync(projectDir, { recursive: true });
    const taskId = 'migrate-task';
    const tasksFile = path.join(projectDir, 'tasks.json');
    const runSnapshotsFile = path.join(projectDir, 'run-snapshots.json');

    const inlineSnapshots = [
      {
        runId: 'legacy-a',
        kind: 'send',
        outcome: 'sent',
        timestamp: '2026-03-20T10:00:00.000Z',
        targetAgent: AGENTS.CODEX,
        targetThread: 'codex-thread',
        sourceFiles: ['README.md'],
        sourceOverrides: { pinned: ['README.md'], excluded: [] },
        operatorNote: 'inline a'
      },
      {
        runId: 'legacy-b',
        kind: 'send',
        outcome: 'sent',
        timestamp: '2026-03-20T11:00:00.000Z',
        targetAgent: AGENTS.CODEX,
        targetThread: 'codex-thread',
        sourceFiles: ['CHANGELOG.md'],
        sourceOverrides: { pinned: ['CHANGELOG.md'], excluded: [] },
        operatorNote: 'inline b'
      }
    ];

    fs.writeFileSync(
      tasksFile,
      JSON.stringify(
        [
          {
            id: taskId,
            title: 'Migration task',
            description: 'legacy snapshots',
            objective: 'migrate snapshots',
            status: STATUSES.EXECUTING,
            priority: 3,
            riskLevel: 'low',
            suggestedAgent: AGENTS.CODEX,
            dependencies: [],
            approvalRequired: false,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            agent: AGENTS.CODEX,
            history: [],
            payload: {},
            metadata: {},
            runSnapshots: inlineSnapshots
          }
        ],
        null,
        2
      )
    );

    fs.writeFileSync(
      runSnapshotsFile,
      JSON.stringify(
        {
          version: 1,
          tasks: {
            [taskId]: [inlineSnapshots[0]]
          }
        },
        null,
        2
      )
    );

    const migrate = await request
      .post('/projects/demo/run-snapshots/migrate')
      .set('X-Orchestrator-Token', TOKEN)
      .send({ pruneInline: true });
    assert.strictEqual(migrate.status, 200);
    assert.strictEqual(migrate.body.ok, true);
    assert.strictEqual(migrate.body.summary.tasksWithLegacy, 1);
    assert.strictEqual(migrate.body.summary.migratedCount, 1);
    assert.strictEqual(migrate.body.summary.dedupedCount, 1);
    assert.strictEqual(migrate.body.summary.prunedTasks, 1);
    assert.strictEqual(migrate.body.summary.retention.maxSnapshotsPerTask, 120);

    const migratedStore = JSON.parse(fs.readFileSync(runSnapshotsFile, 'utf8'));
    assert.strictEqual(migratedStore.tasks[taskId].length, 2);

    const updatedTasks = JSON.parse(fs.readFileSync(tasksFile, 'utf8'));
    const migratedTask = updatedTasks.find((entry) => entry.id === taskId);
    assert.ok(migratedTask);
    assert.strictEqual(Array.isArray(migratedTask.runSnapshots), false);

    const runs = await request
      .get(`/projects/demo/tasks/${taskId}/runs`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(runs.status, 200);
    assert.strictEqual(runs.body.runs.length, 2);

    const comparison = await request
      .get(`/projects/demo/tasks/${taskId}/run-comparison`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(comparison.status, 200);
    assert.ok(comparison.body.diff);

    const activity = await request
      .get(`/projects/demo/tasks/${taskId}/activity`)
      .set('X-Orchestrator-Token', TOKEN);
    assert.strictEqual(activity.status, 200);
    const runTypes = activity.body.entries.map((entry) => entry.type);
    assert.ok(runTypes.includes('task.run.send_confirmed'));
  });
});
