const path = require('path');
const { STATUSES, AGENTS } = require('../constants');

const STATUS_SET = new Set(Object.values(STATUSES));
const AGENT_SET = new Set(Object.values(AGENTS));
const RISK_LEVELS = ['low', 'medium', 'high'];
const OUTCOME_ENUM = ['success', 'failed', 'blocked', 'needs_approval', 'dry_run'];
const WRITE_ACTION_ENUM = ['create', 'update', 'delete', 'rename'];
const EXECUTION_CLASSIFICATIONS = [
  'success',
  'partial_success',
  'environment_failure',
  'permission_failure',
  'session_unhealthy',
  'repo_not_found',
  'validation_failure',
  'advisory_drift',
  'policy_blocked'
];
const SYSTEM_COMMAND_TERMS = [
  'sudo', 'systemctl', 'shutdown', 'reboot', 'mkfs', 'dd', 'rm ', 'poweroff',
  'netsh', 'sc ', 'diskpart', 'format', 'curl', 'wget', 'chmod', 'chown',
  'ipconfig', 'ifconfig', 'regedit', 'taskkill', 'pmset'
];
const AMBIGUOUS_TERMS = ['maybe', 'possibly', 'consider', 'should', 'later', 'might', '?', 'unclear', 'want'];
const RISK_ORDER = ['low', 'medium', 'high'];

class SchemaValidationError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = 'SchemaValidationError';
    this.payloadType = options.payloadType ?? options.type ?? null;
    this.context = options.context ?? {};
  }
}

function schemaError(message, details = {}) {
  return new SchemaValidationError(message, details);
}

function ensureObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw schemaError(label + ' must be an object', { payloadType: 'object', context: { field: label } });
  }
}

function ensureString(value, field, options = {}) {
  if (typeof value !== 'string') {
    throw schemaError(field + ' must be a string', { payloadType: 'string', context: { field } });
  }
  if (!options.allowEmpty && value.trim().length === 0) {
    throw schemaError(field + ' must be a non-empty string', { payloadType: 'string', context: { field } });
  }
}

function ensureNumber(value, field) {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    throw schemaError(field + ' must be a number', { payloadType: 'number', context: { field } });
  }
}

function ensureBoolean(value, field) {
  if (typeof value !== 'boolean') {
    throw schemaError(field + ' must be a boolean', { payloadType: 'boolean', context: { field } });
  }
}

function ensureArray(value, field, itemChecker) {
  if (!Array.isArray(value)) {
    throw schemaError(field + ' must be an array', { payloadType: 'array', context: { field } });
  }
  if (itemChecker) {
    value.forEach(function (item, index) {
      itemChecker(item, field + '[' + index + ']');
    });
  }
}

function ensureEnum(value, field, allowed, description) {
  ensureString(value, field);
  if (allowed.indexOf(value) < 0) {
    throw schemaError(field + ' must be ' + description, { context: { field, allowed } });
  }
}

function ensureSafePath(value, field) {
  ensureString(value, field);
  if (path.isAbsolute(value) || value.includes('..')) {
    throw schemaError(field + ' contains an unsafe path', { payloadType: 'path', context: { field } });
  }
}

function ensureSafePathArray(value, field) {
  ensureArray(value, field);
  value.forEach(function (item, index) {
    ensureSafePath(item, field + '[' + index + ']');
  });
}

function ensureOptionalBooleanOrNull(value, field) {
  if (value === null) {
    return;
  }
  ensureBoolean(value, field);
}

function validateCommandAttempt(value, field) {
  ensureObject(value, field);
  if (value.command === undefined) {
    throw schemaError(field + '.command is required', { payloadType: 'executionResult', context: { field: field + '.command' } });
  }
  if (value.cwd === undefined) {
    throw schemaError(field + '.cwd is required', { payloadType: 'executionResult', context: { field: field + '.cwd' } });
  }
  if (value.launched === undefined) {
    throw schemaError(field + '.launched is required', { payloadType: 'executionResult', context: { field: field + '.launched' } });
  }
  if (value.stdoutPresent === undefined) {
    throw schemaError(field + '.stdoutPresent is required', { payloadType: 'executionResult', context: { field: field + '.stdoutPresent' } });
  }
  if (value.stderrPresent === undefined) {
    throw schemaError(field + '.stderrPresent is required', { payloadType: 'executionResult', context: { field: field + '.stderrPresent' } });
  }
  if (value.exitCode === undefined) {
    throw schemaError(field + '.exitCode is required', { payloadType: 'executionResult', context: { field: field + '.exitCode' } });
  }
  if (value.timedOut === undefined) {
    throw schemaError(field + '.timedOut is required', { payloadType: 'executionResult', context: { field: field + '.timedOut' } });
  }
  ensureString(value.command, field + '.command');
  ensureString(value.cwd, field + '.cwd', { allowEmpty: true });
  ensureBoolean(value.launched, field + '.launched');
  ensureBoolean(value.stdoutPresent, field + '.stdoutPresent');
  ensureBoolean(value.stderrPresent, field + '.stderrPresent');
  if (value.exitCode !== null) {
    ensureNumber(value.exitCode, field + '.exitCode');
  }
  ensureBoolean(value.timedOut, field + '.timedOut');
  return {
    command: value.command,
    cwd: value.cwd,
    launched: value.launched,
    stdoutPresent: value.stdoutPresent,
    stderrPresent: value.stderrPresent,
    exitCode: value.exitCode,
    timedOut: value.timedOut
  };
}

function validateBlocker(value, field) {
  if (value === undefined || value === null) {
    return null;
  }
  ensureObject(value, field);
  if (value.type === undefined) {
    throw schemaError(field + '.type is required', { payloadType: 'executionResult', context: { field: field + '.type' } });
  }
  if (value.reason === undefined) {
    throw schemaError(field + '.reason is required', { payloadType: 'executionResult', context: { field: field + '.reason' } });
  }
  if (value.evidence === undefined) {
    throw schemaError(field + '.evidence is required', { payloadType: 'executionResult', context: { field: field + '.evidence' } });
  }
  ensureString(value.type, field + '.type');
  ensureString(value.reason, field + '.reason');
  ensureArray(value.evidence, field + '.evidence', function (item, evidenceField) {
    ensureString(item, evidenceField);
  });
  return {
    type: value.type,
    reason: value.reason,
    evidence: cloneArray(value.evidence)
  };
}

function ensureObjectField(value, field) {
  if (value === undefined) {
    return;
  }
  ensureObject(value, field);
}

function containsSystemCommand(commands) {
  if (!Array.isArray(commands)) {
    return false;
  }
  return commands.some(function (entry) {
    if (typeof entry !== 'string') {
      return false;
    }
    var normalized = entry.toLowerCase();
    return SYSTEM_COMMAND_TERMS.some(function (term) {
      return normalized.indexOf(term) >= 0;
    });
  });
}

function containsAmbiguousAction(actions) {
  if (!Array.isArray(actions)) {
    return false;
  }
  return actions.some(function (entry) {
    if (typeof entry !== 'string') {
      return true;
    }
    var normalized = entry.toLowerCase();
    return AMBIGUOUS_TERMS.some(function (term) {
      return normalized.indexOf(term) >= 0;
    });
  });
}

function containsOutOfScopePaths(result) {
  var fields = ['filesCreated', 'filesModified', 'filesDeleted'];
  return fields.some(function (field) {
    var values = result[field];
    if (!Array.isArray(values)) {
      return false;
    }
    return values.some(function (entry) {
      return typeof entry === 'string' && (path.isAbsolute(entry) || entry.includes('..'));
    });
  });
}

function buildStructuredLogEntry(payload) {
  return {
    timestamp: payload.timestamp ?? new Date().toISOString(),
    projectSlug: payload.projectSlug ?? '',
    taskId: payload.taskId ?? null,
    correlationId: payload.correlationId ?? '',
    mode: payload.mode ?? 'manual',
    riskLevel: payload.riskLevel ?? 'low',
    retryCount: Number.isFinite(payload.retryCount) ? payload.retryCount : 0,
    decisionSource: payload.decisionSource ?? 'system',
    outcome: payload.outcome ?? '',
    failureReason: payload.failureReason ?? '',
    metadata: payload.metadata ?? {}
  };
}

function buildSchemaViolationEntry(context, error) {
  var ctx = context || {};
  return {
    type: 'schema.violation',
    timestamp: new Date().toISOString(),
    projectSlug: ctx.projectSlug ?? '',
    taskId: ctx.taskId ?? null,
    correlationId: ctx.correlationId ?? '',
    payloadType: ctx.payloadType ?? error?.payloadType ?? 'unknown',
    message: error?.message ?? 'Schema validation failed',
    source: ctx.source ?? 'validation',
    details: ctx.details ?? {},
    context: ctx.context ?? {}
  };
}

function cloneArray(value) {
  return Array.isArray(value) ? value.slice() : [];
}

function validateWriteProposalChange(change, fieldPrefix) {
  var prefix = fieldPrefix || 'changes[]';
  ensureObject(change, prefix);
  if (change.filePath === undefined) {
    throw schemaError(prefix + '.filePath is required', {
      payloadType: 'writeProposal',
      context: { field: prefix + '.filePath' }
    });
  }
  if (change.action === undefined) {
    throw schemaError(prefix + '.action is required', {
      payloadType: 'writeProposal',
      context: { field: prefix + '.action' }
    });
  }
  if (change.summary === undefined) {
    throw schemaError(prefix + '.summary is required', {
      payloadType: 'writeProposal',
      context: { field: prefix + '.summary' }
    });
  }
  if (change.riskLevel === undefined) {
    throw schemaError(prefix + '.riskLevel is required', {
      payloadType: 'writeProposal',
      context: { field: prefix + '.riskLevel' }
    });
  }

  ensureSafePath(change.filePath, prefix + '.filePath');
  ensureEnum(change.action, prefix + '.action', WRITE_ACTION_ENUM, 'create, update, delete, or rename');
  ensureString(change.summary, prefix + '.summary');
  ensureEnum(change.riskLevel, prefix + '.riskLevel', RISK_LEVELS, 'low, medium, or high');

  if (change.reason !== undefined) {
    ensureString(change.reason, prefix + '.reason', { allowEmpty: true });
  }
  if (change.content !== undefined) {
    ensureString(change.content, prefix + '.content', { allowEmpty: true });
  }
  if (change.patch !== undefined) {
    ensureString(change.patch, prefix + '.patch', { allowEmpty: true });
  }
  if (change.rollbackNotes !== undefined) {
    ensureString(change.rollbackNotes, prefix + '.rollbackNotes', { allowEmpty: true });
  }
  if (change.backupNotes !== undefined) {
    ensureString(change.backupNotes, prefix + '.backupNotes', { allowEmpty: true });
  }
  if (change.metadata !== undefined && (typeof change.metadata !== 'object' || change.metadata === null || Array.isArray(change.metadata))) {
    throw schemaError(prefix + '.metadata must be an object', {
      payloadType: 'writeProposal',
      context: { field: prefix + '.metadata' }
    });
  }

  if (change.action === 'rename') {
    if (change.newPath === undefined) {
      throw schemaError(prefix + '.newPath is required for rename actions', {
        payloadType: 'writeProposal',
        context: { field: prefix + '.newPath' }
      });
    }
    ensureSafePath(change.newPath, prefix + '.newPath');
  } else if (change.newPath !== undefined) {
    ensureSafePath(change.newPath, prefix + '.newPath');
  }

  if ((change.action === 'create' || change.action === 'update') && change.content === undefined && change.patch === undefined) {
    throw schemaError(prefix + ' must include content or patch for create/update actions', {
      payloadType: 'writeProposal',
      context: { field: prefix }
    });
  }

  return {
    filePath: change.filePath,
    action: change.action,
    summary: change.summary,
    reason: change.reason ?? '',
    riskLevel: change.riskLevel,
    content: change.content,
    patch: change.patch,
    newPath: change.newPath,
    rollbackNotes: change.rollbackNotes,
    backupNotes: change.backupNotes,
    metadata: typeof change.metadata === 'object' && change.metadata !== null ? change.metadata : {}
  };
}

function deriveWriteProposalRisk(proposal) {
  var risk = RISK_ORDER.indexOf(proposal.riskLevel) >= 0 ? proposal.riskLevel : 'low';
  var elevate = function (target) {
    if (RISK_ORDER.indexOf(target) > RISK_ORDER.indexOf(risk)) {
      risk = target;
    }
  };
  (proposal.changes || []).forEach(function (change) {
    if (!change) {
      return;
    }
    elevate(change.riskLevel);
    if (change.action === 'delete' || change.action === 'rename') {
      elevate('medium');
    }
  });
  return risk;
}

function validateWriteProposal(proposal) {
  ensureObject(proposal, 'Write proposal');
  var required = [
    { key: 'taskId', checker: function (value) { ensureString(value, 'taskId'); } },
    { key: 'agent', checker: function (value) { ensureEnum(value, 'agent', Array.from(AGENT_SET), 'claude or claude-code'); } },
    { key: 'summary', checker: function (value) { ensureString(value, 'summary'); } },
    { key: 'riskLevel', checker: function (value) { ensureEnum(value, 'riskLevel', RISK_LEVELS, 'low, medium, or high'); } },
    { key: 'proposedAt', checker: function (value) { ensureString(value, 'proposedAt'); } },
    { key: 'correlationId', checker: function (value) { ensureString(value, 'correlationId'); } },
    { key: 'changes', checker: function (value) { ensureArray(value, 'changes'); } }
  ];
  required.forEach(function (entry) {
    if (proposal[entry.key] === undefined) {
      throw schemaError(entry.key + ' is required for write proposals', {
        payloadType: 'writeProposal',
        context: { field: entry.key }
      });
    }
    entry.checker(proposal[entry.key]);
  });

  var changes = proposal.changes.map(function (change, index) {
    return validateWriteProposalChange(change, 'changes[' + index + ']');
  });

  if (changes.length === 0) {
    throw schemaError('changes must include at least one file operation', {
      payloadType: 'writeProposal',
      context: { field: 'changes' }
    });
  }
  if (proposal.rollbackNotes !== undefined) {
    ensureString(proposal.rollbackNotes, 'rollbackNotes', { allowEmpty: true });
  }
  if (proposal.backupNotes !== undefined) {
    ensureString(proposal.backupNotes, 'backupNotes', { allowEmpty: true });
  }
  ensureObjectField(proposal.metadata, 'metadata');

  var sanitized = {
    taskId: proposal.taskId,
    agent: proposal.agent,
    summary: proposal.summary,
    riskLevel: proposal.riskLevel,
    proposedAt: proposal.proposedAt,
    correlationId: proposal.correlationId,
    changes: changes,
    rollbackNotes: proposal.rollbackNotes ?? '',
    backupNotes: proposal.backupNotes ?? '',
    metadata: typeof proposal.metadata === 'object' && proposal.metadata !== null ? proposal.metadata : {}
  };
  sanitized.derivedRisk = deriveWriteProposalRisk(sanitized);
  return sanitized;
}

function validateTaskProposal(proposal) {
  ensureObject(proposal, 'Task proposal');
  var required = [
    { key: 'id', checker: function (value) { ensureString(value, 'id'); } },
    { key: 'title', checker: function (value) { ensureString(value, 'title'); } },
    { key: 'description', checker: function (value) { ensureString(value, 'description'); } },
    { key: 'objective', checker: function (value) { ensureString(value, 'objective'); } },
    { key: 'status', checker: function (value) { ensureEnum(value, 'status', Array.from(STATUS_SET), 'a valid lifecycle entry'); } },
    { key: 'priority', checker: function (value) { ensureNumber(value, 'priority'); } },
    { key: 'riskLevel', checker: function (value) { ensureEnum(value, 'riskLevel', RISK_LEVELS, 'low, medium, or high'); } },
    { key: 'suggestedAgent', checker: function (value) { ensureEnum(value, 'suggestedAgent', Array.from(AGENT_SET), 'claude or claude-code'); } },
    { key: 'dependencies', checker: function (value) { ensureArray(value, 'dependencies', function (item, field) { ensureString(item, field); }); } },
    { key: 'createdAt', checker: function (value) { ensureString(value, 'createdAt'); } },
    { key: 'updatedAt', checker: function (value) { ensureString(value, 'updatedAt'); } }
  ];
  required.forEach(function (entry) {
    if (proposal[entry.key] === undefined) {
      throw schemaError(entry.key + ' is required for task proposal', {
        payloadType: entry.key,
        context: { field: entry.key }
      });
    }
    entry.checker(proposal[entry.key]);
  });
  if (proposal.fileTargets !== undefined) {
    ensureSafePathArray(proposal.fileTargets, 'fileTargets');
  }
  if (proposal.commandTargets !== undefined) {
    ensureArray(proposal.commandTargets, 'commandTargets', function (item, field) { ensureString(item, field); });
  }
  if (proposal.expectedOutcome !== undefined) {
    ensureString(proposal.expectedOutcome, 'expectedOutcome');
  }
  if (proposal.rollbackNotes !== undefined) {
    ensureString(proposal.rollbackNotes, 'rollbackNotes');
  }
  if (proposal.metadata !== undefined && typeof proposal.metadata !== 'object') {
    throw schemaError('metadata must be an object', { payloadType: 'metadata', context: { field: 'metadata' } });
  }
  return {
    id: proposal.id,
    title: proposal.title,
    description: proposal.description,
    objective: proposal.objective,
    status: proposal.status,
    isReady: proposal.isReady === undefined ? false : proposal.isReady,
    isApproved: proposal.isApproved === undefined ? false : proposal.isApproved,
    priority: proposal.priority,
    riskLevel: proposal.riskLevel,
    suggestedAgent: proposal.suggestedAgent,
    dependencies: cloneArray(proposal.dependencies),
    createdAt: proposal.createdAt,
    updatedAt: proposal.updatedAt,
    fileTargets: cloneArray(proposal.fileTargets),
    commandTargets: cloneArray(proposal.commandTargets),
    expectedOutcome: proposal.expectedOutcome,
    rollbackNotes: proposal.rollbackNotes,
    metadata: typeof proposal.metadata === 'object' && proposal.metadata !== null ? proposal.metadata : {}
  };
}

function validateApprovalPacket(packet) {
  ensureObject(packet, 'Approval packet');
  var required = [
    { key: 'taskId', checker: function (value) { ensureString(value, 'taskId'); } },
    { key: 'agent', checker: function (value) { ensureEnum(value, 'agent', Array.from(AGENT_SET), 'claude or claude-code'); } },
    { key: 'reason', checker: function (value) { ensureString(value, 'reason'); } },
    { key: 'riskLevel', checker: function (value) { ensureEnum(value, 'riskLevel', RISK_LEVELS, 'low, medium, or high'); } },
    { key: 'intendedActions', checker: function (value) { ensureArray(value, 'intendedActions', function (item, field) { ensureString(item, field); }); } },
    { key: 'affectedFiles', checker: function (value) { ensureArray(value, 'affectedFiles', function (item, field) { ensureString(item, field); }); } },
    { key: 'affectedCommands', checker: function (value) { ensureArray(value, 'affectedCommands', function (item, field) { ensureString(item, field); }); } },
    { key: 'requestedAt', checker: function (value) { ensureString(value, 'requestedAt'); } },
    { key: 'correlationId', checker: function (value) { ensureString(value, 'correlationId'); } }
  ];
  required.forEach(function (entry) {
    if (packet[entry.key] === undefined) {
      throw schemaError(entry.key + ' is required for approval packets', {
        payloadType: entry.key,
        context: { field: entry.key }
      });
    }
    entry.checker(packet[entry.key]);
  });
  if (packet.metadata !== undefined && typeof packet.metadata !== 'object') {
    throw schemaError('metadata must be an object', { payloadType: 'metadata', context: { field: 'metadata' } });
  }
  return {
    taskId: packet.taskId,
    agent: packet.agent,
    reason: packet.reason,
    riskLevel: packet.riskLevel,
    intendedActions: cloneArray(packet.intendedActions),
    affectedFiles: cloneArray(packet.affectedFiles),
    affectedCommands: cloneArray(packet.affectedCommands),
    requestedAt: packet.requestedAt,
    correlationId: packet.correlationId,
    metadata: typeof packet.metadata === 'object' && packet.metadata !== null ? packet.metadata : {}
  };
}

function validateExecutionResult(result) {
  ensureObject(result, 'Execution result');
  var required = [
    { key: 'taskId', checker: function (value) { ensureString(value, 'taskId'); } },
    { key: 'agent', checker: function (value) { ensureEnum(value, 'agent', Array.from(AGENT_SET), 'claude or claude-code'); } },
    { key: 'outcome', checker: function (value) { ensureEnum(value, 'outcome', OUTCOME_ENUM, 'success, failed, blocked, needs_approval, or dry_run'); } },
    { key: 'summary', checker: function (value) { ensureString(value, 'summary'); } },
    { key: 'actionsTaken', checker: function (value) { ensureArray(value, 'actionsTaken', function (item, field) { ensureString(item, field); }); } },
    { key: 'filesCreated', checker: function (value) { ensureArray(value, 'filesCreated', function (item, field) { ensureString(item, field); }); } },
    { key: 'filesModified', checker: function (value) { ensureArray(value, 'filesModified', function (item, field) { ensureString(item, field); }); } },
    { key: 'filesDeleted', checker: function (value) { ensureArray(value, 'filesDeleted', function (item, field) { ensureString(item, field); }); } },
    { key: 'commandsRun', checker: function (value) { ensureArray(value, 'commandsRun', function (item, field) { ensureString(item, field); }); } },
    { key: 'retryRecommended', checker: function (value) { ensureBoolean(value, 'retryRecommended'); } },
    { key: 'failureReason', checker: function (value) { ensureString(value, 'failureReason', { allowEmpty: true }); } },
    { key: 'timestamp', checker: function (value) { ensureString(value, 'timestamp'); } },
    { key: 'correlationId', checker: function (value) { ensureString(value, 'correlationId'); } }
  ];
  required.forEach(function (entry) {
    if (result[entry.key] === undefined) {
      throw schemaError(entry.key + ' is required for execution results', {
        payloadType: entry.key,
        context: { field: entry.key }
      });
    }
    entry.checker(result[entry.key]);
  });
  if (result.nextTaskSuggestion !== undefined) {
    ensureString(result.nextTaskSuggestion, 'nextTaskSuggestion');
  }
  if (result.approvalRequest !== undefined) {
    result.approvalRequest = validateApprovalPacket(result.approvalRequest);
  }
  if (result.writeProposal !== undefined) {
    result.writeProposal = validateWriteProposal(result.writeProposal);
  }
  if (result.metadata !== undefined && typeof result.metadata !== 'object') {
    throw schemaError('metadata must be an object', { payloadType: 'metadata', context: { field: 'metadata' } });
  }
  if (result.classification !== undefined) {
    ensureEnum(
      result.classification,
      'classification',
      EXECUTION_CLASSIFICATIONS,
      EXECUTION_CLASSIFICATIONS.join(', ')
    );
  }
  if (result.repoRoot !== undefined) {
    ensureString(result.repoRoot, 'repoRoot', { allowEmpty: true });
  }
  if (result.mode !== undefined) {
    ensureString(result.mode, 'mode', { allowEmpty: true });
  }
  if (result.model !== undefined) {
    ensureString(result.model, 'model', { allowEmpty: true });
  }
  if (result.commandsAttempted !== undefined) {
    ensureArray(result.commandsAttempted, 'commandsAttempted', validateCommandAttempt);
  }
  if (result.filesystem !== undefined) {
    ensureObject(result.filesystem, 'filesystem');
    ensureBoolean(result.filesystem.readAccess, 'filesystem.readAccess');
    ensureBoolean(result.filesystem.writeAccess, 'filesystem.writeAccess');
  }
  if (result.execution !== undefined) {
    ensureObject(result.execution, 'execution');
    ensureBoolean(result.execution.shellAvailable, 'execution.shellAvailable');
    ensureBoolean(result.execution.processExecutionAvailable, 'execution.processExecutionAvailable');
  }
  if (result.validation !== undefined) {
    ensureObject(result.validation, 'validation');
    ensureBoolean(result.validation.buildAttempted, 'validation.buildAttempted');
    ensureOptionalBooleanOrNull(result.validation.buildPassed, 'validation.buildPassed');
    ensureBoolean(result.validation.testsAttempted, 'validation.testsAttempted');
    ensureOptionalBooleanOrNull(result.validation.testsPassed, 'validation.testsPassed');
  }
  const validatedBlocker = validateBlocker(result.blocker, 'blocker');
  var sanitized = {
    taskId: result.taskId,
    agent: result.agent,
    outcome: result.outcome,
    summary: result.summary,
    actionsTaken: cloneArray(result.actionsTaken),
    filesCreated: cloneArray(result.filesCreated),
    filesModified: cloneArray(result.filesModified),
    filesDeleted: cloneArray(result.filesDeleted),
    commandsRun: cloneArray(result.commandsRun),
    retryRecommended: result.retryRecommended,
      failureReason: result.failureReason,
      timestamp: result.timestamp,
      correlationId: result.correlationId,
      classification: result.classification,
      repoRoot: result.repoRoot,
      mode: result.mode,
      model: result.model,
      commandsAttempted: Array.isArray(result.commandsAttempted)
        ? result.commandsAttempted.map(function (entry, index) {
            return validateCommandAttempt(entry, 'commandsAttempted[' + index + ']');
          })
        : [],
      filesystem:
        result.filesystem && typeof result.filesystem === 'object'
          ? {
              readAccess: Boolean(result.filesystem.readAccess),
              writeAccess: Boolean(result.filesystem.writeAccess)
            }
          : undefined,
      execution:
        result.execution && typeof result.execution === 'object'
          ? {
              shellAvailable: Boolean(result.execution.shellAvailable),
              processExecutionAvailable: Boolean(result.execution.processExecutionAvailable)
            }
          : undefined,
      validation:
        result.validation && typeof result.validation === 'object'
          ? {
              buildAttempted: Boolean(result.validation.buildAttempted),
              buildPassed: result.validation.buildPassed === undefined ? null : result.validation.buildPassed,
              testsAttempted: Boolean(result.validation.testsAttempted),
              testsPassed: result.validation.testsPassed === undefined ? null : result.validation.testsPassed
            }
          : undefined,
      blocker: validatedBlocker,
      nextTaskSuggestion: result.nextTaskSuggestion,
      approvalRequest: result.approvalRequest,
      writeProposal: result.writeProposal,
      metadata: typeof result.metadata === 'object' && result.metadata !== null ? result.metadata : {}
    };
  sanitized.derivedRisk = escalateRiskFromExecution(sanitized, sanitized.approvalRequest ? sanitized.approvalRequest.riskLevel : 'low');
  if (sanitized.writeProposal) {
    var writeRisk = sanitized.writeProposal.derivedRisk ?? deriveWriteProposalRisk(sanitized.writeProposal);
    if (RISK_ORDER.indexOf(writeRisk) > RISK_ORDER.indexOf(sanitized.derivedRisk)) {
      sanitized.derivedRisk = writeRisk;
    }
  }
  if (sanitized.approvalRequest && RISK_ORDER.indexOf(sanitized.approvalRequest.riskLevel) < RISK_ORDER.indexOf(sanitized.derivedRisk)) {
    sanitized.approvalRequest.riskLevel = sanitized.derivedRisk;
  }
  return sanitized;
}

function escalateRiskFromExecution(result, baseline) {
  var risk = RISK_ORDER.indexOf(baseline) >= 0 ? baseline : 'low';
  var elevate = function (target) {
    if (RISK_ORDER.indexOf(target) > RISK_ORDER.indexOf(risk)) {
      risk = target;
    }
  };
  if (Array.isArray(result.filesDeleted) && result.filesDeleted.length > 0) {
    elevate('medium');
  }
  if (containsSystemCommand(result.commandsRun)) {
    elevate('high');
  }
  if (containsAmbiguousAction(result.actionsTaken)) {
    elevate('medium');
  }
  if (containsOutOfScopePaths(result)) {
    elevate('high');
  }
  if (result.approvalRequest) {
    var requestRisk = result.approvalRequest.riskLevel;
    if (RISK_ORDER.indexOf(requestRisk) >= 0) {
      elevate(requestRisk);
    }
    if (!result.approvalRequest.intendedActions.length || containsAmbiguousAction(result.approvalRequest.intendedActions)) {
      elevate('medium');
    }
  }
  return risk;
}

module.exports = {
  validateTaskProposal: validateTaskProposal,
  validateExecutionResult: validateExecutionResult,
  validateApprovalPacket: validateApprovalPacket,
  validateWriteProposal: validateWriteProposal,
  escalateRiskFromExecution: escalateRiskFromExecution,
  buildStructuredLogEntry: buildStructuredLogEntry,
  buildSchemaViolationEntry: buildSchemaViolationEntry,
  SchemaValidationError: SchemaValidationError
};
