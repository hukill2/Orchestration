import React from 'react';
import { formatLocalTimestamp } from '../utils/dateTime';
import { buildExecutionWriteSummary } from '../utils/executionSummary';
import { buildRunAttempts, getAttemptKindLabel } from '../utils/runAttempts';
import { filterRunAttempts, filterTasks } from '../utils/taskFilters';
import TerminalPane from '../components/TerminalPane';
import OperatorInputArea from '../components/OperatorInputArea';

const WRITE_ACTION_LABELS = {
  create: 'Create',
  update: 'Update',
  delete: 'Delete',
  rename: 'Rename'
};

const RUN_KIND_LABELS = {
  preview: 'Send preview',
  send: 'Run sent',
  write_proposal: 'Write proposal',
  apply_preview: 'Write preview',
  apply: 'Write applied',
  provider_response: 'Provider response',
  provider_failed: 'Provider failure',
  send_failed: 'Send failed',
  send_blocked: 'Send blocked'
};

const ACTIVITY_DISPLAY = {
  'task.run.preview_generated': {
    label: 'Send preview generated',
    tone: 'slate',
    groupKey: 'task.run.preview_generated'
  },
  'task.run.send_confirmed': {
    label: 'Run sent to target',
    tone: 'cyan',
    groupKey: 'task.run.send_confirmed'
  },
  'task.write.proposed': {
    label: 'Write proposal staged',
    tone: 'amber',
    groupKey: 'task.write.proposed'
  },
  'task.write.preview_generated': {
    label: 'Write preview generated',
    tone: 'cyan',
    groupKey: 'task.write.preview_generated'
  },
  'task.write.applied': {
    label: 'Write applied',
    tone: 'emerald',
    groupKey: 'task.write.applied'
  },
  'task.run.execution_result': {
    label: 'Claude Code execution result',
    tone: 'cyan',
    groupKey: 'task.run.execution_result'
  },
  'execution.needs_approval': {
      label: 'Execution needs review',
    tone: 'amber',
    groupKey: 'execution.needs_approval'
  },
  'execution.dry_run': {
    label: 'Dry-run execution recorded',
    tone: 'slate',
    groupKey: 'execution.dry_run'
  },
  'task.run.unstructured_response': {
    label: 'Execution response needs review',
    tone: 'amber',
    groupKey: 'task.run.unstructured_response'
  },
  'task.run.live_required': {
    label: 'Live Claude Code required',
    tone: 'amber',
    groupKey: 'task.run.live_required'
  },
  'write.apply': {
    label: 'Write applied',
    tone: 'emerald',
    groupKey: 'task.write.applied'
  }
};

const ACTIVITY_TONE_STYLES = {
  amber: 'border-amber-700/40 bg-amber-950/20 text-amber-100',
  cyan: 'border-cyan-700/40 bg-cyan-950/20 text-cyan-100',
  emerald: 'border-emerald-700/40 bg-emerald-950/20 text-emerald-100',
  slate: 'border-slate-800 bg-slate-950/60 text-slate-300'
};

function getWriteActionLabel(action) {
  return WRITE_ACTION_LABELS[action] ?? action ?? 'Change';
}

function summarizeExcerpt(value, maxLines = 6) {
  const normalized = String(value ?? '').replace(/\r\n/g, '\n').trim();
  if (!normalized) {
    return { preview: '', expanded: '', truncated: false };
  }
  const lines = normalized.split('\n');
  if (lines.length <= maxLines) {
    return { preview: normalized, expanded: normalized, truncated: false };
  }
  return {
    preview: `${lines.slice(0, maxLines).join('\n')}\n...`,
    expanded: normalized,
    truncated: true
  };
}

function condenseActivityEntries(entries = []) {
  return entries.reduce((result, entry) => {
    const display = ACTIVITY_DISPLAY[entry.type] ?? {
      label: entry.type,
      tone: 'slate',
      groupKey: entry.type
    };
    const last = result[result.length - 1];
    const correlationId = entry.correlationId || '';
    if (last && last.groupKey === display.groupKey && last.correlationId === correlationId) {
      last.auditCount += 1;
      last.relatedTypes = Array.from(new Set([...last.relatedTypes, entry.type]));
      if (!last.message && entry.message) {
        last.message = entry.message;
      }
      if (!last.timestamp && entry.timestamp) {
        last.timestamp = entry.timestamp;
      }
      return result;
    }

    result.push({
      ...entry,
      displayLabel: display.label,
      tone: display.tone,
      groupKey: display.groupKey,
      auditCount: 1,
      relatedTypes: [entry.type]
    });
    return result;
  }, []);
}

function getTaskOutcomeSignals(task, taskRuns = [], pendingWriteProposal = null) {
  const signals = [];
  const metadata = task?.metadata ?? {};
  const latestRun = Array.isArray(taskRuns) && taskRuns.length > 0 ? taskRuns[0] : null;

  if (metadata.executionClassification === 'advisory_drift') {
    signals.push({
      id: 'advisory-drift',
      label: 'Advisory drift',
      tone: 'rose',
      detail:
        metadata.lastExecutionFailureReason ||
        'Claude Code returned guidance without execution evidence. This run did not count as implementation.'
    });
  }

  if (metadata.executionMode === 'analysis_only') {
    signals.push({
      id: 'analysis-only',
      label: 'Analysis only',
      tone: 'slate',
      detail: 'Claude Code returned guidance without file writes on this path.'
    });
  }

  if (metadata.lastExecutionOutcome === 'needs_approval' || pendingWriteProposal) {
    signals.push({
      id: 'needs-approval',
      label: 'Needs review',
      tone: 'amber',
      detail: 'The latest Claude Code execution produced a result that still needs user review before file apply.'
    });
  }

  if (pendingWriteProposal) {
    signals.push({
      id: 'write-proposal',
      label: 'Write proposal',
      tone: 'amber',
      detail: `${pendingWriteProposal.changes?.length ?? 0} staged file change${pendingWriteProposal.changes?.length === 1 ? '' : 's'} ready for preview/apply review.`
    });
  }

  if (latestRun?.followUpTaskId) {
    signals.push({
      id: 'next-task-suggestion',
      label: 'Next task suggested',
      tone: 'cyan',
      detail: `Claude Code suggested follow-up task ${latestRun.followUpTaskId}.`
    });
  }

  if (metadata.operatorActionRequired || metadata.operatorInterjectionRequired) {
    signals.push({
      id: 'operator-action-required',
      label: 'Operator action required',
      tone: 'amber',
      detail:
        metadata.operatorInterjectionReason ||
        'The task is blocked on operator input before the next technical handoff.'
    });
  }

  return signals;
}

function getOutcomeToneClasses(tone) {
  if (tone === 'rose') {
    return 'border-rose-700/40 bg-rose-950/20 text-rose-100';
  }
  if (tone === 'emerald') {
    return 'border-emerald-700/40 bg-emerald-950/20 text-emerald-100';
  }
  if (tone === 'amber') {
    return 'border-amber-700/40 bg-amber-950/20 text-amber-100';
  }
  if (tone === 'cyan') {
    return 'border-cyan-700/40 bg-cyan-950/20 text-cyan-100';
  }
  return 'border-slate-800 bg-slate-950/60 text-slate-300';
}

function getTargetAgentLabel(agent) {
  const normalized = String(agent ?? '').trim().toLowerCase();
  if (normalized === 'claude' || normalized === 'chatgpt') {
    return 'Claude';
  }
  if (normalized === 'claude-code' || normalized === 'codex') {
    return 'Claude Code';
  }
  return agent || 'Target';
}

function isRunnableTask(task) {
  return Boolean(task) && task.isReady === true && task.isApproved === true;
}

function getExecutionWriteSummary(task, taskRuns = [], pendingWriteProposal = null) {
  const metadata = task?.metadata ?? {};
  const latestRun = Array.isArray(taskRuns) && taskRuns.length > 0 ? taskRuns[0] : null;
  return buildExecutionWriteSummary({
    pendingWriteProposal,
    run: latestRun,
    metadata
  });
}

function getRunStatusToneClasses(status) {
  const normalized = String(status ?? '').trim().toLowerCase();
  if (normalized === 'failed' || normalized === 'blocked') {
    return 'border-rose-700/40 bg-rose-950/20 text-rose-100';
  }
  if (normalized === 'running') {
    return 'border-cyan-700/40 bg-cyan-950/20 text-cyan-100';
  }
  if (normalized === 'review') {
    return 'border-amber-700/40 bg-amber-950/20 text-amber-100';
  }
  if (normalized === 'done') {
    return 'border-emerald-700/40 bg-emerald-950/20 text-emerald-100';
  }
  return 'border-slate-800 bg-slate-950/60 text-slate-300';
}

function getTaskDeliveryState({
  task,
  taskRuns = [],
  taskActivityEntries = [],
  taskPreview,
  taskPreviewError,
  pendingWriteProposal,
  targetAgent
}) {
  if (!task) {
    return null;
  }

  const metadata = task?.metadata ?? {};
  const latestRun = Array.isArray(taskRuns) && taskRuns.length > 0 ? taskRuns[0] : null;
  const latestTargetAgent = String(
    latestRun?.targetAgent ??
      targetAgent ??
      task?.suggestedAgent ??
      metadata?.suggestedAgent ??
      task?.agent ??
      'claude-code'
  )
    .trim()
    .toLowerCase();
  const targetLabel = getTargetAgentLabel(latestTargetAgent);
  const latestThread = latestRun?.targetThread ?? '';
  const latestOutcome = String(latestRun?.outcome ?? '').trim().toLowerCase();
  const activityEntries = Array.isArray(taskActivityEntries) ? taskActivityEntries : [];
  const hasActivityType = (type) => activityEntries.some((entry) => entry?.type === type);
  const liveRequired =
    hasActivityType('task.run.live_required') ||
    /grounded local analysis only|enable live claude|live claude code/i.test(String(taskPreviewError ?? ''));
  const sendFailed =
    hasActivityType('task.run.send_failed') ||
    hasActivityType('task.run.provider_failed') ||
    latestRun?.kind === 'send_failed' ||
    latestRun?.kind === 'provider_failed';
  const hasResponse =
    pendingWriteProposal ||
    hasActivityType('task.run.execution_result') ||
    hasActivityType('execution.needs_approval') ||
    hasActivityType('task.run.provider_response') ||
    Boolean(metadata.lastExecutionSummary) ||
    Boolean(metadata.lastExecutionOutcome) ||
    latestRun?.kind === 'provider_response';
  const sendConfirmed = hasActivityType('task.run.send_confirmed') || latestRun?.kind === 'send';
  const previewOnly = Boolean(taskPreview) || hasActivityType('task.run.preview_generated') || latestRun?.kind === 'preview';

  if (pendingWriteProposal) {
    return {
      label: `${targetLabel} responded`,
      tone: 'amber',
      detail: 'Structured file changes are staged and waiting for apply confirmation.'
    };
  }

  if (metadata.executionClassification === 'advisory_drift') {
    return {
      label: 'Implementation not recorded',
      tone: 'rose',
      detail:
        metadata.lastExecutionFailureReason ||
        'Claude Code returned advisory output without file changes, commands, or a write proposal.'
    };
  }

  if (liveRequired) {
    return {
      label: 'Blocked before send',
      tone: 'amber',
      detail: 'This manual Claude Code lane requires the live provider toggle. No confirmed send was recorded.'
    };
  }

  if (sendFailed) {
    return {
      label: 'Send failed',
      tone: 'amber',
      detail:
        latestRun?.failureReason ||
        `The last send attempt for ${targetLabel} failed before a stable execution result was recorded.`
    };
  }

  if (latestOutcome === 'dry_run' || hasActivityType('execution.dry_run')) {
    return {
      label: 'Dry-run only',
      tone: 'slate',
      detail: 'The last run was recorded as a dry run. Nothing was sent to a live provider.'
    };
  }

  if (hasResponse) {
    return {
      label: `${targetLabel} responded`,
      tone: metadata.executionMode === 'analysis_only' ? 'slate' : 'emerald',
      detail:
        metadata.executionMode === 'analysis_only'
          ? 'An execution result was recorded, but this path produced analysis only rather than file changes.'
          : `A response has been recorded${latestThread ? ` for ${latestThread}` : ''}. Review the latest result below.`
    };
  }

  if (sendConfirmed) {
    return {
      label: `Sent to ${targetLabel}`,
      tone: 'cyan',
      detail: `Send confirmed${latestThread ? ` for ${latestThread}` : ''}. Waiting for a provider response or execution result.`
    };
  }

  if (previewOnly) {
    return {
      label: 'Preview only',
      tone: 'slate',
      detail: `A bounded send package is ready for ${targetLabel}, but no confirmed send has been recorded yet.`
    };
  }

  return {
    label: 'Not sent yet',
    tone: 'slate',
    detail: 'No preview, send confirmation, or execution result has been recorded for this task yet.'
  };
}

function getOperatorStage({
  task,
  taskRuns = [],
  pendingWriteProposal,
  targetAgent,
  taskPreview,
  taskWritePreview,
  selectedTaskIsClearable,
  selectedTaskIsCleared
}) {
  const normalizedStatus = String(task?.status ?? '').trim().toLowerCase();
  const latestRun = Array.isArray(taskRuns) && taskRuns.length > 0 ? taskRuns[0] : null;
  const latestTargetAgent = String(
    latestRun?.targetAgent ??
      targetAgent ??
      task?.suggestedAgent ??
      task?.metadata?.suggestedAgent ??
      task?.agent ??
      'claude-code'
  )
    .trim()
    .toLowerCase();
  const targetLabel = getTargetAgentLabel(latestTargetAgent);
  const latestSummary =
    task?.metadata?.lastExecutionSummary ??
    latestRun?.providerResponse?.summary ??
    latestRun?.providerResponse?.content ??
    latestRun?.summary ??
    '';
  const hasExecution =
    Boolean(latestRun) ||
    Boolean(task?.metadata?.lastExecutionSummary) ||
    Boolean(task?.metadata?.lastExecutionOutcome) ||
    Boolean(task?.metadata?.executionMode);
  const isRunnable = isRunnableTask(task);

  if (pendingWriteProposal) {
    return {
      key: 'awaiting-file-apply',
      label: 'Apply review',
      description:
        'Claude Code proposed explicit file changes. Review the before/after package, then apply it if it is safe.',
      detail: `${pendingWriteProposal.changes?.length ?? 0} staged file change${pendingWriteProposal.changes?.length === 1 ? '' : 's'} targeting ${targetLabel}.`,
      primaryAction: taskWritePreview ? 'apply-write' : 'review-write',
      primaryLabel: taskWritePreview ? 'Approve and apply changes' : 'Review apply preview',
      secondaryAction: taskWritePreview ? 'review-write' : null,
      secondaryLabel: taskWritePreview ? 'Refresh apply preview' : null,
      showLiveToggle: false
    };
  }

  if (normalizedStatus === 'draft' || task?.isReady !== true) {
    return {
      key: 'draft',
      label: 'Draft',
      description:
        'This task is still a draft. Mark it ready, then approve it when the wording is correct.',
      detail: 'Tasks become runnable only after both Ready and Approved are turned on.',
      primaryAction: null,
      primaryLabel: 'Mark ready',
      secondaryAction: null,
      secondaryLabel: null,
      showLiveToggle: false
    };
  }

  if (normalizedStatus === 'ready' || (task?.isReady === true && task?.isApproved !== true)) {
    return {
      key: 'ready',
      label: 'Ready',
      description:
        'The task is ready. Turn on Approved to make it runnable.',
      detail: `Once approved, this task can run against ${targetLabel}.`,
      primaryAction: null,
      primaryLabel: 'Approve',
      secondaryAction: null,
      secondaryLabel: null,
      showLiveToggle: false
    };
  }

  if (normalizedStatus === 'done') {
    return {
      key: 'done',
      label: 'Done',
      description: 'This task has been completed. Review history or reopen work through a new run if needed.',
      detail: latestSummary || 'History, activity, and run records remain preserved.',
      primaryAction: 'view-history',
      primaryLabel: 'View history',
      secondaryAction: selectedTaskIsCleared
        ? 'restore-task'
        : selectedTaskIsClearable
          ? 'archive-task'
          : null,
      secondaryLabel: selectedTaskIsCleared
        ? 'Restore to active view'
        : selectedTaskIsClearable
          ? 'Archive from active view'
          : null,
      showLiveToggle: false
    };
  }

  if (normalizedStatus === 'failed' || normalizedStatus === 'blocked') {
    const secondaryAction = selectedTaskIsCleared
      ? 'restore-task'
      : selectedTaskIsClearable
        ? 'archive-task'
        : 'review-response';
    const secondaryLabel = selectedTaskIsCleared
      ? 'Restore to active view'
      : selectedTaskIsClearable
        ? 'Archive from active view'
        : 'View history';
    return {
      key: normalizedStatus,
      label: normalizedStatus === 'blocked' ? 'Blocked' : 'Failed',
      description:
        normalizedStatus === 'blocked'
          ? 'This task needs another attempt or more operator input before it can continue.'
          : 'The last run failed. Retry it or inspect the execution history.',
      detail: latestSummary || `Use Retry / Resume to send another attempt to ${targetLabel}.`,
      primaryAction: 'retry-task',
      primaryLabel: normalizedStatus === 'blocked' ? 'Resume task' : 'Retry task',
      secondaryAction,
      secondaryLabel,
      showLiveToggle: true
    };
  }

  if (normalizedStatus === 'running') {
    return {
      key: 'running',
      label: 'Running',
      description: `This task is currently active in ${targetLabel}.`,
      detail: latestSummary || 'Watch the terminal lane for the latest execution output.',
      primaryAction: 'review-response',
      primaryLabel: 'Open history',
      secondaryAction: null,
      secondaryLabel: null,
      showLiveToggle: true
    };
  }

  if (isRunnable && !hasExecution) {
    return {
      key: 'approved',
      label: 'Approved',
      description: 'This task is ready to run live.',
      detail: taskPreview
        ? `A run package is ready for ${targetLabel}.`
        : `Run this task against ${targetLabel} when you are ready.`,
      primaryAction: 'run-task',
      primaryLabel: `Run in ${targetLabel}`,
      secondaryAction: null,
      secondaryLabel: null,
      showLiveToggle: true
    };
  }

  return {
    key: latestTargetAgent === 'claude' ? 'in-claude' : 'in-claude-code',
    label: latestTargetAgent === 'claude' ? 'In Claude' : 'In Claude Code',
    description:
      'A response is available in the active execution lane. Review the latest output, add operator input if needed, then continue or retry from advanced details.',
    detail:
      latestSummary ||
      `Use advanced details to inspect the latest ${targetLabel} response, run history, and any follow-up actions.`,
    primaryAction: 'review-response',
    primaryLabel: 'Review response',
    secondaryAction: 'retry-task',
    secondaryLabel: 'Try again with note',
    showLiveToggle: true
  };
}

const ExcerptPanel = ({ label, value, emptyState }) => {
  const excerpt = summarizeExcerpt(value);

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
      <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">{label}</p>
      {excerpt.preview ? (
        <>
          <pre className="mt-2 whitespace-pre-wrap break-words text-[11px] text-slate-200">
            {excerpt.preview}
          </pre>
          {excerpt.truncated && (
            <details className="mt-2 rounded-lg border border-slate-800 bg-slate-950/80 p-2 text-[11px] text-slate-300">
              <summary className="cursor-pointer text-slate-400">Expand full bounded excerpt</summary>
              <pre className="mt-2 whitespace-pre-wrap break-words">{excerpt.expanded}</pre>
            </details>
          )}
        </>
      ) : (
        <p className="mt-2 text-[11px] text-slate-500">{emptyState}</p>
      )}
    </div>
  );
};

const WriteProposalReviewCard = ({
  proposal,
  preview,
  loading,
  error,
  status,
  onReview,
  onApply
}) => {
  if (!proposal) {
    return null;
  }

  const changeCount = proposal.changes?.length ?? 0;

  return (
    <div className="mt-4 rounded-xl border border-amber-700/50 bg-amber-950/20 p-4 text-[11px] text-amber-100">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <p className="text-[10px] uppercase tracking-[0.3em] text-amber-300">
            Pending write review
          </p>
          <p className="mt-2 text-sm text-white">
            {proposal.summary || 'Structured file changes are staged for operator review.'}
          </p>
          <p className="mt-2 text-[11px] text-amber-100/90">
            {changeCount} file change{changeCount === 1 ? '' : 's'} proposed | apply confirmation:{' '}
            {proposal.approvalRequired === false ? 'optional' : 'required'}
          </p>
        </div>
        <span className="rounded-full border border-amber-500/60 px-3 py-1 text-[10px] uppercase tracking-[0.3em] text-amber-100">
          {proposal.derivedRisk ?? proposal.riskLevel ?? proposal.approvalDetails?.riskLevel ?? 'medium'} risk
        </span>
      </div>

      <div className="mt-3 grid gap-2 lg:grid-cols-2">
        {(proposal.changes ?? []).map((change, index) => (
          <div
            key={`${change.filePath}-${change.action}-${index}`}
            className="rounded-xl border border-amber-800/50 bg-slate-950/40 p-3"
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs text-white">{change.filePath}</p>
              <span className="rounded-full border border-amber-500/40 px-2 py-1 text-[10px] uppercase tracking-[0.3em] text-amber-100">
                {getWriteActionLabel(change.action)}
              </span>
            </div>
            <p className="mt-2 text-[11px] text-amber-100/90">
              {change.summary || change.reason || 'No summary provided.'}
            </p>
            {change.newPath && (
              <p className="mt-1 text-[10px] text-amber-200/80">New path: {change.newPath}</p>
            )}
          </div>
        ))}
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onReview}
          disabled={loading}
          className="rounded-full border border-cyan-500 px-4 py-2 text-xs uppercase tracking-[0.3em] text-cyan-100 transition hover:bg-cyan-500/20 disabled:opacity-50"
        >
          {loading ? 'Loading preview...' : 'Review write proposal'}
        </button>
        <button
          type="button"
          onClick={onApply}
          disabled={loading || !preview}
          className="rounded-full border border-emerald-500 px-4 py-2 text-xs uppercase tracking-[0.3em] text-emerald-100 transition hover:bg-emerald-500/20 disabled:opacity-50"
        >
          Approve and apply changes
        </button>
      </div>
      {!preview && (
        <p className="mt-2 text-[10px] text-amber-100/80">
          Review the apply preview first. The approve/apply action stays disabled until the staged
          file changes are visible in the before/after preview below.
        </p>
      )}
      {status && (
        <p className="mt-3 rounded-lg border border-emerald-700/40 bg-emerald-950/20 px-3 py-2 text-[11px] text-emerald-100">
          {status}
        </p>
      )}
      {error && <p className="mt-3 text-[11px] text-rose-300">{error}</p>}

      {preview && (
        <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/50 p-3 text-slate-300">
          <div className="flex flex-col gap-2 lg:flex-row lg:items-start lg:justify-between">
            <div>
              <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">
                Write apply preview
              </p>
              <p className="mt-2 text-[11px] text-slate-400">
                Inspect the bounded before/after view below. This is the exact staged write package
            that will be applied after confirmation.
              </p>
            </div>
            <div className="text-[10px] uppercase tracking-[0.3em] text-slate-500">
              {preview.resolvedSourceRoot || 'n/a'}
            </div>
          </div>
          <div className="mt-3 space-y-3">
            {(preview.changes ?? []).map((change, index) => (
              <div
                key={`${change.filePath}-${change.action}-${index}`}
                className="rounded-xl border border-slate-800 bg-slate-900/60 p-3"
              >
                <div className="flex flex-col gap-2 lg:flex-row lg:items-start lg:justify-between">
                  <div>
                    <p className="text-sm text-white">{change.filePath}</p>
                    <p className="mt-1 text-[11px] text-slate-400">{change.compactDiffSummary}</p>
                  </div>
                  <span className="rounded-full border border-slate-700 px-2 py-1 text-[10px] uppercase tracking-[0.3em] text-slate-300">
                    {getWriteActionLabel(change.action)}
                  </span>
                </div>
                <div className="mt-3 grid gap-3 lg:grid-cols-2">
                  <ExcerptPanel
                    label="Before"
                    value={change.currentExcerpt}
                    emptyState={change.currentExists ? 'No readable current excerpt.' : 'File does not currently exist.'}
                  />
                  <ExcerptPanel
                    label="After"
                    value={change.proposedExcerpt || change.patch}
                    emptyState={
                      change.action === 'delete'
                        ? 'This proposal deletes the file.'
                        : 'No proposed content excerpt available.'
                    }
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

const TaskLinkageSection = ({ title, items, children }) => {
  if (!items || items.length === 0) {
    return null;
  }

  return (
    <div className="mt-4 rounded-xl border border-slate-800 bg-slate-900/60 p-3 text-[11px] text-slate-300">
      <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">{title}</p>
      <div className="mt-2 space-y-1">
        {items.map((entry) => (
          <div key={entry.id} className="rounded-lg bg-slate-950/60 p-2">
            {children(entry)}
          </div>
        ))}
      </div>
    </div>
  );
};

const TaskLinkageDetails = ({ task, onCreateTaskFromLink }) => {
  const linkage = task?.linkage ?? {};

  return (
    <>
      <TaskLinkageSection
        title="Claude thread entries"
        items={linkage.claudeThreadEntries}
        children={(entry) => (
          <>
            <p className="text-xs text-slate-400">
              {entry.metadata?.summary || 'Claude prompt'} - {entry.id}
            </p>
            <p className="text-[11px] text-slate-500">{entry.type || 'agent.prompt'}</p>
            <button
              type="button"
              onClick={() => onCreateTaskFromLink?.('claude', entry.id)}
              className="mt-2 rounded-full border border-cyan-500/50 px-2 py-1 text-[10px] uppercase tracking-[0.3em] text-cyan-100 transition hover:border-cyan-400/80 hover:text-cyan-50"
            >
              Create follow-up
            </button>
          </>
        )}
      />
      <TaskLinkageSection
        title="Claude Code thread entries"
        items={linkage.claudeCodeThreadEntries}
        children={(entry) => (
          <>
            <p className="text-xs text-slate-400">
              {entry.metadata?.summary || 'Claude Code response'} - {entry.id}
            </p>
            <p className="text-[11px] text-slate-500">{entry.type || 'agent.response'}</p>
            <button
              type="button"
              onClick={() => onCreateTaskFromLink?.('claude-code', entry.id)}
              className="mt-2 rounded-full border border-cyan-500/50 px-2 py-1 text-[10px] uppercase tracking-[0.3em] text-cyan-100 transition hover:border-cyan-400/80 hover:text-cyan-50"
            >
              Create follow-up
            </button>
          </>
        )}
      />
      <TaskLinkageSection
        title="Approvals"
        items={linkage.approvalActions}
        children={(entry) => (
          <>
            <p className="text-xs text-slate-400">{entry.summary || 'Approval action'}</p>
            <p className="text-[11px] text-slate-500">
              {entry.metadata?.decisionSource || 'human'}
            </p>
            <button
              type="button"
              onClick={() => onCreateTaskFromLink?.('approval', entry.id)}
              className="mt-2 rounded-full border border-cyan-500/50 px-2 py-1 text-[10px] uppercase tracking-[0.3em] text-cyan-100 transition hover:border-cyan-400/80 hover:text-cyan-50"
            >
              Create follow-up
            </button>
          </>
        )}
      />
      <TaskLinkageSection
        title="Source contexts"
        items={linkage.sourceContexts}
        children={(entry) => (
          <>
            <p className="text-xs text-slate-400">
              {entry.resolvedPath || 'n/a'} - {entry.summary || 'source snapshot'}
            </p>
            <p className="text-[11px] text-slate-500">
              {entry.entries?.join(', ') || 'no entries'}
            </p>
            <button
              type="button"
              onClick={() => onCreateTaskFromLink?.('source', entry.id)}
              className="mt-2 rounded-full border border-cyan-500/50 px-2 py-1 text-[10px] uppercase tracking-[0.3em] text-cyan-100 transition hover:border-cyan-400/80 hover:text-cyan-50"
            >
              Create follow-up
            </button>
          </>
        )}
      />
    </>
  );
};

const TaskWorkbenchTabButton = ({ active, label, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className={`rounded-full border px-3 py-2 text-[11px] uppercase tracking-[0.3em] transition ${
      active
        ? 'border-cyan-400 bg-cyan-500/10 text-white'
        : 'border-slate-700 text-slate-300 hover:border-cyan-400/60 hover:text-white'
    }`}
  >
    {label}
  </button>
);

export default function TaskWorkbenchView({
  activeTasks,
  totalTaskCount = 0,
  clearedTaskCount = 0,
  showClearedTasks = false,
  onToggleShowClearedTasks,
  selectedTask,
  selectedTaskIsCleared = false,
  isTaskCleared,
  starterTaskIds,
  onSelectTask,
  activeProjectLabel,
  remoteProject,
  onClearTaskFromActiveView,
  onRestoreTaskToActiveView,
  taskVisibilitySaving,
  taskVisibilityError,
  onFetchTaskDetails,
  onPendingTaskPropose,
  onRemoteAction,
  taskWorkbenchTab,
  onTaskWorkbenchTabChange,
  onPreviewRun,
  onReviewWriteProposal,
  onRunTask,
  onRetryTask,
  taskAgentRuntime,
  taskAgentLabel,
  taskPreview,
  taskPreviewError,
  pendingWriteProposal,
  taskWritePreview,
  taskWritePreviewLoading,
  taskWriteError,
  taskWriteStatus,
  onApproveAndApplyWriteProposal,
  taskApprovalDetails,
  taskRunNote,
  onTaskRunNoteChange,
  taskApprovalComment,
  onTaskApprovalCommentChange,
  taskLiveRunEnabled,
  onTaskLiveRunEnabledChange,
  taskRunLiveAvailable,
  taskRunLiveProfile,
  taskRunLiveModel,
  taskRunTargetAgent,
  taskOverridesPinnedInput,
  onTaskOverridesPinnedInputChange,
  taskOverridesExcludedInput,
  onTaskOverridesExcludedInputChange,
  onSaveTaskSourceOverrides,
  taskOverridesSaving,
  taskOverridesError,
  onCreateTaskFromLinkedEntry,
  taskActivityError,
  taskActivityEntries,
  taskRunComparisonError,
  taskRuns,
  taskRunComparison,
  taskTemplates,
  recentTaskTemplateIds,
  newTaskTemplateId,
  onNewTaskTemplateChange,
  onRecentTaskTemplateSelect,
  newTaskTitle,
  onNewTaskTitleChange,
  newTaskObjective,
  onNewTaskObjectiveChange,
  newTaskNotes,
  onNewTaskNotesChange,
  newTaskAgent,
  onNewTaskAgentChange,
  newTaskModel,
  onNewTaskModelChange,
  newTaskSaving,
  newTaskError,
  onCreateTask,
  onSetTaskReady,
  onSetTaskApproved,
  onMarkTaskDone,
  onOpenTaskChat,
  onFetchRemoteTasks,
  remoteLoading,
  remoteTasks,
  remoteStatus,
  remoteError,
  // Terminal tab props
  displayChatEntries = [],
  displayCodexEntries = [],
  activeTerminal = 'claude',
  onSelectTerminal,
  chatLoading = false,
  codexLoading = false,
  chatSyncError = '',
  codexSyncError = '',
  terminalRuntime = {},
  operatorInput = '',
  onOperatorInputChange,
  uploadedFiles = [],
  onUploadedFiles,
  onClearUploadedFiles,
  onReviewed,
  onApprove,
  onRejectRetry,
  onSend,
  activeControlMessage = '',
  activeReviewStage = null,
  currentTaskPlan = null,
  currentTaskModelRouting = null,
  planReferenceEnabled = true,
  onPlanReferenceEnabledChange,
  taskModelOverrideSelection = '',
  onTaskModelOverrideSelectionChange,
  taskModelOverrideCustomModel = '',
  onTaskModelOverrideCustomModelChange,
  taskModelOverrideReason = '',
  onTaskModelOverrideReasonChange,
  taskModelOverrideOptions = [],
  activeTerminalCanOverrideTaskModel = false,
  operatorInterjectionRequired = false,
  operatorInterjectionReason = '',
  onClearTerminalChat
}) {
  const [showAdvancedDetails, setShowAdvancedDetails] = React.useState(false);
  const [showNewTaskForm, setShowNewTaskForm] = React.useState(false);
  const [showTaskFilters, setShowTaskFilters] = React.useState(false);
  const [showQueueSync, setShowQueueSync] = React.useState(false);
  const [showFullHistory, setShowFullHistory] = React.useState(false);
  const [taskSearchQuery, setTaskSearchQuery] = React.useState('');
  const [taskStatusFilter, setTaskStatusFilter] = React.useState('');
  const [taskReadyFilter, setTaskReadyFilter] = React.useState('');
  const [taskApprovedFilter, setTaskApprovedFilter] = React.useState('');
  const [taskHasIssueFilter, setTaskHasIssueFilter] = React.useState(false);
  const [taskHasChangesFilter, setTaskHasChangesFilter] = React.useState(false);
  const [runSearchQuery, setRunSearchQuery] = React.useState('');
  const [runAttemptTypeFilter, setRunAttemptTypeFilter] = React.useState('');
  const [runStatusFilter, setRunStatusFilter] = React.useState('');
  const [runExecutionModeFilter, setRunExecutionModeFilter] = React.useState('');
  const [runChangeStateFilter, setRunChangeStateFilter] = React.useState('');
  const [runWriteFailureFilter, setRunWriteFailureFilter] = React.useState(false);
  const remoteTaskIdSet = new Set((remoteTasks ?? []).map((task) => task.id));
  const starterTaskIdSet = new Set(starterTaskIds ?? []);
  const hasAttemptedRemoteSync = Boolean(remoteStatus) || Boolean(remoteError);
  const showingSyncedQueue = remoteTaskIdSet.size > 0;
  const queueOriginLabel = showingSyncedQueue ? 'Synced remote queue' : 'Starter/local queue';
  const hasHiddenClearedTasks = clearedTaskCount > 0 && !showClearedTasks;

  const getTaskOrigin = (task) => {
    if (remoteTaskIdSet.has(task?.id)) {
      return {
        shortLabel: 'Synced remote',
        longLabel: 'Synced remote task'
      };
    }

    if (starterTaskIdSet.has(task?.id)) {
      return {
        shortLabel: 'Starter/local',
        longLabel: 'Starter/local task'
      };
    }

    return showingSyncedQueue
      ? {
          shortLabel: 'Synced remote',
          longLabel: 'Synced remote task'
        }
      : {
          shortLabel: 'Starter/local',
          longLabel: 'Starter/local task'
        };
  };

  const selectedTaskOrigin = selectedTask ? getTaskOrigin(selectedTask) : null;
  const selectedTaskStatus = String(selectedTask?.status ?? '').trim().toLowerCase();
  const selectedTaskOutcome = String(
    selectedTask?.metadata?.outcome ?? selectedTask?.metadata?.lastOutcome ?? ''
  )
    .trim()
    .toLowerCase();
  const selectedTaskIsClearable =
    selectedTaskStatus === 'failed' ||
    selectedTaskStatus === 'rejected' ||
    selectedTaskStatus === 'denied' ||
    selectedTaskOutcome === 'failed' ||
      selectedTaskOutcome === 'rejected' ||
      selectedTaskOutcome === 'denied';
  const condensedActivityEntries = condenseActivityEntries(taskActivityEntries);
  const taskOutcomeSignals = getTaskOutcomeSignals(selectedTask, taskRuns, pendingWriteProposal);
  const runAttempts = buildRunAttempts(taskRuns, {
    taskStatus: selectedTask?.status,
    taskHistory: selectedTask?.history ?? [],
    activityEntries: taskActivityEntries
  });
  const filteredActiveTasks = React.useMemo(
    () =>
      filterTasks(activeTasks, {
        query: taskSearchQuery,
        status: taskStatusFilter,
        ready: taskReadyFilter,
        approved: taskApprovedFilter,
        hasIssue: taskHasIssueFilter,
        hasChanges: taskHasChangesFilter
      }),
    [
      activeTasks,
      taskSearchQuery,
      taskStatusFilter,
      taskReadyFilter,
      taskApprovedFilter,
      taskHasIssueFilter,
      taskHasChangesFilter
    ]
  );

  // Separate draft tasks and recent tasks
  const draftTasks = React.useMemo(
    () => filteredActiveTasks.filter((task) => task.status === 'draft'),
    [filteredActiveTasks]
  );

  const nonDraftTasks = React.useMemo(
    () => filteredActiveTasks.filter((task) => task.status !== 'draft'),
    [filteredActiveTasks]
  );

  const recentTasks = React.useMemo(
    () => nonDraftTasks.slice(0, 4),
    [nonDraftTasks]
  );

  const displayedTasks = showFullHistory ? nonDraftTasks : recentTasks;
  const filteredRunAttempts = React.useMemo(
    () =>
      filterRunAttempts(runAttempts, {
        query: runSearchQuery,
        attemptType: runAttemptTypeFilter,
        status: runStatusFilter,
        executionMode: runExecutionModeFilter,
        changeState: runChangeStateFilter,
        writeFailure: runWriteFailureFilter
      }),
    [
      runAttempts,
      runSearchQuery,
      runAttemptTypeFilter,
      runStatusFilter,
      runExecutionModeFilter,
      runChangeStateFilter,
      runWriteFailureFilter
    ]
  );
  const runAttemptById = new Map(runAttempts.map((attempt) => [attempt.runId, attempt]));
  const selectedTaskLatestRun = Array.isArray(taskRuns) && taskRuns.length > 0 ? taskRuns[0] : null;
  const selectedTaskLatestAttempt = selectedTaskLatestRun?.runId
    ? runAttemptById.get(selectedTaskLatestRun.runId) ?? null
    : runAttempts[0] ?? null;
  const selectedTaskWriteSummary = getExecutionWriteSummary(selectedTask, taskRuns, pendingWriteProposal);
  const taskDeliveryState = getTaskDeliveryState({
    task: selectedTask,
    taskRuns,
    taskActivityEntries,
    taskPreview,
    taskPreviewError,
    pendingWriteProposal,
    targetAgent: taskRunTargetAgent
  });
  const operatorStage = selectedTask
    ? getOperatorStage({
        task: selectedTask,
        taskRuns,
        pendingWriteProposal,
        targetAgent: taskRunTargetAgent,
        taskPreview,
        taskWritePreview,
        selectedTaskIsClearable,
        selectedTaskIsCleared
      })
    : null;
  const queueSyncMessage = remoteError
    ? `Queue sync error: ${remoteError}`
    : showingSyncedQueue
      ? `${remoteTasks.length} synced remote task${remoteTasks.length === 1 ? '' : 's'} loaded. These replace the starter task list below.`
      : hasAttemptedRemoteSync
        ? 'The latest sync did not load any remote tasks. The workbench is still showing starter/local content until a remote queue is available.'
        : 'No remote queue synced yet. The workbench is currently showing starter/local content so you can learn the flow before connecting live remote tasks.';

  const openAdvancedDetails = (tab) => {
    if (tab) {
      onTaskWorkbenchTabChange(tab);
    }
    setShowAdvancedDetails(true);
  };

  const handleStageAction = (action) => {
    switch (action) {
      case 'propose':
        onSetTaskReady?.(true);
        break;
      case 'approve':
        onRemoteAction?.('approve');
        break;
      case 'reject':
        onRemoteAction?.('reject');
        break;
      case 'preview-run':
        onPreviewRun?.();
        break;
      case 'run-task':
        onRunTask?.();
        break;
      case 'retry-task':
        onRetryTask?.();
        break;
      case 'review-response':
        openAdvancedDetails(taskOutcomeSignals.length > 0 ? 'activity' : 'history');
        break;
      case 'review-write':
        onReviewWriteProposal?.();
        openAdvancedDetails('run');
        break;
      case 'apply-write':
        onApproveAndApplyWriteProposal?.();
        break;
      case 'view-history':
        openAdvancedDetails('history');
        break;
      case 'archive-task':
        onClearTaskFromActiveView?.();
        break;
      case 'restore-task':
        onRestoreTaskToActiveView?.();
        break;
      default:
        break;
    }
  };

  return (
    <>
      <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm uppercase tracking-[0.3em] text-slate-400">
              Task workbench
            </h3>
            <p className="mt-1 text-[11px] text-slate-500">
              Create tasks, make them ready + approved, run them, and inspect execution history.
            </p>
            <p className="mt-2 text-[11px] text-slate-500">
              Active project: <span className="text-slate-200">{activeProjectLabel || remoteProject || 'n/a'}</span>
            </p>
          </div>
          <div className="text-right">
            <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">Queue source</p>
            <p className="mt-1 text-xs text-slate-200">{queueOriginLabel}</p>
            <span className="rounded-full border border-slate-700 px-3 py-1 text-[10px] uppercase tracking-[0.3em] text-slate-300">
              shared workspace
            </span>
            <p className="mt-2 text-[11px] text-slate-500">
              {filteredActiveTasks.length} visible / {totalTaskCount} total
            </p>
          </div>
        </div>
        <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/50 p-4">
          <div className="flex flex-col gap-2 lg:flex-row lg:items-start lg:justify-between">
            <div>
              <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">New task</p>
              <p className="mt-2 text-[11px] text-slate-400">
                Create a task in the shared workspace, then mark it ready and approved before running it.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setShowNewTaskForm(!showNewTaskForm)}
                className="rounded-full border border-slate-700 px-4 py-2 text-xs uppercase tracking-[0.3em] text-slate-300 transition hover:border-cyan-400/70 hover:text-cyan-100"
              >
                {showNewTaskForm ? 'Hide form' : 'Show form'}
              </button>
              <button
                type="button"
                onClick={onCreateTask}
                disabled={newTaskSaving}
                className="rounded-full border border-cyan-500 px-4 py-2 text-xs uppercase tracking-[0.3em] text-cyan-100 transition hover:bg-cyan-500/20 disabled:opacity-50"
              >
                {newTaskSaving ? 'Creating...' : 'Create task'}
              </button>
            </div>
          </div>
          {showNewTaskForm && (
            <>
              {Array.isArray(recentTaskTemplateIds) && recentTaskTemplateIds.length > 0 && (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <span className="text-[10px] uppercase tracking-[0.3em] text-slate-500">Recent templates</span>
                  {recentTaskTemplateIds
                    .map((templateId) => (taskTemplates ?? []).find((template) => template.id === templateId))
                    .filter(Boolean)
                    .map((template) => (
                      <button
                        key={template.id}
                        type="button"
                        onClick={() => onRecentTaskTemplateSelect(template.id)}
                        className={`rounded-full border px-3 py-1 text-[10px] uppercase tracking-[0.3em] transition ${
                          template.id === newTaskTemplateId
                            ? 'border-cyan-500 bg-cyan-500/15 text-cyan-100'
                            : 'border-slate-700 text-slate-300 hover:border-cyan-400/70 hover:text-cyan-100'
                        }`}
                      >
                        {template.name}
                      </button>
                    ))}
                </div>
              )}
              <div className="mt-3 grid gap-3 lg:grid-cols-2">
                <label className="text-[11px] text-slate-400">
              <span className="text-[10px] uppercase tracking-[0.3em] text-slate-500">Template</span>
              <select
                value={newTaskTemplateId}
                onChange={onNewTaskTemplateChange}
                aria-label="Task template"
                className="mt-2 w-full rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-sm text-slate-100"
              >
                <option value="">Blank task</option>
                {(taskTemplates ?? []).map((template) => (
                  <option key={template.id} value={template.id}>
                    {template.name}
                  </option>
                ))}
              </select>
              <p className="mt-2 text-[11px] text-slate-500">
                {newTaskTemplateId
                  ? (taskTemplates ?? []).find((template) => template.id === newTaskTemplateId)?.description
                  : 'Start blank or choose a template to prefill the task.'}
              </p>
            </label>
            <label className="text-[11px] text-slate-400">
              <span className="text-[10px] uppercase tracking-[0.3em] text-slate-500">Title</span>
              <input
                value={newTaskTitle}
                onChange={onNewTaskTitleChange}
                aria-label="Task title"
                placeholder="Short task title"
                className="mt-2 w-full rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-sm text-slate-100"
              />
            </label>
            <label className="text-[11px] text-slate-400">
              <span className="text-[10px] uppercase tracking-[0.3em] text-slate-500">Objective</span>
              <input
                value={newTaskObjective}
                onChange={onNewTaskObjectiveChange}
                aria-label="Task objective"
                placeholder="What this task should achieve"
                className="mt-2 w-full rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-sm text-slate-100"
              />
            </label>
            <label className="text-[11px] text-slate-400 lg:col-span-2">
              <span className="text-[10px] uppercase tracking-[0.3em] text-slate-500">Notes</span>
              <textarea
                value={newTaskNotes}
                onChange={onNewTaskNotesChange}
                aria-label="Task notes"
                placeholder="Technical notes or bounded context"
                rows={3}
                className="mt-2 w-full rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-sm text-slate-100"
              />
            </label>
            <label className="text-[11px] text-slate-400">
              <span className="text-[10px] uppercase tracking-[0.3em] text-slate-500">Preferred agent</span>
              <select
                value={newTaskAgent}
                onChange={onNewTaskAgentChange}
                aria-label="Task preferred agent"
                className="mt-2 w-full rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-sm text-slate-100"
              >
                <option value="claude">Claude</option>
                <option value="claude-code">Claude Code</option>
              </select>
            </label>
            <label className="text-[11px] text-slate-400">
              <span className="text-[10px] uppercase tracking-[0.3em] text-slate-500">Preferred model</span>
              <input
                value={newTaskModel}
                onChange={onNewTaskModelChange}
                aria-label="Task preferred model"
                placeholder="Optional model override"
                className="mt-2 w-full rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-sm text-slate-100"
              />
            </label>
          </div>
              {newTaskError && <p className="mt-3 text-[11px] text-rose-300">{newTaskError}</p>}
            </>
          )}
        </div>
        <div className="mt-3 grid gap-3 lg:grid-cols-2">
          <div className="space-y-2">
            <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-3">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setShowTaskFilters(!showTaskFilters)}
                  className="text-xs font-medium uppercase tracking-widest text-slate-500 transition hover:text-slate-300"
                >
                  Task filters
                </button>
                {showTaskFilters && (
                  <button
                    type="button"
                    aria-label="Clear task filters"
                    onClick={() => {
                      setTaskSearchQuery('');
                      setTaskStatusFilter('');
                      setTaskReadyFilter('');
                      setTaskApprovedFilter('');
                      setTaskHasIssueFilter(false);
                      setTaskHasChangesFilter(false);
                    }}
                    className="rounded-full border border-slate-700 px-3 py-1 text-xs text-slate-300 transition hover:border-cyan-400/70 hover:text-cyan-100"
                  >
                    Clear
                  </button>
                )}
              </div>
              {showTaskFilters && (
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                <input
                  aria-label="Task search"
                  value={taskSearchQuery}
                  onChange={(event) => setTaskSearchQuery(event.target.value)}
                  placeholder="Search title, objective, notes"
                  className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 sm:col-span-2"
                />
                <select
                  aria-label="Task status filter"
                  value={taskStatusFilter}
                  onChange={(event) => setTaskStatusFilter(event.target.value)}
                  className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-sm text-slate-100"
                >
                  <option value="">All statuses</option>
                  <option value="draft">Draft</option>
                  <option value="ready">Ready</option>
                  <option value="running">Running</option>
                  <option value="blocked">Blocked</option>
                  <option value="failed">Failed</option>
                  <option value="done">Done</option>
                </select>
                <select
                  aria-label="Task ready filter"
                  value={taskReadyFilter}
                  onChange={(event) => setTaskReadyFilter(event.target.value)}
                  className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-sm text-slate-100"
                >
                  <option value="">Any ready state</option>
                  <option value="yes">Ready</option>
                  <option value="no">Not ready</option>
                </select>
                <select
                  aria-label="Task approved filter"
                  value={taskApprovedFilter}
                  onChange={(event) => setTaskApprovedFilter(event.target.value)}
                  className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-sm text-slate-100"
                >
                  <option value="">Any approval state</option>
                  <option value="yes">Approved</option>
                  <option value="no">Not approved</option>
                </select>
                <div className="flex flex-wrap gap-2 sm:col-span-2">
                  <label className="inline-flex items-center gap-2 rounded-full border border-slate-700 px-3 py-2 text-[11px] text-slate-300">
                    <input
                      type="checkbox"
                      checked={taskHasIssueFilter}
                      onChange={(event) => setTaskHasIssueFilter(event.target.checked)}
                    />
                    Has execution issue
                  </label>
                  <label className="inline-flex items-center gap-2 rounded-full border border-slate-700 px-3 py-2 text-[11px] text-slate-300">
                    <input
                      type="checkbox"
                      checked={taskHasChangesFilter}
                      onChange={(event) => setTaskHasChangesFilter(event.target.checked)}
                    />
                    Has changed files
                  </label>
                </div>
              </div>
              )}
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-3">
              <button
                type="button"
                onClick={() => setShowQueueSync(!showQueueSync)}
                className="text-xs font-medium uppercase tracking-widest text-slate-500 transition hover:text-slate-300"
              >
                Queue sync
              </button>
              {showQueueSync && (
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between mt-3">
                <div>
                  <p className="text-[11px] text-slate-300">
                    Syncing pulls the current task queue into this workbench. Until then, you are
                    looking at starter/local content.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={onFetchRemoteTasks}
                    disabled={remoteLoading}
                    className="rounded-full border border-cyan-500 px-4 py-2 text-xs uppercase tracking-[0.4em] text-cyan-200 transition hover:bg-cyan-500/20 disabled:opacity-50"
                  >
                    {remoteLoading ? 'Syncing...' : 'Sync queue'}
                  </button>
                  <button
                    type="button"
                    onClick={onToggleShowClearedTasks}
                    className={`rounded-full border px-4 py-2 text-xs uppercase tracking-[0.4em] transition ${
                      showClearedTasks
                        ? 'border-amber-500 bg-amber-500/10 text-amber-100'
                        : 'border-slate-700 text-slate-300 hover:border-amber-400/70 hover:text-amber-100'
                    }`}
                  >
                    {showClearedTasks ? 'Hide cleared' : 'Show cleared'}
                  </button>
                </div>
              </div>
              )}
              {showQueueSync && (
              <div className="mt-3">
                <p className="text-[11px] text-slate-500">
                  {queueSyncMessage}
                </p>
                <p className="mt-2 text-[11px] text-slate-500">
                  {showingSyncedQueue
                    ? 'Select a synced task from the list to work against the live remote queue.'
                    : 'Next recommended action: sync the queue when the backend is ready, or use the starter task list to begin work.'}
                </p>
                {remoteStatus && !remoteError && (
                  <p className="mt-2 text-[10px] uppercase tracking-[0.3em] text-slate-600">
                    Last sync status: {remoteStatus}
                  </p>
                )}
                <p className="mt-2 text-[10px] uppercase tracking-[0.3em] text-slate-600">
                  Synced tasks replace the starter task list for this workbench. If no synced tasks
                  are available, starter content stays visible.
                </p>
                <p className="mt-2 text-[11px] text-slate-500">
                  Clear from active view hides failed or rejected tasks from this list only. Task
                  history, timeline, approvals, and audit records remain preserved.
                </p>
                {hasHiddenClearedTasks && (
                  <p className="mt-2 text-[11px] text-amber-200">
                    {clearedTaskCount} cleared task{clearedTaskCount === 1 ? '' : 's'} currently
                    hidden from the default workbench view.
                  </p>
                )}
                {taskVisibilityError && (
                  <p className="mt-2 text-[11px] text-rose-300">{taskVisibilityError}</p>
                )}
              </div>
              )}
            </div>

            {/* Draft tasks section */}
            {draftTasks.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-medium uppercase tracking-widest text-slate-400">Drafts ({draftTasks.length})</p>
                {draftTasks.map((task) => (
                <button
                  key={task.id}
                  onClick={() => {
                    onSelectTask(task);
                    if (remoteProject) {
                      onFetchTaskDetails(task.id).catch(() => null);
                    }
                  }}
                  className={`w-full rounded-lg border p-3 text-left transition ${
                    selectedTask?.id === task.id
                      ? 'border-cyan-400 bg-cyan-500/5'
                      : 'border-slate-800 bg-slate-900/40 hover:border-cyan-400/60'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <p className="text-sm text-slate-400">{task.agent}</p>
                    <div className="flex flex-wrap justify-end gap-1">
                      <span className="rounded-full border border-slate-700 px-2 py-1 text-[10px] uppercase tracking-[0.3em] text-slate-300">
                        {getTaskOrigin(task).shortLabel}
                      </span>
                      {showClearedTasks && isTaskCleared?.(task.id) && (
                        <span className="rounded-full border border-amber-600/60 px-2 py-1 text-[10px] uppercase tracking-[0.3em] text-amber-100">
                          Cleared
                        </span>
                      )}
                    </div>
                  </div>
                  <p className="text-base font-semibold">{task.title}</p>
                  <p className="mt-1 text-[11px] text-slate-400">
                    {task.objective || task.description || task.metadata?.objective || 'No objective recorded.'}
                  </p>
                  <p className="text-xs uppercase tracking-[0.3em] text-slate-500">
                    {task.status} | {task.updated}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2 text-[10px] uppercase tracking-[0.3em] text-slate-400">
                    <span className="rounded-full border border-slate-700 px-2 py-1">
                      Ready {task.isReady ? 'yes' : 'no'}
                    </span>
                    <span className="rounded-full border border-slate-700 px-2 py-1">
                      Approved {task.isApproved ? 'yes' : 'no'}
                    </span>
                  </div>
                </button>
              ))}
              </div>
            )}

            {/* Recent/All tasks section */}
            {filteredActiveTasks.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800/70 bg-slate-950/40 px-3 py-4 text-[11px] text-slate-500">
                <p className="text-slate-300">
                  {activeTasks.length > 0
                    ? 'No tasks match the current filters.'
                    : hasHiddenClearedTasks
                      ? 'No active tasks in this view.'
                      : 'No tasks loaded yet.'}
                </p>
                <p className="mt-2">
                  {activeTasks.length > 0
                    ? 'Clear or relax the task filters to restore matching work items.'
                    : hasHiddenClearedTasks
                      ? 'Turn on Show cleared to inspect archived failed/rejected tasks, or sync a new queue to bring in fresh work.'
                      : 'Sync the queue first, or create the next task from linked context after a terminal message or direct send.'}
                </p>
              </div>
            ) : nonDraftTasks.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800/70 bg-slate-950/40 px-3 py-4 text-[11px] text-slate-500">
                <p className="text-slate-300">Only draft tasks available.</p>
                <p className="mt-2">Mark a draft as ready and approved, then run it to see execution history.</p>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-medium uppercase tracking-widest text-slate-400">
                    {showFullHistory ? `All tasks (${nonDraftTasks.length})` : `Recent (${Math.min(4, nonDraftTasks.length)} of ${nonDraftTasks.length})`}
                  </p>
                </div>
                {displayedTasks.map((task) => (
                  <button
                    key={task.id}
                    onClick={() => {
                      onSelectTask(task);
                      if (remoteProject) {
                        onFetchTaskDetails(task.id).catch(() => null);
                      }
                    }}
                    className={`w-full rounded-lg border p-3 text-left transition ${
                      selectedTask?.id === task.id
                        ? 'border-cyan-400 bg-cyan-500/5'
                        : 'border-slate-800 bg-slate-900/40 hover:border-cyan-400/60'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <p className="text-sm text-slate-400">{task.agent}</p>
                      <div className="flex flex-wrap justify-end gap-1">
                        <span className="rounded-full border border-slate-700 px-2 py-1 text-[10px] uppercase tracking-[0.3em] text-slate-300">
                          {getTaskOrigin(task).shortLabel}
                        </span>
                        {showClearedTasks && isTaskCleared?.(task.id) && (
                          <span className="rounded-full border border-amber-600/60 px-2 py-1 text-[10px] uppercase tracking-[0.3em] text-amber-100">
                            Cleared
                          </span>
                        )}
                      </div>
                    </div>
                    <p className="text-base font-semibold">{task.title}</p>
                    <p className="mt-1 text-[11px] text-slate-400">
                      {task.objective || task.description || task.metadata?.objective || 'No objective recorded.'}
                    </p>
                    <p className="text-xs uppercase tracking-[0.3em] text-slate-500">
                      {task.status} | {task.updated}
                    </p>
                    <div className="mt-2 flex flex-wrap gap-2 text-[10px] uppercase tracking-[0.3em] text-slate-400">
                      <span className="rounded-full border border-slate-700 px-2 py-1">
                        Ready {task.isReady ? 'yes' : 'no'}
                      </span>
                      <span className="rounded-full border border-slate-700 px-2 py-1">
                        Approved {task.isApproved ? 'yes' : 'no'}
                      </span>
                    </div>
                  </button>
                ))}

                {/* Load full history button */}
                {!showFullHistory && nonDraftTasks.length > 4 && (
                  <button
                    type="button"
                    onClick={() => setShowFullHistory(true)}
                    className="w-full rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-2 text-xs text-slate-400 transition hover:border-slate-700 hover:text-slate-200"
                  >
                    Load full history ({nonDraftTasks.length} total)
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Task details section - shown when task is selected */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 text-sm text-slate-300">
            {selectedTask ? (
              <>
                <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                  <div>
                    <p className="text-xs text-slate-500">Selected task</p>
                    <p className="mt-1 text-lg font-semibold text-white">{selectedTask.title}</p>
                    <p className="mt-2 text-slate-400">
                      Assigned to{' '}
                      <span className="text-cyan-300">{selectedTask.agent || 'n/a'}</span>
                    </p>
                    <p className="mt-1 text-[11px] text-slate-500">
                      Task origin: {selectedTaskOrigin?.longLabel || 'n/a'}
                    </p>
                    <p className="mt-1 text-[11px] text-slate-500">
                      Suggested agent:{' '}
                      {selectedTask.suggestedAgent ||
                        selectedTask.metadata?.suggestedAgent ||
                        'n/a'}
                    </p>
                    {selectedTaskIsCleared && (
                      <p className="mt-2 inline-flex rounded-full border border-amber-600/60 px-3 py-1 text-[10px] uppercase tracking-[0.3em] text-amber-100">
                        Cleared from active view
                      </p>
                    )}
                  </div>
                  <span className="rounded-full border border-slate-700 px-3 py-1 text-[11px] uppercase tracking-[0.3em] text-slate-300">
                    {selectedTask.status}
                  </span>
                </div>
                <div className="mt-4 rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
                  <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                    <div>
                      <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">
                        Task actions
                      </p>
                      <p className="mt-2 text-sm text-slate-200">
                        Status: <span className="text-white">{selectedTask.status}</span> | Ready:{' '}
                        <span className="text-white">{selectedTask.isReady ? 'yes' : 'no'}</span> |
                        Approved: <span className="text-white">{selectedTask.isApproved ? 'yes' : 'no'}</span>
                      </p>
                      <p className="mt-2 text-[11px] text-slate-400">
                        Objective:{' '}
                        {selectedTask.objective ||
                          selectedTask.metadata?.objective ||
                          selectedTask.description ||
                          'No objective recorded.'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={onOpenTaskChat}
                      className="rounded-full border border-slate-700 px-4 py-2 text-xs uppercase tracking-[0.3em] text-slate-200 transition hover:border-cyan-400 hover:text-white"
                    >
                      Open chat
                    </button>
                  </div>
                  <div className="mt-4 flex flex-wrap items-center gap-3">
                    <label className="inline-flex items-center gap-2 rounded-full border border-slate-800 bg-slate-950/60 px-3 py-2 text-[11px] text-slate-300">
                      <input
                        type="checkbox"
                        checked={selectedTask.isReady === true}
                        onChange={(event) => onSetTaskReady?.(event.target.checked)}
                      />
                      Ready
                    </label>
                    <label className="inline-flex items-center gap-2 rounded-full border border-slate-800 bg-slate-950/60 px-3 py-2 text-[11px] text-slate-300">
                      <input
                        type="checkbox"
                        checked={selectedTask.isApproved === true}
                        onChange={(event) => onSetTaskApproved?.(event.target.checked)}
                      />
                      Approved
                    </label>
                    <button
                      type="button"
                      onClick={onRunTask}
                      disabled={!isRunnableTask(selectedTask) || selectedTask.status === 'running'}
                      className="rounded-full border border-cyan-500 px-4 py-2 text-xs uppercase tracking-[0.3em] text-cyan-100 transition hover:bg-cyan-500/20 disabled:opacity-50"
                    >
                      Run
                    </button>
                    {(selectedTask.status === 'failed' || selectedTask.status === 'blocked') && (
                      <button
                        type="button"
                        onClick={onRetryTask}
                        className="rounded-full border border-amber-500 px-4 py-2 text-xs uppercase tracking-[0.3em] text-amber-100 transition hover:bg-amber-500/20"
                      >
                        {selectedTask.status === 'blocked' ? 'Resume' : 'Retry'}
                      </button>
                    )}
                    {selectedTask.status !== 'done' && (
                      <button
                        type="button"
                        onClick={onMarkTaskDone}
                        className="rounded-full border border-emerald-500 px-4 py-2 text-xs uppercase tracking-[0.3em] text-emerald-100 transition hover:bg-emerald-500/20"
                      >
                        Mark complete
                      </button>
                    )}
                    {(selectedTaskIsClearable || selectedTaskIsCleared) && (
                      <button
                        type="button"
                        onClick={
                          selectedTaskIsCleared ? onRestoreTaskToActiveView : onClearTaskFromActiveView
                        }
                        disabled={taskVisibilitySaving}
                        className="rounded-full border border-slate-700 px-4 py-2 text-xs uppercase tracking-[0.3em] text-slate-200 transition hover:border-cyan-400/70 hover:text-cyan-100 disabled:opacity-50"
                      >
                        {taskVisibilitySaving
                          ? 'Updating...'
                          : selectedTaskIsCleared
                            ? 'Restore to active view'
                            : 'Archive from active view'}
                      </button>
                    )}
                  </div>
                  <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-full border px-3 py-1 text-[10px] uppercase tracking-[0.3em] ${getOutcomeToneClasses(selectedTaskWriteSummary.tone)}`}
                      >
                        {selectedTaskWriteSummary.label}
                      </span>
                      {selectedTaskLatestAttempt?.runId && (
                        <span className="rounded-full border border-slate-700 px-3 py-1 text-[10px] uppercase tracking-[0.3em] text-slate-300">
                          Attempt {selectedTaskLatestAttempt.attemptNumber} ·{' '}
                          {getAttemptKindLabel(selectedTaskLatestAttempt.attemptKind)}
                        </span>
                      )}
                      {selectedTaskLatestAttempt?.finalStatus && (
                        <span
                          className={`rounded-full border px-3 py-1 text-[10px] uppercase tracking-[0.3em] ${getRunStatusToneClasses(selectedTaskLatestAttempt.finalStatus)}`}
                        >
                          {selectedTaskLatestAttempt.finalStatus}
                        </span>
                      )}
                    </div>
                    <p className="mt-2 text-[11px] text-slate-400">{selectedTaskWriteSummary.detail}</p>
                    {selectedTaskLatestAttempt && (
                      <div className="mt-2 flex flex-wrap gap-3 text-[10px] uppercase tracking-[0.2em] text-slate-500">
                        <span>Started {formatLocalTimestamp(selectedTaskLatestAttempt.startedAt)}</span>
                        <span>
                          {selectedTaskLatestAttempt.finalStatus === 'running'
                            ? 'Running now'
                            : `Finished ${formatLocalTimestamp(selectedTaskLatestAttempt.finishedAt)}`}
                        </span>
                        {selectedTaskLatestAttempt.executionMode && (
                          <span>Mode {selectedTaskLatestAttempt.executionMode.replace(/_/g, ' ')}</span>
                        )}
                        <span>Run {selectedTaskLatestAttempt.runId}</span>
                      </div>
                    )}
                  </div>
                </div>
                {showingSyncedQueue && selectedTaskOrigin?.shortLabel === 'Starter/local' && (
                  <p className="mt-3 rounded-xl border border-amber-700/40 bg-amber-950/20 px-3 py-2 text-[11px] text-amber-100">
                    Remote tasks are loaded in the list, but this detail panel is still showing the
                    starter/local task. Select a synced task below to switch the workbench to live
                    queue content.
                  </p>
                )}
                <div
                  data-testid="task-stage-card"
                  className="mt-4 rounded-2xl border border-cyan-800/40 bg-slate-900/60 p-4"
                >
                  <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                    <div>
                      <p className="text-[10px] uppercase tracking-[0.3em] text-cyan-300">
                        Task state
                      </p>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <p className="text-lg font-semibold text-white">
                          {operatorStage?.label || 'Select a task'}
                        </p>
                        {operatorStage && (
                          <span className="rounded-full border border-cyan-500/40 px-3 py-1 text-[10px] uppercase tracking-[0.3em] text-cyan-100">
                            {operatorStage.key.replace(/-/g, ' ')}
                          </span>
                        )}
                      </div>
                      <p className="mt-3 text-sm text-slate-200">
                        {operatorStage?.description ||
                          'Select a task to inspect and run it.'}
                      </p>
                      {operatorStage?.detail && (
                        <p className="mt-2 text-[11px] text-slate-400">{operatorStage.detail}</p>
                      )}
                    </div>
                    {(operatorStage?.primaryAction || operatorStage?.secondaryAction) && (
                      <div className="flex flex-wrap gap-2">
                        {operatorStage?.primaryAction && (
                          <button
                            type="button"
                            onClick={() => handleStageAction(operatorStage.primaryAction)}
                            className="rounded-full border border-cyan-500 px-4 py-2 text-xs uppercase tracking-[0.4em] text-cyan-100 transition hover:bg-cyan-500/20"
                          >
                            {operatorStage.primaryLabel}
                          </button>
                        )}
                        {operatorStage?.secondaryAction && (
                          <button
                            type="button"
                            onClick={() => handleStageAction(operatorStage.secondaryAction)}
                            className="rounded-full border border-slate-700 px-4 py-2 text-xs uppercase tracking-[0.4em] text-slate-200 transition hover:border-cyan-400/70 hover:text-cyan-100"
                          >
                            {operatorStage.secondaryLabel}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/50 p-3">
                    <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">
                      Current task summary
                    </p>
                    <p className="mt-2 text-sm text-slate-100">
                      {selectedTask.description ||
                        selectedTask.metadata?.description ||
                        'No task description loaded yet.'}
                    </p>
                    <p className="mt-3 text-[11px] text-slate-400">
                      Objective:{' '}
                      {selectedTask.objective ||
                        selectedTask.metadata?.objective ||
                        taskPreview?.taskSummary?.objective ||
                        'n/a'}
                    </p>
                    <p className="mt-2 text-[11px] text-slate-500">
                      Next action: {operatorStage?.primaryLabel || 'Select a task to begin.'}
                    </p>
                  </div>
                  <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/50 p-3">
                    <label
                      htmlFor="task-stage-operator-note"
                      className="text-[10px] uppercase tracking-[0.3em] text-slate-500"
                    >
                      Operator note (optional)
                    </label>
                    <input
                      id="task-stage-operator-note"
                      value={taskRunNote}
                      onChange={onTaskRunNoteChange}
                      placeholder="Add context for the next stage"
                      className="mt-2 w-full rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
                    />
                    <p className="mt-2 text-[11px] text-slate-500">
                      Use one short note to steer the next send, review, or apply step. Path
                      selection, run comments, thread payloads, and run internals stay under More
                      details.
                    </p>
                    {taskPreviewError && (
                      <p className="mt-2 text-[11px] text-rose-300">{taskPreviewError}</p>
                    )}
                  </div>
                  <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/50 p-3">
                    <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">
                      Latest result
                    </p>
                    {(taskAgentRuntime?.message || taskAgentRuntime?.phase === 'thinking') && (
                      <div
                        className={`mt-3 rounded-xl border px-3 py-2 text-[11px] ${
                          taskAgentRuntime?.phase === 'error'
                            ? 'border-rose-500/30 bg-rose-500/5 text-rose-100'
                            : taskAgentRuntime?.phase === 'thinking'
                              ? 'border-emerald-500/30 bg-emerald-500/5 text-emerald-100'
                              : 'border-slate-800 bg-slate-900/60 text-slate-300'
                        }`}
                      >
                        <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">
                          Agent state
                        </p>
                        <p className="mt-2">
                          {taskAgentRuntime?.message ||
                            `${taskAgentLabel || 'Selected agent'} is waiting for work.`}
                        </p>
                      </div>
                    )}
                    {taskDeliveryState && (
                      <div className="mt-2 rounded-xl border border-slate-800 bg-slate-900/60 p-3">
                        <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">
                          Execution state
                        </p>
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <span
                            data-testid="task-delivery-state-badge"
                            className={`rounded-full border px-3 py-1 text-[10px] uppercase tracking-[0.3em] ${getOutcomeToneClasses(taskDeliveryState.tone)}`}
                          >
                            {taskDeliveryState.label}
                          </span>
                        </div>
                        <p className="mt-2 text-[11px] text-slate-400">{taskDeliveryState.detail}</p>
                      </div>
                    )}
                    <p className="mt-2 text-sm text-slate-100">
                      {pendingWriteProposal?.summary ||
                        selectedTask?.metadata?.lastExecutionSummary ||
                        selectedTaskLatestRun?.providerResponse?.summary ||
                        selectedTaskLatestRun?.providerResponse?.content ||
                        (taskPreview
                          ? 'A run package is ready. Open more details only if you need the full payload before acting.'
                          : 'No execution result recorded yet. Follow the stage action above to move this task forward.')}
                    </p>
                    {(taskOutcomeSignals.length > 0 || pendingWriteProposal) && (
                      <div className="mt-3 flex flex-wrap gap-2">
                        {taskOutcomeSignals.map((signal) => (
                          <span
                            key={signal.id}
                            className={`rounded-full border px-3 py-1 text-[10px] uppercase tracking-[0.3em] ${getOutcomeToneClasses(signal.tone)}`}
                          >
                            {signal.label}
                          </span>
                        ))}
                      </div>
                    )}
                    {taskPreview?.liveRunRequired && (
                      <div className="mt-3 rounded-xl border border-amber-700/50 bg-amber-950/20 px-3 py-2 text-[11px] text-amber-100">
                        {taskPreview.executionWarning ||
                          'This Codex package is previewable as grounded local analysis only. Enable live Codex before sending or rerunning it.'}
                      </div>
                    )}
                  </div>
                </div>
                {(selectedTaskIsClearable || selectedTaskIsCleared) && (
                  <p className="mt-3 rounded-xl border border-slate-800 bg-slate-900/40 px-3 py-2 text-[11px] text-slate-400">
                    This only removes the task from the default active list. History, activity,
                    timeline, review records, and audit records stay preserved and can be reviewed again
                    with Show cleared enabled.
                  </p>
                )}
                <div
                  data-testid="task-advanced-details-shell"
                  className="mt-4 rounded-xl border border-slate-800 bg-slate-900/40 p-3"
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">
                        More details
                      </p>
                      <p className="mt-2 text-[11px] text-slate-400">
                        Open more details only when you need thread panes, raw history,
                        comparison, run metadata, or write/apply machinery.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowAdvancedDetails((current) => !current)}
                      data-testid="task-advanced-details-toggle"
                      className="rounded-full border border-slate-700 px-4 py-2 text-xs uppercase tracking-[0.3em] text-slate-200 transition hover:border-cyan-400/60 hover:text-white"
                    >
                      {showAdvancedDetails ? 'Hide details' : 'More details'}
                    </button>
                  </div>
                </div>
                {showAdvancedDetails && (
                  <div data-testid="task-advanced-details">
                    {operatorStage?.secondaryAction && (
                      <div className="mt-4 rounded-xl border border-slate-800 bg-slate-900/50 p-3">
                        <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">
                          Additional task action
                        </p>
                        <button
                          type="button"
                          onClick={() => handleStageAction(operatorStage.secondaryAction)}
                          disabled={taskVisibilitySaving && /task$/.test(operatorStage.secondaryAction)}
                          className="mt-3 rounded-full border border-slate-600 px-4 py-2 text-xs uppercase tracking-[0.4em] text-slate-200 transition hover:border-slate-500 hover:bg-slate-800/60 disabled:opacity-50"
                        >
                          {taskVisibilitySaving && /task$/.test(operatorStage.secondaryAction)
                            ? 'Updating...'
                            : operatorStage.secondaryLabel}
                        </button>
                      </div>
                    )}
                    <div className="mt-4 flex flex-wrap gap-2">
                      {[
                        ['overview', 'Overview'],
                        ['terminal', 'Terminal'],
                        ['run', 'Send details'],
                        ['context', 'Context'],
                        ['activity', 'Activity'],
                        ['history', 'History / Comparison']
                      ].map(([id, label]) => (
                        <TaskWorkbenchTabButton
                          key={id}
                          active={taskWorkbenchTab === id}
                          label={label}
                          onClick={() => onTaskWorkbenchTabChange(id)}
                        />
                      ))}
                    </div>
                    {taskWorkbenchTab === 'terminal' && (
                      <div className="mt-4 space-y-3">
                        {/* Lane toggle */}
                        <div className="flex gap-1 border-b border-slate-800 pb-3">
                          {[
                            { id: 'claude', label: 'Claude' },
                            { id: 'claude-code', label: 'Claude Code' }
                          ].map(({ id, label }) => (
                            <button
                              key={id}
                              type="button"
                              onClick={() => onSelectTerminal?.(id)}
                              className={`rounded-lg px-3 py-1.5 text-sm font-medium transition ${
                                activeTerminal === id
                                  ? 'bg-slate-800 text-white'
                                  : 'text-slate-500 hover:text-slate-300'
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>

                        {/* Full terminal pane with embedded operator input */}
                        <TerminalPane
                          title={activeTerminal === 'claude' ? 'Claude' : 'Claude Code'}
                          entries={activeTerminal === 'claude' ? displayChatEntries : displayCodexEntries}
                          laneStatus={activeTerminal === 'claude'
                            ? (terminalRuntime.claude?.phase === 'thinking' ? 'Thinking' : 'Ready')
                            : (terminalRuntime['claude-code']?.phase === 'thinking' ? 'Thinking' : 'Ready')}
                          laneTone={activeTerminal === 'claude' ? 'cyan' : 'emerald'}
                          isActive
                          runtimeState={activeTerminal === 'claude' ? terminalRuntime.claude : terminalRuntime['claude-code']}
                          loading={activeTerminal === 'claude' ? chatLoading : codexLoading}
                          errorMessage={activeTerminal === 'claude' ? chatSyncError : codexSyncError}
                          onClearChat={() => onClearTerminalChat?.(activeTerminal)}
                          footer={
                            <OperatorInputArea
                              terminalLabel={activeTerminal === 'claude' ? 'Claude terminal' : 'Claude Code terminal'}
                              operatorInput={operatorInput}
                              onOperatorInputChange={onOperatorInputChange}
                              uploadedFiles={uploadedFiles}
                              onUploadedFiles={onUploadedFiles}
                              onClearUploadedFiles={onClearUploadedFiles}
                              onReviewed={onReviewed}
                              onApprove={onApprove}
                              onRejectRetry={onRejectRetry}
                              onSend={onSend}
                              activeControlMessage={activeControlMessage}
                              activeReviewStage={activeReviewStage}
                              currentTaskPlan={currentTaskPlan}
                              currentTaskModelRouting={currentTaskModelRouting}
                              planReferenceEnabled={planReferenceEnabled}
                              onPlanReferenceEnabledChange={onPlanReferenceEnabledChange}
                              taskModelOverrideSelection={taskModelOverrideSelection}
                              onTaskModelOverrideSelectionChange={onTaskModelOverrideSelectionChange}
                              taskModelOverrideCustomModel={taskModelOverrideCustomModel}
                              onTaskModelOverrideCustomModelChange={onTaskModelOverrideCustomModelChange}
                              taskModelOverrideReason={taskModelOverrideReason}
                              onTaskModelOverrideReasonChange={onTaskModelOverrideReasonChange}
                              taskModelOverrideOptions={taskModelOverrideOptions}
                              activeTerminalCanOverrideTaskModel={activeTerminalCanOverrideTaskModel}
                              operatorInterjectionRequired={operatorInterjectionRequired}
                              operatorInterjectionReason={operatorInterjectionReason}
                            />
                          }
                        />
                      </div>
                    )}

                    {taskWorkbenchTab === 'overview' && (
                  <div className="mt-4 grid gap-3 lg:grid-cols-2">
                    <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-3">
                      <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">
                        Overview
                      </p>
                      <p className="mt-2 text-sm text-slate-100">
                        {selectedTask.description ||
                          selectedTask.metadata?.description ||
                          'No task description loaded yet.'}
                      </p>
                      <p className="mt-3 text-[11px] text-slate-400">
                        Objective:{' '}
                        {selectedTask.objective ||
                          selectedTask.metadata?.objective ||
                          taskPreview?.taskSummary?.objective ||
                          'n/a'}
                      </p>
                      {selectedTask.metadata?.lastExecutionSummary && (
                        <p className="mt-3 text-[11px] text-slate-400">
                          Latest execution summary: {selectedTask.metadata.lastExecutionSummary}
                        </p>
                      )}
                    </div>
                    <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-3">
                      <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">
                        Primary next step
                      </p>
                      <p className="mt-2 text-sm text-white">
                        {selectedTaskIsCleared
                          ? 'This task is hidden from the default active list. Restore it to work it again, or keep it archived while using Activity and History for audit review.'
                          : pendingWriteProposal
                          ? 'Review the staged write proposal, inspect the before/after preview, then approve and apply if the change is safe.'
                          : selectedTask.status === 'pending'
                          ? 'Propose this task before trying to approve it.'
                          : selectedTask.status === 'proposed'
                            ? 'Approve or reject this task, then run it when you are ready.'
                            : 'Run again with a note, then inspect activity and history only if needed.'}
                      </p>
                      <p className="mt-3 text-[11px] text-slate-500">
                        Follow-up task creation lives in Context so the main workbench stays
                        focused.
                      </p>
                    </div>
                    <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-3 lg:col-span-2">
                      <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">
                        Codex handoff outcome
                      </p>
                      {taskOutcomeSignals.length === 0 ? (
                        <p className="mt-2 text-[11px] text-slate-500">
                          No handoff outcome recorded yet. Run the task to record the next agent response here.
                        </p>
                      ) : (
                        <div className="mt-3 grid gap-2 lg:grid-cols-2">
                          {taskOutcomeSignals.map((signal) => (
                            <div
                              key={signal.id}
                              className={`rounded-xl border p-3 text-[11px] ${getOutcomeToneClasses(signal.tone)}`}
                            >
                              <p className="text-[10px] uppercase tracking-[0.3em] text-slate-400">
                                {signal.label}
                              </p>
                              <p className="mt-2">{signal.detail}</p>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                    )}
                    {taskWorkbenchTab === 'run' && (
                      <>
                    <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/50 p-3">
                      <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">
                        Advanced send controls
                      </p>
                      <p className="mt-2 text-[11px] text-slate-400">
                        Use this section only when you need to refresh the run package, launch a run manually, retry with a note, or override delivery settings directly.
                      </p>
                      <div className="mt-3 flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={onPreviewRun}
                          className="rounded-full border border-cyan-500 px-4 py-2 text-xs uppercase tracking-[0.4em] text-cyan-200 transition hover:bg-cyan-500/20"
                        >
                          Refresh send package
                        </button>
                        <button
                          type="button"
                          onClick={onRunTask}
                          className="rounded-full border border-indigo-500 px-4 py-2 text-xs uppercase tracking-[0.4em] text-indigo-200 transition hover:bg-indigo-500/20"
                        >
                          Run now
                        </button>
                        <button
                          type="button"
                          onClick={onRetryTask}
                          className="rounded-full border border-amber-500 px-4 py-2 text-xs uppercase tracking-[0.4em] text-amber-200 transition hover:bg-amber-500/20"
                        >
                          Try again with note
                        </button>
                      </div>
                    </div>
                    <div className="mt-4 rounded-xl border border-slate-800 bg-slate-900/50 p-3">
                      <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">
                        Run note
                      </p>
                      <input
                        id="task-run-note"
                        value={taskRunNote}
                        onChange={onTaskRunNoteChange}
                        placeholder="Optional operator note for this run"
                        className="mt-2 w-full rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
                      />
                      <p className="mt-3 text-[10px] uppercase tracking-[0.3em] text-slate-500">
                        Run comment
                      </p>
                      <input
                        id="task-approval-comment"
                        value={taskApprovalComment}
                        onChange={onTaskApprovalCommentChange}
                        placeholder="Optional context for this run"
                        className="mt-2 w-full rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
                      />
                      {pendingWriteProposal && (
                        <p className="mt-3 text-[11px] text-slate-400">
                          These notes also carry into the write review if this task has
                          staged file changes waiting for apply.
                        </p>
                      )}
                      {taskPreviewError && (
                        <p className="mt-2 text-[11px] text-rose-300">{taskPreviewError}</p>
                      )}
                    </div>
                    <div className="mt-4 rounded-xl border border-slate-800 bg-slate-900/50 p-3">
                      <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">
                        Delivery path override
                      </p>
                      <label className="mt-3 flex items-start gap-3 text-[11px] text-slate-300">
                        <input
                          type="checkbox"
                          checked={Boolean(taskLiveRunEnabled)}
                          onChange={onTaskLiveRunEnabledChange}
                          disabled={!taskRunLiveAvailable}
                          className="mt-0.5 h-4 w-4 rounded border-slate-700 bg-slate-950 text-cyan-400 disabled:cursor-not-allowed disabled:opacity-50"
                        />
                        <span>
                          Use live {taskRunLiveProfile || taskRunTargetAgent || 'provider'} provider
                          for this {taskRunTargetAgent || 'task'} run
                          {taskRunLiveModel ? ` (${taskRunLiveModel})` : ''}
                        </span>
                      </label>
                      <p className="mt-3 text-[11px] text-slate-400">
                        {taskRunTargetAgent === 'claude-code'
                          ? taskRunLiveAvailable
                            ? 'Live is the default production path. Turn this off only when you intentionally want the bounded local fallback path.'
                            : 'Live Claude Code is not enabled for this target. This task can only stay on the bounded local fallback path until live Claude Code is available.'
                          : taskRunLiveAvailable
                            ? 'Live is the default production path. Turn this off only when you intentionally want grounded local fallback behavior.'
                            : `Live ${taskRunTargetAgent || 'agent'} runs are not enabled for this target, so this task stays on the grounded local fallback path.`}
                      </p>
                    </div>
                    {taskWriteStatus && (
                      <div className="mt-4 rounded-xl border border-emerald-700/40 bg-emerald-950/20 p-3 text-[11px] text-emerald-100">
                        {taskWriteStatus}
                      </div>
                    )}
                    <WriteProposalReviewCard
                      proposal={pendingWriteProposal}
                      preview={taskWritePreview}
                      loading={taskWritePreviewLoading}
                      error={taskWriteError}
                      status={taskWriteStatus}
                      onReview={onReviewWriteProposal}
                      onApply={onApproveAndApplyWriteProposal}
                    />
                    {taskPreview && (
                      <div className="mt-4 rounded-xl border border-slate-800 bg-slate-900/50 p-3">
                        <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">
                          Send package details
                        </p>
                        <p className="mt-2 text-xs text-slate-300">
                          Target agent/thread:{' '}
                          <span className="text-cyan-300">{taskPreview.targetAgent}</span> /{' '}
                          {taskPreview.targetThread || 'n/a'}
                        </p>
                        <p className="text-xs text-slate-300">
                          Execution path:{' '}
                          {taskPreview.liveRunRequested
                            ? `live ${taskRunLiveProfile || taskPreview.targetAgent || 'provider'} provider`
                            : taskPreview.executionPath === 'local_fallback_only'
                              ? 'grounded local fallback only'
                              : 'grounded local fallback'}
                          {taskPreview.liveRunRequested && taskRunLiveModel
                            ? ` (${taskRunLiveModel})`
                            : ''}
                        </p>
                        <p className="text-xs text-slate-300">
                          Decision:{' '}
                          {taskPreview.approvalState.required ? 'required' : 'not required'} /{' '}
                          {taskPreview.approvalState.approved ? 'approved' : 'pending'}
                        </p>
                        <p className="text-xs text-slate-300">
                          Task objective: {taskPreview.taskSummary?.objective || 'n/a'}
                        </p>
                        <p className="text-xs text-slate-300">
                          Source path: {taskPreview.sourceContext.resolvedPath || 'n/a'}
                        </p>
                        <p className="text-xs text-slate-300">
                          Selected files:{' '}
                          {(taskPreview.sourceContext.selectedEntries ?? [])
                            .map((entry) => entry.name)
                            .join(', ') || 'none'}
                        </p>
                        <p className="text-xs text-slate-300">
                          Overrides pinned/excluded:{' '}
                          {(taskPreview.sourceContext.preferences?.pinned ?? []).join(', ') ||
                            'none'}{' '}
                          /{' '}
                          {(taskPreview.sourceContext.preferences?.excluded ?? []).join(', ') ||
                            'none'}
                        </p>
                        <p className="text-xs text-slate-300">
                          Prompt summary:{' '}
                          {taskPreview.compactPromptSummary?.sourceContextSummary || 'n/a'} (
                          {taskPreview.compactPromptSummary?.lineCount ?? 0} lines)
                        </p>
                        <details className="mt-2 rounded-lg border border-slate-800 bg-slate-950/50 p-2 text-[11px] text-slate-300">
                          <summary className="cursor-pointer text-slate-400">
                            Expand send package
                          </summary>
                          <p className="mt-2">
                            Prompt preview:{' '}
                            {taskPreview.compactPromptSummary?.promptPreview || 'n/a'}
                          </p>
                          <p className="mt-1">
                            Operator note: {taskPreview.sendPackage?.operatorNote || 'none'}
                          </p>
                          <p className="mt-1">
                            Run comment:{' '}
                            {taskPreview.sendPackage?.approvalComment || 'none'}
                          </p>
                          <p className="mt-1">
                            Included source files:{' '}
                            {(taskPreview.sendPackage?.selectedSourceFiles ?? []).join(', ') ||
                              'none'}
                          </p>
                        </details>
                        {taskPreview.liveRunRequired && (
                          <div className="mt-3 rounded-xl border border-amber-700/50 bg-amber-950/20 px-3 py-2 text-[11px] text-amber-100">
                            {taskPreview.executionWarning ||
                              'This Codex package is previewable as grounded local analysis only. Enable live Codex before sending or rerunning it.'}
                          </div>
                        )}
                      </div>
                    )}
                    {taskApprovalDetails && (
                      <div className="mt-4 rounded-xl border border-amber-700/60 bg-amber-950/20 p-3 text-[11px] text-amber-100">
                        <p className="text-[10px] uppercase tracking-[0.3em] text-amber-300">
                          Run requirements
                        </p>
                        <p className="mt-2">taskId: {taskApprovalDetails.taskId || selectedTask.id}</p>
                        <p className="mt-1">
                          riskLevel:{' '}
                          {taskApprovalDetails.riskLevel ||
                            selectedTask?.metadata?.riskLevel ||
                            'n/a'}
                        </p>
                        <p className="mt-1">
                          Reason:{' '}
                          {taskApprovalDetails.reason ||
                            'A manual decision is required before execution'}
                        </p>
                        <p className="mt-1">
                          Target:{' '}
                          {taskApprovalDetails.targetAgent ||
                            taskPreview?.targetAgent ||
                            selectedTask?.metadata?.suggestedAgent ||
                            'n/a'}{' '}
                          / {taskApprovalDetails.targetThread || taskPreview?.targetThread || 'n/a'}
                        </p>
                        <p className="mt-1">
                          Selected source files:{' '}
                          {(taskApprovalDetails.selectedSourceFiles ?? []).join(', ') || 'none'}
                        </p>
                        <p className="mt-1">
                          Source overrides in effect:{' '}
                          {(taskApprovalDetails.sourceOverrides?.pinned ?? []).join(', ') ||
                            'none'}{' '}
                          /{' '}
                          {(taskApprovalDetails.sourceOverrides?.excluded ?? []).join(', ') ||
                            'none'}
                        </p>
                        <p className="mt-1">
                          Run type:{' '}
                          {taskApprovalDetails.requestType === 'apply'
                            ? 'write apply'
                            : taskApprovalDetails.requestType === 'rerun'
                              ? 'rerun'
                              : 'fresh run'}
                        </p>
                      </div>
                    )}
                      </>
                    )}
                    {taskWorkbenchTab === 'context' && (
                      <>
                    <div className="mt-4 rounded-xl border border-slate-800 bg-slate-900/50 p-3">
                      <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">
                        Task source overrides
                      </p>
                      <label className="mt-2 block text-[11px] text-slate-400">
                        Pinned include (comma separated)
                        <input
                          value={taskOverridesPinnedInput}
                          onChange={onTaskOverridesPinnedInputChange}
                          placeholder="file-a.md, folder-b"
                          className="mt-1 w-full rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
                        />
                      </label>
                      <label className="mt-2 block text-[11px] text-slate-400">
                        Excluded (comma separated)
                        <input
                          value={taskOverridesExcludedInput}
                          onChange={onTaskOverridesExcludedInputChange}
                          placeholder="ignore.md, temp"
                          className="mt-1 w-full rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
                        />
                      </label>
                      <button
                        type="button"
                        onClick={onSaveTaskSourceOverrides}
                        disabled={taskOverridesSaving}
                        className="mt-2 rounded-full border border-cyan-500 px-4 py-2 text-xs uppercase tracking-[0.3em] text-cyan-200 disabled:opacity-50"
                      >
                        {taskOverridesSaving ? 'Saving...' : 'Save overrides'}
                      </button>
                      {taskOverridesError && (
                        <p className="mt-2 text-[11px] text-rose-300">{taskOverridesError}</p>
                      )}
                    </div>
                    <div className="mt-4 rounded-xl border border-slate-800 bg-slate-900/50 p-3">
                      <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">
                        Linked context
                      </p>
                      <p className="mt-2 text-[11px] text-slate-500">
                        Create follow-up tasks only from the specific linked item that should carry
                        forward.
                      </p>
                      <TaskLinkageDetails
                        task={selectedTask}
                        onCreateTaskFromLink={onCreateTaskFromLinkedEntry}
                      />
                    </div>
                      </>
                    )}
                    {taskWorkbenchTab === 'activity' && (
                      <div className="mt-4 rounded-xl border border-slate-800 bg-slate-900/50 p-3">
                    <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">
                      Task activity
                    </p>
                    <p className="mt-2 text-[11px] text-slate-500">
                      Write/apply audit events are grouped for readability. Raw event types stay
                      visible when multiple audit entries collapse into one operator-facing step.
                    </p>
                    {taskActivityError && (
                      <p className="mt-2 text-[11px] text-rose-300">{taskActivityError}</p>
                    )}
                    {!taskActivityError && condensedActivityEntries.length === 0 && (
                      <p className="mt-2 text-[11px] text-slate-500">
                        No task activity yet. Send the task live or review a staged write proposal to start the audit trail.
                      </p>
                    )}
                    <div className="mt-2 max-h-52 space-y-2 overflow-y-auto">
                      {condensedActivityEntries.map((entry, index) => {
                        const writeSummary = buildExecutionWriteSummary({
                          run: entry,
                          metadata: entry.metadata ?? {}
                        });
                        const attempt = entry.metadata?.runId
                          ? runAttemptById.get(entry.metadata.runId) ?? null
                          : null;
                        return (
                          <div
                            key={`${entry.timestamp}-${entry.groupKey}-${index}`}
                            className={`rounded-lg border p-2 text-[11px] ${ACTIVITY_TONE_STYLES[entry.tone] ?? ACTIVITY_TONE_STYLES.slate}`}
                          >
                            <p className="text-[10px] uppercase tracking-[0.3em] text-slate-400">
                              {entry.displayLabel}
                            </p>
                            <p className="mt-1 text-[11px] text-slate-400">
                              {formatLocalTimestamp(entry.timestamp)} | corr: {entry.correlationId || 'n/a'}
                            </p>
                            {attempt && (
                              <div className="mt-1 flex flex-wrap gap-2">
                                <span className="rounded-full border border-slate-700 px-2 py-1 text-[10px] uppercase tracking-[0.3em] text-slate-300">
                                  Attempt {attempt.attemptNumber}
                                </span>
                                <span className="rounded-full border border-slate-700 px-2 py-1 text-[10px] uppercase tracking-[0.3em] text-slate-300">
                                  {getAttemptKindLabel(attempt.attemptKind)}
                                </span>
                                <span
                                  className={`rounded-full border px-2 py-1 text-[10px] uppercase tracking-[0.3em] ${getRunStatusToneClasses(attempt.finalStatus)}`}
                                >
                                  {attempt.finalStatus}
                                </span>
                              </div>
                            )}
                            <p className="mt-1">{entry.message || entry.outcome || 'No details'}</p>
                            {writeSummary?.detail && (
                              <p className="mt-1 text-[10px] text-slate-400">
                                {writeSummary.label}: {writeSummary.detail}
                              </p>
                            )}
                            <p className="mt-1 text-[10px] text-slate-500">
                              source:{' '}
                              {entry.source || entry.decisionSource || 'system'}
                            </p>
                            {entry.auditCount > 1 && (
                              <p className="mt-1 text-[10px] text-slate-500">
                                {entry.auditCount} audit entries combined:{' '}
                                {entry.relatedTypes.join(', ')}
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                    {taskOutcomeSignals.length > 0 && (
                      <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                        <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">
                          Outcome scan
                        </p>
                        <div className="mt-2 flex flex-wrap gap-2">
                          {taskOutcomeSignals.map((signal) => (
                            <span
                              key={signal.id}
                              className={`rounded-full border px-3 py-1 text-[10px] uppercase tracking-[0.3em] ${getOutcomeToneClasses(signal.tone)}`}
                            >
                              {signal.label}
                            </span>
                          ))}
                        </div>
                        </div>
                      )}
                      </div>
                    )}
                    {taskWorkbenchTab === 'history' && (
                      <div className="mt-4 rounded-xl border border-slate-800 bg-slate-900/50 p-3">
                    <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">
                      Run history and comparison
                    </p>
                    <div className="mt-3 rounded-xl border border-slate-800 bg-slate-950/50 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">
                          Run filters
                        </p>
                        <button
                          type="button"
                          aria-label="Clear run filters"
                          onClick={() => {
                            setRunSearchQuery('');
                            setRunAttemptTypeFilter('');
                            setRunStatusFilter('');
                            setRunExecutionModeFilter('');
                            setRunChangeStateFilter('');
                            setRunWriteFailureFilter(false);
                          }}
                          className="rounded-full border border-slate-700 px-3 py-1 text-[10px] uppercase tracking-[0.3em] text-slate-300 transition hover:border-cyan-400/70 hover:text-cyan-100"
                        >
                          Clear
                        </button>
                      </div>
                      <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                        <input
                          aria-label="Run search"
                          value={runSearchQuery}
                          onChange={(event) => setRunSearchQuery(event.target.value)}
                          placeholder="Search run id or summary"
                          className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 sm:col-span-2 lg:col-span-3"
                        />
                        <select
                          aria-label="Run attempt type filter"
                          value={runAttemptTypeFilter}
                          onChange={(event) => setRunAttemptTypeFilter(event.target.value)}
                          className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-sm text-slate-100"
                        >
                          <option value="">All attempt types</option>
                          <option value="initial">Initial</option>
                          <option value="retry">Retry</option>
                          <option value="resume">Resume</option>
                        </select>
                        <select
                          aria-label="Run status filter"
                          value={runStatusFilter}
                          onChange={(event) => setRunStatusFilter(event.target.value)}
                          className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-sm text-slate-100"
                        >
                          <option value="">All run states</option>
                          <option value="running">Running</option>
                          <option value="blocked">Blocked</option>
                          <option value="failed">Failed</option>
                          <option value="review">Review</option>
                          <option value="done">Done</option>
                        </select>
                        <select
                          aria-label="Run execution mode filter"
                          value={runExecutionModeFilter}
                          onChange={(event) => setRunExecutionModeFilter(event.target.value)}
                          className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-sm text-slate-100"
                        >
                          <option value="">All execution modes</option>
                          {[...new Set(runAttempts.map((attempt) => attempt.executionMode).filter(Boolean))].map((mode) => (
                            <option key={mode} value={mode}>
                              {mode}
                            </option>
                          ))}
                        </select>
                        <select
                          aria-label="Run change-state filter"
                          value={runChangeStateFilter}
                          onChange={(event) => setRunChangeStateFilter(event.target.value)}
                          className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-sm text-slate-100"
                        >
                          <option value="">Any file-change state</option>
                          <option value="changed">Changed files</option>
                          <option value="unchanged">No file changes</option>
                        </select>
                        <label className="inline-flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-[11px] text-slate-300">
                          <input
                            type="checkbox"
                            checked={runWriteFailureFilter}
                            onChange={(event) => setRunWriteFailureFilter(event.target.checked)}
                          />
                          Write failure only
                        </label>
                      </div>
                    </div>
                    {taskRunComparisonError && (
                      <p className="mt-2 text-[11px] text-rose-300">
                        {taskRunComparisonError}
                      </p>
                    )}
                    {!taskRunComparisonError && runAttempts.length === 0 && (
                      <p className="mt-2 text-[11px] text-slate-500">No run snapshots yet.</p>
                    )}
                    {!taskRunComparisonError && runAttempts.length > 0 && filteredRunAttempts.length === 0 && (
                      <p className="mt-2 text-[11px] text-slate-500">
                        No run attempts match the current filters.
                      </p>
                    )}
                    <div className="mt-2 max-h-40 space-y-2 overflow-y-auto">
                      {filteredRunAttempts.map((attempt, index) => {
                        const entry = attempt.latestEntry;
                        const writeSummary = attempt.writeSummary;
                        return (
                          <div
                            key={`${attempt.runId}-${index}`}
                            className="rounded-lg border border-slate-800 bg-slate-950/60 p-2 text-[11px] text-slate-300"
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="rounded-full border border-slate-700 px-2 py-1 text-[10px] uppercase tracking-[0.3em] text-slate-300">
                                Attempt {attempt.attemptNumber}
                              </span>
                              <span className="rounded-full border border-slate-700 px-2 py-1 text-[10px] uppercase tracking-[0.3em] text-slate-300">
                                {getAttemptKindLabel(attempt.attemptKind)}
                              </span>
                              <span
                                className={`rounded-full border px-2 py-1 text-[10px] uppercase tracking-[0.3em] ${getRunStatusToneClasses(attempt.finalStatus)}`}
                              >
                                {attempt.finalStatus}
                              </span>
                              <span className="text-slate-400">
                                {RUN_KIND_LABELS[entry.kind] || entry.kind || 'run'}
                              </span>
                            </div>
                            <p className="mt-1 text-slate-400">
                              started {formatLocalTimestamp(attempt.startedAt || entry.timestamp)}
                              {attempt.finalStatus === 'running'
                                ? ' | running now'
                                : ` | finished ${formatLocalTimestamp(attempt.finishedAt || entry.timestamp)}`}
                              {attempt.executionMode
                                ? ` | mode ${attempt.executionMode.replace(/_/g, ' ')}`
                                : ''}
                            </p>
                            <p className="mt-1">
                              target: {entry.targetAgent || 'n/a'} /{' '}
                              {entry.targetThread || 'n/a'}
                            </p>
                            <p className="mt-1 text-[10px] text-slate-500">run: {attempt.runId}</p>
                            {attempt.parentRunId && (
                              <p className="mt-1 text-[10px] text-slate-500">
                                parent run: {attempt.parentRunId}
                              </p>
                            )}
                            <p className="mt-1 text-[10px] text-slate-500">
                              files: {(entry.sourceFiles ?? []).join(', ') || 'none'}
                            </p>
                            {writeSummary?.detail && (
                              <p className="mt-1 text-[10px] text-slate-400">
                                {writeSummary.label}: {writeSummary.detail}
                              </p>
                            )}
                            <div className="mt-2 flex flex-wrap gap-2">
                              {entry.executionOutcome === 'needs_approval' && (
                                <span className="rounded-full border border-amber-700/40 bg-amber-950/20 px-2 py-1 text-[10px] uppercase tracking-[0.3em] text-amber-100">
                                  needs approval
                                </span>
                              )}
                              {entry.kind === 'write_proposal' && (
                                <span className="rounded-full border border-amber-700/40 bg-amber-950/20 px-2 py-1 text-[10px] uppercase tracking-[0.3em] text-amber-100">
                                  write proposal
                                </span>
                              )}
                              {entry.followUpTaskId && (
                                <span className="rounded-full border border-cyan-700/40 bg-cyan-950/20 px-2 py-1 text-[10px] uppercase tracking-[0.3em] text-cyan-100">
                                  next task suggested
                                </span>
                              )}
                              {entry.providerResponse?.metadata?.executionMode === 'analysis_only' && (
                                <span className="rounded-full border border-slate-700 px-2 py-1 text-[10px] uppercase tracking-[0.3em] text-slate-300">
                                  analysis only
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    {taskRunComparison && (
                      <div className="mt-3 rounded-lg border border-slate-800 bg-slate-950/60 p-2 text-[11px] text-slate-300">
                        <p className="text-slate-400">
                          Comparing {taskRunComparison.leftRunId} to{' '}
                          {taskRunComparison.rightRunId}
                        </p>
                        <p className="mt-1">
                          Target changed:{' '}
                          {taskRunComparison.diff?.targetAgentChanged ? 'yes' : 'no'}
                        </p>
                        <p className="mt-1">
                          Operator note changed:{' '}
                          {taskRunComparison.diff?.operatorNoteChanged ? 'yes' : 'no'}
                        </p>
                        <p className="mt-1">
                          Approval comment changed:{' '}
                          {taskRunComparison.diff?.approvalCommentChanged ? 'yes' : 'no'}
                        </p>
                        <p className="mt-1 text-[10px] text-slate-500">
                          Source files +{(taskRunComparison.diff?.sourceFiles?.added ?? []).length}{' '}
                          / -{(taskRunComparison.diff?.sourceFiles?.removed ?? []).length}
                        </p>
                        </div>
                      )}
                      </div>
                    )}
                  </div>
                )}
              </>
            ) : (
              <div className="rounded-xl border border-dashed border-slate-800/70 bg-slate-950/40 px-3 py-4 text-[11px] text-slate-500">
                      <p className="text-slate-300">Select a task to view more details.</p>
                <p className="mt-2">
                  The manual lane appears here after selection. Start by reviewing the current stage,
                  then open advanced details only if you need the underlying mechanics.
                </p>
              </div>
            )}
          </div>
        </div>
      </section>
    </>
  );
}
