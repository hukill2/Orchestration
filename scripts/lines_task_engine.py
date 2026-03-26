from pathlib import Path
path = Path(__file__).resolve().parent.parent / 'orchestrator-core' / 'src' / 'task-engine.js'
lines = path.read_bytes().decode('utf-8').splitlines(keepends=True)

# Step 1: ensure correlationMap line after this.dryRun = dryRun;
for idx, line in enumerate(lines):
    if line.strip() == 'this.dryRun = dryRun;':
        lines.insert(idx + 1, '    this.correlationMap = new Map();\r\n')
        break
else:
    raise SystemExit('dryRun line not found')

# Step 2: insert ensureCorrelationId before async logAction
method_index = next(i for i, line in enumerate(lines) if line.startswith('  async logAction('))
method_lines = [
    '  }\r\n',
    '\r\n',
    '  ensureCorrelationId(taskId, meta = {}) {\r\n',
    '    if (!taskId) {\r\n',
    '      return meta.correlationId ?? crypto.randomUUID();\r\n',
    '    }\r\n',
    '    const shouldReset = Boolean(meta.resetCorrelation);\r\n',
    '    if (shouldReset || !this.correlationMap.has(taskId)) {\r\n',
    '      const nextId = meta.correlationId ?? crypto.randomUUID();\r\n',
    '      this.correlationMap.set(taskId, nextId);\r\n',
    '      return nextId;\r\n',
    '    }\r\n',
    '    return this.correlationMap.get(taskId);\r\n',
    '  }\r\n',
    '\r\n',
]
lines[method_index:method_index] = method_lines

# Step 3: replace logAction body
start = next(i for i, line in enumerate(lines) if line.startswith('  async logAction('))
end = next(i for i, line in enumerate(lines) if line.startswith('  async callAgentPrompt('))
log_body = [
    "  async logAction(projectSlug, taskId, type, message, meta = {}) {\r\n",
    "    const correlationId = this.ensureCorrelationId(taskId, meta);\r\n",
    "    const decisionSource = meta.decisionSource ?? meta.source ?? 'auto';\r\n",
    "    const riskLevel = meta.risk ?? meta.riskLevel ?? '';\r\n",
    "    const outcome = meta.outcome ?? meta.status ?? type;\r\n",
    "    const payload = {\r\n",
    "      type,\r\n",
    "      message,\r\n",
    "      timestamp: new Date().toISOString(),\r\n",
    "      correlationId,\r\n",
    "      projectSlug,\r\n",
    "      taskId,\r\n",
    "      mode: this.mode,\r\n",
    "      risk: riskLevel,\r\n",
    "      retry: meta.retry ?? 0,\r\n",
    "      decisionSource,\r\n",
    "      source: decisionSource,\r\n",
    "      outcome,\r\n",
    "      failureReason: meta.failureReason ?? '',\r\n",
    "      ...meta\r\n",
    "    };\r\n",
    "    if (taskId) {\r\n",
    "      await this.stateManager.addHistoryEntry(projectSlug, taskId, {\r\n",
    "        ...payload,\r\n",
    "        note: message\r\n",
    "      });\r\n",
    "    }\r\n",
    "    try {\r\n",
    "      await this.logger?.log(projectSlug, payload);\r\n",
    "    } catch (error) {\r\n",
    "      console.warn('Logger failed', error.message);\r\n",
    "    }\r\n",
    "    return payload;\r\n",
    "  }\r\n",
    "\r\n",
]
lines[start:end] = log_body

# Step 4: replace callAgentPrompt block
start = next(i for i, line in enumerate(lines) if line.startswith('  async callAgentPrompt('))
end = next(i for i, line in enumerate(lines) if line.startswith('  evaluateRisk('))
call_body = [
    "  async callAgentPrompt(agent, projectSlug, prompt, meta = {}) {\r\n",
    "    if (!agent) {\r\n",
    "      return null;\r\n",
    "    }\r\n",
    "    const agentTag = agent?.agentId ?? 'agent';\r\n",
    "    await this.logAction(projectSlug, null, 'agent.prompt', prompt, {\r\n",
    "      ...meta,\r\n",
    "      decisionSource: agentTag,\r\n",
    "      source: meta.source ?? agentTag\r\n",
    "    });\r\n",
    "    if (this.dryRun) {\r\n",
    "      const stub = { text: `[dry-run] ${prompt}` };\r\n",
    "      await this.logAction(projectSlug, null, 'agent.response', stub.text, {\r\n",
    "        ...meta,\r\n",
    "        decisionSource: 'dry-run',\r\n",
    "        source: 'dry-run'\r\n",
    "      });\r\n",
    "      return stub;\r\n",
    "    }\r\n",
    "    const response = await agent.sendPrompt(projectSlug, prompt);\r\n",
    "    await this.logAction(projectSlug, null, 'agent.response', response?.text ?? '', {\r\n",
    "      ...meta,\r\n",
    "      decisionSource: agentTag,\r\n",
    "      source: meta.source ?? agentTag\r\n",
    "    });\r\n",
    "    return response;\r\n",
    "  }\r\n",
    "\r\n",
]
lines[start:end] = call_body

# Step 5: replace editTask block
start = next(i for i, line in enumerate(lines) if line.startswith('  async editTask('))
end = next(i for i, line in enumerate(lines) if line.startswith("  async approveTask"))
edit_body = [
    "  async editTask(projectSlug, taskId, changes = {}, actor = 'human') {\r\n",
    "    const safeUpdates = ['title', 'description', 'metadata', 'payload'];\r\n",
    "    const updated = await this.stateManager.mutateTask(projectSlug, taskId, (task) => {\r\n",
    "      safeUpdates.forEach((field) => {\r\n",
    "        if (changes[field] !== undefined) {\r\n",
    "          task[field] = changes[field];\r\n",
    "        }\r\n",
    "      });\r\n",
    "      task.history = task.history ?? [];\r\n",
    "      task.history.push({\r\n",
    "        status: task.status,\r\n",
    "        actor,\r\n",
    "        note: 'Human edited task metadata',\r\n",
    "        mode: this.mode,\r\n",
    "        timestamp: new Date().toISOString()\r\n",
    "      });\r\n",
    "    });\r\n",
    "    this.eventBus.emit('task.edited', { projectSlug, taskId });\r\n",
    "    validateTaskPayload(updated);\r\n",
    "    return updated;\r\n",
    "  }\r\n",
    "\r\n",
]
lines[start:end] = edit_body

# Step 6: update auto log snippet
for idx, line in enumerate(lines):
    if "await this.logAction(projectSlug, task.id, 'task.auto'" in line:
        lines[idx:idx+4] = [
            "    await this.logAction(projectSlug, task.id, 'task.auto', 'Auto-added task from agent agents', {\r\n",
            "      priority: task.priority,\r\n",
            "      description: task.description,\r\n",
            "      status: task.status,\r\n",
            "      outcome: task.status,\r\n",
            "      decisionSource: 'auto',\r\n",
            "      risk: task.metadata?.riskLevel ?? ''\r\n",
            "    });\r\n",
        ]
        break
else:
    raise SystemExit('auto log block not found')

# Step 7: update transition log snippet
for idx in range(len(lines)):
    block = ''.join(lines[idx:idx+6])
    if "await this.logAction(projectSlug, taskId, 'status-change'" in block:
        lines[idx:idx+6] = [
            "    const failureReason = nextStatus === STATUSES.FAILED ? note : undefined;\r\n",
            "    const source = extra.source ?? 'auto';\r\n",
            "    await this.logAction(projectSlug, taskId, 'status-change', note ?? '', {\r\n",
            "      status: updated.status,\r\n",
            "      actor,\r\n",
            "      summary: extra.summary,\r\n",
            "      failureReason,\r\n",
            "      source,\r\n",
            "      outcome: updated.status\r\n",
            "    });\r\n",
        ]
        break
else:
    raise SystemExit('transition block not found')

path.write_text(''.join(lines))
print('task-engine updated')
