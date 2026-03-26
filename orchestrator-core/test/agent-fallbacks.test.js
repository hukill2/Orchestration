const assert = require('node:assert');
const { test } = require('node:test');
const EventEmitter = require('events');

const ChatGPTAgent = require('../src/agents/chatgpt-agent');
const CodexAgent = require('../src/agents/codex-agent');
const { buildPlannerPrompt, buildExecutorPrompt } = require('../src/utils/prompt-contracts');

function createThreadStore() {
  const threads = new Map();
  return {
    async readThread(projectSlug, agentId) {
      const key = `${projectSlug}:${agentId}`;
      return threads.get(key) ?? { agentId, history: [] };
    },
    async writeThread(projectSlug, agentId, thread) {
      const key = `${projectSlug}:${agentId}`;
      threads.set(key, thread);
      return thread;
    }
  };
}

function createSourceContextService() {
  return {
    async collect() {
      return {
        resolvedPath: '/demo/source',
        totalInventory: 3,
        selectedEntries: [
          { name: 'README.md', relativePath: 'README.md', type: 'file', path: '/demo/source/README.md' }
        ],
        contentEntries: [
          {
            name: 'README.md',
            relativePath: 'README.md',
            type: 'file',
            path: '/demo/source/README.md',
            excerpt: '# Demo\nThis file explains the bookkeeping workflow.',
            truncated: false,
            charCount: 53,
            lineCount: 2
          }
        ],
        limited: false,
        reason: 'selected'
      };
    }
  };
}

test('chatgpt local fallback returns grounded planner JSON instead of a stub string', async () => {
  const agent = new ChatGPTAgent({
    threadStore: createThreadStore(),
    eventBus: new EventEmitter(),
    sourceContextService: createSourceContextService()
  });
  const prompt = buildPlannerPrompt({
    projectGoal: 'Summarize bookkeeping source files',
    sourceContextSummary: '1 bounded file',
    sourceHighlights: ['README.md: This file explains the bookkeeping workflow.']
  });
  const response = await agent.sendPrompt('demo', prompt);
  assert.doesNotThrow(() => JSON.parse(response.text));
  const parsed = JSON.parse(response.text);
  assert.match(parsed.expectedOutcome, /bookkeeping workflow/i);
  assert.doesNotMatch(response.text, /stub response/i);
});

test('codex local fallback returns grounded execution JSON instead of a stub string', async () => {
  const agent = new CodexAgent({
    threadStore: createThreadStore(),
    eventBus: new EventEmitter(),
    sourceContextService: createSourceContextService()
  });
  const prompt = buildExecutorPrompt({
    currentTask: { id: 'task-123', title: 'Review README' },
    sourceContextSummary: '1 bounded file',
    sourceHighlights: ['README.md: This file explains the bookkeeping workflow.']
  });
  const response = await agent.sendPrompt('demo', prompt, {
    runContext: {
      taskId: 'task-123',
      taskSummary: { id: 'task-123', title: 'Review README' }
    }
  });
  assert.doesNotThrow(() => JSON.parse(response.text));
  const parsed = JSON.parse(response.text);
  assert.strictEqual(parsed.taskId, 'task-123');
  assert.match(parsed.summary, /bookkeeping workflow/i);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(parsed, 'nextTaskSuggestion'), false);
  assert.doesNotMatch(response.text, /stub response/i);
});

test('codex local fallback is explicit when execution is analysis-only and cannot apply file writes', async () => {
  const agent = new CodexAgent({
    threadStore: createThreadStore(),
    eventBus: new EventEmitter(),
    sourceContextService: createSourceContextService()
  });
  const prompt = buildExecutorPrompt({
    currentTask: {
      id: 'task-456',
      title: 'Implement bookkeeping dashboard',
      objective: 'Modify the bookkeeping UI'
    },
    sourceContextSummary: '1 bounded file',
    sourceHighlights: ['README.md: This file explains the bookkeeping workflow.']
  });
  const response = await agent.sendPrompt('demo', prompt, {
    runContext: {
      taskId: 'task-456',
      taskSummary: {
        id: 'task-456',
        title: 'Implement bookkeeping dashboard',
        objective: 'Modify the bookkeeping UI'
      }
    }
  });
  const parsed = JSON.parse(response.text);
  assert.strictEqual(parsed.metadata.executionMode, 'analysis_only');
  assert.strictEqual(parsed.metadata.fileWritesApplied, false);
  assert.strictEqual(parsed.filesModified.length, 0);
  assert.match(parsed.summary, /No file changes were applied/i);
  assert.match(parsed.nextTaskSuggestion, /write-capable execution step/i);
});

test('codex external API receives active execution context for workspace-backed runs', async () => {
  const originalFetch = global.fetch;
  const requests = [];
  global.fetch = async (_url, options = {}) => {
    requests.push(JSON.parse(options.body));
    return {
      ok: true,
      async json() {
        return {
          text: JSON.stringify({
            taskId: 'task-external',
            agent: 'codex',
            outcome: 'success',
            summary: 'External executor completed.',
            actionsTaken: ['Executed inside external repo worker'],
            filesCreated: [],
            filesModified: ['src/app.ts'],
            filesDeleted: [],
            commandsRun: ['npm test'],
            retryRecommended: false,
            failureReason: '',
            timestamp: new Date().toISOString(),
            correlationId: 'corr-external',
            classification: 'success',
            repoRoot: 'E:\\repo',
            mode: 'active_execution',
            model: 'gpt-5.4-mini',
            commandsAttempted: [
              {
                command: 'npm test',
                cwd: 'E:\\repo',
                launched: true,
                stdoutPresent: true,
                stderrPresent: false,
                exitCode: 0,
                timedOut: false
              }
            ],
            filesystem: { readAccess: true, writeAccess: true },
            execution: { shellAvailable: true, processExecutionAvailable: true },
            validation: {
              buildAttempted: false,
              buildPassed: null,
              testsAttempted: true,
              testsPassed: true
            },
            blocker: null
          }),
          summary: 'External executor completed.'
        };
      }
    };
  };

  try {
    const agent = new CodexAgent({
      apiUrl: 'http://executor.test/run',
      threadStore: createThreadStore(),
      eventBus: new EventEmitter(),
      sourceContextService: createSourceContextService()
    });
    const prompt = buildExecutorPrompt({
      currentTask: { id: 'task-external', title: 'Apply repo change' },
      sourceContextSummary: '1 bounded file',
      sourceHighlights: ['README.md: This file explains the bookkeeping workflow.']
    });

    await agent.sendPrompt('demo', prompt, {
      runContext: {
        taskId: 'task-external',
        repoRoot: 'E:\\repo',
        targetModel: 'gpt-5.4-mini',
        taskSummary: { id: 'task-external', title: 'Apply repo change' }
      }
    });

    assert.strictEqual(requests.length, 1);
    assert.strictEqual(requests[0].executionMode, 'active_execution_required');
    assert.strictEqual(requests[0].runContext.repoRoot, 'E:\\repo');
    assert.strictEqual(requests[0].runContext.targetModel, 'gpt-5.4-mini');
    assert.strictEqual(requests[0].runContext.taskId, 'task-external');
  } finally {
    global.fetch = originalFetch;
  }
});
