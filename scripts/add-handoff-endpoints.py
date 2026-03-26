from pathlib import Path
path = Path('orchestrator-core/src/create-app.js')
text = path.read_text(encoding='utf-8')
if "const HANDOFF_VERSION" not in text:
    insert_pos = text.index("const { SchemaValidationError } = require('./utils/schemas');")
    text = text.replace("const { SchemaValidationError } = require('./utils/schemas');",
        "const { SchemaValidationError } = require('./utils/schemas');\nconst { version: CORE_VERSION } = require('../package.json');\nconst HANDOFF_VERSION = '1.0';\nconst CONTRACT_VERSION = CORE_VERSION ?? '0.1.0';", 1)
if "const buildHandoffBundle" not in text:
    helper_start = text.index('const buildStatusPayload = async')
    helper_end = text.index('const withProject =', helper_start)
    helper = text[helper_start:helper_end]
    new_helper = helper + "\nconst buildHandoffBundle = async (projectSlug) => {\n  const status = await buildStatusPayload(projectSlug);\n  const tasks = await stateManager.readTasks(projectSlug);\n  const timeline = await timelineService.getTimeline(projectSlug, {}, 50);\n  return {\n    version: HANDOFF_VERSION,\n    contractVersion: CONTRACT_VERSION,\n    timestamp: new Date().toISOString(),\n    project: projectSlug,\n    mode: taskEngine.getMode(),\n    dryRun,\n    paused: status.paused,\n    memory: await projectMemory.readMemory(projectSlug),\n    tasks,\n    timeline,\n    alerts: status.alerts,\n    lastBlockedTask: status.lastBlockedTask,\n    lastFailureSummary: status.lastFailureSummary\n  };\n};\n\n"
    text = text[:helper_end] + new_helper + text[helper_end:]
if "'/projects/:project/memory'" in text and "'/projects/:project/handoff'" not in text:
    insert_point = text.index("  app.get('/projects/:project/memory'", text.index("'/projects/:project/memory'"))
    insert_point = text.index(');', insert_point) + 3
    endpoints = """
  app.get(
    '/projects/:project/handoff',
    withProject(async (req, res, projectSlug) => {
      const bundle = await buildHandoffBundle(projectSlug);
      res.json(bundle);
    })
  );

  app.post(
    '/projects/:project/handoff/import',
    withProject(async (req, res, projectSlug) => {
      const force = (req.query?.force ?? 'false') === 'true';
      const payload = req.body ?? {};
      if (payload.version !== HANDOFF_VERSION) {
        return res.status(400).json({ error: `handoff version must be ${HANDOFF_VERSION}` });
      }
      if (payload.contractVersion && typeof payload.contractVersion !== 'string') {
        return res.status(400).json({ error: 'contractVersion must be a string' });
      }
      if (payload.tasks !== undefined && !Array.isArray(payload.tasks)) {
        return res.status(400).json({ error: 'tasks must be an array' });
      }
      if (payload.memory !== undefined) {
        projectMemory.validatePayload(payload.memory);
      }
      const existing = await stateManager.readTasks(projectSlug);
      if (existing.length && payload.tasks?.length && !force) {
        return res.status(409).json({ error: 'Existing tasks detected; retry with force=true to override' });
      }
      if (payload.memory !== undefined) {
        await projectMemory.writeMemory(projectSlug, payload.memory);
      }
      if (payload.tasks !== undefined) {
        await stateManager.writeTasks(projectSlug, payload.tasks);
      }
      const bundle = await buildHandoffBundle(projectSlug);
      res.json(bundle);
    })
  );

"""
    text = text[:insert_point] + endpoints + text[insert_point:]
path.write_text(text, encoding='utf-8')
