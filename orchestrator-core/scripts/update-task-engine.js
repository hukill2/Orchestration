const fs = require('fs');
const path = require('path');

const filePath = path.join(__dirname, '..', 'src', 'task-engine.js');
let content = fs.readFileSync(filePath, 'utf8');

if (!content.includes('async buildPlannerContext')) {
  const insertMarker = '  evaluateRisk(task) {';
  const insertBlock = [
    '  async buildPlannerContext(projectSlug, overrides = {}) {',
    '    const candidateTasks = overrides.tasks ?? (await this.stateManager.readTasks(projectSlug));',
    '    const blockedTasks = candidateTasks',
    '      .filter((task) => [STATUSES.BLOCKED, STATUSES.FAILED].includes(task.status))',
    '      .map((task) => `${task.title} (${task.status})`);',
    '    const recentFailures = candidateTasks',
    '      .filter((task) => task.failureReason)',
    '      .sort((a, b) => {',
    '        const aTime = new Date(a.updatedAt ?? a.createdAt ?? 0).getTime();',
    '        const bTime = new Date(b.updatedAt ?? b.createdAt ?? 0).getTime();',
    '        return bTime - aTime;',
    '      })',
    '      .map((task) => `${task.title}: ${task.failureReason}`)',
    '      .slice(0, 5);',
    '    const historySnapshot = [];',
    '    candidateTasks.forEach((task) => {',
    '      (task.history ?? [])',
    '        .slice(-2)',
    '        .forEach((entry) => {',
    '          if (entry.note) {',
    '            historySnapshot.push(`${task.title}: ${entry.note}`);',
    '          }',
    '        });',
    '    });',
    '    const defaults = {',
    '      projectGoal: overrides.projectGoal ?? \"Keep the orchestrator project moving forward.\",',
    '      mode: this.mode,',
    '      dryRun: this.dryRun,',
    '      blockedTasks,',
    '      recentFailures,',
    '      historySnapshot: historySnapshot.slice(-3)',
    '    };',
    '    const { tasks, ...cleanOverrides } = overrides;',
    '    return { ...defaults, ...cleanOverrides };',
    '  }',
    ''
  ].join('\n');
  content = content.replace(insertMarker, insertBlock + insertMarker);
}

const askMarker = '  async askChatGPTForNextTask(projectSlug) {';
const alignMarker = '  async alignAndInject';
const askStart = content.indexOf(askMarker);
const askEnd = content.indexOf(alignMarker, askStart);
if (askStart === -1 || askEnd === -1) {
  throw new Error('Could not locate askChatGPTForNextTask boundaries');
}
const newAskFunction = [
  '  async askChatGPTForNextTask(projectSlug) {',
  '    if (!this.agents?.chatgptAgent) {',
  '      return;',
  '    }',
  '    const existingTasks = await this.stateManager.readTasks(projectSlug);',
  '    const context = await this.buildPlannerContext(projectSlug, {',
  '      projectGoal: \"Keep the orchestrator project moving forward.\",',
  '      tasks: existingTasks',
  '    });',
  '    const prompt = buildNextTaskPrompt(context);',
  '    const response = await this.callAgentPrompt(this.agents.chatgptAgent, projectSlug, prompt, { source: \"auto\" });',
  '    await this.alignAndInject(projectSlug, response);',
  '  }',
  ''
].join('\n');
content = content.slice(0, askStart) + newAskFunction + content.slice(askEnd);

const promptStartMarker = '    const executorPrompt = buildExecutorPrompt({';
const responseMarker = '    const executorResponse';
const promptStart = content.indexOf(promptStartMarker);
const promptEnd = content.indexOf(responseMarker, promptStart);
if (promptStart === -1 || promptEnd === -1) {
  throw new Error('Could not locate executor prompt block');
}
const newPromptBlock = [
  '    const executorContext = await this.buildPlannerContext(projectSlug, {',
  '      projectGoal: \"Keep the orchestrator project moving forward.\",',
  '      currentTask: plannerPayload,',
  '      guidance: [',
  '        \"Evaluate the proposed task and return Execution Result JSON that matches the schema.\"',
  '      ]',
  '    });',
  '    const executorPrompt = buildExecutorPrompt(executorContext);',
  ''
].join('\n');
content = content.slice(0, promptStart) + newPromptBlock + content.slice(promptEnd);

fs.writeFileSync(filePath, content, 'utf8');
console.log('task-engine prompt context updated');
