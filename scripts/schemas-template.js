const path = require('path');
const { STATUSES, AGENTS } = require('../constants');

const STATUS_SET = new Set(Object.values(STATUSES));
const AGENT_SET = new Set(Object.values(AGENTS));
const RISK_LEVELS = ['low', 'medium', 'high'];
const OUTCOME_ENUM = ['success', 'failed', 'blocked', 'needs_approval', 'dry_run'];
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
    { key: 'suggestedAgent', checker: function (value) { ensureEnum(value, 'suggestedAgent', Array.from(AGENT_SET), 'chatgpt or codex'); } },
    { key: 'dependencies', checker: function (value) { ensureArray(value, 'dependencies', function (item, field) { ensureString(item, field); }); } },
    { key: 'approvalRequired', checker: function (value) { ensureBoolean(value, 'approvalRequired'); } },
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
    priority: proposal.priority,
    riskLevel: proposal.riskLevel,
    suggestedAgent: proposal.suggestedAgent,
    dependencies: cloneArray(proposal.dependencies),
    approvalRequired: proposal.approvalRequired,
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
    { key: 'agent', checker: function (value) { ensureEnum(value, 'agent', Array.from(AGENT_SET), 'chatgpt or codex'); } },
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
    { key: 'agent', checker: function (value) { ensureEnum(value, 'agent', Array.from(AGENT_SET), 'chatgpt or codex'); } },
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
  if (result.metadata !== undefined && typeof result.metadata !== 'object') {
    throw schemaError('metadata must be an object', { payloadType: 'metadata', context: { field: 'metadata' } });
  }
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
    nextTaskSuggestion: result.nextTaskSuggestion,
    approvalRequest: result.approvalRequest,
    metadata: typeof result.metadata === 'object' && result.metadata !== null ? result.metadata : {}
  };
  sanitized.derivedRisk = escalateRiskFromExecution(sanitized, sanitized.approvalRequest ? sanitized.approvalRequest.riskLevel : 'low');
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
  escalateRiskFromExecution: escalateRiskFromExecution,
  buildStructuredLogEntry: buildStructuredLogEntry,
  buildSchemaViolationEntry: buildSchemaViolationEntry,
  SchemaValidationError: SchemaValidationError
};
