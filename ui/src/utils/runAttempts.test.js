import { describe, expect, it } from 'vitest';
import { buildRunAttempts } from './runAttempts';

describe('buildRunAttempts', () => {
  it('prefers explicit backend lineage over inferred retry and resume signals', () => {
    const attempts = buildRunAttempts(
      [
        {
          runId: 'run-explicit-retry',
          kind: 'provider_response',
          timestamp: '2026-03-25T05:12:00.000Z',
          outcome: 'failed',
          attemptType: 'retry',
          parentRunId: 'run-parent'
        },
        {
          runId: 'run-explicit-retry',
          kind: 'preview',
          timestamp: '2026-03-25T05:10:00.000Z',
          outcome: 'preview_generated',
          attemptType: 'retry',
          approvalDetails: {
            requestType: 'run'
          }
        }
      ],
      {
        taskStatus: 'failed',
        taskHistory: [
          {
            note: 'Execution resumed',
            timestamp: '2026-03-25T05:11:00.000Z'
          }
        ],
        activityEntries: [
          {
            outcome: 'resumed',
            timestamp: '2026-03-25T05:11:00.000Z'
          }
        ]
      }
    );

    expect(attempts[0].attemptKind).toBe('retry');
    expect(attempts[0].parentRunId).toBe('run-parent');
  });

  it('derives attempt numbering plus retry and resume labels from run and activity history', () => {
    const attempts = buildRunAttempts(
      [
        {
          runId: 'run-3',
          kind: 'provider_response',
          timestamp: '2026-03-25T05:12:00.000Z',
          outcome: 'failed',
          writeFailureReason: 'Wrong workspace root',
          providerResponse: {
            metadata: {
              executionMode: 'active_execution'
            }
          }
        },
        {
          runId: 'run-3',
          kind: 'preview',
          timestamp: '2026-03-25T05:10:00.000Z',
          outcome: 'preview_generated',
          approvalDetails: {
            requestType: 'rerun'
          }
        },
        {
          runId: 'run-2',
          kind: 'provider_response',
          timestamp: '2026-03-25T05:06:00.000Z',
          outcome: 'completed',
          noFileChangeReason:
            'Codex completed without creating, modifying, or deleting files in the configured workspace.'
        },
        {
          runId: 'run-2',
          kind: 'send',
          timestamp: '2026-03-25T05:05:00.000Z',
          outcome: 'live_sent'
        },
        {
          runId: 'run-1',
          kind: 'provider_response',
          timestamp: '2026-03-25T05:02:00.000Z',
          outcome: 'success',
          filesCreated: ['src/new.ts'],
          filesModified: ['README.md']
        },
        {
          runId: 'run-1',
          kind: 'send',
          timestamp: '2026-03-25T05:00:00.000Z',
          outcome: 'live_sent'
        }
      ],
      {
        taskStatus: 'failed',
        taskHistory: [
          {
            status: 'ready',
            actor: 'human',
            note: 'Execution resumed',
            timestamp: '2026-03-25T05:04:30.000Z'
          }
        ],
        activityEntries: [
          {
            type: 'task.status',
            timestamp: '2026-03-25T05:04:30.000Z',
            message: 'Execution resumed',
            outcome: 'resumed'
          }
        ]
      }
    );

    expect(attempts).toHaveLength(3);
    expect(attempts[0]).toMatchObject({
      runId: 'run-3',
      attemptNumber: 3,
      attemptKind: 'retry',
      finalStatus: 'failed',
      executionMode: 'active_execution'
    });
    expect(attempts[1]).toMatchObject({
      runId: 'run-2',
      attemptNumber: 2,
      attemptKind: 'resume'
    });
    expect(attempts[2]).toMatchObject({
      runId: 'run-1',
      attemptNumber: 1,
      attemptKind: 'initial'
    });
    expect(attempts[2].writeSummary.label).toBe('Changed files');
    expect(attempts[1].writeSummary.label).toBe('No file changes detected');
    expect(attempts[0].writeSummary.label).toBe('Execution issue');
  });
});
