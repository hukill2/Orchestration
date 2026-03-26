const assert = require('node:assert');
const { describe, it, beforeEach, afterEach } = require('node:test');
const fs = require('fs');
const path = require('path');
const ProjectMemory = require('../src/project-memory');

const TEMP_DIR = path.resolve(__dirname, 'tmp-memory');

describe('project memory source preferences', () => {
  let memory;

  beforeEach(() => {
    fs.rmSync(TEMP_DIR, { recursive: true, force: true });
    fs.mkdirSync(TEMP_DIR, { recursive: true });
    memory = new ProjectMemory(TEMP_DIR);
  });

  afterEach(() => {
    fs.rmSync(TEMP_DIR, { recursive: true, force: true });
  });

  it('persists pinned and excluded source preferences', async () => {
    const slug = 'demo';
    const updated = await memory.updateMemory(slug, {
      projectName: 'Demo',
      projectRoot: 'C:/demo',
      sourceDirectory: 'src',
      extraSourceDirectories: ['../shared'],
      extraSourceFiles: ['../shared/README.md'],
      sourcePreferences: {
        pinned: ['important.md'],
        excluded: ['old.md']
      }
    });
    assert.strictEqual(updated.projectName, 'Demo');
    assert.strictEqual(updated.projectRoot, 'C:/demo');
    assert.deepStrictEqual(updated.extraSourceDirectories, ['../shared']);
    assert.deepStrictEqual(updated.extraSourceFiles, ['../shared/README.md']);
    assert.deepStrictEqual(updated.sourcePreferences.pinned, ['important.md']);
    assert.deepStrictEqual(updated.sourcePreferences.excluded, ['old.md']);

    const reloaded = await memory.readMemory(slug);
    assert.strictEqual(reloaded.projectName, 'Demo');
    assert.strictEqual(reloaded.projectRoot, 'C:/demo');
    assert.deepStrictEqual(reloaded.extraSourceDirectories, ['../shared']);
    assert.deepStrictEqual(reloaded.extraSourceFiles, ['../shared/README.md']);
    assert.deepStrictEqual(reloaded.sourcePreferences.pinned, ['important.md']);
    assert.deepStrictEqual(reloaded.sourcePreferences.excluded, ['old.md']);
  });

  it('rejects invalid preference payloads', async () => {
    await assert.rejects(() =>
      memory.updateMemory('demo', {
        sourcePreferences: { pinned: 'not-array' }
      })
    );
  });
});
