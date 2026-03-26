const fs = require('fs');
const path = require('path');
const filePath = path.resolve(__dirname, '../ui/src/App.jsx');
const text = fs.readFileSync(filePath, 'utf8');
const idx = text.indexOf('agentStreams.chatgpt.map');
console.log(text.slice(idx - 200, idx + 400));
