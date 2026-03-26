const fs = require('fs');
const path = require('path');
const target = path.join(__dirname, '..', 'orchestrator-core', 'src', 'agents', 'index.js');
let content = fs.readFileSync(target, 'utf8');
content = content.replace('function createAgentLayer({ projectsDir, eventBus }) {', 'function createAgentLayer({ projectsDir, eventBus, dryRun = false }) {');
content = content.replace('  const threadStore = new ThreadStore(projectsDir);', '  const threadStore = new ThreadStore(projectsDir, { dryRun });');
fs.writeFileSync(target, content, 'utf8');
console.log('agents/index.js updated');
