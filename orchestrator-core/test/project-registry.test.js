const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test } = require('node:test');
const ProjectRegistry = require('../src/project-registry');

async function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestrator-project-registry-'));
  try {
    await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function createRegistry(baseDir, options = {}) {
  return new ProjectRegistry(baseDir, {
    projectMemory: {
      readMemory: async () => options.memory ?? {}
    },
    stateManager: {
      readTasks: async () => options.tasks ?? []
    }
  });
}

test('missing registry file returns an empty registry', async () => {
  await withTempDir(async (dir) => {
    const registry = createRegistry(dir);
    const payload = await registry.readRegistry();
    assert.deepStrictEqual(payload, { activeProject: '', projects: {} });
  });
});

test('blank or invalid registry content does not crash project listing', async () => {
  await withTempDir(async (dir) => {
    const registryFile = path.join(dir, '.orchestrator-projects.json');
    fs.mkdirSync(path.join(dir, 'demo'), { recursive: true });
    fs.writeFileSync(registryFile, '   ', 'utf8');

    const registry = createRegistry(dir, {
      memory: { projectName: 'Demo project', projectRoot: 'E:\\Demo', sourceDirectory: 'E:\\Truth' }
    });
    const blank = await registry.listProjects();
    assert.strictEqual(blank.projects.length, 1);
    assert.strictEqual(blank.projects[0].slug, 'demo');
    assert.strictEqual(blank.activeProject, 'demo');

    fs.writeFileSync(registryFile, '{"projects":', 'utf8');
    const invalid = await registry.listProjects();
    assert.strictEqual(invalid.projects.length, 1);
    assert.strictEqual(invalid.projects[0].slug, 'demo');
    assert.strictEqual(invalid.activeProject, 'demo');
  });
});

test('stale registry entries for deleted projects are skipped safely', async () => {
  await withTempDir(async (dir) => {
    const registryFile = path.join(dir, '.orchestrator-projects.json');
    fs.mkdirSync(path.join(dir, 'live-project'), { recursive: true });
    fs.writeFileSync(
      registryFile,
      JSON.stringify(
        {
          activeProject: 'deleted-project',
          projects: {
            'deleted-project': { name: 'Deleted project' },
            'live-project': { name: 'Live project' }
          }
        },
        null,
        2
      ),
      'utf8'
    );

    const registry = createRegistry(dir, {
      memory: { projectName: 'Live project', projectRoot: 'E:\\Live', sourceDirectory: 'E:\\Truth' }
    });
    const payload = await registry.listProjects();
    assert.deepStrictEqual(
      payload.projects.map((entry) => entry.slug),
      ['live-project']
    );
    assert.strictEqual(payload.activeProject, 'live-project');
    const persisted = JSON.parse(fs.readFileSync(registryFile, 'utf8'));
    assert.deepStrictEqual(Object.keys(persisted.projects), ['live-project']);
    assert.strictEqual(persisted.activeProject, 'live-project');
  });
});

test('writeRegistry writes a normalized registry file', async () => {
  await withTempDir(async (dir) => {
    const registry = createRegistry(dir);
    await registry.writeRegistry({
      activeProject: 'demo',
      projects: {
        demo: { name: 'Demo' }
      }
    });
    const payload = JSON.parse(fs.readFileSync(path.join(dir, '.orchestrator-projects.json'), 'utf8'));
    assert.strictEqual(payload.activeProject, 'demo');
    assert.strictEqual(payload.projects.demo.name, 'Demo');
  });
});
