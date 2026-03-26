export const TASK_TEMPLATES = [
  {
    id: 'code-change',
    name: 'Code change',
    description: 'Targeted implementation work in the shared workspace.',
    fields: {
      title: 'Code change: ',
      objective: 'Implement a targeted code change in the shared workspace.',
      notes:
        'Scope:\n- files or modules to update\n- constraints to preserve\n- validation steps\n- expected changed files',
      agent: 'claude-code',
      model: ''
    }
  },
  {
    id: 'bug-fix',
    name: 'Bug fix',
    description: 'Reproduce a bug, fix it, and verify the result.',
    fields: {
      title: 'Bug fix: ',
      objective: 'Reproduce and fix the reported bug, then validate the result.',
      notes:
        'Include:\n- failing behavior\n- likely files or code path\n- reproduction steps\n- validation after the fix',
      agent: 'claude-code',
      model: ''
    }
  },
  {
    id: 'refactor',
    name: 'Refactor',
    description: 'Restructure code without changing intended behavior.',
    fields: {
      title: 'Refactor: ',
      objective: 'Refactor the targeted code path without changing intended behavior.',
      notes:
        'Capture:\n- scope boundaries\n- interfaces to preserve\n- cleanup goals\n- validation to confirm behavior stays the same',
      agent: 'claude-code',
      model: ''
    }
  },
  {
    id: 'investigate-issue',
    name: 'Investigate issue',
    description: 'Trace an issue and identify the next concrete step.',
    fields: {
      title: 'Investigate issue: ',
      objective: 'Investigate the issue, identify the likely root cause, and outline the next concrete step.',
      notes:
        'Capture:\n- observed symptoms\n- relevant logs or traces\n- suspected files or systems\n- whether a code change is expected',
      agent: 'claude',
      model: ''
    }
  },
  {
    id: 'review-explain-code',
    name: 'Review/explain code',
    description: 'Explain a code path, risks, or implementation choices.',
    fields: {
      title: 'Review/explain: ',
      objective: 'Review the requested code path and explain behavior, risks, and next steps.',
      notes:
        'Include:\n- files or modules to inspect\n- questions to answer\n- expected level of detail\n- any known risk areas',
      agent: 'claude',
      model: ''
    }
  },
  {
    id: 'documentation-update',
    name: 'Documentation update',
    description: 'Update docs to match current behavior and workflow.',
    fields: {
      title: 'Documentation update: ',
      objective: 'Update documentation to match the current behavior and workflow.',
      notes:
        'Capture:\n- docs to update\n- audience\n- source-of-truth references\n- examples or screenshots needed',
      agent: 'claude-code',
      model: ''
    }
  }
];

export function getTaskTemplateById(templateId) {
  return TASK_TEMPLATES.find((template) => template.id === templateId) ?? null;
}

export function updateRecentTaskTemplateIds(currentIds = [], nextTemplateId, limit = 3) {
  const normalized = String(nextTemplateId ?? '').trim();
  if (!normalized) {
    return Array.isArray(currentIds) ? currentIds.filter(Boolean).slice(0, limit) : [];
  }
  const next = [normalized, ...(Array.isArray(currentIds) ? currentIds : []).filter(Boolean).filter((id) => id !== normalized)];
  return next.slice(0, limit);
}
