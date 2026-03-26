const assert = require('node:assert');
const { test } = require('node:test');
const {
  buildPlannerPrompt,
  buildExecutorPrompt,
  buildNextTaskPrompt,
  buildApprovalPrompt,
  buildFailurePrompt
} = require('../src/utils/prompt-contracts');

test('planner prompt enforces JSON and schema instructions', () => {
  const prompt = buildPlannerPrompt({ projectGoal: 'Ship status dashboard', dryRun: true, blockedTasks: ['Legacy cleanup'] });
  assert.match(prompt, /Return JSON only/);
  assert.match(prompt, /Task Proposal schema fields/);
  assert.match(prompt, /riskLevel/);
  assert.match(prompt, /blocked tasks/i);
});

test('next task prompt adds duplicate guards and dependency guidance', () => {
  const prompt = buildNextTaskPrompt({ blockedTasks: ['Legacy cleanup'] });
  assert.match(prompt, /Avoid repeating titles or descriptions already in the project/);
  assert.match(prompt, /Include dependency references/);
});

test('planner prompt adds structured Codex handoff guidance when preparing downstream executor work', () => {
  const prompt = buildPlannerPrompt({
    projectGoal: 'Ship a write-safe implementation step',
    handoffTargetAgent: 'codex',
    handoffTargetProfile: 'codex',
    handoffTargetModel: 'codex-5.4'
  });
  assert.match(prompt, /preparing a downstream handoff for Codex/i);
  assert.match(prompt, /Current state, Objective, Constraints, Required outputs, and Safety and approval notes/i);
  assert.match(prompt, /codex-5\.4/);
});

test('executor prompt enumerates required execution fields and dry-run guidance', () => {
  const prompt = buildExecutorPrompt({ currentTask: { id: 'task-1', title: 'Fix bug', description: 'Repro steps' }, dryRun: true });
  assert.match(prompt, /Execution Result schema fields \(required\):/);
  assert.match(prompt, /actionsTaken/);
  assert.match(prompt, /retryRecommended/);
  assert.match(prompt, /failureReason/);
  assert.match(prompt, /writeProposal/);
  assert.match(prompt, /outcome as needs_approval/i);
  assert.match(prompt, /dryRun is active/);
});

test('executor prompt includes target Codex profile and execution-oriented directive structure', () => {
  const prompt = buildExecutorPrompt({
    currentTask: { id: 'task-1', title: 'Implement patch' },
    targetAgent: 'codex',
    targetProfile: 'codex',
    targetModel: 'codex-5.4'
  });
  assert.match(prompt, /Current state, Objective, Constraints, Required outputs, and Safety and approval notes/i);
  assert.match(prompt, /Codex executor path/i);
  assert.match(prompt, /codex-5\.4/);
});

test('approval prompt mentions risk and dry-run behavior', () => {
  const prompt = buildApprovalPrompt({ dryRun: true });
  assert.match(prompt, /Approval packet expectation/);
  assert.match(prompt, /Mention what happens if approved versus rejected/);
  assert.match(prompt, /dryRun mode is active/);
});

test('failure prompt anchors retry guidance and failure reason', () => {
  const prompt = buildFailurePrompt({ recentFailures: ['Fail reason'] });
  assert.match(prompt, /retryRecommended is true or false/);
  assert.match(prompt, /failureReason even if it is empty/);
  assert.match(prompt, /blocked rather than retried/);
});
