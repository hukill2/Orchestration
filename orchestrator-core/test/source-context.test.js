const assert = require('node:assert');
const { describe, it } = require('node:test');
const { buildSourceContext } = require('../src/source-context');

describe('source context helper', () => {
  it('returns empty selection when path missing', () => {
    const context = buildSourceContext({});
    assert.strictEqual(context.resolvedPath, '');
    assert.deepStrictEqual(context.selectedEntries, []);
    assert.strictEqual(context.limited, false);
  });

  it('limits selection and prioritizes files with bounded paths', () => {
    const inventory = [];
    for (let i = 0; i < 12; i += 1) {
      inventory.push({ name: `nested/file-${i}.md`, relativePath: `nested/file-${i}.md`, type: 'file', depth: 1 });
    }
    inventory.push({ name: 'nested', relativePath: 'nested', type: 'directory', depth: 0 });
    const context = buildSourceContext({ resolvedPath: '/src', inventory });
    assert.strictEqual(context.selectedEntries.length, 8);
    assert.strictEqual(context.limited, true);
    assert.ok(context.selectedEntries.every((entry) => entry.type === 'file'));
    assert.ok(context.selectedEntries.every((entry) => entry.relativePath.startsWith('nested/')));
  });

  it('skips hidden files and unsupported extensions', () => {
    const inventory = [
      { name: '.secret.md', type: 'file' },
      { name: 'notes.pdf', type: 'file' },
      { name: 'readme.md', type: 'file' }
    ];
    const context = buildSourceContext({ resolvedPath: '/src', inventory });
    assert.strictEqual(context.selectedEntries.length, 1);
    assert.strictEqual(context.selectedEntries[0].name, 'readme.md');
  });

  it('prioritizes pinned entries within limit', () => {
    const inventory = [
      { name: 'docs/alpha.md', relativePath: 'docs/alpha.md', type: 'file' },
      { name: 'docs/beta.md', relativePath: 'docs/beta.md', type: 'file' },
      { name: 'docs/gamma.md', relativePath: 'docs/gamma.md', type: 'file' }
    ];
    const context = buildSourceContext({
      resolvedPath: '/src',
      inventory,
      limit: 2,
      preferences: { pinned: ['gamma.md'] }
    });
    assert.strictEqual(context.selectedEntries.length, 2);
    assert.strictEqual(context.selectedEntries[0].name, 'docs/gamma.md');
  });

  it('excludes specified entries from selection', () => {
    const inventory = [
      { name: 'guides/alpha.md', relativePath: 'guides/alpha.md', type: 'file' },
      { name: 'guides/beta.md', relativePath: 'guides/beta.md', type: 'file' },
      { name: 'guides/gamma.md', relativePath: 'guides/gamma.md', type: 'file' }
    ];
    const context = buildSourceContext({
      resolvedPath: '/src',
      inventory,
      limit: 3,
      preferences: { excluded: ['beta.md'] }
    });
    const names = context.selectedEntries.map((entry) => entry.name);
    assert.strictEqual(names.includes('guides/beta.md'), false);
    assert.deepStrictEqual(names, ['guides/alpha.md', 'guides/gamma.md']);
  });

  it('still enforces limit despite pinned count overflow', () => {
    const inventory = [
      { name: 'alpha.md', relativePath: 'alpha.md', type: 'file' },
      { name: 'beta.md', relativePath: 'beta.md', type: 'file' },
      { name: 'gamma.md', relativePath: 'gamma.md', type: 'file' }
    ];
    const context = buildSourceContext({
      resolvedPath: '/src',
      inventory,
      limit: 2,
      preferences: { pinned: ['gamma.md', 'alpha.md', 'beta.md'] }
    });
    assert.strictEqual(context.selectedEntries.length, 2);
    assert.strictEqual(context.selectedEntries[0].name, 'gamma.md');
  });

  it('excludes nested descendants when a directory preference is excluded', () => {
    const inventory = [
      { name: 'src', relativePath: 'src', type: 'directory' },
      { name: 'src/app.tsx', relativePath: 'src/app.tsx', type: 'file', depth: 1 },
      { name: 'src/page.tsx', relativePath: 'src/page.tsx', type: 'file', depth: 1 },
      { name: 'README.md', relativePath: 'README.md', type: 'file', depth: 0 }
    ];
    const context = buildSourceContext({
      resolvedPath: '/src',
      inventory,
      preferences: { excluded: ['src'] }
    });
    const names = context.selectedEntries.map((entry) => entry.name);
    assert.deepStrictEqual(names, ['README.md']);
  });
});
