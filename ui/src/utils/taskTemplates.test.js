import { describe, expect, it } from 'vitest';
import { getTaskTemplateById, updateRecentTaskTemplateIds } from './taskTemplates';

describe('taskTemplates', () => {
  it('returns known built-in templates', () => {
    expect(getTaskTemplateById('bug-fix')?.name).toBe('Bug fix');
    expect(getTaskTemplateById('missing')).toBeNull();
  });

  it('tracks recent templates without duplicates and keeps the newest first', () => {
    expect(updateRecentTaskTemplateIds([], 'bug-fix')).toEqual(['bug-fix']);
    expect(updateRecentTaskTemplateIds(['bug-fix', 'refactor'], 'refactor')).toEqual([
      'refactor',
      'bug-fix'
    ]);
    expect(updateRecentTaskTemplateIds(['bug-fix', 'refactor', 'documentation-update'], 'code-change')).toEqual([
      'code-change',
      'bug-fix',
      'refactor'
    ]);
  });
});
