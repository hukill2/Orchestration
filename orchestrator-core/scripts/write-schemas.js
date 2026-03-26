const fs = require('fs');
const path = require('path');
const content = `const path = require('path');
const { STATUSES, AGENTS } = require('../constants');

const STATUS_SET = new Set(Object.values(STATUSES));
const AGENT_SET = new Set(Object.values(AGENTS));
const RISK_LEVELS = ['low', 'medium', 'high'];
const OUTCOME_ENUM = ['success', 'failed', 'blocked', 'needs_approval', 'dry_run'];
const SYSTEM_COMMAND_INDICATORS = ['sudo', 'systemctl', 'rm ', 'shutdown', 'reboot', 'mkfs', '/etc', '/usr', 'dd ', 'poweroff'];
const AMBIGUOUS_TERMS = ['maybe', 'possibly', 'consider', '?'];

function ensureNonEmptyString(value, field) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${field} must be a non-empty string`);
  }
}

function ensureArray(value, field, itemChecker) {
  if (!Array.isArray(value)) {
    throw new Error(`${field} must be an array`);
  }
  if (itemChecker) {
    value.forEach((item, index) => itemChecker(item, `${field}[${index}]`));
  }
}

function ensureBoolean(value, field) {
  if (typeof value !== 'boolean') {
    throw new Error(`${field} must be a boolean`);
  }
}

function ensureNumber(value, field) {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    throw new Error(`${field} must be a number`);
  }
}

function ensureRiskLevel(value, field) {
  if (!RISK_LEVELS.includes(value)) {
    throw new Error(`${field} must be one of ${RISK_LEVELS.join(', ')}`);
  }
}

function ensureObject(value, field) {
  if (typeof value !== 'object' || value === null) {
    throw new Error(`${field} must be an object`);
  }
}

function isPathSafe(entry) {
  if (typeof entry !== 'string') {
    return false;
  }
  if (path.isAbsolute(entry)) {
    return false;
  }
  if (entry.includes('..')) {
    return false;
  }
  return true;
}

function ensurePathArray(value, field) {
  ensureArray(value, field, (item, label) => {
    ensureNonEmptyString(item, label);
    if (!isPathSafe(item)) {
      throw new Error(`${label} contains a potentially unsafe path`);
    }
  });
}

function validateTaskProposal(proposal) {
  if (!proposal || typeof proposal !== 'object') {
    throw new Error('Task proposal must be an object');
  }
  const required = [
    { key: 'id', checker: ensureNonEmptyString },
    { key: 'title', checker: ensureNonEmptyString },
    { key: 'description', checker: ensureNonEmptyString },
    { key: 'objective', checker: ensureNonEmptyString },
    { key: 'status', checker: (value) => { ensureNonEmptyString(value, 'status'); if (!STATUS_SET.has(value)) { throw new Error('status must be a valid lifecycle entry'); } } },
    { key: 'priority', checker: (value) => ensureNumber(value, 'priority') },
    { key: 'riskLevel', checker: (value) => { ensureNonEmptyString(value, 'riskLevel'); ensureRiskLevel(value, 'riskLevel'); } },
    { key: 'suggestedAgent', checker: (value) => { ensureNonEmptyString(value, 'suggestedAgent'); if (!AGENT_SET.has(value)) { throw new Error('suggestedAgent must be chatgpt or codex'); } } },
    { key: 'dependencies', checker: (value) => ensureArray(value, 'dependencies', ensureNonEmptyString) },
    { key: 'approvalRequired', checker: (value) => ensureBoolean(value, 'approvalRequired') },
    { key: 'createdAt', checker: ensureNonEmptyString },
    { key: 'updatedAt', checker: ensureNonEmptyString }
  ];
  required.forEach(({ key, checker }) => {
    if (proposal[key] === undefined) {
      throw new Error(`${key} is required for task proposals`);
    }
    checker(proposal[key], key);
  });
  if (proposal.fileTargets !== undefined) {
    ensurePathArray(proposal.fileTargets, 'fileTargets');
  }
  if (proposal.commandTargets !== undefined) {
    ensureArray(proposal.commandTargets, 'commandTargets', ensureNonEmptyString);
  }
  if (proposal.expectedOutcome !== undefined) {
    ensureNonEmptyString(proposal.expectedOutcome, 'expectedOutcome');
  }
  if (proposal.rollbackNotes !== undefined) {
    ensureNonEmptyString(proposal.rollbackNotes, 'rollbackNotes');
  }
  if (proposal.metadata !== undefined) {
    ensureObject(proposal.metadata, 'metadata');
  }
  return proposal;
}

function validateExecutionResult(result) {
  if (!result || typeof result !== 'object') {
    throw new Error('Execution result must be an object');
  }
  const required = [
    { key: 'taskId', checker: ensureNonEmptyString },
    { key: 'agent', checker: (value) => { ensureNonEmptyString(value, 'agent'); if (!AGENT_SET.has(value)) { throw new Error('agent must be chatgpt or codex'); } } },
    { key: 'outcome', checker: (value) => { ensureNonEmptyString(value, 'outcome'); if (!OUTCOME_ENUM.includes(value)) { throw new Error('outcome must be success|failed|blocked|needs_approval|dry_run'); } } },
    { key: 'summary', checker: ensureNonEmptyString },
    { key: 'actionsTaken', checker: (value) => ensureArray(value, 'actionsTaken', ensureNonEmptyString) },
    { key: 'filesCreated', checker: (value) => ensurePathArray(value, 'filesCreated') },
    { key: 'filesModified', checker: (value) => ensurePathArray(value, 'filesModified') },
    { key: 'filesDeleted', checker: (value) => ensurePathArray(value, 'filesDeleted') },
    { key: 'commandsRun', checker: (value) => ensureArray(value, 'commandsRun', ensureNonEmptyString) },
    { key: 'retryRecommended', checker: ensureBoolean },
    { key: 'failureReason', checker: (value) => { if (typeof value !== 'string') { throw new Error('failureReason must be a string'); } } },
    { key: 'timestamp', checker: ensureNonEmptyString },
    { key: 'correlationId', checker: ensureNonEmptyString }
  ];
  required.forEach(({ key, checker }) => {
    if (result[key] === undefined) {
      throw new Error(`${key} is required for execution results`);
    }
    checker(result[key], key);
  });
  if (result.nextTaskSuggestion !== undefined) {
    ensureNonEmptyString(result.nextTaskSuggestion, 'nextTaskSuggestion');
  }
  if (result.approvalRequest !== undefined) {
    validateApprovalPacket(result.approvalRequest);
  }
  if (result.metadata !== undefined) {
    ensureObject(result.metadata, 'metadata');
  }
  return result;
}

function validateApprovalPacket(packet) {
  if (!packet || typeof packet !== 'object') {
    throw new Error('Approval packet must be an object');
  }
  const required = [
    { key: 'taskId', checker: ensureNonEmptyString },
    { key: 'agent', checker: (value) => { ensureNonEmptyString(value, 'agent'); if (!AGENT_SET.has(value)) { throw new Error('agent must be chatgpt or codex'); } } },
    { key: 'reason', checker: ensureNonEmptyString },
    { key: 'riskLevel', checker: (value) => { ensureNonEmptyString(value, 'riskLevel'); ensureRiskLevel(value, 'riskLevel'); } },
    { key: 'intendedActions', checker: (value) => ensureArray(value, 'intendedActions', ensureNonEmptyString) },
    { key: 'affectedFiles', checker: (value) => ensurePathArray(value, 'affectedFiles') },
    { key: 'affectedCommands', checker: (value) => ensureArray(value, 'affectedCommands', ensureNonEmptyString) },
    { key: 'requestedAt', checker: ensureNonEmptyString },
    { key: 'correlationId', checker: ensureNonEmptyString }
  ];
  required.forEach(({ key, checker }) => {
    if (packet[key] === undefined) {
      throw new Error(`${key} is required for approval packets`);
    }
    checker(packet[key], key);
  });
  if (packet.metadata !== undefined) {
    ensureObject(packet.metadata, 'metadata');
  }
  return packet;
}

function escalateRiskFromExecution(result, currentRisk) {
  let risk = RISK_LEVELS.includes(currentRisk) ? currentRisk : 'low';
  const order = RISK_LEVELS;
  const bump = (target) => {
    if (order.indexOf(target) > order.indexOf(risk)) {
      risk = target;
    }
  };
  if (result.filesDeleted.length > 0 && risk === 'low') {
    bump('medium');
  }
  if (result.commandsRun.some((cmd) => SYSTEM_COMMAND_INDICATORS.some((term) => cmd.toLowerCase().includes(term)))) {
    bump('high');
  }
  if (result.actionsTaken.some((action) => AMBIGUOUS_TERMS.some((term) => action.toLowerCase().includes(term)))) {
    bump('medium');
  }
  if (result.approvalRequest && result.approvalRequest.riskLevel) {
    const approvalRisk = result.approvalRequest.riskLevel;
    if (RISK_LEVELS.includes(approvalRisk)) {
      bump(approvalRisk);
    }
  }
  return risk;
}

module.exports = {
  validateTaskProposal,
  validateExecutionResult,
  validateApprovalPacket,
  escalateRiskFromExecution,
  RISK_LEVELS
};
`;
fs.writeFileSync(path.join(__dirname, '..', 'src', 'utils', 'schemas.js'), content, 'utf8');
console.log('schemas rewritten');
