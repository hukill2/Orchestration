const path = require('path');

const MAX_SELECTION = 8;
const WHITELIST_EXTENSIONS = new Set([
  '.md',
  '.txt',
  '.json',
  '.yaml',
  '.yml',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.cfg'
]);

const isHidden = (name) => name.startsWith('.') || name.startsWith('~');

const normalizePreference = (value) => {
  if (!value || typeof value !== 'string') {
    return '';
  }
  return value.trim().replace(/\\/g, '/').toLowerCase();
};

const entryPathKey = (entry) => normalizePreference(entry?.relativePath ?? entry?.name);
const entryPreferenceKey = (entry) => normalizePreference(entry?.preferenceKey);
const entryNameKey = (entry) =>
  normalizePreference(entry?.displayName || path.basename(entry?.relativePath ?? entry?.name ?? ''));

const matchesPreference = (entry, preference) => {
  const normalizedPreference = normalizePreference(preference).replace(/\/+$/, '');
  if (!normalizedPreference) {
    return false;
  }
  const pathKey = entryPathKey(entry).replace(/\/+$/, '');
  const nameKey = entryNameKey(entry).replace(/\/+$/, '');
  const preferenceKey = entryPreferenceKey(entry).replace(/\/+$/, '');
  return (
    pathKey === normalizedPreference ||
    preferenceKey === normalizedPreference ||
    nameKey === normalizedPreference ||
    preferenceKey.startsWith(`${normalizedPreference}/`) ||
    pathKey.startsWith(`${normalizedPreference}/`)
  );
};

const allowedEntry = (entry) => {
  if (!entry || !entry.name) {
    return false;
  }
  if (isHidden(entry.name)) {
    return false;
  }
  if (entry.type === 'directory') {
    return true;
  }
  const ext = path.extname(entry.relativePath ?? entry.name).toLowerCase();
  return WHITELIST_EXTENSIONS.has(ext);
};

const buildSourceContext = ({
  resolvedPath = '',
  inventory = [],
  limit = MAX_SELECTION,
  preferences = {}
} = {}) => {
  if (!resolvedPath) {
    return { resolvedPath: '', totalInventory: inventory.length, selectedEntries: [], limited: false };
  }
  const pinnedPrefs = Array.isArray(preferences.pinned) ? preferences.pinned.map(normalizePreference) : [];
  const excludedPrefs = Array.isArray(preferences.excluded) ? preferences.excluded.map(normalizePreference) : [];
  const filteredInventory = inventory.filter(
    (entry) => allowedEntry(entry) && !excludedPrefs.some((pref) => matchesPreference(entry, pref))
  );
  const selectedEntries = [];
  const seen = new Set();

  const addEntry = (entry) => {
    const pathKey = entryPathKey(entry);
    if (!entry || !pathKey || seen.has(pathKey)) {
      return false;
    }
    seen.add(pathKey);
    selectedEntries.push({
      name: entry.displayPath ?? entry.relativePath ?? entry.name,
      displayName: entry.name,
      relativePath: entry.relativePath ?? entry.name,
      type: entry.type,
      path: entry.path ?? path.join(resolvedPath, entry.relativePath ?? entry.name),
      size: entry.size ?? null,
      depth: entry.depth ?? 0,
      sourceLabel: entry.sourceLabel ?? '',
      preferenceKey: entry.preferenceKey ?? entry.relativePath ?? entry.name
    });
    return selectedEntries.length >= limit;
  };

  for (const pref of pinnedPrefs) {
    if (!pref) {
      continue;
    }
    const matches = filteredInventory.filter((entry) => matchesPreference(entry, pref));
    const matchingFiles = matches
      .filter((entry) => entry.type === 'file')
      .sort((left, right) => {
        const depthDiff = (left.depth ?? 0) - (right.depth ?? 0);
        if (depthDiff !== 0) {
          return depthDiff;
        }
        return String(left.relativePath ?? left.name).localeCompare(String(right.relativePath ?? right.name));
      });
    const matchingDirectories = matches.filter((entry) => entry.type === 'directory');
    for (const match of [...matchingFiles, ...matchingDirectories]) {
      if (addEntry(match)) {
        break;
      }
    }
    if (selectedEntries.length >= limit) {
      break;
    }
  }

  if (selectedEntries.length < limit) {
    const files = filteredInventory
      .filter((entry) => entry.type === 'file')
      .sort((left, right) => {
        const depthDiff = (left.depth ?? 0) - (right.depth ?? 0);
        if (depthDiff !== 0) {
          return depthDiff;
        }
        const leftSize = typeof left.size === 'number' ? left.size : Number.MAX_SAFE_INTEGER;
        const rightSize = typeof right.size === 'number' ? right.size : Number.MAX_SAFE_INTEGER;
        if (leftSize !== rightSize) {
          return leftSize - rightSize;
        }
        return String(left.relativePath ?? left.name).localeCompare(String(right.relativePath ?? right.name));
      });
    for (const file of files) {
      if (selectedEntries.length >= limit) {
        break;
      }
      addEntry(file);
    }
  }

  if (selectedEntries.length < limit) {
    const directories = filteredInventory.filter((entry) => entry.type === 'directory');
    for (const directory of directories) {
      if (selectedEntries.length >= limit) {
        break;
      }
      addEntry(directory);
    }
  }

  const limited = inventory.length > selectedEntries.length;
  return {
    resolvedPath,
    totalInventory: inventory.length,
    selectedEntries,
    limited
  };
};

module.exports = { buildSourceContext, WHITELIST_EXTENSIONS };
