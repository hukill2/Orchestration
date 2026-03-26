const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test } = require('node:test');

const SourceContextService = require('../src/source-context-service');
const StateManager = require('../src/state-manager');
const ProjectMemory = require('../src/project-memory');

async function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestrator-source-context-service-'));
  try {
    await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('source context service walks nested files and attaches bounded excerpts', async () => {
  await withTempDir(async (dir) => {
    const stateManager = new StateManager(dir);
    const projectMemory = new ProjectMemory(dir);
    const loggerEntries = [];
    const logger = {
      log: async (_projectSlug, entry) => {
        loggerEntries.push(entry);
      }
    };
    const service = new SourceContextService({ stateManager, projectMemory, logger, limit: 4 });

    const projectDir = path.join(dir, 'demo');
    const referenceDir = path.join(projectDir, 'reference', 'src');
    fs.mkdirSync(referenceDir, { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'reference', 'README.md'), '# Demo\nThis is the top level readme.');
    fs.writeFileSync(path.join(referenceDir, 'page.tsx'), 'export default function Page() {\n  return <main>Ledger summary</main>;\n}');
    fs.writeFileSync(path.join(referenceDir, 'ignored.png'), 'binary');

    await projectMemory.updateMemory('demo', {
      sourceDirectory: 'reference',
      sourcePreferences: { pinned: ['src/page.tsx'], excluded: [] }
    });

    const context = await service.collect('demo');
    assert.ok(context.selectedEntries.some((entry) => entry.name === 'src/page.tsx'));
    assert.ok(context.contentEntries.some((entry) => entry.relativePath === 'src/page.tsx'));
    const contentEntry = context.contentEntries.find((entry) => entry.relativePath === 'src/page.tsx');
    assert.match(contentEntry.excerpt, /Ledger summary/);
    assert.ok(loggerEntries.some((entry) => entry.type === 'source.context'));
  });
});

test('source context service merges primary, extra folders, and extra files without duplicates', async () => {
  await withTempDir(async (dir) => {
    const stateManager = new StateManager(dir);
    const projectMemory = new ProjectMemory(dir);
    const service = new SourceContextService({ stateManager, projectMemory, logger: null, limit: 8 });

    const projectDir = path.join(dir, 'demo');
    const primaryDir = path.join(projectDir, 'reference');
    const extraDir = path.join(dir, 'shared-source');
    const extraFile = path.join(dir, 'shared-notes.md');

    fs.mkdirSync(path.join(primaryDir, 'src'), { recursive: true });
    fs.mkdirSync(extraDir, { recursive: true });
    fs.writeFileSync(path.join(primaryDir, 'README.md'), '# Primary');
    fs.writeFileSync(path.join(primaryDir, 'src', 'app.tsx'), 'export const app = "primary";');
    fs.writeFileSync(path.join(extraDir, 'guide.md'), '# Extra folder');
    fs.writeFileSync(extraFile, '# Extra file');

    await projectMemory.updateMemory('demo', {
      projectName: 'Demo',
      projectRoot: projectDir,
      sourceDirectory: primaryDir,
      extraSourceDirectories: [extraDir, extraDir],
      extraSourceFiles: [extraFile]
    });

    const context = await service.collect('demo');
    const selectedNames = context.selectedEntries.map((entry) => entry.name);
    assert.ok(selectedNames.includes('README.md'));
    assert.ok(selectedNames.includes('src/app.tsx'));
    assert.ok(selectedNames.some((entry) => entry.includes('Extra folder 1') && entry.includes('guide.md')));
    assert.ok(selectedNames.some((entry) => entry.includes('Extra file 1') && entry.includes('shared-notes.md')));
    assert.strictEqual(context.selectedEntries.length, new Set(context.selectedEntries.map((entry) => entry.path)).size);
    assert.ok(context.contentEntries.some((entry) => entry.sourceLabel.includes('Extra folder 1')));
    assert.ok(context.contentEntries.some((entry) => entry.sourceLabel.includes('Extra file 1')));
  });
});
