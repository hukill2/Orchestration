const DEFAULT_BASE_URL = 'https://api.anthropic.com/v1';
const DEFAULT_TIMEOUT_MS = 25000;
const ANTHROPIC_VERSION = '2023-06-01';

const TARGET_PROFILES = Object.freeze({
  planner: {
    modelEnv: 'ANTHROPIC_PLANNER_MODEL',
    systemPrompt:
      'You are the planner profile. Produce concise task planning output aligned with the provided execution context.'
  },
  executor: {
    modelEnv: 'ANTHROPIC_EXECUTOR_MODEL',
    systemPrompt:
      'You are the executor profile. Produce implementation-focused output aligned with the provided execution context.'
  }
});

class ClaudeAdapterError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = this.constructor.name;
    this.code = options.code ?? 'claude_adapter_error';
    this.provider = 'anthropic-claude';
    this.targetProfile = options.targetProfile ?? null;
    this.statusCode = options.statusCode ?? null;
    this.retryable = Boolean(options.retryable);
    this.details = options.details ?? {};
    this.operatorMessage = options.operatorMessage ?? message;
  }
}

class ClaudeAdapterConfigError extends ClaudeAdapterError {
  constructor(message, options = {}) {
    super(message, {
      ...options,
      code: options.code ?? 'claude_adapter_config_error',
      retryable: false
    });
  }
}

class ClaudeAdapterRequestError extends ClaudeAdapterError {
  constructor(message, options = {}) {
    super(message, {
      ...options,
      code: options.code ?? 'claude_adapter_request_error',
      retryable: options.retryable ?? true
    });
  }
}

class ClaudeAdapterTimeoutError extends ClaudeAdapterRequestError {
  constructor(message, options = {}) {
    super(message, {
      ...options,
      code: options.code ?? 'claude_adapter_timeout',
      retryable: true
    });
  }
}

class ClaudeAdapterResponseError extends ClaudeAdapterError {
  constructor(message, options = {}) {
    super(message, {
      ...options,
      code: options.code ?? 'claude_adapter_response_error',
      retryable: false
    });
  }
}

class ClaudeAdapter {
  constructor(options = {}) {
    this.apiKey = options.apiKey ?? process.env.ANTHROPIC_API_KEY ?? '';
    this.baseUrl = (options.baseUrl ?? process.env.ANTHROPIC_BASE_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.timeoutMs = Number(options.timeoutMs ?? process.env.ANTHROPIC_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS);
    this.models = {
      planner: options.models?.planner ?? process.env.ANTHROPIC_PLANNER_MODEL ?? '',
      executor: options.models?.executor ?? process.env.ANTHROPIC_EXECUTOR_MODEL ?? ''
    };
  }

  isProfileConfigured(targetProfile) {
    try {
      this.resolveTargetConfig(targetProfile);
      return true;
    } catch (error) {
      if (error instanceof ClaudeAdapterConfigError) {
        return false;
      }
      throw error;
    }
  }

  resolveTargetConfig(targetProfile) {
    const profile = String(targetProfile ?? '').trim().toLowerCase();
    const profileConfig = TARGET_PROFILES[profile];
    if (!profileConfig) {
      throw new ClaudeAdapterConfigError(`Unsupported target profile: ${targetProfile}`, {
        targetProfile: profile || null,
        operatorMessage: 'Unsupported Claude adapter target profile. Use "planner" or "executor".'
      });
    }
    if (!this.apiKey) {
      throw new ClaudeAdapterConfigError('Missing Anthropic API key', {
        targetProfile: profile,
        details: { envVar: 'ANTHROPIC_API_KEY' },
        operatorMessage: 'Claude adapter is not configured: set ANTHROPIC_API_KEY.'
      });
    }
    const model = String(this.models[profile] ?? '').trim();
    if (!model) {
      throw new ClaudeAdapterConfigError(`Missing model for ${profile} profile`, {
        targetProfile: profile,
        details: { envVar: profileConfig.modelEnv },
        operatorMessage: `Claude adapter is not configured: set ${profileConfig.modelEnv}.`
      });
    }
    if (!this.baseUrl) {
      throw new ClaudeAdapterConfigError('Missing Anthropic base URL', {
        targetProfile: profile,
        details: { envVar: 'ANTHROPIC_BASE_URL' },
        operatorMessage: 'Claude adapter is not configured: set ANTHROPIC_BASE_URL.'
      });
    }
    return {
      targetProfile: profile,
      model,
      url: `${this.baseUrl}/messages`,
      timeoutMs: Number.isFinite(this.timeoutMs) && this.timeoutMs > 0 ? this.timeoutMs : DEFAULT_TIMEOUT_MS,
      systemPrompt: profileConfig.systemPrompt
    };
  }

  mapRunContext(targetProfile, runContext = {}) {
    const taskSummary = runContext.taskSummary ?? {};
    const approvalState = runContext.approvalState ?? {};
    const approvalDetails = runContext.approvalDetails ?? {};
    const sendPackage = runContext.sendPackage ?? {};
    const sourceContext = runContext.sourceContext ?? {};
    const compactPromptSummary = runContext.compactPromptSummary ?? {};
    const selectedSourceFiles =
      Array.isArray(sendPackage.selectedSourceFiles) && sendPackage.selectedSourceFiles.length
        ? sendPackage.selectedSourceFiles
        : Array.isArray(sourceContext.selectedEntries)
        ? sourceContext.selectedEntries.map((entry) => entry?.name).filter(Boolean)
        : [];
    const sourceContents = Array.isArray(sourceContext.contentEntries)
      ? sourceContext.contentEntries
          .filter((entry) => typeof entry?.excerpt === 'string' && entry.excerpt.trim())
          .map((entry) => ({
            file: entry.relativePath ?? entry.name ?? '',
            excerpt: entry.excerpt,
            truncated: Boolean(entry.truncated),
            charCount: entry.charCount ?? null
          }))
      : [];
    const sourceOverrides = sendPackage.sourceOverrides ?? sourceContext.preferences ?? { pinned: [], excluded: [] };
    return {
      targetProfile,
      task: {
        id: runContext.taskId ?? taskSummary.id ?? '',
        title: taskSummary.title ?? '',
        objective: taskSummary.objective ?? '',
        description: taskSummary.description ?? '',
        status: taskSummary.status ?? '',
        priority: taskSummary.priority ?? null,
        riskLevel: taskSummary.riskLevel ?? approvalDetails.riskLevel ?? ''
      },
      approval: {
        required: Boolean(approvalState.required),
        approved: Boolean(approvalState.approved),
        comment: approvalState.comment ?? sendPackage.approvalComment ?? '',
        reason: approvalDetails.reason ?? '',
        requestType: approvalDetails.requestType ?? 'run'
      },
      sourceContext: {
        summary: compactPromptSummary.sourceContextSummary ?? '',
        resolvedPath: sourceContext.resolvedPath ?? '',
        selectedFiles: selectedSourceFiles,
        sourceOverrides,
        contents: sourceContents
      },
      operator: {
        note: sendPackage.operatorNote ?? '',
        approvalComment: sendPackage.approvalComment ?? ''
      },
      instructions: String(runContext.prompt ?? runContext.instructions ?? '').trim(),
      runtime: {
        mode: runContext.mode ?? '',
        dryRun: Boolean(runContext.dryRun),
        runId: runContext.runId ?? ''
      }
    };
  }

  buildRequest(targetProfile, runContext = {}, options = {}) {
    const config = this.resolveTargetConfig(targetProfile);
    const mapped = this.mapRunContext(config.targetProfile, runContext);
    const selectedModel = String(options.model ?? runContext.targetModel ?? config.model).trim() || config.model;
    const contextJson = JSON.stringify(mapped, null, 2);
    const userText = mapped.instructions
      ? `Follow these orchestrator response instructions exactly:\n${mapped.instructions}\n\nOrchestrator execution context:\n${contextJson}`
      : `Orchestrator execution context:\n${contextJson}`;

    const requestBody = {
      model: selectedModel,
      max_tokens: 4096,
      system: config.systemPrompt,
      messages: [
        {
          role: 'user',
          content: userText
        }
      ]
    };
    return {
      url: config.url,
      headers: {
        'x-api-key': this.apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
        'Content-Type': 'application/json'
      },
      timeoutMs: config.timeoutMs,
      body: requestBody
    };
  }

  extractTextFromResponse(payload) {
    const blocks = [];
    if (Array.isArray(payload?.content)) {
      payload.content.forEach((block) => {
        if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
          blocks.push(block.text.trim());
        }
      });
    }
    return blocks.join('\n\n').trim();
  }

  normalizeResponse(targetProfile, payload, requestMeta = {}) {
    const externalResponseId = String(payload?.id ?? '').trim();
    if (!externalResponseId) {
      throw new ClaudeAdapterResponseError('Malformed Claude response payload: missing response id', {
        targetProfile,
        details: { reason: 'missing_id' },
        operatorMessage: 'Anthropic returned an unreadable response (missing response id).'
      });
    }
    const content = this.extractTextFromResponse(payload);
    if (!content) {
      throw new ClaudeAdapterResponseError('Malformed Claude response payload: no textual output', {
        targetProfile,
        details: { reason: 'missing_content', responseId: externalResponseId },
        operatorMessage: `Anthropic response ${externalResponseId} did not include readable output.`
      });
    }
    const stopReason = String(payload?.stop_reason ?? 'end_turn');
    return {
      provider: 'anthropic-claude',
      targetProfile,
      externalResponseId,
      status: stopReason === 'end_turn' ? 'completed' : stopReason,
      summary: content.slice(0, 600),
      content,
      metadata: {
        model: payload?.model ?? requestMeta.model ?? '',
        usage: payload?.usage ?? null,
        finishReason: stopReason,
        outputItems: Array.isArray(payload?.content) ? payload.content.length : 0
      }
    };
  }

  async execute(targetProfile, runContext = {}, options = {}) {
    const request = this.buildRequest(targetProfile, runContext, options);
    const fetchImpl = options.fetchImpl ?? fetch;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), request.timeoutMs);
    let response;
    try {
      response = await fetchImpl(request.url, {
        method: 'POST',
        headers: request.headers,
        body: JSON.stringify(request.body),
        signal: controller.signal
      });
    } catch (error) {
      clearTimeout(timeout);
      if (error?.name === 'AbortError') {
        throw new ClaudeAdapterTimeoutError('Anthropic Claude request timed out', {
          targetProfile,
          details: { timeoutMs: request.timeoutMs },
          operatorMessage: `Anthropic request timed out after ${request.timeoutMs}ms.`
        });
      }
      throw new ClaudeAdapterRequestError('Anthropic Claude request failed before completion', {
        targetProfile,
        details: { error: error?.message ?? String(error) },
        operatorMessage: `Anthropic request failed: ${error?.message ?? 'unknown error'}`
      });
    } finally {
      clearTimeout(timeout);
    }

    let payload = null;
    try {
      payload = await response.json();
    } catch (error) {}

    if (!response.ok) {
      const providerMessage =
        payload?.error?.message ??
        payload?.message ??
        `Anthropic Claude request failed with status ${response.status}`;
      throw new ClaudeAdapterRequestError(providerMessage, {
        targetProfile,
        statusCode: response.status,
        retryable: response.status >= 500,
        details: { responseBody: payload },
        operatorMessage: `Anthropic request failed (${response.status}): ${providerMessage}`
      });
    }

    const normalized = this.normalizeResponse(targetProfile, payload, {
      model: request.body.model
    });

    return {
      request: request.body,
      response: normalized
    };
  }
}

// Legacy alias so any code that still imports OpenAIResponsesAdapter works during transition
const OpenAIResponsesAdapter = ClaudeAdapter;

module.exports = {
  ClaudeAdapter,
  OpenAIResponsesAdapter,
  TARGET_PROFILES,
  ClaudeAdapterError,
  ClaudeAdapterConfigError,
  ClaudeAdapterRequestError,
  ClaudeAdapterTimeoutError,
  ClaudeAdapterResponseError,
  // Legacy error name aliases
  ResponsesAdapterError: ClaudeAdapterError,
  ResponsesAdapterConfigError: ClaudeAdapterConfigError,
  ResponsesAdapterRequestError: ClaudeAdapterRequestError,
  ResponsesAdapterTimeoutError: ClaudeAdapterTimeoutError,
  ResponsesAdapterResponseError: ClaudeAdapterResponseError
};
