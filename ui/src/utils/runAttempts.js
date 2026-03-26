import { buildExecutionWriteSummary } from './executionSummary';

function normalizeTimestamp(value) {
  const timestamp = String(value ?? '').trim();
  return timestamp || '';
}

function getTime(value) {
  const normalized = normalizeTimestamp(value);
  const parsed = normalized ? new Date(normalized).getTime() : 0;
  return Number.isFinite(parsed) ? parsed : 0;
}

function mapRunStatus(entry, taskStatus, isLatestAttempt) {
  const normalizedTaskStatus = String(taskStatus ?? '').trim().toLowerCase();
  if (
    isLatestAttempt &&
    ['draft', 'ready', 'running', 'blocked', 'failed', 'done'].includes(normalizedTaskStatus)
  ) {
    return normalizedTaskStatus;
  }

  const outcome = String(entry?.outcome ?? '').trim().toLowerCase();
  const kind = String(entry?.kind ?? '').trim().toLowerCase();
  if (kind === 'send_blocked' || outcome === 'live_run_required' || outcome === 'blocked') {
    return 'blocked';
  }
  if (kind === 'provider_failed' || kind === 'send_failed' || outcome.includes('failed')) {
    return 'failed';
  }
  if (outcome === 'needs_apply_approval' || outcome === 'needs_approval') {
    return 'review';
  }
  if (
    kind === 'preview' ||
    kind === 'send' ||
    outcome === 'preview_generated' ||
    outcome === 'sent' ||
    outcome === 'live_sent'
  ) {
    return 'running';
  }
  if (
    kind === 'provider_response' ||
    kind === 'apply' ||
    kind === 'write_proposal' ||
    outcome === 'completed' ||
    outcome === 'success'
  ) {
    return 'done';
  }
  return outcome || kind || 'unknown';
}

function findResumeSignal({ activityEntries, taskHistory, previousBoundary, startedAt }) {
  const lowerBound = getTime(previousBoundary);
  const upperBound = getTime(startedAt);
  const matchesResume = (entry) => {
    const message = String(entry?.message ?? entry?.note ?? '').trim().toLowerCase();
    const outcome = String(entry?.outcome ?? '').trim().toLowerCase();
    return outcome === 'resumed' || message.includes('execution resumed');
  };
  const withinWindow = (entry) => {
    const entryTime = getTime(entry?.timestamp);
    return entryTime > lowerBound && entryTime <= upperBound;
  };

  if ((activityEntries ?? []).some((entry) => withinWindow(entry) && matchesResume(entry))) {
    return true;
  }
  if ((taskHistory ?? []).some((entry) => withinWindow(entry) && matchesResume(entry))) {
    return true;
  }
  return false;
}

function getAttemptKind(entries, context = {}) {
  const explicitAttemptType = entries
    .map((entry) => String(entry?.attemptType ?? '').trim().toLowerCase())
    .find((value) => ['initial', 'retry', 'resume'].includes(value));
  if (explicitAttemptType) {
    return explicitAttemptType;
  }
  const hasRerunSignal = entries.some(
    (entry) =>
      entry?.requestType === 'rerun' ||
      entry?.approvalDetails?.requestType === 'rerun' ||
      entry?.rerun === true ||
      entry?.metadata?.rerun === true
  );
  if (findResumeSignal(context)) {
    return 'resume';
  }
  if (hasRerunSignal) {
    return 'retry';
  }
  return 'initial';
}

export function buildRunAttempts(runEntries = [], options = {}) {
  const byRunId = new Map();
  (Array.isArray(runEntries) ? runEntries : [])
    .filter((entry) => entry?.runId)
    .sort((left, right) => getTime(left?.timestamp) - getTime(right?.timestamp))
    .forEach((entry) => {
      const runId = entry.runId;
      const bucket = byRunId.get(runId) ?? [];
      bucket.push(entry);
      byRunId.set(runId, bucket);
    });

  const groups = [...byRunId.entries()]
    .map(([runId, entries]) => {
      const ordered = [...entries].sort((left, right) => getTime(left?.timestamp) - getTime(right?.timestamp));
      return {
        runId,
        entries: ordered,
        startedAt: normalizeTimestamp(ordered[0]?.timestamp),
        finishedAt: normalizeTimestamp(ordered[ordered.length - 1]?.timestamp),
        latestEntry: ordered[ordered.length - 1]
      };
    })
    .sort((left, right) => getTime(left.startedAt) - getTime(right.startedAt));

  const attemptsAsc = groups.map((group, index) => {
    const previous = groups[index - 1] ?? null;
    const attemptKind = getAttemptKind(group.entries, {
      activityEntries: options.activityEntries ?? [],
      taskHistory: options.taskHistory ?? [],
      previousBoundary: previous?.finishedAt ?? previous?.startedAt ?? '',
      startedAt: group.startedAt
    });
    const isLatestAttempt = index === groups.length - 1;
    const executionMode =
      group.latestEntry?.executionMode ||
      group.latestEntry?.providerResponse?.metadata?.executionMode ||
      group.latestEntry?.providerResponse?.metadata?.executionPath ||
      '';

    return {
      ...group,
      attemptNumber: index + 1,
      attemptKind,
      parentRunId:
        group.entries
          .map((entry) => String(entry?.parentRunId ?? '').trim())
          .find(Boolean) || null,
      isLatestAttempt,
      finalStatus: mapRunStatus(group.latestEntry, options.taskStatus, isLatestAttempt),
      executionMode,
      writeSummary: buildExecutionWriteSummary({
        run: group.latestEntry,
        metadata: group.latestEntry?.providerResponse?.metadata ?? {}
      })
    };
  });

  return attemptsAsc.sort((left, right) => right.attemptNumber - left.attemptNumber);
}

export function getAttemptKindLabel(value) {
  if (value === 'retry') {
    return 'Retry';
  }
  if (value === 'resume') {
    return 'Resume';
  }
  return 'Initial';
}
