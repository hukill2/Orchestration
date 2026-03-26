const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { sanitizeProjectSlug, ensureSafePath } = require('./utils/validation');

const READ_RETRY_ATTEMPTS = 3;
const READ_RETRY_DELAY_MS = 15;

class StateManager {
  constructor(baseDir, options = {}) {
    this.baseDir = path.resolve(baseDir);
    this.dryRun = Boolean(options.dryRun);
    const maxSnapshots = Number(options.snapshotRetention?.maxSnapshotsPerTask ?? options.maxSnapshotsPerTask ?? 120);
    this.snapshotRetention = {
      maxSnapshotsPerTask: Number.isFinite(maxSnapshots) && maxSnapshots > 0 ? Math.floor(maxSnapshots) : 120,
      archive: {
        enabled: false,
        mode: 'manual-export',
        targetFile: 'run-snapshots.archive.jsonl'
      }
    };
    this.cache = new Map();
    this.runSnapshotCache = new Map();
    this.projectLocks = new Map();
    if (!this.dryRun) {
      this.ensureDirectory(this.baseDir);
    }
  }
  ensureDirectory(dir) {
    if (this.dryRun) {
      return;
    }
    fs.mkdirSync(dir, { recursive: true });
  }

  cloneTasks(tasks = []) {
    return JSON.parse(JSON.stringify(tasks));
  }

  cacheTasks(projectSlug, tasks) {
    this.cache.set(projectSlug, this.cloneTasks(tasks));
  }

  getCachedTasks(projectSlug) {
    const cached = this.cache.get(projectSlug);
    return cached ? this.cloneTasks(cached) : null;
  }

  cloneRunSnapshotStore(store = { version: 1, tasks: {} }) {
    return JSON.parse(JSON.stringify(store));
  }

  cacheRunSnapshotStore(projectSlug, store) {
    this.runSnapshotCache.set(projectSlug, this.cloneRunSnapshotStore(store));
  }

  getCachedRunSnapshotStore(projectSlug) {
    const cached = this.runSnapshotCache.get(projectSlug);
    return cached ? this.cloneRunSnapshotStore(cached) : null;
  }

  ensureLinkageStructure(task) {
    if (!task.linkage || typeof task.linkage !== 'object') {
      task.linkage = {
        claudeThreadEntries: [],
        claudeCodeThreadEntries: [],
        approvalActions: [],
        sourceContexts: []
      };
      return;
    }
    task.linkage.claudeThreadEntries = Array.isArray(task.linkage.claudeThreadEntries)
      ? task.linkage.claudeThreadEntries
      : [];
    task.linkage.claudeCodeThreadEntries = Array.isArray(task.linkage.claudeCodeThreadEntries)
      ? task.linkage.claudeCodeThreadEntries
      : [];
    task.linkage.approvalActions = Array.isArray(task.linkage.approvalActions)
      ? task.linkage.approvalActions
      : [];
    task.linkage.sourceContexts = Array.isArray(task.linkage.sourceContexts)
      ? task.linkage.sourceContexts
      : [];
  }

  normalizeTaskStatus(status) {
    const normalized = String(status ?? '').trim().toLowerCase();
    const legacyMap = {
      pending: 'draft',
      proposed: 'draft',
      approved: 'ready',
      executing: 'running',
      complete: 'done',
      paused: 'blocked'
    };
    return legacyMap[normalized] ?? (normalized || 'draft');
  }

  normalizeTaskRecord(task = {}) {
    const normalized = { ...task };
    normalized.status = this.normalizeTaskStatus(normalized.status);
    normalized.metadata = normalized.metadata && typeof normalized.metadata === 'object' ? normalized.metadata : {};
    if (typeof normalized.isReady !== 'boolean') {
      normalized.isReady = ['ready', 'running', 'done'].includes(normalized.status);
    }
    if (typeof normalized.isApproved !== 'boolean') {
      normalized.isApproved = Boolean(normalized.metadata.approved);
    }
    if (!Array.isArray(normalized.history)) {
      normalized.history = [];
    }
    this.ensureLinkageStructure(normalized);
    return normalized;
  }

  normalizeLinkEntry(value) {
    if (!value) {
      return null;
    }
    if (typeof value === 'string') {
      return { id: value };
    }
    if (typeof value === 'object') {
      return { ...value, id: value.id ?? crypto.randomUUID() };
    }
    return null;
  }

  resolveProjectDir(projectSlug) {
    const slug = sanitizeProjectSlug(projectSlug);
    const projectDir = path.join(this.baseDir, slug);
    const safeDir = ensureSafePath(this.baseDir, projectDir);
    this.ensureDirectory(safeDir);
    return safeDir;
  }

  resolveTasksFile(projectSlug) {
    const projectDir = this.resolveProjectDir(projectSlug);
    return ensureSafePath(projectDir, path.join(projectDir, 'tasks.json'));
  }

  resolveRunSnapshotsFile(projectSlug) {
    const projectDir = this.resolveProjectDir(projectSlug);
    return ensureSafePath(projectDir, path.join(projectDir, 'run-snapshots.json'));
  }

  async withProjectLock(projectSlug, work) {
    const lockKey = sanitizeProjectSlug(projectSlug);
    const previous = this.projectLocks.get(lockKey) ?? Promise.resolve();
    const next = previous
      .catch(() => {})
      .then(() => work());
    this.projectLocks.set(lockKey, next);
    try {
      return await next;
    } finally {
      if (this.projectLocks.get(lockKey) === next) {
        this.projectLocks.delete(lockKey);
      }
    }
  }

  async readTasks(projectSlug) {
    if (this.dryRun) {
      return this.getCachedTasks(projectSlug) ?? [];
    }
    const file = this.resolveTasksFile(projectSlug);
    const tasks = await this.readJsonFileWithRetry(file, () => [], (parsed) =>
      Array.isArray(parsed) ? parsed.map((task) => this.normalizeTaskRecord(task)) : []
    );
    return tasks;
  }

  normalizeRunSnapshotStore(store) {
    if (!store || typeof store !== 'object' || Array.isArray(store)) {
      return { version: 1, tasks: {} };
    }
    const tasks = store.tasks && typeof store.tasks === 'object' && !Array.isArray(store.tasks)
      ? store.tasks
      : {};
    const normalizedTasks = {};
    Object.keys(tasks).forEach((taskId) => {
      normalizedTasks[taskId] = Array.isArray(tasks[taskId]) ? tasks[taskId] : [];
    });
    return {
      version: typeof store.version === 'number' ? store.version : 1,
      tasks: normalizedTasks
    };
  }

  async readRunSnapshotStore(projectSlug) {
    if (this.dryRun) {
      return this.getCachedRunSnapshotStore(projectSlug) ?? { version: 1, tasks: {} };
    }
    const file = this.resolveRunSnapshotsFile(projectSlug);
    return this.readJsonFileWithRetry(file, () => ({ version: 1, tasks: {} }), (parsed) =>
      this.normalizeRunSnapshotStore(parsed)
    );
  }

  async readJsonFileWithRetry(file, missingFactory, normalizer = null) {
    for (let attempt = 0; attempt < READ_RETRY_ATTEMPTS; attempt += 1) {
      try {
        const payload = await fs.promises.readFile(file, 'utf8');
        const parsed = JSON.parse(payload);
        return typeof normalizer === 'function' ? normalizer(parsed) : parsed;
      } catch (error) {
        if (error.code === 'ENOENT') {
          return missingFactory();
        }
        const retryableParseFailure = error instanceof SyntaxError || error.name === 'SyntaxError';
        if (!retryableParseFailure || attempt === READ_RETRY_ATTEMPTS - 1) {
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, READ_RETRY_DELAY_MS));
      }
    }
    return missingFactory();
  }

  async writeRunSnapshotStoreNoLock(projectSlug, store) {
    const normalized = this.normalizeRunSnapshotStore(store);
    if (this.dryRun) {
      this.cacheRunSnapshotStore(projectSlug, normalized);
      return normalized;
    }
    const file = this.resolveRunSnapshotsFile(projectSlug);
    await fs.promises.writeFile(file, JSON.stringify(normalized, null, 2), 'utf8');
    return normalized;
  }

  async appendRunSnapshot(projectSlug, taskId, snapshot) {
    return this.withProjectLock(projectSlug, async () => {
      const store = await this.readRunSnapshotStore(projectSlug);
      const current = Array.isArray(store.tasks[taskId]) ? store.tasks[taskId] : [];
      current.push({
        ...snapshot,
        timestamp: snapshot.timestamp ?? new Date().toISOString()
      });
      if (current.length > this.snapshotRetention.maxSnapshotsPerTask) {
        store.tasks[taskId] = current.slice(current.length - this.snapshotRetention.maxSnapshotsPerTask);
      } else {
        store.tasks[taskId] = current;
      }
      const saved = await this.writeRunSnapshotStoreNoLock(projectSlug, store);
      return saved.tasks[taskId] ?? [];
    });
  }

  async readRunSnapshots(projectSlug, taskId) {
    const store = await this.readRunSnapshotStore(projectSlug);
    if (taskId) {
      return Array.isArray(store.tasks[taskId]) ? [...store.tasks[taskId]] : [];
    }
    return store.tasks;
  }

  snapshotKey(entry = {}) {
    return `${entry.runId ?? ''}:${entry.kind ?? ''}:${entry.timestamp ?? ''}:${entry.correlationId ?? ''}`;
  }

  async migrateLegacyRunSnapshots(projectSlug, options = {}) {
    const pruneInline = Boolean(options.pruneInline);
    return this.withProjectLock(projectSlug, async () => {
      const tasks = await this.readTasks(projectSlug);
      const store = await this.readRunSnapshotStore(projectSlug);
      let tasksWithLegacy = 0;
      let migratedCount = 0;
      let dedupedCount = 0;
      let prunedTasks = 0;

      tasks.forEach((task) => {
        const legacy = Array.isArray(task.runSnapshots) ? task.runSnapshots : [];
        if (legacy.length === 0) {
          return;
        }
        tasksWithLegacy += 1;
        const external = Array.isArray(store.tasks[task.id]) ? [...store.tasks[task.id]] : [];
        const seen = new Set(external.map((entry) => this.snapshotKey(entry)));

        legacy.forEach((entry) => {
          const snapshot = {
            ...entry,
            timestamp: entry.timestamp ?? new Date().toISOString()
          };
          const key = this.snapshotKey(snapshot);
          if (seen.has(key)) {
            dedupedCount += 1;
            return;
          }
          seen.add(key);
          external.push(snapshot);
          migratedCount += 1;
        });

        if (external.length > this.snapshotRetention.maxSnapshotsPerTask) {
          store.tasks[task.id] = external.slice(external.length - this.snapshotRetention.maxSnapshotsPerTask);
        } else {
          store.tasks[task.id] = external;
        }

        if (pruneInline) {
          delete task.runSnapshots;
          prunedTasks += 1;
        }
      });

      await this.writeRunSnapshotStoreNoLock(projectSlug, store);
      if (pruneInline) {
        await this.writeTasksNoLock(projectSlug, tasks);
      }

      return {
        projectSlug,
        tasksWithLegacy,
        migratedCount,
        dedupedCount,
        pruneInline,
        prunedTasks,
        retention: this.getSnapshotRetentionPolicy()
      };
    });
  }

  getSnapshotRetentionPolicy() {
    return {
      ...this.snapshotRetention,
      projectScoped: true
    };
  }

  async writeTasksNoLock(projectSlug, tasks) {
    const normalizedTasks = Array.isArray(tasks) ? tasks.map((task) => this.normalizeTaskRecord(task)) : [];
    if (this.dryRun) {
      this.cacheTasks(projectSlug, normalizedTasks);
      return;
    }
    const file = this.resolveTasksFile(projectSlug);
    await fs.promises.writeFile(file, JSON.stringify(normalizedTasks, null, 2), 'utf8');
  }

  async writeTasks(projectSlug, tasks) {
    return this.withProjectLock(projectSlug, async () => {
      await this.writeTasksNoLock(projectSlug, tasks);
    });
  }

  async upsertTask(projectSlug, task) {
    return this.withProjectLock(projectSlug, async () => {
      const tasks = await this.readTasks(projectSlug);
      const index = tasks.findIndex((entry) => entry.id === task.id);
      const now = new Date().toISOString();
      const normalizedTask = this.normalizeTaskRecord(task);
      if (index === -1) {
        tasks.push({ ...normalizedTask, createdAt: normalizedTask.createdAt ?? now, updatedAt: now });
      } else {
        tasks[index] = this.normalizeTaskRecord({ ...tasks[index], ...normalizedTask, updatedAt: now });
      }
      await this.writeTasksNoLock(projectSlug, tasks);
      return index === -1 ? tasks[tasks.length - 1] : tasks[index];
    });
  }

  async getTask(projectSlug, taskId) {
    const tasks = await this.readTasks(projectSlug);
    return tasks.find((task) => task.id === taskId) ?? null;
  }

  async mutateTask(projectSlug, taskId, mutator) {
    return this.withProjectLock(projectSlug, async () => {
      const tasks = await this.readTasks(projectSlug);
      const index = tasks.findIndex((task) => task.id === taskId);
      if (index === -1) {
        throw new Error(`Task ${taskId} not found for project ${projectSlug}`);
      }
      const draft = { ...tasks[index] };
      mutator(draft);
      const normalizedDraft = this.normalizeTaskRecord(draft);
      normalizedDraft.updatedAt = new Date().toISOString();
      tasks[index] = normalizedDraft;
      await this.writeTasksNoLock(projectSlug, tasks);
      return normalizedDraft;
    });
  }

  async addHistoryEntry(projectSlug, taskId, entry) {
    return this.mutateTask(projectSlug, taskId, (task) => {
      task.history = task.history ?? [];
      task.history.push({ ...entry, timestamp: new Date().toISOString() });
    });
  }

  async addLink(projectSlug, taskId, category, value) {
    const entry = this.normalizeLinkEntry(value);
    if (!entry || !category) {
      return;
    }
    await this.mutateTask(projectSlug, taskId, (task) => {
      this.ensureLinkageStructure(task);
      const list = task.linkage[category] ?? [];
      if (!list.some((item) => item.id === entry.id)) {
        list.push(entry);
      }
      task.linkage[category] = list;
    });
  }
}

module.exports = StateManager;
