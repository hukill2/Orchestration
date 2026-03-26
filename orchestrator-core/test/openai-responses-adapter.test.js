const assert = require('node:assert');
const { test } = require('node:test');
const {
  OpenAIResponsesAdapter,
  ResponsesAdapterConfigError,
  ResponsesAdapterRequestError,
  ResponsesAdapterTimeoutError,
  ResponsesAdapterResponseError
} = require('../src/openai-responses-adapter');

function sampleRunContext() {
  return {
    taskId: 'task-123',
    runId: 'run-abc',
    mode: 'manual',
    dryRun: false,
    taskSummary: {
      id: 'task-123',
      title: 'Implement adapter',
      objective: 'Build Responses API bridge',
      description: 'Map preview context into provider request',
      status: 'approved',
      priority: 4,
      riskLevel: 'medium'
    },
    approvalState: {
      required: true,
      approved: false,
      comment: 'needs explicit review'
    },
    approvalDetails: {
      reason: 'Manual mode requires explicit approval before run',
      requestType: 'run'
    },
    sourceContext: {
      resolvedPath: 'E:/Orchestrator/projects/demo',
      selectedEntries: [{ name: 'README.md', relativePath: 'README.md', type: 'file' }],
      contentEntries: [
        {
          name: 'README.md',
          relativePath: 'README.md',
          excerpt: '# Demo\nThis file explains the bounded source context flow.',
          truncated: false,
          charCount: 58
        }
      ],
      preferences: { pinned: ['README.md'], excluded: ['tmp/'] }
    },
    compactPromptSummary: {
      sourceContextSummary: '1 entries from demo'
    },
    prompt:
      'Return one Execution Result schema JSON object only. Ground the result in the bounded source excerpts and do not claim file writes unless they were actually applied.',
    sendPackage: {
      operatorNote: 'operator note',
      approvalComment: 'approval comment',
      selectedSourceFiles: ['README.md'],
      sourceOverrides: { pinned: ['README.md'], excluded: ['tmp/'] }
    }
  };
}

test('adapter fails clearly when required configuration is missing', () => {
  const adapter = new OpenAIResponsesAdapter({
    apiKey: '',
    models: { gpt: '', codex: '' }
  });
  assert.throws(() => adapter.buildRequest('gpt', sampleRunContext()), ResponsesAdapterConfigError);
});

test('adapter maps run context into a bounded responses request payload', () => {
  const adapter = new OpenAIResponsesAdapter({
    apiKey: 'test-key',
    models: { gpt: 'gpt-test', codex: 'codex-test' }
  });
  const request = adapter.buildRequest('gpt', sampleRunContext());
  assert.strictEqual(request.body.model, 'gpt-test');
  const serializedInput = JSON.stringify(request.body.input);
  assert.match(serializedInput, /Build Responses API bridge/);
  assert.match(serializedInput, /approval comment/);
  assert.match(serializedInput, /README\.md/);
  assert.match(serializedInput, /sourceOverrides/);
  assert.match(serializedInput, /bounded source context flow/);
  assert.match(serializedInput, /Execution Result schema JSON object only/);
  assert.strictEqual(request.body.metadata.taskId, 'task-123');
});

test('adapter normalizes provider payload into internal response shape', () => {
  const adapter = new OpenAIResponsesAdapter({
    apiKey: 'test-key',
    models: { gpt: 'gpt-test', codex: 'codex-test' }
  });
  const normalized = adapter.normalizeResponse(
    'codex',
    {
      id: 'resp_123',
      status: 'completed',
      output: [
        {
          type: 'message',
          content: [{ type: 'output_text', text: 'Execution complete' }]
        }
      ],
      usage: { input_tokens: 10, output_tokens: 20 }
    },
    { model: 'codex-test' }
  );
  assert.strictEqual(normalized.provider, 'openai-responses');
  assert.strictEqual(normalized.targetProfile, 'codex');
  assert.strictEqual(normalized.externalResponseId, 'resp_123');
  assert.strictEqual(normalized.status, 'completed');
  assert.match(normalized.content, /Execution complete/);
  assert.strictEqual(normalized.metadata.model, 'codex-test');
});

test('adapter returns structured provider failure error', async () => {
  const adapter = new OpenAIResponsesAdapter({
    apiKey: 'test-key',
    models: { gpt: 'gpt-test', codex: 'codex-test' }
  });
  await assert.rejects(
    () =>
      adapter.execute('gpt', sampleRunContext(), {
        fetchImpl: async () => ({
          ok: false,
          status: 503,
          json: async () => ({ error: { message: 'provider unavailable' } })
        })
      }),
    (error) => {
      assert.ok(error instanceof ResponsesAdapterRequestError);
      assert.strictEqual(error.statusCode, 503);
      assert.strictEqual(error.retryable, true);
      assert.match(error.operatorMessage, /provider unavailable/);
      return true;
    }
  );
});

test('adapter returns structured timeout error', async () => {
  const adapter = new OpenAIResponsesAdapter({
    apiKey: 'test-key',
    models: { gpt: 'gpt-test', codex: 'codex-test' },
    timeoutMs: 10
  });
  await assert.rejects(
    () =>
      adapter.execute('gpt', sampleRunContext(), {
        fetchImpl: async () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          throw error;
        }
      }),
    (error) => {
      assert.ok(error instanceof ResponsesAdapterTimeoutError);
      assert.strictEqual(error.code, 'responses_adapter_timeout');
      assert.match(error.operatorMessage, /timed out/i);
      return true;
    }
  );
});

test('adapter rejects malformed provider payloads', () => {
  const adapter = new OpenAIResponsesAdapter({
    apiKey: 'test-key',
    models: { gpt: 'gpt-test', codex: 'codex-test' }
  });
  assert.throws(
    () =>
      adapter.normalizeResponse('gpt', {
        id: 'resp_234',
        status: 'completed',
        output: []
      }),
    ResponsesAdapterResponseError
  );
});
