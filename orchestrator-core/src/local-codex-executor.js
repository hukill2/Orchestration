const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const DEFAULT_ANTHROPIC_BASE_URL = 'https://api.anthropic.com/v1';

function toBool(value, fallback = false) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  return String(value).trim().toLowerCase() === 'true';
}

function safeJsonParse(value, fallback = null) {
  try {
    return JSON.parse(value);
  } catch (_error) {
    return fallback;
  }
}

function redactSecret(value = '') {
  const normalized = String(value ?? '').trim();
  if (!normalized) {
    return '';
  }
  if (normalized.length <= 8) {
    return `${normalized.slice(0, 2)}***${normalized.slice(-1)}`;
  }
  return `${normalized.slice(0, 4)}***${normalized.slice(-4)}`;
}

function redactIdentifier(value = '') {
  const normalized = String(value ?? '').trim();
  if (!normalized) {
    return '';
  }
  if (normalized.length <= 6) {
    return `${normalized.slice(0, 1)}***${normalized.slice(-1)}`;
  }
  return `${normalized.slice(0, 3)}***${normalized.slice(-3)}`;
}

function normalizeBaseUrl(value = '') {
  const normalized = String(value ?? '').trim();
  return (normalized || DEFAULT_ANTHROPIC_BASE_URL).replace(/\/+$/, '');
}

function getFirstEnvValue(...names) {
  for (const name of names) {
    const value = String(process.env[name] ?? '').trim();
    if (value) {
      return value;
    }
  }
  return '';
}

function getClaudeAuthFilePath() {
  return path.join(os.homedir(), '.claude', 'credentials.json');
}

function readClaudeAuthFile() {
  try {
    const authPath = getClaudeAuthFilePath();
    if (!fs.existsSync(authPath)) {
      return null;
    }
    return safeJsonParse(fs.readFileSync(authPath, 'utf8'), null);
  } catch (_error) {
    return null;
  }
}

function resolveAnthropicCredentialSource() {
  // 1. Explicit Anthropic API key in env
  const envApiKey = String(process.env.ANTHROPIC_API_KEY ?? '').trim();
  if (envApiKey) {
    return {
      source: 'env_api_key',
      credential: envApiKey,
      credentialPreview: redactSecret(envApiKey),
      authFilePath: '',
      accountId: ''
    };
  }

  // 2. Claude Code OAuth token from ~/.claude/credentials.json (set by `claude auth login`)
  const authFile = readClaudeAuthFile();
  const oauthToken = String(authFile?.oauth_token ?? authFile?.access_token ?? '').trim();
  if (oauthToken) {
    return {
      source: 'claude_auth_oauth',
      credential: oauthToken,
      credentialPreview: redactSecret(oauthToken),
      authFilePath: getClaudeAuthFilePath(),
      accountId: String(authFile?.account_id ?? '').trim()
    };
  }

  return {
    source: 'none',
    credential: '',
    credentialPreview: '',
    authFilePath: authFile ? getClaudeAuthFilePath() : '',
    accountId: ''
  };
}

function buildAnthropicDiagnosticConfig(model = '') {
  const credential = resolveAnthropicCredentialSource();
  const configuredModelId = String(model ?? '').trim() || getFirstEnvValue('CLAUDE_CODE_MODEL', 'ANTHROPIC_MODEL');
  return {
    apiBaseUrl: normalizeBaseUrl(getFirstEnvValue('ANTHROPIC_BASE_URL')),
    organizationId: '',
    projectId: '',
    model: configuredModelId,
    ...credential
  };
}

function buildClaudeChildEnv(config = {}, baseEnv = process.env, options = {}) {
  const env = { ...baseEnv };
  if (config.source === 'env_api_key' && config.credential) {
    env.ANTHROPIC_API_KEY = String(config.credential ?? '').trim();
  }
  // When ORCHESTRATOR_CLAUDE_EXECUTOR_USE_OAUTH=true, strip the API key from the child
  // environment so Claude Code falls back to its OAuth session (set via `claude auth login`).
  // The HTTP adapter reads ANTHROPIC_API_KEY directly from process.env and is unaffected.
  if (String(baseEnv.ORCHESTRATOR_CLAUDE_EXECUTOR_USE_OAUTH ?? '').trim().toLowerCase() === 'true') {
    delete env.ANTHROPIC_API_KEY;
  }
  // The Claude Code CLI's built-in Anthropic SDK uses https://api.anthropic.com as its base
  // and appends /v1/<endpoint> itself. If ANTHROPIC_BASE_URL already includes /v1 (as this
  // project's HTTP adapter expects), passing it to the CLI child produces a double-/v1 URL.
  // Remove it unconditionally so the CLI always uses its correct built-in default.
  // Custom/proxy endpoints can be set via a separate CLAUDE_CODE_BASE_URL var if needed.
  delete env.ANTHROPIC_BASE_URL;
  // Disable interactive prompts for non-interactive use
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
  return env;
}

function buildRuntimeDiagnosticSummary({
  config = {},
  taskRequestedModelId = '',
  environmentModelOverride = '',
  claudeCommandPreview = '',
  workspaceRoot = '',
  cwd = '',
  runId = '',
  taskId = ''
} = {}) {
  return {
    authSource: config.source || 'none',
    credentialPreview: config.credentialPreview || '',
    apiBaseUrl: config.apiBaseUrl || DEFAULT_ANTHROPIC_BASE_URL,
    effectiveModelId: config.model || '',
    taskRequestedModelId: String(taskRequestedModelId || '').trim(),
    environmentModelOverride: String(environmentModelOverride || '').trim(),
    claudeCommandPreview,
    spawnCommand: '',
    spawnArgsPreview: [],
    workspaceRoot,
    cwd,
    runId,
    taskId
  };
}

async function classifyCredentialCheck(config) {
  // For Claude Code (OAuth login), credential presence is sufficient — no API ping needed.
  // For ANTHROPIC_API_KEY, we accept it as-is (Anthropic has no public model-list endpoint requiring auth).
  const diagnostic = {
    apiBaseUrl: config.apiBaseUrl,
    authSource: config.source,
    credentialPreview: config.credentialPreview,
    configuredModelId: config.model,
    modelMetadataLookupSucceeded: false,
    failureClassification: 'unknown',
    statusCode: null,
    errorCode: '',
    errorType: '',
    errorMessage: ''
  };

  if (!config.credential && config.source !== 'claude_auth_oauth') {
    diagnostic.failureClassification = 'invalid_key';
    diagnostic.errorMessage = 'No ANTHROPIC_API_KEY or Claude Code OAuth session is available to the local executor.';
    return diagnostic;
  }

  if (!config.model) {
    diagnostic.failureClassification = 'model_unavailable';
    diagnostic.errorMessage = 'No Claude Code model ID was configured for execution.';
    return diagnostic;
  }

  // Credential is present — mark as succeeded (actual auth errors surface at execution time)
  diagnostic.modelMetadataLookupSucceeded = true;
  diagnostic.failureClassification = '';
  return diagnostic;
}

// Keep old name as alias so callers below still work
const classifyModelMetadataLookup = classifyCredentialCheck;

function mapDiagnosticToExecutionFailure(diagnostic = {}) {
  const classification = diagnostic.failureClassification || 'unknown';
  if (classification === 'invalid_key') {
    return {
      classification: 'permission_failure',
      blockerType: 'invalid_key',
      reason: 'Local Claude Code executor could not authenticate: no ANTHROPIC_API_KEY or Claude Code OAuth session found.',
      failureClassification: classification
    };
  }
  if (classification === 'restricted_permissions') {
    return {
      classification: 'permission_failure',
      blockerType: 'restricted_permissions',
      reason: 'Local Claude Code executor credential does not have permission to use the configured model.',
      failureClassification: classification
    };
  }
  if (classification === 'model_unavailable') {
    return {
      classification: 'validation_failure',
      blockerType: 'model_unavailable',
      reason: 'Local Claude Code executor is configured with a model that is unavailable.',
      failureClassification: classification
    };
  }
  return {
    classification: 'session_unhealthy',
    blockerType: 'credential_check_failed',
    reason: 'Local Claude Code executor failed credential check before execution.',
    failureClassification: classification
  };
}

function buildExecutionSchema() {
  return {
    type: 'object',
    additionalProperties: true,
    required: [
      'taskId',
      'agent',
      'outcome',
      'summary',
      'actionsTaken',
      'filesCreated',
      'filesModified',
      'filesDeleted',
      'commandsRun',
      'retryRecommended',
      'failureReason',
      'timestamp',
      'correlationId',
      'classification',
      'repoRoot',
      'mode',
      'model',
      'commandsAttempted',
      'filesystem',
      'execution',
      'validation',
      'blocker'
    ],
    properties: {
      taskId: { type: 'string' },
      agent: { type: 'string', enum: ['claude', 'claude-code'] },
      outcome: { type: 'string', enum: ['success', 'failed', 'blocked', 'needs_approval', 'dry_run'] },
      summary: { type: 'string' },
      actionsTaken: { type: 'array', items: { type: 'string' } },
      filesCreated: { type: 'array', items: { type: 'string' } },
      filesModified: { type: 'array', items: { type: 'string' } },
      filesDeleted: { type: 'array', items: { type: 'string' } },
      commandsRun: { type: 'array', items: { type: 'string' } },
      retryRecommended: { type: 'boolean' },
      failureReason: { type: 'string' },
      timestamp: { type: 'string' },
      correlationId: { type: 'string' },
      classification: {
        type: 'string',
        enum: [
          'success',
          'partial_success',
          'environment_failure',
          'permission_failure',
          'session_unhealthy',
          'repo_not_found',
          'validation_failure',
          'advisory_drift',
          'policy_blocked'
        ]
      },
      repoRoot: { type: 'string' },
      mode: { type: 'string' },
      model: { type: 'string' },
      commandsAttempted: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: true,
          required: ['command', 'cwd', 'launched', 'stdoutPresent', 'stderrPresent', 'exitCode', 'timedOut'],
          properties: {
            command: { type: 'string' },
            cwd: { type: 'string' },
            launched: { type: 'boolean' },
            stdoutPresent: { type: 'boolean' },
            stderrPresent: { type: 'boolean' },
            exitCode: { type: ['number', 'null'] },
            timedOut: { type: 'boolean' }
          }
        }
      },
      filesystem: {
        type: 'object',
        additionalProperties: true,
        required: ['readAccess', 'writeAccess'],
        properties: {
          readAccess: { type: 'boolean' },
          writeAccess: { type: 'boolean' }
        }
      },
      execution: {
        type: 'object',
        additionalProperties: true,
        required: ['shellAvailable', 'processExecutionAvailable'],
        properties: {
          shellAvailable: { type: 'boolean' },
          processExecutionAvailable: { type: 'boolean' }
        }
      },
      validation: {
        type: 'object',
        additionalProperties: true,
        required: ['buildAttempted', 'buildPassed', 'testsAttempted', 'testsPassed'],
        properties: {
          buildAttempted: { type: 'boolean' },
          buildPassed: { type: ['boolean', 'null'] },
          testsAttempted: { type: 'boolean' },
          testsPassed: { type: ['boolean', 'null'] }
        }
      },
      blocker: {
        anyOf: [
          { type: 'null' },
          {
            type: 'object',
            additionalProperties: true,
            required: ['type', 'reason', 'evidence'],
            properties: {
              type: { type: 'string' },
              reason: { type: 'string' },
              evidence: { type: 'array', items: { type: 'string' } }
            }
          }
        ]
      }
    }
  };
}

function truncate(value, limit = 1200) {
  const normalized = String(value ?? '');
  return normalized.length > limit ? `${normalized.slice(0, limit)}...` : normalized;
}

function classifyExecutionFailure(execution = {}, timeoutMs = 0) {
  const stderr = String(execution.stderr ?? '');
  if (execution.timedOut) {
    return {
      classification: 'environment_failure',
      blockerType: 'executor_timeout',
      reason: `Local Claude Code executor timed out after ${timeoutMs}ms.`,
      failureClassification: 'unknown'
    };
  }
  if (/not a trusted workspace|trusted workspace|workspace is not trusted|trust this workspace/i.test(stderr)) {
    return {
      classification: 'permission_failure',
      blockerType: 'workspace_not_trusted',
      reason: 'Local Claude Code executor could not run because the workspace is not trusted.',
      failureClassification: 'workspace_not_trusted'
    };
  }
  if (/git repo check|repository check|not a git repository|git repository required/i.test(stderr)) {
    return {
      classification: 'permission_failure',
      blockerType: 'git_repo_check_blocked',
      reason: 'Local Claude Code executor was blocked by a repository trust or git-repo check.',
      failureClassification: 'git_repo_check_blocked'
    };
  }
  if (/403 Forbidden/i.test(stderr) || /insufficient permissions/i.test(stderr) || /Missing scopes:/i.test(stderr)) {
    return {
      classification: 'permission_failure',
      blockerType: 'restricted_permissions',
      reason: 'Local Claude Code executor does not have permission to perform the requested operation.',
      failureClassification: 'restricted_permissions'
    };
  }
  if (/401 Unauthorized/i.test(stderr) || /invalid[_ -]?api[_ -]?key/i.test(stderr) || /authentication/i.test(stderr)) {
    return {
      classification: 'permission_failure',
      blockerType: 'invalid_key',
      reason: 'Local Claude Code executor could not authenticate with the configured Anthropic credential.',
      failureClassification: 'invalid_key'
    };
  }
  if (/model[_ -]?not[_ -]?found|does not exist|unknown model|not available/i.test(stderr)) {
    return {
      classification: 'validation_failure',
      blockerType: 'model_unavailable',
      reason: 'Local Claude Code executor is configured with a model that is unavailable.',
      failureClassification: 'model_unavailable'
    };
  }
  if (/EPERM|EACCES|permission denied/i.test(stderr)) {
    return {
      classification: 'permission_failure',
      blockerType: 'workspace_write_blocked',
      reason: 'Local Claude Code executor could not write inside the configured workspace.',
      failureClassification: 'workspace_write_blocked'
    };
  }
  if (/ENOENT|no such file or directory|cannot find the path/i.test(stderr)) {
    return {
      classification: 'repo_not_found',
      blockerType: 'workspace_path_invalid',
      reason: 'Local Claude Code executor could not resolve a required workspace path.',
      failureClassification: 'unknown'
    };
  }
  return {
    classification: 'session_unhealthy',
    blockerType: 'executor_failed',
    reason: 'Local Claude Code executor failed before returning a structured result.',
    failureClassification: 'unknown'
  };
}

function dedupe(items = []) {
  return Array.from(new Set(items.filter(Boolean)));
}

function safeRelativePath(rootPath, targetPath) {
  try {
    const relative = path.relative(rootPath, targetPath);
    if (!relative || relative === '') {
      return '';
    }
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      return '';
    }
    return relative.split(path.sep).join('/');
  } catch (_error) {
    return '';
  }
}

const SNAPSHOT_IGNORE_NAMES = new Set([
  '.git',
  'node_modules',
  '.next',
  '.nuxt',
  'dist',
  'build',
  'out',
  '.cache',
  '.turbo',
  '.parcel-cache',
  'coverage',
  '.nyc_output',
  '__pycache__',
  '.pytest_cache',
  '.venv',
  'venv',
  '.tox',
  'target',   // Rust/Java build output
  '.gradle',
  '.idea',
  '.vscode'
]);

function collectWorkspaceSnapshot(rootPath, options = {}) {
  const ignoreNames = new Set([
    ...SNAPSHOT_IGNORE_NAMES,
    ...(options.ignoreNames ?? [])
  ]);
  const snapshot = new Map();
  const maxEntries = Number(options.maxEntries ?? 20000);
  const stack = [rootPath];

  while (stack.length > 0) {
    const current = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch (_error) {
      continue;
    }
    for (const entry of entries) {
      if (ignoreNames.has(entry.name)) {
        continue;
      }
      const fullPath = path.join(current, entry.name);
      const relativePath = safeRelativePath(rootPath, fullPath);
      if (!relativePath) {
        continue;
      }
      if (entry.isDirectory()) {
        stack.push(fullPath);
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      try {
        const stats = fs.statSync(fullPath);
        snapshot.set(relativePath, {
          size: stats.size,
          mtimeMs: stats.mtimeMs
        });
      } catch (_error) {
        continue;
      }
      if (snapshot.size >= maxEntries) {
        return {
          files: snapshot,
          truncated: true
        };
      }
    }
  }

  return {
    files: snapshot,
    truncated: false
  };
}

function diffWorkspaceSnapshots(beforeSnapshot, afterSnapshot) {
  const created = [];
  const modified = [];
  const deleted = [];

  for (const [filePath, afterEntry] of afterSnapshot.files.entries()) {
    const beforeEntry = beforeSnapshot.files.get(filePath);
    if (!beforeEntry) {
      created.push(filePath);
      continue;
    }
    if (beforeEntry.size !== afterEntry.size || beforeEntry.mtimeMs !== afterEntry.mtimeMs) {
      modified.push(filePath);
    }
  }

  for (const filePath of beforeSnapshot.files.keys()) {
    if (!afterSnapshot.files.has(filePath)) {
      deleted.push(filePath);
    }
  }

  return {
    filesCreated: created,
    filesModified: modified,
    filesDeleted: deleted,
    truncated: Boolean(beforeSnapshot.truncated || afterSnapshot.truncated),
    beforeCount: beforeSnapshot.files.size,
    afterCount: afterSnapshot.files.size
  };
}

function mergeFileLists(...groups) {
  return dedupe(groups.flatMap((group) => (Array.isArray(group) ? group : [])));
}

const FILE_LIST_REPORT_CAP = 50;

/**
 * Trims a file list to at most FILE_LIST_REPORT_CAP entries.
 * When the list is longer, the last entry is replaced with a summary string
 * so callers know the full count without storing thousands of paths.
 */
function capFileList(files, label = 'file') {
  if (!Array.isArray(files) || files.length <= FILE_LIST_REPORT_CAP) {
    return files;
  }
  const kept = files.slice(0, FILE_LIST_REPORT_CAP - 1);
  const remaining = files.length - kept.length;
  kept.push(`... and ${remaining} more ${label}s (omitted from report)`);
  return kept;
}

function looksLikePath(command = '') {
  return path.isAbsolute(command) || command.includes('\\') || command.includes('/');
}

function expandWindowsClaudeCandidates(command = '') {
  if (!/^claude(?:\.(?:exe|cmd|bat|ps1))?$/i.test(path.basename(command))) {
    return [];
  }
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const candidates = [
    // Claude Code npm global install locations
    path.join(localAppData, 'Microsoft', 'WindowsApps', 'claude.exe'),
    path.join(localAppData, 'Microsoft', 'WindowsApps', 'claude.cmd'),
    // npm global bin (nvm4w / node)
    'C:\\nvm4w\\nodejs\\claude.cmd',
    'C:\\nvm4w\\nodejs\\claude.ps1',
    // Standard npm global
    path.join(appData, 'npm', 'claude.cmd'),
    path.join(appData, 'npm', 'claude.ps1')
  ];
  return candidates;
}

// Keep old name as alias for resolveSpawnSpec which calls it
const expandWindowsCodexCandidates = expandWindowsClaudeCandidates;

function pickPreferredWindowsCommand(candidates = []) {
  const existing = dedupe(candidates).filter((candidate) => {
    try {
      return fs.existsSync(candidate);
    } catch (_error) {
      return false;
    }
  });
  if (existing.length === 0) {
    return null;
  }
  const score = (candidate) => {
    const ext = path.extname(candidate).toLowerCase();
    if (ext === '.exe') return 0;
    if (ext === '.cmd') return 1;
    if (ext === '.bat') return 2;
    if (ext === '.ps1') return 3;
    return 4;
  };
  existing.sort((left, right) => score(left) - score(right));
  return existing[0];
}

function tryResolveNodeShim(target = '') {
  const normalizedTarget = String(target ?? '').trim();
  if (!normalizedTarget || path.extname(normalizedTarget).toLowerCase() !== '.cmd') {
    return null;
  }
  try {
    const content = fs.readFileSync(normalizedTarget, 'utf8');
    const match = content.match(/"(%dp0%\\[^"]+?\.js)"/i);
    if (!match) {
      return null;
    }
    const relativeScript = match[1].replace(/%dp0%\\/gi, '').replace(/\\/g, path.sep);
    const scriptPath = path.join(path.dirname(normalizedTarget), relativeScript);
    const nodePath = path.join(path.dirname(normalizedTarget), 'node.exe');
    return {
      command: fs.existsSync(nodePath) ? nodePath : process.execPath,
      argsPrefix: [scriptPath],
      displayCommand: `${fs.existsSync(nodePath) ? nodePath : process.execPath} ${scriptPath}`,
      launchStrategy: 'node_shim'
    };
  } catch (_error) {
    return null;
  }
}

function buildBlockedExecutionResult({
  taskId = '',
  repoRoot = '',
  model = '',
  mode = 'active_execution_required',
  correlationId = '',
  classification = 'environment_failure',
  blockerType = 'execution_unavailable',
  reason = '',
  evidence = [],
  command = 'claude -p'
}) {
  const now = new Date().toISOString();
  return {
    taskId,
    agent: 'claude-code',
    outcome: 'failed',
    summary: reason,
    actionsTaken: ['Execution blocked before Claude Code could modify the workspace'],
    filesCreated: [],
    filesModified: [],
    filesDeleted: [],
    commandsRun: [],
    retryRecommended: false,
    failureReason: reason,
    timestamp: now,
    correlationId,
    classification,
    repoRoot,
    mode,
    model,
    commandsAttempted: [
      {
        command,
        cwd: repoRoot,
        launched: false,
        stdoutPresent: false,
        stderrPresent: false,
        exitCode: null,
        timedOut: false
      }
    ],
    filesystem: {
      readAccess: false,
      writeAccess: false
    },
    execution: {
      shellAvailable: false,
      processExecutionAvailable: false
    },
    validation: {
      buildAttempted: false,
      buildPassed: null,
      testsAttempted: false,
      testsPassed: null
    },
    blocker: {
      type: blockerType,
      reason,
      evidence
    }
  };
}

class LocalCodexExecutor {
  constructor(options = {}) {
    this.command = options.command ?? process.env.ORCHESTRATOR_CLAUDE_EXECUTOR_COMMAND ?? 'claude';
    this.enabled = options.enabled ?? toBool(process.env.ORCHESTRATOR_CODEX_EXECUTOR_ENABLED, true);
    this.timeoutMs = Number(options.timeoutMs ?? process.env.ORCHESTRATOR_CLAUDE_EXECUTOR_TIMEOUT_MS ?? 20 * 60 * 1000);
    // allowedTools controls what Claude Code can do in non-interactive mode
    this.allowedTools = options.allowedTools ?? process.env.ORCHESTRATOR_CLAUDE_ALLOWED_TOOLS ?? 'Edit,Write,Read,Bash,Glob,Grep';
    this.maxTurns = Number(options.maxTurns ?? process.env.ORCHESTRATOR_CLAUDE_MAX_TURNS ?? 20);
    this.extraArgs = Array.isArray(options.extraArgs) ? [...options.extraArgs] : [];
    this.diagnosticLogger = options.diagnosticLogger ?? console;
    this.diagnosticCache = new Map();
    this.execCapabilityCache = new Map();
  }

  async getStartupDiagnostic(model = '') {
    const config = buildAnthropicDiagnosticConfig(model);
    const cacheKey = JSON.stringify({
      apiBaseUrl: config.apiBaseUrl,
      source: config.source,
      credentialPreview: config.credentialPreview,
      organizationId: config.organizationId,
      projectId: config.projectId,
      accountId: config.accountId,
      model: config.model
    });
    if (this.diagnosticCache.has(cacheKey)) {
      return this.diagnosticCache.get(cacheKey);
    }
    const diagnostic = await classifyModelMetadataLookup(config);
    const summary = {
      apiBaseUrl: diagnostic.apiBaseUrl,
      authSource: diagnostic.authSource,
      credentialPreview: diagnostic.credentialPreview,
      organizationId: redactIdentifier(diagnostic.organizationId),
      projectId: redactIdentifier(diagnostic.projectId),
      accountId: redactIdentifier(diagnostic.accountId),
      configuredModelId: diagnostic.configuredModelId,
      modelMetadataLookupSucceeded: diagnostic.modelMetadataLookupSucceeded,
      failureClassification: diagnostic.failureClassification || '',
      statusCode: diagnostic.statusCode,
      errorCode: diagnostic.errorCode,
      errorType: diagnostic.errorType,
      errorMessage: diagnostic.errorMessage
    };
    this.diagnosticCache.set(cacheKey, summary);
    return summary;
  }

  async logStartupDiagnostic(model = '') {
    const summary = await this.getStartupDiagnostic(model);
    const logger = this.diagnosticLogger;
    if (logger && typeof logger.info === 'function') {
      logger.info('[local-claude-executor] startup diagnostic', summary);
    } else if (logger && typeof logger.log === 'function') {
      logger.log('[local-claude-executor] startup diagnostic', summary);
    }
    return summary;
  }

  async getRuntimeDiagnostic({
    taskRequestedModelId = '',
    effectiveModelId = '',
    claudeCommandPreview = '',
    workspaceRoot = '',
    cwd = '',
    runId = '',
    taskId = ''
  } = {}) {
    const config = buildAnthropicDiagnosticConfig(effectiveModelId);
    return buildRuntimeDiagnosticSummary({
      config,
      taskRequestedModelId,
      environmentModelOverride: getFirstEnvValue('CLAUDE_CODE_MODEL', 'ANTHROPIC_MODEL'),
      claudeCommandPreview,
      workspaceRoot,
      cwd,
      runId,
      taskId
    });
  }

  logDiagnostic(prefix, summary) {
    const logger = this.diagnosticLogger;
    if (logger && typeof logger.info === 'function') {
      logger.info(prefix, summary);
    } else if (logger && typeof logger.log === 'function') {
      logger.log(prefix, summary);
    }
  }

  getExecCapabilities(spawnSpec = this.resolveSpawnSpec()) {
    const cacheKey = JSON.stringify({
      command: spawnSpec.command,
      argsPrefix: spawnSpec.argsPrefix,
      displayCommand: spawnSpec.displayCommand
    });
    if (this.execCapabilityCache.has(cacheKey)) {
      return this.execCapabilityCache.get(cacheKey);
    }

    let helpText = '';
    let status = null;
    try {
      const result = spawnSync(spawnSpec.command, [...spawnSpec.argsPrefix, 'exec', '--help'], {
        encoding: 'utf8',
        windowsHide: true
      });
      helpText = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      status = result.status;
    } catch (_error) {
      helpText = '';
      status = null;
    }

    const capabilities = {
      checked: true,
      helpStatus: status,
      supportsFullAuto: /--full-auto\b/i.test(helpText),
      supportsSandboxFlag: /--sandbox\b/i.test(helpText),
      supportsWorkspaceWrite: /workspace-write/i.test(helpText)
    };
    this.execCapabilityCache.set(cacheKey, capabilities);
    return capabilities;
  }

  resolveSpawnSpec() {
    const configured = String(this.command ?? '').trim();
    if (!configured) {
      return {
        command: configured,
        argsPrefix: [],
        displayCommand: configured
      };
    }

    if (process.platform !== 'win32') {
      return {
        command: configured,
        argsPrefix: [],
        displayCommand: configured
      };
    }

    const candidates = [];
    if (looksLikePath(configured)) {
      candidates.push(configured);
    } else {
      candidates.push(configured);
      if (!path.extname(configured)) {
        candidates.push(`${configured}.exe`, `${configured}.cmd`, `${configured}.bat`, `${configured}.ps1`);
      }
      try {
        const whereResult = spawnSync('where.exe', [configured], {
          encoding: 'utf8',
          windowsHide: true
        });
        const resolved = String(whereResult.stdout ?? '')
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean);
        candidates.push(...resolved);
      } catch (_error) {}
      candidates.push(...expandWindowsCodexCandidates(configured));
    }

    const resolved = pickPreferredWindowsCommand(candidates);
    const target = resolved || configured;
    const ext = path.extname(target).toLowerCase();
    if (ext === '.cmd' || ext === '.bat') {
      const shim = tryResolveNodeShim(target);
      if (shim) {
        return shim;
      }
      return {
        command: process.env.ComSpec || 'cmd.exe',
        argsPrefix: ['/d', '/s', '/c', target],
        displayCommand: target,
        launchStrategy: 'cmd_wrapper'
      };
    }
    if (ext === '.ps1') {
      return {
        command: 'powershell.exe',
        argsPrefix: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', target],
        displayCommand: target,
        launchStrategy: 'powershell_wrapper'
      };
    }
    return {
      command: target,
      argsPrefix: [],
      displayCommand: target,
      launchStrategy: 'direct'
    };
  }

  isAvailable() {
    return Boolean(this.enabled && String(this.command ?? '').trim());
  }

  async execute({ prompt, repoRoot, model, taskId, correlationId, runId }) {
    const requestedModel = String(model ?? '').trim();
    const environmentModelOverride = getFirstEnvValue('CLAUDE_CODE_MODEL', 'ANTHROPIC_MODEL');
    const effectiveModel = environmentModelOverride || requestedModel;
    if (!this.isAvailable()) {
      return {
        text: JSON.stringify(
          buildBlockedExecutionResult({
            taskId,
            repoRoot,
            model: effectiveModel,
            correlationId,
            blockerType: 'executor_disabled',
            reason: 'Local Claude Code executor is disabled.',
            evidence: ['ORCHESTRATOR_CODEX_EXECUTOR_ENABLED is false or no claude command is configured']
          })
        ),
        summary: 'Local Claude Code executor is disabled.',
        provider: 'local-claude-cli',
        targetProfile: 'executor',
        status: 'blocked',
        metadata: { executorCommand: this.command, repoRoot, model: effectiveModel }
      };
    }

    if (!repoRoot || !fs.existsSync(repoRoot)) {
      const blocked = buildBlockedExecutionResult({
        taskId,
        repoRoot,
        model: effectiveModel,
        correlationId,
        classification: 'repo_not_found',
        blockerType: 'repo_not_found',
        reason: 'The configured repo root does not exist.',
        evidence: [repoRoot || 'No repo root was provided to the executor']
      });
      return {
        text: JSON.stringify(blocked),
        summary: blocked.summary,
        provider: 'local-claude-cli',
        targetProfile: 'executor',
        status: 'blocked',
        metadata: { executorCommand: this.command, repoRoot, model: effectiveModel }
      };
    }

    const startupDiagnostic = await this.getStartupDiagnostic(effectiveModel);
    if (!startupDiagnostic.modelMetadataLookupSucceeded) {
      const failure = mapDiagnosticToExecutionFailure(startupDiagnostic);
      const blocked = buildBlockedExecutionResult({
        taskId,
        repoRoot,
        model: effectiveModel,
        correlationId,
        classification: failure.classification,
        blockerType: failure.blockerType,
        reason: failure.reason,
        evidence: [
          `apiBaseUrl: ${startupDiagnostic.apiBaseUrl}`,
          `authSource: ${startupDiagnostic.authSource}`,
          `configuredModelId: ${startupDiagnostic.configuredModelId || '[none]'}`,
          `errorMessage: ${startupDiagnostic.errorMessage || '[none]'}`
        ],
        command: `${this.command} --print`
      });
      blocked.metadata = {
        executorCommand: this.command,
        repoRoot,
        model: effectiveModel,
        startupDiagnostic,
        executionFailureClassification: startupDiagnostic.failureClassification
      };
      return {
        text: JSON.stringify(blocked),
        summary: failure.reason,
        provider: 'local-claude-cli',
        targetProfile: 'executor',
        status: 'blocked',
        metadata: {
          executorCommand: this.command,
          repoRoot,
          model: effectiveModel,
          startupDiagnostic,
          executionClassification: failure.classification,
          executionFailureClassification: startupDiagnostic.failureClassification
        }
      };
    }

    let filesystemAccess = {
      readAccess: true,
      writeAccess: true
    };
    try {
      fs.accessSync(repoRoot, fs.constants.R_OK);
    } catch (_error) {
      filesystemAccess.readAccess = false;
    }
    try {
      fs.accessSync(repoRoot, fs.constants.W_OK);
    } catch (_error) {
      filesystemAccess.writeAccess = false;
    }
    let repoStats = null;
    try {
      repoStats = fs.statSync(repoRoot);
    } catch (_error) {
      repoStats = null;
    }
    if (!repoStats?.isDirectory()) {
      const blocked = buildBlockedExecutionResult({
        taskId,
        repoRoot,
        model: effectiveModel,
        correlationId,
        classification: 'repo_not_found',
        blockerType: 'repo_not_directory',
        reason: 'The configured repo root is not a directory.',
        evidence: [repoRoot]
      });
      blocked.filesystem = filesystemAccess;
      return {
        text: JSON.stringify(blocked),
        summary: blocked.summary,
        provider: 'local-claude-cli',
        targetProfile: 'executor',
        status: 'blocked',
        metadata: { executorCommand: this.command, repoRoot, model: effectiveModel, filesystemAccess }
      };
    }
    if (!filesystemAccess.readAccess || !filesystemAccess.writeAccess) {
      const blocked = buildBlockedExecutionResult({
        taskId,
        repoRoot,
        model: effectiveModel,
        correlationId,
        classification: filesystemAccess.writeAccess ? 'environment_failure' : 'permission_failure',
        blockerType: filesystemAccess.writeAccess ? 'workspace_unreadable' : 'workspace_unwritable',
        reason: filesystemAccess.writeAccess
          ? 'Local Claude Code executor cannot read the configured workspace.'
          : 'Local Claude Code executor cannot write to the configured workspace.',
        evidence: [
          `readAccess=${filesystemAccess.readAccess}`,
          `writeAccess=${filesystemAccess.writeAccess}`,
          repoRoot
        ]
      });
      blocked.filesystem = filesystemAccess;
      blocked.execution = {
        shellAvailable: true,
        processExecutionAvailable: true
      };
      return {
        text: JSON.stringify(blocked),
        summary: blocked.summary,
        provider: 'local-claude-cli',
        targetProfile: 'executor',
        status: 'blocked',
        metadata: { executorCommand: this.command, repoRoot, model: effectiveModel, filesystemAccess }
      };
    }

    const beforeSnapshot = collectWorkspaceSnapshot(repoRoot);

    const startupConfig = buildAnthropicDiagnosticConfig(effectiveModel);
    const childEnv = buildClaudeChildEnv(startupConfig, process.env);
    this.logDiagnostic('[local-claude-executor] child-env debug', {
      useOAuth: String(process.env.ORCHESTRATOR_CLAUDE_EXECUTOR_USE_OAUTH ?? '(unset)'),
      apiKeyInChildEnv: Boolean(childEnv.ANTHROPIC_API_KEY),
      apiKeyPreviewInChild: childEnv.ANTHROPIC_API_KEY ? redactSecret(childEnv.ANTHROPIC_API_KEY) : '(stripped)',
      claudeCodeModelInChild: childEnv.CLAUDE_CODE_MODEL ?? '(unset)',
      anthropicBaseUrlInChild: childEnv.ANTHROPIC_BASE_URL ?? '(deleted — CLI uses built-in default)',
      disableTraffic: childEnv.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC ?? '(unset)'
    });

    const spawnSpec = this.resolveSpawnSpec();

    // Build claude -p (non-interactive print mode) args
    // claude --print "<prompt>" --output-format json --allowedTools <tools> --max-turns <n> [--model <m>]
    const args = [
      ...spawnSpec.argsPrefix,
      '--print',
      '--output-format', 'json',
      '--allowedTools', this.allowedTools,
      '--max-turns', String(this.maxTurns)
    ];
    if (effectiveModel) {
      args.push('--model', effectiveModel);
    }
    if (this.extraArgs.length) {
      args.push(...this.extraArgs);
    }
    // Prompt goes last as a positional argument
    args.push(prompt ?? '');

    const claudeCommandPreview = `${spawnSpec.displayCommand || spawnSpec.command} --print --output-format json --allowedTools ${this.allowedTools} --max-turns ${this.maxTurns}${effectiveModel ? ` --model ${effectiveModel}` : ''} "<prompt>"`;

    const runtimeDiagnostic = await this.getRuntimeDiagnostic({
      taskRequestedModelId: requestedModel,
      effectiveModelId: effectiveModel,
      claudeCommandPreview,
      workspaceRoot: repoRoot,
      cwd: repoRoot,
      runId: String(runId ?? correlationId ?? '').trim(),
      taskId
    });
    runtimeDiagnostic.spawnCommand = spawnSpec.command;
    runtimeDiagnostic.spawnArgsPreview = args.slice(0, -1); // omit the prompt text from preview
    this.logDiagnostic('[local-claude-executor] runtime diagnostic', runtimeDiagnostic);

    const execution = await new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      let settled = false;
      let child;
      try {
        child = spawn(spawnSpec.command, args, {
          cwd: repoRoot,
          env: childEnv,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true
        });
      } catch (error) {
        resolve({
          ok: false,
          stdout,
          stderr: String(error?.message ?? error),
          exitCode: null,
          timedOut,
          spawnError: error
        });
        return;
      }

      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill();
        } catch (_error) {}
      }, this.timeoutMs);

      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString();
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
      });
      child.on('error', (error) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve({
          ok: false,
          stdout,
          stderr: `${stderr}\n${String(error?.message ?? error)}`.trim(),
          exitCode: null,
          timedOut,
          spawnError: error
        });
      });
      child.on('close', (exitCode) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve({
          ok: exitCode === 0,
          stdout,
          stderr,
          exitCode,
          timedOut
        });
      });
    });

    const afterSnapshot = collectWorkspaceSnapshot(repoRoot);
    const workspaceDiff = diffWorkspaceSnapshots(beforeSnapshot, afterSnapshot);

    let finalText = '';

    if (!execution.ok) {
      this.logDiagnostic('[local-claude-executor] execution failed', {
        exitCode: execution.exitCode,
        timedOut: execution.timedOut,
        stdoutPreview: String(execution.stdout ?? '').slice(0, 800),
        stderrPreview: String(execution.stderr ?? '').slice(0, 800)
      });
      const failure = classifyExecutionFailure(execution, this.timeoutMs);
      const blocked = buildBlockedExecutionResult({
        taskId,
        repoRoot,
        model: effectiveModel,
        correlationId,
        classification: failure.classification,
        blockerType: failure.blockerType,
        reason: failure.reason,
        evidence: [
          `command: ${claudeCommandPreview}`,
          `exitCode: ${execution.exitCode === null ? 'null' : execution.exitCode}`,
          `stdout: ${truncate(execution.stdout) || '[empty]'}`,
          `stderr: ${truncate(execution.stderr) || '[empty]'}`
        ]
      });
      finalText = JSON.stringify(blocked);
    } else {
      // Claude Code --output-format json wraps the result in a JSON envelope.
      // The `result` field contains Claude's final text response.
      let claudeEnvelope = null;
      try {
        claudeEnvelope = JSON.parse(execution.stdout);
      } catch (_error) {
        claudeEnvelope = null;
      }
      const resultText = claudeEnvelope?.result ?? execution.stdout;
      // Try to parse resultText as the execution result JSON schema the prompt requests.
      let parsedInner = null;
      try {
        parsedInner = JSON.parse(resultText);
      } catch (_error) {
        parsedInner = null;
      }
      if (parsedInner && typeof parsedInner === 'object') {
        finalText = resultText;
      } else {
        // Claude returned prose — wrap it in a minimal valid result object
        finalText = JSON.stringify({
          taskId,
          agent: 'claude-code',
          outcome: 'success',
          summary: String(resultText).slice(0, 600),
          actionsTaken: [],
          filesCreated: [],
          filesModified: [],
          filesDeleted: [],
          commandsRun: [],
          retryRecommended: false,
          failureReason: '',
          timestamp: new Date().toISOString(),
          correlationId,
          classification: 'advisory_drift',
          repoRoot,
          mode: 'active_execution_required',
          model: effectiveModel,
          commandsAttempted: [],
          filesystem: { readAccess: true, writeAccess: true },
          execution: { shellAvailable: true, processExecutionAvailable: true },
          validation: { buildAttempted: false, buildPassed: null, testsAttempted: false, testsPassed: null },
          blocker: null,
          rawResponse: String(resultText).slice(0, 2000)
        });
      }
    }

    let parsedResult = null;
    try {
      parsedResult = JSON.parse(finalText);
    } catch (_error) {
      parsedResult = null;
    }

    if (parsedResult && typeof parsedResult === 'object') {
      parsedResult.repoRoot = String(parsedResult.repoRoot || repoRoot);
      parsedResult.filesCreated = capFileList(
        mergeFileLists(parsedResult.filesCreated, workspaceDiff.filesCreated),
        'created file'
      );
      parsedResult.filesModified = capFileList(
        mergeFileLists(parsedResult.filesModified, workspaceDiff.filesModified),
        'modified file'
      );
      parsedResult.filesDeleted = capFileList(
        mergeFileLists(parsedResult.filesDeleted, workspaceDiff.filesDeleted),
        'deleted file'
      );
      parsedResult.metadata = {
        ...(parsedResult.metadata ?? {}),
        executorCommand: spawnSpec.displayCommand || spawnSpec.command,
        executorCwd: repoRoot,
        workspaceVerified: true,
        workspaceDiffStrategy: 'filesystem_snapshot',
        workspaceSnapshotTruncated: workspaceDiff.truncated,
        workspaceBeforeCount: workspaceDiff.beforeCount,
        workspaceAfterCount: workspaceDiff.afterCount,
        detectedFilesCreated: capFileList(workspaceDiff.filesCreated, 'created file'),
        detectedFilesModified: capFileList(workspaceDiff.filesModified, 'modified file'),
        detectedFilesDeleted: capFileList(workspaceDiff.filesDeleted, 'deleted file'),
        startupDiagnostic,
        runtimeDiagnostic
      };
      if (
        execution.ok &&
        parsedResult.filesCreated.length === 0 &&
        parsedResult.filesModified.length === 0 &&
        parsedResult.filesDeleted.length === 0
      ) {
        parsedResult.metadata.noFileChangeReason =
          'Claude Code completed without creating, modifying, or deleting files in the configured workspace.';
      }
      if (!execution.ok && parsedResult.blocker && !parsedResult.metadata.writeFailureReason) {
        parsedResult.metadata.writeFailureReason = parsedResult.blocker.reason;
      }
      finalText = JSON.stringify(parsedResult);
    }

    let responseSummary = execution.ok ? 'Local Claude Code executor completed.' : 'Local Claude Code executor returned a blocker.';
    if (!execution.ok) {
      try {
        const parsed = JSON.parse(finalText);
        responseSummary =
          String(parsed?.failureReason ?? '').trim() ||
          String(parsed?.summary ?? '').trim() ||
          responseSummary;
      } catch (_error) {
        // Keep the generic summary if the blocked payload could not be parsed.
      }
    }

    return {
      text: finalText,
      summary: responseSummary,
      provider: 'local-claude-cli',
      targetProfile: 'executor',
      status: execution.ok ? 'completed' : 'failed',
      metadata: {
        executorCommand: spawnSpec.displayCommand || spawnSpec.command,
        repoRoot,
        model: effectiveModel,
        filesystemAccess,
        startupDiagnostic,
        runtimeDiagnostic,
        childEnvAuthSource: startupConfig.source,
        workspaceDiff,
        exitCode: execution.exitCode,
        timedOut: execution.timedOut,
        stdoutPreview: truncate(execution.stdout),
        stderrPreview: truncate(execution.stderr),
        executionClassification: execution.ok ? 'success' : classifyExecutionFailure(execution, this.timeoutMs).classification,
        executionFailureClassification: execution.ok ? '' : classifyExecutionFailure(execution, this.timeoutMs).failureClassification
      }
    };
  }
}

module.exports = {
  LocalCodexExecutor,
  buildBlockedExecutionResult,
  classifyExecutionFailure,
  classifyModelMetadataLookup,
  buildAnthropicDiagnosticConfig,
  resolveAnthropicCredentialSource,
  tryResolveNodeShim,
  // Legacy export aliases for backward compatibility
  buildOpenAIDiagnosticConfig: buildAnthropicDiagnosticConfig,
  resolveOpenAICredentialSource: resolveAnthropicCredentialSource
};
