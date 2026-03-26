const fs = require('fs');
const path = require('path');

const template = path.resolve(__dirname, 'schemas-template.js');
const target = path.resolve(__dirname, '..', 'orchestrator-core', 'src', 'utils', 'schemas.js');
const content = fs.readFileSync(template, 'utf8');
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, content, 'utf8');
console.log('Wrote schemas helper to ' + target);
