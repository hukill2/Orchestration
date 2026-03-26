const fs = require('fs');
const path = require('path');
const target = path.join(__dirname, '..', 'orchestrator-core', 'src', 'state-manager.js');
let content = fs.readFileSync(target, 'utf8');
const constructorOld = "  constructor(baseDir) {\n    this.baseDir = path.resolve(baseDir);\n    this.ensureDirectory(this.baseDir);\n  }";
const constructorNew = "  constructor(baseDir, options = {}) {\n    this.baseDir = path.resolve(baseDir);\n    this.dryRun = Boolean(options.dryRun);\n    this.cache = new Map();\n    if (!this.dryRun) {\n      this.ensureDirectory(this.baseDir);\n    }\n  }";
if (!content.includes(constructorOld)) {
  throw new Error('constructor block not found');
}
content = content.replace(constructorOld, constructorNew);
const ensureOld = "  ensureDirectory(dir) {\n    fs.mkdirSync(dir, { recursive: true });\n  }\n\n  resolveProjectDir(projectSlug) {";
const ensureNew = "  ensureDirectory(dir) {\n    if (this.dryRun) {\n      return;\n    }\n    fs.mkdirSync(dir, { recursive: true });\n  }\n\n  cloneTasks(tasks = []) {\n    return JSON.parse(JSON.stringify(tasks));\n  }\n\n  cacheTasks(projectSlug, tasks) {\n    this.cache.set(projectSlug, this.cloneTasks(tasks));\n  }\n\n  getCachedTasks(projectSlug) {\n    const cached = this.cache.get(projectSlug);\n    return cached ? this.cloneTasks(cached) : null;\n  }\n\n  resolveProjectDir(projectSlug) {";
if (!content.includes(ensureOld)) {
  throw new Error('ensure block not found');
}
content = content.replace(ensureOld, ensureNew);
const readOld = "  async readTasks(projectSlug) {\n    const file = this.resolveTasksFile(projectSlug);\n    try {\n      const payload = await fs.promises.readFile(file, 'utf8');\n      return JSON.parse(payload);\n    } catch (error) {\n      if (error.code === 'ENOENT') {\n        return [];\n      }\n      throw error;\n    }\n  }";
const readNew = "  async readTasks(projectSlug) {\n    if (this.dryRun) {\n      return this.getCachedTasks(projectSlug) ?? [];\n    }\n    const file = this.resolveTasksFile(projectSlug);\n    try {\n      const payload = await fs.promises.readFile(file, 'utf8');\n      return JSON.parse(payload);\n    } catch (error) {\n      if (error.code === 'ENOENT') {\n        return [];\n      }\n      throw error;\n    }\n  }";
if (!content.includes(readOld)) {
  throw new Error('readTasks block not found');
}
content = content.replace(readOld, readNew);
const writeOld = "  async writeTasks(projectSlug, tasks) {\n    const file = this.resolveTasksFile(projectSlug);\n    await fs.promises.writeFile(file, JSON.stringify(tasks, null, 2), 'utf8');\n  }";
const writeNew = "  async writeTasks(projectSlug, tasks) {\n    if (this.dryRun) {\n      this.cacheTasks(projectSlug, tasks);\n      return;\n    }\n    const file = this.resolveTasksFile(projectSlug);\n    await fs.promises.writeFile(file, JSON.stringify(tasks, null, 2), 'utf8');\n  }";
if (!content.includes(writeOld)) {
  throw new Error('writeTasks block not found');
}
content = content.replace(writeOld, writeNew);
fs.writeFileSync(target, content, 'utf8');
console.log('state-manager.js updated');
