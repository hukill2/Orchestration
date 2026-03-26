const ThreadStore = require('./thread-store');
const ClaudePlannerAgent = require('./claude-planner-agent');
const ClaudeCodeAgent = require('./claude-code-agent');

function createAgentLayer({
  projectsDir,
  eventBus,
  dryRun = false,
  sourceContextService = null,
  logger = null,
  responsesAdapter = null,
  liveRunConfig = {},
  localCodexExecutor = null
}) {
  const threadStore = new ThreadStore(projectsDir, { dryRun });
  const claudeAgent = new ClaudePlannerAgent({
    threadStore,
    eventBus,
    sourceContextService,
    logger,
    responsesAdapter,
    liveRunConfig
  });
  const claudeCodeAgent = new ClaudeCodeAgent({
    threadStore,
    eventBus,
    sourceContextService,
    logger,
    responsesAdapter,
    liveRunConfig,
    localExecutor: localCodexExecutor
  });
  return { claudeAgent, claudeCodeAgent };
}

module.exports = { createAgentLayer };
