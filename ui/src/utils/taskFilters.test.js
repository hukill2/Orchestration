import { describe, expect, it } from 'vitest';
import { filterRunAttempts, filterTasks } from './taskFilters';

describe('taskFilters', () => {
  it('filters tasks by status, ready/approved state, execution issue, changes, and search text', () => {
    const tasks = [
      {
        id: 'task-1',
        title: 'Ready docs',
        objective: 'Refresh docs',
        status: 'ready',
        isReady: true,
        isApproved: false,
        metadata: {}
      },
      {
        id: 'task-2',
        title: 'Changed files task',
        objective: 'Update README',
        status: 'done',
        isReady: true,
        isApproved: true,
        metadata: { filesCreated: ['README.md'] }
      },
      {
        id: 'task-3',
        title: 'Blocked workspace task',
        objective: 'Fix sandbox config',
        status: 'failed',
        isReady: true,
        isApproved: true,
        metadata: { writeFailureReason: 'Sandbox blocked writes' }
      }
    ];

    expect(filterTasks(tasks, { status: 'ready' }).map((task) => task.id)).toEqual(['task-1']);
    expect(filterTasks(tasks, { approved: 'yes' }).map((task) => task.id)).toEqual(['task-2', 'task-3']);
    expect(filterTasks(tasks, { hasChanges: true }).map((task) => task.id)).toEqual(['task-2']);
    expect(filterTasks(tasks, { hasIssue: true }).map((task) => task.id)).toEqual(['task-3']);
    expect(filterTasks(tasks, { query: 'readme' }).map((task) => task.id)).toEqual(['task-2']);
  });

  it('filters run attempts by attempt type, change state, write failure, execution mode, and search text', () => {
    const attempts = [
      {
        runId: 'run-initial',
        attemptKind: 'initial',
        finalStatus: 'done',
        executionMode: 'local_codex_cli',
        latestEntry: {
          filesCreated: ['src/new.ts']
        },
        writeSummary: {
          label: 'Changed files',
          detail: 'Created: src/new.ts'
        }
      },
      {
        runId: 'run-retry',
        attemptKind: 'retry',
        finalStatus: 'failed',
        executionMode: 'local_codex_cli',
        latestEntry: {
          writeFailureReason: 'Sandbox blocked writes'
        },
        writeSummary: {
          label: 'Execution issue',
          detail: 'Sandbox blocked writes'
        }
      },
      {
        runId: 'run-resume',
        attemptKind: 'resume',
        finalStatus: 'done',
        executionMode: 'analysis_only',
        latestEntry: {
          noFileChangeReason: 'No changes were needed.'
        },
        writeSummary: {
          label: 'No file changes detected',
          detail: 'No changes were needed.'
        }
      }
    ];

    expect(filterRunAttempts(attempts, { attemptType: 'retry' }).map((attempt) => attempt.runId)).toEqual([
      'run-retry'
    ]);
    expect(filterRunAttempts(attempts, { changeState: 'changed' }).map((attempt) => attempt.runId)).toEqual([
      'run-initial'
    ]);
    expect(filterRunAttempts(attempts, { writeFailure: true }).map((attempt) => attempt.runId)).toEqual([
      'run-retry'
    ]);
    expect(
      filterRunAttempts(attempts, { executionMode: 'analysis_only' }).map((attempt) => attempt.runId)
    ).toEqual(['run-resume']);
    expect(filterRunAttempts(attempts, { query: 'src/new.ts' }).map((attempt) => attempt.runId)).toEqual([
      'run-initial'
    ]);
  });
});
