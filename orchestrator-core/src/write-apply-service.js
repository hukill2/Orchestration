const fs = require('fs');
const path = require('path');

const { ensureSafePath } = require('./utils/validation');
const { resolveSourceDirectoryPath } = require('./utils/source-directory');
const { validateWriteProposal } = require('./utils/schemas');

const PREVIEW_EXCERPT_CHARS = 800;

function normalizeText(value = '') {
  return String(value ?? '').replace(/\r\n/g, '\n').replace(/\u0000/g, '');
}

function buildExcerpt(value = '', maxChars = PREVIEW_EXCERPT_CHARS) {
  const normalized = normalizeText(value).trim();
  if (!normalized) {
    return '';
  }
  if (normalized.length <= maxChars) {
    return normalized;
  }
  return normalized.slice(0, maxChars).trimEnd() + '\n...';
}

function describeContentShape(value = '') {
  const normalized = normalizeText(value);
  const lines = normalized ? normalized.split('\n').length : 0;
  return {
    charCount: normalized.length,
    lineCount: lines
  };
}

function buildDiffSummary(change, currentText = '') {
  const currentShape = describeContentShape(currentText);
  const nextShape = describeContentShape(change.content ?? '');
  switch (change.action) {
    case 'create':
      return `Create ${change.filePath} with ${nextShape.lineCount} lines (${nextShape.charCount} chars).`;
    case 'update':
      if (change.content === undefined) {
        return `Update ${change.filePath} using the supplied patch proposal.`;
      }
      return `Replace ${change.filePath} from ${currentShape.lineCount} lines (${currentShape.charCount} chars) to ${nextShape.lineCount} lines (${nextShape.charCount} chars).`;
    case 'delete':
      return `Delete ${change.filePath}.`;
    case 'rename':
      return `Rename ${change.filePath} to ${change.newPath}.`;
    default:
      return change.summary;
  }
}

function buildError(message, code, details = {}) {
  const error = new Error(message);
  error.code = code;
  error.details = details;
  return error;
}

class WriteApplyService {
  constructor({ stateManager, projectMemory, logger = null, enabled = false, backupsEnabled = true } = {}) {
    this.stateManager = stateManager;
    this.projectMemory = projectMemory;
    this.logger = logger;
    this.enabled = Boolean(enabled);
    this.backupsEnabled = Boolean(backupsEnabled);
  }

  ensureEnabled() {
    if (!this.enabled) {
      throw buildError(
        'Structured file apply is disabled. Enable ORCHESTRATOR_WRITE_APPLY_ENABLED before applying changes.',
        'write_apply_disabled'
      );
    }
  }

  async resolveSourceRoot(projectSlug) {
    if (!this.stateManager || !this.projectMemory) {
      throw buildError('Write/apply dependencies are unavailable.', 'write_apply_unavailable');
    }
    const memory = await this.projectMemory.readMemory(projectSlug);
    const rawSourceDirectory = String(memory?.sourceDirectory ?? '').trim();
    if (!rawSourceDirectory) {
      throw buildError('Project source directory is not configured.', 'write_apply_missing_source_directory');
    }
    const projectDir = this.stateManager.resolveProjectDir(projectSlug);
    const resolvedPath = resolveSourceDirectoryPath(projectDir, rawSourceDirectory);
    if (!resolvedPath) {
      throw buildError('Project source directory is invalid.', 'write_apply_invalid_source_directory');
    }
    return {
      rawSourceDirectory,
      resolvedPath
    };
  }

  resolveRelativePath(sourceRoot, relativePath) {
    return ensureSafePath(sourceRoot, path.join(sourceRoot, relativePath));
  }

  async readExistingText(filePath) {
    return fs.promises.readFile(filePath, 'utf8');
  }

  async statPath(filePath) {
    try {
      return await fs.promises.stat(filePath);
    } catch (error) {
      if (error.code === 'ENOENT') {
        return null;
      }
      throw error;
    }
  }

  async buildPreview(projectSlug, taskId, proposal, options = {}) {
    const validatedProposal = validateWriteProposal(proposal);
    const sourceRoot = await this.resolveSourceRoot(projectSlug);
    const changePreviews = [];

    for (const change of validatedProposal.changes) {
      const targetPath = this.resolveRelativePath(sourceRoot.resolvedPath, change.filePath);
      const currentStats = await this.statPath(targetPath);
      const currentExists = Boolean(currentStats);
      const currentIsFile = currentExists ? currentStats.isFile() : false;
      const currentText = currentExists && currentIsFile ? await this.readExistingText(targetPath) : '';
      const preview = {
        filePath: change.filePath,
        action: change.action,
        summary: change.summary,
        reason: change.reason,
        riskLevel: change.riskLevel,
        currentExists,
        newPath: change.newPath ?? '',
        currentExcerpt: currentExists && currentIsFile ? buildExcerpt(currentText) : '',
        proposedExcerpt: typeof change.content === 'string' ? buildExcerpt(change.content) : '',
        patch: typeof change.patch === 'string' ? buildExcerpt(change.patch) : '',
        compactDiffSummary: buildDiffSummary(change, currentText)
      };
      changePreviews.push(preview);
    }

    return {
      taskId,
      approvalRequired: true,
      requestType: 'apply',
      operatorNote: String(options.operatorNote ?? '').trim(),
      approvalComment: String(options.approvalComment ?? '').trim(),
      sourceDirectory: sourceRoot.rawSourceDirectory,
      resolvedSourceRoot: sourceRoot.resolvedPath,
      writeProposal: {
        taskId: validatedProposal.taskId,
        agent: validatedProposal.agent,
        summary: validatedProposal.summary,
        riskLevel: validatedProposal.derivedRisk ?? validatedProposal.riskLevel,
        proposedAt: validatedProposal.proposedAt,
        correlationId: validatedProposal.correlationId,
        rollbackNotes: validatedProposal.rollbackNotes,
        backupNotes: validatedProposal.backupNotes
      },
      changes: changePreviews
    };
  }

  async backupFile(backupRoot, relativePath, sourcePath) {
    const backupPath = ensureSafePath(backupRoot, path.join(backupRoot, relativePath));
    await fs.promises.mkdir(path.dirname(backupPath), { recursive: true });
    await fs.promises.copyFile(sourcePath, backupPath);
    return backupPath;
  }

  async validateOperations(sourceRoot, proposal) {
    const operations = [];
    for (const change of proposal.changes) {
      const targetPath = this.resolveRelativePath(sourceRoot.resolvedPath, change.filePath);
      const currentStats = await this.statPath(targetPath);
      const currentExists = Boolean(currentStats);

      if (change.action === 'create' && currentExists) {
        throw buildError(`Cannot create ${change.filePath} because it already exists.`, 'write_apply_conflict', {
          filePath: change.filePath,
          action: change.action
        });
      }
      if ((change.action === 'update' || change.action === 'delete' || change.action === 'rename') && !currentExists) {
        throw buildError(`Cannot ${change.action} ${change.filePath} because it does not exist.`, 'write_apply_missing_target', {
          filePath: change.filePath,
          action: change.action
        });
      }
      if (currentExists && !currentStats.isFile()) {
        throw buildError(`Only file writes are supported. ${change.filePath} is not a file.`, 'write_apply_invalid_target', {
          filePath: change.filePath,
          action: change.action
        });
      }
      if ((change.action === 'create' || change.action === 'update') && typeof change.content !== 'string') {
        throw buildError(
          `Apply currently requires full file content for ${change.action} operations on ${change.filePath}.`,
          'write_apply_content_required',
          {
            filePath: change.filePath,
            action: change.action
          }
        );
      }

      let nextPath = '';
      if (change.action === 'rename') {
        nextPath = this.resolveRelativePath(sourceRoot.resolvedPath, change.newPath);
        const nextStats = await this.statPath(nextPath);
        if (nextStats) {
          throw buildError(`Cannot rename to ${change.newPath} because the destination already exists.`, 'write_apply_conflict', {
            filePath: change.filePath,
            newPath: change.newPath,
            action: change.action
          });
        }
      }

      operations.push({
        ...change,
        targetPath,
        nextPath,
        currentExists
      });
    }
    return operations;
  }

  async apply(projectSlug, taskId, proposal, options = {}) {
    this.ensureEnabled();
    const validatedProposal = validateWriteProposal(proposal);
    const sourceRoot = await this.resolveSourceRoot(projectSlug);
    const operations = await this.validateOperations(sourceRoot, validatedProposal);
    const projectDir = this.stateManager.resolveProjectDir(projectSlug);
    const applyId = options.applyId ?? validatedProposal.correlationId ?? `${Date.now()}`;
    const backupRoot = ensureSafePath(projectDir, path.join(projectDir, 'apply-backups', taskId, applyId));
    const appliedAt = new Date().toISOString();
    const appliedChanges = [];

    await fs.promises.mkdir(backupRoot, { recursive: true });

    for (const operation of operations) {
      let backupPath = '';
      if (this.backupsEnabled && operation.currentExists) {
        backupPath = await this.backupFile(backupRoot, operation.filePath, operation.targetPath);
      }

      if (operation.action === 'create' || operation.action === 'update') {
        await fs.promises.mkdir(path.dirname(operation.targetPath), { recursive: true });
        await fs.promises.writeFile(operation.targetPath, operation.content, 'utf8');
      } else if (operation.action === 'delete') {
        await fs.promises.unlink(operation.targetPath);
      } else if (operation.action === 'rename') {
        await fs.promises.mkdir(path.dirname(operation.nextPath), { recursive: true });
        await fs.promises.rename(operation.targetPath, operation.nextPath);
      }

      appliedChanges.push({
        filePath: operation.filePath,
        action: operation.action,
        newPath: operation.newPath ?? '',
        summary: operation.summary,
        riskLevel: operation.riskLevel,
        backupPath
      });
    }

    const manifest = {
      taskId,
      appliedAt,
      sourceDirectory: sourceRoot.rawSourceDirectory,
      resolvedSourceRoot: sourceRoot.resolvedPath,
      writeProposal: {
        summary: validatedProposal.summary,
        riskLevel: validatedProposal.derivedRisk ?? validatedProposal.riskLevel,
        correlationId: validatedProposal.correlationId,
        proposedAt: validatedProposal.proposedAt
      },
      changes: appliedChanges
    };
    const manifestPath = ensureSafePath(backupRoot, path.join(backupRoot, 'manifest.json'));
    await fs.promises.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

    try {
      await this.logger?.log(projectSlug, {
        type: 'write.apply',
        taskId,
        message: 'Structured file changes applied',
        metadata: {
          applyId,
          backupRoot,
          changes: appliedChanges
        }
      });
    } catch (error) {
      console.warn('Write apply log failed', error.message, projectSlug, taskId);
    }

    return {
      taskId,
      applyId,
      appliedAt,
      sourceDirectory: sourceRoot.rawSourceDirectory,
      resolvedSourceRoot: sourceRoot.resolvedPath,
      backupRoot,
      manifestPath,
      changes: appliedChanges
    };
  }
}

module.exports = { WriteApplyService, buildError };
