const supertest = require('supertest');
const { createApp } = require('../orchestrator-core/src/create-app');
const { mkdtempSync } = require('fs');
const { join } = require('path');
const os = require('os');
const dir = mkdtempSync(join(os.tmpdir(), 'orchestrator-api-test-'));
const { app } = createApp({ projectsDir: dir, orchestratorToken: 'test-token' });
(async () => {
  const request = supertest(app);
  const prompt = await request
    .post('/agents/chatgpt/prompt')
    .set('X-Orchestrator-Token', 'test-token')
    .send({ project: 'demo', prompt: 'plan the next step' });
  console.log('status', prompt.status);
  console.log('body', prompt.body);
})();
