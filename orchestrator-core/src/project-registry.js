const fs = require('fs');
const path = require('path');

const { ensureSafePath, sanitizeProjectSlug, slugifyProjectName } = require('./utils/validation');

const REGISTRY_FILE = '.orchestrator-projects.json';
const RESERVED_PROJECT_DIRS = new Set(['logs']);

function createRegistryError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function normalizeProjectEntry(slug, entry = {}) {
  return {
    slug,
    name: entry.name ?? slug,
    projectRoot: entry.projectRoot ?? '',
    sourceDirectory: entry.sourceDirectory ?? '',
    createdAt: entry.createdAt ?? '',
    lastSelectedAt: entry.lastSelectedAt ?? '',
    extraSourceDirectories: Array.isArray(entry.extraSourceDirectories) ? entry.extraSourceDirectories : [],
    extraSourceFiles: Array.isArray(entry.extraSourceFiles) ? entry.extraSourceFiles : []
  };
}

function emptyRegistry() {
  return {
    activeProject: '',
    projects: {}
  };
}

function isBlankFile(payload) {
  return typeof payload !== 'string' || payload.trim().length === 0;
}

function isPathInside(parentDir, candidatePath) {
  if (!candidatePath || typeof candidatePath !== 'string') {
    return false;
  }
  const resolvedParent = path.resolve(parentDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const relative = path.relative(resolvedParent, resolvedCandidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

class ProjectRegistry {
  constructor(baseDir, { projectMemory, stateManager } = {}) {
    this.baseDir = path.resolve(baseDir);
    this.projectMemory = projectMemory;
    this.stateManager = stateManager;
  }

  resolveRegistryFile() {
    return ensureSafePath(this.baseDir, path.join(this.baseDir, REGISTRY_FILE));
  }

  logRegistryWarning(message, details = {}) {
    const suffix = Object.entries(details)
      .filter(([, value]) => value !== undefined && value !== null && value !== '')
      .map(([key, value]) => `${key}=${value}`)
      .join(' ');
    console.warn(`[project-registry] ${message}${suffix ? ` ${suffix}` : ''}`);
  }

  normalizeRegistryShape(parsed, file) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      this.logRegistryWarning('Malformed registry shape; treating as empty registry.', { file });
      return emptyRegistry();
    }
    const projects = parsed.projects && typeof parsed.projects === 'object' && !Array.isArray(parsed.projects)
      ? parsed.projects
      : {};
    const normalizedProjects = Object.fromEntries(
      Object.entries(projects).flatMap(([slug, entry]) => {
        try {
          sanitizeProjectSlug(slug);
        } catch (_error) {
          this.logRegistryWarning('Skipping invalid project slug in registry.', { file, slug });
          return [];
        }
        return [[slug, normalizeProjectEntry(slug, entry)]];
      })
    );
    return {
      activeProject: typeof parsed.activeProject === 'string' ? parsed.activeProject : '',
      projects: normalizedProjects
    };
  }

  async readRegistry() {
    const file = this.resolveRegistryFile();
    try {
      const payload = await fs.promises.readFile(file, 'utf8');
      if (isBlankFile(payload)) {
        this.logRegistryWarning('Registry file was empty; treating as empty registry.', { file });
        return emptyRegistry();
      }
      const parsed = JSON.parse(payload);
      return this.normalizeRegistryShape(parsed, file);
    } catch (error) {
      if (error.code === 'ENOENT') {
        return emptyRegistry();
      }
      if (error instanceof SyntaxError) {
        this.logRegistryWarning('Registry JSON was invalid; treating as empty registry.', {
          file,
          error: error.message
        });
        return emptyRegistry();
      }
      throw error;
    }
  }

  async writeRegistry(registry) {
    await fs.promises.mkdir(this.baseDir, { recursive: true });
    const file = this.resolveRegistryFile();
    const normalized = this.normalizeRegistryShape(registry, file);
    const tempFile = ensureSafePath(this.baseDir, path.join(this.baseDir, `${REGISTRY_FILE}.${process.pid}.${Date.now()}.tmp`));
    await fs.promises.writeFile(tempFile, JSON.stringify(normalized, null, 2), 'utf8');
    try {
      await fs.promises.rename(tempFile, file);
    } catch (error) {
      if (!['EEXIST', 'EPERM'].includes(error.code)) {
        throw error;
      }
      await fs.promises.rm(file, { force: true });
      await fs.promises.rename(tempFile, file);
    }
    return normalized;
  }

  async listProjects() {
    await fs.promises.mkdir(this.baseDir, { recursive: true });
    const registry = await this.readRegistry();
    const entries = await fs.promises.readdir(this.baseDir, { withFileTypes: true });
    const slugs = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .filter((name) => !RESERVED_PROJECT_DIRS.has(name))
      .filter((name) => {
        try {
          sanitizeProjectSlug(name);
          return true;
        } catch (error) {
          return false;
        }
      });

    const discoveredSlugs = new Set(slugs);
    let registryMutated = false;
    for (const slug of Object.keys(registry.projects)) {
      if (!discoveredSlugs.has(slug)) {
        this.logRegistryWarning('Skipping registry entry for missing project directory.', { slug });
        delete registry.projects[slug];
        registryMutated = true;
      }
    }

    const projects = [];
    for (const slug of slugs.sort((left, right) => left.localeCompare(right))) {
      const registryEntry = normalizeProjectEntry(slug, registry.projects[slug] ?? {});
      const memory = (await this.projectMemory?.readMemory(slug)) ?? {};
      const tasks = (await this.stateManager?.readTasks(slug)) ?? [];
      projects.push({
        slug,
        name: memory.projectName || registryEntry.name || slug,
        projectRoot: memory.projectRoot || registryEntry.projectRoot || '',
        sourceDirectory: memory.sourceDirectory || registryEntry.sourceDirectory || '',
        extraSourceDirectories: Array.isArray(memory.extraSourceDirectories)
          ? memory.extraSourceDirectories
          : registryEntry.extraSourceDirectories,
        extraSourceFiles: Array.isArray(memory.extraSourceFiles)
          ? memory.extraSourceFiles
          : registryEntry.extraSourceFiles,
        taskCount: tasks.length,
        createdAt: registryEntry.createdAt,
        lastSelectedAt: registryEntry.lastSelectedAt
      });
    }

    const fallbackActive = projects[0]?.slug ?? '';
    const activeProject = projects.some((entry) => entry.slug === registry.activeProject)
      ? registry.activeProject
      : fallbackActive;
    if (registry.activeProject !== activeProject) {
      registry.activeProject = activeProject;
      registryMutated = true;
    }
    if (registryMutated) {
      await this.writeRegistry(registry);
    }

    return { projects, activeProject };
  }

  async createProject({ name, projectRoot, sourceDirectory } = {}) {
    if (!name || typeof name !== 'string' || !name.trim()) {
      throw createRegistryError('Project name is required', 'project_name_required');
    }
    if (!projectRoot || typeof projectRoot !== 'string' || !projectRoot.trim()) {
      throw createRegistryError('Project root is required', 'project_root_required');
    }
    const slug = slugifyProjectName(name);
    const resolvedProjectRoot = path.resolve(projectRoot.trim());
    const stats = await fs.promises.stat(resolvedProjectRoot).catch(() => null);
    if (!stats || !stats.isDirectory()) {
      throw createRegistryError('Project root directory not found', 'project_root_not_found');
    }
    const resolvedSourceDirectory = path.resolve((sourceDirectory || projectRoot).trim());
    const sourceStats = await fs.promises.stat(resolvedSourceDirectory).catch(() => null);
    if (!sourceStats || !sourceStats.isDirectory()) {
      throw createRegistryError('Primary source directory not found', 'project_source_not_found');
    }

    const projectDir = ensureSafePath(this.baseDir, path.join(this.baseDir, slug));
    const exists = await fs.promises.stat(projectDir).catch(() => null);
    if (exists) {
      throw createRegistryError('Project already exists', 'project_exists');
    }

    await fs.promises.mkdir(projectDir, { recursive: true });
    await this.projectMemory?.writeMemory(slug, {
      projectName: name.trim(),
      projectRoot: resolvedProjectRoot,
      sourceDirectory: resolvedSourceDirectory,
      extraSourceDirectories: [],
      extraSourceFiles: [],
      projectGoal: '',
      projectConstraints: '',
      architectureRules: '',
      sourceDocumentRefs: [],
      operatingNotes: '',
      preferredWorkflow: '',
      blockedPatterns: [],
      completedPatterns: [],
      metadata: {},
      sourcePreferences: { pinned: [], excluded: [] }
    });

    const now = new Date().toISOString();
    const registry = await this.readRegistry();
    registry.projects[slug] = normalizeProjectEntry(slug, {
      name: name.trim(),
      projectRoot: resolvedProjectRoot,
      sourceDirectory: resolvedSourceDirectory,
      createdAt: now,
      lastSelectedAt: now
    });
    registry.activeProject = slug;
    await this.writeRegistry(registry);

    return registry.projects[slug];
  }

  async setActiveProject(projectSlug) {
    const slug = sanitizeProjectSlug(projectSlug);
    const projectDir = ensureSafePath(this.baseDir, path.join(this.baseDir, slug));
    const stats = await fs.promises.stat(projectDir).catch(() => null);
    if (!stats || !stats.isDirectory()) {
      throw createRegistryError('Project not found', 'project_not_found');
    }
    const registry = await this.readRegistry();
    const memory = (await this.projectMemory?.readMemory(slug)) ?? {};
    const current = normalizeProjectEntry(slug, registry.projects[slug] ?? {});
    registry.projects[slug] = normalizeProjectEntry(slug, {
      ...current,
      name: memory.projectName || current.name || slug,
      projectRoot: memory.projectRoot || current.projectRoot,
      sourceDirectory: memory.sourceDirectory || current.sourceDirectory,
      extraSourceDirectories: memory.extraSourceDirectories || current.extraSourceDirectories,
      extraSourceFiles: memory.extraSourceFiles || current.extraSourceFiles,
      lastSelectedAt: new Date().toISOString()
    });
    registry.activeProject = slug;
    await this.writeRegistry(registry);
    return registry.projects[slug];
  }

  async deleteProject(projectSlug) {
    const slug = sanitizeProjectSlug(projectSlug);
    const projectDir = ensureSafePath(this.baseDir, path.join(this.baseDir, slug));
    const stats = await fs.promises.stat(projectDir).catch(() => null);
    if (!stats || !stats.isDirectory()) {
      throw createRegistryError('Project not found', 'project_not_found');
    }

    const registry = await this.readRegistry();
    const current = normalizeProjectEntry(slug, registry.projects[slug] ?? {});
    const memory = (await this.projectMemory?.readMemory(slug)) ?? {};
    const protectedPaths = [
      memory.projectRoot,
      memory.sourceDirectory,
      ...(Array.isArray(memory.extraSourceDirectories) ? memory.extraSourceDirectories : []),
      ...(Array.isArray(memory.extraSourceFiles) ? memory.extraSourceFiles : []),
      current.projectRoot,
      current.sourceDirectory,
      ...(Array.isArray(current.extraSourceDirectories) ? current.extraSourceDirectories : []),
      ...(Array.isArray(current.extraSourceFiles) ? current.extraSourceFiles : [])
    ].filter(Boolean);

    const overlappingPath = protectedPaths.find((candidate) => isPathInside(projectDir, candidate));
    if (overlappingPath) {
      throw createRegistryError(
        'Project storage overlaps a configured source path. Move the source-of-truth path outside the Orchestrator storage folder before deleting this project.',
        'project_storage_overlaps_source'
      );
    }

    await fs.promises.rm(projectDir, { recursive: true, force: true });
    const logFile = ensureSafePath(this.baseDir, path.join(this.baseDir, 'logs', `${slug}.log`));
    await fs.promises.rm(logFile, { force: true }).catch(() => {});

    delete registry.projects[slug];
    if (registry.activeProject === slug) {
      const nextActive = Object.keys(registry.projects).sort((left, right) => left.localeCompare(right))[0] ?? '';
      registry.activeProject = nextActive;
    }
    await this.writeRegistry(registry);

    return {
      slug,
      name: memory.projectName || current.name || slug,
      projectRoot: memory.projectRoot || current.projectRoot || '',
      sourceDirectory: memory.sourceDirectory || current.sourceDirectory || ''
    };
  }
}

module.exports = ProjectRegistry;
