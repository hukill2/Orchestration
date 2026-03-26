const fs = require('fs');
const path = require('path');
const { WHITELIST_EXTENSIONS } = require('./source-context');

const INVENTORY_TEXT_EXTENSIONS = new Set([...WHITELIST_EXTENSIONS, '.mdx', '.markdown']);
const DEFAULT_MAX_ENTRIES = 400;
const DEFAULT_MAX_DEPTH = 4;
const DEFAULT_MAX_EXCERPT_CHARS = 1800;

function isHiddenName(name = '') {
  return name.startsWith('.') || name.startsWith('~');
}

function isAllowedInventoryEntry(name = '', isDirectory = false) {
  if (!name || isHiddenName(name)) {
    return false;
  }
  if (isDirectory) {
    return true;
  }
  return INVENTORY_TEXT_EXTENSIONS.has(path.extname(name).toLowerCase());
}

async function listSourceInventory(rootDirectory, options = {}) {
  const maxEntries = Number(options.maxEntries) > 0 ? Number(options.maxEntries) : DEFAULT_MAX_ENTRIES;
  const maxDepth = Number(options.maxDepth) >= 0 ? Number(options.maxDepth) : DEFAULT_MAX_DEPTH;
  const queue = [{ absolutePath: rootDirectory, relativePath: '', depth: 0 }];
  const inventory = [];

  while (queue.length > 0 && inventory.length < maxEntries) {
    const current = queue.shift();
    const entries = await fs.promises.readdir(current.absolutePath, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));

    for (const entry of entries) {
      if (inventory.length >= maxEntries) {
        break;
      }
      const isDirectory = entry.isDirectory();
      if (!isAllowedInventoryEntry(entry.name, isDirectory)) {
        continue;
      }
      const relativePath = current.relativePath
        ? path.posix.join(current.relativePath, entry.name)
        : entry.name;
      const absolutePath = path.join(current.absolutePath, entry.name);
      if (isDirectory) {
        inventory.push({
          name: relativePath,
          displayName: entry.name,
          relativePath,
          type: 'directory',
          depth: current.depth
        });
        if (current.depth + 1 <= maxDepth) {
          queue.push({
            absolutePath,
            relativePath,
            depth: current.depth + 1
          });
        }
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      const stats = await fs.promises.stat(absolutePath);
      inventory.push({
        name: relativePath,
        displayName: entry.name,
        relativePath,
        type: 'file',
        depth: current.depth,
        size: stats.size,
        extension: path.extname(entry.name).toLowerCase()
      });
    }
  }

  return inventory.sort((left, right) => {
    if (left.type !== right.type) {
      return left.type.localeCompare(right.type);
    }
    return String(left.relativePath ?? left.name).localeCompare(String(right.relativePath ?? right.name));
  });
}

async function readBoundedFileExcerpt(filePath, options = {}) {
  const maxChars = Number(options.maxChars) > 0 ? Number(options.maxChars) : DEFAULT_MAX_EXCERPT_CHARS;
  const content = await fs.promises.readFile(filePath, 'utf8');
  const normalized = content.replace(/\r\n/g, '\n').replace(/\u0000/g, '').trim();
  const truncated = normalized.length > maxChars;
  const excerpt = truncated ? `${normalized.slice(0, maxChars).trimEnd()}\n...` : normalized;
  return {
    excerpt,
    truncated,
    charCount: normalized.length,
    lineCount: normalized ? normalized.split('\n').length : 0
  };
}

module.exports = {
  INVENTORY_TEXT_EXTENSIONS,
  listSourceInventory,
  readBoundedFileExcerpt,
  isAllowedInventoryEntry
};
