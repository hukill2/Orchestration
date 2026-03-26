'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { BaseAgent } = require('./base-agent');

const CRAWLER_CWD = 'E:\\Teach.Ai\\Tools\\Crawler';
const FREECAD_RUN_SUMMARY_PATH = path.join(CRAWLER_CWD, 'projects', 'freecad', 'run-summary.json');
const DEFAULT_CRAWLER_TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes

class CrawlerAgent extends BaseAgent {
  constructor(options = {}) {
    super({ ...options, agentId: 'crawler' });
    this.supportsTaskExecutionWithoutLiveRun = true;
    this.crawlerCwd = options.crawlerCwd ?? CRAWLER_CWD;
    this.runSummaryPath = options.runSummaryPath ?? FREECAD_RUN_SUMMARY_PATH;
    this.freecadExecutable =
      options.freecadExecutable ??
      process.env.FREECAD_SESSION_EXECUTABLE ??
      'C:\\Program Files\\FreeCAD 1.0\\bin\\freecad.exe';
    this.crawlerTimeoutMs = options.crawlerTimeoutMs ?? DEFAULT_CRAWLER_TIMEOUT_MS;
  }

  async callProvider(projectSlug, prompt, thread, options = {}) {
    const correlationId = options.correlationId ?? '';
    const taskId = options.runContext?.taskId ?? '';

    this._log('info', 'CrawlerAgent: starting crawler run', { projectSlug, taskId, correlationId });

    let exitCode;
    let stdout = '';
    let stderr = '';

    try {
      ({ exitCode, stdout, stderr } = await this._spawnCrawler());
    } catch (err) {
      const reason = err.message ?? String(err);
      this._log('error', `CrawlerAgent: subprocess error: ${reason}`, { projectSlug, taskId });
      return this._buildFailureResponse('subprocess_error', reason, correlationId);
    }

    // Exit codes: 0=ok, 1=partial, 2=unhandled exception (see crawler/cli.py)
    const succeeded = exitCode === 0;
    const crashed = exitCode !== 0 && exitCode !== 1;

    if (crashed) {
      const reason = `Crawler process exited with code ${exitCode}. stderr: ${stderr.slice(0, 500)}`;
      this._log('error', 'CrawlerAgent: crawler crashed', { projectSlug, exitCode });
      return this._buildFailureResponse('crawler_crashed', reason, correlationId);
    }

    let runSummary = null;
    try {
      const raw = fs.readFileSync(this.runSummaryPath, 'utf-8');
      runSummary = JSON.parse(raw);
    } catch (err) {
      this._log('warn', `CrawlerAgent: could not read run-summary.json: ${err.message}`, { projectSlug });
    }

    const laneOutcomes = runSummary?.lane_outcomes ?? {};
    const artifactPaths = runSummary?.artifact_paths ?? {};
    const transitionStatus = runSummary?.transition_status ?? '';
    const disposition = runSummary?.disposition ?? '';
    const freshDocumentEstablished = runSummary?.fresh_document_established ?? null;

    const classifiedOutcome = this._classifyOutcome(exitCode, laneOutcomes, transitionStatus, disposition);

    const statusLabel = succeeded ? 'ok' : 'partial';
    const summary =
      `Crawler run ${statusLabel}. ` +
      `Lanes: docs=${laneOutcomes.docs ?? '?'}, ui=${laneOutcomes.ui ?? '?'}, ` +
      `fusion=${laneOutcomes.fusion ?? '?'}. ` +
      `Transition: ${transitionStatus}. Disposition: ${disposition}. ` +
      `Classified: ${classifiedOutcome}.`;

    this._log('info', 'CrawlerAgent: run complete', {
      projectSlug,
      exitCode,
      classifiedOutcome,
      laneOutcomes
    });

    return {
      text: summary,
      summary,
      provider: 'crawler',
      targetProfile: 'crawler',
      externalResponseId: runSummary?.run_id ?? correlationId,
      status: succeeded ? 'completed' : 'partial',
      metadata: {
        exitCode,
        runId: runSummary?.run_id ?? null,
        laneOutcomes,
        artifactPaths,
        transitionStatus,
        disposition,
        freshDocumentEstablished,
        classifiedOutcome,
        rawSummaryAvailable: runSummary !== null,
        stdout: stdout.slice(-2000),
        stderr: stderr.slice(-500)
      }
    };
  }

  _spawnCrawler() {
    return new Promise((resolve, reject) => {
      const env = {
        ...process.env,
        FREECAD_SESSION_HARNESS: 'true',
        FREECAD_SESSION_EXECUTABLE: this.freecadExecutable,
        FREECAD_SESSION_RESTART_BETWEEN_RUNS: 'true'
      };

      const child = spawn('python', ['-m', 'crawler', 'run', 'freecad'], {
        cwd: this.crawlerCwd,
        env,
        windowsHide: true
      });

      let stdout = '';
      let stderr = '';

      child.stdout.on('data', (chunk) => {
        const text = chunk.toString();
        stdout += text;
        this._log('debug', `[crawler stdout] ${text.trimEnd()}`);
      });

      child.stderr.on('data', (chunk) => {
        const text = chunk.toString();
        stderr += text;
        this._log('debug', `[crawler stderr] ${text.trimEnd()}`);
      });

      const timer = setTimeout(() => {
        child.kill('SIGTERM');
        reject(new Error(`Crawler subprocess timed out after ${this.crawlerTimeoutMs}ms`));
      }, this.crawlerTimeoutMs);

      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ exitCode: code ?? -1, stdout, stderr });
      });

      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  _classifyOutcome(exitCode, laneOutcomes, transitionStatus, disposition) {
    if (exitCode === 2) return 'environment_blocked';
    const uiOutcome = laneOutcomes.ui ?? '';
    const docsOutcome = laneOutcomes.docs ?? '';
    const fusionOutcome = laneOutcomes.fusion ?? '';
    // UI refused = FreeCAD not present or session rejected
    if (uiOutcome === 'refused') return 'environment_blocked';
    // Explicit block signals from transition/disposition records
    if (transitionStatus === 'blocked' || disposition === 'blocked') return 'session_blocked';
    // Full success: all lanes ok and clean exit
    if (exitCode === 0 && docsOutcome === 'ok' && uiOutcome === 'ok' && fusionOutcome === 'ok') {
      return 'success';
    }
    // Otherwise partial
    return 'partial_success';
  }

  _buildFailureResponse(classification, reason, correlationId) {
    return {
      text: `Crawler run failed: ${reason}`,
      summary: `Crawler run failed (${classification}): ${reason.slice(0, 200)}`,
      provider: 'crawler',
      targetProfile: 'crawler',
      externalResponseId: correlationId,
      status: 'failed',
      metadata: {
        classifiedOutcome: classification,
        failureReason: reason,
        laneOutcomes: {},
        artifactPaths: {}
      }
    };
  }

  _log(level, message, meta = {}) {
    if (!this.logger) return;
    const fn = this.logger[level] ?? this.logger.info;
    if (typeof fn === 'function') {
      fn.call(this.logger, message, meta);
    }
  }
}

module.exports = CrawlerAgent;
