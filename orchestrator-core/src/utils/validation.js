const path = require('path');

const SLUG_REGEX = /^[a-z0-9_-]+$/;

function slugifyProjectName(name) {
  if (!name || typeof name !== 'string') {
    throw new Error('Project name missing');
  }
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
  if (!slug || !SLUG_REGEX.test(slug)) {
    throw new Error('Invalid project name');
  }
  return slug;
}

function sanitizeProjectSlug(slug) {
  if (!slug || typeof slug !== 'string') {
    throw new Error('Project slug missing');
  }
  if (!SLUG_REGEX.test(slug)) {
    throw new Error('Invalid project slug');
  }
  return slug;
}

function ensureSafePath(baseDir, targetPath) {
  const resolved = path.resolve(targetPath);
  const normalizedBase = path.resolve(baseDir);
  if (!resolved.startsWith(normalizedBase)) {
    throw new Error('Path traversal detected');
  }
  return resolved;
}

function validateTaskPayload(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Task payload must be an object');
  }
  if (!payload.title || typeof payload.title !== 'string') {
    throw new Error('Task must include a title');
  }
  if (payload.priority !== undefined && typeof payload.priority !== 'number') {
    throw new Error('Priority must be a number');
  }
  return true;
}

function validateAgentId(agentId, allowlist = ['claude', 'claude-code']) {
  if (!agentId || typeof agentId !== 'string') {
    throw new Error('Agent ID missing');
  }
  const normalized = agentId.toLowerCase();
  if (!allowlist.includes(normalized)) {
    throw new Error('Unknown agent');
  }
  return normalized;
}

module.exports = {
  sanitizeProjectSlug,
  slugifyProjectName,
  ensureSafePath,
  validateTaskPayload,
  validateAgentId
};
