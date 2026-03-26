const fs = require('fs');
const path = require('path');
const target = path.join(__dirname, '..', 'orchestrator-core', 'src', 'task-engine.js');
let content = fs.readFileSync(target, 'utf8');

function replaceSection(text, startMarker, endMarker, replacement) {
  const start = text.indexOf(startMarker);
  if (start === -1) {
    throw new Error(`start marker not found: ${startMarker}`);
  }
  const end = text.indexOf(endMarker, start);
  if (end === -1) {
    throw new Error(`end marker not found: ${endMarker}`);
  }
  const oldSection = text.substring(start, end);
  return { text: text.replace(oldSection, replacement), oldSection };
}

const constructorStart = '  constructor({ stateManager';
const logActionStart = '  async logAction';

const constructorNew = [
  "  constructor({ stateManager, eventBus, agentLayer, logger, dryRun = false }) {",
  "    this.stateManager = stateManager;",
  "    this.eventBus = eventBus;",
  "    this.mode = MODES.MANUAL;",
  "    this.agents = agentLayer;",
  "    this.logger = logger;",
  "    this.dryRun = dryRun;",
  "    this.correlationMap = new Map();",
  "  }",
  "",
  "",
].join('\r\n');

const ensureMethod = [
  "  }",
  "",
  "  ensureCorrelationId(taskId, meta = {}) {",
  "    if (!taskId) {",
  "      return meta.correlationId ?? crypto.randomUUID();",
  "    }",
  "    const shouldReset = Boolean(meta.resetCorrelation);",
  "    if (shouldReset || !this.correlationMap.has(taskId)) {",
  "      const nextId = meta.correlationId ?? crypto.randomUUID();",
  "      this.correlationMap.set(taskId, nextId);",
  "      return nextId;",
  "    }",
  "    return this.correlationMap.get(taskId);",
  "  }",
  "",
  "  async logAction",
].join('\r\n');

const logActionNew = [
  "  async logAction(projectSlug, taskId, type, message, meta = {}) {",
  "    const correlationId = this.ensureCorrelationId(taskId, meta);",
  "    const decisionSource = meta.decisionSource ?? meta.source ?? 'auto';",
  "    const riskLevel = meta.risk ?? meta.riskLevel ?? '';",
  "    const outcome = meta.outcome ?? meta.status ?? type;",
  "    const payload = {",
  "      type,",
  "      message,",
  "      timestamp: new Date().toISOString(),",
  "      correlationId,",
  "      projectSlug,",
  "      taskId,",
  "      mode: this.mode,",
  "      risk: riskLevel,",
  "      retry: meta.retry ?? 0,",
  "      decisionSource,",
  "      source: decisionSource,",
  "      outcome,",
  "      failureReason: meta.failureReason ?? '',",
  "      ...meta",
  "    };",
  "    if (taskId) {",
  "      await this.stateManager.addHistoryEntry(projectSlug, taskId, {",
  "        ...payload,",
  "        note: message",
  "      });",
  "    }",
  "    try {",
  "      await this.logger?.log(projectSlug, payload);",
  "    } catch (error) {",
  "      console.warn('Logger failed', error.message);",
  "    }",
  "    return payload;",
  "  }",
  "",
].join('\r\n');

const callAgentNew = [
  "  async callAgentPrompt(agent, projectSlug, prompt, meta = {}) {",
  "    if (!agent) {",
  "      return null;",
  "    }",
  "    const agentTag = agent?.agentId ?? 'agent';",
  "    await this.logAction(projectSlug, null, 'agent.prompt', prompt, {",
  "      ...meta,",
  "      decisionSource: agentTag,",
  "      source: meta.source ?? agentTag",
  "    });",
  "    if (this.dryRun) {",
  "      const stub = { text: `[dry-run] ${prompt}` };",
  "      await this.logAction(projectSlug, null, 'agent.response', stub.text, {",
  "        ...meta,",
  "        decisionSource: 'dry-run',",
  "        source: 'dry-run'",
  "      });",
  "      return stub;",
  "    }",
  "    const response = await agent.sendPrompt(projectSlug, prompt);",
  "    await this.logAction(projectSlug, null, 'agent.response', response?.text ?? '', {",
  "      ...meta,",
  "      decisionSource: agentTag,",
  "      source: meta.source ?? agentTag",
  "    });",
  "    return response;",
  "  }",
  "",
].join('\r\n');

const editNew = [
  "  async editTask(projectSlug, taskId, changes = {}, actor = 'human') {",
  "    const safeUpdates = ['title', 'description', 'metadata', 'payload'];",
  "    const updated = await this.stateManager.mutateTask(projectSlug, taskId, (task) => {",
  "      safeUpdates.forEach((field) => {",
  "        if (changes[field] !== undefined) {",
  "          task[field] = changes[field];",
  "        }",
  "      });",
  "      task.history = task.history ?? [];",
  "      task.history.push({",
  "        status: task.status,",
  "        actor,",
  "        note: 'Human edited task metadata',",
  "        mode: this.mode,",
  "        timestamp: new Date().toISOString()",
  "      });",
  "    });",
  "    this.eventBus.emit('task.edited', { projectSlug, taskId });",
  "    validateTaskPayload(updated);",
  "    return updated;",
  "  }",
  "",
].join('\r\n');

const autoLogOld = `    await this.logAction(projectSlug, task.id, 'task.auto', 'Auto-added task from agent agents', {\r\n      priority: task.priority,\r\n      description: task.description\r\n    });\r\n`;
const autoLogNew = `    await this.logAction(projectSlug, task.id, 'task.auto', 'Auto-added task from agent agents', {\r\n      priority: task.priority,\r\n      description: task.description,\r\n      status: task.status,\r\n      outcome: task.status,\r\n      decisionSource: 'auto',\r\n      risk: task.metadata?.riskLevel ?? ''\r\n    });\r\n`;

const transitionOld = `    await this.logAction(projectSlug, taskId, 'status-change', note ?? '', {\r\n      status: updated.status,\r\n      actor,\r\n      summary: extra.summary,\r\n      source: extra.source ?? 'auto'\r\n    });\r\n`;
const transitionNew = `    const failureReason = nextStatus === STATUSES.FAILED ? note : undefined;\r\n    const source = extra.source ?? 'auto';\r\n    await this.logAction(projectSlug, taskId, 'status-change', note ?? '', {\r\n      status: updated.status,\r\n      actor,\r\n      summary: extra.summary,\r\n      failureReason,\r\n      source,\r\n      outcome: updated.status\r\n    });\r\n`;

let section = replaceSection(content, constructorStart, logActionStart, constructorNew);
content = section.text;

const ensureMarker = '  }\r\n\r\n  async logAction';
if (!content.includes(ensureMarker)) {
  throw new Error('insert marker missing');
}
content = content.replace(ensureMarker, ensureMethod);

section = replaceSection(content, '  async logAction', '  async callAgentPrompt', logActionNew);
content = section.text;

section = replaceSection(content, '  async callAgentPrompt', '  evaluateRisk', callAgentNew);
content = section.text;

section = replaceSection(content, '  async editTask', '  async approveTask', editNew);
content = section.text;

if (!content.includes(autoLogOld)) {
  throw new Error('auto log snippet missing');
}
content = content.replace(autoLogOld, autoLogNew);

if (!content.includes(transitionOld)) {
  throw new Error('transition snippet missing');
}
content = content.replace(transitionOld, transitionNew);

fs.writeFileSync(target, content, 'utf8');
console.log('task-engine.js updated');
