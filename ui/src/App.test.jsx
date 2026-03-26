import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, it, vi } from 'vitest';
import App from './App';

const isTaskRunRoute = (url) => /\/tasks\/task-42\/run$/.test(url);
const isTaskRerunRoute = (url) => /\/tasks\/task-42\/rerun$/.test(url);
const isTaskRunPreviewRoute = (url) => /\/tasks\/task-42\/run-preview$/.test(url);

const alertStatus = {
  apiReachable: true,
  mode: 'manual',
  paused: false,
  dryRun: false,
  liveRunSummary: {
    enabled: true,
    plannerEnabled: true,
    executorEnabled: true,
    plannerProfile: 'planner',
    plannerModel: 'claude-sonnet-4-6',
    executorProfile: 'executor',
    executorModel: 'claude-sonnet-4-6'
  },
  alerts: {
    items: [
      {
        id: 'alert-1',
        type: 'schema',
        message: 'Task proposal failed validation',
        detail: 'Missing required field "riskLevel"',
        severity: 'high',
        taskId: 'task-42',
        correlationId: 'corr-123',
        actions: ['approve', 'reject', 'retry', 'acknowledge', 'open_timeline']
      }
    ],
    pendingApprovals: [],
    schemaViolations: { count: 0 }
  },
  memorySummary: {
    projectGoal: '',
    architectureRules: '',
    blockedPatterns: 0,
    sourceDirectory: '/projects/existing',
    sourcePreferences: { pinned: [], excluded: [] }
  }
};

const buildTaskDetail = (overrides = {}) => ({
  id: 'task-42',
  title: 'Task 42',
  status: 'draft',
  objective: 'Task objective',
  agent: 'claude',
  suggestedAgent: 'claude',
  isReady: false,
  isApproved: false,
  metadata: {
    suggestedAgent: 'claude',
    riskLevel: 'medium',
    ...(overrides.metadata ?? {})
  },
  linkage: {
    claudeThreadEntries: [{ id: 'claude-link-1', metadata: { summary: 'Linked Claude note' }, type: 'agent.prompt' }],
    claudeCodeThreadEntries: [],
    approvalActions: [],
    sourceContexts: []
  },
  sourceOverrides: { pinned: [], excluded: [] },
  ...overrides
});

const buildCodexTaskDetail = (overrides = {}) =>
  buildTaskDetail({
    agent: 'claude',
    suggestedAgent: 'claude-code',
    metadata: {
      suggestedAgent: 'claude-code',
      riskLevel: 'medium',
      ...(overrides.metadata ?? {})
    },
    ...overrides
  });

const buildCodexTaskSummary = (overrides = {}) => ({
  id: 'task-42',
  title: 'Task 42',
  status: 'draft',
  updated: 'just now',
  agent: 'claude',
  suggestedAgent: 'claude-code',
  isReady: false,
  isApproved: false,
  metadata: {
    suggestedAgent: 'claude-code',
    riskLevel: 'medium',
    ...(overrides.metadata ?? {})
  },
  ...overrides
});

const buildPreviewModelRouting = (override = null) => {
  const selectedModel = override?.model || 'claude-sonnet-4-6';
  const defaultModel = 'claude-sonnet-4-6';
  return {
    classification: 'low',
    defaultModel,
    selectedModel,
    escalated: selectedModel !== defaultModel,
    reasonCategory: override?.model ? 'operator_override' : '',
    evidence: override?.model ? [override.reason || 'Operator requested a one-off task model override.'] : [],
    priorAttempts: 0,
    operatorOverride: Boolean(override?.model)
  };
};

const createFetchMock = (options = {}) => {
  const chatHistory = [
    { id: 'claude-1', type: 'prompt', text: 'Proposal drafted: connect project docs.' },
    { id: 'claude-2', type: 'response', text: 'Planning next tasks for Claude Code summarizing build.' }
  ];
  const codexHistory = [
    { id: 'claude-code-1', type: 'summary', text: 'Execution sequence initiated.' },
    { id: 'claude-code-2', type: 'summary', text: 'Compilation succeeded. Preparing summary.' }
  ];
  const approvals = [
    {
      id: 'approval:task-42:rerun',
      taskId: 'task-42',
      taskTitle: 'Task 42',
      agent: 'claude-code',
      requestType: 'rerun',
      riskLevel: 'high',
      reason: 'Manual mode requires explicit approval before rerun',
      targetThread: 'claude-code-thread',
      selectedSourceFiles: ['README.md'],
      sourceOverrides: { pinned: ['README.md'], excluded: [] },
      approvalDetails: {
        taskId: 'task-42',
        riskLevel: 'high',
        reason: 'Manual mode requires explicit approval before rerun',
        targetAgent: 'claude-code',
        targetThread: 'claude-code-thread',
        selectedSourceFiles: ['README.md'],
        sourceOverrides: { pinned: ['README.md'], excluded: [] },
        requestType: 'rerun'
      }
    }
  ];
  if (Array.isArray(options.approvals)) {
    approvals.splice(0, approvals.length, ...options.approvals);
  }
  let activeProject = options.activeProject ?? 'default';
  const projectsBySlug = {
    default: {
      slug: 'default',
      name: 'Default workspace',
      projectRoot: '/projects/default-root',
      sourceDirectory: '/projects/existing',
      extraSourceDirectories: [],
      extraSourceFiles: [],
      taskCount: 1
    },
    'ops-demo': {
      slug: 'ops-demo',
      name: 'Ops Demo',
      projectRoot: '/projects/ops-root',
      sourceDirectory: '/projects/ops-source',
      extraSourceDirectories: ['/projects/shared-lib'],
      extraSourceFiles: ['/projects/specs/notes.md'],
      taskCount: 1
    },
    ...(options.projectsBySlug ?? {})
  };
  const memoryByProject = {
    default: {
      projectName: 'Default workspace',
      projectRoot: '/projects/default-root',
      sourceDirectory: '/projects/existing',
      extraSourceDirectories: [],
      extraSourceFiles: [],
      sourcePreferences: { pinned: [], excluded: [] },
      metadata: {}
    },
    'ops-demo': {
      projectName: 'Ops Demo',
      projectRoot: '/projects/ops-root',
      sourceDirectory: '/projects/ops-source',
      extraSourceDirectories: ['/projects/shared-lib'],
      extraSourceFiles: ['/projects/specs/notes.md'],
      sourcePreferences: { pinned: [], excluded: [] },
      metadata: {}
    },
    ...(options.memoryByProject ?? {})
  };
  const tasksByProject = {
    default: [],
    'ops-demo': [
      {
        id: 'task-ops-1',
        title: 'Ops task',
        status: 'proposed',
        updated: 'synced now',
        agent: 'claude-code',
        suggestedAgent: 'claude'
      }
    ],
    ...(options.tasksByProject ?? {})
  };
  const taskDetailsByProject = {
    default: {
      'task-42': buildTaskDetail()
    },
    'ops-demo': {
      'task-ops-1': buildTaskDetail({
        id: 'task-ops-1',
        title: 'Ops task',
        metadata: {
          suggestedAgent: 'claude',
          riskLevel: 'medium'
        }
      })
    },
    ...(options.taskDetailsByProject ?? {})
  };

  const ensureTaskDetail = (projectSlug, taskId, overrides = {}) => {
    const projectTasks = (taskDetailsByProject[projectSlug] ??= {});
    const existing = projectTasks[taskId];
    const nextTask = buildTaskDetail({
      ...(existing ?? {}),
      id: taskId,
      ...overrides,
      metadata: {
        ...(existing?.metadata ?? {}),
        ...(overrides.metadata ?? {})
      }
    });
    projectTasks[taskId] = nextTask;
    return nextTask;
  };

  const syncTaskSummary = (projectSlug, task) => {
    const projectTasks = (tasksByProject[projectSlug] ??= []);
    const index = projectTasks.findIndex((entry) => entry.id === task.id);
    const summary = {
      ...(projectTasks[index] ?? {}),
      id: task.id,
      title: task.title,
      status: task.status,
      agent: task.agent,
      suggestedAgent: task.suggestedAgent ?? task.metadata?.suggestedAgent,
      metadata: {
        ...(projectTasks[index]?.metadata ?? {}),
        ...(task.metadata ?? {})
      }
    };
    if (index >= 0) {
      projectTasks[index] = summary;
    } else {
      projectTasks.push(summary);
    }
  };

  const projectList = () =>
    Object.values(projectsBySlug).map((entry) => ({
      ...entry,
      taskCount: tasksByProject[entry.slug]?.length ?? entry.taskCount ?? 0
    }));

  const buildInventoryPayload = (projectSlug) => {
    const memory = memoryByProject[projectSlug] ?? memoryByProject.default;
    const primaryPath = memory.sourceDirectory || '';
    const inventoryGroups = [
      {
        id: 'primary-directory-1',
        kind: 'primary-directory',
        type: 'directory',
        label: 'Primary source directory',
        rawPath: primaryPath,
        resolvedPath: primaryPath,
        status: primaryPath ? 'active' : 'missing',
        error: '',
        items: primaryPath
          ? [
              {
                name: 'src',
                displayPath: 'src',
                preferenceKey: 'src',
                type: 'directory'
              },
              {
                name: 'README.md',
                displayPath: 'README.md',
                preferenceKey: 'README.md',
                type: 'file'
              }
            ]
          : []
      }
    ];

    memory.extraSourceDirectories.forEach((entry, index) => {
      inventoryGroups.push({
        id: `extra-directory-${index + 1}`,
        kind: 'extra-directory',
        type: 'directory',
        label: `Extra folder ${index + 1}: ${entry.split('/').pop()}`,
        rawPath: entry,
        resolvedPath: entry,
        status: 'active',
        error: '',
        items: [
          {
            name: 'helper.ts',
            displayPath: `Extra folder ${index + 1}: ${entry.split('/').pop()} / helper.ts`,
            preferenceKey: `Extra folder ${index + 1}: ${entry.split('/').pop()}/helper.ts`,
            type: 'file'
          }
        ]
      });
    });

    memory.extraSourceFiles.forEach((entry, index) => {
      inventoryGroups.push({
        id: `extra-file-${index + 1}`,
        kind: 'extra-file',
        type: 'file',
        label: `Extra file ${index + 1}: ${entry.split('/').pop()}`,
        rawPath: entry,
        resolvedPath: entry,
        status: 'active',
        error: '',
        items: [
          {
            name: entry.split('/').pop(),
            displayPath: `Extra file ${index + 1}: ${entry.split('/').pop()} / ${entry.split('/').pop()}`,
            preferenceKey: `Extra file ${index + 1}: ${entry.split('/').pop()}/${entry.split('/').pop()}`,
            type: 'file'
          }
        ]
      });
    });

    return {
      projectRoot: memory.projectRoot,
      sourceDirectory: memory.sourceDirectory,
      resolvedPath: memory.sourceDirectory,
      extraSourceDirectories: memory.extraSourceDirectories,
      extraSourceFiles: memory.extraSourceFiles,
      sourceInputs: inventoryGroups.map((group) => ({
        id: group.id,
        kind: group.kind,
        type: group.type,
        label: group.label,
        rawPath: group.rawPath,
        resolvedPath: group.resolvedPath,
        status: group.status,
        error: group.error
      })),
      inventoryGroups,
      inventory: inventoryGroups.flatMap((group) => group.items)
    };
  };
  const handler = vi.fn(async (url, options = {}) => {
    url = String(url).replace(/\/api(?=\/|$)/, '');
    const parsedUrl = new URL(url, 'http://localhost');
    const pathname = parsedUrl.pathname;
    const projectSlug =
      pathname.match(/\/projects\/([^/]+)/)?.[1] ??
      parsedUrl.searchParams.get('project') ??
      activeProject;

    if (pathname === '/projects' && !options?.method) {
      return {
        ok: true,
        json: async () => ({ projects: projectList(), activeProject }),
        text: async () => '{}'
      };
    }
    if (pathname === '/projects' && options?.method === 'POST') {
      const payload = JSON.parse(options?.body ?? '{}');
      const slug = String(payload.name ?? '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
      if (!payload.name?.trim()) {
        return {
          ok: false,
          status: 400,
          json: async () => ({ error: 'Project name is required', code: 'project_name_required' }),
          text: async () => '{}'
        };
      }
      if (!payload.projectRoot?.trim()) {
        return {
          ok: false,
          status: 400,
          json: async () => ({ error: 'Project root is required', code: 'project_root_required' }),
          text: async () => '{}'
        };
      }
      if (projectsBySlug[slug]) {
        return {
          ok: false,
          status: 409,
          json: async () => ({ error: 'Project already exists', code: 'project_exists' }),
          text: async () => '{}'
        };
      }
      projectsBySlug[slug] = {
        slug,
        name: payload.name.trim(),
        projectRoot: payload.projectRoot.trim(),
        sourceDirectory: payload.projectRoot.trim(),
        extraSourceDirectories: [],
        extraSourceFiles: [],
        taskCount: 0
      };
      memoryByProject[slug] = {
        projectName: payload.name.trim(),
        projectRoot: payload.projectRoot.trim(),
        sourceDirectory: payload.projectRoot.trim(),
        extraSourceDirectories: [],
        extraSourceFiles: [],
        sourcePreferences: { pinned: [], excluded: [] },
        metadata: {}
      };
      tasksByProject[slug] = [];
      activeProject = slug;
      return {
        ok: true,
        status: 201,
        json: async () => ({
          project: projectsBySlug[slug],
          activeProject,
          projects: projectList()
        }),
        text: async () => '{}'
      };
    }
    if (pathname === '/projects/active' && options?.method === 'POST') {
      const payload = JSON.parse(options?.body ?? '{}');
      if (!projectsBySlug[payload.project]) {
        return {
          ok: false,
          status: 404,
          json: async () => ({ error: 'Project not found', code: 'project_not_found' }),
          text: async () => '{}'
        };
      }
      activeProject = payload.project;
      return {
        ok: true,
        json: async () => ({
          project: projectsBySlug[activeProject],
          activeProject,
          projects: projectList()
        }),
        text: async () => '{}'
      };
    }
    if (/^\/projects\/[^/]+$/.test(pathname) && options?.method === 'DELETE') {
      if (!projectsBySlug[projectSlug]) {
        return {
          ok: false,
          status: 404,
          json: async () => ({ error: 'Project not found', code: 'project_not_found' }),
          text: async () => '{}'
        };
      }
      const deletedProject = projectsBySlug[projectSlug];
      delete projectsBySlug[projectSlug];
      delete memoryByProject[projectSlug];
      delete tasksByProject[projectSlug];
      activeProject = Object.keys(projectsBySlug)[0] ?? '';
      return {
        ok: true,
        json: async () => ({
          deletedProject,
          activeProject,
          projects: projectList()
        }),
        text: async () => '{}'
      };
    }
    if (/\/projects\/[^/]+\/approvals/.test(url) && options?.method === 'POST') {
      if (url.includes('/approve')) {
        const idx = approvals.findIndex((entry) => entry.taskId === 'task-42');
        if (idx >= 0) {
          approvals.splice(idx, 1);
        }
        const currentTask = ensureTaskDetail(projectSlug, 'task-42');
        const updatedTask = {
          ...currentTask,
          status: 'ready',
          isReady: true,
          isApproved: true
        };
        ensureTaskDetail(projectSlug, 'task-42', updatedTask);
        syncTaskSummary(projectSlug, updatedTask);
        return {
          ok: true,
          json: async () => ({ approval: null, task: updatedTask }),
          text: async () => '{}'
        };
      }
      if (url.includes('/reject')) {
        const idx = approvals.findIndex((entry) => entry.taskId === 'task-42');
        if (idx >= 0) {
          approvals.splice(idx, 1);
        }
        return {
          ok: true,
          json: async () => ({ approval: null, task: { id: 'task-42', status: 'failed' } }),
          text: async () => '{}'
        };
      }
    }
    if (/\/projects\/[^/]+\/approvals/.test(url)) {
      const parsedUrl = new URL(url, 'http://localhost');
      const riskFilter = parsedUrl.searchParams.get('riskLevel') ?? '';
      const taskFilter = parsedUrl.searchParams.get('task') ?? '';
      const agentFilter = parsedUrl.searchParams.get('agent') ?? '';
      const typeFilter = parsedUrl.searchParams.get('requestType') ?? '';
      const filtered = approvals.filter((entry) => {
        if (riskFilter && entry.riskLevel !== riskFilter) {
          return false;
        }
        if (taskFilter && !`${entry.taskId} ${entry.taskTitle}`.toLowerCase().includes(taskFilter.toLowerCase())) {
          return false;
        }
        if (agentFilter && entry.agent !== agentFilter) {
          return false;
        }
        if (typeFilter && entry.requestType !== typeFilter) {
          return false;
        }
        return true;
      });
      if (/\/projects\/[^/]+\/approvals\/[^/?]+$/.test(parsedUrl.pathname)) {
        const taskId = parsedUrl.pathname.split('/').pop();
        const match = approvals.find((entry) => entry.taskId === taskId);
        if (!match) {
          return { ok: false, status: 404, json: async () => ({ error: 'Approval item not found' }), text: async () => '{}' };
        }
        return { ok: true, json: async () => ({ approval: match }), text: async () => '{}' };
      }
      return { ok: true, json: async () => ({ approvals: filtered, total: filtered.length }), text: async () => '{}' };
    }
    if (/\/agents\/(claude|claude-code)\/prompt$/.test(url) && options?.method === 'POST') {
      const [, agentId] = url.match(/\/agents\/(claude|claude-code)\/prompt$/) ?? [];
      const payload = JSON.parse(options?.body ?? '{}');
      const history = agentId === 'claude' ? chatHistory : codexHistory;
      const correlationId = `${agentId}-corr-${history.length + 1}`;
      const responseText =
        agentId === 'claude'
          ? `Claude live response for: ${payload.prompt}`
          : `Claude Code live response for: ${payload.prompt}`;
      history.push({
        id: `${agentId}-prompt-${history.length + 1}`,
        type: 'prompt',
        prompt: payload.prompt,
        correlationId
      });
      history.push({
        id: `${agentId}-response-${history.length + 1}`,
        type: 'response',
        correlationId,
        payload: {
          text: responseText,
          summary: responseText,
          provider: 'anthropic',
          targetProfile: agentId === 'claude' ? 'planner' : 'executor',
          status: 'completed'
        }
      });
      return {
        ok: true,
        json: async () => ({
          agentId,
          project: projectSlug,
          response: {
            text: responseText,
            summary: responseText,
            provider: 'anthropic',
            targetProfile: agentId === 'claude' ? 'planner' : 'executor',
            status: 'completed'
          }
        }),
        text: async () => '{}'
      };
    }
    if (url.includes('/claude-thread')) {
      const payload = JSON.parse(options?.body ?? '{}');
      chatHistory.push({
        id: `chat-${chatHistory.length + 1}`,
        type: payload.type ?? 'operator',
        text: payload.text ?? ''
      });
      return { ok: true, json: async () => ({ entry: payload }), text: async () => '{}' };
    }
    if (url.includes('/claude-code-thread')) {
      const payload = JSON.parse(options?.body ?? '{}');
      codexHistory.push({
        id: `claude-code-${codexHistory.length + 1}`,
        type: payload.type ?? 'operator',
        text: payload.text ?? ''
      });
      return { ok: true, json: async () => ({ entry: payload }), text: async () => '{}' };
    }
    if (url.includes('/agents/claude-code/thread')) {
      return {
        ok: true,
        json: async () => ({
          agentId: 'claude-code',
          project: 'demo',
          thread: {
            history: [...codexHistory]
          }
        }),
        text: async () => '{}'
      };
    }
    if (url.includes('/agents/claude/thread')) {
      return {
        ok: true,
        json: async () => ({
          agentId: 'claude',
          project: 'demo',
          thread: {
            history: [...chatHistory]
          }
        }),
        text: async () => '{}'
      };
    }
    if (url.includes('/status')) {
      const memory = memoryByProject[projectSlug] ?? memoryByProject.default;
      return {
        ok: true,
        json: async () => ({
          ...alertStatus,
          project: projectSlug,
          memorySummary: {
            ...alertStatus.memorySummary,
            projectName: memory.projectName,
            projectRoot: memory.projectRoot,
            sourceDirectory: memory.sourceDirectory,
            extraSourceDirectories: memory.extraSourceDirectories,
            extraSourceFiles: memory.extraSourceFiles,
            sourcePreferences: memory.sourcePreferences
          }
        }),
        text: async () => JSON.stringify(alertStatus)
      };
    }
    if (url.includes('/timeline')) {
      return { ok: true, json: async () => ({ entries: [] }), text: async () => '{}' };
    }
    if (url.includes('/source-directory/inventory')) {
      return {
        ok: true,
        json: async () => buildInventoryPayload(projectSlug),
        text: async () => '{}'
      };
    }
    if (url.includes('/memory') && !options?.method) {
      return {
        ok: true,
        json: async () => ({
          memory: memoryByProject[projectSlug] ?? memoryByProject.default
        }),
        text: async () => '{}'
      };
    }
    if (url.includes('/memory') && options?.method === 'POST') {
      const payload = JSON.parse(options?.body ?? '{}');
      const current = memoryByProject[projectSlug] ?? memoryByProject.default;
      memoryByProject[projectSlug] = {
        ...current,
        ...payload,
        extraSourceDirectories: Array.isArray(payload.extraSourceDirectories)
          ? payload.extraSourceDirectories
          : current.extraSourceDirectories,
        extraSourceFiles: Array.isArray(payload.extraSourceFiles)
          ? payload.extraSourceFiles
          : current.extraSourceFiles,
        sourcePreferences: payload.sourcePreferences
          ? {
              pinned: payload.sourcePreferences.pinned ?? [],
              excluded: payload.sourcePreferences.excluded ?? []
            }
          : current.sourcePreferences,
        metadata: payload.metadata
          ? {
              ...(current.metadata ?? {}),
              ...payload.metadata
            }
          : current.metadata
      };
      if (projectsBySlug[projectSlug]) {
        projectsBySlug[projectSlug] = {
          ...projectsBySlug[projectSlug],
          projectRoot: memoryByProject[projectSlug].projectRoot,
          sourceDirectory: memoryByProject[projectSlug].sourceDirectory,
          extraSourceDirectories: memoryByProject[projectSlug].extraSourceDirectories,
          extraSourceFiles: memoryByProject[projectSlug].extraSourceFiles
        };
      }
      return {
        ok: true,
        json: async () => ({
          ok: true,
          memory: memoryByProject[projectSlug]
        }),
        text: async () => '{}'
      };
    }
    if (url.includes('/live-trials') && options?.method === 'POST') {
      const payload = JSON.parse(options?.body ?? '{}');
      if (url.endsWith('/preview')) {
        return {
          ok: true,
          json: async () => ({
            trialId: 'trial-preview-1',
            actionId: payload.actionId ?? 'summarize_source',
            actionLabel: 'Summarize selected source files',
            targetAgent: payload.targetAgent ?? 'claude',
            targetThread: payload.targetAgent === 'claude-code' ? 'claude-code-thread' : 'claude-thread',
            previewOnly: true,
            liveProviderBacked: true,
            approvalState: { required: false, approved: false },
            sendPackage: {
              selectedSourceFiles: payload.selectedEntries ?? ['README.md'],
              sourceOverrides: payload.sourceOverrides ?? { pinned: [], excluded: [] }
            },
            compactPromptSummary: { promptPreview: 'Live trial prompt preview' }
          }),
          text: async () => '{}'
        };
      }
      if (url.endsWith('/execute')) {
        return {
          ok: true,
          json: async () => ({
            trialId: 'trial-send-1',
            actionId: payload.actionId ?? 'summarize_source',
            actionLabel: 'Summarize selected source files',
            targetAgent: payload.targetAgent ?? 'claude',
            targetThread: payload.targetAgent === 'claude-code' ? 'claude-code-thread' : 'claude-thread',
            previewOnly: false,
            liveRun: true,
            correlationId: 'trial-corr-1',
            response: { status: 'completed', summary: 'Live trial completed' },
            providerResponse: {
              provider: 'anthropic',
              targetProfile: payload.targetAgent ?? 'claude',
              externalResponseId: 'resp-trial-ui-1',
              status: 'completed'
            }
          }),
          text: async () => '{}'
        };
      }
    }
    if (url.includes('/live-trials')) {
      return {
        ok: true,
        json: async () => ({
          actions: [
            {
              id: 'summarize_source',
              label: 'Summarize selected source files',
              description: 'Summarize bounded source context.',
              defaultTargetAgent: 'claude',
              riskLevel: 'low',
              liveEnabled: true
            },
            {
              id: 'implementation_guidance',
              label: 'Generate implementation guidance',
              description: 'Generate implementation guidance from bounded context.',
              defaultTargetAgent: 'claude-code',
              riskLevel: 'medium',
              liveEnabled: true
            }
          ],
          liveRunSummary: { enabled: true, plannerEnabled: true, executorEnabled: true },
          explicitOptIn: true
        }),
        text: async () => '{}'
      };
    }
    if (url.includes('/tasks/from-linked') && options?.method === 'POST') {
      return {
        ok: true,
        json: async () => ({ id: 'task-linked', title: 'Linked follow up', status: 'proposed' }),
        text: async () => '{}'
      };
    }
    if (url.endsWith('/tasks/propose') && options?.method === 'POST') {
      const payload = JSON.parse(options?.body ?? '{}');
      const taskId = `task-created-${(tasksByProject[projectSlug] ?? []).length + 1}`;
      const createdTask = buildTaskDetail({
        id: taskId,
        title: payload.title,
        objective: payload.objective,
        description: payload.description,
        suggestedAgent: payload.metadata?.suggestedAgent ?? 'claude',
        metadata: {
          suggestedAgent: payload.metadata?.suggestedAgent ?? 'claude',
          preferredModel: payload.metadata?.preferredModel ?? '',
          notes: payload.metadata?.notes ?? '',
          riskLevel: 'medium'
        }
      });
      ensureTaskDetail(projectSlug, taskId, createdTask);
      syncTaskSummary(projectSlug, createdTask);
      return {
        ok: true,
        json: async () => ({ task: createdTask }),
        text: async () => '{}'
      };
    }
    if (url.includes('/tasks/') && options?.method === 'POST') {
      if (url.includes('/edit')) {
        const taskId = pathname.match(/\/tasks\/([^/]+)/)?.[1] ?? 'task-42';
        const payload = JSON.parse(options?.body ?? '{}');
        const currentTask = ensureTaskDetail(projectSlug, taskId);
        const updatedTask = {
          ...currentTask,
          ...payload,
          metadata: payload.metadata
            ? {
                ...(currentTask.metadata ?? {}),
                ...payload.metadata
              }
            : currentTask.metadata
        };
        ensureTaskDetail(projectSlug, taskId, updatedTask);
        syncTaskSummary(projectSlug, updatedTask);
        return {
          ok: true,
          json: async () => updatedTask,
          text: async () => '{}'
        };
      }
      if (url.includes('/complete')) {
        const taskId = pathname.match(/\/tasks\/([^/]+)/)?.[1] ?? 'task-42';
        const currentTask = ensureTaskDetail(projectSlug, taskId);
        const updatedTask = {
          ...currentTask,
          status: 'done',
          metadata: {
            ...(currentTask.metadata ?? {}),
            lastExecutionSummary: 'Marked complete by user'
          }
        };
        ensureTaskDetail(projectSlug, taskId, updatedTask);
        syncTaskSummary(projectSlug, updatedTask);
        return {
          ok: true,
          json: async () => updatedTask,
          text: async () => '{}'
        };
      }
      if (url.includes('/apply-preview')) {
        return {
          ok: true,
          json: async () => ({
            taskId: 'task-42',
            approvalRequired: true,
            resolvedSourceRoot: '/projects/existing',
            writeProposal: {
              taskId: 'task-42',
              agent: 'claude-code',
              summary: 'Update app.js with the approved export.',
              riskLevel: 'medium',
              correlationId: 'write-corr-1'
            },
            changes: [
              {
                filePath: 'app.js',
                action: 'update',
                compactDiffSummary: 'Replace app.js from 2 lines to 2 lines.',
                currentExists: true,
                currentExcerpt: 'module.exports = \"before\";\\n',
                proposedExcerpt: 'module.exports = \"after\";\\n'
              }
            ]
          }),
          text: async () => '{}'
        };
      }
      if (url.includes('/apply')) {
        return {
          ok: true,
          json: async () => ({
            taskId: 'task-42',
            status: 'complete',
            appliedAt: '2026-03-22T01:05:00.000Z'
          }),
          text: async () => '{}'
        };
      }
      if (url.includes('/run-preview')) {
        const payload = JSON.parse(options?.body ?? '{}');
        const liveRunRequested = Boolean(payload.liveRun);
        const modelRouting = buildPreviewModelRouting(payload.modelOverride ?? null);
        const currentTask = ensureTaskDetail(projectSlug, 'task-42');
        const targetAgent = currentTask.suggestedAgent ?? currentTask.metadata?.suggestedAgent ?? 'claude';
        const targetThread = targetAgent === 'claude-code' ? 'claude-code-thread' : 'claude-thread';
        const targetModel = targetAgent === 'claude-code' ? 'claude-sonnet-4-6' : 'claude-sonnet-4-6';
        return {
          ok: true,
          json: async () => ({
            taskId: 'task-42',
            runId: 'run-preview-1',
            liveRunRequested,
            targetAgent,
            targetProfile: targetAgent === 'claude-code' ? 'claude-code' : 'claude',
            targetModel,
            modelRouting,
            targetThread,
            executionPath: liveRunRequested ? 'live_provider' : 'local_fallback_only',
            liveRunRequired: !liveRunRequested,
            liveRunAvailable: true,
            executionWarning: liveRunRequested
              ? ''
              : `This ${targetAgent === 'claude-code' ? 'Claude Code' : 'Claude'} task would use grounded local analysis only. Enable live ${targetAgent === 'claude-code' ? 'Claude Code' : 'Claude'} before sending or rerunning it.`,
            taskSummary: {
              title: 'Task 42',
              description: 'Task summary',
              objective: 'Task objective'
            },
            approvalState: { required: false, approved: false },
            sourceContext: {
              resolvedPath: '/projects/existing',
              selectedEntries: [{ name: 'README.md', type: 'file' }],
              preferences: { pinned: [], excluded: [] }
            },
            compactPromptSummary: {
              lineCount: 4,
              sourceContextSummary: '1 entries from existing',
              promptPreview: 'Task: Task 42'
            },
            sendPackage: {
              targetAgent,
              targetThread,
              selectedSourceFiles: ['README.md'],
              operatorNote: '',
              approvalComment: ''
            }
          }),
          text: async () => '{}'
        };
      }
      if (url.includes('/rerun')) {
        const payload = JSON.parse(options?.body ?? '{}');
        const currentTask = ensureTaskDetail(projectSlug, 'task-42');
        const targetAgent = currentTask.suggestedAgent ?? currentTask.metadata?.suggestedAgent ?? 'claude';
        const targetThread = targetAgent === 'claude-code' ? 'claude-code-thread' : 'claude-thread';
        const targetHistory = targetAgent === 'claude-code' ? codexHistory : chatHistory;
        const updatedTask = {
          ...currentTask,
          status: 'running',
          metadata: {
            ...(currentTask.metadata ?? {}),
            modelRouting: buildPreviewModelRouting(payload.modelOverride ?? null),
            lastExecutionSummary: `${targetAgent === 'claude-code' ? 'Claude Code' : 'Claude'} live response for: ${payload.operatorNote ?? 'Retry request'}`,
            executionMode: 'active_execution',
            filesChanged: ['README.md']
          }
        };
        ensureTaskDetail(projectSlug, 'task-42', updatedTask);
        syncTaskSummary(projectSlug, updatedTask);
        targetHistory.push({
          id: `${targetAgent}-prompt-${targetHistory.length + 1}`,
          type: 'prompt',
          text: payload.operatorNote ?? 'Retry request',
          taskId: 'task-42'
        });
        targetHistory.push({
          id: `${targetAgent}-response-${targetHistory.length + 1}`,
          type: 'response',
          text: `${targetAgent === 'claude-code' ? 'Claude Code' : 'Claude'} live response for: ${payload.operatorNote ?? 'Retry request'}`,
          taskId: 'task-42'
        });
        return {
          ok: true,
          json: async () => ({
            taskId: 'task-42',
            targetAgent,
            targetThread,
            status: 'running',
            liveRun: Boolean(payload.liveRun),
            executionResult: {
              taskId: 'task-42',
              agent: targetAgent,
              outcome: 'success',
              summary: `${targetAgent === 'claude-code' ? 'Claude Code' : 'Claude'} live response for: ${payload.operatorNote ?? 'Retry request'}`,
              actionsTaken: ['Processed retry request'],
              filesCreated: [],
              filesModified: ['README.md'],
              filesDeleted: [],
              commandsRun: ['dir /b'],
              retryRecommended: false,
              failureReason: '',
              timestamp: '2026-03-22T01:00:00.000Z',
              correlationId: 'rerun-corr-1',
              metadata: {
                executionMode: 'active_execution',
                fileWritesApplied: true
              }
            }
          }),
          text: async () => '{}'
        };
      }
      if (url.includes('/run')) {
        const payload = JSON.parse(options?.body ?? '{}');
        const currentTask = ensureTaskDetail(projectSlug, 'task-42');
        const targetAgent = currentTask.suggestedAgent ?? currentTask.metadata?.suggestedAgent ?? 'claude';
        const targetThread = targetAgent === 'claude-code' ? 'claude-code-thread' : 'claude-thread';
        const targetHistory = targetAgent === 'claude-code' ? codexHistory : chatHistory;
        const updatedTask = {
          ...currentTask,
          status: 'running',
          metadata: {
            ...(currentTask.metadata ?? {}),
            modelRouting: buildPreviewModelRouting(payload.modelOverride ?? null),
            lastExecutionSummary: `${targetAgent === 'claude-code' ? 'Claude Code' : 'Claude'} live response for: ${payload.operatorNote ?? 'Task run'}`,
            executionMode: 'active_execution',
            filesChanged: ['README.md']
          }
        };
        ensureTaskDetail(projectSlug, 'task-42', updatedTask);
        syncTaskSummary(projectSlug, updatedTask);
        targetHistory.push({
          id: `${targetAgent}-prompt-${targetHistory.length + 1}`,
          type: 'prompt',
          text: payload.operatorNote ?? 'Task run',
          taskId: 'task-42'
        });
        targetHistory.push({
          id: `${targetAgent}-response-${targetHistory.length + 1}`,
          type: 'response',
          text: `${targetAgent === 'claude-code' ? 'Claude Code' : 'Claude'} live response for: ${payload.operatorNote ?? 'Task run'}`,
          taskId: 'task-42'
        });
        return {
          ok: true,
          json: async () => ({
            taskId: 'task-42',
            targetAgent,
            targetThread,
            status: 'running',
            liveRun: Boolean(payload.liveRun),
            executionResult: {
              taskId: 'task-42',
              agent: targetAgent,
              outcome: 'success',
              summary: `${targetAgent === 'claude-code' ? 'Claude Code' : 'Claude'} live response for: ${payload.operatorNote ?? 'Task run'}`,
              actionsTaken: ['Processed task run'],
              filesCreated: [],
              filesModified: ['README.md'],
              filesDeleted: [],
              commandsRun: ['dir /b'],
              retryRecommended: false,
              failureReason: '',
              timestamp: '2026-03-22T01:00:00.000Z',
              correlationId: 'run-corr-1',
              metadata: {
                executionMode: 'active_execution',
                fileWritesApplied: true
              }
            }
          }),
          text: async () => '{}'
        };
      }
      if (url.includes('/source-overrides')) {
        const payload = JSON.parse(options?.body ?? '{}');
        return {
          ok: true,
          json: async () => ({
            id: 'task-42',
            title: 'Task 42',
            sourceOverrides: payload.sourceOverrides ?? { pinned: [], excluded: [] }
          }),
          text: async () => '{}'
        };
      }
      return { ok: true, json: async () => ({}), text: async () => '' };
    }
    if (url.includes('/tasks') && url.endsWith('/tasks')) {
      return {
        ok: true,
        json: async () => ({ tasks: tasksByProject[projectSlug] ?? [] }),
        text: async () => '[]'
      };
    }
    if (url.includes('/projects/') && url.includes('/tasks/')) {
      const taskId = pathname.match(/\/tasks\/([^/]+)/)?.[1];
      const matchedTask = taskId
        ? ensureTaskDetail(
            projectSlug,
            taskId,
            (tasksByProject[projectSlug] ?? []).find((task) => task.id === taskId) ?? {}
          )
        : null;
      if (url.includes('/run-comparison')) {
        return {
          ok: true,
          json: async () => ({
            taskId: 'task-42',
            leftRunId: 'run-1',
            rightRunId: 'run-2',
            diff: {
              sourceFiles: { added: ['README.md'], removed: [] },
              overrides: { pinned: { added: ['README.md'], removed: [] }, excluded: { added: [], removed: [] } },
              operatorNoteChanged: true,
              approvalCommentChanged: false,
              targetAgentChanged: false
            }
          }),
          text: async () => '{}'
        };
      }
      if (url.endsWith('/runs')) {
        return {
          ok: true,
          json: async () => ({
            taskId: 'task-42',
            runs: [
              { runId: 'run-2', kind: 'send', timestamp: '2026-03-22T01:00:00.000Z', outcome: 'sent', targetAgent: 'claude-code', targetThread: 'claude-code-thread', sourceFiles: ['README.md'] },
              { runId: 'run-2', kind: 'preview', timestamp: '2026-03-22T00:59:58.000Z', outcome: 'preview_generated', targetAgent: 'claude-code', targetThread: 'claude-code-thread', sourceFiles: ['README.md'] },
              { runId: 'run-1', kind: 'send', timestamp: '2026-03-22T00:50:00.000Z', outcome: 'sent', targetAgent: 'claude-code', targetThread: 'claude-code-thread', sourceFiles: ['src'] }
            ]
          }),
          text: async () => '{}'
        };
      }
      if (url.includes('/activity')) {
        return {
          ok: true,
          json: async () => ({
            entries: [
              { type: 'task.run.preview_generated', timestamp: '2026-03-22T00:59:58.000Z', message: 'Preview generated for codex', correlationId: 'run-2' },
              { type: 'task.run.send_confirmed', timestamp: '2026-03-22T01:00:00.000Z', message: 'Final send confirmed for codex', correlationId: 'corr-2' }
            ]
          }),
          text: async () => '{}'
        };
      }
      return {
        ok: true,
        json: async () => matchedTask ?? buildTaskDetail(),
        text: async () => '{}'
      };
    }
    if (url.includes('/agents/codex/prompt') && options?.method === 'POST') {
      const payload = JSON.parse(options?.body ?? '{}');
      codexHistory.push({
        id: `codex-prompt-${codexHistory.length + 1}`,
        type: 'prompt',
        text: payload.prompt ?? ''
      });
      codexHistory.push({
        id: `codex-response-${codexHistory.length + 1}`,
        type: 'response',
        text: `Approved GPT summary: Planning next tasks for Codex summarizing build.`
      });
      return {
        ok: true,
        json: async () => ({
          response: {
            text: 'Approved GPT summary: Planning next tasks for Codex summarizing build.',
            summary: 'Codex received reviewed GPT handoff.'
          }
        }),
        text: async () => '{}'
      };
    }
    if (url.includes('/agents/chatgpt/prompt') && options?.method === 'POST') {
      const payload = JSON.parse(options?.body ?? '{}');
      chatHistory.push({
        id: `chat-prompt-${chatHistory.length + 1}`,
        type: 'prompt',
        text: payload.prompt ?? ''
      });
      chatHistory.push({
        id: `chat-response-${chatHistory.length + 1}`,
        type: 'response',
        text: `GPT live response for: ${payload.prompt ?? 'Prompt'}`
      });
      return {
        ok: true,
        json: async () => ({
          response: {
            text: `GPT live response for: ${payload.prompt ?? 'Prompt'}`,
            summary: 'GPT received live prompt.'
          }
        }),
        text: async () => '{}'
      };
    }
    return { ok: true, json: async () => ({}), text: async () => '' };
  });
  return handler;
};

const getSidebarNav = () => within(screen.getByRole('navigation', { name: /Main navigation/i }));

const clickSidebarNav = (label) => {
  fireEvent.click(getSidebarNav().getByRole('button', { name: new RegExp(label, 'i') }));
};

/**
 * Navigate to the Tasks view and click the Terminal tab.
 * Tasks view auto-selects the first task (initialTasks[0]) so the terminal
 * tab is immediately available after navigation.
 */
const navigateToTerminalTab = async () => {
  clickSidebarNav('Tasks');
  await screen.findByText(/Task workbench/i);
  // Expand advanced details to reveal the Terminal tab
  fireEvent.click(screen.getByTestId('task-advanced-details-toggle'));
  // Click the Terminal tab
  fireEvent.click(screen.getByRole('button', { name: /^Terminal$/i }));
};

describe('App shell', () => {
  beforeEach(() => {
    global.fetch = createFetchMock();
    window.localStorage.clear();
    Object.defineProperty(global.navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn().mockResolvedValue()
      }
    });
    global.WebSocket = class {
      constructor() {
        setTimeout(() => this.onopen?.(), 0);
      }
      addEventListener() {}
      close() {}
    };
  });

  it('renders the operator shell with status bar, task header, and operator controls', async () => {
    render(<App />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    // Home now shows a clean dashboard with KPI cards and system status
    expect(screen.getByText(/Active Tasks/i)).toBeInTheDocument();
    expect(screen.getByText(/Pending Approvals/i)).toBeInTheDocument();
    expect(screen.getByText(/Backend/i)).toBeInTheDocument();
    expect(screen.getByText(/Claude path/i)).toBeInTheDocument();
    expect(screen.getByText(/Claude Code path/i)).toBeInTheDocument();
    // Operator controls are in the Terminal tab of the Task workbench
    await navigateToTerminalTab();
    expect(screen.getByRole('button', { name: /^Send$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Attach/i })).toBeInTheDocument();
  });

  it('shows a scrollable terminal message feed with per-message copy actions', async () => {
    render(<App />);
    await navigateToTerminalTab();
    // Terminal pane shows all message entries with copy buttons
    const copyButtons = screen.getAllByRole('button', { name: /Copy/i });
    expect(copyButtons.length).toBeGreaterThan(0);
    expect(screen.getByText(/Proposal drafted: connect project docs\./i)).toBeInTheDocument();
    expect(screen.getByText(/Planning next tasks for Claude Code summarizing build\./i)).toBeInTheDocument();

    fireEvent.click(copyButtons[0]);
    await waitFor(() => {
      expect(global.navigator.clipboard.writeText).toHaveBeenCalledWith(expect.any(String));
    });
  });

  it('lets each terminal clear its visible chat history', async () => {
    render(<App />);
    await navigateToTerminalTab();

    expect(screen.getByText(/Proposal drafted: connect project docs\./i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Clear$/i }));

    await waitFor(() => {
      expect(screen.queryByText(/Proposal drafted: connect project docs\./i)).toBeNull();
    });
    expect(screen.getByText(/No messages yet\./i)).toBeInTheDocument();
  });

  it('dispatches alert actions from the alerts view', async () => {
    const fetchMock = createFetchMock();
    global.fetch = fetchMock;

    render(<App />);
    clickSidebarNav('Alerts');
    const retryButton = await screen.findByRole('button', { name: /retry/i });
    fireEvent.click(retryButton);

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([url, options]) =>
          url.includes('/alerts/alert-1/retry') && options?.method === 'POST'
        )
      ).toBe(true);
    });
  });

  it('switches the active terminal and highlights only the selected panel', async () => {
    render(<App />);
    await navigateToTerminalTab();
    // Claude tab is active by default; toggle buttons visible
    const claudeBtn = screen.getByRole('button', { name: /^Claude$/i });
    const ccBtn = screen.getByRole('button', { name: /^Claude Code$/i });
    expect(claudeBtn.className).toContain('bg-slate-800');

    fireEvent.click(ccBtn);

    expect(ccBtn.className).toContain('bg-slate-800');
    expect(screen.getByPlaceholderText(/Message Claude Code terminal/i)).toBeInTheDocument();
  });

  it('renders operator controls under the selected terminal only', async () => {
    render(<App />);
    await navigateToTerminalTab();
    const sharedInput = screen.getByPlaceholderText(/Message Claude terminal/i);
    fireEvent.change(sharedInput, { target: { value: 'Feedback loop' } });
    fireEvent.click(screen.getByRole('button', { name: /^Send$/i }));

    await waitFor(() => {
      expect(screen.getAllByText('Feedback loop').length).toBeGreaterThan(0);
    });
  });

  it('reviewing GPT stages a Codex handoff and approve sends it without extra input', async () => {
    const fetchMock = createFetchMock();
    global.fetch = fetchMock;

    render(<App />);
    await navigateToTerminalTab();
    const approveButton = screen.getByRole('button', { name: /^Approve$/i });
    expect(approveButton).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: /^Review$/i }));
    expect(approveButton).toBeEnabled();

    fireEvent.click(approveButton);

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([url, options]) => {
          if (!url.includes('/agents/claude-code/prompt') || options?.method !== 'POST') {
            return false;
          }
          const payload = JSON.parse(options.body ?? '{}');
          return /Approved Claude summary:/i.test(payload.prompt ?? '');
        })
      ).toBe(true);
    });
  });

  it('stores the staged GPT plan locally so Codex can reference it later', async () => {
    const fetchMock = createFetchMock();
    global.fetch = fetchMock;

    render(<App />);
    await navigateToTerminalTab();

    fireEvent.click(screen.getByRole('button', { name: /^Review$/i }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([url, options]) => {
          if (!url.includes('/projects/default/tasks/task-42/edit') || options?.method !== 'POST') {
            return false;
          }
          const payload = JSON.parse(options.body ?? '{}');
          return Boolean(
            payload.metadata?.currentPlanSummary &&
              payload.metadata?.currentPlanDirective &&
              payload.metadata?.currentPlanUpdatedAt
          );
        })
      ).toBe(true);
    });
  });

  it('shows the current task model route and sends one-off task model overrides through the task run path', async () => {
    const fetchMock = createFetchMock();
    global.fetch = fetchMock;

    render(<App />);
    await navigateToTerminalTab();
    fireEvent.change(screen.getByLabelText(/One-off task model override/i), {
      target: { value: '__custom__' }
    });
    fireEvent.change(screen.getByLabelText(/Custom task model override/i), {
      target: { value: 'claude-sonnet-4-6' }
    });
    fireEvent.change(screen.getByLabelText(/Task model override reason/i), {
      target: { value: 'High-risk operator override' }
    });
    fireEvent.change(screen.getByPlaceholderText(/Message Claude terminal/i), {
      target: { value: 'Run the selected task with the override.' }
    });
    fireEvent.click(screen.getByRole('button', { name: /^Send$/i }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([url, options]) => isTaskRunRoute(url) && options?.method === 'POST')
      ).toBe(true);
    });

    const runCall = fetchMock.mock.calls.find(([url, options]) => isTaskRunRoute(url) && options?.method === 'POST');
    const runBody = JSON.parse(runCall[1].body);
    expect(runBody.modelOverride).toEqual({
      model: 'claude-sonnet-4-6',
      reason: 'High-risk operator override'
    });

    // Model routing results are surfaced in the Home dashboard system status
    clickSidebarNav('Home');
    await screen.findByText('Operator override');
    expect(screen.getAllByText('claude-sonnet-4-6').length).toBeGreaterThan(0);
  });

  it('flags the task for operator interjection when an agent response asks for clarification', async () => {
    const baseMock = createFetchMock();
    const fetchMock = vi.fn(async (url, options = {}) => {
      if (/\/tasks\/task-42\/rerun$/.test(url) && options?.method === 'POST') {
        return {
          ok: true,
          json: async () => ({
            taskId: 'task-42',
            targetAgent: 'claude',
            targetThread: 'claude-thread',
            status: 'failed',
            liveRun: true,
            executionResult: {
              taskId: 'task-42',
              agent: 'claude',
              outcome: 'failed',
              summary: 'Operator input required: please confirm which directory should be treated as source of truth.',
              actionsTaken: ['Requested clarification'],
              filesCreated: [],
              filesModified: [],
              filesDeleted: [],
              commandsRun: [],
              retryRecommended: false,
              failureReason: 'Operator input required: please confirm which directory should be treated as source of truth.',
              timestamp: '2026-03-22T01:00:00.000Z',
              correlationId: 'rerun-corr-interject',
              metadata: {
                executionMode: 'active_execution',
                fileWritesApplied: false
              }
            }
          }),
          text: async () => '{}'
        };
      }
      return baseMock(url, options);
    });
    global.fetch = fetchMock;

    render(<App />);
    await navigateToTerminalTab();
    fireEvent.click(screen.getByRole('button', { name: /^Retry$/i }));

    await screen.findByText(/Operator input flagged/i);
  });

  it('surfaces advisory drift clearly in the operator shell and task workbench', async () => {
    global.fetch = createFetchMock({
      tasksByProject: {
        default: [
          {
            id: 'task-advisory',
            title: 'Advisory-only Codex result',
            status: 'failed',
            agent: 'claude-code',
            suggestedAgent: 'claude-code',
            metadata: {
              suggestedAgent: 'claude-code',
              riskLevel: 'medium',
              executionClassification: 'advisory_drift',
              executionMode: 'analysis_only',
              operatorActionRequired: true,
              operatorInterjectionReason: 'Need a corrected executable Codex directive before rerun.',
              lastExecutionFailureReason:
                'Codex returned analysis-only guidance without file changes, commands, or a write proposal.',
              lastExecutionSummary:
                'Codex returned analysis-only guidance without file changes, commands, or a write proposal.'
            }
          }
        ]
      },
      taskDetailsByProject: {
        default: {
          'task-advisory': buildTaskDetail({
            id: 'task-advisory',
            title: 'Advisory-only Codex result',
            status: 'failed',
            agent: 'claude-code',
            suggestedAgent: 'claude-code',
            metadata: {
              suggestedAgent: 'claude-code',
              riskLevel: 'medium',
              executionClassification: 'advisory_drift',
              executionMode: 'analysis_only',
              operatorActionRequired: true,
              operatorInterjectionReason: 'Need a corrected executable Codex directive before rerun.',
              lastExecutionFailureReason:
                'Codex returned analysis-only guidance without file changes, commands, or a write proposal.',
              lastExecutionSummary:
                'Codex returned analysis-only guidance without file changes, commands, or a write proposal.'
            }
          })
        }
      }
    });

    render(<App />);

    clickSidebarNav('Tasks');
    await screen.findByRole('button', { name: /More details/i });
    fireEvent.click(screen.getByRole('button', { name: /More details/i }));
    await screen.findByText(/Codex handoff outcome/i);
    expect(screen.getAllByText(/Advisory drift/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/Implementation not recorded/i)).toBeInTheDocument();
    expect(screen.getAllByText(/Operator action required/i).length).toBeGreaterThan(0);
  });

  it('prefers concrete write failure reasons over generic no-change messaging in the task summary', async () => {
    global.fetch = createFetchMock({
      tasksByProject: {
        default: [
          buildCodexTaskSummary({
            status: 'failed',
            isReady: true,
            isApproved: true,
            metadata: {
              writeFailureReason: 'Sandbox blocked writes inside the workspace.',
              noFileChangeReason: 'Codex completed without creating, modifying, or deleting files in the configured workspace.'
            }
          })
        ]
      },
      taskDetailsByProject: {
        default: {
          'task-42': buildCodexTaskDetail({
            status: 'failed',
            isReady: true,
            isApproved: true,
            metadata: {
              writeFailureReason: 'Sandbox blocked writes inside the workspace.',
              noFileChangeReason: 'Codex completed without creating, modifying, or deleting files in the configured workspace.'
            },
            runSnapshots: [
              {
                runId: 'run-write-failure',
                kind: 'provider_response',
                timestamp: '2026-03-25T05:00:00.000Z',
                outcome: 'failed',
                filesCreated: [],
                filesModified: [],
                filesDeleted: [],
                writeFailureReason: 'Sandbox blocked writes inside the workspace.'
              }
            ]
          })
        }
      }
    });

    render(<App />);
    clickSidebarNav('Tasks');
    await screen.findByText(/Task workbench/i);
    fireEvent.click(screen.getAllByText(/^Task 42$/i)[0]);

    expect(screen.getAllByText(/Execution issue/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/Sandbox blocked writes inside the workspace\./i)).toBeInTheDocument();
    expect(
      screen.queryByText(/Codex completed without creating, modifying, or deleting files in the configured workspace\./i)
    ).toBeNull();
  });

  it('shows workspace write blockers ahead of stale credential messaging in the task alert', async () => {
    global.fetch = createFetchMock({
      tasksByProject: {
        default: [
          buildCodexTaskSummary({
            status: 'failed',
            isReady: true,
            isApproved: true,
            metadata: {
              executionClassification: 'permission_failure',
              executionFailureClassification: 'workspace_write_blocked',
              writeFailureReason:
                'Local Codex executor launched Codex in a read-only sandbox instead of workspace-write.'
            }
          })
        ]
      },
      taskDetailsByProject: {
        default: {
          'task-42': buildCodexTaskDetail({
            status: 'failed',
            isReady: true,
            isApproved: true,
            metadata: {
              executionClassification: 'permission_failure',
              executionFailureClassification: 'workspace_write_blocked',
              writeFailureReason:
                'Local Codex executor launched Codex in a read-only sandbox instead of workspace-write.'
            }
          })
        }
      }
    });

    render(<App />);
    clickSidebarNav('Home');
    expect((await screen.findAllByText(/Workspace write blocked/i)).length).toBeGreaterThan(0);
    expect(screen.getByText(/Local Codex executor launched Codex in a read-only sandbox instead of workspace-write\./i)).toBeInTheDocument();
    expect(screen.queryByText(/Codex credential cannot access required models/i)).toBeNull();
  });

  it('shows workspace trust blockers ahead of stale credential messaging in the task alert', async () => {
    global.fetch = createFetchMock({
      tasksByProject: {
        default: [
          buildCodexTaskSummary({
            status: 'failed',
            isReady: true,
            isApproved: true,
            metadata: {
              executionClassification: 'permission_failure',
              executionFailureClassification: 'workspace_not_trusted',
              writeFailureReason:
                'Local Codex executor could not run because the workspace is not trusted by the local Codex runtime.'
            }
          })
        ]
      },
      taskDetailsByProject: {
        default: {
          'task-42': buildCodexTaskDetail({
            status: 'failed',
            isReady: true,
            isApproved: true,
            metadata: {
              executionClassification: 'permission_failure',
              executionFailureClassification: 'workspace_not_trusted',
              writeFailureReason:
                'Local Codex executor could not run because the workspace is not trusted by the local Codex runtime.'
            }
          })
        }
      }
    });

    render(<App />);
    clickSidebarNav('Home');
    expect((await screen.findAllByText(/Workspace trust blocked/i)).length).toBeGreaterThan(0);
    expect(
      screen.getByText(/Local Codex executor could not run because the workspace is not trusted by the local Codex runtime\./i)
    ).toBeInTheDocument();
    expect(screen.queryByText(/Codex credential cannot access required models/i)).toBeNull();
  });

  it('shows categorized changed-file details when execution metadata includes file changes', async () => {
    const baseMock = createFetchMock({
      tasksByProject: {
        default: [
          buildCodexTaskSummary({
            status: 'done',
            isReady: true,
            isApproved: true,
            metadata: {
              filesChanged: ['src/new.ts', 'README.md', 'old.txt']
            }
          })
        ]
      },
      taskDetailsByProject: {
        default: {
          'task-42': buildCodexTaskDetail({
            status: 'done',
            isReady: true,
            isApproved: true,
            metadata: {
              filesChanged: ['src/new.ts', 'README.md', 'old.txt']
            },
            runSnapshots: [
              {
                runId: 'run-write-success',
                kind: 'provider_response',
                timestamp: '2026-03-25T05:10:00.000Z',
                outcome: 'success',
                filesCreated: ['src/new.ts'],
                filesModified: ['README.md'],
                filesDeleted: ['old.txt']
              }
            ]
          })
        }
      }
    });
    global.fetch = vi.fn(async (url, options = {}) => {
      if (url.endsWith('/tasks/task-42/runs')) {
        return {
          ok: true,
          json: async () => ({
            taskId: 'task-42',
            runs: [
              {
                runId: 'run-write-success',
                kind: 'provider_response',
                timestamp: '2026-03-25T05:10:00.000Z',
                outcome: 'success',
                filesCreated: ['src/new.ts'],
                filesModified: ['README.md'],
                filesDeleted: ['old.txt']
              }
            ]
          }),
          text: async () => '{}'
        };
      }
      return baseMock(url, options);
    });

    render(<App />);
    clickSidebarNav('Tasks');
    await screen.findByText(/Task workbench/i);
    fireEvent.click(screen.getAllByText(/^Task 42$/i)[0]);

    expect(screen.getAllByText(/Changed files/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/Created: src\/new\.ts/i)).toBeInTheDocument();
    expect(screen.getByText(/Modified: README\.md/i)).toBeInTheDocument();
    expect(screen.getByText(/Deleted: old\.txt/i)).toBeInTheDocument();
  });

  it('labels run attempts clearly across the latest task summary, activity, and history views', async () => {
    const baseMock = createFetchMock({
      tasksByProject: {
        default: [
          buildCodexTaskSummary({
            status: 'failed',
            isReady: true,
            isApproved: true
          })
        ]
      },
      taskDetailsByProject: {
        default: {
          'task-42': buildCodexTaskDetail({
            status: 'failed',
            isReady: true,
            isApproved: true,
            history: [
              {
                status: 'ready',
                actor: 'human',
                note: 'Execution resumed',
                timestamp: '2026-03-25T05:04:30.000Z'
              }
            ]
          })
        }
      }
    });

    global.fetch = vi.fn(async (url, options = {}) => {
      if (url.endsWith('/tasks/task-42/runs')) {
        return {
          ok: true,
          json: async () => ({
            taskId: 'task-42',
            runs: [
              {
                runId: 'run-3',
                kind: 'provider_response',
                timestamp: '2026-03-25T05:12:00.000Z',
                outcome: 'failed',
                targetAgent: 'claude-code',
                targetThread: 'claude-code-thread',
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
                targetAgent: 'claude-code',
                targetThread: 'claude-code-thread',
                approvalDetails: {
                  requestType: 'rerun'
                }
              },
              {
                runId: 'run-2',
                kind: 'provider_response',
                timestamp: '2026-03-25T05:06:00.000Z',
                outcome: 'completed',
                targetAgent: 'claude-code',
                targetThread: 'claude-code-thread',
                noFileChangeReason:
                  'Codex completed without creating, modifying, or deleting files in the configured workspace.'
              },
              {
                runId: 'run-2',
                kind: 'send',
                timestamp: '2026-03-25T05:05:00.000Z',
                outcome: 'live_sent',
                targetAgent: 'claude-code',
                targetThread: 'claude-code-thread'
              },
              {
                runId: 'run-1',
                kind: 'provider_response',
                timestamp: '2026-03-25T05:02:00.000Z',
                outcome: 'success',
                targetAgent: 'claude-code',
                targetThread: 'claude-code-thread',
                filesCreated: ['src/new.ts'],
                filesModified: ['README.md']
              },
              {
                runId: 'run-1',
                kind: 'send',
                timestamp: '2026-03-25T05:00:00.000Z',
                outcome: 'live_sent',
                targetAgent: 'claude-code',
                targetThread: 'claude-code-thread'
              }
            ]
          }),
          text: async () => '{}'
        };
      }
      if (url.endsWith('/tasks/task-42/activity')) {
        return {
          ok: true,
          json: async () => ({
            taskId: 'task-42',
            entries: [
              {
                type: 'task.status',
                timestamp: '2026-03-25T05:04:30.000Z',
                message: 'Execution resumed',
                outcome: 'resumed',
                metadata: {}
              },
              {
                type: 'task.run.provider_response',
                timestamp: '2026-03-25T05:12:00.000Z',
                message: 'Provider response received for codex',
                correlationId: 'corr-run-3',
                metadata: {
                  runId: 'run-3',
                  writeFailureReason: 'Wrong workspace root'
                }
              }
            ]
          }),
          text: async () => '{}'
        };
      }
      return baseMock(url, options);
    });

    render(<App />);
    clickSidebarNav('Tasks');
    await screen.findByText(/Task workbench/i);
    fireEvent.click(screen.getAllByText(/^Task 42$/i)[0]);

    expect(screen.getByText(/Attempt 3/i)).toBeInTheDocument();
    expect(screen.getByText(/^Retry$/i)).toBeInTheDocument();
    expect(screen.getAllByText(/^failed$/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/Mode active execution/i)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('task-advanced-details-toggle'));
    fireEvent.click(screen.getByRole('button', { name: /Activity/i }));
    expect((await screen.findAllByText(/Attempt 3/i)).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/^Retry$/i).length).toBeGreaterThan(0);
  });

  it('filters tasks by status, approval state, changed files, execution issue, and search text', async () => {
    global.fetch = createFetchMock({
      tasksByProject: {
        default: [
          buildCodexTaskSummary({
            id: 'task-ready',
            title: 'Ready docs task',
            status: 'ready',
            isReady: true,
            isApproved: false,
            objective: 'Document the shared workspace flow'
          }),
          buildCodexTaskSummary({
            id: 'task-failed',
            title: 'Failed workspace task',
            status: 'failed',
            isReady: true,
            isApproved: true,
            metadata: {
              writeFailureReason: 'Wrong workspace root'
            }
          }),
          buildCodexTaskSummary({
            id: 'task-done',
            title: 'Changed files task',
            status: 'done',
            isReady: true,
            isApproved: true,
            metadata: {
              filesChanged: ['README.md'],
              notes: 'Tracks the latest readme edit'
            }
          })
        ]
      }
    });

    render(<App />);
    clickSidebarNav('Tasks');
    await screen.findByText(/Task workbench/i);

    fireEvent.click(screen.getByRole('button', { name: /^Task filters$/i }));
    fireEvent.change(screen.getByLabelText(/Task status filter/i), { target: { value: 'failed' } });
    expect(screen.getByRole('button', { name: /Failed workspace task/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Ready docs task/i })).toBeNull();

    fireEvent.click(screen.getByLabelText(/Clear task filters/i));
    fireEvent.click(screen.getByLabelText(/Has execution issue/i));
    expect(screen.getByRole('button', { name: /Failed workspace task/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Changed files task/i })).toBeNull();

    fireEvent.click(screen.getByLabelText(/Clear task filters/i));
    fireEvent.click(screen.getByLabelText(/Has changed files/i));
    expect(screen.getByRole('button', { name: /Changed files task/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Failed workspace task/i })).toBeNull();

    fireEvent.click(screen.getByLabelText(/Clear task filters/i));
    fireEvent.change(screen.getByLabelText(/Task approved filter/i), { target: { value: 'no' } });
    expect(screen.getByRole('button', { name: /Ready docs task/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Changed files task/i })).toBeNull();

    fireEvent.click(screen.getByLabelText(/Clear task filters/i));
    fireEvent.change(screen.getByLabelText(/Task search/i), { target: { value: 'readme edit' } });
    expect(screen.getByRole('button', { name: /Changed files task/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Ready docs task/i })).toBeNull();
  });

  it('renders compact run history filters and lets the operator clear them', async () => {
    const baseMock = createFetchMock({
      tasksByProject: {
        default: [
          buildCodexTaskSummary({
            status: 'failed',
            isReady: true,
            isApproved: true
          })
        ]
      },
      taskDetailsByProject: {
        default: {
          'task-42': buildCodexTaskDetail({
            status: 'failed',
            isReady: true,
            isApproved: true
          })
        }
      }
    });

    global.fetch = vi.fn(async (url, options = {}) => {
      if (url.endsWith('/tasks/task-42/runs')) {
        return {
          ok: true,
          json: async () => ({
            taskId: 'task-42',
            runs: [
              {
                runId: 'run-retry',
                kind: 'provider_response',
                timestamp: '2026-03-25T05:12:00.000Z',
                outcome: 'failed',
                attemptType: 'retry',
                parentRunId: 'run-initial',
                targetAgent: 'claude-code',
                targetThread: 'claude-code-thread',
                writeFailureReason: 'Sandbox blocked writes'
              },
              {
                runId: 'run-retry',
                kind: 'preview',
                timestamp: '2026-03-25T05:10:00.000Z',
                outcome: 'preview_generated',
                attemptType: 'retry',
                parentRunId: 'run-initial',
                targetAgent: 'claude-code',
                targetThread: 'claude-code-thread'
              },
              {
                runId: 'run-initial',
                kind: 'provider_response',
                timestamp: '2026-03-25T05:02:00.000Z',
                outcome: 'success',
                attemptType: 'initial',
                parentRunId: null,
                targetAgent: 'claude-code',
                targetThread: 'claude-code-thread',
                filesCreated: ['src/new.ts']
              }
            ]
          }),
          text: async () => '{}'
        };
      }
      return baseMock(url, options);
    });

    render(<App />);
    clickSidebarNav('Tasks');
    await screen.findByText(/Task workbench/i);
    fireEvent.click(screen.getAllByText(/^Task 42$/i)[0]);
    fireEvent.click(screen.getByTestId('task-advanced-details-toggle'));
    fireEvent.click(screen.getByRole('button', { name: /History \/ Comparison/i }));
    await screen.findByText(/Run history and comparison/i);

    const runSearch = screen.getByLabelText(/Run search/i);
    const attemptTypeFilter = screen.getByLabelText(/Run attempt type filter/i);
    const changeStateFilter = screen.getByLabelText(/Run change-state filter/i);
    const writeFailureOnly = screen.getByLabelText(/Write failure only/i);

    fireEvent.change(runSearch, { target: { value: 'src/new.ts' } });
    fireEvent.change(attemptTypeFilter, { target: { value: 'retry' } });
    fireEvent.change(changeStateFilter, { target: { value: 'changed' } });
    fireEvent.click(writeFailureOnly);

    expect(runSearch).toHaveValue('src/new.ts');
    expect(attemptTypeFilter).toHaveValue('retry');
    expect(changeStateFilter).toHaveValue('changed');
    expect(writeFailureOnly).toBeChecked();

    fireEvent.click(screen.getByLabelText(/Clear run filters/i));

    expect(runSearch).toHaveValue('');
    expect(attemptTypeFilter).toHaveValue('');
    expect(changeStateFilter).toHaveValue('');
    expect(writeFailureOnly).not.toBeChecked();
  });

  it('shows execution write summary in the review queue cards', async () => {
    global.fetch = createFetchMock({
      approvals: [
        {
          id: 'approval:task-42:run',
          taskId: 'task-42',
          taskTitle: 'Task 42',
          agent: 'claude-code',
          requestType: 'run',
          riskLevel: 'high',
          reason: 'Review this blocked run',
          targetThread: 'claude-code-thread',
          selectedSourceFiles: ['README.md'],
          sourceOverrides: { pinned: ['README.md'], excluded: [] },
          writeFailureReason: 'Wrong workspace root',
          approvalDetails: {
            taskId: 'task-42',
            riskLevel: 'high',
            reason: 'Review this blocked run',
            targetAgent: 'claude-code',
            targetThread: 'claude-code-thread',
            selectedSourceFiles: ['README.md'],
            sourceOverrides: { pinned: ['README.md'], excluded: [] },
            writeFailureReason: 'Wrong workspace root'
          }
        }
      ]
    });

    render(<App />);
    clickSidebarNav('Approvals');
    await screen.findByText(/Review queue/i);

    expect(screen.getByText(/Execution issue: Wrong workspace root/i)).toBeInTheDocument();
  });

  it('shows execution write summary in task activity and run history surfaces', async () => {
    const baseMock = createFetchMock({
      tasksByProject: {
        default: [buildCodexTaskSummary({ status: 'done', isReady: true, isApproved: true })]
      },
      taskDetailsByProject: {
        default: {
          'task-42': buildCodexTaskDetail({
            status: 'done',
            isReady: true,
            isApproved: true,
            metadata: {
              noFileChangeReason: 'Codex completed without creating, modifying, or deleting files in the configured workspace.'
            }
          })
        }
      }
    });
    global.fetch = vi.fn(async (url, options = {}) => {
      if (url.endsWith('/tasks/task-42/runs')) {
        return {
          ok: true,
          json: async () => ({
            taskId: 'task-42',
            runs: [
              {
                runId: 'run-no-change',
                kind: 'provider_response',
                timestamp: '2026-03-25T05:30:00.000Z',
                outcome: 'success',
                filesCreated: [],
                filesModified: [],
                filesDeleted: [],
                noFileChangeReason:
                  'Codex completed without creating, modifying, or deleting files in the configured workspace.'
              }
            ]
          }),
          text: async () => '{}'
        };
      }
      if (url.endsWith('/tasks/task-42/activity')) {
        return {
          ok: true,
          json: async () => ({
            taskId: 'task-42',
            entries: [
              {
                type: 'task.run.provider_response',
                timestamp: '2026-03-25T05:30:00.000Z',
                message: 'Provider response received for codex',
                correlationId: 'corr-no-change',
                metadata: {
                  noFileChangeReason:
                    'Codex completed without creating, modifying, or deleting files in the configured workspace.'
                }
              }
            ]
          }),
          text: async () => '{}'
        };
      }
      return baseMock(url, options);
    });

    render(<App />);
    clickSidebarNav('Tasks');
    await screen.findByText(/Task workbench/i);
    fireEvent.click(screen.getAllByText(/^Task 42$/i)[0]);
    fireEvent.click(screen.getByTestId('task-advanced-details-toggle'));

    fireEvent.click(screen.getByRole('button', { name: /Activity/i }));
    expect((await screen.findAllByText(/No file changes detected/i)).length).toBeGreaterThan(0);
    expect(
      screen.getAllByText(
        /Codex completed without creating, modifying, or deleting files in the configured workspace\./i
      ).length
    ).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: /History \/ Comparison/i }));
    await screen.findByText(/Run history and comparison/i);
    expect(screen.getAllByText(/No file changes detected/i).length).toBeGreaterThan(0);
    expect(
      screen.getAllByText(
        /Codex completed without creating, modifying, or deleting files in the configured workspace\./i
      ).length
    ).toBeGreaterThan(0);
  });

  it('reject / retry sends a retry note back to the selected terminal only', async () => {
    render(<App />);
    await navigateToTerminalTab();
    // Switch to Claude Code terminal
    fireEvent.click(screen.getByRole('button', { name: /^Claude Code$/i }));
    fireEvent.change(screen.getByPlaceholderText(/Message Claude Code terminal/i), {
      target: { value: 'Local note' }
    });
    fireEvent.click(screen.getByRole('button', { name: /^Retry$/i }));

    await waitFor(() => {
      expect(
        screen.getAllByText((content) => content.includes('Retry the last response')).length
      ).toBeGreaterThan(0);
    });
    expect(screen.getAllByText((content) => content.includes('Local note')).length).toBeGreaterThan(0);

    // Switch back to Claude terminal and verify note is not there
    fireEvent.click(screen.getByRole('button', { name: /^Claude$/i }));
    expect(screen.queryByText(/Local note/i)).toBeNull();
  });

  it('send can deliver uploaded files to the selected terminal without text', async () => {
    render(<App />);
    await navigateToTerminalTab();
    const uploadInput = screen.getByLabelText(/Upload file/i);
    const file = new File(['hello'], 'notes.txt', { type: 'text/plain' });

    fireEvent.change(uploadInput, { target: { files: [file] } });
    fireEvent.click(screen.getByRole('button', { name: /^Send$/i }));

    await waitFor(() => {
      expect(
        screen.getAllByText((content) => content.includes('File: notes.txt')).length
      ).toBeGreaterThan(0);
    });
  });

  it('displays project source directory controls in Settings and posts the path', async () => {
    const fetchMock = createFetchMock();
    global.fetch = fetchMock;
    render(<App />);

    clickSidebarNav('Settings');
    await screen.findByText(/Project source directory/i);
    expect(screen.getByText('Current path: /projects/existing')).toBeInTheDocument();

    const dirInput = screen.getByPlaceholderText(/Enter the project source directory/i);
    fireEvent.change(dirInput, { target: { value: '/projects/new-source' } });
    fireEvent.click(screen.getByRole('button', { name: /Save source directory/i }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([url, options]) => url.includes('/memory') && options?.method === 'POST'
        )
      ).toBe(true);
    });
    const memoryCall = fetchMock.mock.calls.find(
      ([url, options]) => url.includes('/memory') && options?.method === 'POST'
    );
    const options = memoryCall?.[1];
    expect(JSON.parse(options.body)).toEqual({ sourceDirectory: '/projects/new-source' });
  });

  it('shows advanced execution tools as a collapsed secondary settings surface and still calls preview/send endpoints', async () => {
    const fetchMock = createFetchMock();
    global.fetch = fetchMock;
    render(<App />);

    clickSidebarNav('Settings');
    await screen.findByRole('heading', { name: /Advanced execution tools/i });
    const liveToolsSection = screen.getByRole('heading', { name: /Advanced execution tools/i }).closest('section');
    expect(within(liveToolsSection).getByText(/^secondary$/i)).toBeInTheDocument();
    fireEvent.click(within(liveToolsSection).getByRole('button', { name: /^Expand$/i }));

    fireEvent.change(screen.getByLabelText(/Selected source entries/i), {
      target: { value: 'README.md' }
    });

    fireEvent.click(screen.getByRole('button', { name: /Preview send/i }));
    await screen.findByText(/Send preview/i);
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([url, options]) => url.includes('/live-trials/preview') && options?.method === 'POST')
      ).toBe(true);
    });

    fireEvent.click(screen.getByRole('button', { name: /Run send/i }));
    await screen.findByText(/Execution result/i);
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([url, options]) => url.includes('/live-trials/execute') && options?.method === 'POST')
      ).toBe(true);
    });
  });

  it('persists model routing policy through settings', async () => {
    const fetchMock = createFetchMock({
      memoryByProject: {
        default: {
          projectName: 'Default workspace',
          projectRoot: '/projects/default-root',
          sourceDirectory: '/projects/existing',
          extraSourceDirectories: [],
          extraSourceFiles: [],
          sourcePreferences: { pinned: [], excluded: [] },
          metadata: {
            modelRouting: {
              cheapModel: 'gpt-5.4-mini',
              plannerDefaultModel: 'gpt-5.4-mini',
              codexDefaultModel: 'gpt-5.4-mini',
              escalationModel: 'claude-sonnet-4-6',
              escalationCap: 1
            }
          }
        }
      }
    });
    global.fetch = fetchMock;

    render(<App />);
    clickSidebarNav('Settings');
    await screen.findByRole('heading', { name: /Model routing policy/i });

    const routingSection = screen.getByRole('heading', { name: /Model routing policy/i }).closest('section');
    fireEvent.click(within(routingSection).getByRole('button', { name: /^Expand$/i }));
    fireEvent.change(screen.getByLabelText(/Claude Code executor model/i), {
      target: { value: 'gpt-5.4-mini-custom' }
    });
    fireEvent.click(screen.getByRole('button', { name: /Save model routing/i }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([url, options]) =>
            url.includes('/memory') &&
            options?.method === 'POST' &&
            JSON.parse(options.body).metadata?.modelRouting?.codexDefaultModel === 'gpt-5.4-mini-custom'
        )
      ).toBe(true);
    });
  });

  it('renders source directory inventory and handles missing directory messages', async () => {
    const fetchMock = vi.fn(async (url, options = {}) => {
      if (url.includes('/status')) {
        return { ok: true, json: async () => alertStatus, text: async () => JSON.stringify(alertStatus) };
      }
      if (url.includes('/timeline')) {
        return { ok: true, json: async () => ({ entries: [] }), text: async () => '{}' };
      }
      if (url.includes('/source-directory/inventory')) {
        return {
          ok: true,
          json: async () => ({
            sourceDirectory: '/projects/existing',
            resolvedPath: '/projects/existing',
            inventory: [{ name: 'src', type: 'directory' }],
            message: ''
          }),
          text: async () => '{}'
        };
      }
      if (url.includes('/memory') && options?.method === 'POST') {
        return { ok: true, json: async () => ({}), text: async () => '{}' };
      }
      return { ok: true, json: async () => ({}), text: async () => '{}' };
    });

    global.fetch = fetchMock;
    render(<App />);

    clickSidebarNav('Settings');
    await screen.findByText(/Source directory inventory/i);
    await screen.findByText(/Resolved primary path: \/projects\/existing/i);
    expect(screen.getByText('src')).toBeInTheDocument();

    fetchMock.mockImplementationOnce(async () => ({
      ok: false,
      json: async () => ({
        sourceDirectory: '/projects/existing',
        resolvedPath: '/projects/existing',
        inventory: [],
        message: 'Directory not found',
        error: 'Directory not found'
      }),
      text: async () => '{}'
    }));

    fireEvent.click(screen.getByRole('button', { name: /Refresh inventory/i }));
    await screen.findByText(/Directory not found/i);
  });

  it('lets the operator pin and exclude inventory entries', async () => {
    const fetchMock = createFetchMock();
    global.fetch = fetchMock;

    render(<App />);
    clickSidebarNav('Settings');
    await screen.findByText(/Source directory inventory/i);

    const pinButton = await screen.findByRole('button', { name: /Pin README\.md/i });
    fireEvent.click(pinButton);
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url, options]) => {
          if (!url.includes('/memory') || options?.method !== 'POST') {
            return false;
          }
          const payload = JSON.parse(options.body ?? '{}');
          return payload.sourcePreferences?.pinned?.includes('README.md');
        })
      ).toBe(true)
    );

    const excludeButton = await screen.findByRole('button', { name: /Exclude README\.md/i });
    fireEvent.click(excludeButton);
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url, options]) => {
          if (!url.includes('/memory') || options?.method !== 'POST') {
            return false;
          }
          const payload = JSON.parse(options.body ?? '{}');
          return payload.sourcePreferences?.excluded?.includes('README.md');
        })
      ).toBe(true)
    );
  });

  it('keeps Home selected by default and updates view when sidebar items are clicked', async () => {
    render(<App />);
    const homeButton = getSidebarNav().getByRole('button', { name: /^Home$/i });
    expect(homeButton).toHaveClass('bg-cyan-500/20');
    // Home dashboard shows KPI cards
    expect(screen.getByText(/Active Tasks/i)).toBeInTheDocument();
    expect(screen.getByText(/Pending Approvals/i)).toBeInTheDocument();
    // No terminal panels on Home
    expect(screen.queryByText(/Manual operator shell/i)).toBeNull();

    clickSidebarNav('Tasks');
    await screen.findByText(/Task workbench/i);
    expect(screen.getByRole('button', { name: /Create task/i })).toBeInTheDocument();
  });

  it('organizes the task workbench into focused tabs instead of one long detail surface', async () => {
    render(<App />);
    clickSidebarNav('Tasks');
    await screen.findByText(/Task workbench/i);

    expect(screen.getByText(/Queue sync/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Queue sync$/i }));
    expect(screen.getAllByText(/starter\/local/i).length).toBeGreaterThan(0);
    expect(
      screen.getByText(/Synced tasks replace the starter task list for this workbench/i)
    ).toBeInTheDocument();
    expect(screen.getByText(/Task origin: Starter\/local task/i)).toBeInTheDocument();
    expect(screen.getAllByText(/Starter\/local/i).length).toBeGreaterThan(0);
    expect(screen.queryByText(/^Remote queue sync$/i)).toBeNull();
    const stageCard = screen.getByTestId('task-stage-card');
    expect(within(stageCard).getByText(/Task state/i)).toBeInTheDocument();
    expect(within(stageCard).getAllByText(/^Draft$/i).length).toBeGreaterThan(0);
    expect(within(stageCard).getByText(/Latest result/i)).toBeInTheDocument();
    expect(within(stageCard).getByText(/Execution state/i)).toBeInTheDocument();
    expect(within(stageCard).getByText(/Sent to Claude Code/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Overview$/i })).toBeNull();
    expect(screen.queryByText(/Send package details/i)).toBeNull();

    fireEvent.click(screen.getByTestId('task-advanced-details-toggle'));
    expect(screen.getByRole('button', { name: /^Overview$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Send details/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Context$/i })).toBeInTheDocument();
    expect(screen.getAllByText(/run package/i).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: /Context/i }));
    expect(screen.getByText(/Task source overrides/i)).toBeInTheDocument();
    expect(screen.queryByText(/Run history and comparison/i)).toBeNull();
  });

  it('renders a staged operator workflow card with one primary lane action and collapsed details by default', async () => {
    render(<App />);
    clickSidebarNav('Tasks');
    await screen.findByText(/Task workbench/i);

    const stageCard = screen.getByTestId('task-stage-card');
    expect(within(stageCard).getByText(/Task state/i)).toBeInTheDocument();
    expect(within(stageCard).getAllByText(/^Draft$/i).length).toBeGreaterThan(0);
    expect(within(stageCard).getByLabelText(/Operator note \(optional\)/i)).toBeInTheDocument();
    expect(within(stageCard).getByText(/Latest result/i)).toBeInTheDocument();
    expect(within(stageCard).getByText(/Sent to Claude Code/i)).toBeInTheDocument();
    expect(screen.queryByTestId('task-advanced-details')).toBeNull();

    fireEvent.click(screen.getByTestId('task-advanced-details-toggle'));
    expect(screen.getByTestId('task-advanced-details')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Send details/i })).toBeInTheDocument();
  });

  it('clarifies when synced remote tasks replace starter content in the workbench', async () => {
    const baseMock = createFetchMock();
    const fetchMock = vi.fn(async (url, options = {}) => {
      if (url.endsWith('/projects/default/tasks') && !options?.method) {
        return {
          ok: true,
          json: async () => ({
            tasks: [
              {
                id: 'task-remote-1',
                title: 'Remote backlog task',
                status: 'pending',
                updated: 'synced now',
                agent: 'claude-code',
                suggestedAgent: 'claude'
              }
            ]
          }),
          text: async () => '{}'
        };
      }
      return baseMock(url, options);
    });
    global.fetch = fetchMock;

    render(<App />);
    clickSidebarNav('Tasks');
    await screen.findByText(/Task workbench/i);

    fireEvent.click(screen.getByRole('button', { name: /^Queue sync$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Sync queue/i }));

    await screen.findByText(/1 synced remote task loaded/i);
    expect(screen.getAllByText(/Synced remote/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Remote backlog task/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/Task origin: Synced remote task/i)).toBeInTheDocument();
  });

  it('shows freshest update indicator and keeps orchestrator controls free of terminal approve buttons', async () => {
    render(<App />);
    const freshestLabels = await screen.findAllByText(/Freshest Lane/i);
    expect(freshestLabels.length).toBeGreaterThan(0);

    clickSidebarNav('Settings');
    const panel = await screen.findByRole('heading', { name: /Orchestrator controls/i });
    const panelCard = panel.closest('section');
    expect(within(panelCard).queryByRole('button', { name: /^Approve$/i })).toBeNull();
    expect(within(panelCard).queryByRole('button', { name: /^Reject$/i })).toBeNull();
  });

  it('groups settings around source, advanced execution tools, controls, and remote orchestration', async () => {
    render(<App />);
    clickSidebarNav('Settings');

    await screen.findByRole('heading', { name: /^Settings$/i });
    expect(screen.getByRole('heading', { name: /Source of truth/i })).toBeInTheDocument();
    expect(screen.getAllByText(/Main project directory/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/Project source directory/i)).toBeInTheDocument();
    expect(screen.getAllByText(/Extra source folders/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Extra source files/i).length).toBeGreaterThan(0);
    expect(screen.getByRole('heading', { name: /Advanced execution tools/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Orchestrator controls/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Remote orchestration/i })).toBeInTheDocument();
  });

  it('creates a new project from the shell and makes it active immediately', async () => {
    const fetchMock = createFetchMock();
    global.fetch = fetchMock;

    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /New project/i }));

    await screen.findByRole('heading', { name: /New orchestrator project/i });
    fireEvent.change(screen.getByLabelText(/Project name/i), {
      target: { value: 'Bookkeeping Demo' }
    });
    fireEvent.change(screen.getByLabelText(/Project directory\/root/i), {
      target: { value: 'E:\\Demo\\Bookkeeping' }
    });
    fireEvent.click(screen.getByRole('button', { name: /Create project/i }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([url, options]) => url.endsWith('/projects') && options?.method === 'POST'
        )
      ).toBe(true);
    });

    await waitFor(() => {
      expect(screen.getByLabelText(/Active project selector/i)).toHaveValue('bookkeeping-demo');
    });
    expect(screen.getByRole('option', { name: /Bookkeeping Demo \(bookkeeping-demo\)/i })).toBeInTheDocument();
  });

  it('deletes only the active Orchestrator project state after confirmation and switches cleanly', async () => {
    const fetchMock = createFetchMock();
    global.fetch = fetchMock;
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);

    render(<App />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(screen.getAllByText(/Default workspace/i).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: /Delete project/i }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([url, options]) => url.includes('/projects/default') && options?.method === 'DELETE'
        )
      ).toBe(true);
    });

    await waitFor(() => {
      expect(screen.getAllByText(/Ops Demo/i).length).toBeGreaterThan(0);
    });
    // After deletion, the active project switches to ops-demo
    expect(screen.getByLabelText(/Active project selector/i)).toHaveValue('ops-demo');

    confirmSpy.mockRestore();
  });

  it('switches projects and refreshes project-scoped task and source state without leakage', async () => {
    render(<App />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    await screen.findByRole('option', { name: /Ops Demo \(ops-demo\)/i });

    fireEvent.change(screen.getByLabelText(/Active project selector/i), {
      target: { value: 'ops-demo' }
    });

    await waitFor(() => {
      expect(screen.getByLabelText(/Active project selector/i)).toHaveValue('ops-demo');
    });

    clickSidebarNav('Tasks');
    await waitFor(() => {
      expect(screen.getAllByText(/Ops task/i).length).toBeGreaterThan(0);
    });
    expect(screen.queryByText(/Generate orchestration plan/i)).toBeNull();

    clickSidebarNav('Settings');
    await screen.findByText(/Current path: \/projects\/ops-source/i);
    expect(screen.getAllByText(/\/projects\/shared-lib/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/\/projects\/specs\/notes\.md/i).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Current path: \/projects\/existing/i)).toBeNull();
  });

  it('keeps the loaded project list visible when a project refresh fails', async () => {
    const baseMock = createFetchMock();
    let projectsGetCalls = 0;
    const fetchMock = vi.fn(async (url, options = {}) => {
      if (url.endsWith('/projects') && !options?.method) {
        projectsGetCalls += 1;
        if (projectsGetCalls === 2) {
          return {
            ok: false,
            status: 503,
            json: async () => ({ error: 'Backend restarting' }),
            text: async () => 'Backend restarting'
          };
        }
      }
      return baseMock(url, options);
    });
    global.fetch = fetchMock;

    render(<App />);
    await screen.findByRole('option', { name: /Ops Demo \(ops-demo\)/i });

    fireEvent.click(screen.getByRole('button', { name: /Refresh/i }));

    await screen.findByText(/Backend restarting/i);
    expect(screen.getByLabelText(/Active project selector/i)).toHaveValue('default');
    expect(screen.getByRole('option', { name: /Ops Demo \(ops-demo\)/i })).toBeInTheDocument();
  });

  it('adds and removes extra source folders and files through project memory updates', async () => {
    const fetchMock = createFetchMock();
    global.fetch = fetchMock;

    render(<App />);
    clickSidebarNav('Settings');
    await screen.findByRole('heading', { name: /Source of truth/i });

    fireEvent.change(screen.getByPlaceholderText(/Enter another folder path/i), {
      target: { value: '/projects/shared-ui' }
    });
    fireEvent.click(screen.getByRole('button', { name: /Add folder/i }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([url, options]) => {
          if (!url.includes('/memory') || options?.method !== 'POST') {
            return false;
          }
          const payload = JSON.parse(options.body ?? '{}');
          return payload.extraSourceDirectories?.includes('/projects/shared-ui');
        })
      ).toBe(true);
    });

    fireEvent.change(screen.getByPlaceholderText(/Enter an additional file path/i), {
      target: { value: '/projects/specs/api.md' }
    });
    fireEvent.click(screen.getByRole('button', { name: /Add file/i }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([url, options]) => {
          if (!url.includes('/memory') || options?.method !== 'POST') {
            return false;
          }
          const payload = JSON.parse(options.body ?? '{}');
          return payload.extraSourceFiles?.includes('/projects/specs/api.md');
        })
      ).toBe(true);
    });

    fireEvent.click(screen.getByRole('button', { name: /Remove \/projects\/shared-ui/i }));
    fireEvent.click(screen.getByRole('button', { name: /Remove \/projects\/specs\/api\.md/i }));

    await waitFor(() => {
      const memoryCalls = fetchMock.mock.calls.filter(
        ([url, options]) => url.includes('/memory') && options?.method === 'POST'
      );
      expect(memoryCalls.length).toBeGreaterThan(3);
    });
  });

  it('clears a failed task from the active workbench list without deleting its audit visibility', async () => {
    const fetchMock = createFetchMock({
      tasksByProject: {
        default: [
          {
            id: 'task-failed-1',
            title: 'Failed task',
            status: 'failed',
            updated: 'failed just now',
            agent: 'claude-code',
            suggestedAgent: 'claude-code'
          }
        ]
      },
      taskDetailsByProject: {
        default: {
          'task-failed-1': buildTaskDetail({
            id: 'task-failed-1',
            title: 'Failed task',
            status: 'failed',
            suggestedAgent: 'claude-code',
            metadata: {
              suggestedAgent: 'claude-code',
              outcome: 'failed'
            }
          })
        }
      }
    });
    global.fetch = fetchMock;

    render(<App />);
    clickSidebarNav('Tasks');

    await screen.findAllByText(/^Failed task$/i);
    fireEvent.click(screen.getAllByText(/^Failed task$/i)[0]);
    fireEvent.click(screen.getByTestId('task-advanced-details-toggle'));
    fireEvent.click(await screen.findByRole('button', { name: /Archive from active view/i }));

    await waitFor(() => {
      expect(screen.queryAllByText(/^Failed task$/i)).toHaveLength(0);
      expect(screen.getByText(/No active tasks in this view/i)).toBeInTheDocument();
    });

    expect(
      fetchMock.mock.calls.some(([url, options]) => {
        if (!url.includes('/memory') || options?.method !== 'POST') {
          return false;
        }
        const payload = JSON.parse(options.body ?? '{}');
        return payload.metadata?.clearedTaskIds?.includes('task-failed-1');
      })
    ).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: /^Queue sync$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Show cleared/i }));
    await screen.findAllByText(/^Failed task$/i);
    expect(screen.getByText(/Cleared from active view/i)).toBeInTheDocument();

    const failedTaskDetailsToggle = screen.getByTestId('task-advanced-details-toggle');
    if (/More details/i.test(failedTaskDetailsToggle.textContent ?? '')) {
      fireEvent.click(failedTaskDetailsToggle);
    }
    fireEvent.click(screen.getByRole('button', { name: /Activity/i }));
    await screen.findByText(/Send preview generated/i);
  });

  it('clears a rejected task from the active workbench list and can restore it later', async () => {
    const fetchMock = createFetchMock({
      tasksByProject: {
        default: [
          {
            id: 'task-rejected-1',
            title: 'Rejected task',
            status: 'failed',
            updated: 'rejected by operator',
            agent: 'claude',
            suggestedAgent: 'claude-code',
            metadata: {
              suggestedAgent: 'claude-code',
              riskLevel: 'medium',
              outcome: 'rejected'
            }
          }
        ]
      },
      taskDetailsByProject: {
        default: {
          'task-rejected-1': buildTaskDetail({
            id: 'task-rejected-1',
            title: 'Rejected task',
            status: 'failed',
            suggestedAgent: 'claude-code',
            metadata: {
              suggestedAgent: 'claude-code',
              riskLevel: 'medium',
              outcome: 'rejected'
            }
          })
        }
      }
    });
    global.fetch = fetchMock;

    render(<App />);
    clickSidebarNav('Tasks');

    await screen.findAllByText(/^Rejected task$/i);
    fireEvent.click(screen.getAllByText(/^Rejected task$/i)[0]);
    fireEvent.click(screen.getByTestId('task-advanced-details-toggle'));
    fireEvent.click(await screen.findByRole('button', { name: /Archive from active view/i }));

    await waitFor(() => {
      expect(screen.queryAllByText(/^Rejected task$/i)).toHaveLength(0);
    });

    fireEvent.click(screen.getByRole('button', { name: /^Queue sync$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Show cleared/i }));
    await screen.findAllByText(/^Rejected task$/i);
    const rejectedTaskDetailsToggle = screen.getByTestId('task-advanced-details-toggle');
    if (/More details/i.test(rejectedTaskDetailsToggle.textContent ?? '')) {
      fireEvent.click(rejectedTaskDetailsToggle);
    }
    fireEvent.click(screen.getByRole('button', { name: /Restore to active view/i }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([url, options]) => {
          if (!url.includes('/memory') || options?.method !== 'POST') {
            return false;
          }
          const payload = JSON.parse(options.body ?? '{}');
          return (
            Array.isArray(payload.metadata?.clearedTaskIds) &&
            payload.metadata.clearedTaskIds.length === 0
          );
        })
      ).toBe(true);
    });
  });

  it('keeps cleared-task visibility project-scoped when switching projects', async () => {
    const fetchMock = createFetchMock({
      memoryByProject: {
        default: {
          projectName: 'Default workspace',
          projectRoot: '/projects/default-root',
          sourceDirectory: '/projects/existing',
          sourcePreferences: { pinned: [], excluded: [] },
          metadata: { clearedTaskIds: ['task-cleared-default'] }
        },
        'ops-demo': {
          projectName: 'Ops Demo',
          projectRoot: '/projects/ops-root',
          sourceDirectory: '/projects/ops-source',
          extraSourceDirectories: ['/projects/shared-lib'],
          extraSourceFiles: ['/projects/specs/notes.md'],
          sourcePreferences: { pinned: [], excluded: [] },
          metadata: { clearedTaskIds: [] }
        }
      },
      tasksByProject: {
        default: [
          {
            id: 'task-cleared-default',
            title: 'Archived default task',
            status: 'failed',
            updated: 'hidden in default',
            agent: 'claude-code',
            suggestedAgent: 'claude-code'
          }
        ],
        'ops-demo': [
          {
            id: 'task-visible-ops',
            title: 'Ops visible task',
            status: 'failed',
            updated: 'visible in ops',
            agent: 'claude-code',
            suggestedAgent: 'claude-code'
          }
        ]
      }
    });
    global.fetch = fetchMock;

    render(<App />);
    clickSidebarNav('Tasks');

    await waitFor(() => {
      expect(screen.queryByText(/^Archived default task$/i)).toBeNull();
    });

    fireEvent.change(screen.getByLabelText(/Active project selector/i), {
      target: { value: 'ops-demo' }
    });

    await waitFor(() => {
      expect(screen.getByLabelText(/Active project selector/i)).toHaveValue('ops-demo');
      expect(screen.getAllByText(/^Ops visible task$/i).length).toBeGreaterThan(0);
      expect(screen.queryByText(/^Archived default task$/i)).toBeNull();
    });

    fireEvent.click(screen.getByRole('button', { name: /^Queue sync$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Show cleared/i }));
    expect(screen.getAllByText(/^Ops visible task$/i).length).toBeGreaterThan(0);
    expect(screen.queryByText(/^Archived default task$/i)).toBeNull();

    // Test that the cleared task visibility state persists within a project
    // (The Queue sync section collapses when switching projects, which is expected behavior)
    fireEvent.change(screen.getByLabelText(/Active project selector/i), {
      target: { value: 'default' }
    });

    await waitFor(() => {
      expect(screen.getByLabelText(/Active project selector/i)).toHaveValue('default');
      expect(screen.queryByText(/^Archived default task$/i)).toBeNull();
    });
  });

  it('surfaces pending write proposals in the approvals view and opens review in Tasks', async () => {
    const fetchMock = createFetchMock({
      tasksByProject: {
        default: [
          buildTaskDetail({
            status: 'executing',
            metadata: {
              suggestedAgent: 'claude-code',
              riskLevel: 'medium',
              pendingWriteProposal: {
                taskId: 'task-42',
                agent: 'claude-code',
                summary: 'Update app.js with the approved export.',
                riskLevel: 'medium',
                approvalRequired: true,
                approvalDetails: {
                  taskId: 'task-42',
                  riskLevel: 'medium',
                  reason: 'Structured file changes require explicit approval before apply.',
                  targetAgent: 'claude-code',
                  targetThread: 'claude-code-thread',
                  selectedSourceFiles: ['app.js'],
                  sourceOverrides: { pinned: ['app.js'], excluded: [] },
                  requestType: 'apply'
                },
                changes: [
                  {
                    filePath: 'app.js',
                    action: 'update',
                    summary: 'Replace the export with the approved value.'
                  }
                ]
              }
            }
          })
        ]
      }
    });
    global.fetch = fetchMock;

    render(<App />);
    clickSidebarNav('Approvals');

    await screen.findByText(/Pending write proposals/i);
    expect(screen.getByText(/Update app\.js with the approved export\./i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Review in Tasks/i }));

    expect(screen.getAllByText(/Awaiting file apply/i).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: /Review apply preview/i }));
    await screen.findByText(/Write apply preview/i);
  });

  it('renders grouped source inventory for primary, extra folder, and extra file inputs', async () => {
    render(<App />);
    await screen.findByRole('option', { name: /Ops Demo \(ops-demo\)/i });
    fireEvent.change(screen.getByLabelText(/Active project selector/i), {
      target: { value: 'ops-demo' }
    });
    await waitFor(() => {
      expect(screen.getByLabelText(/Active project selector/i)).toHaveValue('ops-demo');
    });
    clickSidebarNav('Settings');

    await screen.findByText(/Source directory inventory/i);
    expect(screen.getAllByText(/Primary source directory/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Extra folder 1: shared-lib/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Extra file 1: notes\.md/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/Extra folder 1: shared-lib \/ helper\.ts/i)).toBeInTheDocument();
  });

  it('renders Claude tab before Claude Code tab in the terminal shell', async () => {
    render(<App />);
    await navigateToTerminalTab();
    const claudeBtn = screen.getByRole('button', { name: /^Claude$/i });
    const ccBtn = screen.getByRole('button', { name: /^Claude Code$/i });
    // Claude tab should come before Claude Code tab in document order
    expect(claudeBtn.compareDocumentPosition(ccBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('supports live send details, source override save, run, and rerun actions from task view', async () => {
    const fetchMock = createFetchMock({
      tasksByProject: {
        default: [buildCodexTaskSummary({ status: 'ready', isReady: true, isApproved: true })]
      },
      taskDetailsByProject: {
        default: {
          'task-42': buildCodexTaskDetail({ status: 'ready', isReady: true, isApproved: true })
        }
      }
    });
    global.fetch = fetchMock;
    render(<App />);

    clickSidebarNav('Tasks');
    await screen.findByText(/Task workbench/i);
    fireEvent.click(screen.getAllByText(/^Task 42$/i)[0]);

    fireEvent.click(screen.getByTestId('task-advanced-details-toggle'));
    fireEvent.click(screen.getByRole('button', { name: /Send details/i }));

    const previewButton = await screen.findByRole('button', { name: /Refresh send package/i });
    fireEvent.click(previewButton);
    await screen.findByText(/Send package details/i);
    expect(screen.getByTestId('task-delivery-state-badge')).toHaveTextContent(/Sent to Claude Code/i);
    expect(screen.getByText(/Execution path: live executor provider \(claude-sonnet-4-6\)/i)).toBeInTheDocument();
    const threadLabels = await screen.findAllByText(/claude-code-thread/i);
    expect(threadLabels.length).toBeGreaterThan(0);
    await screen.findByText(/Prompt summary:/i);

    fireEvent.click(screen.getByRole('button', { name: /Context/i }));
    const pinnedInput = screen.getByPlaceholderText(/file-a\.md, folder-b/i);
    fireEvent.change(pinnedInput, { target: { value: 'README.md' } });
    fireEvent.click(screen.getByRole('button', { name: /Save overrides/i }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([url, options]) => {
          if (!url.includes('/source-overrides') || options?.method !== 'POST') {
            return false;
          }
          const payload = JSON.parse(options.body ?? '{}');
          return payload.sourceOverrides?.pinned?.includes('README.md');
        })
      ).toBe(true);
    });

    fireEvent.click(screen.getByRole('button', { name: /Send details/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Run now/i }));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([url, options]) => isTaskRunRoute(url) && options?.method === 'POST')
      ).toBe(true);
    });
    const runCall = fetchMock.mock.calls.find(([url, options]) => isTaskRunRoute(url) && options?.method === 'POST');
    expect(runCall).toBeTruthy();
    const runBody = JSON.parse(runCall[1].body);
    expect(runBody.liveRun).toBe(true);
    await waitFor(() => {
      expect(screen.getByTestId('task-stage-card')).toHaveTextContent(/Running/i);
    });
    expect(screen.getByTestId('task-delivery-state-badge')).toHaveTextContent(/Claude Code responded/i);

    fireEvent.click(screen.getByRole('button', { name: /Send details/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Try again with note/i }));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([url, options]) => isTaskRerunRoute(url) && options?.method === 'POST')
      ).toBe(true);
    });
    const rerunCall = fetchMock.mock.calls.find(([url, options]) => isTaskRerunRoute(url) && options?.method === 'POST');
    expect(rerunCall).toBeTruthy();
    const rerunBody = JSON.parse(rerunCall[1].body);
    expect(rerunBody.autoApprove).toBeUndefined();
    expect(rerunBody.liveRun).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /History \/ Comparison/i }));
    expect(screen.getByText(/Run history and comparison/i)).toBeInTheDocument();
  });

  it('sends liveRun for Codex task preview, run, and rerun by default in the production workflow', async () => {
    const fetchMock = createFetchMock({
      tasksByProject: {
        default: [buildCodexTaskSummary({ status: 'ready', isReady: true, isApproved: true })]
      },
      taskDetailsByProject: {
        default: {
            'task-42': buildCodexTaskDetail({ status: 'ready', isReady: true, isApproved: true })
        }
      }
    });
    global.fetch = fetchMock;
    render(<App />);

    clickSidebarNav('Tasks');
    await screen.findByText(/Task workbench/i);
    fireEvent.click(screen.getAllByText(/^Task 42$/i)[0]);
    fireEvent.click(screen.getByTestId('task-advanced-details-toggle'));
    fireEvent.click(screen.getByRole('button', { name: /Send details/i }));

    fireEvent.click(screen.getByRole('button', { name: /Refresh send package/i }));
    await screen.findByText(/Send package details/i);
    expect(screen.getByText(/Execution path: live executor provider \(claude-sonnet-4-6\)/i)).toBeInTheDocument();

    const previewCall = fetchMock.mock.calls
      .filter(([url, options]) => isTaskRunPreviewRoute(url) && options?.method === 'POST')
      .at(-1);
    expect(previewCall).toBeTruthy();
    expect(JSON.parse(previewCall[1].body).liveRun).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: /Run now/i }));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([url, options]) => isTaskRunRoute(url) && options?.method === 'POST')
      ).toBe(true);
    });
    const runCall = fetchMock.mock.calls.find(
      ([url, options]) => isTaskRunRoute(url) && options?.method === 'POST'
    );
    expect(JSON.parse(runCall[1].body).liveRun).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: /Try again with note/i }));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([url, options]) => isTaskRerunRoute(url) && options?.method === 'POST')
      ).toBe(true);
    });
    const rerunCall = fetchMock.mock.calls.find(
      ([url, options]) => isTaskRerunRoute(url) && options?.method === 'POST'
    );
    expect(JSON.parse(rerunCall[1].body).liveRun).toBe(true);
  });

  it('shows a clear Codex live-required error instead of silently sending a local fallback task run', async () => {
    const baseMock = createFetchMock({
      tasksByProject: {
        default: [buildCodexTaskSummary({ status: 'ready', isReady: true, isApproved: true })]
      },
      taskDetailsByProject: {
        default: {
          'task-42': buildCodexTaskDetail({ status: 'ready', isReady: true, isApproved: true })
        }
      }
    });
    const fetchMock = vi.fn(async (url, options = {}) => {
      if (isTaskRunRoute(url) && options?.method === 'POST') {
        return {
          ok: false,
          status: 409,
          json: async () => ({
            code: 'codex_live_required',
            message: 'This Codex task would use grounded local analysis only. Enable live Codex before sending or rerunning it.',
            liveRunRequired: true,
            taskId: 'task-42',
            targetAgent: 'claude-code',
            details: {
              requestType: 'run',
              targetAgent: 'claude-code',
              targetProfile: 'claude-code',
              targetModel: 'claude-sonnet-4-6',
              executionPath: 'local_fallback_only',
              executionMode: 'analysis_only',
              liveRunAvailable: true,
              localFallbackOnly: true
            }
          }),
          text: async () => '{}'
        };
      }
      return baseMock(url, options);
    });
    global.fetch = fetchMock;
    render(<App />);

    clickSidebarNav('Tasks');
    await screen.findByText(/Task workbench/i);
    fireEvent.click(screen.getAllByText(/^Task 42$/i)[0]);
    fireEvent.click(screen.getByTestId('task-advanced-details-toggle'));
    fireEvent.click(screen.getByRole('button', { name: /Send details/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Run now/i }));

    expect((await screen.findAllByText(/would use grounded local analysis only/i)).length).toBeGreaterThan(0);
    expect(within(screen.getByTestId('task-stage-card')).getByText(/Blocked before send/i)).toBeInTheDocument();
    expect(
      screen.getAllByText(/Enable live Codex before sending or rerunning it/i).length
    ).toBeGreaterThan(0);
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([url, options]) => isTaskRunPreviewRoute(url) && options?.method === 'POST')
      ).toBe(true);
    });
  });

  it('renders staged write proposals with dedicated review and before/after preview detail', async () => {
    const baseMock = createFetchMock({
      tasksByProject: {
        default: [buildCodexTaskSummary({ status: 'running', isReady: true, isApproved: true })]
      },
      taskDetailsByProject: {
        default: {
          'task-42': buildCodexTaskDetail({ status: 'running', isReady: true, isApproved: true })
        }
      }
    });
    const pendingWriteProposal = {
      taskId: 'task-42',
      agent: 'claude-code',
      summary: 'Update app.js with a safer export.',
      riskLevel: 'medium',
      approvalRequired: true,
      approvalDetails: {
        taskId: 'task-42',
        riskLevel: 'medium',
        reason: 'Structured file changes require explicit approval before apply.',
        targetAgent: 'claude-code',
        targetThread: 'claude-code-thread',
        selectedSourceFiles: ['app.js'],
        sourceOverrides: { pinned: ['app.js'], excluded: [] },
        requestType: 'apply'
      },
      changes: [
        {
          filePath: 'app.js',
          action: 'update',
          summary: 'Replace the exported value with the approved version.'
        }
      ]
    };
    const fetchMock = vi.fn(async (url, options = {}) => {
      if (/\/projects\/default\/tasks\/task-42$/.test(url) && !options?.method) {
        return {
          ok: true,
          json: async () =>
            buildTaskDetail({
              status: 'executing',
              metadata: {
                suggestedAgent: 'claude-code',
                riskLevel: 'medium',
                pendingWriteProposal
              }
            }),
          text: async () => '{}'
        };
      }
      if (url.includes('/tasks/task-42/apply-preview') && options?.method === 'POST') {
        return {
          ok: true,
          json: async () => ({
            taskId: 'task-42',
            approvalRequired: true,
            resolvedSourceRoot: '/projects/existing',
            writeProposal: {
              taskId: 'task-42',
              agent: 'claude-code',
              summary: 'Update app.js with a safer export.',
              riskLevel: 'medium',
              correlationId: 'write-corr-1'
            },
            changes: [
              {
                filePath: 'app.js',
                action: 'update',
                compactDiffSummary: 'Replace app.js from 8 lines to 10 lines.',
                currentExists: true,
                currentExcerpt: 'export const value = \"before\";\\nconsole.log(value);\\nline 3\\nline 4\\nline 5\\nline 6\\nline 7\\nline 8',
                proposedExcerpt: 'export const value = \"after\";\\nconsole.log(value);\\nline 3\\nline 4\\nline 5\\nline 6\\nline 7\\nline 8\\nline 9\\nline 10'
              }
            ]
          }),
          text: async () => '{}'
        };
      }
      return baseMock(url, options);
    });
    global.fetch = fetchMock;

    render(<App />);
    clickSidebarNav('Tasks');
    await screen.findByText(/Task workbench/i);
    fireEvent.click(await screen.findByRole('button', { name: /Task 42/i }));
    await screen.findByRole('button', { name: /Review apply preview/i });
    expect(screen.getAllByText(/Awaiting file apply/i).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: /Review apply preview/i }));

    await screen.findByText(/Write apply preview/i);
    expect(screen.getAllByText(/Update app\.js with a safer export\./i).length).toBeGreaterThan(0);
    expect(screen.getByText(/apply confirmation: required/i)).toBeInTheDocument();
    expect(screen.getByText(/Replace the exported value with the approved version\./i)).toBeInTheDocument();
    expect(screen.getByText(/Replace app\.js from 8 lines to 10 lines\./i)).toBeInTheDocument();
    expect(screen.getByText(/^Before$/i)).toBeInTheDocument();
    expect(screen.getByText(/^After$/i)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Approve and apply changes/i }).at(-1)).toBeEnabled();
  });

  it('approves and applies staged write proposals through the dedicated operator action', async () => {
    const baseMock = createFetchMock();
    let pendingWriteProposalActive = true;
    const pendingWriteProposal = {
      taskId: 'task-42',
      agent: 'claude-code',
      summary: 'Update app.js with the approved export.',
      riskLevel: 'medium',
      approvalRequired: true,
      approvalDetails: {
        taskId: 'task-42',
        riskLevel: 'medium',
        reason: 'Structured file changes require explicit approval before apply.',
        targetAgent: 'claude-code',
        targetThread: 'claude-code-thread',
        selectedSourceFiles: ['app.js'],
        sourceOverrides: { pinned: [], excluded: [] },
        requestType: 'apply'
      },
      changes: [
        {
          filePath: 'app.js',
          action: 'update',
          summary: 'Replace the exported value.'
        }
      ]
    };
    const fetchMock = vi.fn(async (url, options = {}) => {
      if (/\/projects\/default\/tasks\/task-42$/.test(url) && !options?.method) {
        return {
          ok: true,
          json: async () =>
            buildTaskDetail({
              status: pendingWriteProposalActive ? 'executing' : 'complete',
              metadata: pendingWriteProposalActive
                ? {
                    suggestedAgent: 'claude-code',
                    riskLevel: 'medium',
                    pendingWriteProposal
                  }
                : {
                    suggestedAgent: 'claude-code',
                    riskLevel: 'medium',
                    lastAppliedWriteProposal: {
                      applyId: 'apply-1',
                      appliedAt: '2026-03-22T01:05:00.000Z',
                      changeCount: 1
                    }
                  }
            }),
          text: async () => '{}'
        };
      }
      if (url.includes('/tasks/task-42/apply-preview') && options?.method === 'POST') {
        return {
          ok: true,
          json: async () => ({
            taskId: 'task-42',
            approvalRequired: true,
            resolvedSourceRoot: '/projects/existing',
            writeProposal: {
              taskId: 'task-42',
              agent: 'claude-code',
              summary: 'Update app.js with the approved export.',
              riskLevel: 'medium',
              correlationId: 'write-corr-1'
            },
            changes: [
              {
                filePath: 'app.js',
                action: 'update',
                compactDiffSummary: 'Replace app.js from 2 lines to 2 lines.',
                currentExists: true,
                currentExcerpt: 'module.exports = \"before\";',
                proposedExcerpt: 'module.exports = \"after\";'
              }
            ]
          }),
          text: async () => '{}'
        };
      }
      if (url.includes('/tasks/task-42/apply') && options?.method === 'POST') {
        pendingWriteProposalActive = false;
        return {
          ok: true,
          json: async () => ({
            taskId: 'task-42',
            status: 'complete',
            appliedAt: '2026-03-22T01:05:00.000Z'
          }),
          text: async () => '{}'
        };
      }
      if (url.includes('/tasks/task-42/activity')) {
        return {
          ok: true,
          json: async () => ({
            entries: [
              {
                type: 'task.write.proposed',
                timestamp: '2026-03-22T01:00:00.000Z',
                message: 'Update app.js proposed',
                correlationId: 'write-corr-1'
              },
              {
                type: 'task.write.applied',
                timestamp: '2026-03-22T01:05:00.000Z',
                message: 'Applied 1 structured file change(s)',
                correlationId: 'write-corr-1'
              }
            ]
          }),
          text: async () => '{}'
        };
      }
      return baseMock(url, options);
    });
    global.fetch = fetchMock;

    render(<App />);
    clickSidebarNav('Tasks');
    await screen.findByText(/Task workbench/i);
    fireEvent.click(screen.getByRole('button', { name: /Generate orchestration plan/i }));
    await screen.findByRole('button', { name: /Review apply preview/i });
    fireEvent.click(screen.getByRole('button', { name: /Review apply preview/i }));
    await screen.findByText(/Write apply preview/i);

    fireEvent.click(screen.getAllByRole('button', { name: /Approve and apply changes/i }).at(-1));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([url, options]) => url.includes('/tasks/task-42/apply') && options?.method === 'POST')
      ).toBe(true);
    });
    await screen.findByText(/Write proposal applied at .*2026.*\./i);
    expect(screen.queryByText(/Pending write proposal/i)).toBeNull();
  });

  it('de-noises write activity into clear operator-facing lifecycle steps', async () => {
    const baseMock = createFetchMock();
    const fetchMock = vi.fn(async (url, options = {}) => {
      if (url.includes('/tasks/task-42/activity')) {
        return {
          ok: true,
          json: async () => ({
            entries: [
              {
                type: 'task.write.proposed',
                timestamp: '2026-03-22T01:00:00.000Z',
                message: 'Update app.js proposed',
                correlationId: 'write-corr-1'
              },
              {
                type: 'task.write.preview_generated',
                timestamp: '2026-03-22T01:01:00.000Z',
                message: 'Apply preview generated for app.js',
                correlationId: 'write-corr-1'
              },
              {
                type: 'task.write.applied',
                timestamp: '2026-03-22T01:02:00.000Z',
                message: 'Applied 1 structured file change(s)',
                correlationId: 'write-corr-1'
              },
              {
                type: 'write.apply',
                timestamp: '2026-03-22T01:02:01.000Z',
                message: 'Structured file changes applied',
                correlationId: 'write-corr-1'
              }
            ]
          }),
          text: async () => '{}'
        };
      }
      return baseMock(url, options);
    });
    global.fetch = fetchMock;

    render(<App />);
    clickSidebarNav('Tasks');
    await screen.findByText(/Task workbench/i);
    fireEvent.click(screen.getByTestId('task-advanced-details-toggle'));
    fireEvent.click(screen.getByRole('button', { name: /Activity/i }));

    await screen.findByText(/Write proposal staged/i);
    expect(screen.getByText(/Write preview generated/i)).toBeInTheDocument();
    expect(screen.getAllByText(/Write applied/i)).toHaveLength(1);
    expect(screen.getByText(/2 audit entries combined: task.write.applied, write.apply/i)).toBeInTheDocument();
  });

  it('renders structured approval details in the task panel when preview requires approval', async () => {
    const baseMock = createFetchMock();
    const fetchMock = vi.fn(async (url, options = {}) => {
      if (url.includes('/run-preview') && options?.method === 'POST') {
        return {
          ok: true,
          json: async () => ({
            taskId: 'task-42',
            runId: 'run-preview-approval',
            targetAgent: 'claude-code',
            targetThread: 'claude-code-thread',
            taskSummary: {
              title: 'Task 42',
              description: 'Task summary',
              objective: 'Task objective',
              riskLevel: 'high'
            },
            approvalState: { required: true, approved: false },
            approvalDetails: {
              taskId: 'task-42',
              riskLevel: 'high',
              reason: 'Manual mode requires explicit approval before rerun',
              targetAgent: 'claude-code',
              targetThread: 'claude-code-thread',
              selectedSourceFiles: ['README.md'],
              sourceOverrides: { pinned: ['README.md'], excluded: [] },
              requestType: 'rerun'
            },
            sourceContext: {
              resolvedPath: '/projects/existing',
              selectedEntries: [{ name: 'README.md', type: 'file' }],
              preferences: { pinned: ['README.md'], excluded: [] }
            },
            compactPromptSummary: {
              lineCount: 4,
              sourceContextSummary: '1 entries from existing',
              promptPreview: 'Task: Task 42'
            },
            sendPackage: {
              targetAgent: 'claude-code',
              targetThread: 'claude-code-thread',
              selectedSourceFiles: ['README.md'],
              operatorNote: '',
              approvalComment: ''
            }
          }),
          text: async () => '{}'
        };
      }
      return baseMock(url, options);
    });
    global.fetch = fetchMock;

    render(<App />);
    clickSidebarNav('Tasks');
    await screen.findByText(/Task workbench/i);
    fireEvent.click(screen.getByTestId('task-advanced-details-toggle'));
    fireEvent.click(screen.getByRole('button', { name: /Send details/i }));
    fireEvent.click(screen.getByRole('button', { name: /Refresh send package/i }));

    await screen.findByText(/Run requirements/i);
    expect(screen.getByText(/riskLevel: high/i)).toBeInTheDocument();
    expect(screen.getByText(/Run type: rerun/i)).toBeInTheDocument();
    expect(screen.getByText(/Selected source files: README\.md/i)).toBeInTheDocument();
  });

  it('shows structured approval-required rerun response to the operator', async () => {
    const baseMock = createFetchMock();
    const fetchMock = vi.fn(async (url, options = {}) => {
      if (url.includes('/rerun') && options?.method === 'POST') {
        return {
          ok: false,
          status: 409,
          json: async () => ({
            code: 'approval_required',
            message: 'Task requires explicit approval before run',
            approvalRequired: true,
            riskLevel: 'medium',
            taskId: 'task-001'
          }),
          text: async () => '{}'
        };
      }
      return baseMock(url, options);
    });
    global.fetch = fetchMock;

    render(<App />);
    clickSidebarNav('Tasks');
    await screen.findByText(/Task workbench/i);
    fireEvent.click(screen.getByTestId('task-advanced-details-toggle'));
    fireEvent.click(screen.getByRole('button', { name: /Send details/i }));
    fireEvent.click(screen.getByRole('button', { name: /Try again with note/i }));

    expect((await screen.findAllByText(/requires explicit approval before run/i)).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/risk: medium/i).length).toBeGreaterThan(0);
  });

  it('can create a task from a linked task-context item', async () => {
    const fetchMock = createFetchMock({
      tasksByProject: {
        default: [buildCodexTaskSummary({ status: 'ready', isReady: true, isApproved: true })]
      },
      taskDetailsByProject: {
        default: {
          'task-42': buildCodexTaskDetail({ status: 'ready', isReady: true, isApproved: true })
        }
      }
    });
    global.fetch = fetchMock;
    render(<App />);

    clickSidebarNav('Tasks');
    await screen.findByText(/Task workbench/i);
    fireEvent.click(await screen.findByRole('button', { name: /Task 42/i }));
    fireEvent.click(screen.getByTestId('task-advanced-details-toggle'));
    fireEvent.click(screen.getByRole('button', { name: /Context/i }));
    const createButtons = await screen.findAllByRole('button', { name: /Create follow-up/i });
    fireEvent.click(createButtons[0]);

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([url, options]) => {
          if (!url.includes('/tasks/from-linked') || options?.method !== 'POST') {
            return false;
          }
          const payload = JSON.parse(options.body ?? '{}');
          return payload.linkType === 'claude';
        })
      ).toBe(true);
    });
  });

  it('keeps follow-up task creation contextual instead of showing repeated create-task buttons by default', async () => {
    render(<App />);
    clickSidebarNav('Tasks');
    await screen.findByText(/Task workbench/i);

    expect(screen.getByRole('button', { name: /Create task/i })).toBeInTheDocument();
  });

  it('prefills the new-task form when a template is selected', async () => {
    render(<App />);

    clickSidebarNav('Tasks');
    await screen.findByText(/Task workbench/i);
    fireEvent.click(screen.getByRole('button', { name: /Show form/i }));

    fireEvent.change(screen.getByLabelText(/Task template/i), { target: { value: 'bug-fix' } });

    expect(screen.getByLabelText(/Task title/i)).toHaveValue('Bug fix: ');
    expect(screen.getByLabelText(/Task objective/i)).toHaveValue(
      'Reproduce and fix the reported bug, then validate the result.'
    );
    expect(screen.getByLabelText(/Task preferred agent/i)).toHaveValue('claude-code');
    expect(screen.getByText(/Reproduce a bug, fix it, and verify the result\./i)).toBeInTheDocument();
  });

  it('still allows blank task creation without a template', async () => {
    const fetchMock = createFetchMock();
    global.fetch = fetchMock;

    render(<App />);

    clickSidebarNav('Tasks');
    await screen.findByText(/Task workbench/i);
    fireEvent.click(screen.getByRole('button', { name: /Show form/i }));

    fireEvent.change(screen.getByLabelText(/Task title/i), { target: { value: 'Manual task' } });
    fireEvent.change(screen.getByLabelText(/Task objective/i), { target: { value: 'Do the manual thing' } });
    fireEvent.change(screen.getByLabelText(/Task notes/i), { target: { value: 'Operator notes' } });
    fireEvent.click(screen.getByRole('button', { name: /Create task/i }));

    await waitFor(() => {
      const proposeCall = fetchMock.mock.calls.find(
        ([url, options]) => url.endsWith('/tasks/propose') && options?.method === 'POST'
      );
      expect(proposeCall).toBeTruthy();
      const payload = JSON.parse(proposeCall[1].body ?? '{}');
      expect(payload.title).toBe('Manual task');
      expect(payload.objective).toBe('Do the manual thing');
      expect(payload.description).toBe('Operator notes');
      expect(payload.metadata.taskTemplateId).toBe('');
    });
  });

  it('lets the operator override template defaults before creating the task', async () => {
    const fetchMock = createFetchMock();
    global.fetch = fetchMock;

    render(<App />);

    clickSidebarNav('Tasks');
    await screen.findByText(/Task workbench/i);
    fireEvent.click(screen.getByRole('button', { name: /Show form/i }));

    fireEvent.change(screen.getByLabelText(/Task template/i), { target: { value: 'documentation-update' } });
    fireEvent.change(screen.getByLabelText(/Task title/i), { target: { value: 'Documentation update: API guide' } });
    fireEvent.change(screen.getByLabelText(/Task preferred model/i), { target: { value: 'gpt-5.4-mini' } });
    fireEvent.change(screen.getByLabelText(/Task notes/i), {
      target: { value: 'Update the API guide and include a fresh example.' }
    });
    fireEvent.click(screen.getByRole('button', { name: /Create task/i }));

    await waitFor(() => {
      const proposeCall = fetchMock.mock.calls.find(
        ([url, options]) => url.endsWith('/tasks/propose') && options?.method === 'POST'
      );
      expect(proposeCall).toBeTruthy();
      const payload = JSON.parse(proposeCall[1].body ?? '{}');
      expect(payload.title).toBe('Documentation update: API guide');
      expect(payload.metadata.suggestedAgent).toBe('claude-code');
      expect(payload.metadata.preferredModel).toBe('gpt-5.4-mini');
      expect(payload.metadata.notes).toBe('Update the API guide and include a fresh example.');
      expect(payload.metadata.taskTemplateId).toBe('documentation-update');
    });
  });

  it('tracks the last used template and surfaces recent template quick picks', async () => {
    const fetchMock = createFetchMock();
    global.fetch = fetchMock;

    render(<App />);

    clickSidebarNav('Tasks');
    await screen.findByText(/Task workbench/i);
    fireEvent.click(screen.getByRole('button', { name: /Show form/i }));

    fireEvent.change(screen.getByLabelText(/Task template/i), { target: { value: 'bug-fix' } });
    fireEvent.change(screen.getByLabelText(/Task title/i), { target: { value: 'Bug fix: startup crash' } });
    fireEvent.click(screen.getByRole('button', { name: /Create task/i }));

    await waitFor(() =>
      expect(JSON.parse(window.localStorage.getItem('orchestrator.recentTaskTemplates') ?? '[]')).toEqual([
        'bug-fix'
      ])
    );

    expect(screen.getByRole('button', { name: /Bug fix/i })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Task template/i), { target: { value: '' } });
    expect(screen.getByLabelText(/Task title/i)).toHaveValue('');

    fireEvent.click(screen.getByRole('button', { name: /Bug fix/i }));
    expect(screen.getByLabelText(/Task template/i)).toHaveValue('bug-fix');
    expect(screen.getByLabelText(/Task title/i)).toHaveValue('Bug fix: ');
  });

  it('renders approval queue with filters and approve action', async () => {
    const fetchMock = createFetchMock();
    global.fetch = fetchMock;

    render(<App />);
    clickSidebarNav('Approvals');
    await screen.findByText(/Review queue/i);
    expect(screen.getByText(/Manual mode requires explicit approval before rerun/i)).toBeInTheDocument();
    expect(screen.getByText(/Selected source files: README\.md/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Approval request type filter/i), { target: { value: 'rerun' } });
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([url]) => url.includes('/projects/default/approvals?') && url.includes('requestType=rerun'))
      ).toBe(true);
    });

    fireEvent.click(screen.getByRole('button', { name: /^Approve$/i }));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([url, options]) =>
          url.includes('/projects/default/approvals/task-42/approve') && options?.method === 'POST'
        )
      ).toBe(true);
    });
  });

  it('surfaces advisory drift and operator-action-required state in approval queue cards', async () => {
    const fetchMock = createFetchMock({
      approvals: [
        {
          id: 'approval:task-42:rerun',
          taskId: 'task-42',
          taskTitle: 'Task 42',
          agent: 'claude-code',
          requestType: 'rerun',
          riskLevel: 'high',
          reason: 'Manual mode requires explicit approval before rerun',
          executionClassification: 'advisory_drift',
          operatorActionRequired: true,
          executionFailureReason:
            'Codex returned analysis-only guidance without file changes, commands, or a write proposal.',
          targetThread: 'claude-code-thread',
          selectedSourceFiles: ['README.md'],
          sourceOverrides: { pinned: ['README.md'], excluded: [] },
          approvalDetails: {
            taskId: 'task-42',
            riskLevel: 'high',
            reason: 'Manual mode requires explicit approval before rerun',
            targetAgent: 'claude-code',
            targetThread: 'claude-code-thread',
            selectedSourceFiles: ['README.md'],
            sourceOverrides: { pinned: ['README.md'], excluded: [] },
            requestType: 'rerun',
            executionClassification: 'advisory_drift',
            operatorActionRequired: true,
            executionFailureReason:
              'Codex returned analysis-only guidance without file changes, commands, or a write proposal.'
          }
        }
      ]
    });
    global.fetch = fetchMock;

    render(<App />);
    clickSidebarNav('Approvals');

    await screen.findByText(/Review queue/i);
    expect(screen.getByText(/Advisory drift/i)).toBeInTheDocument();
    expect(screen.getByText(/Operator action required/i)).toBeInTheDocument();
    expect(screen.getByText(/Implementation not recorded/i)).toBeInTheDocument();
    expect(
      screen.getAllByText(
        /Codex returned analysis-only guidance without file changes, commands, or a write proposal\./i
      ).length
    ).toBeGreaterThan(0);
  });
});


