const { BaseAgent, fetchWithTimeout } = require('./base-agent');
const { buildLocalAgentResponse } = require('./local-response');

function parseBool(value, fallback = false) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  return String(value).trim().toLowerCase() === 'true';
}

class ClaudeCodeAgent extends BaseAgent {
  constructor(options) {
    super({ ...options, agentId: 'claude-code' });
    this.apiUrl = options?.apiUrl ?? process.env.CLAUDE_CODE_API_URL ?? null;
    this.apiKey = options?.apiKey ?? process.env.CLAUDE_CODE_API_KEY ?? null;
    this.localExecutor = options?.localExecutor ?? null;
    this.supportsTaskExecutionWithoutLiveRun = Boolean(
      String(this.apiUrl ?? '').trim() || this.localExecutor?.isAvailable?.()
    );
    this.liveRunsEnabled =
      parseBool(options?.liveRunConfig?.enabled, parseBool(process.env.ANTHROPIC_LIVE_RUNS_ENABLED, false)) &&
      parseBool(options?.liveRunConfig?.executorEnabled, parseBool(process.env.ANTHROPIC_EXECUTOR_LIVE_RUNS_ENABLED, false));
  }

  async callProvider(projectSlug, prompt, thread, options = {}) {
    const runContext = options.runContext ?? {};
    if (this.localExecutor?.isAvailable?.() && runContext.taskId && runContext.repoRoot) {
      const result = await this.localExecutor.execute({
        prompt,
        repoRoot: runContext.repoRoot,
        model: runContext.targetModel ?? options.model ?? '',
        taskId: runContext.taskId,
        correlationId: options.correlationId ?? '',
        runId: runContext.runId ?? ''
      });
      return {
        text: result.text,
        summary: result.summary,
        provider: result.provider,
        targetProfile: result.targetProfile,
        externalResponseId: options.correlationId ?? '',
        status: result.status,
        metadata: {
          ...(result.metadata ?? {}),
          executionBackend: 'local_claude_executor'
        },
        liveRun: options.liveRun === true
      };
    }
    if (options.liveRun === true) {
      if (!this.liveRunsEnabled) {
        throw new Error('Live Claude Code runs are disabled. Enable ANTHROPIC_LIVE_RUNS_ENABLED and ANTHROPIC_EXECUTOR_LIVE_RUNS_ENABLED.');
      }
      if (!this.responsesAdapter) {
        throw new Error('Live Claude Code run requested but Claude adapter is unavailable.');
      }
      const result = await this.responsesAdapter.execute('executor', runContext, { model: runContext.targetModel ?? options.model });
      return {
        text: result.response.content,
        summary: result.response.summary,
        provider: result.response.provider,
        targetProfile: result.response.targetProfile,
        externalResponseId: result.response.externalResponseId,
        status: result.response.status,
        metadata: result.response.metadata,
        liveRun: true
      };
    }
    if (!this.apiUrl) {
      return buildLocalAgentResponse('claude-code', projectSlug, prompt, options);
    }
    const payload = {
      prompt,
      history: thread.history ?? [],
      project: projectSlug,
      executionMode: runContext.taskId && runContext.repoRoot ? 'active_execution_required' : 'advisory',
      runContext: {
        ...runContext,
        prompt
      }
    };
    const headers = {
      'Content-Type': 'application/json'
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }
    const response = await fetchWithTimeout(
      this.apiUrl,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(payload)
      },
      this.timeout
    );
    if (!response.ok) {
      throw new Error(`Claude Code request failed (${response.status})`);
    }
    const data = await response.json();
    return {
      text: data.text ?? data.result ?? data.output ?? '',
      summary: data.summary ?? null,
      provider: data.provider ?? 'external-claude-code-api',
      targetProfile: data.targetProfile ?? 'executor',
      externalResponseId: data.externalResponseId ?? '',
      status: data.status ?? 'completed',
      metadata: {
        ...(data.metadata ?? {}),
        executionBackend: 'external_claude_code_api',
        apiUrl: this.apiUrl
      }
    };
  }

  async handleResponse(projectSlug, response, thread, sourceContext, correlationId, promptEntryId) {
    if (response?.summary) {
      thread.lastSummary = response.summary;
    }
    const entry = await super.handleResponse(projectSlug, response, thread, sourceContext, correlationId, promptEntryId);
    if (response?.summary && entry) {
      entry.summary = response.summary;
      await this.persistThread(projectSlug, thread);
    }
    return entry;
  }
}

module.exports = ClaudeCodeAgent;
