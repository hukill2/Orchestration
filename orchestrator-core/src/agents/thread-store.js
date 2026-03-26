const fs = require('fs');
const path = require('path');
const { sanitizeProjectSlug, ensureSafePath } = require('../utils/validation');

class ThreadStore {
  constructor(baseDir, options = {}) {
    this.baseDir = path.resolve(baseDir);
    this.dryRun = Boolean(options.dryRun);
    this.memoryThreads = new Map();
    this.ensureDirectory(this.baseDir);
  }

  ensureDirectory(dir) {
    if (this.dryRun) {
      return;
    }
    fs.mkdirSync(dir, { recursive: true });
  }

  resolveThreadDir(projectSlug) {
    const slug = sanitizeProjectSlug(projectSlug);
    const dir = path.join(this.baseDir, slug);
    const safeDir = ensureSafePath(this.baseDir, dir);
    this.ensureDirectory(safeDir);
    return safeDir;
  }

  resolveThreadFile(projectSlug, agentId) {
    const threadDir = this.resolveThreadDir(projectSlug);
    return ensureSafePath(threadDir, path.join(threadDir, `${agentId}-thread.json`));
  }

  async readThread(projectSlug, agentId) {
    const cacheKey = `${projectSlug}:${agentId}`;
    if (this.dryRun) {
      const cached = this.memoryThreads.get(cacheKey);
      if (cached) {
        return JSON.parse(JSON.stringify(cached));
      }
    }
    const file = this.resolveThreadFile(projectSlug, agentId);
    try {
      const payload = await fs.promises.readFile(file, 'utf8');
      return JSON.parse(payload);
    } catch (error) {
      if (error.code === 'ENOENT') {
        return { agentId, history: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
      }
      throw error;
    }
  }

  async writeThread(projectSlug, agentId, thread) {
    const file = this.resolveThreadFile(projectSlug, agentId);
    const enriched = {
      ...thread,
      agentId,
      updatedAt: new Date().toISOString()
    };
    const cacheKey = `${projectSlug}:${agentId}`;
    if (this.dryRun) {
      this.memoryThreads.set(cacheKey, enriched);
      return enriched;
    }
    await fs.promises.writeFile(file, JSON.stringify(enriched, null, 2), 'utf8');
    return enriched;
  }
}

module.exports = ThreadStore;
