const fs = require('fs');
const path = require('path');
const filePath = path.join(__dirname, '..', 'src', 'App.jsx');
let content = fs.readFileSync(filePath, 'utf8');
const needle = "  useEffect(() => {\n    fetchRemoteTasks();\n  }, []);\n";
if (!content.includes('fetchTimeline(')) {
  if (!content.includes(needle)) {
    throw new Error('needle for remote effect not found');
  }
  const addition = `  useEffect(() => {\n    fetchTimeline();\n  }, [remoteProject, remoteToken, timelineFilters.taskId, timelineFilters.correlationId, timelineFilters.outcome, timelineFilters.eventType]);\n`;
  content = content.replace(needle, needle + addition);
  fs.writeFileSync(filePath, content, 'utf8');
}
