
const fs = require('fs');
const path = require('path');
const filePath = path.join(__dirname, '..', 'src', 'task-engine.js');

const content = fs.readFileSync(filePath, 'utf8');

const newline = '\\r\\n';

const search = [
  "    const task = await this.stateManager.getTask(projectSlug, taskId);",
  "    await this.ensureApproval(task, 'execution');"
].join(newline);

const replacement = [
  "    const task = await this.stateManager.getTask(projectSlug, taskId);",
  "    if (task.status === STATUSES.PAUSED) {",
  "      throw new Error(`Task ${taskId} is paused and must be resumed before execution`);",
  "    }",
  "    await this.ensureApproval(task, 'execution');"
].join(newline);

if (!content.includes(search)) {
  throw new Error('search block not found');
}
const updated = content.replace(search, replacement);
fs.writeFileSync(filePath, updated, 'utf8');
