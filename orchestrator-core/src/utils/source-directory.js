const path = require('path');
const { ensureSafePath } = require('./validation');

function normalizeSourceDirectory(rawSource) {
  if (typeof rawSource !== 'string') {
    return '';
  }
  const trimmed = rawSource.trim();
  if (!trimmed) {
    return '';
  }
  if (trimmed.startsWith('file://')) {
    const withoutProtocol = trimmed.replace(/^file:\/\//i, '');
    return decodeURIComponent(withoutProtocol);
  }
  return trimmed;
}

function resolveSourceDirectoryPath(projectDir, rawSource) {
  const normalized = normalizeSourceDirectory(rawSource);
  if (!normalized) {
    return null;
  }
  if (path.isAbsolute(normalized)) {
    return path.resolve(normalized);
  }
  const candidate = path.join(projectDir, normalized);
  return ensureSafePath(projectDir, candidate);
}

module.exports = {
  normalizeSourceDirectory,
  resolveSourceDirectoryPath
};
