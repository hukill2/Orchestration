function normalizeSearchText(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase();
}

function taskHasExecutionIssue(task) {
  const metadata = task?.metadata ?? {};
  return Boolean(
    metadata.writeFailureReason ||
      metadata.executionIssue ||
      metadata.failureReason ||
      task?.status === 'failed' ||
      task?.status === 'blocked'
  );
}

function taskHasChangedFiles(task) {
  const metadata = task?.metadata ?? {};
  return [
    ...(metadata.filesChanged ?? []),
    ...(metadata.filesCreated ?? []),
    ...(metadata.filesModified ?? []),
    ...(metadata.filesDeleted ?? [])
  ].filter(Boolean).length > 0;
}

export function filterTasks(tasks = [], filters = {}) {
  const query = normalizeSearchText(filters.query);
  return (Array.isArray(tasks) ? tasks : []).filter((task) => {
    if (filters.status && task?.status !== filters.status) {
      return false;
    }
    if (filters.ready === 'yes' && !task?.isReady) {
      return false;
    }
    if (filters.ready === 'no' && task?.isReady) {
      return false;
    }
    if (filters.approved === 'yes' && !task?.isApproved) {
      return false;
    }
    if (filters.approved === 'no' && task?.isApproved) {
      return false;
    }
    if (filters.hasIssue && !taskHasExecutionIssue(task)) {
      return false;
    }
    if (filters.hasChanges && !taskHasChangedFiles(task)) {
      return false;
    }
    if (!query) {
      return true;
    }
    const haystack = [
      task?.title,
      task?.objective,
      task?.notes,
      task?.metadata?.notes,
      task?.metadata?.summary
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return haystack.includes(query);
  });
}

function attemptHasWriteFailure(attempt) {
  const entry = attempt?.latestEntry ?? {};
  return Boolean(
    entry.writeFailureReason ||
      entry.executionIssue ||
      entry.failureReason ||
      attempt?.writeSummary?.label === 'Execution issue'
  );
}

function attemptHasChangedFiles(attempt) {
  const entry = attempt?.latestEntry ?? {};
  return [
    ...(entry.filesChanged ?? []),
    ...(entry.filesCreated ?? []),
    ...(entry.filesModified ?? []),
    ...(entry.filesDeleted ?? [])
  ].filter(Boolean).length > 0;
}

export function filterRunAttempts(attempts = [], filters = {}) {
  const query = normalizeSearchText(filters.query);
  return (Array.isArray(attempts) ? attempts : []).filter((attempt) => {
    if (filters.attemptType && attempt?.attemptKind !== filters.attemptType) {
      return false;
    }
    if (filters.status && attempt?.finalStatus !== filters.status) {
      return false;
    }
    if (filters.executionMode) {
      const mode = String(attempt?.executionMode ?? '').trim().toLowerCase();
      if (mode !== filters.executionMode) {
        return false;
      }
    }
    if (filters.changeState === 'changed' && !attemptHasChangedFiles(attempt)) {
      return false;
    }
    if (filters.changeState === 'unchanged' && attemptHasChangedFiles(attempt)) {
      return false;
    }
    if (filters.writeFailure && !attemptHasWriteFailure(attempt)) {
      return false;
    }
    if (!query) {
      return true;
    }
    const haystack = [
      attempt?.runId,
      attempt?.latestEntry?.summary,
      attempt?.latestEntry?.providerResponse?.summary,
      attempt?.latestEntry?.failureReason,
      attempt?.writeSummary?.detail,
      ...(attempt?.latestEntry?.filesChanged ?? []),
      ...(attempt?.latestEntry?.filesCreated ?? []),
      ...(attempt?.latestEntry?.filesModified ?? []),
      ...(attempt?.latestEntry?.filesDeleted ?? [])
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return haystack.includes(query);
  });
}
