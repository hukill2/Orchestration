const fs = require('fs');
const path = require('path');
const { sanitizeProjectSlug, ensureSafePath } = require('./utils/validation');
const { SchemaValidationError } = require('./utils/schemas');

const DEFAULT_MEMORY = {
  projectName: '',
  projectRoot: '',
  projectGoal: '',
  projectConstraints: '',
  architectureRules: '',
  sourceDirectory: '',
  extraSourceDirectories: [],
  extraSourceFiles: [],
  sourceDocumentRefs: [],
  operatingNotes: '',
  preferredWorkflow: '',
  blockedPatterns: [],
  completedPatterns: [],
  metadata: {},
  sourcePreferences: {
    pinned: [],
    excluded: []
  }
};

function cloneMemory(value = {}) {
  return {
    projectName: value.projectName ?? DEFAULT_MEMORY.projectName,
    projectRoot: value.projectRoot ?? DEFAULT_MEMORY.projectRoot,
    projectGoal: value.projectGoal ?? DEFAULT_MEMORY.projectGoal,
    projectConstraints: value.projectConstraints ?? DEFAULT_MEMORY.projectConstraints,
    architectureRules: value.architectureRules ?? DEFAULT_MEMORY.architectureRules,
    sourceDirectory: value.sourceDirectory ?? DEFAULT_MEMORY.sourceDirectory,
    extraSourceDirectories: Array.isArray(value.extraSourceDirectories) ? [...value.extraSourceDirectories] : [],
    extraSourceFiles: Array.isArray(value.extraSourceFiles) ? [...value.extraSourceFiles] : [],
    sourceDocumentRefs: Array.isArray(value.sourceDocumentRefs) ? [...value.sourceDocumentRefs] : [],
    operatingNotes: value.operatingNotes ?? DEFAULT_MEMORY.operatingNotes,
    preferredWorkflow: value.preferredWorkflow ?? DEFAULT_MEMORY.preferredWorkflow,
    blockedPatterns: Array.isArray(value.blockedPatterns) ? [...value.blockedPatterns] : [],
    completedPatterns: Array.isArray(value.completedPatterns) ? [...value.completedPatterns] : [],
    metadata: typeof value.metadata === 'object' && value.metadata !== null ? { ...value.metadata } : {},
    sourcePreferences: {
      pinned:
        value.sourcePreferences && Array.isArray(value.sourcePreferences.pinned)
          ? [...value.sourcePreferences.pinned]
          : [...DEFAULT_MEMORY.sourcePreferences.pinned],
      excluded:
        value.sourcePreferences && Array.isArray(value.sourcePreferences.excluded)
          ? [...value.sourcePreferences.excluded]
          : [...DEFAULT_MEMORY.sourcePreferences.excluded]
    }
  };
}

function buildValidationError(field, details = {}) {
  return new SchemaValidationError(`${field} has an invalid value`, {
    payloadType: 'projectMemory',
    context: { field, ...details }
  });
}

function ensureString(value, field) {
  if (value === undefined) {
    return;
  }
  if (typeof value !== 'string') {
    throw buildValidationError(field);
  }
}

function ensureStringArray(value, field) {
  if (value === undefined) {
    return;
  }
  if (!Array.isArray(value)) {
    throw buildValidationError(field);
  }
  value.forEach((entry, index) => {
    if (typeof entry !== 'string') {
      throw buildValidationError(`${field}[]`, { index });
    }
  });
}

function ensurePreferences(value, field) {
  if (value === undefined) {
    return;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw buildValidationError(field);
  }
  ensureStringArray(value.pinned, `${field}.pinned`);
  ensureStringArray(value.excluded, `${field}.excluded`);
}

class ProjectMemory {
  constructor(baseDir) {
    this.baseDir = path.resolve(baseDir);
  }

  resolveProjectDir(projectSlug) {
    const slug = sanitizeProjectSlug(projectSlug);
    const projectDir = path.join(this.baseDir, slug);
    return ensureSafePath(this.baseDir, projectDir);
  }

  resolveMemoryFile(projectSlug) {
    const projectDir = this.resolveProjectDir(projectSlug);
    return ensureSafePath(projectDir, path.join(projectDir, 'memory.json'));
  }

  ensureDirectory(dir) {
    fs.mkdirSync(dir, { recursive: true });
  }

  async readMemory(projectSlug) {
    const file = this.resolveMemoryFile(projectSlug);
    try {
      const payload = await fs.promises.readFile(file, 'utf8');
      const parsed = JSON.parse(payload);
      return cloneMemory(parsed);
    } catch (error) {
      if (error.code === 'ENOENT') {
        return cloneMemory();
      }
      throw error;
    }
  }

  async writeMemory(projectSlug, memory) {
    const file = this.resolveMemoryFile(projectSlug);
    const dir = path.dirname(file);
    this.ensureDirectory(dir);
    await fs.promises.writeFile(file, JSON.stringify(memory, null, 2), 'utf8');
    return cloneMemory(memory);
  }

  validatePayload(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw buildValidationError('payload');
    }
    ensureString(payload.projectGoal, 'projectGoal');
    ensureString(payload.projectName, 'projectName');
    ensureString(payload.projectRoot, 'projectRoot');
    ensureString(payload.projectConstraints, 'projectConstraints');
    ensureString(payload.architectureRules, 'architectureRules');
    ensureString(payload.sourceDirectory, 'sourceDirectory');
    ensureString(payload.operatingNotes, 'operatingNotes');
    ensureString(payload.preferredWorkflow, 'preferredWorkflow');
    ensureStringArray(payload.extraSourceDirectories, 'extraSourceDirectories');
    ensureStringArray(payload.extraSourceFiles, 'extraSourceFiles');
    ensureStringArray(payload.sourceDocumentRefs, 'sourceDocumentRefs');
    ensureStringArray(payload.blockedPatterns, 'blockedPatterns');
    ensureStringArray(payload.completedPatterns, 'completedPatterns');
    ensurePreferences(payload.sourcePreferences, 'sourcePreferences');
    if (payload.metadata !== undefined && (typeof payload.metadata !== 'object' || Array.isArray(payload.metadata))) {
      throw buildValidationError('metadata');
    }
  }

  async updateMemory(projectSlug, updates = {}) {
    this.validatePayload(updates);
    const current = await this.readMemory(projectSlug);
    const mergedPreferences = {
      ...current.sourcePreferences,
      ...(updates.sourcePreferences || {}),
      pinned: updates.sourcePreferences?.pinned ?? current.sourcePreferences.pinned,
      excluded: updates.sourcePreferences?.excluded ?? current.sourcePreferences.excluded
    };
    const merged = {
      ...current,
      ...updates,
      projectName: updates.projectName ?? current.projectName,
      projectRoot: updates.projectRoot ?? current.projectRoot,
      sourceDirectory: updates.sourceDirectory ?? current.sourceDirectory,
      extraSourceDirectories: updates.extraSourceDirectories ?? current.extraSourceDirectories,
      extraSourceFiles: updates.extraSourceFiles ?? current.extraSourceFiles,
      sourceDocumentRefs: updates.sourceDocumentRefs ?? current.sourceDocumentRefs,
      blockedPatterns: updates.blockedPatterns ?? current.blockedPatterns,
      completedPatterns: updates.completedPatterns ?? current.completedPatterns,
      metadata:
        updates.metadata && typeof updates.metadata === 'object'
          ? { ...current.metadata, ...updates.metadata }
          : current.metadata,
      sourcePreferences: mergedPreferences
    };
    return this.writeMemory(projectSlug, merged);
  }
}

module.exports = ProjectMemory;
