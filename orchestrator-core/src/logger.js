const fs = require('fs');
const path = require('path');
const { sanitizeProjectSlug, ensureSafePath } = require('./utils/validation');

class ProjectLogger {
  constructor(baseDir, options = {}) {
    this.baseDir = path.resolve(baseDir);
    this.dryRun = Boolean(options.dryRun);
    this.logDir = path.join(this.baseDir, 'logs');
    if (!this.dryRun) {
      this.ensureDirectory(this.logDir);
    }
  }

  ensureDirectory(dir) {
    if (this.dryRun) {
      return;
    }
    fs.mkdirSync(dir, { recursive: true });
  }

  resolveLogPath(projectSlug) {
    const safeSlug = sanitizeProjectSlug(projectSlug);
    if (this.dryRun) {
      return path.join(this.logDir, `${safeSlug}.log`);
    }
    this.ensureDirectory(this.logDir);
    return ensureSafePath(this.logDir, path.join(this.logDir, `${safeSlug}.log`));
  }

  async log(projectSlug, entry) {
    const payload = {
      timestamp: new Date().toISOString(),
      project: projectSlug,
      ...entry
    };
    if (this.dryRun) {
      console.debug('[dry-run] log', JSON.stringify(payload));
      return payload;
    }
    const file = this.resolveLogPath(projectSlug);
    try {
      await fs.promises.appendFile(file, JSON.stringify(payload) + '\n', 'utf8');
    } catch (error) {
      console.warn('Logger write failed', { error: error.message, file });
    }
    return payload;
  }
}

module.exports = ProjectLogger;
