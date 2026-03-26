function uniqueNonEmpty(values = []) {
  return [...new Set((Array.isArray(values) ? values : []).filter(Boolean))];
}

export function buildExecutionWriteSummary({
  pendingWriteProposal = null,
  run = null,
  metadata = {}
} = {}) {
  const stagedFiles = uniqueNonEmpty(
    (pendingWriteProposal?.changes ?? []).map((change) => change?.filePath || change?.newPath || '')
  );
  if (stagedFiles.length > 0) {
    return {
      tone: 'amber',
      label: 'Staged file changes',
      detail: stagedFiles.join(', ')
    };
  }

  const createdFiles = uniqueNonEmpty(run?.filesCreated ?? metadata.filesCreated ?? []);
  const modifiedFiles = uniqueNonEmpty(run?.filesModified ?? metadata.filesModified ?? []);
  const deletedFiles = uniqueNonEmpty(run?.filesDeleted ?? metadata.filesDeleted ?? []);
  const changedFiles = uniqueNonEmpty([
    ...createdFiles,
    ...modifiedFiles,
    ...deletedFiles,
    ...(run?.filesChanged ?? []),
    ...(metadata.filesChanged ?? [])
  ]);

  if (changedFiles.length > 0) {
    const categorized = [];
    if (createdFiles.length > 0) {
      categorized.push(`Created: ${createdFiles.join(', ')}`);
    }
    if (modifiedFiles.length > 0) {
      categorized.push(`Modified: ${modifiedFiles.join(', ')}`);
    }
    if (deletedFiles.length > 0) {
      categorized.push(`Deleted: ${deletedFiles.join(', ')}`);
    }
    return {
      tone: 'emerald',
      label: 'Changed files',
      detail: categorized.length > 0 ? categorized.join(' | ') : changedFiles.join(', ')
    };
  }

  const writeFailureReason =
    metadata.writeFailureReason ||
    run?.writeFailureReason ||
    metadata.executionIssue ||
    run?.executionIssue ||
    metadata.executionFailureReason ||
    metadata.failureReason ||
    run?.failureReason ||
    run?.providerResponse?.failureReason ||
    '';
  if (writeFailureReason) {
    return {
      tone: 'rose',
      label: 'Execution issue',
      detail: writeFailureReason
    };
  }

  const noFileChangeReason = metadata.noFileChangeReason || run?.noFileChangeReason || '';
  if (noFileChangeReason) {
    return {
      tone: 'slate',
      label: 'No file changes detected',
      detail: noFileChangeReason
    };
  }

  if (
    metadata.executionMode === 'analysis_only' ||
    metadata.executionClassification === 'advisory_drift' ||
    run?.outcome === 'analysis_only' ||
    run?.providerResponse?.metadata?.executionMode === 'analysis_only'
  ) {
    return {
      tone: 'slate',
      label: 'No file changes detected',
      detail: 'The latest task activity recorded chat/output only. No workspace changes were detected.'
    };
  }

  return {
    tone: 'slate',
    label: 'No file changes detected',
    detail: 'No changed-file summary has been recorded for this task yet.'
  };
}
