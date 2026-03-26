const fs = require('fs');
const path = require('path');

const { listSourceInventory, isAllowedInventoryEntry } = require('./source-inventory');
const { normalizeSourceDirectory, resolveSourceDirectoryPath } = require('./utils/source-directory');

function normalizePathList(values = []) {
  if (!Array.isArray(values)) {
    return [];
  }
  const seen = new Set();
  const result = [];
  values.forEach((value) => {
    const normalized = normalizeSourceDirectory(value);
    const key = normalized.toLowerCase();
    if (!normalized || seen.has(key)) {
      return;
    }
    seen.add(key);
    result.push(normalized);
  });
  return result;
}

function basenameLabel(value = '', fallback) {
  const label = path.basename(value.replace(/[\\/]+$/, ''));
  return label || fallback;
}

function resolveProjectSourceConfig(projectDir, memory = {}) {
  const inputs = [];
  const seen = new Set();

  const pushInput = (kind, rawPath, type, label) => {
    const normalized = normalizeSourceDirectory(rawPath);
    if (!normalized) {
      return;
    }
    let resolvedPath;
    try {
      resolvedPath = resolveSourceDirectoryPath(projectDir, normalized);
    } catch (error) {
      inputs.push({
        id: `${kind}-${inputs.length + 1}`,
        kind,
        type,
        label,
        rawPath: normalized,
        resolvedPath: '',
        status: 'invalid',
        error: error.message
      });
      return;
    }
    const dedupeKey = `${type}:${resolvedPath.toLowerCase()}`;
    if (seen.has(dedupeKey)) {
      return;
    }
    seen.add(dedupeKey);
    inputs.push({
      id: `${kind}-${inputs.length + 1}`,
      kind,
      type,
      label,
      rawPath: normalized,
      resolvedPath,
      status: 'pending',
      error: ''
    });
  };

  const projectRootRaw = normalizeSourceDirectory(memory.projectRoot);
  const projectRoot = projectRootRaw ? path.resolve(projectRootRaw) : '';

  pushInput(
    'primary-directory',
    memory.sourceDirectory,
    'directory',
    'Primary source directory'
  );

  normalizePathList(memory.extraSourceDirectories).forEach((entry, index) => {
    pushInput(
      'extra-directory',
      entry,
      'directory',
      `Extra folder ${index + 1}: ${basenameLabel(entry, `folder-${index + 1}`)}`
    );
  });

  normalizePathList(memory.extraSourceFiles).forEach((entry, index) => {
    pushInput(
      'extra-file',
      entry,
      'file',
      `Extra file ${index + 1}: ${basenameLabel(entry, `file-${index + 1}`)}`
    );
  });

  return {
    projectRoot,
    projectRootRaw,
    primarySource: inputs.find((entry) => entry.kind === 'primary-directory') ?? null,
    extraDirectories: inputs.filter((entry) => entry.kind === 'extra-directory'),
    extraFiles: inputs.filter((entry) => entry.kind === 'extra-file'),
    inputs
  };
}

function buildInventoryEntry(entry, input) {
  const relativePath = entry.relativePath ?? entry.name;
  const absolutePath = entry.path ?? path.join(input.resolvedPath, relativePath);
  return {
    ...entry,
    name: relativePath,
    relativePath,
    path: absolutePath,
    sourceId: input.id,
    sourceKind: input.kind,
    sourceLabel: input.label,
    sourceRawPath: input.rawPath,
    sourceResolvedPath: input.resolvedPath,
    displayPath:
      input.kind === 'primary-directory' ? relativePath : `${input.label} / ${relativePath}`,
    preferenceKey:
      input.kind === 'primary-directory' ? relativePath : `${input.label}/${relativePath}`
  };
}

async function buildSourceInventoryFromInputs(sourceConfig, options = {}) {
  const groups = [];
  const inventory = [];
  const seenPaths = new Set();
  const maxEntries = Number(options.maxEntries) > 0 ? Number(options.maxEntries) : 200;
  const maxDepth = Number(options.maxDepth) >= 0 ? Number(options.maxDepth) : 4;

  for (const input of sourceConfig.inputs) {
    const group = {
      id: input.id,
      kind: input.kind,
      type: input.type,
      label: input.label,
      rawPath: input.rawPath,
      resolvedPath: input.resolvedPath,
      status: input.status,
      error: input.error,
      items: []
    };

    if (input.status === 'invalid') {
      groups.push(group);
      continue;
    }

    const stats = await fs.promises.stat(input.resolvedPath).catch((error) => {
      if (error.code === 'ENOENT') {
        return null;
      }
      throw error;
    });
    if (!stats) {
      group.status = 'missing';
      group.error = `${input.type === 'directory' ? 'Directory' : 'File'} not found`;
      groups.push(group);
      continue;
    }
    if (input.type === 'directory' && !stats.isDirectory()) {
      group.status = 'invalid';
      group.error = 'Configured source is not a directory';
      groups.push(group);
      continue;
    }
    if (input.type === 'file' && !stats.isFile()) {
      group.status = 'invalid';
      group.error = 'Configured source is not a file';
      groups.push(group);
      continue;
    }

    group.status = 'active';
    if (input.type === 'directory') {
      const entries = await listSourceInventory(input.resolvedPath, { maxEntries, maxDepth });
      for (const entry of entries) {
        const mapped = buildInventoryEntry(entry, input);
        const key = `${mapped.type}:${mapped.path.toLowerCase()}`;
        if (seenPaths.has(key)) {
          continue;
        }
        seenPaths.add(key);
        group.items.push(mapped);
        inventory.push(mapped);
      }
    } else {
      if (!isAllowedInventoryEntry(path.basename(input.resolvedPath), false)) {
        group.status = 'unsupported';
        group.error = 'File type is not supported for source context';
        groups.push(group);
        continue;
      }
      const entry = buildInventoryEntry(
        {
          name: path.basename(input.resolvedPath),
          relativePath: path.basename(input.resolvedPath),
          type: 'file',
          size: stats.size,
          extension: path.extname(input.resolvedPath).toLowerCase(),
          depth: 0,
          path: input.resolvedPath
        },
        input
      );
      const key = `${entry.type}:${entry.path.toLowerCase()}`;
      if (!seenPaths.has(key)) {
        seenPaths.add(key);
        group.items.push(entry);
        inventory.push(entry);
      }
    }

    groups.push(group);
  }

  return { inventory, groups };
}

module.exports = {
  normalizePathList,
  resolveProjectSourceConfig,
  buildSourceInventoryFromInputs
};
