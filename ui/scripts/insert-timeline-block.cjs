const fs = require('fs');
const path = require('path');
const filePath = path.join(__dirname, '..', 'src', 'App.jsx');
const blockPath = path.join(__dirname, 'timeline-block.txt');
let content = fs.readFileSync(filePath, 'utf8');
const marker = '        <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">';
if (!content.includes(marker)) {
  throw new Error('Agent stream marker missing');
}
if (content.includes('<h3 className="text-sm uppercase tracking-[0.3em] text-slate-400">Run timeline</h3>')) {
  process.exit(0);
}
const block = fs.readFileSync(blockPath, 'utf8');
content = content.replace(marker, block + '\n' + marker);
fs.writeFileSync(filePath, content, 'utf8');
