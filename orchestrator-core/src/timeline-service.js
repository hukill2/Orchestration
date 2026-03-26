const fs = require('fs');
const path = require('path');
const { sanitizeProjectSlug, ensureSafePath } = require('./utils/validation');

class TimelineService {
  constructor({ projectsDir, stateManager }) {
    this.stateManager = stateManager;
    this.projectsDir = path.resolve(projectsDir);
    this.logDir = path.join(this.projectsDir, 'logs');
  }

  ensureLogDir() {
    fs.mkdirSync(this.logDir, { recursive: true });
  }

  resolveLogPath(projectSlug) {
    const safeSlug = sanitizeProjectSlug(projectSlug);
    this.ensureLogDir();
    return ensureSafePath(this.logDir, path.join(this.logDir, `${safeSlug}.log`));
  }

  async readLogEntries(projectSlug) {
    const file = this.resolveLogPath(projectSlug);
    try {
      const payload = await fs.promises.readFile(file, 'utf8');
      return payload
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          try {
            return JSON.parse(line);
          } catch (error) {
            return null;
          }
        })
        .filter(Boolean)
        .map((entry) => this.normalizeLogEntry(entry));
    } catch (error) {
      if (error.code === 'ENOENT') {
        return [];
      }
      throw error;
    }
  }

  normalizeLogEntry(entry) {
    return {
      source: entry.source ?? 'log',
      type: entry.type ?? entry.eventType ?? 'log',
      timestamp: entry.timestamp ?? entry.time ?? new Date().toISOString(),
      taskId: entry.taskId ?? null,
      correlationId: entry.correlationId ?? entry.metadata?.correlationId ?? '',
      decisionSource: entry.decisionSource ?? entry.source ?? 'system',
      riskLevel: entry.riskLevel ?? entry.metadata?.riskLevel ?? '',
      outcome: entry.outcome ?? entry.metadata?.outcome ?? '',
      failureReason: entry.failureReason ?? entry.metadata?.failureReason ?? '',
      message: entry.message ?? entry.note ?? '',
      metadata: entry.metadata ?? {}
    };
  }

  async readTaskHistory(projectSlug) {
    const tasks = await this.stateManager.readTasks(projectSlug);
    const entries = [];
    tasks.forEach((task) => {
      const history = task.history ?? [];
      history.forEach((entry) => {
        entries.push({
          source: 'history',
          type: entry.type ?? 'task.history',
          timestamp: entry.timestamp ?? new Date().toISOString(),
          taskId: task.id,
          correlationId: entry.correlationId ?? '',
          decisionSource: entry.source ?? entry.actor ?? 'system',
          riskLevel: entry.riskLevel ?? task.metadata?.riskLevel ?? '',
          outcome: entry.outcome ?? '',
          failureReason: entry.failureReason ?? '',
          message: entry.note ?? entry.message ?? '',
          metadata: entry.metadata ?? {}
        });
      });
    });
    return entries;
  }

  applyFilters(entries, filters = {}) {
    return entries.filter((entry) => {
      if (filters.taskId && entry.taskId !== filters.taskId) {
        return false;
      }
      if (filters.correlationId && entry.correlationId !== filters.correlationId) {
        return false;
      }
      if (filters.outcome && entry.outcome !== filters.outcome) {
        return false;
      }
      if (filters.eventType && entry.type !== filters.eventType) {
        return false;
      }
      return true;
    });
  }

  sortEntries(entries = []) {
    return [...entries].sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  }

  async getTimeline(projectSlug, filters = {}, limit = 50) {
    const [logs, history] = await Promise.all([
      this.readLogEntries(projectSlug),
      this.readTaskHistory(projectSlug)
    ]);
    const entries = this.sortEntries([...logs, ...history]);
    const filtered = this.applyFilters(entries, filters);
    if (limit && limit > 0) {
      return filtered.slice(0, limit);
    }
    return filtered;
  }
}

module.exports = TimelineService;
