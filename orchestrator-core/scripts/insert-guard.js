
const fs = require('fs');
const path = require('path');
const filePath = path.join(__dirname, '..', 'src', 'task-engine.js');

const content = fs.readFileSync(filePath, 'utf8');

const lines = content.split(/\r?\n/);

const beforeLine = "    const task = await this.stateManager.getTask(projectSlug, taskId);";
const afterLine = "    await this.ensureApproval(task, 'execution');";

const targetIndex = lines.findIndex((line, idx) => line === beforeLine && lines[idx + 1] === afterLine);

if (targetIndex === -1) {
  throw new Error('target block not found');
}

const guardLines = [
  "    const task = await this.stateManager.getTask(projectSlug, taskId);",
  "    if (task.status === STATUSES.PAUSED) {",
  "      throw new Error(`Task ${taskId} is paused and must be resumed before execution`);",
  "    }",
  "    await this.ensureApproval(task, 'execution');"
];

lines.splice(targetIndex, 2, ...guardLines);

const updated = lines.join('\\r\\n');
fs.writeFileSync(filePath, updated, 'utf8');
