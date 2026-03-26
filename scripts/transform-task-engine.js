const fs = require('fs');
const path = require('path');
const target = path.join(__dirname, '..', 'orchestrator-core', 'src', 'task-engine.js');
let content = fs.readFileSync(target, 'utf8');

const snippets = [
  {
    old: `  constructor({ stateManager, eventBus, agentLayer, logger, dryRun = false }) {\r\n    this.stateManager = stateManager;\r\n    this.eventBus = eventBus;\r\n    this.mode = MODES.MANUAL;\r\n    this.agents = agentLayer;\r\n    this.logger = logger;\r\n    this.dryRun = dryRun;\r\n  }\r\n\r\n`,
    newer: `  constructor({ stateManager, eventBus, agentLayer, logger, dryRun = false }) {\r\n    this.stateManager = stateManager;\r\n    this.eventBus = eventBus;\r\n    this.mode = MODES.MANUAL;\r\n    this.agents = agentLayer;\r\n    this.logger = logger;\r\n    this.dryRun = dryRun;\r\n    this.correlationMap = new Map();\r\n  }\r\n\r\n`
  },
  {
    old: `  }\r\n\r\n  async logAction`,
    newer: `  }\r\n\r\n  ensureCorrelationId(taskId, meta = {}) {\r\n    if (!taskId) {\r\n      return meta.correlationId ?? crypto.randomUUID();\r\n    }\r\n    const shouldReset = Boolean(meta.resetCorrelation);\r\n    if (shouldReset || !this.correlationMap.has(taskId)) {\r\n      const nextId = meta.correlationId ?? crypto.randomUUID();\r\n      this.correlationMap.set(taskId, nextId);\r\n      return nextId;\r\n    }\r\n    return this.correlationMap.get(taskId);\r\n  }\r\n\r\n  async logAction`
  },
  {
    old: `  async logAction(projectSlug, taskId, type, message, meta = {}) {\r\n    const correlationId = meta.correlationId ?? crypto.randomUUID();\r\n    const payload = {\r\n      correlationId,\r\n      type,\r\n      message,\r\n      mode: this.mode,\r\n      risk: meta.risk ?? meta.riskLevel ?? '',\r\n      retry: meta.retry ?? 0,\r\n      source: meta.source ?? 'auto',\r\n      timestamp: new Date().toISOString(),\r\n      ...meta\r\n    };\r\n    if (taskId) {\r\n      await this.stateManager.addHistoryEntry(projectSlug, taskId, {\r\n        ...payload,\r\n        note: message\r\n      });\r\n    }\r\n    try {\r\n      await this.logger?.log(projectSlug, { taskId, ...payload });\r\n    } catch (error) {\r\n      console.warn('Logger failed', error.message);\r\n    }\r\n    return payload;\r\n  }\r\n\r\n`,
    newer: `  async logAction(projectSlug, taskId, type, message, meta = {}) {\r\n    const correlationId = this.ensureCorrelationId(taskId, meta);\r\n    const decisionSource = meta.decisionSource ?? meta.source ?? 'auto';\r\n    const riskLevel = meta.risk ?? meta.riskLevel ?? '';\r\n    const outcome = meta.outcome ?? meta.status ?? type;\r\n    const payload = {\r\n      type,\r\n      message,\r\n      timestamp: new Date().toISOString(),\r\n      correlationId,\r\n      projectSlug,\r\n      taskId,\r\n      mode: this.mode,\r\n      risk: riskLevel,\r\n      retry: meta.retry ?? 0,\r\n      decisionSource,\r\n      source: decisionSource,\r\n      outcome,\r\n      failureReason: meta.failureReason ?? '',\r\n      ...meta\r\n    };\r\n    if (taskId) {\r\n      await this.stateManager.addHistoryEntry(projectSlug, taskId, {\r\n        ...payload,\r\n        note: message\r\n      });\r\n    }\r\n    try {\r\n      await this.logger?.log(projectSlug, payload);\r\n    } catch (error) {\r\n      console.warn('Logger failed', error.message);\r\n    }\r\n    return payload;\r\n  }\r\n\r\n`
  },
  {
    old: `  async callAgentPrompt(agent, projectSlug, prompt, meta = {}) {\r\n    if (!agent) {\r\n      return null;\r\n    }\r\n    await this.logAction(projectSlug, null, 'agent.prompt', prompt, {\r\n      ...meta,\r\n      source: meta.source ?? 'auto'\r\n    });\r\n    if (this.dryRun) {\r\n      const stub = { text: `[dry-run] ${prompt}` };\r\n      await this.logAction(projectSlug, null, 'agent.response', stub.text, {\r\n        ...meta,\r\n        source: 'dry-run'\r\n      });\r\n      return stub;\r\n    }\r\n    const response = await agent.sendPrompt(projectSlug, prompt);\r\n    await this.logAction(projectSlug, null, 'agent.response', response?.text ?? '', meta);\r\n    return response;\r\n  }\r\n\r\n`,
    newer: `  async callAgentPrompt(agent, projectSlug, prompt, meta = {}) {\r\n    if (!agent) {\r\n      return null;\r\n    }\r\n    const agentTag = agent?.agentId ?? 'agent';\r\n    await this.logAction(projectSlug, null, 'agent.prompt', prompt, {\r\n      ...meta,\r\n      decisionSource: agentTag,\r\n      source: meta.source ?? agentTag\r\n    });\r\n    if (this.dryRun) {\r\n      const stub = { text: \`[dry-run] \${prompt}\` };\r\n      await this.logAction(projectSlug, null, 'agent.response', stub.text, {\r\n        ...meta,\r\n        decisionSource: 'dry-run',\r\n        source: 'dry-run'\r\n      });\r\n      return stub;\r\n    }\r\n    const response = await agent.sendPrompt(projectSlug, prompt);\r\n    await this.logAction(projectSlug, null, 'agent.response', response?.text ?? '', {\r\n      ...meta,\r\n      decisionSource: agentTag,\r\n      source: meta.source ?? agentTag\r\n    });\r\n    return response;\r\n  }\r\n\r\n`
  },
  {
    old: `  async editTask(projectSlug, taskId, changes = {}, actor = 'human') {\r\n    const safeUpdates = ['title', 'description', 'metadata', 'payload'];\r\n    const updated = await this.stateManager.mutateTask(projectSlug, taskId, (task) => {\r\n      safeUpdates.forEach((field) => {\r\n        if (changes[field] !== undefined) {\r\n          task[field] = changes[field];\r\n        }\r\n      });\r\n      task.history = task.history ?? [];\r\n      task.history.push({\r\n        status: task.status,\r\n        actor,\r\n        note: 'Human edited task metadata',\r\n        mode: this.mode,\r\n        timestamp: new Date().toISOString()\r\n      });\r\n    });\r\n    this.eventBus.emit('task.edited', { projectSlug, taskId });\r\n    return updated;\r\n  }\r\n\r\n`,
    newer: `  async editTask(projectSlug, taskId, changes = {}, actor = 'human') {\r\n    const safeUpdates = ['title', 'description', 'metadata', 'payload'];\r\n    const updated = await this.stateManager.mutateTask(projectSlug, taskId, (task) => {\r\n      safeUpdates.forEach((field) => {\r\n        if (changes[field] !== undefined) {\r\n          task[field] = changes[field];\r\n        }\r\n      });\r\n      task.history = task.history ?? [];\r\n      task.history.push({\r\n        status: task.status,\r\n        actor,\r\n        note: 'Human edited task metadata',\r\n        mode: this.mode,\r\n        timestamp: new Date().toISOString()\r\n      });\r\n    });\r\n    this.eventBus.emit('task.edited', { projectSlug, taskId });\r\n    validateTaskPayload(updated);\r\n    return updated;\r\n  }\r\n\r\n`
  },
];

for (const { old: snippetOld, newer } of snippets) {
  if (!content.includes(snippetOld)) {
    throw new Error(`snippet not found: ${snippetOld.slice(0, 40)}...`);
  }
  content = content.replace(snippetOld, newer);
}

const autoLogOld = `    await this.logAction(projectSlug, task.id, 'task.auto', 'Auto-added task from agent agents', {\r\n      priority: task.priority,\r\n      description: task.description\r\n    });\r\n`;
const autoLogNew = `    await this.logAction(projectSlug, task.id, 'task.auto', 'Auto-added task from agent agents', {\r\n      priority: task.priority,\r\n      description: task.description,\r\n      status: task.status,\r\n      outcome: task.status,\r\n      decisionSource: 'auto',\r\n      risk: task.metadata?.riskLevel ?? ''\r\n    });\r\n`;

if (!content.includes(autoLogOld)) {
  throw new Error('auto log snippet missing');
}
content = content.replace(autoLogOld, autoLogNew);

const transitionOld = `    await this.logAction(projectSlug, taskId, 'status-change', note ?? '', {\r\n      status: updated.status,\r\n      actor,\r\n      summary: extra.summary,\r\n      source: extra.source ?? 'auto'\r\n    });\r\n`;
const transitionNew = `    const failureReason = nextStatus === STATUSES.FAILED ? note : undefined;\r\n    const source = extra.source ?? 'auto';\r\n    await this.logAction(projectSlug, taskId, 'status-change', note ?? '', {\r\n      status: updated.status,\r\n      actor,\r\n      summary: extra.summary,\r\n      failureReason,\r\n      source,\r\n      outcome: updated.status\r\n    });\r\n`;

if (!content.includes(transitionOld)) {
  throw new Error('transition snippet missing');
}
content = content.replace(transitionOld, transitionNew);

fs.writeFileSync(target, content, 'utf8');
console.log('task-engine.js updated');
