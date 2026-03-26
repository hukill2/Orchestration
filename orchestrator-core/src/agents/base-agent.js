const { setTimeout: delay } = require('node:timers/promises');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_TIMEOUT = 12000;
const DEFAULT_RETRIES = 3;

async function fetchWithTimeout(url, options, timeout) {
  const controller = new AbortController();
  const signal = controller.signal;
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, { ...options, signal });
    return response;
  } finally {
    clearTimeout(timer);
  }
}

class BaseAgent {
  constructor({
    agentId,
    threadStore,
    eventBus,
    sourceContextService = null,
    logger = null,
    responsesAdapter = null,
    liveRunConfig = {},
    timeout = DEFAULT_TIMEOUT,
    maxRetries = DEFAULT_RETRIES
  }) {
    this.agentId = agentId;
    this.threadStore = threadStore;
    this.eventBus = eventBus;
    this.sourceContextService = sourceContextService;
    this.logger = logger;
    this.responsesAdapter = responsesAdapter;
    this.liveRunConfig = liveRunConfig;
    this.timeout = timeout;
    this.maxRetries = maxRetries;
    this.threadCache = new Map();
  }

  async maintainThread(projectSlug) {
    if (this.threadCache.has(projectSlug)) {
      return this.threadCache.get(projectSlug);
    }
    const thread = await this.threadStore.readThread(projectSlug, this.agentId);
    this.threadCache.set(projectSlug, thread);
    return thread;
  }

  async persistThread(projectSlug, thread) {
    const saved = await this.threadStore.writeThread(projectSlug, this.agentId, thread);
    this.threadCache.set(projectSlug, saved);
    return saved;
  }

  async sendPrompt(projectSlug, prompt, options = {}) {
    const thread = await this.maintainThread(projectSlug);
    const sourceContext = await this.collectSourceContext(projectSlug, options);
    const correlationId = options.correlationId ?? crypto.randomUUID();
    const entryId = crypto.randomUUID();
    const runContext = {
      ...(options.runContext ?? {}),
      prompt: options.runContext?.prompt ?? prompt
    };
    if (sourceContext && !runContext.sourceContext) {
      runContext.sourceContext = sourceContext;
    }
    const entry = {
      type: 'prompt',
      prompt,
      timestamp: new Date().toISOString()
    };
    if (runContext.taskId) {
      entry.taskId = runContext.taskId;
    }
    if (runContext.runId) {
      entry.runId = runContext.runId;
    }
    if (runContext.projectId || projectSlug) {
      entry.projectId = runContext.projectId ?? projectSlug;
    }
    if (sourceContext) {
      entry.sourceContext = sourceContext;
    }
    entry.id = entryId;
    entry.correlationId = correlationId;
    thread.history = thread.history ?? [];
    thread.history.push(entry);
    await this.logAgentEvent(projectSlug, {
      type: 'agent.prompt',
      agent: this.agentId,
      message: 'Prompt sent to ' + this.agentId,
      decisionSource: sourceContext?.reason ?? 'system',
      metadata: {
        prompt,
        sourceContextSummary: this.describeSourceContext(sourceContext),
        sourceContext: this.buildSourceContextMetadata(sourceContext)
      }
    });
    this.eventBus?.emit('agent.prompt', {
      projectSlug,
      agentId: this.agentId,
      entryId,
      correlationId,
      sourceContext,
      sourceContextSummary: this.describeSourceContext(sourceContext),
      type: 'agent.prompt'
    });
    await this.persistThread(projectSlug, thread);
    const response = await this.executeWithRetry(async () =>
      this.callProvider(projectSlug, prompt, thread, { ...options, runContext, sourceContext })
    );
    await this.handleResponse(projectSlug, response, thread, sourceContext, correlationId, entryId);
    return response;
  }

  async receiveResponse(projectSlug) {
    const thread = await this.maintainThread(projectSlug);
    return thread.history?.filter((entry) => entry.type === 'response').pop() ?? null;
  }

  async executeWithRetry(fn) {
    let attempt = 0;
    while (attempt < this.maxRetries) {
      attempt += 1;
      try {
        const result = await fn();
        return result;
      } catch (error) {
        if (attempt === this.maxRetries) {
          throw error;
        }
        await delay(200 * attempt);
      }
    }
  }

  extractProviderMetadata(response) {
    if (!response || typeof response !== 'object') {
      return null;
    }
    if (!response.provider) {
      return null;
    }
    return {
      provider: response.provider,
      targetProfile: response.targetProfile ?? this.agentId,
      externalResponseId: response.externalResponseId ?? '',
      status: response.status ?? '',
      metadata: response.metadata ?? {}
    };
  }

  async handleResponse(projectSlug, response, thread, sourceContext = null, correlationId = null, promptEntryId = null) {
    if (!response) {
      return null;
    }
    const providerMetadata = this.extractProviderMetadata(response);
    const entryId = crypto.randomUUID();
    const entry = {
      type: 'response',
      payload: response,
      timestamp: new Date().toISOString()
    };
    const latestPrompt = Array.isArray(thread.history) ? [...thread.history].reverse().find((item) => item.type === 'prompt') : null;
    if (latestPrompt?.taskId) {
      entry.taskId = latestPrompt.taskId;
    }
    if (latestPrompt?.runId) {
      entry.runId = latestPrompt.runId;
    }
    if (latestPrompt?.projectId || projectSlug) {
      entry.projectId = latestPrompt?.projectId ?? projectSlug;
    }
    if (sourceContext) {
      entry.sourceContext = sourceContext;
    }
    if (providerMetadata) {
      entry.providerMetadata = providerMetadata;
    }
    entry.id = entryId;
    entry.correlationId = correlationId ?? promptEntryId ?? crypto.randomUUID();
    thread.history = thread.history ?? [];
    thread.history.push(entry);
    await this.logAgentEvent(projectSlug, {
      type: 'agent.response',
      agent: this.agentId,
      message: response?.summary ?? response?.text ?? 'Response from ' + this.agentId,
      decisionSource: sourceContext?.reason ?? 'system',
      metadata: {
        response,
        providerMetadata,
        sourceContextSummary: this.describeSourceContext(sourceContext),
        sourceContext: this.buildSourceContextMetadata(sourceContext)
      }
    });
    await this.persistThread(projectSlug, thread);
    this.eventBus?.emit('agent.response', {
      projectSlug,
      agentId: this.agentId,
      entryId,
      correlationId: entry.correlationId,
      sourceContext,
      sourceContextSummary: this.describeSourceContext(sourceContext),
      providerMetadata,
      type: 'agent.response'
    });
    return entry;
  }

  async collectSourceContext(projectSlug, options = {}) {
    if (!this.sourceContextService) {
      return null;
    }
    try {
      return await this.sourceContextService.collect(projectSlug, options);
    } catch (error) {
      console.warn('Source context collection failed', error?.message ?? error);
      return null;
    }
  }

  describeSourceContext(context) {
    if (!context) {
      return 'source context unavailable';
    }
    const names = (context.selectedEntries ?? [])
      .map((entry) => entry.name + (entry.type === 'directory' ? '/' : ''))
      .join(', ');
    const location = context.resolvedPath || 'unknown';
    return context.selectedEntries.length +
      ' entries from ' +
      path.basename(location) +
      ' (' +
      context.reason +
      ')' +
      (names ? ': ' + names : '');
  }

  buildSourceContextMetadata(context) {
    if (!context) {
      return null;
    }
    return {
      resolvedPath: context.resolvedPath,
      reason: context.reason,
      limited: context.limited,
      totalInventory: context.totalInventory,
      entries: (context.selectedEntries ?? []).map((entry) => ({
        name: entry.name,
        relativePath: entry.relativePath ?? entry.name,
        type: entry.type
      })),
      contentEntries: (context.contentEntries ?? []).map((entry) => ({
        name: entry.name,
        relativePath: entry.relativePath ?? entry.name,
        truncated: Boolean(entry.truncated),
        charCount: entry.charCount ?? 0
      }))
    };
  }

  async logAgentEvent(projectSlug, payload) {
    if (!this.logger) {
      return;
    }
    try {
      await this.logger.log(projectSlug, payload);
    } catch (error) {
      console.warn('Agent event log failed', { error: error?.message ?? error, projectSlug });
    }
  }
}

module.exports = { BaseAgent, fetchWithTimeout };
