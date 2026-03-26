const fs = require('fs');
const path = require('path');

const filePath = path.join(__dirname, '..', 'src', 'create-app.js');
let data = fs.readFileSync(filePath, 'utf8');

if (!data.includes("const TimelineService")) {
  data = data.replace(
    "const { sanitizeProjectSlug, validateAgentId } = require('./utils/validation');",
    "const { sanitizeProjectSlug, validateAgentId } = require('./utils/validation');\nconst TimelineService = require('./timeline-service');"
  );
}

if (!data.includes('const timelineService')) {
  data = data.replace(
    "  const logger = new ProjectLogger(projectsDir, { dryRun });",
    "  const logger = new ProjectLogger(projectsDir, { dryRun });\n  const timelineService = new TimelineService({ projectsDir, stateManager });"
  );
}

const timelineBlock = `  app.get('/projects/:project/timeline',
    withProject(async (req, res, projectSlug) => {
      const { taskId, correlationId, outcome, eventType } = req.query ?? {};
      const limit = Math.min(Math.max(Number(req.query?.limit) || 50, 1), 200);
      const entries = await timelineService.getTimeline(projectSlug, { taskId, correlationId, outcome, eventType }, limit);
      res.json({ entries });
    })
  );

  app.get('/projects/:project/tasks/:taskId/timeline',
    withProject(async (req, res, projectSlug) => {
      const limit = Math.min(Math.max(Number(req.query?.limit) || 50, 1), 200);
      const entries = await timelineService.getTimeline(projectSlug, { taskId: req.params.taskId }, limit);
      res.json({ entries });
    })
  );

  app.get('/projects/:project/correlations/:correlationId',
    withProject(async (req, res, projectSlug) => {
      const { correlationId } = req.params;
      if (!correlationId) {
        return res.status(400).json({ error: 'correlationId is required' });
      }
      const limit = Math.min(Math.max(Number(req.query?.limit) || 50, 1), 200);
      const entries = await timelineService.getTimeline(projectSlug, { correlationId }, limit);
      res.json({ entries });
    })
  );

`;

const marker = "  app.use((err, req, res, next) => {";
const idx = data.indexOf(marker);
if (idx === -1) {
  throw new Error('Could not locate error handler to insert timeline endpoints');
}
data = data.slice(0, idx) + timelineBlock + data.slice(idx);

fs.writeFileSync(filePath, data, 'utf8');
console.log('timeline endpoints added');
