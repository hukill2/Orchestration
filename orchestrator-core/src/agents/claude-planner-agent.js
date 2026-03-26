const { BaseAgent, fetchWithTimeout } = require('./base-agent');
const { buildLocalAgentResponse } = require('./local-response');

function parseBool(value, fallback = false) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  return String(value).trim().toLowerCase() === 'true';
}

class ClaudePlannerAgent extends BaseAgent {
  constructor(options) {
    super({ ...options, agentId: 'claude' });
    this.apiUrl = process.env.CLAUDE_API_URL ?? null;
    this.apiKey = process.env.CLAUDE_API_KEY ?? null;
    this.liveRunsEnabled =
      parseBool(options?.liveRunConfig?.enabled, parseBool(process.env.ANTHROPIC_LIVE_RUNS_ENABLED, false)) &&
      parseBool(options?.liveRunConfig?.plannerEnabled, parseBool(process.env.ANTHROPIC_PLANNER_LIVE_RUNS_ENABLED, false));
  }

  async callProvider(projectSlug, prompt, thread, options = {}) {
    if (options.liveRun === true) {
      if (!this.liveRunsEnabled) {
        throw new Error('Live Claude planner runs are disabled. Enable ANTHROPIC_LIVE_RUNS_ENABLED and ANTHROPIC_PLANNER_LIVE_RUNS_ENABLED.');
      }
      if (!this.responsesAdapter) {
        throw new Error('Live Claude planner run requested but Claude adapter is unavailable.');
      }
      const runContext = options.runContext ?? {};
      const result = await this.responsesAdapter.execute('planner', runContext, {
        model: runContext.targetModel ?? options.model
      });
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
      return buildLocalAgentResponse('claude', projectSlug, prompt, options);
    }
    const payload = { prompt, threadId: thread.agentId };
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
      throw new Error(`Claude planner request failed (${response.status})`);
    }
    const data = await response.json();
    return { text: data.text ?? data.result ?? data.output ?? '' };
  }
}

module.exports = ClaudePlannerAgent;
