const fs = require('fs');
const path = require('path');
const target = path.join(__dirname, '..', 'orchestrator-core', 'src', 'agents', 'thread-store.js');
let content = fs.readFileSync(target, 'utf8');
const constructorOld = "  constructor(baseDir) {\n    this.baseDir = path.resolve(baseDir);\n    this.ensureDirectory(this.baseDir);\n  }";
const constructorNew = "  constructor(baseDir, options = {}) {\n    this.baseDir = path.resolve(baseDir);\n    this.dryRun = Boolean(options.dryRun);\n    this.memoryThreads = new Map();\n    this.ensureDirectory(this.baseDir);\n  }";
if (!content.includes(constructorOld)) {
  throw new Error('constructor block not found');
}
content = content.replace(constructorOld, constructorNew);
const ensureOld = "  ensureDirectory(dir) {\n    fs.mkdirSync(dir, { recursive: true });\n  }\n\n  resolveThreadDir(projectSlug) {";
const ensureNew = "  ensureDirectory(dir) {\n    if (this.dryRun) {\n      return;\n    }\n    fs.mkdirSync(dir, { recursive: true });\n  }\n\n  resolveThreadDir(projectSlug) {";
if (!content.includes(ensureOld)) {
  throw new Error('ensureDirectory block not found');
}
content = content.replace(ensureOld, ensureNew);
const readOld = "  async readThread(projectSlug, agentId) {\n    const file = this.resolveThreadFile(projectSlug, agentId);\n    try {\n      const payload = await fs.promises.readFile(file, 'utf8');\n      return JSON.parse(payload);\n    } catch (error) {\n      if (error.code === 'ENOENT') {\n        return { agentId, history: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };\n      }\n      throw error;\n    }\n  }";
const readNew = "  async readThread(projectSlug, agentId) {\n    const cacheKey = `${projectSlug}:${agentId}`;\n    if (this.dryRun) {\n      const cached = this.memoryThreads.get(cacheKey);\n      if (cached) {\n        return JSON.parse(JSON.stringify(cached));\n      }\n    }\n    const file = this.resolveThreadFile(projectSlug, agentId);\n    try {\n      const payload = await fs.promises.readFile(file, 'utf8');\n      return JSON.parse(payload);\n    } catch (error) {\n      if (error.code === 'ENOENT') {\n        return { agentId, history: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };\n      }\n      throw error;\n    }\n  }";
if (!content.includes(readOld)) {
  throw new Error('readThread block not found');
}
content = content.replace(readOld, readNew);
const writeOld = "  async writeThread(projectSlug, agentId, thread) {\n    const file = this.resolveThreadFile(projectSlug, agentId);\n    const enriched = {\n      ...thread,\n      agentId,\n      updatedAt: new Date().toISOString()\n    };\n    await fs.promises.writeFile(file, JSON.stringify(enriched, null, 2), 'utf8');\n    return enriched;\n  }";
const writeNew = "  async writeThread(projectSlug, agentId, thread) {\n    const file = this.resolveThreadFile(projectSlug, agentId);\n    const enriched = {\n      ...thread,\n      agentId,\n      updatedAt: new Date().toISOString()\n    };\n    const cacheKey = `${projectSlug}:${agentId}`;\n    if (this.dryRun) {\n      this.memoryThreads.set(cacheKey, enriched);\n      return enriched;\n    }\n    await fs.promises.writeFile(file, JSON.stringify(enriched, null, 2), 'utf8');\n    return enriched;\n  }";
if (!content.includes(writeOld)) {
  throw new Error('writeThread block not found');
}
content = content.replace(writeOld, writeNew);
fs.writeFileSync(target, content, 'utf8');
console.log('thread-store.js updated');
