const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { validateTaskProposal, validateExecutionResult, validateApprovalPacket } = require('../src/utils/schemas');

function loadExample(filename) {
  const filePath = path.join(__dirname, '..', 'docs', 'stable-v1', 'examples', filename);
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

test('valid task proposal example satisfies schema', () => {
  const payload = loadExample('task-proposal.valid.json');
  assert.doesNotThrow(() => validateTaskProposal(payload));
});

test('invalid task proposal example is rejected', () => {
  const payload = loadExample('task-proposal.invalid.json');
  assert.throws(() => validateTaskProposal(payload));
});

test('valid execution result example satisfies schema', () => {
  const payload = loadExample('execution-result.valid.json');
  assert.doesNotThrow(() => validateExecutionResult(payload));
});

test('invalid execution result example is rejected', () => {
  const payload = loadExample('execution-result.invalid.json');
  assert.throws(() => validateExecutionResult(payload));
});

test('valid approval packet example satisfies schema', () => {
  const payload = loadExample('approval-packet.valid.json');
  assert.doesNotThrow(() => validateApprovalPacket(payload));
});

test('invalid approval packet example is rejected', () => {
  const payload = loadExample('approval-packet.invalid.json');
  assert.throws(() => validateApprovalPacket(payload));
});
