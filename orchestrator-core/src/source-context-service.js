const { buildSourceContext } = require('./source-context');
const { readBoundedFileExcerpt } = require('./source-inventory');
const { resolveProjectSourceConfig, buildSourceInventoryFromInputs } = require('./project-sources');

const MAX_SOURCE_EXCERPTS = 6;
const MAX_EXCERPT_CHARS = 1800;
const MAX_TOTAL_EXCERPT_CHARS = 7200;
const MAX_FILE_BYTES = 200000;

class SourceContextService {
  constructor({ stateManager, projectMemory, logger, limit = 8 } = {}) {
    this.stateManager = stateManager;
    this.projectMemory = projectMemory;
    this.logger = logger;
    this.limit = limit;
  }

  async collect(projectSlug, options = {}) {
    if (!this.projectMemory || !this.stateManager) {
      return this.emptyContext('missing-dependencies');
    }
    let memory;
    try {
      memory = await this.projectMemory.readMemory(projectSlug);
    } catch (error) {
      await this.logFailure(projectSlug, 'memory.read', error.message);
      return this.emptyContext('memory-read-failed', error.message);
    }
    const projectDir = this.stateManager.resolveProjectDir(projectSlug);
    const sourceConfig = resolveProjectSourceConfig(projectDir, memory);
    if (!sourceConfig.inputs.some((entry) => entry.kind === 'primary-directory' && entry.rawPath)) {
      return this.emptyContext('source-directory-missing');
    }
    let inventoryPayload;
    try {
      inventoryPayload = await this.listInventory(sourceConfig);
    } catch (error) {
      await this.logFailure(projectSlug, 'inventory', error.message);
      return this.emptyContext('inventory-failed', error.message);
    }
    const preferences = this.mergePreferences(memory.sourcePreferences ?? {}, options.preferences ?? {});
    const baseContext = buildSourceContext({
      resolvedPath:
        sourceConfig.primarySource?.resolvedPath ??
        sourceConfig.projectRoot ??
        sourceConfig.inputs.find((entry) => entry.resolvedPath)?.resolvedPath ??
        '',
      inventory: inventoryPayload.inventory,
      limit: this.limit,
      preferences
    });
    const context = await this.attachFileContent(baseContext);
    try {
      await this.logger?.log(projectSlug, {
        type: 'source.context',
        sourceDirectory: memory.sourceDirectory ?? '',
        resolvedPath: context.resolvedPath,
        selectedCount: context.selectedEntries.length,
        contentCount: context.contentEntries.length,
        totalInventory: context.totalInventory,
        limited: context.limited,
        preferences
      });
    } catch (error) {
      console.warn('Source context log failure', { error: error.message, projectSlug });
    }
    return {
      ...context,
      sourceInputs: inventoryPayload.groups,
      projectRoot: sourceConfig.projectRoot,
      reason: 'selected'
    };
  }

  mergePreferences(projectPreferences = {}, taskPreferences = {}) {
    const projectPinned = Array.isArray(projectPreferences.pinned) ? projectPreferences.pinned : [];
    const projectExcluded = Array.isArray(projectPreferences.excluded) ? projectPreferences.excluded : [];
    const taskPinned = Array.isArray(taskPreferences.pinned) ? taskPreferences.pinned : [];
    const taskExcluded = Array.isArray(taskPreferences.excluded) ? taskPreferences.excluded : [];
    const normalize = (value) => String(value ?? '').trim().replace(/\\/g, '/').toLowerCase();
    const excludedSet = new Set([...projectExcluded, ...taskExcluded].map(normalize).filter(Boolean));
    const dedupe = (values = []) => {
      const seen = new Set();
      const result = [];
      values.forEach((value) => {
        const normalized = normalize(value);
        if (!normalized || seen.has(normalized)) {
          return;
        }
        seen.add(normalized);
        result.push(value);
      });
      return result;
    };
    const pinned = dedupe([...taskPinned, ...projectPinned]).filter(
      (value) => !excludedSet.has(normalize(value))
    );
    const excluded = dedupe([...taskExcluded, ...projectExcluded]);
    return { pinned, excluded };
  }

  async listInventory(sourceConfig) {
    return buildSourceInventoryFromInputs(sourceConfig, { maxEntries: 400, maxDepth: 4 });
  }

  async attachFileContent(context) {
    if (!context?.resolvedPath || !Array.isArray(context.selectedEntries) || context.selectedEntries.length === 0) {
      return { ...context, contentEntries: [], excerptCharCount: 0 };
    }

    let remainingChars = MAX_TOTAL_EXCERPT_CHARS;
    let hydratedCount = 0;
    const selectedEntries = [];
    const contentEntries = [];

    for (const entry of context.selectedEntries) {
      const nextEntry = { ...entry };
      if (entry.type === 'file' && hydratedCount < MAX_SOURCE_EXCERPTS && remainingChars > 0) {
        try {
          if (typeof entry.size === 'number' && entry.size > MAX_FILE_BYTES) {
            nextEntry.excerptError = `File exceeds bounded excerpt size limit (${MAX_FILE_BYTES} bytes)`;
            selectedEntries.push(nextEntry);
            continue;
          }
          const excerptMeta = await readBoundedFileExcerpt(entry.path, {
            maxChars: Math.min(MAX_EXCERPT_CHARS, remainingChars)
          });
          nextEntry.excerpt = excerptMeta.excerpt;
          nextEntry.truncated = excerptMeta.truncated;
          nextEntry.charCount = excerptMeta.charCount;
          nextEntry.lineCount = excerptMeta.lineCount;
          remainingChars -= Math.min(excerptMeta.excerpt.length, remainingChars);
          hydratedCount += 1;
          contentEntries.push({
            name: entry.name,
            relativePath: entry.relativePath ?? entry.name,
            path: entry.path,
            type: entry.type,
            sourceLabel: entry.sourceLabel ?? '',
            excerpt: excerptMeta.excerpt,
            truncated: excerptMeta.truncated,
            charCount: excerptMeta.charCount,
            lineCount: excerptMeta.lineCount
          });
        } catch (error) {
          nextEntry.excerptError = error.message;
        }
      }
      selectedEntries.push(nextEntry);
    }

    return {
      ...context,
      selectedEntries,
      contentEntries,
      excerptCharCount: MAX_TOTAL_EXCERPT_CHARS - remainingChars
    };
  }

  async logFailure(projectSlug, event, message) {
    try {
      await this.logger?.log(projectSlug, {
        type: 'source.context.error',
        event,
        message
      });
    } catch (error) {
      console.warn('Source context log failure', { error: error.message });
    }
  }

  emptyContext(reason, detail = '') {
    return {
      resolvedPath: '',
      totalInventory: 0,
      selectedEntries: [],
      contentEntries: [],
      sourceInputs: [],
      projectRoot: '',
      limited: false,
      reason,
      detail
    };
  }
}

module.exports = SourceContextService;
