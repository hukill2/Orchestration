const fs = require('fs');
const path = require('path');
const file = path.resolve(__dirname, '../README.md');
const marker = '## API surface';
let text = fs.readFileSync(file, 'utf8');
const insert = '\n### Alert payload samples\n- `GET /projects/:project/alerts` returns the JSON list root shown in `docs/stable-v1/examples/alerts.samples.json` under the `list` key.\n- `GET /projects/:project/alerts/:alertId` and `POST /projects/:project/alerts/:alertId/:action` return the `detail` and `action` samples from the same file, illustrating the approved/rejected response bodies.\n';
if (!text.includes('Alert payload samples')) {
  const idx = text.indexOf(marker);
  if (idx !== -1) {
    const next = text.indexOf('\n##', idx + marker.length);
    const insertionPoint = next === -1 ? text.length : next;
    text = text.slice(0, insertionPoint) + '\n' + insert + text.slice(insertionPoint);
    fs.writeFileSync(file, text);
  }
}
