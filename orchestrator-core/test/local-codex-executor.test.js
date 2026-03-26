const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test } = require('node:test');
const {
  LocalCodexExecutor,
  classifyExecutionFailure,
  classifyModelMetadataLookup,
  buildOpenAIDiagnosticConfig,
  resolveOpenAICredentialSource,
  tryResolveNodeShim
} = require('../src/local-codex-executor');

function withEnv(overrides, fn) {
  const original = {};
  for (const [key, value] of Object.entries(overrides)) {
    original[key] = process.env[key];
    if (value === null || value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  const restore = () => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  };
  try {
    const result = fn();
    if (result && typeof result.then === 'function') {
      return result.finally(restore);
    }
    restore();
    return result;
  } catch (error) {
    restore();
    throw error;
  }
}

test('windows wrapper commands are launched through the appropriate shell', () => {
  const executor = new LocalCodexExecutor({ command: 'C:\\tooling\\codex.cmd' });
  const spec = executor.resolveSpawnSpec();
  if (process.platform === 'win32') {
    assert.strictEqual(path.basename(spec.command).toLowerCase(), 'cmd.exe');
    assert.deepStrictEqual(spec.argsPrefix.slice(0, 3), ['/d', '/s', '/c']);
    assert.strictEqual(spec.displayCommand, 'C:\\tooling\\codex.cmd');
    return;
  }
  assert.strictEqual(spec.command, 'C:\\tooling\\codex.cmd');
});

test('prefers executable codex binaries discovered on disk for windows execution', () => {
  if (process.platform !== 'win32') {
    return;
  }
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-executor-test-'));
  try {
    const exePath = path.join(tempDir, 'codex.exe');
    fs.writeFileSync(exePath, '');
    const originalProgramFiles = process.env.ProgramFiles;
    process.env.ProgramFiles = tempDir;
    const executor = new LocalCodexExecutor({ command: exePath });
    const spec = executor.resolveSpawnSpec();
    assert.strictEqual(spec.command, exePath);
    assert.deepStrictEqual(spec.argsPrefix, []);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('npm-style codex.cmd shims are resolved to a direct node + script launch', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-shim-test-'));
  try {
    const cmdPath = path.join(tempDir, 'codex.cmd');
    const nodePath = path.join(tempDir, 'node.exe');
    const scriptPath = path.join(tempDir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    fs.mkdirSync(path.dirname(scriptPath), { recursive: true });
    fs.writeFileSync(nodePath, '');
    fs.writeFileSync(scriptPath, '// shim target', 'utf8');
    fs.writeFileSync(
      cmdPath,
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*',
      'utf8'
    );
    const resolved = tryResolveNodeShim(cmdPath);
    assert.ok(resolved);
    assert.strictEqual(resolved.command, nodePath);
    assert.deepStrictEqual(resolved.argsPrefix, [scriptPath]);
    assert.strictEqual(resolved.launchStrategy, 'node_shim');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('permission-related Codex CLI failures classify as permission_failure', () => {
  const result = classifyExecutionFailure({
    timedOut: false,
    stderr:
      '403 Forbidden: {"error":"You have insufficient permissions for this operation. Missing scopes: api.model.read."}'
  });
  assert.strictEqual(result.classification, 'permission_failure');
  assert.strictEqual(result.blockerType, 'restricted_permissions');
  assert.strictEqual(result.failureClassification, 'restricted_permissions');
});

test('403 scope failures classify as restricted permissions before invalid-key messaging', () => {
  const result = classifyExecutionFailure({
    timedOut: false,
    stderr:
      'Authentication failed while refreshing models: 403 Forbidden. Missing scopes: api.model.read.'
  });
  assert.strictEqual(result.blockerType, 'restricted_permissions');
  assert.strictEqual(result.failureClassification, 'restricted_permissions');
});

test('read-only sandbox banner classifies as workspace write blocked', () => {
  const result = classifyExecutionFailure({
    timedOut: false,
    stderr: 'OpenAI Codex v0.116.0\nsandbox: read-only\napproval: never'
  });
  assert.strictEqual(result.blockerType, 'workspace_write_blocked');
  assert.strictEqual(result.failureClassification, 'workspace_write_blocked');
  assert.match(result.reason, /read-only sandbox/i);
});

test('trusted-workspace failures classify separately from auth failures', () => {
  const result = classifyExecutionFailure({
    timedOut: false,
    stderr: 'Error: workspace is not trusted. Trust this workspace before continuing.'
  });
  assert.strictEqual(result.blockerType, 'workspace_not_trusted');
  assert.strictEqual(result.failureClassification, 'workspace_not_trusted');
});

test('git repo check failures classify separately from auth failures', () => {
  const result = classifyExecutionFailure({
    timedOut: false,
    stderr: 'Error: blocked by git repo check because this is not a git repository.'
  });
  assert.strictEqual(result.blockerType, 'git_repo_check_blocked');
  assert.strictEqual(result.failureClassification, 'git_repo_check_blocked');
});

test('prefers OPENAI_CODEX_API_KEY over OPENAI_API_KEY', () => {
  withEnv(
    {
      OPENAI_CODEX_API_KEY: 'sk-codex-1234567890',
      OPENAI_API_KEY: 'sk-main-0987654321'
    },
    () => {
      const result = resolveOpenAICredentialSource();
      assert.strictEqual(result.source, 'env_codex_api_key');
      assert.match(result.credentialPreview, /^sk-c\*\*\*/i);
      assert.strictEqual(result.credential, 'sk-codex-1234567890');
    }
  );
});

test('falls back to OPENAI_API_KEY when Codex-specific key is absent', () => {
  withEnv(
    {
      OPENAI_CODEX_API_KEY: null,
      OPENAI_API_KEY: 'sk-main-0987654321'
    },
    () => {
      const result = resolveOpenAICredentialSource();
      assert.strictEqual(result.source, 'env_api_key');
      assert.strictEqual(result.credential, 'sk-main-0987654321');
    }
  );
});

test('prefers Codex-specific project, org, base URL, and model when present', () => {
  withEnv(
    {
      OPENAI_CODEX_ORG_ID: 'org_codex_123456',
      OPENAI_ORG_ID: 'org_main_654321',
      OPENAI_CODEX_PROJECT: 'proj_codex_123456',
      OPENAI_PROJECT: 'proj_main_654321',
      OPENAI_CODEX_BASE_URL: 'https://codex.example.com/v1/',
      OPENAI_BASE_URL: 'https://main.example.com/v1/',
      OPENAI_CODEX_MODEL: 'gpt-5.4-mini',
      OPENAI_API_KEY: 'sk-main-0987654321'
    },
    () => {
      const config = buildOpenAIDiagnosticConfig('');
      assert.strictEqual(config.organizationId, 'org_codex_123456');
      assert.strictEqual(config.projectId, 'proj_codex_123456');
      assert.strictEqual(config.apiBaseUrl, 'https://codex.example.com/v1');
      assert.strictEqual(config.model, 'gpt-5.4-mini');
      assert.strictEqual(config.source, 'env_api_key');
    }
  );
});

test('preserves auth.json fallback behavior when env keys are absent', () => {
  const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-auth-home-'));
  const authDir = path.join(tempHome, '.codex');
  fs.mkdirSync(authDir, { recursive: true });
  fs.writeFileSync(
    path.join(authDir, 'auth.json'),
    JSON.stringify({
      OPENAI_API_KEY: 'sk-auth-1122334455',
      tokens: {
        account_id: 'acct_123456'
      }
    }),
    'utf8'
  );
  const originalHomedir = os.homedir;
  os.homedir = () => tempHome;
  try {
    withEnv(
      {
        OPENAI_CODEX_API_KEY: null,
        OPENAI_API_KEY: null
      },
      () => {
        const result = resolveOpenAICredentialSource();
        assert.strictEqual(result.source, 'codex_auth_api_key');
        assert.strictEqual(result.credential, 'sk-auth-1122334455');
        assert.strictEqual(result.accountId, 'acct_123456');
      }
    );
  } finally {
    os.homedir = originalHomedir;
    fs.rmSync(tempHome, { recursive: true, force: true });
  }
});

test('model metadata lookup classifies restricted permissions from the OpenAI API', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => ({
    ok: false,
    status: 403,
    json: async () => ({
      error: {
        code: 'insufficient_permissions',
        type: 'permission_error',
        message: 'Missing scopes: api.model.read'
      }
    })
  });
  try {
    const diagnostic = await classifyModelMetadataLookup({
      apiBaseUrl: 'https://api.openai.com/v1',
      source: 'env_api_key',
      credential: 'sk-test',
      credentialPreview: 'sk-t***test',
      organizationId: '',
      projectId: 'proj_123',
      accountId: '',
      authFilePath: '',
      model: 'gpt-5.4'
    });
    assert.strictEqual(diagnostic.modelMetadataLookupSucceeded, false);
    assert.strictEqual(diagnostic.failureClassification, 'restricted_permissions');
  } finally {
    global.fetch = originalFetch;
  }
});

test('local executor fails fast with classified model metadata lookup diagnostics', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-executor-diagnostic-'));
  const repoRoot = path.join(tempDir, 'repo');
  fs.mkdirSync(repoRoot, { recursive: true });

  const executor = new LocalCodexExecutor({ enabled: true, command: 'codex' });
  executor.getStartupDiagnostic = async () => ({
    apiBaseUrl: 'https://api.openai.com/v1',
    authSource: 'env_api_key',
    credentialPreview: 'sk-t***test',
    organizationId: '',
    projectId: 'proj_123',
    accountId: '',
    configuredModelId: 'gpt-5.4',
    modelMetadataLookupSucceeded: false,
    failureClassification: 'restricted_permissions',
    statusCode: 403,
    errorCode: 'insufficient_permissions',
    errorType: 'permission_error',
    errorMessage: 'Missing scopes: api.model.read'
  });

  const result = await executor.execute({
    prompt: 'Do work',
    repoRoot,
    model: 'gpt-5.4',
    taskId: 'task-auth',
    correlationId: 'corr-auth'
  });

  const parsed = JSON.parse(result.text);
  assert.strictEqual(parsed.classification, 'permission_failure');
  assert.strictEqual(parsed.blocker.type, 'restricted_permissions');
  assert.match(parsed.blocker.reason, /could not access the required OpenAI model metadata/i);
  assert.strictEqual(parsed.metadata.executionFailureClassification, 'restricted_permissions');
});

test('startup diagnostics redact secrets and use Codex-specific source labels', async () => {
  const originalFetch = global.fetch;
  global.fetch = async (_url, options) => {
    assert.strictEqual(options.headers.Authorization, 'Bearer sk-codex-1234567890');
    assert.strictEqual(options.headers['OpenAI-Organization'], 'org_codex_123456');
    assert.strictEqual(options.headers['OpenAI-Project'], 'proj_codex_123456');
    return {
      ok: true,
      status: 200,
      json: async () => ({ id: 'gpt-5.4-mini' })
    };
  };
  try {
    await withEnv(
      {
        OPENAI_CODEX_API_KEY: 'sk-codex-1234567890',
        OPENAI_CODEX_ORG_ID: 'org_codex_123456',
        OPENAI_CODEX_PROJECT: 'proj_codex_123456',
        OPENAI_CODEX_BASE_URL: 'https://codex.example.com/v1/',
        OPENAI_CODEX_MODEL: 'gpt-5.4-mini',
        OPENAI_API_KEY: null,
        OPENAI_ORG_ID: null,
        OPENAI_PROJECT: null,
        OPENAI_BASE_URL: null
      },
      async () => {
        const executor = new LocalCodexExecutor({ enabled: true, command: 'codex', diagnosticLogger: null });
        const diagnostic = await executor.getStartupDiagnostic('');
        assert.strictEqual(diagnostic.authSource, 'env_codex_api_key');
        assert.strictEqual(diagnostic.apiBaseUrl, 'https://codex.example.com/v1');
        assert.strictEqual(diagnostic.configuredModelId, 'gpt-5.4-mini');
        assert.strictEqual(diagnostic.modelMetadataLookupSucceeded, true);
        assert.notStrictEqual(diagnostic.credentialPreview, 'sk-codex-1234567890');
        assert.match(diagnostic.credentialPreview, /^sk-c\*\*\*/i);
        assert.notStrictEqual(diagnostic.organizationId, 'org_codex_123456');
        assert.notStrictEqual(diagnostic.projectId, 'proj_codex_123456');
      }
    );
  } finally {
    global.fetch = originalFetch;
  }
});

test('local executor detects file changes made inside the configured workspace even when Codex omits them', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-executor-workspace-'));
  const scriptPath = path.join(tempDir, 'fake-codex.js');
  const repoRoot = path.join(tempDir, 'repo');
  fs.mkdirSync(repoRoot, { recursive: true });
  fs.writeFileSync(path.join(repoRoot, 'README.md'), 'before\n', 'utf8');
  fs.writeFileSync(
    scriptPath,
    [
      'const fs = require("fs");',
      'const path = require("path");',
      'const args = process.argv.slice(2);',
      'const repoRoot = args[args.indexOf("--cd") + 1];',
      'const outputPath = args[args.indexOf("--output-last-message") + 1];',
      'fs.writeFileSync(path.join(repoRoot, "README.md"), "after\\n", "utf8");',
      'fs.writeFileSync(path.join(repoRoot, "created.txt"), "created\\n", "utf8");',
      'const payload = {',
      '  taskId: "task-1",',
      '  agent: "codex",',
      '  outcome: "success",',
      '  summary: "Updated files",',
      '  actionsTaken: ["Edited README"],',
      '  filesCreated: [],',
      '  filesModified: [],',
      '  filesDeleted: [],',
      '  commandsRun: [],',
      '  retryRecommended: false,',
      '  failureReason: "",',
      '  timestamp: new Date().toISOString(),',
      '  correlationId: "corr-1",',
      '  classification: "success",',
      '  repoRoot,',
      '  mode: "active_execution",',
      '  model: "gpt-5.4-mini",',
      '  commandsAttempted: [{ command: "fake", cwd: repoRoot, launched: true, stdoutPresent: false, stderrPresent: false, exitCode: 0, timedOut: false }],',
      '  filesystem: { readAccess: true, writeAccess: true },',
      '  execution: { shellAvailable: true, processExecutionAvailable: true },',
      '  validation: { buildAttempted: false, buildPassed: null, testsAttempted: false, testsPassed: null },',
      '  blocker: null,',
      '  metadata: { executionMode: "active_execution" }',
      '};',
      'fs.writeFileSync(outputPath, JSON.stringify(payload), "utf8");'
    ].join('\n'),
    'utf8'
  );

  const executor = new LocalCodexExecutor({ enabled: true, sandboxMode: 'workspace-write' });
  executor.getStartupDiagnostic = async () => ({
    apiBaseUrl: 'https://api.openai.com/v1',
    authSource: 'env_api_key',
    credentialPreview: 'sk-t***test',
    organizationId: '',
    projectId: '',
    accountId: '',
    configuredModelId: 'gpt-5.4-mini',
    modelMetadataLookupSucceeded: true,
    failureClassification: '',
    statusCode: 200,
    errorCode: '',
    errorType: '',
    errorMessage: ''
  });
  executor.getRuntimeDiagnostic = async () => ({
    authSource: 'env_api_key',
    credentialPreview: 'sk-t***test',
    projectId: '',
    organizationId: '',
    apiBaseUrl: 'https://api.openai.com/v1',
    effectiveModelId: 'gpt-5.4-mini',
    taskRequestedModelId: 'gpt-5.4-mini',
    environmentModelOverride: '',
    metadataLookupSucceededAtRuntime: true,
    metadataLookupStatusCode: 200,
    failureClassification: '',
    codexCommandPreview: 'node fake-codex.js',
    workspaceRoot: repoRoot,
    cwd: repoRoot,
    runId: 'corr-1',
    taskId: 'task-1'
  });
  executor.resolveSpawnSpec = () => ({
    command: process.execPath,
    argsPrefix: [scriptPath],
    displayCommand: process.execPath
  });

  const result = await executor.execute({
    prompt: 'Edit the workspace',
    repoRoot,
    model: 'gpt-5.4-mini',
    taskId: 'task-1',
    correlationId: 'corr-1'
  });

  const parsed = JSON.parse(result.text);
  assert.deepStrictEqual(parsed.filesCreated, ['created.txt']);
  assert.deepStrictEqual(parsed.filesModified, ['README.md']);
  assert.deepStrictEqual(parsed.filesDeleted, []);
  assert.strictEqual(parsed.metadata.workspaceVerified, true);
  assert.strictEqual(parsed.metadata.executorCwd, repoRoot);
  assert.strictEqual(parsed.metadata.noFileChangeReason, undefined);
});

test('local executor uses OPENAI_CODEX_MODEL when no model is passed explicitly', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-executor-model-'));
  const scriptPath = path.join(tempDir, 'fake-codex.js');
  const repoRoot = path.join(tempDir, 'repo');
  fs.mkdirSync(repoRoot, { recursive: true });
  fs.writeFileSync(
    scriptPath,
    [
      'const fs = require("fs");',
      'const args = process.argv.slice(2);',
      'const outputPath = args[args.indexOf("--output-last-message") + 1];',
      'const model = args.includes("--model") ? args[args.indexOf("--model") + 1] : "";',
      'const payload = {',
      '  taskId: "task-model",',
      '  agent: "codex",',
      '  outcome: "success",',
      '  summary: model,',
      '  actionsTaken: [],',
      '  filesCreated: [],',
      '  filesModified: [],',
      '  filesDeleted: [],',
      '  commandsRun: [],',
      '  retryRecommended: false,',
      '  failureReason: "",',
      '  timestamp: new Date().toISOString(),',
      '  correlationId: "corr-model",',
      '  classification: "success",',
      '  repoRoot: args[args.indexOf("--cd") + 1],',
      '  mode: "active_execution",',
      '  model,',
      '  commandsAttempted: [{ command: "fake", cwd: args[args.indexOf("--cd") + 1], launched: true, stdoutPresent: false, stderrPresent: false, exitCode: 0, timedOut: false }],',
      '  filesystem: { readAccess: true, writeAccess: true },',
      '  execution: { shellAvailable: true, processExecutionAvailable: true },',
      '  validation: { buildAttempted: false, buildPassed: null, testsAttempted: false, testsPassed: null },',
      '  blocker: null,',
      '  metadata: {}',
      '};',
      'fs.writeFileSync(outputPath, JSON.stringify(payload), "utf8");'
    ].join('\n'),
    'utf8'
  );

  try {
    await withEnv(
      {
        OPENAI_CODEX_MODEL: 'gpt-5.4-mini'
      },
      async () => {
        const executor = new LocalCodexExecutor({ enabled: true });
        executor.getStartupDiagnostic = async () => ({
          apiBaseUrl: 'https://api.openai.com/v1',
          authSource: 'env_codex_api_key',
          credentialPreview: 'sk-c***7890',
          organizationId: '',
          projectId: '',
          accountId: '',
          configuredModelId: 'gpt-5.4-mini',
          modelMetadataLookupSucceeded: true,
          failureClassification: '',
          statusCode: 200,
          errorCode: '',
          errorType: '',
          errorMessage: ''
        });
        executor.getRuntimeDiagnostic = async () => ({
          authSource: 'env_codex_api_key',
          credentialPreview: 'sk-c***7890',
          projectId: '',
          organizationId: '',
          apiBaseUrl: 'https://api.openai.com/v1',
          effectiveModelId: 'gpt-5.4-mini',
          taskRequestedModelId: '',
          environmentModelOverride: 'gpt-5.4-mini',
          metadataLookupSucceededAtRuntime: true,
          metadataLookupStatusCode: 200,
          failureClassification: '',
          codexCommandPreview: 'node fake-codex.js',
          workspaceRoot: repoRoot,
          cwd: repoRoot,
          runId: 'corr-model',
          taskId: 'task-model'
        });
        executor.resolveSpawnSpec = () => ({
          command: process.execPath,
          argsPrefix: [scriptPath],
          displayCommand: process.execPath
        });

        const result = await executor.execute({
          prompt: 'Use env model',
          repoRoot,
          model: '',
          taskId: 'task-model',
          correlationId: 'corr-model'
        });

        const parsed = JSON.parse(result.text);
        assert.strictEqual(parsed.model, 'gpt-5.4-mini');
        assert.strictEqual(result.metadata.model, 'gpt-5.4-mini');
      }
    );
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('OPENAI_CODEX_MODEL overrides a task-requested model for local Codex execution', async () => {
  try {
    await withEnv(
      {
        OPENAI_CODEX_MODEL: 'gpt-5.4-mini'
      },
      async () => {
        const executor = new LocalCodexExecutor({ enabled: true, diagnosticLogger: null });
        const runtime = await executor.getRuntimeDiagnostic({
          taskRequestedModelId: 'gpt-5.4',
          effectiveModelId: 'gpt-5.4-mini',
          codexCommandPreview: 'codex exec --model gpt-5.4-mini',
          workspaceRoot: 'E:\\repo',
          cwd: 'E:\\repo',
          runId: 'run-1',
          taskId: 'task-1'
        });
        assert.strictEqual(runtime.taskRequestedModelId, 'gpt-5.4');
        assert.strictEqual(runtime.environmentModelOverride, 'gpt-5.4-mini');
        assert.strictEqual(runtime.effectiveModelId, 'gpt-5.4-mini');
      }
    );
  } finally {}
});

test('local executor passes resolved Codex credential and routing env into the spawned codex process', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-executor-env-'));
  const scriptPath = path.join(tempDir, 'fake-codex.js');
  const repoRoot = path.join(tempDir, 'repo');
  fs.mkdirSync(repoRoot, { recursive: true });
  fs.writeFileSync(
    scriptPath,
    [
      'const fs = require("fs");',
      'const args = process.argv.slice(2);',
      'const outputPath = args[args.indexOf("--output-last-message") + 1];',
      'const repoRoot = args[args.indexOf("--cd") + 1];',
      'const payload = {',
      '  taskId: "task-env",',
      '  agent: "codex",',
      '  outcome: "success",',
      '  summary: "env check",',
      '  actionsTaken: [],',
      '  filesCreated: [],',
      '  filesModified: [],',
      '  filesDeleted: [],',
      '  commandsRun: [],',
      '  retryRecommended: false,',
      '  failureReason: "",',
      '  timestamp: new Date().toISOString(),',
      '  correlationId: "corr-env",',
      '  classification: "success",',
      '  repoRoot,',
      '  mode: "active_execution",',
      '  model: args.includes("--model") ? args[args.indexOf("--model") + 1] : "",',
      '  commandsAttempted: [{ command: "fake", cwd: repoRoot, launched: true, stdoutPresent: false, stderrPresent: false, exitCode: 0, timedOut: false }],',
      '  filesystem: { readAccess: true, writeAccess: true },',
      '  execution: { shellAvailable: true, processExecutionAvailable: true },',
      '  validation: { buildAttempted: false, buildPassed: null, testsAttempted: false, testsPassed: null },',
      '  blocker: null,',
      '  metadata: {',
      '    childApiKey: process.env.OPENAI_API_KEY || "",',
      '    childProject: process.env.OPENAI_PROJECT || "",',
      '    childOrg: process.env.OPENAI_ORG_ID || "",',
      '    childBaseUrl: process.env.OPENAI_BASE_URL || "",',
      '    childCodexHome: process.env.CODEX_HOME || ""',
      '  }',
      '};',
      'fs.writeFileSync(outputPath, JSON.stringify(payload), "utf8");'
    ].join('\n'),
    'utf8'
  );

  try {
    await withEnv(
      {
        OPENAI_CODEX_API_KEY: 'sk-codex-1234567890',
        OPENAI_CODEX_PROJECT: 'proj_codex_123456',
        OPENAI_CODEX_ORG_ID: 'org_codex_123456',
        OPENAI_CODEX_BASE_URL: 'https://codex.example.com/v1',
        OPENAI_CODEX_MODEL: 'gpt-5.4-mini',
        OPENAI_API_KEY: 'sk-main-0987654321',
        OPENAI_PROJECT: 'proj_main_654321',
        OPENAI_ORG_ID: 'org_main_654321',
        OPENAI_BASE_URL: 'https://main.example.com/v1'
      },
      async () => {
        const executor = new LocalCodexExecutor({ enabled: true });
        executor.getStartupDiagnostic = async () => ({
          apiBaseUrl: 'https://codex.example.com/v1',
          authSource: 'env_codex_api_key',
          credentialPreview: 'sk-c***7890',
          organizationId: 'org***456',
          projectId: 'pro***456',
          accountId: '',
          configuredModelId: 'gpt-5.4-mini',
          modelMetadataLookupSucceeded: true,
          failureClassification: '',
          statusCode: 200,
          errorCode: '',
          errorType: '',
          errorMessage: ''
        });
        executor.getRuntimeDiagnostic = async () => ({
          authSource: 'env_codex_api_key',
          credentialPreview: 'sk-c***7890',
          projectId: 'pro***456',
          organizationId: 'org***456',
          apiBaseUrl: 'https://codex.example.com/v1',
          effectiveModelId: 'gpt-5.4-mini',
          taskRequestedModelId: '',
          environmentModelOverride: 'gpt-5.4-mini',
          metadataLookupSucceededAtRuntime: true,
          metadataLookupStatusCode: 200,
          failureClassification: '',
          codexCommandPreview: 'node fake-codex.js',
          workspaceRoot: repoRoot,
          cwd: repoRoot,
          runId: 'corr-env',
          taskId: 'task-env'
        });
        executor.resolveSpawnSpec = () => ({
          command: process.execPath,
          argsPrefix: [scriptPath],
          displayCommand: process.execPath
        });

        const result = await executor.execute({
          prompt: 'Check env mapping',
          repoRoot,
          model: '',
          taskId: 'task-env',
          correlationId: 'corr-env'
        });

        const parsed = JSON.parse(result.text);
        assert.strictEqual(parsed.metadata.childApiKey, 'sk-codex-1234567890');
        assert.strictEqual(parsed.metadata.childProject, 'proj_codex_123456');
        assert.strictEqual(parsed.metadata.childOrg, 'org_codex_123456');
        assert.strictEqual(parsed.metadata.childBaseUrl, 'https://codex.example.com/v1');
        assert.ok(String(parsed.metadata.childCodexHome || '').includes('orchestrator-codex-'));
        assert.strictEqual(result.metadata.childEnvAuthSource, 'env_codex_api_key');
        assert.ok(String(result.metadata.childEnvCodexHome || '').includes('orchestrator-codex-'));
        assert.strictEqual(result.metadata.runtimeDiagnostic.taskRequestedModelId, '');
        assert.strictEqual(result.metadata.runtimeDiagnostic.environmentModelOverride, 'gpt-5.4-mini');
        assert.strictEqual(result.metadata.runtimeDiagnostic.runId, 'corr-env');
        assert.ok(Array.isArray(result.metadata.runtimeDiagnostic.spawnArgsPreview));
        assert.ok(!result.metadata.runtimeDiagnostic.spawnArgsPreview.includes('approval_policy="never"'));
      }
    );
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('runtime metadata lookup failure is logged separately from startup success and includes run fields', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-executor-runtime-fail-'));
  const repoRoot = path.join(tempDir, 'repo');
  fs.mkdirSync(repoRoot, { recursive: true });
  const executor = new LocalCodexExecutor({ enabled: true, command: 'codex', diagnosticLogger: null });
  executor.getStartupDiagnostic = async () => ({
    apiBaseUrl: 'https://api.openai.com/v1',
    authSource: 'env_codex_api_key',
    credentialPreview: 'sk-c***7890',
    organizationId: '',
    projectId: 'pro***123',
    accountId: '',
    configuredModelId: 'gpt-5.4-mini',
    modelMetadataLookupSucceeded: true,
    failureClassification: '',
    statusCode: 200,
    errorCode: '',
    errorType: '',
    errorMessage: ''
  });
  executor.getRuntimeDiagnostic = async () => ({
    authSource: 'env_api_key',
    credentialPreview: 'sk-t***test',
    projectId: '',
    organizationId: '',
    apiBaseUrl: 'https://api.openai.com/v1',
    effectiveModelId: 'gpt-5.4-mini',
    taskRequestedModelId: 'gpt-5.4-mini',
    environmentModelOverride: '',
    metadataLookupSucceededAtRuntime: true,
    metadataLookupStatusCode: 200,
    failureClassification: '',
    codexCommandPreview: 'node fake-codex.js',
    workspaceRoot: repoRoot,
    cwd: repoRoot,
    runId: 'corr-2',
    taskId: 'task-2'
  });
  executor.getRuntimeDiagnostic = async () => ({
    authSource: 'env_codex_api_key',
    credentialPreview: 'sk-c***7890',
    projectId: 'pro***123',
    organizationId: '',
    apiBaseUrl: 'https://api.openai.com/v1',
    effectiveModelId: 'gpt-5.4-mini',
    taskRequestedModelId: 'gpt-5.4',
    environmentModelOverride: 'gpt-5.4-mini',
    metadataLookupSucceededAtRuntime: false,
    metadataLookupStatusCode: 403,
    failureClassification: 'restricted_permissions',
    codexCommandPreview: 'codex exec --model gpt-5.4-mini',
    workspaceRoot: repoRoot,
    cwd: repoRoot,
    runId: 'run-runtime',
    taskId: 'task-runtime'
  });

  const result = await executor.execute({
    prompt: 'Do work',
    repoRoot,
    model: 'gpt-5.4',
    taskId: 'task-runtime',
    correlationId: 'corr-runtime',
    runId: 'run-runtime'
  });

  const parsed = JSON.parse(result.text);
  assert.strictEqual(parsed.blocker.type, 'restricted_permissions');
  assert.match(parsed.blocker.reason, /startup metadata lookup succeeded, but runtime lookup failed/i);
  assert.strictEqual(result.metadata.runtimeDiagnostic.runId, 'run-runtime');
  assert.strictEqual(result.metadata.runtimeDiagnostic.taskId, 'task-runtime');
  assert.strictEqual(result.metadata.runtimeDiagnostic.taskRequestedModelId, 'gpt-5.4');
});

test('workspace-write launches use --full-auto when the installed Codex exec help supports it', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-executor-full-auto-'));
  const scriptPath = path.join(tempDir, 'fake-codex.js');
  const repoRoot = path.join(tempDir, 'repo');
  fs.mkdirSync(repoRoot, { recursive: true });
  fs.writeFileSync(
    scriptPath,
    [
      'const fs = require("fs");',
      'const args = process.argv.slice(2);',
      'const outputPath = args[args.indexOf("--output-last-message") + 1];',
      'fs.writeFileSync(outputPath, JSON.stringify({',
      '  taskId: "task-full-auto",',
      '  agent: "codex",',
      '  outcome: "success",',
      '  summary: "ok",',
      '  actionsTaken: [],',
      '  filesCreated: [],',
      '  filesModified: [],',
      '  filesDeleted: [],',
      '  commandsRun: [],',
      '  retryRecommended: false,',
      '  failureReason: "",',
      '  timestamp: new Date().toISOString(),',
      '  correlationId: "corr-full-auto",',
      '  classification: "success",',
      '  repoRoot: process.cwd(),',
      '  mode: "active_execution",',
      '  model: "gpt-5.4-mini",',
      '  commandsAttempted: [],',
      '  filesystem: { readAccess: true, writeAccess: true },',
      '  execution: { shellAvailable: true, processExecutionAvailable: true },',
      '  validation: { buildAttempted: false, buildPassed: null, testsAttempted: false, testsPassed: null },',
      '  blocker: null',
      '}), "utf8");'
    ].join('\n'),
    'utf8'
  );

  const executor = new LocalCodexExecutor({ enabled: true, sandboxMode: 'workspace-write' });
  executor.getStartupDiagnostic = async () => ({
    apiBaseUrl: 'https://api.openai.com/v1',
    authSource: 'env_api_key',
    credentialPreview: 'sk-t***test',
    organizationId: '',
    projectId: '',
    accountId: '',
    configuredModelId: 'gpt-5.4-mini',
    modelMetadataLookupSucceeded: true,
    failureClassification: '',
    statusCode: 200,
    errorCode: '',
    errorType: '',
    errorMessage: ''
  });
  executor.getRuntimeDiagnostic = async () => ({
    authSource: 'env_api_key',
    credentialPreview: 'sk-t***test',
    projectId: '',
    organizationId: '',
    apiBaseUrl: 'https://api.openai.com/v1',
    effectiveModelId: 'gpt-5.4-mini',
    taskRequestedModelId: 'gpt-5.4-mini',
    environmentModelOverride: '',
    metadataLookupSucceededAtRuntime: true,
    metadataLookupStatusCode: 200,
    failureClassification: '',
    codexCommandPreview: 'node fake-codex.js --full-auto',
    requestedSandboxMode: 'workspace-write',
    launchSandboxMode: 'workspace-write-via-full-auto',
    skipGitRepoCheckEnabled: true,
    workspaceRoot: repoRoot,
    cwd: repoRoot,
    runId: 'run-full-auto',
    taskId: 'task-full-auto'
  });
  executor.resolveSpawnSpec = () => ({
    command: process.execPath,
    argsPrefix: [scriptPath],
    displayCommand: process.execPath
  });
  executor.getExecCapabilities = () => ({
    checked: true,
    helpStatus: 0,
    supportsFullAuto: true,
    supportsSandboxFlag: true,
    supportsWorkspaceWrite: true
  });

  const result = await executor.execute({
    prompt: 'Attempt write',
    repoRoot,
    model: 'gpt-5.4-mini',
    taskId: 'task-full-auto',
    correlationId: 'corr-full-auto',
    runId: 'run-full-auto'
  });

  assert.ok(result.metadata.runtimeDiagnostic.spawnArgsPreview.includes('--full-auto'));
  assert.ok(result.metadata.runtimeDiagnostic.spawnArgsPreview.includes('--skip-git-repo-check'));
  assert.ok(!result.metadata.runtimeDiagnostic.spawnArgsPreview.includes('--sandbox'));
  assert.strictEqual(result.metadata.runtimeDiagnostic.requestedSandboxMode, 'workspace-write');
  assert.strictEqual(result.metadata.runtimeDiagnostic.launchSandboxMode, 'workspace-write-via-full-auto');
  assert.strictEqual(result.metadata.runtimeDiagnostic.skipGitRepoCheckEnabled, true);
  assert.strictEqual(result.metadata.skipGitRepoCheckEnabled, true);
});

test('local executor records an explicit no-change reason when Codex completes without workspace edits', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-executor-nochange-'));
  const scriptPath = path.join(tempDir, 'fake-codex.js');
  const repoRoot = path.join(tempDir, 'repo');
  fs.mkdirSync(repoRoot, { recursive: true });
  fs.writeFileSync(path.join(repoRoot, 'README.md'), 'steady\n', 'utf8');
  fs.writeFileSync(
    scriptPath,
    [
      'const fs = require("fs");',
      'const args = process.argv.slice(2);',
      'const repoRoot = args[args.indexOf("--cd") + 1];',
      'const outputPath = args[args.indexOf("--output-last-message") + 1];',
      'const payload = {',
      '  taskId: "task-2",',
      '  agent: "codex",',
      '  outcome: "success",',
      '  summary: "Reviewed workspace",',
      '  actionsTaken: ["Inspected files"],',
      '  filesCreated: [],',
      '  filesModified: [],',
      '  filesDeleted: [],',
      '  commandsRun: [],',
      '  retryRecommended: false,',
      '  failureReason: "",',
      '  timestamp: new Date().toISOString(),',
      '  correlationId: "corr-2",',
      '  classification: "success",',
      '  repoRoot,',
      '  mode: "active_execution",',
      '  model: "gpt-5.4-mini",',
      '  commandsAttempted: [{ command: "fake", cwd: repoRoot, launched: true, stdoutPresent: false, stderrPresent: false, exitCode: 0, timedOut: false }],',
      '  filesystem: { readAccess: true, writeAccess: true },',
      '  execution: { shellAvailable: true, processExecutionAvailable: true },',
      '  validation: { buildAttempted: false, buildPassed: null, testsAttempted: false, testsPassed: null },',
      '  blocker: null,',
      '  metadata: { executionMode: "active_execution" }',
      '};',
      'fs.writeFileSync(outputPath, JSON.stringify(payload), "utf8");'
    ].join('\n'),
    'utf8'
  );

  const executor = new LocalCodexExecutor({ enabled: true });
  executor.getStartupDiagnostic = async () => ({
    apiBaseUrl: 'https://api.openai.com/v1',
    authSource: 'env_api_key',
    credentialPreview: 'sk-t***test',
    organizationId: '',
    projectId: '',
    accountId: '',
    configuredModelId: 'gpt-5.4-mini',
    modelMetadataLookupSucceeded: true,
    failureClassification: '',
    statusCode: 200,
    errorCode: '',
    errorType: '',
    errorMessage: ''
  });
  executor.getRuntimeDiagnostic = async () => ({
    authSource: 'env_api_key',
    credentialPreview: 'sk-t***test',
    projectId: '',
    organizationId: '',
    apiBaseUrl: 'https://api.openai.com/v1',
    effectiveModelId: 'gpt-5.4-mini',
    taskRequestedModelId: 'gpt-5.4-mini',
    environmentModelOverride: '',
    metadataLookupSucceededAtRuntime: true,
    metadataLookupStatusCode: 200,
    failureClassification: '',
    codexCommandPreview: 'node fake-codex.js',
    workspaceRoot: repoRoot,
    cwd: repoRoot,
    runId: 'corr-3',
    taskId: 'task-3'
  });
  executor.resolveSpawnSpec = () => ({
    command: process.execPath,
    argsPrefix: [scriptPath],
    displayCommand: process.execPath
  });

  const result = await executor.execute({
    prompt: 'Inspect only',
    repoRoot,
    model: 'gpt-5.4-mini',
    taskId: 'task-2',
    correlationId: 'corr-2'
  });

  const parsed = JSON.parse(result.text);
  assert.deepStrictEqual(parsed.filesCreated, []);
  assert.deepStrictEqual(parsed.filesModified, []);
  assert.deepStrictEqual(parsed.filesDeleted, []);
  assert.match(parsed.metadata.noFileChangeReason, /completed without creating, modifying, or deleting files/i);
});

test('local executor surfaces workspace write blockers with a concrete reason', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-executor-blocked-'));
  const scriptPath = path.join(tempDir, 'fake-codex.js');
  const repoRoot = path.join(tempDir, 'repo');
  fs.mkdirSync(repoRoot, { recursive: true });
  fs.writeFileSync(
    scriptPath,
    [
      'process.stderr.write("sandbox blocked writes: read-only workspace");',
      'process.exit(1);'
    ].join('\n'),
    'utf8'
  );

  const executor = new LocalCodexExecutor({ enabled: true });
  executor.getStartupDiagnostic = async () => ({
    apiBaseUrl: 'https://api.openai.com/v1',
    authSource: 'env_api_key',
    credentialPreview: 'sk-t***test',
    organizationId: '',
    projectId: '',
    accountId: '',
    configuredModelId: 'gpt-5.4-mini',
    modelMetadataLookupSucceeded: true,
    failureClassification: '',
    statusCode: 200,
    errorCode: '',
    errorType: '',
    errorMessage: ''
  });
  executor.getRuntimeDiagnostic = async () => ({
    authSource: 'env_api_key',
    credentialPreview: 'sk-t***test',
    projectId: '',
    organizationId: '',
    apiBaseUrl: 'https://api.openai.com/v1',
    effectiveModelId: 'gpt-5.4-mini',
    taskRequestedModelId: 'gpt-5.4-mini',
    environmentModelOverride: '',
    metadataLookupSucceededAtRuntime: true,
    metadataLookupStatusCode: 200,
    failureClassification: '',
    codexCommandPreview: 'node fake-codex.js',
    workspaceRoot: repoRoot,
    cwd: repoRoot,
    runId: 'corr-3',
    taskId: 'task-3'
  });
  executor.resolveSpawnSpec = () => ({
    command: process.execPath,
    argsPrefix: [scriptPath],
    displayCommand: process.execPath
  });

  const result = await executor.execute({
    prompt: 'Attempt write',
    repoRoot,
    model: 'gpt-5.4-mini',
    taskId: 'task-3',
    correlationId: 'corr-3'
  });

  const parsed = JSON.parse(result.text);
  assert.strictEqual(parsed.classification, 'permission_failure');
  assert.strictEqual(parsed.blocker.type, 'workspace_write_blocked');
  assert.match(parsed.blocker.reason, /could not write inside the configured workspace/i);
  assert.match(parsed.metadata.writeFailureReason, /could not write inside the configured workspace/i);
});
