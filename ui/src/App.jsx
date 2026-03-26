import React, { useEffect, useMemo, useRef, useState } from 'react';

import AlertCard from './components/AlertCard';
import NavRail from './components/NavRail';
import HomeView from './views/HomeView';
import SettingsView from './views/SettingsView';
import TaskWorkbenchView from './views/TaskWorkbenchView';
import { formatLocalTimestamp } from './utils/dateTime';
import { buildExecutionWriteSummary } from './utils/executionSummary';
import {
  getTaskTemplateById,
  TASK_TEMPLATES,
  updateRecentTaskTemplateIds
} from './utils/taskTemplates';

const defaultApiToken = import.meta.env.VITE_ORCHESTRATOR_TOKEN ?? '';
const configuredApiBaseUrl =
  import.meta.env.VITE_API_BASE_URL ??
  import.meta.env.VITE_API_URL ??
  '/api';
const apiBaseUrl = String(configuredApiBaseUrl).replace(/\/+$/, '');
const wsFallback = apiBaseUrl.replace(/^http/i, 'ws');
const connectionStates = {
  idle: 'Waiting for updates',
  connecting: 'Connecting to realtime',
  retrying: 'Retrying realtime connection',
  open: 'Realtime connected',
  closed: 'Realtime disconnected',
  error: 'Realtime connection error'
};
const RECENT_TASK_TEMPLATES_STORAGE_KEY = 'orchestrator.recentTaskTemplates';

const initialTasks = [
  {
    id: 'task-42',
    title: 'Generate orchestration plan',
    status: 'draft',
    isReady: false,
    isApproved: false,
    updated: 'draft',
    agent: 'claude',
    suggestedAgent: 'claude',
    description: 'Draft an execution-oriented orchestration plan from the current project context.',
    objective: 'Prepare the next bounded run package and execution steps.',
    metadata: {
      description: 'Draft an execution-oriented orchestration plan from the current project context.',
      objective: 'Prepare the next bounded run package and execution steps.',
      suggestedAgent: 'claude',
      riskLevel: 'medium'
    },
    linkage: {
      claudeThreadEntries: [],
      claudeCodeThreadEntries: [],
      approvalActions: [],
      sourceContexts: []
    },
    sourceOverrides: { pinned: [], excluded: [] }
  }
];

const agentStreams = {
  claude: [
    { id: 'claude-1', type: 'prompt', text: 'Proposal drafted: connect project docs.' },
    {
      id: 'claude-2',
      type: 'response',
      text: 'Planning next tasks for Claude Code summarizing build.'
    }
  ],
  'claude-code': [
    { id: 'claude-code-1', type: 'summary', text: 'Execution sequence initiated.' },
    {
      id: 'claude-code-2',
      type: 'summary',
      text: 'Compilation succeeded. Preparing summary.'
    }
  ]
};

const emptySourcePreferences = { pinned: [], excluded: [] };

const createEmptyInventoryState = () => ({
  sourceInventory: [],
  sourceInventoryGroups: [],
  sourceInventoryPath: '',
  sourceInventoryMessage: '',
  sourceInventoryError: ''
});

function slugifyProjectName(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
}

function extractClearedTaskIds(memory) {
  const clearedTaskIds = memory?.metadata?.clearedTaskIds;
  if (!Array.isArray(clearedTaskIds)) {
    return [];
  }
  return clearedTaskIds.filter((entry) => typeof entry === 'string' && entry.trim());
}

function isTaskClearable(task) {
  if (!task) {
    return false;
  }

  const normalizedStatus = String(task.status ?? '').trim().toLowerCase();
  if (['failed', 'rejected', 'denied'].includes(normalizedStatus)) {
    return true;
  }

  const metadataOutcome = String(
    task.metadata?.outcome ?? task.metadata?.lastOutcome ?? task.metadata?.decision ?? ''
  )
    .trim()
    .toLowerCase();
  if (['failed', 'rejected', 'denied'].includes(metadataOutcome)) {
    return true;
  }

  if (Array.isArray(task.history)) {
    return task.history.some((entry) => {
      const outcome = String(entry?.outcome ?? '').trim().toLowerCase();
      const type = String(entry?.type ?? '').trim().toLowerCase();
      return (
        ['failed', 'rejected', 'denied'].includes(outcome) ||
        type.includes('rejected') ||
        type.includes('failed')
      );
    });
  }

  return false;
}

function buildCodexHandoffDirective({
  summary,
  operatorNote = '',
  projectLabel = '',
  task = null,
  sourceDirectory = '',
  codexProfile = 'executor',
  codexModel = '',
  approvalDetails = null
}) {
  const normalizedSummary = String(summary ?? '').trim();
  const normalizedOperatorNote = String(operatorNote ?? '').trim();
  const taskObjective =
    task?.objective ??
    task?.metadata?.objective ??
    task?.description ??
    task?.metadata?.description ??
    '';
  const taskRisk =
    task?.riskLevel ??
    task?.metadata?.riskLevel ??
    approvalDetails?.riskLevel ??
    '';
  const lines = [
    'Current state',
    `- Active project: ${projectLabel || 'Unspecified project'}`,
    task
      ? `- Active task: ${task.title} (${task.id}) [${task.status || 'unknown'}]`
      : '- Active task: No task selected',
    taskObjective ? `- Task objective: ${taskObjective}` : '- Task objective: Not specified',
    sourceDirectory ? `- Source of truth: ${sourceDirectory}` : '- Source of truth: Not configured',
    `- Approved Claude summary: ${normalizedSummary}`,
    `- Target Claude Code profile: ${codexProfile || 'executor'}`,
    codexModel ? `- Target Claude Code model: ${codexModel}` : '- Target Claude Code model: Use the configured default',
    '',
    'Objective',
    '- Convert the approved Claude output into the next bounded, execution-oriented Claude Code step.',
    '- Keep the result concrete enough to drive task execution, preview, or a structured writeProposal when needed.',
    '',
    'Constraints',
    '- Stay within the active project, bounded source context, and existing task/run pipeline.',
    '- Preserve approval gates, source overrides, and write/apply safety rules.',
    '- Do not claim file changes unless they are returned as structured writeProposal data.',
    taskRisk ? `- Current task risk level: ${taskRisk}` : '- Current task risk level: use the active task context',
    '',
    'Required outputs',
    '- Return a concrete execution-oriented response for Claude Code, not freeform chat.',
    '- Be explicit about files, commands, risks, and follow-up steps.',
    '- Use the orchestrator execution-result and writeProposal contracts when applicable.',
    '',
    'Safety and approval notes',
    approvalDetails?.reason
      ? `- Approval context: ${approvalDetails.reason}`
      : '- Existing approval and write/apply gates remain in force.',
    normalizedOperatorNote
      ? `- Operator notes: ${normalizedOperatorNote}`
      : '- Operator notes: none'
  ];
  return lines.join('\n');
}

function buildGptHandoffDirective({
  summary,
  operatorNote = '',
  projectLabel = '',
  task = null,
  sourceDirectory = ''
}) {
  const normalizedSummary = String(summary ?? '').trim();
  const normalizedOperatorNote = String(operatorNote ?? '').trim();
  const taskObjective =
    task?.objective ??
    task?.metadata?.objective ??
    task?.description ??
    task?.metadata?.description ??
    '';
  const lines = [
    'Current state',
    `- Active project: ${projectLabel || 'Unspecified project'}`,
    task
      ? `- Active task: ${task.title} (${task.id}) [${task.status || 'unknown'}]`
      : '- Active task: No task selected',
    taskObjective ? `- Task objective: ${taskObjective}` : '- Task objective: Not specified',
    sourceDirectory ? `- Source of truth: ${sourceDirectory}` : '- Source of truth: Not configured',
    `- Approved Claude Code summary: ${normalizedSummary}`,
    '',
    'Objective',
    '- Continue the operator workflow from the reviewed Claude Code result.',
    '- Keep the next Claude pass bounded to the active project and task context.',
    '',
    'Constraints',
    '- Preserve current approval, source-of-truth, and write/apply safety rules.',
    '- Treat this as a reviewed Claude Code handoff, not a fresh freeform prompt.',
    '',
    'Safety and approval notes',
    normalizedOperatorNote ? `- Operator notes: ${normalizedOperatorNote}` : '- Operator notes: none'
  ];
  return lines.join('\n');
}

function isUserTerminalEntry(entry) {
  const type = String(entry?.type ?? '').trim().toLowerCase();
  return (
    type === 'operator' ||
    type === 'prompt' ||
    type === 'claude-approved' ||
    type === 'claude-code-approved' ||
    type === 'user' ||
    type.endsWith('.prompt')
  );
}

function getLatestThreadEntry(entries = [], role = 'agent') {
  const reversed = [...entries].reverse();
  if (role === 'user') {
    return reversed.find((entry) => isUserTerminalEntry(entry)) ?? null;
  }
  return reversed.find((entry) => !isUserTerminalEntry(entry)) ?? null;
}

function getTaskScopedThreadEntries(entries = [], taskId = '') {
  const normalizedTaskId = String(taskId ?? '').trim();
  if (!normalizedTaskId) {
    return entries;
  }
  return entries.filter((entry) => {
    const entryTaskId =
      entry?.taskId ??
      entry?.metadata?.taskId ??
      entry?.context?.taskId ??
      '';
    return String(entryTaskId).trim() === normalizedTaskId;
  });
}

const TEXT_FILE_NAME_PATTERN = /\.(txt|md|markdown|json|js|jsx|ts|tsx|css|scss|html|xml|yml|yaml|toml|ini|csv|log|sql|py|rb|go|rs|java|c|cpp|h|hpp|cs|sh|ps1)$/i;
const MAX_FILE_PAYLOAD_CHARS = 6000;

function isLikelyTextFile(file) {
  if (!file) {
    return false;
  }
  if (typeof file.type === 'string' && file.type.startsWith('text/')) {
    return true;
  }
  return TEXT_FILE_NAME_PATTERN.test(file.name || '');
}

async function buildAttachmentSummary(uploadedFiles = []) {
  if (!Array.isArray(uploadedFiles) || uploadedFiles.length === 0) {
    return '';
  }
  const attachmentBlocks = await Promise.all(
    uploadedFiles.map(async (file) => {
      if (!file?.name) {
        return '';
      }
      const header = [
        `File: ${file.name}`,
        file.type ? `Type: ${file.type}` : '',
        Number.isFinite(file.size) ? `Size: ${file.size} bytes` : ''
      ]
        .filter(Boolean)
        .join('\n');

      if (!isLikelyTextFile(file) || typeof file.text !== 'function') {
        return `${header}\nContent: binary or unsupported for inline preview.`;
      }

      try {
        const rawText = await file.text();
        const normalizedText = String(rawText ?? '').trim();
        if (!normalizedText) {
          return `${header}\nContent: empty text file.`;
        }
        const clippedText =
          normalizedText.length > MAX_FILE_PAYLOAD_CHARS
            ? `${normalizedText.slice(0, MAX_FILE_PAYLOAD_CHARS)}\n...[truncated]`
            : normalizedText;
        return `${header}\nContent:\n${clippedText}`;
      } catch (error) {
        return `${header}\nContent: unreadable in browser (${error.message || 'read failed'}).`;
      }
    })
  );

  const normalizedBlocks = attachmentBlocks.filter(Boolean);
  if (normalizedBlocks.length === 0) {
    return '';
  }
  return `Attached files:\n\n${normalizedBlocks.join('\n\n---\n\n')}`;
}

async function buildOperatorPayload(text = '', uploadedFiles = []) {
  const trimmedText = String(text ?? '').trim();
  const attachmentSummary = await buildAttachmentSummary(uploadedFiles);
  return [attachmentSummary, trimmedText].filter(Boolean).join('\n\n');
}

function normalizeThreadText(entry) {
  const directTextCandidates = [
    entry?.text,
    entry?.summary,
    entry?.prompt,
    entry?.message,
    entry?.payload?.text,
    entry?.payload?.summary,
    entry?.payload?.content
  ];
  const directText = directTextCandidates.find(
    (value) => typeof value === 'string' && value.trim()
  );
  if (directText) {
    return directText.trim();
  }
  if (entry?.payload && typeof entry.payload === 'object') {
    try {
      return JSON.stringify(entry.payload);
    } catch (error) {
      return '';
    }
  }
  return '';
}

function normalizeThreadHistory(history = [], agentId = 'agent') {
  if (!Array.isArray(history)) {
    return [];
  }
  return history.map((entry, index) => ({
    ...entry,
    id: entry?.id ?? `${agentId}-${index + 1}`,
    type: String(entry?.type ?? '').trim() || 'entry',
    text: normalizeThreadText(entry),
    timestamp: entry?.timestamp ?? '',
    correlationId: entry?.correlationId ?? ''
  }));
}

function createTerminalRuntimeState() {
  return {
    phase: 'idle',
    message: '',
    lastAction: '',
    updatedAt: ''
  };
}

function getTaskPlanState(task) {
  const metadata = task?.metadata ?? {};
  return {
    summary: String(metadata.currentPlanSummary ?? '').trim(),
    directive: String(metadata.currentPlanDirective ?? '').trim(),
    sourceTerminal: String(metadata.currentPlanSourceTerminal ?? '').trim(),
    updatedAt: String(metadata.currentPlanUpdatedAt ?? '').trim(),
    referenceEnabled: metadata.currentPlanReferenceEnabled !== false
  };
}

function buildPlanSummaryFromText(text = '') {
  const normalized = String(text ?? '').trim();
  if (!normalized) {
    return '';
  }
  const lines = normalized
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !/^current state$/i.test(line))
    .filter((line) => !/^objective$/i.test(line))
    .filter((line) => !/^constraints$/i.test(line))
    .filter((line) => !/^required outputs$/i.test(line))
    .filter((line) => !/^safety and approval notes$/i.test(line));
  return lines.slice(0, 4).join('\n');
}

function requiresOperatorInterjection(text = '') {
  const normalized = String(text ?? '').trim();
  if (!normalized) {
    return false;
  }
  return [
    /operator input required/i,
    /need user input/i,
    /need operator input/i,
    /awaiting operator/i,
    /please confirm/i,
    /need clarification/i,
    /which option/i,
    /what should/i
  ].some((pattern) => pattern.test(normalized));
}

function buildWriteProposalQueueEntries(tasks = []) {
  return tasks
    .filter((task) => task?.metadata?.pendingWriteProposal)
    .map((task) => {
      const proposal = task.metadata.pendingWriteProposal;
      return {
        id: `write-proposal:${task.id}`,
        taskId: task.id,
        taskTitle: task.title,
        requestType: 'apply',
        agent: proposal.agent || task.suggestedAgent || task.metadata?.suggestedAgent || 'claude-code',
        riskLevel:
          proposal.derivedRisk ||
          proposal.riskLevel ||
          proposal.approvalDetails?.riskLevel ||
          task.metadata?.riskLevel ||
          'medium',
        summary: proposal.summary || 'Pending write proposal',
        reason:
          proposal.approvalDetails?.reason ||
          'Structured file changes are staged and require explicit review before apply.',
        changeCount: Array.isArray(proposal.changes) ? proposal.changes.length : 0,
        selectedSourceFiles: Array.isArray(proposal.changes)
          ? proposal.changes.map((change) => change.filePath).filter(Boolean)
          : [],
        approvalDetails: proposal.approvalDetails || null
      };
    });
}

function resolveTaskTargetAgent(task) {
  return (
    task?.suggestedAgent ??
    task?.metadata?.suggestedAgent ??
    task?.agent ??
    'claude-code'
  );
}

export default function App() {















  const [wsState, setWsState] = useState('idle');
  const wsReconnectTimerRef = useRef(null);
  const wsReconnectAttemptsRef = useRef(0);















  const [stream, setStream] = useState([]);















  const [lastMessage, setLastMessage] = useState(null);















  const [selectedTask, setSelectedTask] = useState(initialTasks[0]);
  const [taskWorkbenchTab, setTaskWorkbenchTab] = useState('overview');
  const [taskActivityEntries, setTaskActivityEntries] = useState([]);
  const [taskActivityError, setTaskActivityError] = useState('');
  const [taskPreview, setTaskPreview] = useState(null);
  const [taskPreviewError, setTaskPreviewError] = useState('');
  const [taskWritePreview, setTaskWritePreview] = useState(null);
  const [taskWritePreviewLoading, setTaskWritePreviewLoading] = useState(false);
  const [taskWriteError, setTaskWriteError] = useState('');
  const [taskWriteStatus, setTaskWriteStatus] = useState('');
  const [taskRunNote, setTaskRunNote] = useState('');
  const [taskApprovalComment, setTaskApprovalComment] = useState('');
  const [taskLiveRunEnabled, setTaskLiveRunEnabled] = useState(true);
  const [taskModelOverrideSelection, setTaskModelOverrideSelection] = useState('');
  const [taskModelOverrideCustomModel, setTaskModelOverrideCustomModel] = useState('');
  const [taskModelOverrideReason, setTaskModelOverrideReason] = useState('');
  const [taskOverridesPinnedInput, setTaskOverridesPinnedInput] = useState('');
  const [taskOverridesExcludedInput, setTaskOverridesExcludedInput] = useState('');
  const [taskOverridesSaving, setTaskOverridesSaving] = useState(false);
  const [taskOverridesError, setTaskOverridesError] = useState('');
  const [taskRuns, setTaskRuns] = useState([]);
  const [taskRunComparison, setTaskRunComparison] = useState(null);
  const [taskRunComparisonError, setTaskRunComparisonError] = useState('');
  const [newTaskTemplateId, setNewTaskTemplateId] = useState('');
  const [recentTaskTemplateIds, setRecentTaskTemplateIds] = useState([]);
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskObjective, setNewTaskObjective] = useState('');
  const [newTaskNotes, setNewTaskNotes] = useState('');
  const [newTaskAgent, setNewTaskAgent] = useState('claude');
  const [newTaskModel, setNewTaskModel] = useState('');
  const [newTaskSaving, setNewTaskSaving] = useState(false);
  const [newTaskError, setNewTaskError] = useState('');








  const [mode, setMode] = useState('manual');
  const [projects, setProjects] = useState([]);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [projectsError, setProjectsError] = useState('');
  const [projectModalOpen, setProjectModalOpen] = useState(false);
  const [projectCreating, setProjectCreating] = useState(false);
  const [projectDeleting, setProjectDeleting] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [newProjectRoot, setNewProjectRoot] = useState('');
  const [newProjectError, setNewProjectError] = useState('');
  const [projectName, setProjectName] = useState('');

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    try {
      const stored = JSON.parse(window.localStorage.getItem(RECENT_TASK_TEMPLATES_STORAGE_KEY) ?? '[]');
      if (Array.isArray(stored)) {
        setRecentTaskTemplateIds(stored.filter((templateId) => getTaskTemplateById(templateId)).slice(0, 3));
      }
    } catch {
      setRecentTaskTemplateIds([]);
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    try {
      window.localStorage.setItem(
        RECENT_TASK_TEMPLATES_STORAGE_KEY,
        JSON.stringify(recentTaskTemplateIds.filter((templateId) => getTaskTemplateById(templateId)).slice(0, 3))
      );
    } catch {
      // Ignore local persistence failures; task creation still works without template history.
    }
  }, [recentTaskTemplateIds]);
  const [projectRootPath, setProjectRootPath] = useState('');








  const [sourceDirectory, setSourceDirectory] = useState('');
  const [extraSourceDirectories, setExtraSourceDirectories] = useState([]);
  const [extraSourceFiles, setExtraSourceFiles] = useState([]);
  const [extraSourceDirectoryInput, setExtraSourceDirectoryInput] = useState('');
  const [extraSourceFileInput, setExtraSourceFileInput] = useState('');








  const [directoryDirty, setDirectoryDirty] = useState(false);








  const [instructions, setInstructions] = useState('');








  const [directorySaving, setDirectorySaving] = useState(false);








  const [directoryError, setDirectoryError] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const directoryPickerRef = useRef(null);
  const projectRootPickerRef = useRef(null);
  const extraDirectoryPickerRef = useRef(null);
  const extraFilePickerRef = useRef(null);
  const [sourceInventory, setSourceInventory] = useState([]);
  const [sourceInventoryGroups, setSourceInventoryGroups] = useState([]);
  const [sourceInventoryPath, setSourceInventoryPath] = useState('');
  const [sourceInventoryMessage, setSourceInventoryMessage] = useState('');
  const [sourceInventoryLoading, setSourceInventoryLoading] = useState(false);
  const [sourceInventoryError, setSourceInventoryError] = useState('');
  const [sourcePreferences, setSourcePreferences] = useState(emptySourcePreferences);
  const [preferencesSaving, setPreferencesSaving] = useState(false);
  const [preferencesError, setPreferencesError] = useState('');
  const [modelRouting, setModelRouting] = useState({
    cheapModel: '',
    plannerDefaultModel: '',
    codexDefaultModel: '',
    escalationModel: '',
    escalationCap: 1
  });
  const [modelRoutingSaving, setModelRoutingSaving] = useState(false);
  const [modelRoutingError, setModelRoutingError] = useState('');
  const [clearedTaskIds, setClearedTaskIds] = useState([]);
  const [showClearedTasks, setShowClearedTasks] = useState(false);
  const [taskVisibilitySaving, setTaskVisibilitySaving] = useState(false);
  const [taskVisibilityError, setTaskVisibilityError] = useState('');
  const [liveTrialActions, setLiveTrialActions] = useState([]);
  const [liveTrialActionId, setLiveTrialActionId] = useState('');
  const [liveTrialTargetAgent, setLiveTrialTargetAgent] = useState('claude');
  const [liveTrialTaskId, setLiveTrialTaskId] = useState('');
  const [liveTrialOperatorNote, setLiveTrialOperatorNote] = useState('');
  const [liveTrialApprovalComment, setLiveTrialApprovalComment] = useState('');
  const [liveTrialPinnedInput, setLiveTrialPinnedInput] = useState('');
  const [liveTrialExcludedInput, setLiveTrialExcludedInput] = useState('');
  const [liveTrialApproved, setLiveTrialApproved] = useState(false);
  const [liveTrialLoading, setLiveTrialLoading] = useState(false);
  const [liveTrialError, setLiveTrialError] = useState('');
  const [liveTrialPreview, setLiveTrialPreview] = useState(null);
  const [liveTrialResult, setLiveTrialResult] = useState(null);








  const [remoteProject, setRemoteProject] = useState('default');















  const [remoteToken, setRemoteToken] = useState(defaultApiToken);















  const [remoteTasks, setRemoteTasks] = useState([]);















  const [remoteStatus, setRemoteStatus] = useState('');















  const [remoteError, setRemoteError] = useState('');















  const [remoteLoading, setRemoteLoading] = useState(false);















  const [modeUpdating, setModeUpdating] = useState(false);







  const [statusInfo, setStatusInfo] = useState(null);







  const [statusLoading, setStatusLoading] = useState(false);







  const [statusError, setStatusError] = useState('');















  const [timelineEntries, setTimelineEntries] = useState([]);















  const [timelineFilters, setTimelineFilters] = useState({ taskId: '', correlationId: '', outcome: '', eventType: '' });















  const [timelineLoading, setTimelineLoading] = useState(false);















  const [selectedView, setSelectedView] = useState('home');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [timelineError, setTimelineError] = useState('');
  const [approvalQueue, setApprovalQueue] = useState([]);
  const [approvalQueueLoading, setApprovalQueueLoading] = useState(false);
  const [approvalQueueError, setApprovalQueueError] = useState('');
  const [approvalFilters, setApprovalFilters] = useState({
    riskLevel: '',
    task: '',
    agent: '',
    requestType: ''
  });
  const [chatEntries, setChatEntries] = useState(agentStreams.claude);
  const [chatLoading, setChatLoading] = useState(false);
  const [chatSyncError, setChatSyncError] = useState('');
  const [codexEntries, setCodexEntries] = useState(agentStreams['claude-code']);
  const [codexLoading, setCodexLoading] = useState(false);
  const [codexSyncError, setCodexSyncError] = useState('');
  const taskScopedChatEntries = useMemo(
    () => getTaskScopedThreadEntries(chatEntries, selectedTask?.id),
    [chatEntries, selectedTask?.id]
  );
  const taskScopedCodexEntries = useMemo(
    () => getTaskScopedThreadEntries(codexEntries, selectedTask?.id),
    [codexEntries, selectedTask?.id]
  );
  const displayChatEntries =
    selectedTask?.id && taskScopedChatEntries.length > 0 ? taskScopedChatEntries : chatEntries;
  const displayCodexEntries =
    selectedTask?.id && taskScopedCodexEntries.length > 0 ? taskScopedCodexEntries : codexEntries;
  const chatLatestEntryId = displayChatEntries.at(-1)?.id;
  const codexLatestEntryId = displayCodexEntries.at(-1)?.id;
  const latestChatUserEntry = getLatestThreadEntry(displayChatEntries, 'user');
  const latestChatAgentEntry = getLatestThreadEntry(displayChatEntries, 'agent');
  const latestCodexUserEntry = getLatestThreadEntry(displayCodexEntries, 'user');
  const latestCodexAgentEntry = getLatestThreadEntry(displayCodexEntries, 'agent');
  const [freshestStream, setFreshestStream] = useState('claude');

  useEffect(() => {
    setFreshestStream('claude');
  }, [chatEntries]);

  useEffect(() => {
    setFreshestStream('claude-code');
  }, [codexEntries]);

  const freshestSourceLabel = freshestStream === 'claude' ? 'Claude' : 'Claude Code';
  const selectedLiveTrialConfig =
    liveTrialActions.find((entry) => entry.id === liveTrialActionId) ?? liveTrialActions[0] ?? null;
  const pendingWriteProposal = selectedTask?.metadata?.pendingWriteProposal ?? null;
  const taskApprovalDetails =
    taskPreview?.approvalDetails ??
    pendingWriteProposal?.approvalDetails ??
    selectedTask?.metadata?.pendingApproval ??
    null;
  const activeProjectEntry = useMemo(
    () => projects.find((entry) => entry.slug === remoteProject) ?? null,
    [projects, remoteProject]
  );
  const activeProjectLabel = projectName || activeProjectEntry?.name || remoteProject || 'No project selected';
  const selectedTaskTargetAgent = resolveTaskTargetAgent(selectedTask);
  const taskRunLiveSummary = statusInfo?.liveRunSummary ?? {};
  const taskRunLiveAvailable =
    selectedTaskTargetAgent === 'claude'
      ? Boolean(taskRunLiveSummary.enabled && taskRunLiveSummary.plannerEnabled)
      : selectedTaskTargetAgent === 'claude-code'
        ? Boolean(taskRunLiveSummary.enabled && taskRunLiveSummary.executorEnabled)
        : false;
  const taskRunLiveProfile =
    selectedTaskTargetAgent === 'claude'
      ? taskRunLiveSummary.plannerProfile ?? 'planner'
      : taskRunLiveSummary.executorProfile ?? 'executor';
  const taskRunLiveModel =
    selectedTaskTargetAgent === 'claude'
      ? taskRunLiveSummary.plannerModel ?? ''
      : taskRunLiveSummary.executorModel ?? '';
  const effectiveSourceDirectory = statusInfo?.memorySummary?.sourceDirectory || sourceDirectory;
  const recentChatEntries = displayChatEntries;
  const recentCodexEntries = displayCodexEntries;
  const latestActivityEntries = timelineEntries.slice(0, 8);

  const [activeTerminal, setActiveTerminal] = useState('claude');
  const [operatorInput, setOperatorInput] = useState('');
  const [uploadedFiles, setUploadedFiles] = useState([]);
  const [chatControlMessage, setChatControlMessage] = useState('');
  const [codexControlMessage, setCodexControlMessage] = useState('');
  const [reviewStage, setReviewStage] = useState(null);
  const [projectControlsMinimized, setProjectControlsMinimized] = useState(false);
  const [operatorShellMinimized, setOperatorShellMinimized] = useState(false);
  const [planReferenceEnabled, setPlanReferenceEnabled] = useState(true);
  const [terminalRuntime, setTerminalRuntime] = useState({
    claude: createTerminalRuntimeState(),
    'claude-code': createTerminalRuntimeState()
  });
  const remoteProjectRef = useRef(remoteProject);
  const projectListEpochRef = useRef(0);
  const activeControlMessage =
    activeTerminal === 'claude'
      ? chatControlMessage || 'Claude terminal selected.'
      : codexControlMessage || 'Claude Code terminal selected.';
  const currentTaskLabel = selectedTask?.title || 'No task selected';
  const currentTaskPlan = getTaskPlanState(selectedTask);
  const currentTaskModelRouting = useMemo(() => {
    const route = taskPreview?.modelRouting ?? selectedTask?.metadata?.modelRouting ?? null;
    if (!route) {
      return null;
    }
    return {
      ...route,
      agent: selectedTaskTargetAgent,
      reasonCategory: String(route.reasonCategory ?? '').trim(),
      evidence: Array.isArray(route.evidence) ? route.evidence : []
    };
  }, [selectedTask?.metadata?.modelRouting, selectedTaskTargetAgent, taskPreview?.modelRouting]);
  const taskModelOverrideOptions = useMemo(() => {
    const candidates = [
      modelRouting.cheapModel,
      modelRouting.plannerDefaultModel,
      modelRouting.codexDefaultModel,
      modelRouting.escalationModel,
      statusInfo?.liveRunSummary?.plannerModel,
      statusInfo?.liveRunSummary?.executorModel,
      currentTaskModelRouting?.defaultModel,
      currentTaskModelRouting?.selectedModel
    ]
      .map((value) => String(value ?? '').trim())
      .filter(Boolean);
    return [...new Set(candidates)];
  }, [currentTaskModelRouting?.defaultModel, currentTaskModelRouting?.selectedModel, modelRouting, statusInfo?.liveRunSummary]);
  const buildTaskModelOverridePayload = () => {
    const selectedValue =
      taskModelOverrideSelection === '__custom__'
        ? taskModelOverrideCustomModel
        : taskModelOverrideSelection;
    const model = String(selectedValue ?? '').trim();
    if (!model) {
      return null;
    }
    return {
      model,
      reason: String(taskModelOverrideReason ?? '').trim() || 'Operator requested a one-off task model override.'
    };
  };
  const activeTerminalCanOverrideTaskModel =
    Boolean(selectedTask?.id) && activeTerminal === selectedTaskTargetAgent;
  const operatorInterjectionRequired = useMemo(() => {
    const latestAgentText =
      activeTerminal === 'claude' ? latestChatAgentEntry?.text : latestCodexAgentEntry?.text;
    return requiresOperatorInterjection(latestAgentText);
  }, [activeTerminal, latestChatAgentEntry?.text, latestCodexAgentEntry?.text]);
  const currentTaskExecutionAlert = useMemo(() => {
    if (!selectedTask) {
      return null;
    }

    const metadata = selectedTask.metadata ?? {};
    const writeSummary = buildExecutionWriteSummary({ metadata });
    const lastFailureReason =
      metadata.writeFailureReason ||
      metadata.lastExecutionFailureReason ||
      metadata.failureReason ||
      metadata.lastExecutionSummary ||
      '';

    if (metadata.executionClassification === 'advisory_drift') {
      return {
        label: 'Execution blocked',
        summary: 'Claude Code returned advice only',
        detail:
          lastFailureReason ||
          'No file changes, commands, or write proposal were recorded for the latest Claude Code run.',
        tone: 'rose'
      };
    }

    if (metadata.executionClassification === 'permission_failure') {
      const detail = writeSummary?.detail || lastFailureReason;
      const writeBlocked =
        /read-only sandbox|workspace-write|sandbox blocked|could not write inside the configured workspace/i.test(
          detail
        ) || metadata.executionFailureClassification === 'workspace_write_blocked';
      const trustBlocked =
        /trusted workspace|not trusted|git[- ]repo check|repository check|not a git repository/i.test(detail) ||
        metadata.executionFailureClassification === 'workspace_not_trusted' ||
        metadata.executionFailureClassification === 'git_repo_check_blocked';
      return {
        label: 'Permission blocked',
        summary: writeBlocked
          ? 'Workspace write blocked'
          : trustBlocked
            ? 'Workspace trust blocked'
            : 'Claude Code credential cannot access required models',
        detail:
          detail ||
          (writeBlocked
            ? 'The local Claude Code runtime launched in a read-only sandbox instead of workspace-write.'
            : trustBlocked
              ? 'The local Claude Code runtime blocked the workspace because trust or repository checks failed.'
              : 'The active Anthropic credential is missing required model access for Claude Code execution.'),
        tone: 'rose'
      };
    }

    if (pendingWriteProposal) {
      return {
        label: 'Decision pending',
        summary: 'Write proposal staged',
        detail: `${pendingWriteProposal.changes?.length ?? 0} file change${pendingWriteProposal.changes?.length === 1 ? '' : 's'} waiting for review and apply confirmation.`,
        tone: 'amber'
      };
    }

    if (metadata.operatorActionRequired || metadata.operatorInterjectionRequired || operatorInterjectionRequired) {
      return {
        label: 'Operator action',
        summary: 'Input required before next handoff',
        detail:
          metadata.operatorInterjectionReason ||
          `${getTerminalLabel(activeTerminal)} requested technical clarification before the next run.`,
        tone: 'amber'
      };
    }

    if (metadata.executionMode === 'analysis_only') {
      return {
        label: 'Analysis only',
        summary: 'No implementation evidence recorded',
        detail: metadata.lastExecutionSummary || 'This execution path produced guidance only.',
        tone: 'slate'
      };
    }

    return null;
  }, [activeTerminal, operatorInterjectionRequired, pendingWriteProposal, selectedTask]);
  const activeReviewStage =
    reviewStage?.source === activeTerminal
      ? reviewStage
      : null;

  useEffect(() => {
    remoteProjectRef.current = remoteProject;
  }, [remoteProject]);

  useEffect(() => {
    setTaskLiveRunEnabled(Boolean(taskRunLiveAvailable));
  }, [remoteProject, selectedTask?.id, taskRunLiveAvailable]);

  useEffect(() => {
    setPlanReferenceEnabled(currentTaskPlan.referenceEnabled);
  }, [currentTaskPlan.referenceEnabled, selectedTask?.id]);

  useEffect(() => {
    setTaskModelOverrideSelection('');
    setTaskModelOverrideCustomModel('');
    setTaskModelOverrideReason('');
  }, [selectedTask?.id]);

  useEffect(() => {
    if (!selectedTask?.id || !currentTaskPlan.directive) {
      return;
    }
    if (currentTaskPlan.referenceEnabled === planReferenceEnabled) {
      return;
    }
    persistTaskMetadata({
      currentPlanReferenceEnabled: planReferenceEnabled
    }).catch((error) => {
      console.error('[task-plan] failed to persist plan reference toggle', error);
    });
  }, [currentTaskPlan.directive, currentTaskPlan.referenceEnabled, planReferenceEnabled, selectedTask?.id]);
































  const wsUrl = (import.meta.env.VITE_WS_URL ?? wsFallback).replace(/\/+$/, '');































  useEffect(() => {
    let isUnmounted = false;
    let socket = null;

    const clearReconnectTimer = () => {
      if (wsReconnectTimerRef.current) {
        clearTimeout(wsReconnectTimerRef.current);
        wsReconnectTimerRef.current = null;
      }
    };

    const scheduleReconnect = () => {
      if (isUnmounted) {
        return;
      }
      clearReconnectTimer();
      wsReconnectAttemptsRef.current += 1;
      const delay = Math.min(1000 * 2 ** (wsReconnectAttemptsRef.current - 1), 15000);
      setWsState('retrying');
      wsReconnectTimerRef.current = setTimeout(() => {
        wsReconnectTimerRef.current = null;
        connect();
      }, delay);
    };

    const connect = () => {
      if (isUnmounted) {
        return;
      }
      setWsState('connecting');
      try {
        socket = new WebSocket(wsUrl);
      } catch (error) {
        setWsState('error');
        scheduleReconnect();
        return;
      }

      socket.addEventListener('open', () => {
        wsReconnectAttemptsRef.current = 0;
        setWsState('open');
      });

      socket.addEventListener('close', () => {
        if (isUnmounted) {
          return;
        }
        setWsState('closed');
        scheduleReconnect();
      });

      socket.addEventListener('error', () => {
        if (isUnmounted) {
          return;
        }
        setWsState('error');
      });

      socket.addEventListener('message', (event) => {
        const payload = event.data;
        setLastMessage(payload);
        setStream((prev) => [
          { id: crypto.randomUUID(), payload, time: new Date().toLocaleTimeString() },
          ...prev
        ].slice(0, 8));

        // Route agent prompt/response events directly into the terminal entry lists
        // so the terminal updates live without waiting for a manual thread fetch.
        try {
          const parsed = JSON.parse(payload);
          const evType = String(parsed?.type ?? parsed?.eventType ?? '').toLowerCase();
          const lane = String(parsed?.agent ?? parsed?.lane ?? parsed?.source ?? '').toLowerCase();
          const isPromptEv = evType.includes('prompt');
          const isResponseEv = evType.includes('response') || evType.includes('summary');
          if (isPromptEv || isResponseEv) {
            const entry = {
              id: parsed.id ?? crypto.randomUUID(),
              type: isPromptEv ? 'prompt' : 'response',
              text: normalizeThreadText(parsed),
              timestamp: parsed.timestamp ?? new Date().toISOString(),
              taskId: parsed.taskId ?? parsed.metadata?.taskId ?? ''
            };
            const isCodexLane = lane === 'claude-code' || lane === 'codex';
            if (isCodexLane) {
              setCodexEntries((prev) => [...prev, entry]);
            } else {
              setChatEntries((prev) => [...prev, entry]);
            }
          }
        } catch {
          // Non-JSON payload — already stored in stream above, skip terminal routing.
        }
      });
    };

    connect();

    return () => {
      isUnmounted = true;
      clearReconnectTimer();
      if (socket) {
        try {
          socket.close();
        } catch {
          // Ignore close errors during teardown.
        }
      }
    };
  }, [wsUrl]);































  const activeTasks = useMemo(() => (remoteTasks.length > 0 ? remoteTasks : initialTasks), [remoteTasks]);
  const writeProposalQueueEntries = useMemo(
    () => buildWriteProposalQueueEntries(remoteTasks),
    [remoteTasks]
  );
  const clearedTaskIdSet = useMemo(() => new Set(clearedTaskIds), [clearedTaskIds]);
  const visibleActiveTasks = useMemo(
    () =>
      showClearedTasks
        ? activeTasks
        : activeTasks.filter((task) => !clearedTaskIdSet.has(task.id)),
    [activeTasks, clearedTaskIdSet, showClearedTasks]
  );
  const clearedActiveTaskCount = useMemo(
    () => activeTasks.filter((task) => clearedTaskIdSet.has(task.id)).length,
    [activeTasks, clearedTaskIdSet]
  );
  const nextActionCard = useMemo(() => {
    if (!effectiveSourceDirectory) {
      return {
        title: 'Set the source of truth first',
        description: 'Open Settings and save the project source directory before running tasks.',
        view: 'settings',
        actionLabel: 'Open Settings'
      };
    }
    if (approvalQueue.length > 0) {
      return {
        title: 'Review pending decisions',
        description: `${approvalQueue.length} run${approvalQueue.length === 1 ? '' : 's'} still need an operator decision.`,
        view: 'approvals',
        actionLabel: 'Open Review Queue'
      };
    }
    if (writeProposalQueueEntries.length > 0) {
      return {
        title: 'Review pending write proposals',
        description: `${writeProposalQueueEntries.length} staged write proposal${writeProposalQueueEntries.length === 1 ? '' : 's'} are waiting for review before apply.`,
        view: 'approvals',
        actionLabel: 'Open Review Queue'
      };
    }
    if (!showClearedTasks && clearedActiveTaskCount > 0 && visibleActiveTasks.length === 0) {
      return {
        title: 'Review cleared tasks or sync a new queue',
        description: `${clearedActiveTaskCount} failed or rejected task${clearedActiveTaskCount === 1 ? '' : 's'} are hidden from the active workbench. Open Tasks to show them again or sync fresh work.`,
        view: 'tasks',
        actionLabel: 'Open Tasks'
      };
    }
    const pendingTask = visibleActiveTasks.find((task) => task.status === 'pending');
    if (pendingTask) {
      return {
        title: 'Finish the next draft task',
        description: `${pendingTask.title} still needs to be made ready and approved before it can run.`,
        view: 'tasks',
        actionLabel: 'Open Tasks'
      };
    }
    if (visibleActiveTasks.length > 0) {
      return {
        title: 'Preview the current task package',
        description: 'Use the Tasks workbench to inspect context, then preview or run the selected task.',
        view: 'tasks',
        actionLabel: 'Open Tasks'
      };
    }
    return {
      title: 'Configure execution tools',
      description: 'If the source directory is configured, use Settings only when you need direct execution controls outside the main task flow.',
      view: 'settings',
      actionLabel: 'Open Settings'
    };
  }, [
    effectiveSourceDirectory,
    approvalQueue.length,
    writeProposalQueueEntries.length,
    visibleActiveTasks,
    showClearedTasks,
    clearedActiveTaskCount
  ]);

  useEffect(() => {
    setTaskWorkbenchTab('overview');
    setTaskWritePreview(null);
    setTaskWriteError('');
    setTaskWriteStatus('');
  }, [selectedTask?.id]);

  useEffect(() => {
    if (showClearedTasks) {
      if (!selectedTask && visibleActiveTasks.length > 0) {
        setSelectedTask(visibleActiveTasks[0]);
      }
      return;
    }

    if (!selectedTask) {
      if (visibleActiveTasks.length > 0) {
        setSelectedTask(visibleActiveTasks[0]);
      }
      return;
    }

    const selectedStillExists = activeTasks.some((task) => task.id === selectedTask.id);
    const selectedIsHidden = clearedTaskIdSet.has(selectedTask.id);
    if (!selectedStillExists || selectedIsHidden) {
      setSelectedTask(visibleActiveTasks[0] ?? null);
    }
  }, [
    activeTasks,
    clearedTaskIdSet,
    selectedTask,
    showClearedTasks,
    visibleActiveTasks
  ]);































  const handleModeToggle = async (nextMode) => {















    setModeUpdating(true);















    try {















      const response = await fetch(`${apiBaseUrl}/mode`, {















        method: 'POST',















        headers: authHeaders({ 'Content-Type': 'application/json' }),















        body: JSON.stringify({ mode: nextMode })















      });















      if (!response.ok) {















        throw new Error(await response.text());















      }















      setMode(nextMode);















      setRemoteStatus(`Mode set to ${nextMode}`);















    } catch (error) {















      if (remoteProjectRef.current !== projectAtStart) {
        return;
      }
      setRemoteError(error.message);















    } finally {















      setModeUpdating(false);















    }















  };































  useEffect(() => {
    fetchProjects();
  }, [remoteToken]);

  useEffect(() => {
    if (!projectsError || projects.length > 0 || projectsLoading) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      fetchProjects();
    }, 3000);
    return () => window.clearTimeout(timer);
  }, [projectsError, projects.length, projectsLoading, remoteToken]);

  useEffect(() => {
    fetchRemoteTasks();
  }, [remoteProject, remoteToken]);















  useEffect(() => {















    fetchTimeline();















  }, [remoteProject, remoteToken, timelineFilters.taskId, timelineFilters.correlationId, timelineFilters.outcome, timelineFilters.eventType]);







  useEffect(() => {







    fetchStatus();







  }, [remoteProject, remoteToken]);

  useEffect(() => {
    fetchProjectMemory();
  }, [remoteProject, remoteToken]);

  useEffect(() => {
    fetchChatThread();
    fetchCodexThread();
  }, [remoteProject]);

































  const authHeaders = (headers = {}) => {















    const token = remoteToken || defaultApiToken;















    if (!token) {















      return headers;















    }















    return { ...headers, 'X-Orchestrator-Token': token };















  };































  const resetProjectScopedUiState = () => {
    setRemoteTasks([]);
    setSelectedTask(initialTasks[0]);
    setTaskActivityEntries([]);
    setTaskActivityError('');
    setTaskPreview(null);
    setTaskPreviewError('');
    setTaskWritePreview(null);
    setTaskWriteError('');
    setTaskWriteStatus('');
    setTaskRunComparison(null);
    setTaskRunComparisonError('');
    setTaskRuns([]);
    setTaskRunNote('');
    setTaskApprovalComment('');
    setTaskModelOverrideSelection('');
    setTaskModelOverrideCustomModel('');
    setTaskModelOverrideReason('');
    setTaskOverridesPinnedInput('');
    setTaskOverridesExcludedInput('');
    setTaskOverridesError('');
    setTaskOverridesSaving(false);
    setChatEntries(agentStreams.claude);
    setCodexEntries(agentStreams['claude-code']);
    setChatControlMessage('');
    setCodexControlMessage('');
    setTerminalRuntime({
      claude: createTerminalRuntimeState(),
      'claude-code': createTerminalRuntimeState()
    });
    setActiveTerminal('claude');
    setOperatorInput('');
    setUploadedFiles([]);
    setReviewStage(null);
    setPlanReferenceEnabled(true);
    setLiveTrialPreview(null);
    setLiveTrialResult(null);
    setLiveTrialError('');
    setLiveTrialTaskId('');
    setLiveTrialOperatorNote('');
    setLiveTrialApprovalComment('');
    setLiveTrialPinnedInput('');
    setLiveTrialExcludedInput('');
    setLiveTrialApproved(false);
    setStatusInfo(null);
    setStatusError('');
    setTimelineEntries([]);
    setTimelineError('');
    setApprovalQueue([]);
    setApprovalQueueError('');
    setProjectName('');
    setProjectRootPath('');
    setSourceDirectory('');
    setExtraSourceDirectories([]);
    setExtraSourceFiles([]);
    setExtraSourceDirectoryInput('');
    setExtraSourceFileInput('');
    setDirectoryDirty(false);
    setDirectoryError('');
    setSourcePreferences(emptySourcePreferences);
    setModelRouting({
      cheapModel: '',
      plannerDefaultModel: '',
      codexDefaultModel: '',
      escalationModel: '',
      escalationCap: 1
    });
    setModelRoutingError('');
    setClearedTaskIds([]);
    setShowClearedTasks(false);
    setTaskVisibilitySaving(false);
    setTaskVisibilityError('');
    setSourceInventory([]);
    setSourceInventoryGroups([]);
    setSourceInventoryPath('');
    setSourceInventoryMessage('');
    setSourceInventoryError('');
  };

  const fetchProjects = async () => {
    const requestEpoch = projectListEpochRef.current;
    setProjectsLoading(true);
    setProjectsError('');
    try {
      const response = await fetch(`${apiBaseUrl}/projects`, {
        headers: authHeaders()
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.error || `Unable to load projects (${response.status})`);
      }
      if (projectListEpochRef.current !== requestEpoch) {
        return;
      }
      const nextProjects = Array.isArray(payload.projects) ? payload.projects : [];
      setProjects(nextProjects);
      if (payload.activeProject && payload.activeProject !== remoteProject) {
        resetProjectScopedUiState();
        setRemoteProject(payload.activeProject);
      } else if (!payload.activeProject && !remoteProject && nextProjects[0]?.slug) {
        resetProjectScopedUiState();
        setRemoteProject(nextProjects[0].slug);
      }
    } catch (error) {
      setProjectsError(error.message || 'Unable to load projects.');
    } finally {
      setProjectsLoading(false);
    }
  };

  const fetchProjectMemory = async () => {
    if (!remoteProject) {
      setClearedTaskIds([]);
      setTaskVisibilityError('');
      return;
    }
    const projectAtStart = remoteProject;

    try {
      setTaskVisibilityError('');
      const response = await fetch(`${apiBaseUrl}/projects/${remoteProject}/memory`, {
        headers: authHeaders()
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.error || `Unable to load project memory (${response.status})`);
      }
      if (remoteProjectRef.current !== projectAtStart) {
        return;
      }
      setClearedTaskIds(extractClearedTaskIds(payload.memory));
    } catch (error) {
      if (remoteProjectRef.current !== projectAtStart) {
        return;
      }
      setTaskVisibilityError(error.message || 'Unable to load task visibility state.');
      setClearedTaskIds([]);
    }
  };

  const getSourcePreferenceKey = (entry) =>
    entry?.preferenceKey || entry?.displayPath || entry?.name || '';

  const fetchChatThread = async () => {
    if (!remoteProject) {
      setChatEntries(agentStreams.claude);
      setChatSyncError('Select a project to load Claude history.');
      return;
    }
    const projectAtStart = remoteProject;
    setChatLoading(true);
    setChatSyncError('');
    try {
      const encodedProject = encodeURIComponent(remoteProject);
      const response = await fetch(`${apiBaseUrl}/agents/claude/thread/${encodedProject}`, {
        headers: authHeaders()
      });
      if (!response.ok) {
        throw new Error(await response.text());
      }
      const payload = await response.json();
      if (remoteProjectRef.current !== projectAtStart) {
        return;
      }
      setChatEntries(normalizeThreadHistory(payload.thread?.history ?? [], 'claude'));
    } catch (error) {
      if (remoteProjectRef.current !== projectAtStart) {
        return;
      }
      console.error('[chat-thread] sync failed', error);
      setChatSyncError(error.message || 'Unable to load Claude thread');
    } finally {
      if (remoteProjectRef.current === projectAtStart) {
        setChatLoading(false);
      }
    }
  };

  const fetchCodexThread = async () => {
    if (!remoteProject) {
      setCodexEntries(agentStreams['claude-code']);
      setCodexSyncError('Select a project to load Claude Code history.');
      return;
    }
    const projectAtStart = remoteProject;
    setCodexLoading(true);
    setCodexSyncError('');
    try {
      const encodedProject = encodeURIComponent(remoteProject);
      const response = await fetch(`${apiBaseUrl}/agents/claude-code/thread/${encodedProject}`, {
        headers: authHeaders()
      });
      if (!response.ok) {
        throw new Error(await response.text());
      }
      const payload = await response.json();
      if (remoteProjectRef.current !== projectAtStart) {
        return;
      }
      setCodexEntries(normalizeThreadHistory(payload.thread?.history ?? [], 'claude-code'));
    } catch (error) {
      if (remoteProjectRef.current !== projectAtStart) {
        return;
      }
      console.error('[claude-code-thread] sync failed', error);
      setCodexSyncError(error.message || 'Unable to load Claude Code thread');
    } finally {
      if (remoteProjectRef.current === projectAtStart) {
        setCodexLoading(false);
      }
    }
  };

  const appendCodexEntry = async (text, type = 'operator') => {
    if (!remoteProject) {
      return null;
    }
    const response = await fetch(`${apiBaseUrl}/projects/${remoteProject}/claude-code-thread`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ text, type })
    });
    if (!response.ok) {
      throw new Error(await response.text());
    }
    return response.json();
  };

  const appendChatEntry = async (text, type = 'operator') => {
    if (!remoteProject) {
      return null;
    }
    const response = await fetch(`${apiBaseUrl}/projects/${remoteProject}/claude-thread`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ text, type })
    });
    if (!response.ok) {
      throw new Error(await response.text());
    }
    return response.json();
  };

  const fetchRemoteTasks = async () => {















    if (!remoteProject) {















      return;















    }

    const projectAtStart = remoteProject;















    setRemoteLoading(true);















    setRemoteError('');















    setRemoteStatus('Syncing remote queue...');















    try {















      const response = await fetch(`${apiBaseUrl}/projects/${remoteProject}/tasks`, {















        headers: authHeaders()















      });















      if (!response.ok) {















        throw new Error(await response.text());















      }















      const payload = await response.json();
      if (remoteProjectRef.current !== projectAtStart) {
        return;
      }















      setRemoteTasks(payload.tasks ?? []);
      setSelectedTask((previous) => {
        const nextTasks = payload.tasks ?? [];
        if (nextTasks.length === 0) {
          return initialTasks[0];
        }
        return nextTasks.find((task) => task.id === previous?.id) ?? nextTasks[0];
      });















      setRemoteStatus(`Loaded ${payload.tasks?.length ?? 0} tasks`);







      await fetchStatus();















    } catch (error) {















      if (remoteProjectRef.current !== projectAtStart) {
        return;
      }
      setRemoteError(error.message);















    } finally {















      if (remoteProjectRef.current === projectAtStart) {
        setRemoteLoading(false);
      }















    }















  };































  const fetchStatus = async () => {







    if (!remoteProject) {







      setStatusInfo(null);







      setStatusError('');







      return;







    }

    const projectAtStart = remoteProject;

    setStatusLoading(true);







    setStatusError('');







    try {







      const query = new URLSearchParams({ project: remoteProject }).toString();







      const response = await fetch(`${apiBaseUrl}/status?${query}`, {







        headers: authHeaders()







      });







      if (!response.ok) {







        throw new Error(await response.text());







      }







      const payload = await response.json();
      if (remoteProjectRef.current !== projectAtStart) {
        return;
      }
      const storedDirectory = payload?.memorySummary?.sourceDirectory ?? '';
      setProjectName(payload?.memorySummary?.projectName ?? '');
      setProjectRootPath(payload?.memorySummary?.projectRoot ?? '');
      setExtraSourceDirectories(
        Array.isArray(payload?.memorySummary?.extraSourceDirectories)
          ? payload.memorySummary.extraSourceDirectories
          : []
      );
      setExtraSourceFiles(
        Array.isArray(payload?.memorySummary?.extraSourceFiles)
          ? payload.memorySummary.extraSourceFiles
          : []
      );
      if (!directoryDirty) {
        setSourceDirectory(storedDirectory);
      }








      const memoryPreferences = payload?.memorySummary?.sourcePreferences ?? {};
      const routingPolicy = payload?.modelRoutingPolicy ?? {};

      setSourcePreferences({

        pinned: Array.isArray(memoryPreferences.pinned) ? memoryPreferences.pinned : [],

        excluded: Array.isArray(memoryPreferences.excluded) ? memoryPreferences.excluded : []

      });
      setModelRouting({
        cheapModel: routingPolicy.cheapModel ?? '',
        plannerDefaultModel: routingPolicy.plannerDefaultModel ?? '',
        codexDefaultModel: routingPolicy.codexDefaultModel ?? '',
        escalationModel: routingPolicy.escalationModel ?? '',
        escalationCap: Number.isFinite(Number(routingPolicy.escalationCap))
          ? Number(routingPolicy.escalationCap)
          : 1
      });
      setModelRoutingError('');







      setStatusInfo(payload);







    } catch (error) {







      if (remoteProjectRef.current !== projectAtStart) {
        return;
      }
      setStatusError(error.message);







      setStatusInfo(null);







    } finally {







      if (remoteProjectRef.current === projectAtStart) {
        setStatusLoading(false);
      }







    }







  };















  const submitRemoteAction = async (path, options = {}) => {
    const projectAtStart = remoteProjectRef.current;
    setRemoteStatus(`Sending request to ${path}`);
    let success = true;
    try {
      const response = await fetch(path, options);
      if (!response.ok) {
        throw new Error(await response.text());
      }
      setRemoteStatus('Remote operation succeeded');
      await fetchRemoteTasks();
      await fetchStatus();
      await fetchTimeline();
      if (selectedView === 'approvals') {
        await fetchApprovalQueue();
      }
    } catch (error) {
      if (remoteProjectRef.current !== projectAtStart) {
        return;
      }
      setRemoteError(error.message);
      success = false;
    }
    return success;
  };

  const resolvePickedDirectory = (files) => {
    if (!files || files.length === 0) {
      return '';
    }
    const [firstFile] = files;
    if (typeof firstFile?.path === 'string' && firstFile.path.trim()) {
      const absolutePath = firstFile.path.trim();
      const windowsAbsolute = /^[a-zA-Z]:[\\/]/.test(absolutePath);
      const uncAbsolute = absolutePath.startsWith('\\\\');
      const unixAbsolute = absolutePath.startsWith('/');
      if (windowsAbsolute || uncAbsolute || unixAbsolute) {
        return absolutePath.replace(/[\\/][^\\/]+$/, '');
      }
    }
    return '';
  };

  const handleDirectoryPick = (event) => {
    const files = Array.from(event.target.files ?? []);
    const pickedDirectory = resolvePickedDirectory(files);
    if (!pickedDirectory) {
      setDirectoryError('Picker did not provide an absolute directory path. Enter the path manually.');
      return;
    }
    setSourceDirectory(pickedDirectory);
    setDirectoryDirty(true);
    setDirectoryError('');
    event.target.value = '';
  };

  const openDirectoryPicker = () => {
    directoryPickerRef.current?.click();
  };

  const resolvePickedFilePath = (files) => {
    if (!files || files.length === 0) {
      return '';
    }
    const [firstFile] = files;
    if (typeof firstFile?.path === 'string' && firstFile.path.trim()) {
      return firstFile.path.trim();
    }
    return '';
  };

  const fetchSourceDirectoryInventory = async () => {
    if (!remoteProject) {
      setSourceInventory([]);
      setSourceInventoryGroups([]);
      setSourceInventoryPath('');
      setSourceInventoryMessage('Select a project to load source directory inventory.');
      setSourceInventoryError('');
      return;
    }

    const projectAtStart = remoteProject;

    setSourceInventoryLoading(true);
    setSourceInventoryError('');

    try {
      const response = await fetch(`${apiBaseUrl}/projects/${remoteProject}/source-directory/inventory`, {
        headers: authHeaders()
      });
      const payload = await response.json().catch(() => ({}));
      if (remoteProjectRef.current !== projectAtStart) {
        return;
      }

      setSourceInventory(Array.isArray(payload.inventory) ? payload.inventory : []);
      setSourceInventoryGroups(Array.isArray(payload.inventoryGroups) ? payload.inventoryGroups : []);
      setSourceInventoryPath(payload.resolvedPath || payload.sourceDirectory || '');
      setSourceInventoryMessage(payload.message || '');
      setProjectRootPath(payload.projectRoot || projectRootPath || '');
      setExtraSourceDirectories(
        Array.isArray(payload.extraSourceDirectories) ? payload.extraSourceDirectories : []
      );
      setExtraSourceFiles(Array.isArray(payload.extraSourceFiles) ? payload.extraSourceFiles : []);

      if (!response.ok) {
        setSourceInventoryError(payload.error || payload.message || `Unable to load inventory (${response.status})`);
      }
    } catch (error) {
      if (remoteProjectRef.current !== projectAtStart) {
        return;
      }
      setSourceInventory([]);
      setSourceInventoryGroups([]);
      setSourceInventoryPath('');
      setSourceInventoryMessage('');
      setSourceInventoryError(error.message || 'Unable to load source directory inventory');
    } finally {
      if (remoteProjectRef.current === projectAtStart) {
        setSourceInventoryLoading(false);
      }
    }
  };

  const parseCommaSeparatedValues = (value) =>
    String(value ?? '')
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);

  const fetchLiveTrials = async () => {
    if (!remoteProject) {
      setLiveTrialActions([]);
      setLiveTrialActionId('');
      setLiveTrialError('Select a project to load execution actions.');
      return;
    }
    try {
      const response = await fetch(`${apiBaseUrl}/projects/${remoteProject}/live-trials`, {
        headers: authHeaders()
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
      throw new Error(payload.error || payload.message || `Unable to load execution actions (${response.status})`);
      }
      const actions = Array.isArray(payload.actions) ? payload.actions : [];
      setLiveTrialActions(actions);
      if (actions.length > 0) {
        const selected = actions.find((entry) => entry.id === liveTrialActionId) ?? actions[0];
        setLiveTrialActionId(selected.id);
        setLiveTrialTargetAgent(selected.defaultTargetAgent || 'claude');
      }
      setLiveTrialError('');
    } catch (error) {
      setLiveTrialActions([]);
      setLiveTrialError(error.message || 'Unable to load execution actions.');
    }
  };

  const buildLiveTrialPayload = () => {
    const selectedEntries = parseCommaSeparatedValues(liveTrialPinnedInput);
    const excludedEntries = parseCommaSeparatedValues(liveTrialExcludedInput);
    return {
      actionId: liveTrialActionId,
      targetAgent: liveTrialTargetAgent,
      taskId: liveTrialTaskId.trim(),
      operatorNote: liveTrialOperatorNote,
      approvalComment: liveTrialApprovalComment,
      approved: liveTrialApproved,
      selectedEntries,
      sourceOverrides: {
        pinned: selectedEntries,
        excluded: excludedEntries
      }
    };
  };

  const submitLiveTrial = async (mode = 'preview') => {
    if (!remoteProject) {
      setLiveTrialError('Select a project before running execution actions.');
      return;
    }
    if (!liveTrialActionId) {
      setLiveTrialError('Select an execution action first.');
      return;
    }
    setLiveTrialLoading(true);
    setLiveTrialError('');
    if (mode === 'preview') {
      setLiveTrialResult(null);
    }
    try {
      const endpoint = mode === 'preview' ? 'preview' : 'execute';
      const response = await fetch(`${apiBaseUrl}/projects/${remoteProject}/live-trials/${endpoint}`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(buildLiveTrialPayload())
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
      const message = payload.message || payload.error || `Execution action ${endpoint} failed (${response.status})`;
        if (payload.code === 'approval_required') {
          const risk = payload.riskLevel ? ` (risk: ${payload.riskLevel})` : '';
          setLiveTrialError(`${message}${risk}`);
          setLiveTrialPreview(payload.details ?? null);
          return;
        }
        throw new Error(message);
      }
      if (mode === 'preview') {
        setLiveTrialPreview(payload);
      } else {
        setLiveTrialPreview(payload);
        setLiveTrialResult(payload);
      }
    } catch (error) {
      setLiveTrialError(error.message || 'Unable to process execution request.');
    } finally {
      setLiveTrialLoading(false);
    }
  };

  const handleLiveTrialPreview = async () => {
    await submitLiveTrial('preview');
  };

  const handleLiveTrialExecute = async () => {
    await submitLiveTrial('execute');
  };

  const handleDirectorySave = async () => {
    if (!remoteProject) {
      setDirectoryError('Select a project before saving the source directory');
      return;
    }
    const trimmed = sourceDirectory.trim();
    if (!trimmed) {
      setDirectoryError('Enter a directory path before saving');
      return;
    }
    setDirectoryError('');
    setDirectorySaving(true);
    try {
      const saved = await submitRemoteAction(`${apiBaseUrl}/projects/${remoteProject}/memory`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ sourceDirectory: trimmed })
      });
      if (saved) {
        setDirectoryDirty(false);
        await fetchSourceDirectoryInventory();
      } else {
        setDirectoryError('Unable to save the directory reference');
      }
    } finally {
      setDirectorySaving(false);
    }
  };

  const saveSourceConfiguration = async (updates, failureMessage) => {
    if (!remoteProject) {
      setDirectoryError('Select a project before updating source inputs.');
      return false;
    }
    const success = await submitRemoteAction(`${apiBaseUrl}/projects/${remoteProject}/memory`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(updates)
    });
    if (success) {
      await fetchSourceDirectoryInventory();
      return true;
    }
    setDirectoryError(failureMessage);
    return false;
  };

  const handleProjectRootPick = (event) => {
    const files = Array.from(event.target.files ?? []);
    const pickedDirectory = resolvePickedDirectory(files);
    if (!pickedDirectory) {
      setNewProjectError(
        'This browser did not expose an absolute project directory path. Paste the full path manually, or use the desktop host browser where absolute paths are available.'
      );
      return;
    }
    setNewProjectRoot(pickedDirectory);
    setNewProjectError('');
    event.target.value = '';
  };

  const openProjectRootPicker = () => {
    projectRootPickerRef.current?.click();
  };

  const handleExtraDirectoryPick = (event) => {
    const files = Array.from(event.target.files ?? []);
    const pickedDirectory = resolvePickedDirectory(files);
    if (!pickedDirectory) {
      setDirectoryError('Picker did not provide an absolute folder path. Enter it manually.');
      return;
    }
    setExtraSourceDirectoryInput(pickedDirectory);
    setDirectoryError('');
    event.target.value = '';
  };

  const openExtraDirectoryPicker = () => {
    extraDirectoryPickerRef.current?.click();
  };

  const handleExtraFilePick = (event) => {
    const files = Array.from(event.target.files ?? []);
    const pickedFile = resolvePickedFilePath(files);
    if (!pickedFile) {
      setDirectoryError('Picker did not provide an absolute file path. Enter it manually.');
      return;
    }
    setExtraSourceFileInput(pickedFile);
    setDirectoryError('');
    event.target.value = '';
  };

  const openExtraFilePicker = () => {
    extraFilePickerRef.current?.click();
  };

  const handleAddExtraSourceDirectory = async () => {
    const trimmed = extraSourceDirectoryInput.trim();
    if (!trimmed) {
      setDirectoryError('Enter an extra source folder path before adding it.');
      return;
    }
    const nextDirectories = Array.from(new Set([...extraSourceDirectories, trimmed]));
    const saved = await saveSourceConfiguration(
      { extraSourceDirectories: nextDirectories },
      'Unable to save extra source folders.'
    );
    if (saved) {
      setExtraSourceDirectories(nextDirectories);
      setExtraSourceDirectoryInput('');
      setDirectoryError('');
    }
  };

  const handleRemoveExtraSourceDirectory = async (value) => {
    const nextDirectories = extraSourceDirectories.filter((entry) => entry !== value);
    const saved = await saveSourceConfiguration(
      { extraSourceDirectories: nextDirectories },
      'Unable to remove extra source folder.'
    );
    if (saved) {
      setExtraSourceDirectories(nextDirectories);
      setDirectoryError('');
    }
  };

  const handleAddExtraSourceFile = async () => {
    const trimmed = extraSourceFileInput.trim();
    if (!trimmed) {
      setDirectoryError('Enter an extra source file path before adding it.');
      return;
    }
    const nextFiles = Array.from(new Set([...extraSourceFiles, trimmed]));
    const saved = await saveSourceConfiguration(
      { extraSourceFiles: nextFiles },
      'Unable to save extra source files.'
    );
    if (saved) {
      setExtraSourceFiles(nextFiles);
      setExtraSourceFileInput('');
      setDirectoryError('');
    }
  };

  const handleRemoveExtraSourceFile = async (value) => {
    const nextFiles = extraSourceFiles.filter((entry) => entry !== value);
    const saved = await saveSourceConfiguration(
      { extraSourceFiles: nextFiles },
      'Unable to remove extra source file.'
    );
    if (saved) {
      setExtraSourceFiles(nextFiles);
      setDirectoryError('');
    }
  };

  const handleCreateProject = async () => {
    const trimmedName = newProjectName.trim();
    const trimmedRoot = newProjectRoot.trim();
    if (!trimmedName) {
      setNewProjectError('Project name is required.');
      return;
    }
    if (!slugifyProjectName(trimmedName)) {
      setNewProjectError('Project name must contain letters or numbers.');
      return;
    }
    if (!trimmedRoot) {
      setNewProjectError('Project directory is required.');
      return;
    }

    setProjectCreating(true);
    setNewProjectError('');
    try {
      const response = await fetch(`${apiBaseUrl}/projects`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          name: trimmedName,
          projectRoot: trimmedRoot
        })
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.error || `Unable to create project (${response.status})`);
      }
      projectListEpochRef.current += 1;
      resetProjectScopedUiState();
      setProjects(Array.isArray(payload.projects) ? payload.projects : []);
      setRemoteProject(payload.activeProject || payload.project?.slug || slugifyProjectName(trimmedName));
      setProjectModalOpen(false);
      setNewProjectName('');
      setNewProjectRoot('');
      setRemoteStatus(`Created project ${payload.project?.name || trimmedName}`);
    } catch (error) {
      setNewProjectError(error.message || 'Unable to create project.');
    } finally {
      setProjectCreating(false);
    }
  };

  const handleProjectSwitch = async (nextProject) => {
    if (!nextProject || nextProject === remoteProject) {
      return;
    }
    setProjectsError('');
    setRemoteError('');
    setRemoteStatus(`Switching to ${nextProject}...`);
    try {
      const response = await fetch(`${apiBaseUrl}/projects/active`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ project: nextProject })
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.error || `Unable to switch project (${response.status})`);
      }
      projectListEpochRef.current += 1;
      resetProjectScopedUiState();
      setProjects(Array.isArray(payload.projects) ? payload.projects : []);
      setRemoteProject(payload.activeProject || nextProject);
      setRemoteStatus(`Active project: ${payload.project?.name || nextProject}`);
    } catch (error) {
      setRemoteError(error.message || 'Unable to switch project.');
    }
  };

  const handleDeleteProject = async () => {
    if (!remoteProject) {
      setProjectsError('Select a project before deleting it.');
      return;
    }

    const confirmed = window.confirm(
      `Delete project "${activeProjectLabel}" from Orchestrator?\n\n` +
        'This removes only Orchestrator-managed project state for this project: tasks, approvals, run history, thread history, apply backups, and logs.\n\n' +
        'It will not delete your source-of-truth files or existing project files outside the Orchestrator storage folder.'
    );
    if (!confirmed) {
      return;
    }

    setProjectDeleting(true);
    setProjectsError('');
    setRemoteError('');
    try {
      const projectToDelete = remoteProject;
      const response = await fetch(`${apiBaseUrl}/projects/${encodeURIComponent(projectToDelete)}`, {
        method: 'DELETE',
        headers: authHeaders()
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.error || `Unable to delete project (${response.status})`);
      }
      projectListEpochRef.current += 1;
      resetProjectScopedUiState();
      setProjects(Array.isArray(payload.projects) ? payload.projects : []);
      setRemoteProject(payload.activeProject || '');
      setSelectedView('home');
      setRemoteStatus(
        payload.activeProject
          ? `Deleted project ${payload.deletedProject?.name || activeProjectLabel}. Active project: ${payload.projects?.find?.((entry) => entry.slug === payload.activeProject)?.name || payload.activeProject}`
          : `Deleted project ${payload.deletedProject?.name || activeProjectLabel}. No active project selected.`
      );
    } catch (error) {
      setProjectsError(error.message || 'Unable to delete project.');
    } finally {
      setProjectDeleting(false);
    }
  };

  const persistClearedTaskIds = async (nextClearedTaskIds, successMessage) => {
    if (!remoteProject) {
      setTaskVisibilityError('Select a project before changing task visibility.');
      return false;
    }

    setTaskVisibilitySaving(true);
    setTaskVisibilityError('');
    try {
      const success = await submitRemoteAction(`${apiBaseUrl}/projects/${remoteProject}/memory`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          metadata: {
            clearedTaskIds: nextClearedTaskIds
          }
        })
      });

      if (!success) {
        setTaskVisibilityError('Unable to update the active task view.');
        return false;
      }

      setClearedTaskIds(nextClearedTaskIds);
      if (successMessage) {
        setRemoteStatus(successMessage);
      }
      return true;
    } finally {
      setTaskVisibilitySaving(false);
    }
  };

  const handleClearTaskFromActiveView = async () => {
    if (!selectedTask || !isTaskClearable(selectedTask)) {
      return;
    }

    const nextClearedTaskIds = Array.from(new Set([...clearedTaskIds, selectedTask.id]));
    const success = await persistClearedTaskIds(
      nextClearedTaskIds,
      'Task archived from the active view. History is still preserved.'
    );

    if (success && !showClearedTasks) {
      const nextVisibleTasks = visibleActiveTasks.filter((task) => task.id !== selectedTask.id);
      setSelectedTask(nextVisibleTasks[0] ?? null);
    }
  };

  const handleRestoreTaskToActiveView = async () => {
    if (!selectedTask) {
      return;
    }

    const nextClearedTaskIds = clearedTaskIds.filter((taskId) => taskId !== selectedTask.id);
    await persistClearedTaskIds(nextClearedTaskIds, 'Task restored to the active view.');
  };

  useEffect(() => {
    if (selectedView !== 'settings') {
      return;
    }
    fetchSourceDirectoryInventory();
    fetchLiveTrials();
  }, [selectedView, remoteProject, remoteToken, statusInfo?.memorySummary?.sourceDirectory]);

  useEffect(() => {
    if (selectedView !== 'tasks' || !remoteProject || !selectedTask?.id) {
      return;
    }
    fetchTaskActivity(selectedTask.id);
    fetchTaskRunPreview(selectedTask.id);
    fetchTaskRuns(selectedTask.id);
  }, [selectedView, remoteProject, selectedTask?.id]);

  useEffect(() => {
    if (selectedView !== 'approvals') {
      return;
    }
    fetchApprovalQueue();
  }, [
    selectedView,
    remoteProject,
    remoteToken,
    approvalFilters.riskLevel,
    approvalFilters.task,
    approvalFilters.agent,
    approvalFilters.requestType
  ]);

  const getTerminalLabel = (terminal) => (terminal === 'claude' ? 'Claude' : 'Claude Code');

  const setTerminalControlMessage = (terminal, message) => {
    if (terminal === 'claude') {
      setChatControlMessage(message);
      return;
    }
    setCodexControlMessage(message);
  };

  const clearOperatorComposer = () => {
    setOperatorInput('');
    setUploadedFiles([]);
  };

  const updateSelectedTaskMetadata = (updater) => {
    setSelectedTask((previous) => {
      if (!previous) {
        return previous;
      }
      const nextMetadata = updater(previous.metadata ?? {});
      const nextTask = { ...previous, metadata: nextMetadata };
      setRemoteTasks((current) =>
        current.map((task) => (task.id === nextTask.id ? { ...task, metadata: nextMetadata } : task))
      );
      return nextTask;
    });
  };

  const persistTaskMetadata = async (metadataPatch = {}) => {
    if (!selectedTask?.id || !remoteProject || !metadataPatch || typeof metadataPatch !== 'object') {
      return null;
    }
    const nextMetadata = {
      ...(selectedTask.metadata ?? {}),
      ...metadataPatch
    };
    updateSelectedTaskMetadata(() => nextMetadata);
    const response = await fetch(`${apiBaseUrl}/projects/${remoteProject}/tasks/${selectedTask.id}/edit`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ metadata: nextMetadata })
    });
    if (!response.ok) {
      throw new Error(await response.text());
    }
    const payload = await response.json();
    setSelectedTask(payload);
    setRemoteTasks((current) => current.map((task) => (task.id === payload.id ? payload : task)));
    return payload;
  };

  const updateSelectedTaskRecord = async (patch = {}) => {
    if (!selectedTask?.id || !remoteProject) {
      return null;
    }
    const response = await fetch(`${apiBaseUrl}/projects/${remoteProject}/tasks/${selectedTask.id}/edit`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(patch)
    });
    if (!response.ok) {
      throw new Error(await response.text());
    }
    const payload = await response.json();
    setSelectedTask(payload);
    setRemoteTasks((current) => current.map((task) => (task.id === payload.id ? payload : task)));
    return payload;
  };

  const updateTerminalRuntime = (terminal, nextState) => {
    setTerminalRuntime((current) => ({
      ...current,
      [terminal]: {
        ...current[terminal],
        ...nextState,
        updatedAt: new Date().toISOString()
      }
    }));
  };

  const getTerminalLiveConfig = (terminal) => {
    const liveSummary = statusInfo?.liveRunSummary ?? {};
    if (terminal === 'claude') {
      return {
        enabled: statusInfo ? Boolean(liveSummary.enabled && liveSummary.plannerEnabled) : true,
        profile: liveSummary.plannerProfile ?? 'planner',
        model: liveSummary.plannerModel ?? ''
      };
    }
    return {
      enabled: statusInfo ? Boolean(liveSummary.enabled && liveSummary.executorEnabled) : true,
      profile: liveSummary.executorProfile ?? 'executor',
      model: liveSummary.executorModel ?? ''
    };
  };

  const syncTerminalThread = async (terminal) => {
    if (terminal === 'claude') {
      await fetchChatThread();
      return;
    }
    await fetchCodexThread();
  };

  const buildTerminalRunContext = (terminal, prompt, options = {}) => ({
    prompt,
    mode: statusInfo?.mode ?? mode ?? 'manual',
    taskId: selectedTask?.id ?? '',
    taskSummary: selectedTask
      ? {
          id: selectedTask.id ?? '',
          title: selectedTask.title ?? '',
          objective:
            selectedTask.objective ??
            selectedTask.metadata?.objective ??
            selectedTask.description ??
            selectedTask.metadata?.description ??
            '',
          description:
            selectedTask.description ?? selectedTask.metadata?.description ?? '',
          status: selectedTask.status ?? '',
          priority: selectedTask.priority ?? selectedTask.metadata?.priority ?? null,
          riskLevel: selectedTask.riskLevel ?? selectedTask.metadata?.riskLevel ?? ''
        }
      : {},
    approvalState: {
      required: Boolean(options.approvedHandoff),
      approved: Boolean(options.approvedHandoff),
      comment: options.approvalComment ?? taskApprovalComment ?? ''
    },
    approvalDetails: taskApprovalDetails ?? {},
    sendPackage: {
      operatorNote: options.operatorNote ?? '',
      approvalComment: options.approvalComment ?? taskApprovalComment ?? '',
      selectedSourceFiles: uploadedFiles.map((file) => file?.name).filter(Boolean),
      sourceOverrides: statusInfo?.memorySummary?.sourcePreferences ?? emptySourcePreferences
    },
    compactPromptSummary: {
      promptPreview: String(prompt ?? '').slice(0, 280),
      sourceContextSummary: effectiveSourceDirectory
        ? `Active source of truth: ${effectiveSourceDirectory}`
        : 'Source of truth not configured'
    },
    currentPlan: currentTaskPlan.directive
      ? {
          summary: currentTaskPlan.summary,
          directive: currentTaskPlan.directive,
          sourceTerminal: currentTaskPlan.sourceTerminal,
          updatedAt: currentTaskPlan.updatedAt,
          referenceEnabled: planReferenceEnabled
        }
      : null,
    terminal: {
      activeTerminal: terminal,
      targetAgent: terminal,
      operatorShell: 'manual'
    }
  });

  const sendTerminalPrompt = async (terminal, prompt, options = {}) => {
    if (!remoteProject) {
      throw new Error('Select a project before sending a live terminal prompt.');
    }
    const liveConfig = getTerminalLiveConfig(terminal);
    const label = getTerminalLabel(terminal);
    if (!liveConfig.enabled) {
      throw new Error(`Live ${label} sends are not enabled for the active project.`);
    }
    const trimmedPrompt = String(prompt ?? '').trim();
    if (!trimmedPrompt) {
      throw new Error(`Add a message before sending to ${label}.`);
    }
    const thinkingMessage = `${label} is thinking...`;
    updateTerminalRuntime(terminal, {
      phase: 'thinking',
      message: thinkingMessage,
      lastAction: options.lastAction ?? 'send'
    });
    setTerminalControlMessage(terminal, thinkingMessage);
    try {
      const shouldUseTaskRunPath =
        Boolean(selectedTask?.id) && terminal === selectedTaskTargetAgent;
      if (shouldUseTaskRunPath) {
        const sourceOverrides = buildTaskOverridesPayload();
        const rerunStatuses = new Set(['complete', 'failed', 'blocked']);
        const normalizedTaskStatus = String(selectedTask?.status ?? '').trim().toLowerCase();
        const requestType =
          options.lastAction === 'retry' || rerunStatuses.has(normalizedTaskStatus) ? 'rerun' : 'run';
        const liveRun = true;
        const response = await fetch(
          `${apiBaseUrl}/projects/${remoteProject}/tasks/${selectedTask.id}/${requestType}`,
          {
            method: 'POST',
            headers: authHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({
              operatorNote: trimmedPrompt,
              approvalComment: options.approvalComment ?? taskApprovalComment,
              sourceOverrides,
              modelOverride: buildTaskModelOverridePayload(),
              retryReason:
                requestType === 'rerun' ? 'Retry with operator adjustments from terminal shell' : undefined,
              liveRun
            })
          }
        );
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(
            payload.error ||
              payload.message ||
              `Unable to ${requestType === 'rerun' ? 'retry' : 'send'} task to ${label}.`
          );
        }
        await Promise.allSettled([
          syncTerminalThread(terminal),
          fetchStatus(),
          fetchTimeline(),
          fetchRemoteTasks(),
          fetchTaskDetails(selectedTask.id),
          fetchTaskActivity(selectedTask.id),
          fetchTaskRunPreview(selectedTask.id, {
            sourceOverrides,
            operatorNote: trimmedPrompt,
            approvalComment: options.approvalComment ?? taskApprovalComment,
            liveRun
          }),
          fetchTaskRuns(selectedTask.id)
        ]);
        if (selectedTask?.id) {
          const responseText = String(
            payload?.response?.text ??
              payload?.executionResult?.summary ??
              payload?.providerResponse?.summary ??
              payload?.summary ??
              ''
          ).trim();
          const interjectionRequired = requiresOperatorInterjection(responseText);
          await persistTaskMetadata({
            operatorInterjectionRequired: interjectionRequired,
            operatorInterjectionSource: interjectionRequired ? terminal : '',
            operatorInterjectionReason: interjectionRequired
        ? `${label} requested clarification before the next run.`
              : '',
            lastTerminalResponseAt: new Date().toISOString(),
            lastTerminalResponder: terminal
          });
        }
        updateTerminalRuntime(terminal, {
          phase: 'responded',
          message: `${label} responded.`,
          lastAction: options.lastAction ?? 'send'
        });
        setTerminalControlMessage(
          terminal,
          options.successMessage ??
            (requestType === 'rerun'
              ? `${label} retry request sent through task run lane.`
              : `${label} message delivered through task run lane.`)
        );
        return payload.executionResult ?? payload.response ?? payload;
      }
      const response = await fetch(`${apiBaseUrl}/agents/${terminal}/prompt`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          project: remoteProject,
          prompt: trimmedPrompt,
          liveRun: true,
          runContext: buildTerminalRunContext(terminal, trimmedPrompt, options),
          correlationId: options.correlationId ?? crypto.randomUUID()
        })
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.error || payload.message || `Unable to send prompt to ${label}.`);
      }
      await syncTerminalThread(terminal);
      await fetchStatus();
      await fetchTimeline();
      const responseText = String(
        payload?.response?.text ?? payload?.response?.summary ?? payload?.summary ?? payload?.text ?? ''
      ).trim();
      if (selectedTask?.id) {
        const interjectionRequired = requiresOperatorInterjection(responseText);
        await persistTaskMetadata({
          operatorInterjectionRequired: interjectionRequired,
          operatorInterjectionSource: interjectionRequired ? terminal : '',
          operatorInterjectionReason: interjectionRequired
        ? `${label} requested clarification before the next run.`
            : '',
          lastTerminalResponseAt: new Date().toISOString(),
          lastTerminalResponder: terminal
        });
      }
      updateTerminalRuntime(terminal, {
        phase: 'responded',
        message: `${label} responded.`,
        lastAction: options.lastAction ?? 'send'
      });
      setTerminalControlMessage(
        terminal,
        options.successMessage ?? `${label} message delivered live.`
      );
      return payload.response ?? payload;
    } catch (error) {
      console.error(`[terminal:${terminal}] live send failed`, error);
      updateTerminalRuntime(terminal, {
        phase: 'error',
        message: error.message || `Unable to send to ${label}.`,
        lastAction: options.lastAction ?? 'send'
      });
      throw error;
    }
  };

  const buildReviewDraft = (terminal, operatorNote = '') => {
    if (terminal === 'claude') {
      if (!latestChatAgentEntry?.text) {
        return null;
      }
      return {
        source: 'claude',
        target: 'claude-code',
        text: buildCodexHandoffDirective({
          summary: latestChatAgentEntry.text,
          operatorNote,
          projectLabel: activeProjectLabel,
          task: selectedTask,
          sourceDirectory: effectiveSourceDirectory,
          codexProfile: statusInfo?.liveRunSummary?.executorProfile ?? 'executor',
          codexModel: statusInfo?.liveRunSummary?.executorModel ?? '',
          approvalDetails: taskApprovalDetails
        })
      };
    }
    if (!latestCodexAgentEntry?.text) {
      return null;
    }
    return {
      source: 'claude-code',
      target: 'claude',
      text: buildGptHandoffDirective({
        summary: latestCodexAgentEntry.text,
        operatorNote,
        projectLabel: activeProjectLabel,
        task: selectedTask,
        sourceDirectory: effectiveSourceDirectory
      })
    };
  };

  const handleTerminalReviewed = () => {
    const draft = buildReviewDraft(activeTerminal);
    if (!draft?.text) {
      setTerminalControlMessage(
        activeTerminal,
        `No ${getTerminalLabel(activeTerminal)} agent response is available to review.`
      );
      return;
    }
    setReviewStage(draft);
    updateTerminalRuntime(activeTerminal, {
      phase: 'reviewed',
      message:
        activeTerminal === 'claude'
          ? 'Reviewed. Approve to send this Claude handoff to Claude Code.'
          : 'Reviewed. Approve to send this Claude Code handoff to Claude.',
      lastAction: 'reviewed'
    });
    setTerminalControlMessage(
      activeTerminal,
      activeTerminal === 'claude'
        ? 'Claude output reviewed. Approve to stage it for Claude Code.'
        : 'Claude Code output reviewed. Approve to stage it for Claude.'
    );
    if (activeTerminal === 'claude' && selectedTask?.id) {
      persistTaskMetadata({
        currentPlanSummary: buildPlanSummaryFromText(draft.text),
        currentPlanDirective: draft.text,
        currentPlanSourceTerminal: 'claude',
        currentPlanUpdatedAt: new Date().toISOString(),
        currentPlanReferenceEnabled: planReferenceEnabled
      }).catch((error) => {
        console.error('[terminal-reviewed] failed to persist task plan', error);
      });
    }
  };

  const normalizePreferenceName = (value) => (value ?? '').trim().toLowerCase();

  const dedupePreferences = (values) => {
    if (!Array.isArray(values)) {
      return [];
    }
    const seen = new Set();
    const result = [];
    values.forEach((value) => {
      const normalized = normalizePreferenceName(value);
      if (!normalized || seen.has(normalized)) {
        return;
      }
      seen.add(normalized);
      result.push(value);
    });
    return result;
  };

  const updateSourcePreferences = async (nextPreferences) => {
    if (!remoteProject) {
      setPreferencesError('Select a project before updating preferences.');
      return;
    }
    setPreferencesError('');
    setPreferencesSaving(true);
    try {
      const success = await submitRemoteAction(`${apiBaseUrl}/projects/${remoteProject}/memory`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          sourcePreferences: {
            pinned: dedupePreferences(nextPreferences.pinned ?? []),
            excluded: dedupePreferences(nextPreferences.excluded ?? [])
          }
        })
      });
      if (!success) {
        throw new Error('Remote declined preference update.');
      }
      setSourcePreferences({
        pinned: dedupePreferences(nextPreferences.pinned ?? []),
        excluded: dedupePreferences(nextPreferences.excluded ?? [])
      });
    } catch (error) {
      setPreferencesError(error.message || 'Unable to persist preferences.');
    } finally {
      setPreferencesSaving(false);
    }
  };

  const isEntryPinned = (entry) =>
    sourcePreferences.pinned.some(
      (pref) => normalizePreferenceName(pref) === normalizePreferenceName(getSourcePreferenceKey(entry))
    );

  const isEntryExcluded = (entry) =>
    sourcePreferences.excluded.some(
      (pref) => normalizePreferenceName(pref) === normalizePreferenceName(getSourcePreferenceKey(entry))
    );

  const handlePinEntry = (entry) => {
    const preferenceKey = getSourcePreferenceKey(entry);
    if (!preferenceKey) {
      return;
    }
    const normalized = normalizePreferenceName(preferenceKey);
    const nextPinned = isEntryPinned(entry)
      ? sourcePreferences.pinned.filter((pref) => normalizePreferenceName(pref) !== normalized)
      : [...sourcePreferences.pinned, preferenceKey];
    const nextExcluded = sourcePreferences.excluded.filter(
      (pref) => normalizePreferenceName(pref) !== normalized
    );
    updateSourcePreferences({ pinned: nextPinned, excluded: nextExcluded });
  };

  const handleExcludeEntry = (entry) => {
    const preferenceKey = getSourcePreferenceKey(entry);
    if (!preferenceKey) {
      return;
    }
    const normalized = normalizePreferenceName(preferenceKey);
    const nextExcluded = isEntryExcluded(entry)
      ? sourcePreferences.excluded.filter((pref) => normalizePreferenceName(pref) !== normalized)
      : [...sourcePreferences.excluded, preferenceKey];
    const nextPinned = sourcePreferences.pinned.filter(
      (pref) => normalizePreferenceName(pref) !== normalized
    );
    updateSourcePreferences({ pinned: nextPinned, excluded: nextExcluded });
  };

  const handleModelRoutingChange = (field, value) => {
    setModelRouting((current) => ({
      ...current,
      [field]: field === 'escalationCap' ? value : value
    }));
  };

  const handleSaveModelRouting = async () => {
    if (!remoteProject) {
      setModelRoutingError('Select a project before updating model routing.');
      return;
    }
    setModelRoutingSaving(true);
    setModelRoutingError('');
    try {
      const updates = {
        metadata: {
          ...(statusInfo?.memorySummary?.metadata ?? {}),
          modelRouting: {
            cheapModel: String(modelRouting.cheapModel ?? '').trim(),
            plannerDefaultModel: String(modelRouting.plannerDefaultModel ?? '').trim(),
            codexDefaultModel: String(modelRouting.codexDefaultModel ?? '').trim(),
            escalationModel: String(modelRouting.escalationModel ?? '').trim(),
            escalationCap: Number.isFinite(Number(modelRouting.escalationCap))
              ? Number(modelRouting.escalationCap)
              : 1
          }
        }
      };
      const success = await submitRemoteAction(`${apiBaseUrl}/projects/${remoteProject}/memory`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(updates)
      });
      if (!success) {
        throw new Error('Remote declined model routing update.');
      }
    } catch (error) {
      setModelRoutingError(error.message || 'Unable to persist model routing policy.');
    } finally {
      setModelRoutingSaving(false);
    }
  };

  const handleTerminalApprove = async () => {
    if (!reviewStage?.text || reviewStage.source !== activeTerminal) {
      setTerminalControlMessage(
        activeTerminal,
        `Review the ${getTerminalLabel(activeTerminal)} response before approving it.`
      );
      return;
    }
    const operatorNote = await buildOperatorPayload(operatorInput, uploadedFiles);
    const finalizedDraft = buildReviewDraft(activeTerminal, operatorNote);
    if (!finalizedDraft?.text) {
      setTerminalControlMessage(
        activeTerminal,
        `No ${getTerminalLabel(activeTerminal)} handoff is available to approve.`
      );
      return;
    }
    try {
      if (activeTerminal === 'claude' && selectedTask?.id) {
        await persistTaskMetadata({
          currentPlanSummary: buildPlanSummaryFromText(finalizedDraft.text),
          currentPlanDirective: finalizedDraft.text,
          currentPlanSourceTerminal: 'claude',
          currentPlanUpdatedAt: new Date().toISOString(),
          currentPlanReferenceEnabled: planReferenceEnabled,
          operatorInterjectionRequired: false,
          operatorInterjectionSource: '',
          operatorInterjectionReason: ''
        });
      }
      await sendTerminalPrompt(
        finalizedDraft.target,
        finalizedDraft.text,
        {
          approvedHandoff: true,
          operatorNote,
          approvalComment: taskApprovalComment,
          lastAction: 'approve',
          successMessage:
            activeTerminal === 'claude'
              ? 'Claude reviewed output sent live to Claude Code.'
              : 'Claude Code reviewed output sent live to Claude.'
        }
      );
      setTerminalControlMessage(
        activeTerminal,
        activeTerminal === 'claude'
          ? 'Claude reviewed output sent live to Claude Code.'
          : 'Claude Code reviewed output sent live to Claude.'
      );
      updateTerminalRuntime(activeTerminal, {
        phase: 'idle',
        message: 'Review sent.',
        lastAction: 'approve'
      });
      setReviewStage(null);
      clearOperatorComposer();
    } catch (error) {
      console.error('[terminal-approve] failed', error);
      setTerminalControlMessage(
        activeTerminal,
        error.message ||
          `Failed to send the reviewed ${getTerminalLabel(activeTerminal)} output to the next terminal.`
      );
    }
  };

  const handleTerminalRejectRetry = async () => {
    const operatorNote = await buildOperatorPayload(operatorInput, uploadedFiles);
    const retryMessage = operatorNote
      ? `Retry the last response and address these notes:\n\n${operatorNote}`
      : 'Retry the last response and return a revised version.';
    try {
      await sendTerminalPrompt(activeTerminal, retryMessage, {
        operatorNote,
        lastAction: 'retry',
        successMessage: `${getTerminalLabel(activeTerminal)} retry request sent.`
      });
      setTerminalControlMessage(
        activeTerminal,
        `${getTerminalLabel(activeTerminal)} retry request sent.`
      );
      if (reviewStage?.source === activeTerminal) {
        setReviewStage(null);
      }
      if (selectedTask?.id) {
        persistTaskMetadata({
          operatorInterjectionRequired: false,
          operatorInterjectionSource: '',
          operatorInterjectionReason: ''
        }).catch((error) => {
          console.error('[terminal-retry] failed to persist interjection reset', error);
        });
      }
      clearOperatorComposer();
    } catch (error) {
      console.error('[terminal-retry] failed', error);
      setTerminalControlMessage(
        activeTerminal,
        error.message || `Failed to send a retry request to ${getTerminalLabel(activeTerminal)}.`
      );
    }
  };

  const handleTerminalSend = async () => {
    const payload = await buildOperatorPayload(operatorInput, uploadedFiles);
    if (!payload) {
      setTerminalControlMessage(
        activeTerminal,
        `Add a message or upload a file before sending it to ${getTerminalLabel(activeTerminal)}.`
      );
      return;
    }
    try {
      await sendTerminalPrompt(activeTerminal, payload, {
        operatorNote: payload,
        lastAction: 'send',
        successMessage: `${getTerminalLabel(activeTerminal)} message delivered live.`
      });
      setTerminalControlMessage(
        activeTerminal,
        `${getTerminalLabel(activeTerminal)} message delivered live.`
      );
      if (selectedTask?.id) {
        persistTaskMetadata({
          operatorInterjectionRequired: false,
          operatorInterjectionSource: '',
          operatorInterjectionReason: ''
        }).catch((error) => {
          console.error('[terminal-send] failed to persist interjection reset', error);
        });
      }
      clearOperatorComposer();
    } catch (error) {
      console.error('[terminal-send] failed', error);
      setTerminalControlMessage(
        activeTerminal,
        error.message || `Failed to deliver a message to ${getTerminalLabel(activeTerminal)}.`
      );
    }
  };

  const handleTerminalSelection = (terminal) => {
    setActiveTerminal(terminal);
  };

  const handleUploadedFiles = (fileList) => {
    setUploadedFiles(Array.from(fileList ?? []));
  };

  const clearUploadedFiles = () => {
    setUploadedFiles([]);
  };

  const clearTerminalChat = (terminal) => {
    if (terminal === 'claude') {
      setChatEntries([]);
      setChatControlMessage('Claude terminal cleared.');
      return;
    }
    if (terminal === 'claude-code') {
      setCodexEntries([]);
      setCodexControlMessage('Claude Code terminal cleared.');
    }
  };


  const fetchTaskDetails = async (taskId) => {

    if (!taskId) {

      return null;

    }

    const response = await fetch(`${apiBaseUrl}/projects/${remoteProject}/tasks/${taskId}`, {

      headers: authHeaders()

    });

    if (!response.ok) {

      throw new Error(await response.text());

    }

    const payload = await response.json();

    setSelectedTask(payload);
    const overrides = payload?.sourceOverrides ?? {};
    setTaskOverridesPinnedInput(Array.isArray(overrides.pinned) ? overrides.pinned.join(', ') : '');
    setTaskOverridesExcludedInput(Array.isArray(overrides.excluded) ? overrides.excluded.join(', ') : '');
    setTaskApprovalComment(payload?.metadata?.approvalComment || '');
    setTaskModelOverrideSelection('');
    setTaskModelOverrideCustomModel('');
    setTaskModelOverrideReason('');
    setTaskPreview(null);
    setTaskPreviewError('');
    setTaskWritePreview(null);
    setTaskWriteError('');
    setTaskWriteStatus('');
    setTaskRuns(Array.isArray(payload?.runSnapshots) ? payload.runSnapshots : []);
    setTaskRunComparison(null);
    setTaskRunComparisonError('');

    return payload;

  };

  const fetchTaskActivity = async (taskId) => {
    if (!taskId || !remoteProject) {
      setTaskActivityEntries([]);
      return;
    }
    try {
      const response = await fetch(`${apiBaseUrl}/projects/${remoteProject}/tasks/${taskId}/activity`, {
        headers: authHeaders()
      });
      if (!response.ok) {
        throw new Error(await response.text());
      }
      const payload = await response.json();
      setTaskActivityEntries(Array.isArray(payload.entries) ? payload.entries : []);
      setTaskActivityError('');
    } catch (error) {
      setTaskActivityEntries([]);
      setTaskActivityError(error.message || 'Unable to load task activity');
    }
  };

  const buildTaskOverridesPayload = () => ({
    pinned: csvToList(taskOverridesPinnedInput),
    excluded: csvToList(taskOverridesExcludedInput)
  });

  const fetchTaskRunComparison = async (taskId, leftRunId, rightRunId) => {
    if (!taskId || !remoteProject) {
      setTaskRunComparison(null);
      return null;
    }
    const params = new URLSearchParams();
    if (leftRunId) {
      params.set('leftRunId', leftRunId);
    }
    if (rightRunId) {
      params.set('rightRunId', rightRunId);
    }
    const suffix = params.toString() ? `?${params.toString()}` : '';
    try {
      const response = await fetch(`${apiBaseUrl}/projects/${remoteProject}/tasks/${taskId}/run-comparison${suffix}`, {
        headers: authHeaders()
      });
      if (!response.ok) {
        throw new Error(await response.text());
      }
      const payload = await response.json();
      setTaskRunComparison(payload);
      setTaskRunComparisonError('');
      return payload;
    } catch (error) {
      setTaskRunComparison(null);
      setTaskRunComparisonError(error.message || 'Unable to compare task runs');
      return null;
    }
  };

  const fetchTaskRuns = async (taskId) => {
    if (!taskId || !remoteProject) {
      setTaskRuns([]);
      setTaskRunComparison(null);
      return [];
    }
    try {
      const response = await fetch(`${apiBaseUrl}/projects/${remoteProject}/tasks/${taskId}/runs`, {
        headers: authHeaders()
      });
      if (!response.ok) {
        throw new Error(await response.text());
      }
      const payload = await response.json();
      const runs = Array.isArray(payload.runs) ? payload.runs : [];
      setTaskRuns(runs);
      if (runs.length >= 2) {
        const runIds = [...new Set(runs.map((entry) => entry.runId).filter(Boolean))];
        if (runIds.length >= 2) {
          await fetchTaskRunComparison(taskId, runIds[1], runIds[0]);
        } else {
          setTaskRunComparison(null);
          setTaskRunComparisonError('');
        }
      } else {
        setTaskRunComparison(null);
        setTaskRunComparisonError('');
      }
      return runs;
    } catch (error) {
      setTaskRuns([]);
      setTaskRunComparison(null);
      setTaskRunComparisonError(error.message || 'Unable to load task runs');
      return [];
    }
  };

  const fetchTaskRunPreview = async (taskId, options = {}) => {
    if (!taskId || !remoteProject) {
      return null;
    }
    const liveRun = Boolean(options.liveRun ?? taskLiveRunEnabled);
    try {
      const response = await fetch(`${apiBaseUrl}/projects/${remoteProject}/tasks/${taskId}/run-preview`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          operatorNote: options.operatorNote ?? taskRunNote,
          approvalComment: options.approvalComment ?? taskApprovalComment,
          sourceOverrides: options.sourceOverrides ?? buildTaskOverridesPayload(),
          modelOverride: options.modelOverride ?? buildTaskModelOverridePayload(),
          liveRun,
          record: Boolean(options.record)
        })
      });
      if (!response.ok) {
        throw new Error(await response.text());
      }
      const payload = await response.json();
      setTaskPreview(payload);
      setTaskPreviewError('');
      return payload;
    } catch (error) {
      setTaskPreview(null);
      setTaskPreviewError(error.message || 'Unable to load run preview');
      return null;
    }
  };

  const fetchTaskWritePreview = async (taskId, options = {}) => {
    if (!taskId || !remoteProject) {
      return null;
    }
    setTaskWritePreviewLoading(true);
    setTaskWriteError('');
    setTaskWriteStatus('');
    try {
      const response = await fetch(`${apiBaseUrl}/projects/${remoteProject}/tasks/${taskId}/apply-preview`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          operatorNote: options.operatorNote ?? taskRunNote,
          approvalComment: options.approvalComment ?? taskApprovalComment,
          record: options.record ?? true
        })
      });
      if (!response.ok) {
        throw new Error(await response.text());
      }
      const payload = await response.json();
      setTaskWritePreview(payload);
      return payload;
    } catch (error) {
      setTaskWritePreview(null);
      setTaskWriteError(error.message || 'Unable to load write preview');
      return null;
    } finally {
      setTaskWritePreviewLoading(false);
    }
  };

  const csvToList = (value) =>
    String(value ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);

  const saveTaskSourceOverrides = async () => {
    if (!selectedTask?.id || !remoteProject) {
      setTaskOverridesError('Select a task before saving overrides.');
      return;
    }
    setTaskOverridesSaving(true);
    setTaskOverridesError('');
    const sourceOverrides = buildTaskOverridesPayload();
    try {
      const response = await fetch(`${apiBaseUrl}/projects/${remoteProject}/tasks/${selectedTask.id}/source-overrides`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ sourceOverrides })
      });
      if (!response.ok) {
        throw new Error(await response.text());
      }
      const payload = await response.json();
      setSelectedTask(payload);
      await fetchTaskRunPreview(payload.id, { sourceOverrides });
      await fetchTaskActivity(payload.id);
      await fetchTaskRuns(payload.id);
    } catch (error) {
      setTaskOverridesError(error.message || 'Unable to save source overrides');
    } finally {
      setTaskOverridesSaving(false);
    }
  };

  const applyPendingWriteProposal = async () => {
    if (!selectedTask?.id || !remoteProject) {
      setTaskWriteError('Select a task before applying changes.');
      return;
    }
    if (!taskWritePreview) {
      setTaskWriteError('Review the write preview before applying changes.');
      return;
    }
    setTaskWritePreviewLoading(true);
    setTaskWriteError('');
    setTaskWriteStatus('');
    try {
      const response = await fetch(`${apiBaseUrl}/projects/${remoteProject}/tasks/${selectedTask.id}/apply`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          approved: true,
          operatorNote: taskRunNote,
          approvalComment: taskApprovalComment
        })
      });
      if (!response.ok) {
        let payload = null;
        try {
          payload = await response.json();
        } catch (error) {}
        if (payload?.approvalRequired) {
          const risk = payload.riskLevel ? ` (risk: ${payload.riskLevel})` : '';
        throw new Error(`${payload.message || 'Review required before apply'}${risk}`);
        }
        throw new Error(payload?.error || payload?.message || (await response.text()));
      }
      const payload = await response.json();
      await fetchRemoteTasks();
      await fetchTaskDetails(selectedTask.id);
      await fetchTaskActivity(selectedTask.id);
      await fetchTaskRuns(selectedTask.id);
      setTaskWritePreview(null);
      setTaskWriteStatus(
        payload?.appliedAt
          ? `Write proposal applied at ${formatLocalTimestamp(payload.appliedAt)}.`
          : 'Write proposal approved and applied.'
      );
      setRemoteStatus('Structured file changes applied');
    } catch (error) {
      setTaskWriteError(error.message || 'Unable to apply staged changes');
    } finally {
      setTaskWritePreviewLoading(false);
    }
  };

  const runSelectedTask = async () => {
    if (!selectedTask?.id || !remoteProject) {
      setTaskPreviewError('Select a task before running.');
      return;
    }
    setTaskPreviewError('');
    try {
      const sourceOverrides = buildTaskOverridesPayload();
      const liveRun = Boolean(taskLiveRunEnabled);
      updateTerminalRuntime(selectedTaskTargetAgent, {
        phase: 'thinking',
        message: `${getTerminalLabel(selectedTaskTargetAgent)} is thinking...`,
        lastAction: 'task-send'
      });
      const response = await fetch(`${apiBaseUrl}/projects/${remoteProject}/tasks/${selectedTask.id}/run`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          operatorNote: taskRunNote,
          approvalComment: taskApprovalComment,
          sourceOverrides,
          modelOverride: buildTaskModelOverridePayload(),
          liveRun
        })
      });
      if (!response.ok) {
        let payload = null;
        try {
          payload = await response.json();
        } catch (error) {}
        if (payload?.approvalRequired) {
          const risk = payload.riskLevel ? ` (risk: ${payload.riskLevel})` : '';
        const blockedMessage = `${payload.message || 'Review required before run'}${risk}`;
          if (payload.details) {
            setTaskPreview((prev) => ({
              ...(prev ?? {}),
              taskId: payload.taskId ?? selectedTask.id,
              targetAgent: payload.details.targetAgent ?? prev?.targetAgent ?? selectedTask?.metadata?.suggestedAgent ?? 'claude-code',
              targetThread: payload.details.targetThread ?? prev?.targetThread ?? '',
              approvalState: {
                required: true,
                approved: false,
                comment: taskApprovalComment
              },
              approvalDetails: payload.details,
              sourceContext: {
                ...(prev?.sourceContext ?? {}),
                selectedEntries: (payload.details.selectedSourceFiles ?? []).map((name) => ({ name, type: 'file' })),
                preferences: payload.details.sourceOverrides ?? prev?.sourceContext?.preferences ?? { pinned: [], excluded: [] }
              }
            }));
          }
          setTaskPreviewError(blockedMessage);
          await fetchTaskRunPreview(selectedTask.id, {
            sourceOverrides,
            operatorNote: taskRunNote,
            approvalComment: taskApprovalComment,
            modelOverride: buildTaskModelOverridePayload(),
            liveRun,
            record: true
          });
          setTaskPreviewError(blockedMessage);
          return;
        }
        if (payload?.liveRunRequired || payload?.code === 'claude_code_live_required') {
          const blockedMessage =
            payload?.message || 'Enable live Claude Code before sending this task from the manual run lane.';
          await fetchTaskRunPreview(selectedTask.id, {
            sourceOverrides,
            operatorNote: taskRunNote,
            approvalComment: taskApprovalComment,
            modelOverride: buildTaskModelOverridePayload(),
            liveRun,
            record: true
          });
          setTaskPreviewError(blockedMessage);
          return;
        }
        throw new Error(payload?.error || payload?.message || (await response.text()));
      }
      await response.json();
      await fetchRemoteTasks();
      await fetchTaskDetails(selectedTask.id);
      await fetchTaskActivity(selectedTask.id);
      await fetchTaskRunPreview(selectedTask.id, {
        sourceOverrides,
        modelOverride: buildTaskModelOverridePayload(),
        liveRun
      });
      await fetchTaskRuns(selectedTask.id);
      updateTerminalRuntime(selectedTaskTargetAgent, {
        phase: 'responded',
        message: `${getTerminalLabel(selectedTaskTargetAgent)} responded.`,
        lastAction: 'task-send'
      });
      setTaskRunNote('');
      setRemoteStatus('Task sent to agent');
    } catch (error) {
      console.error('[task-run] failed', error);
      updateTerminalRuntime(selectedTaskTargetAgent, {
        phase: 'error',
        message: error.message || `Unable to send task to ${getTerminalLabel(selectedTaskTargetAgent)}.`,
        lastAction: 'task-send'
      });
      setTaskPreviewError(error.message || 'Unable to run task');
    }
  };

  const rerunSelectedTask = async () => {
    if (!selectedTask?.id || !remoteProject) {
      setTaskPreviewError('Select a task before retrying.');
      return;
    }
    setTaskPreviewError('');
    try {
      const sourceOverrides = buildTaskOverridesPayload();
      const liveRun = Boolean(taskLiveRunEnabled);
      updateTerminalRuntime(selectedTaskTargetAgent, {
        phase: 'thinking',
        message: `${getTerminalLabel(selectedTaskTargetAgent)} is thinking...`,
        lastAction: 'task-retry'
      });
      const response = await fetch(`${apiBaseUrl}/projects/${remoteProject}/tasks/${selectedTask.id}/rerun`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          operatorNote: taskRunNote,
          approvalComment: taskApprovalComment,
          sourceOverrides,
          modelOverride: buildTaskModelOverridePayload(),
          retryReason: 'Retry with operator adjustments',
          liveRun
        })
      });
      if (!response.ok) {
        let payload = null;
        try {
          payload = await response.json();
        } catch (error) {}
        if (payload?.approvalRequired) {
          const risk = payload.riskLevel ? ` (risk: ${payload.riskLevel})` : '';
        const blockedMessage = `${payload.message || 'Review required before rerun'}${risk}`;
          if (payload.details) {
            setTaskPreview((prev) => ({
              ...(prev ?? {}),
              taskId: payload.taskId ?? selectedTask.id,
              targetAgent: payload.details.targetAgent ?? prev?.targetAgent ?? selectedTask?.metadata?.suggestedAgent ?? 'claude-code',
              targetThread: payload.details.targetThread ?? prev?.targetThread ?? '',
              approvalState: {
                required: true,
                approved: false,
                comment: taskApprovalComment
              },
              approvalDetails: payload.details,
              sourceContext: {
                ...(prev?.sourceContext ?? {}),
                selectedEntries: (payload.details.selectedSourceFiles ?? []).map((name) => ({ name, type: 'file' })),
                preferences: payload.details.sourceOverrides ?? prev?.sourceContext?.preferences ?? { pinned: [], excluded: [] }
              }
            }));
          }
          setTaskPreviewError(blockedMessage);
          await fetchTaskRunPreview(selectedTask.id, {
            sourceOverrides,
            operatorNote: taskRunNote,
            approvalComment: taskApprovalComment,
            modelOverride: buildTaskModelOverridePayload(),
            liveRun,
            record: true
          });
          setTaskPreviewError(blockedMessage);
          return;
        }
        if (payload?.liveRunRequired || payload?.code === 'codex_live_required') {
          const blockedMessage =
            payload?.message || 'Enable live Codex before rerunning this task from the manual run lane.';
          await fetchTaskRunPreview(selectedTask.id, {
            sourceOverrides,
            operatorNote: taskRunNote,
            approvalComment: taskApprovalComment,
            modelOverride: buildTaskModelOverridePayload(),
            liveRun,
            record: true
          });
          setTaskPreviewError(blockedMessage);
          return;
        }
        throw new Error(payload?.error || payload?.message || (await response.text()));
      }
      await response.json();
      await fetchRemoteTasks();
      await fetchTaskDetails(selectedTask.id);
      await fetchTaskActivity(selectedTask.id);
      await fetchTaskRunPreview(selectedTask.id, {
        sourceOverrides,
        modelOverride: buildTaskModelOverridePayload(),
        liveRun
      });
      await fetchTaskRuns(selectedTask.id);
      updateTerminalRuntime(selectedTaskTargetAgent, {
        phase: 'responded',
        message: `${getTerminalLabel(selectedTaskTargetAgent)} responded.`,
        lastAction: 'task-retry'
      });
      setRemoteStatus('Task rerun with adjustments');
    } catch (error) {
      console.error('[task-rerun] failed', error);
      updateTerminalRuntime(selectedTaskTargetAgent, {
        phase: 'error',
        message: error.message || `Unable to retry ${getTerminalLabel(selectedTaskTargetAgent)}.`,
        lastAction: 'task-retry'
      });
      setTaskPreviewError(error.message || 'Unable to rerun task');
    }
  };

  const createTaskFromLinkedEntry = async (linkType, entryId) => {
    if (!selectedTask?.id || !entryId || !remoteProject) {
      return;
    }
    try {
      const response = await fetch(`${apiBaseUrl}/projects/${remoteProject}/tasks/from-linked`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          sourceTaskId: selectedTask.id,
          linkType,
          linkId: entryId
        })
      });
      if (!response.ok) {
        throw new Error(await response.text());
      }
      const payload = await response.json();
      await fetchRemoteTasks();
      setSelectedTask(payload);
      await fetchTaskActivity(payload.id);
      await fetchTaskRunPreview(payload.id);
      await fetchTaskRuns(payload.id);
    } catch (error) {
      setRemoteError(error.message || 'Unable to create task from linked item');
    }
  };

  const resetNewTaskForm = () => {
    setNewTaskTemplateId('');
    setNewTaskTitle('');
    setNewTaskObjective('');
    setNewTaskNotes('');
    setNewTaskAgent('claude');
    setNewTaskModel('');
    setNewTaskError('');
  };

  const applyNewTaskTemplate = (templateId) => {
    const normalizedTemplateId = String(templateId ?? '').trim();
    setNewTaskTemplateId(normalizedTemplateId);
    setNewTaskError('');
    if (!normalizedTemplateId) {
      resetNewTaskForm();
      return;
    }
    const template = getTaskTemplateById(normalizedTemplateId);
    if (!template) {
      return;
    }
    setNewTaskTitle(template.fields.title ?? '');
    setNewTaskObjective(template.fields.objective ?? '');
    setNewTaskNotes(template.fields.notes ?? '');
    setNewTaskAgent(template.fields.agent ?? 'claude');
    setNewTaskModel(template.fields.model ?? '');
  };

  const applyRecentTaskTemplate = (templateId) => {
    applyNewTaskTemplate(templateId);
  };

  const createTask = async () => {
    if (!remoteProject) {
      setNewTaskError('Select a project before creating a task.');
      return;
    }
    const title = String(newTaskTitle).trim();
    if (!title) {
      setNewTaskError('Task title is required.');
      return;
    }
    setNewTaskSaving(true);
    setNewTaskError('');
    try {
      const response = await fetch(`${apiBaseUrl}/projects/${remoteProject}/tasks/propose`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          title,
          description: String(newTaskNotes).trim() || title,
          objective: String(newTaskObjective).trim() || title,
          metadata: {
            notes: String(newTaskNotes).trim(),
            suggestedAgent: newTaskAgent || 'claude',
            preferredModel: String(newTaskModel).trim(),
            taskTemplateId: newTaskTemplateId || ''
          }
        })
      });
      if (!response.ok) {
        throw new Error(await response.text());
      }
      const payload = await response.json();
      const createdTask = payload?.task ?? payload;
      if (!createdTask?.id) {
        throw new Error('Task creation returned an invalid task payload.');
      }
      await fetchRemoteTasks();
      await fetchTaskDetails(createdTask.id);
      setSelectedView('tasks');
      if (newTaskTemplateId) {
        setRecentTaskTemplateIds((currentIds) => updateRecentTaskTemplateIds(currentIds, newTaskTemplateId, 3));
      }
      resetNewTaskForm();
      setRemoteStatus(`Created task ${createdTask.title}`);
    } catch (error) {
      setNewTaskError(error.message || 'Unable to create task.');
    } finally {
      setNewTaskSaving(false);
    }
  };

  const setSelectedTaskReady = async (ready) => {
    try {
      const payload = await updateSelectedTaskRecord({ isReady: Boolean(ready) });
      await fetchTaskDetails(payload.id);
    } catch (error) {
      setRemoteError(error.message || 'Unable to update task readiness.');
    }
  };

  const setSelectedTaskApproved = async (approved) => {
    try {
      if (approved) {
        const response = await fetch(`${apiBaseUrl}/projects/${remoteProject}/tasks/${selectedTask.id}/approve`, {
          method: 'POST',
          headers: authHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ comment: '' })
        });
        if (!response.ok) {
          throw new Error(await response.text());
        }
        const payload = await response.json();
        setSelectedTask(payload);
        setRemoteTasks((current) => current.map((task) => (task.id === payload.id ? payload : task)));
      } else {
        await updateSelectedTaskRecord({ isApproved: false });
      }
      await fetchTaskDetails(selectedTask.id);
    } catch (error) {
      setRemoteError(error.message || 'Unable to update task approval.');
    }
  };

  const markSelectedTaskDone = async () => {
    if (!selectedTask?.id || !remoteProject) {
      return;
    }
    try {
      const response = await fetch(`${apiBaseUrl}/projects/${remoteProject}/tasks/${selectedTask.id}/complete`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ note: 'Marked complete by user' })
      });
      if (!response.ok) {
        throw new Error(await response.text());
      }
      const payload = await response.json();
      setSelectedTask(payload);
      setRemoteTasks((current) => current.map((task) => (task.id === payload.id ? payload : task)));
      await fetchTaskRuns(payload.id);
      await fetchTaskActivity(payload.id);
    } catch (error) {
      setRemoteError(error.message || 'Unable to mark task complete.');
    }
  };

  const openSelectedTaskChat = () => {
    setSelectedView('home');
    setActiveTerminal(selectedTaskTargetAgent);
  };



  const handleAlertAction = async (alert, action) => {

    if (!alert) {

      return;

    }

    if (action === 'open_task') {

      if (alert.taskId) {

        await fetchTaskDetails(alert.taskId);

      }

      return;

    }

    if (action === 'open_timeline') {

      setTimelineFilters((prev) => ({

        ...prev,

        taskId: alert.taskId ?? '',

        correlationId: alert.correlationId ?? ''

      }));

      if (alert.taskId) {

        await fetchTaskDetails(alert.taskId).catch(() => null);

      }

      return;

    }

    const body =

      action === 'reject'

        ? { reason: 'Rejected from operator panel' }

        : action === 'retry'

        ? { reason: 'Retry requested from operator panel' }

        : {};

    await submitRemoteAction(`${apiBaseUrl}/projects/${remoteProject}/alerts/${encodeURIComponent(alert.id)}/${action}`, {

      method: 'POST',

      headers: authHeaders({ 'Content-Type': 'application/json' }),

      body: JSON.stringify(body)

    });

    if (alert.taskId) {

      await fetchTaskDetails(alert.taskId).catch(() => null);

    }

  };

































  const buildTimelineQuery = () => {















    const query = new URLSearchParams();















    const { taskId, correlationId, outcome, eventType } = timelineFilters;















    if (taskId) query.set('taskId', taskId);















    if (correlationId) query.set('correlationId', correlationId);















    if (outcome) query.set('outcome', outcome);















    if (eventType) query.set('eventType', eventType);















    query.set('limit', '40');















    return query.toString();















  };































  const fetchTimeline = async () => {















    if (!remoteProject) {















      setTimelineEntries([]);















      return;















    }















    setTimelineLoading(true);















    setTimelineError('');















    try {















      const queryString = buildTimelineQuery();















      const url = `${apiBaseUrl}/projects/${remoteProject}/timeline${queryString ? `?${queryString}` : ''}`;















      const response = await fetch(url, { headers: authHeaders() });















      if (!response.ok) {















        throw new Error(await response.text());















      }















      const payload = await response.json();















      setTimelineEntries(payload.entries ?? []);















    } catch (error) {















      setTimelineError(error.message);















    } finally {















      setTimelineLoading(false);















    }















  };































  const timelineField = (field, value) => {















    setTimelineFilters((prev) => ({ ...prev, [field]: value }));















  };

  const buildApprovalQuery = () => {
    const query = new URLSearchParams();
    if (approvalFilters.riskLevel) {
      query.set('riskLevel', approvalFilters.riskLevel);
    }
    if (approvalFilters.task) {
      query.set('task', approvalFilters.task);
    }
    if (approvalFilters.agent) {
      query.set('agent', approvalFilters.agent);
    }
    if (approvalFilters.requestType) {
      query.set('requestType', approvalFilters.requestType);
    }
    return query.toString();
  };

  const fetchApprovalQueue = async () => {
    if (!remoteProject) {
      setApprovalQueue([]);
      setApprovalQueueError('');
      return;
    }
    setApprovalQueueLoading(true);
    setApprovalQueueError('');
    try {
      const query = buildApprovalQuery();
      const url = `${apiBaseUrl}/projects/${remoteProject}/approvals${query ? `?${query}` : ''}`;
      const response = await fetch(url, { headers: authHeaders() });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.error || payload.message || (await response.text()));
      }
      setApprovalQueue(Array.isArray(payload.approvals) ? payload.approvals : []);
    } catch (error) {
      setApprovalQueue([]);
      setApprovalQueueError(error.message || 'Unable to load review queue');
    } finally {
      setApprovalQueueLoading(false);
    }
  };

  const openWriteProposalReview = async (entry) => {
    if (!entry?.taskId) {
      return;
    }
    setSelectedView('tasks');
    setTaskWorkbenchTab('run');
    try {
      await fetchTaskDetails(entry.taskId);
      await fetchTaskWritePreview(entry.taskId, { record: true });
      setTaskWriteStatus('');
      setTaskWriteError('');
    } catch (error) {
      setRemoteError(error.message || 'Unable to open write proposal review');
    }
  };

  const handleApprovalQueueAction = async (entry, action) => {
    if (!entry?.taskId) {
      return;
    }
    if (action === 'open_task') {
      setSelectedView('tasks');
      await fetchTaskDetails(entry.taskId).catch(() => null);
      return;
    }
    if (action === 'open_timeline') {
      setSelectedView('alerts');
      setTimelineFilters((prev) => ({
        ...prev,
        taskId: entry.taskId ?? '',
        correlationId: entry.correlationId ?? ''
      }));
      await fetchTimeline();
      return;
    }
    const endpoint = action === 'approve' ? 'approve' : action === 'reject' ? 'reject' : '';
    if (!endpoint) {
      return;
    }
  const body = endpoint === 'reject' ? { reason: 'Rejected from review queue' } : {};
    await submitRemoteAction(`${apiBaseUrl}/projects/${remoteProject}/approvals/${entry.taskId}/${endpoint}`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(body)
    });
    await fetchApprovalQueue();
    await fetchTaskDetails(entry.taskId).catch(() => null);
  };































const handleRemoteAction = async (action) => {
  if (!selectedTask) {
    setRemoteError('Select a task first');
    return;
  }
  await submitRemoteAction(`${apiBaseUrl}/projects/${remoteProject}/tasks/${selectedTask.id}/${action}`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' })
  });
};

const handlePendingTaskPropose = async () => {
  if (!selectedTask?.id || !remoteProject) {
    setRemoteError('Select a pending task before proposing it');
    return;
  }
  const success = await submitRemoteAction(
    `${apiBaseUrl}/projects/${remoteProject}/tasks/${selectedTask.id}/propose`,
    {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' })
    }
  );
  if (success) {
    fetchTaskDetails(selectedTask.id).catch(() => null);
  }
};

  















    































  return (
    <div className="flex min-h-screen bg-slate-950 text-slate-100">
      {/* Desktop nav rail - hidden on mobile */}
      <div className="hidden sm:block">
        <NavRail selectedView={selectedView} onSelectView={setSelectedView} />
      </div>

      {/* Main content area */}
      <div className="flex min-w-0 flex-1 flex-col sm:pl-16">

        {/* Slim top header */}
        <header className="sticky top-0 z-30 border-b border-slate-800 bg-slate-900/90 backdrop-blur-sm">
          {/* Primary header row */}
          <div className="flex h-14 shrink-0 items-center gap-2 px-3 sm:gap-3 sm:px-5">
            {/* Mobile hamburger menu */}
            <button
              type="button"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              className="sm:hidden rounded-lg border border-slate-700 p-2 text-slate-400 transition hover:border-slate-500 hover:text-slate-200"
              aria-label="Toggle menu"
            >
              <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={mobileMenuOpen ? "M6 18L18 6M6 6l12 12" : "M4 6h16M4 12h16M4 18h16"} />
              </svg>
            </button>
            <span className="hidden text-sm font-semibold text-white sm:inline">AI Task Orchestrator</span>
            <span className="hidden text-slate-700 sm:inline">|</span>
            <span className="min-w-0 flex-1 truncate text-xs sm:text-sm text-slate-400">{activeProjectLabel || 'No project'}</span>

            {selectedTask && (
              <>
                <span className="hidden text-slate-700 sm:inline">·</span>
                <span className={`h-2 w-2 shrink-0 rounded-full ${
                  selectedTask.status === 'running' ? 'bg-cyan-400' :
                  selectedTask.status === 'completed' || selectedTask.status === 'done' ? 'bg-emerald-400' :
                  selectedTask.status === 'failed' ? 'bg-rose-400' : 'bg-slate-500'
                }`} />
                <span className="hidden min-w-0 max-w-xs truncate text-xs text-slate-400 sm:inline">{selectedTask.title}</span>
              </>
            )}

            <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
              {/* WebSocket status - icon only on mobile */}
              <span className="flex items-center gap-1 text-xs text-slate-400">
                <span className={`h-2 w-2 rounded-full ${
                  wsState === 'open' ? 'bg-emerald-400' :
                  wsState === 'connecting' || wsState === 'retrying' ? 'bg-amber-400' : 'bg-rose-400'
                }`} />
                <span className="hidden sm:inline">{connectionStates[wsState]}</span>
              </span>

              {/* Project selector */}
              <select
                value={remoteProject}
                onChange={(event) => handleProjectSwitch(event.target.value)}
                aria-label="Active project selector"
                className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 sm:px-3 sm:py-1.5 text-xs text-slate-200 focus:border-cyan-500/50 focus:outline-none min-h-10 sm:min-h-0"
              >
                {projects.length === 0 && <option value={remoteProject || ''}>No projects</option>}
                {projects.map((entry) => (
                  <option key={entry.slug} value={entry.slug}>
                    {entry.name} ({entry.slug})
                  </option>
                ))}
              </select>

              {/* Desktop controls - visible on sm+ */}
              <button
                type="button"
                onClick={fetchProjects}
                disabled={projectsLoading}
                className="hidden sm:block rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-400 transition hover:border-slate-500 hover:text-slate-200 disabled:opacity-50"
              >
                Refresh
              </button>

              {/* Mobile project menu button */}
              <div className="sm:hidden relative">
                <button
                  type="button"
                  onClick={() => setProjectMenuOpen(!projectMenuOpen)}
                  className="rounded-lg border border-slate-700 px-2 py-1 text-slate-400 transition hover:border-slate-500 hover:text-slate-200 min-h-10"
                  aria-label="Project options"
                  title="Project options"
                >
                  <svg className="h-5 w-5" fill="currentColor" viewBox="0 0 24 24">
                    <circle cx="12" cy="5" r="2" />
                    <circle cx="12" cy="12" r="2" />
                    <circle cx="12" cy="19" r="2" />
                  </svg>
                </button>

                {/* Mobile project dropdown menu */}
                {projectMenuOpen && (
                  <div className="absolute right-0 mt-1 w-48 rounded-lg border border-slate-700 bg-slate-900 shadow-lg z-50">
                    <button
                      type="button"
                      onClick={() => {
                        fetchProjects();
                        setProjectMenuOpen(false);
                      }}
                      disabled={projectsLoading}
                      className="w-full rounded-t-lg px-4 py-2 text-left text-xs text-slate-300 transition hover:bg-slate-800 disabled:opacity-50 flex items-center gap-2"
                    >
                      <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                      </svg>
                      Refresh
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setProjectModalOpen(true);
                        setNewProjectError('');
                        setProjectMenuOpen(false);
                      }}
                      className="w-full px-4 py-2 text-left text-xs text-cyan-300 transition hover:bg-slate-800 flex items-center gap-2 border-t border-slate-800"
                    >
                      <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                      </svg>
                      New project
                    </button>
                    {remoteProject && (
                      <button
                        type="button"
                        onClick={() => {
                          handleDeleteProject();
                          setProjectMenuOpen(false);
                        }}
                        disabled={projectDeleting}
                        className="w-full rounded-b-lg px-4 py-2 text-left text-xs text-rose-300 transition hover:bg-slate-800 disabled:opacity-50 flex items-center gap-2 border-t border-slate-800"
                      >
                        <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                        </svg>
                        {projectDeleting ? 'Deleting…' : 'Delete'}
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Error message row (always shown when there's an error) */}
          {projectsError && (
            <div className="border-t border-slate-800/50 bg-slate-950/50 px-3 py-2 sm:px-5">
              <span className="text-xs text-rose-300">{projectsError}</span>
            </div>
          )}

          {/* Desktop-only controls row */}
          {remoteProject && (
            <div className="hidden sm:flex sm:h-12 sm:shrink-0 sm:items-center sm:gap-2 sm:border-t sm:border-slate-800/50 sm:bg-slate-950/50 sm:px-5 sm:py-0">
              <button
                type="button"
                onClick={() => { setProjectModalOpen(true); setNewProjectError(''); }}
                className="rounded-lg border border-cyan-500/60 px-3 py-1.5 text-xs font-medium text-cyan-300 transition hover:bg-cyan-500/15"
              >
                New project
              </button>
              <button
                type="button"
                onClick={handleDeleteProject}
                disabled={projectDeleting}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-400 transition hover:border-rose-500/50 hover:text-rose-300 disabled:opacity-50"
              >
                {projectDeleting ? 'Deleting…' : 'Delete project'}
              </button>
            </div>
          )}
        </header>

        {/* Mobile menu panel */}
        {mobileMenuOpen && (
          <div className="sm:hidden border-b border-slate-800 bg-slate-950/95 px-3 py-3">
            <nav className="space-y-1">
              {[
                { id: 'home', label: 'Home' },
                { id: 'tasks', label: 'Tasks' },
                { id: 'approvals', label: 'Approvals' },
                { id: 'alerts', label: 'Alerts' },
                { id: 'settings', label: 'Settings' }
              ].map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setSelectedView(item.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`w-full rounded-lg px-3 py-2 text-left text-sm transition ${
                    selectedView === item.id
                      ? 'bg-cyan-500/20 text-cyan-400 font-medium'
                      : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </nav>
          </div>
        )}

        {/* Scrollable main content */}
        <main className="flex-1 overflow-y-auto px-6 py-5">
          <div className="space-y-6">
            {selectedView === 'home' && (
              <HomeView
                statusLoading={statusLoading}
                statusError={statusError}
                statusInfo={statusInfo}
                activeProjectLabel={activeProjectLabel}
                freshestSourceLabel={freshestSourceLabel}
                latestActivityEntries={latestActivityEntries}
                wsState={wsState}
                activeTasks={visibleActiveTasks}
                approvalQueue={approvalQueue}
                nextActionCard={nextActionCard}
                onSetSelectedView={setSelectedView}
                gptThinking={terminalRuntime.claude}
                codexThinking={terminalRuntime['claude-code']}
                freshestStream={freshestStream}
                currentTaskModelRouting={currentTaskModelRouting}
                currentTaskExecutionAlert={currentTaskExecutionAlert}
              />
            )}

            {selectedView === 'approvals' && (
              <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
                <div className="flex items-center justify-between">
                  <div>
                <h3 className="text-sm uppercase tracking-[0.3em] text-slate-400">Review queue</h3>
                <p className="text-[11px] text-slate-500">Runs and reruns waiting for an operator decision</p>
                  </div>
                  <span className="text-[11px] text-slate-500">
                  {approvalQueue.length} pending decisions | {writeProposalQueueEntries.length} staged write proposals
                  </span>
                </div>
                <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  <select
                    value={approvalFilters.riskLevel}
                    onChange={(event) => setApprovalFilters((prev) => ({ ...prev, riskLevel: event.target.value }))}
                    aria-label="Approval risk filter"
                    className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
                  >
                    <option value="">Risk: all</option>
                    <option value="low">Risk: low</option>
                    <option value="medium">Risk: medium</option>
                    <option value="high">Risk: high</option>
                  </select>
                  <input
                    value={approvalFilters.task}
                    onChange={(event) => setApprovalFilters((prev) => ({ ...prev, task: event.target.value }))}
                    aria-label="Approval task filter"
                    placeholder="Filter task"
                    className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
                  />
                  <select
                    value={approvalFilters.agent}
                    onChange={(event) => setApprovalFilters((prev) => ({ ...prev, agent: event.target.value }))}
                    aria-label="Approval agent filter"
                    className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
                  >
                    <option value="">Agent: all</option>
                    <option value="claude">Agent: claude</option>
                    <option value="claude-code">Agent: claude-code</option>
                  </select>
                  <select
                    value={approvalFilters.requestType}
                    onChange={(event) => setApprovalFilters((prev) => ({ ...prev, requestType: event.target.value }))}
                    aria-label="Approval request type filter"
                    className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
                  >
                    <option value="">Type: all</option>
                    <option value="run">Type: run</option>
                    <option value="rerun">Type: rerun</option>
                  </select>
                </div>
                <div className="mt-3 space-y-2">
              {approvalQueueLoading && <p className="text-xs text-slate-400">Loading review queue...</p>}
                  {!approvalQueueLoading && approvalQueueError && <p className="text-xs text-rose-300">{approvalQueueError}</p>}
                  {!approvalQueueLoading && !approvalQueueError && approvalQueue.length === 0 && (
                <p className="text-xs text-slate-500">No pending decisions match the current filters.</p>
                  )}
                    {approvalQueue.map((entry) => {
                      const writeSummary = buildExecutionWriteSummary({
                        metadata: entry.approvalDetails ?? entry
                      });
                      return (
                      <div key={entry.id} className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-xs text-slate-300">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="font-semibold text-white">{entry.taskTitle || entry.taskId}</p>
                          <div className="flex flex-wrap items-center gap-2">
                            {entry.executionClassification === 'advisory_drift' && (
                              <span className="rounded-full border border-amber-500/70 bg-amber-500/10 px-2 py-1 text-[10px] uppercase tracking-[0.3em] text-amber-200">
                                Advisory drift
                              </span>
                            )}
                            {entry.executionClassification === 'permission_failure' && (
                              <span className="rounded-full border border-rose-500/70 bg-rose-500/10 px-2 py-1 text-[10px] uppercase tracking-[0.3em] text-rose-200">
                                Permission failure
                              </span>
                            )}
                            {entry.operatorActionRequired && (
                              <span className="rounded-full border border-rose-500/70 bg-rose-500/10 px-2 py-1 text-[10px] uppercase tracking-[0.3em] text-rose-200">
                                Operator action required
                              </span>
                            )}
                            <span className="rounded-full border border-slate-700 px-2 py-1 text-[10px] uppercase tracking-[0.3em] text-slate-300">
                              {entry.requestType}
                            </span>
                          </div>
                        </div>
                        <p className="mt-1 text-[11px] text-slate-400">
                          taskId: {entry.taskId} | risk: {entry.riskLevel} | agent: {entry.agent}
                        </p>
                        <div className="mt-2 rounded-lg border border-slate-800 bg-slate-900/50 p-2 text-[11px]">
                      <p>Reason: {entry.reason || 'Decision required'}</p>
                        <p className="mt-1">
                          Target: {entry.approvalDetails?.targetAgent || entry.agent} / {entry.approvalDetails?.targetThread || entry.targetThread || 'n/a'}
                        </p>
                        <p className="mt-1">
                          Selected source files: {(entry.approvalDetails?.selectedSourceFiles ?? entry.selectedSourceFiles ?? []).join(', ') || 'none'}
                        </p>
                          <p className="mt-1">
                            Overrides pinned/excluded: {(entry.approvalDetails?.sourceOverrides?.pinned ?? entry.sourceOverrides?.pinned ?? []).join(', ') || 'none'} / {(entry.approvalDetails?.sourceOverrides?.excluded ?? entry.sourceOverrides?.excluded ?? []).join(', ') || 'none'}
                          </p>
                          <p className="mt-1">Run type: {entry.requestType === 'rerun' ? 'rerun' : 'fresh run'}</p>
                          {entry.executionClassification === 'advisory_drift' && (
                            <p className="mt-1 text-amber-200">Implementation not recorded: prior Claude Code output did not include execution evidence.</p>
                          )}
                          {entry.executionClassification === 'permission_failure' && (
                            <p className="mt-1 text-rose-200">Claude Code credential is missing required model access.</p>
                          )}
                          {entry.executionFailureReason && (
                            <p className="mt-1 text-rose-200">Failure: {entry.executionFailureReason}</p>
                          )}
                          {writeSummary?.detail && (
                            <p className="mt-1 text-slate-300">
                              {writeSummary.label}: {writeSummary.detail}
                            </p>
                          )}
                        </div>
                      <div className="mt-3 flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => handleApprovalQueueAction(entry, 'approve')}
                          className="rounded-full border border-emerald-500/80 px-3 py-1 text-[11px] uppercase tracking-[0.3em] text-emerald-200"
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          onClick={() => handleApprovalQueueAction(entry, 'reject')}
                          className="rounded-full border border-rose-500/80 px-3 py-1 text-[11px] uppercase tracking-[0.3em] text-rose-200"
                        >
                          Reject
                        </button>
                        <button
                          type="button"
                          onClick={() => handleApprovalQueueAction(entry, 'open_task')}
                          className="rounded-full border border-slate-700 px-3 py-1 text-[11px] uppercase tracking-[0.3em] text-slate-300"
                        >
                          Open task
                        </button>
                        <button
                          type="button"
                          onClick={() => handleApprovalQueueAction(entry, 'open_timeline')}
                          className="rounded-full border border-slate-700 px-3 py-1 text-[11px] uppercase tracking-[0.3em] text-slate-300"
                        >
                          Timeline
                        </button>
                      </div>
                    </div>
                      );
                    })}
                </div>
                <div className="mt-6 rounded-xl border border-amber-700/40 bg-amber-950/10 p-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h4 className="text-sm uppercase tracking-[0.3em] text-amber-200">Pending write proposals</h4>
                      <p className="mt-1 text-[11px] text-slate-400">
                        Staged file changes waiting for operator review. Open them in Tasks to inspect the apply preview before approving.
                      </p>
                    </div>
                    <span className="text-[11px] text-slate-500">{writeProposalQueueEntries.length} staged</span>
                  </div>
                  <div className="mt-3 space-y-2">
                    {writeProposalQueueEntries.length === 0 && (
                      <p className="text-xs text-slate-500">No staged write proposals for the active project.</p>
                    )}
                    {writeProposalQueueEntries.map((entry) => (
                      <div
                        key={entry.id}
                        className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-xs text-slate-300"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="font-semibold text-white">{entry.taskTitle || entry.taskId}</p>
                          <span className="rounded-full border border-amber-600/50 px-2 py-1 text-[10px] uppercase tracking-[0.3em] text-amber-100">
                            write apply
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] text-slate-400">
                          taskId: {entry.taskId} | risk: {entry.riskLevel} | agent: {entry.agent}
                        </p>
                        <div className="mt-2 rounded-lg border border-slate-800 bg-slate-900/50 p-2 text-[11px]">
                          <p>Summary: {entry.summary}</p>
                          <p className="mt-1">Reason: {entry.reason}</p>
                          <p className="mt-1">
                            Selected files: {entry.selectedSourceFiles.join(', ') || 'none'}
                          </p>
                          <p className="mt-1">
                            Proposed changes: {entry.changeCount}
                          </p>
                        </div>
                        <div className="mt-3 flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => openWriteProposalReview(entry)}
                            className="rounded-full border border-amber-500/80 px-3 py-1 text-[11px] uppercase tracking-[0.3em] text-amber-100"
                          >
                            Review in Tasks
                          </button>
                          <button
                            type="button"
                            onClick={() => handleApprovalQueueAction(entry, 'open_timeline')}
                            className="rounded-full border border-slate-700 px-3 py-1 text-[11px] uppercase tracking-[0.3em] text-slate-300"
                          >
                            Timeline
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </section>
            )}

            {selectedView === 'alerts' && (
              <>
                <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
                  <h3 className="text-sm uppercase tracking-[0.3em] text-slate-400">Operator alerts</h3>
                  <div className="mt-3 space-y-2">
                    {statusInfo?.alerts?.items?.length ? (
                      statusInfo.alerts.items.map((alert) => (
                        <AlertCard key={alert.id} alert={alert} onAction={handleAlertAction} />
                      ))
                    ) : (
                      <p className="text-[11px] text-slate-500">No active alerts.</p>
                    )}
                  </div>
                  <div className="mt-3 grid gap-2 text-[11px] text-slate-400 sm:grid-cols-2">
                <p>Pending decisions: {statusInfo?.alerts?.pendingApprovals?.length ?? 0}</p>
                    <p>
                      Schema violations: {statusInfo?.alerts?.schemaViolations?.count ?? 0}
                      {statusInfo?.alerts?.schemaViolations?.last?.message ? ` - ${statusInfo.alerts.schemaViolations.last.message}` : ''}
                    </p>
                  </div>
                </section>

                <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm uppercase tracking-[0.3em] text-slate-400">Timeline / replay</h3>
                    <span className="text-[11px] text-slate-500">{timelineEntries.length} entries</span>
                  </div>
                  <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    <input
                      value={timelineFilters.taskId}
                      onChange={(event) => setTimelineFilters((prev) => ({ ...prev, taskId: event.target.value }))}
                      placeholder="Filter taskId"
                      className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
                    />
                    <input
                      value={timelineFilters.correlationId}
                      onChange={(event) => setTimelineFilters((prev) => ({ ...prev, correlationId: event.target.value }))}
                      placeholder="Filter correlation"
                      className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
                    />
                    <input
                      value={timelineFilters.outcome}
                      onChange={(event) => setTimelineFilters((prev) => ({ ...prev, outcome: event.target.value }))}
                      placeholder="Filter outcome"
                      className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
                    />
                    <input
                      value={timelineFilters.eventType}
                      onChange={(event) => setTimelineFilters((prev) => ({ ...prev, eventType: event.target.value }))}
                      placeholder="Filter event type"
                      className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
                    />
                  </div>
                  <div className="mt-3 max-h-72 space-y-2 overflow-y-auto text-xs text-slate-300">
                    {timelineLoading && <p className="text-slate-400">Loading timeline...</p>}
                    {!timelineLoading && timelineError && <p className="text-rose-300">{timelineError}</p>}
                    {!timelineLoading && !timelineError && timelineEntries.length === 0 && (
                      <p className="text-slate-500">No timeline entries yet.</p>
                    )}
                    {timelineEntries.map((entry) => (
                      <div key={entry.id || `${entry.timestamp}-${entry.eventType}`} className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-500">
                          <span>{formatLocalTimestamp(entry.timestamp || entry.time)}</span>
                          <span>{entry.eventType || 'event'}</span>
                        </div>
                        <p className="mt-1 text-[12px] text-slate-200">{entry.message || entry.summary || entry.outcome || 'No details'}</p>
                        <p className="mt-1 text-[10px] text-slate-500">
                          task: {entry.taskId || 'n/a'} | corr: {entry.correlationId || 'n/a'} | outcome: {entry.outcome || 'n/a'}
                        </p>
                      </div>
                    ))}
                  </div>
                </section>
              </>
            )}

            {selectedView === 'tasks' && (
              <TaskWorkbenchView
                  activeTasks={visibleActiveTasks}
                  totalTaskCount={activeTasks.length}
                  clearedTaskCount={clearedActiveTaskCount}
                  showClearedTasks={showClearedTasks}
                  onToggleShowClearedTasks={() => setShowClearedTasks((current) => !current)}
                  selectedTask={selectedTask}
                  selectedTaskIsCleared={selectedTask ? clearedTaskIdSet.has(selectedTask.id) : false}
                  isTaskCleared={(taskId) => clearedTaskIdSet.has(taskId)}
                  starterTaskIds={initialTasks.map((task) => task.id)}
                  onSelectTask={setSelectedTask}
                  activeProjectLabel={activeProjectLabel}
                  remoteProject={remoteProject}
                onClearTaskFromActiveView={handleClearTaskFromActiveView}
                onRestoreTaskToActiveView={handleRestoreTaskToActiveView}
                taskVisibilitySaving={taskVisibilitySaving}
                taskVisibilityError={taskVisibilityError}
                onFetchTaskDetails={fetchTaskDetails}
                onPendingTaskPropose={handlePendingTaskPropose}
                onRemoteAction={handleRemoteAction}
                taskWorkbenchTab={taskWorkbenchTab}
                onTaskWorkbenchTabChange={setTaskWorkbenchTab}
                onPreviewRun={() => {
                  setTaskWorkbenchTab('run');
                  fetchTaskRunPreview(selectedTask.id, { record: true });
                }}
                onReviewWriteProposal={() => {
                  setTaskWorkbenchTab('run');
                  fetchTaskWritePreview(selectedTask.id, { record: true });
                }}
                onRunTask={() => {
                  setTaskWorkbenchTab('run');
                  runSelectedTask();
                }}
                onRetryTask={() => {
                  setTaskWorkbenchTab('run');
                  rerunSelectedTask();
                }}
                taskAgentRuntime={terminalRuntime[selectedTaskTargetAgent] ?? createTerminalRuntimeState()}
                taskAgentLabel={getTerminalLabel(selectedTaskTargetAgent)}
                taskPreview={taskPreview}
                taskPreviewError={taskPreviewError}
                pendingWriteProposal={pendingWriteProposal}
                taskWritePreview={taskWritePreview}
                taskWritePreviewLoading={taskWritePreviewLoading}
                taskWriteError={taskWriteError}
                taskWriteStatus={taskWriteStatus}
                onApproveAndApplyWriteProposal={applyPendingWriteProposal}
                taskApprovalDetails={taskApprovalDetails}
                taskRunNote={taskRunNote}
                onTaskRunNoteChange={(event) => setTaskRunNote(event.target.value)}
                taskApprovalComment={taskApprovalComment}
                onTaskApprovalCommentChange={(event) => setTaskApprovalComment(event.target.value)}
                taskLiveRunEnabled={taskLiveRunEnabled}
                onTaskLiveRunEnabledChange={(event) => setTaskLiveRunEnabled(event.target.checked)}
                taskRunLiveAvailable={taskRunLiveAvailable}
                taskRunLiveProfile={taskRunLiveProfile}
                taskRunLiveModel={taskRunLiveModel}
                taskRunTargetAgent={selectedTaskTargetAgent}
                taskOverridesPinnedInput={taskOverridesPinnedInput}
                onTaskOverridesPinnedInputChange={(event) => setTaskOverridesPinnedInput(event.target.value)}
                taskOverridesExcludedInput={taskOverridesExcludedInput}
                onTaskOverridesExcludedInputChange={(event) => setTaskOverridesExcludedInput(event.target.value)}
                onSaveTaskSourceOverrides={saveTaskSourceOverrides}
                taskOverridesSaving={taskOverridesSaving}
                taskOverridesError={taskOverridesError}
                onCreateTaskFromLinkedEntry={createTaskFromLinkedEntry}
                taskActivityError={taskActivityError}
                taskActivityEntries={taskActivityEntries}
                taskRunComparisonError={taskRunComparisonError}
                taskRuns={taskRuns}
                taskRunComparison={taskRunComparison}
                taskTemplates={TASK_TEMPLATES}
                recentTaskTemplateIds={recentTaskTemplateIds}
                newTaskTemplateId={newTaskTemplateId}
                onNewTaskTemplateChange={(event) => applyNewTaskTemplate(event.target.value)}
                onRecentTaskTemplateSelect={applyRecentTaskTemplate}
                newTaskTitle={newTaskTitle}
                onNewTaskTitleChange={(event) => setNewTaskTitle(event.target.value)}
                newTaskObjective={newTaskObjective}
                onNewTaskObjectiveChange={(event) => setNewTaskObjective(event.target.value)}
                newTaskNotes={newTaskNotes}
                onNewTaskNotesChange={(event) => setNewTaskNotes(event.target.value)}
                newTaskAgent={newTaskAgent}
                onNewTaskAgentChange={(event) => setNewTaskAgent(event.target.value)}
                newTaskModel={newTaskModel}
                onNewTaskModelChange={(event) => setNewTaskModel(event.target.value)}
                newTaskSaving={newTaskSaving}
                newTaskError={newTaskError}
                onCreateTask={createTask}
                onSetTaskReady={setSelectedTaskReady}
                onSetTaskApproved={setSelectedTaskApproved}
                onMarkTaskDone={markSelectedTaskDone}
                onOpenTaskChat={openSelectedTaskChat}
                onFetchRemoteTasks={fetchRemoteTasks}
                remoteLoading={remoteLoading}
                remoteTasks={remoteTasks}
                remoteStatus={remoteStatus}
                remoteError={remoteError}
                displayChatEntries={recentChatEntries}
                displayCodexEntries={recentCodexEntries}
                activeTerminal={activeTerminal}
                onSelectTerminal={handleTerminalSelection}
                chatLoading={chatLoading}
                codexLoading={codexLoading}
                chatSyncError={chatSyncError}
                codexSyncError={codexSyncError}
                terminalRuntime={terminalRuntime}
                operatorInput={operatorInput}
                onOperatorInputChange={setOperatorInput}
                uploadedFiles={uploadedFiles}
                onUploadedFiles={handleUploadedFiles}
                onClearUploadedFiles={clearUploadedFiles}
                onReviewed={handleTerminalReviewed}
                onApprove={handleTerminalApprove}
                onRejectRetry={handleTerminalRejectRetry}
                onSend={handleTerminalSend}
                activeControlMessage={activeControlMessage}
                activeReviewStage={activeReviewStage}
                currentTaskPlan={currentTaskPlan}
                currentTaskModelRouting={currentTaskModelRouting}
                planReferenceEnabled={planReferenceEnabled}
                onPlanReferenceEnabledChange={setPlanReferenceEnabled}
                taskModelOverrideSelection={taskModelOverrideSelection}
                onTaskModelOverrideSelectionChange={setTaskModelOverrideSelection}
                taskModelOverrideCustomModel={taskModelOverrideCustomModel}
                onTaskModelOverrideCustomModelChange={setTaskModelOverrideCustomModel}
                taskModelOverrideReason={taskModelOverrideReason}
                onTaskModelOverrideReasonChange={setTaskModelOverrideReason}
                taskModelOverrideOptions={taskModelOverrideOptions}
                activeTerminalCanOverrideTaskModel={activeTerminalCanOverrideTaskModel}
                operatorInterjectionRequired={
                  operatorInterjectionRequired ||
                  Boolean(selectedTask?.metadata?.operatorInterjectionRequired)
                }
                operatorInterjectionReason={
                  selectedTask?.metadata?.operatorInterjectionReason ||
                  (operatorInterjectionRequired
                    ? `${getTerminalLabel(activeTerminal)} requested operator input before the next run.`
                    : '')
                }
                onClearTerminalChat={clearTerminalChat}
              />
            )}

            {selectedView === 'settings' && (
              <SettingsView
                statusInfo={statusInfo}
                activeProjectLabel={activeProjectLabel}
                activeProjectSlug={remoteProject}
                projectRootPath={projectRootPath}
                sourceDirectory={sourceDirectory}
                onSourceDirectoryChange={(event) => {
                  setSourceDirectory(event.target.value);
                  setDirectoryDirty(true);
                }}
                directoryPickerRef={directoryPickerRef}
                onDirectoryPick={handleDirectoryPick}
                onOpenDirectoryPicker={openDirectoryPicker}
                onSaveSourceDirectory={handleDirectorySave}
                directorySaving={directorySaving}
                directoryDirty={directoryDirty}
                directoryError={directoryError}
                onRefreshSourceInventory={fetchSourceDirectoryInventory}
                sourceInventoryPath={sourceInventoryPath}
                sourceInventoryLoading={sourceInventoryLoading}
                sourceInventoryError={sourceInventoryError}
                sourceInventoryMessage={sourceInventoryMessage}
                  sourceInventoryGroups={sourceInventoryGroups}
                  preferencesSaving={preferencesSaving}
                  preferencesError={preferencesError}
                  sourcePreferences={sourcePreferences}
                  modelRouting={modelRouting}
                  onModelRoutingChange={handleModelRoutingChange}
                  onSaveModelRouting={handleSaveModelRouting}
                  modelRoutingSaving={modelRoutingSaving}
                  modelRoutingError={modelRoutingError}
                  sourceInventory={sourceInventory}
                extraSourceDirectories={extraSourceDirectories}
                extraSourceFiles={extraSourceFiles}
                extraSourceDirectoryInput={extraSourceDirectoryInput}
                onExtraSourceDirectoryInputChange={(event) => setExtraSourceDirectoryInput(event.target.value)}
                extraDirectoryPickerRef={extraDirectoryPickerRef}
                onOpenExtraDirectoryPicker={openExtraDirectoryPicker}
                onExtraDirectoryPick={handleExtraDirectoryPick}
                onAddExtraSourceDirectory={handleAddExtraSourceDirectory}
                onRemoveExtraSourceDirectory={handleRemoveExtraSourceDirectory}
                extraSourceFileInput={extraSourceFileInput}
                onExtraSourceFileInputChange={(event) => setExtraSourceFileInput(event.target.value)}
                extraFilePickerRef={extraFilePickerRef}
                onOpenExtraFilePicker={openExtraFilePicker}
                onExtraFilePick={handleExtraFilePick}
                onAddExtraSourceFile={handleAddExtraSourceFile}
                onRemoveExtraSourceFile={handleRemoveExtraSourceFile}
                isEntryPinned={isEntryPinned}
                isEntryExcluded={isEntryExcluded}
                onPinEntry={handlePinEntry}
                onExcludeEntry={handleExcludeEntry}
                liveTrialActions={liveTrialActions}
                selectedLiveTrialConfig={selectedLiveTrialConfig}
                liveTrialActionId={selectedLiveTrialConfig?.id ?? ''}
                onLiveTrialActionChange={(event) => {
                  const next = liveTrialActions.find((entry) => entry.id === event.target.value);
                  setLiveTrialActionId(event.target.value);
                  if (next?.defaultTargetAgent) {
                    setLiveTrialTargetAgent(next.defaultTargetAgent);
                  }
                }}
                liveTrialTargetAgent={liveTrialTargetAgent}
                onLiveTrialTargetAgentChange={(event) => setLiveTrialTargetAgent(event.target.value)}
                liveTrialTaskId={liveTrialTaskId}
                onLiveTrialTaskIdChange={(event) => setLiveTrialTaskId(event.target.value)}
                liveTrialPinnedInput={liveTrialPinnedInput}
                onLiveTrialPinnedInputChange={(event) => setLiveTrialPinnedInput(event.target.value)}
                liveTrialExcludedInput={liveTrialExcludedInput}
                onLiveTrialExcludedInputChange={(event) => setLiveTrialExcludedInput(event.target.value)}
                liveTrialOperatorNote={liveTrialOperatorNote}
                onLiveTrialOperatorNoteChange={(event) => setLiveTrialOperatorNote(event.target.value)}
                liveTrialApprovalComment={liveTrialApprovalComment}
                onLiveTrialApprovalCommentChange={(event) => setLiveTrialApprovalComment(event.target.value)}
                liveTrialApproved={liveTrialApproved}
                onLiveTrialApprovedChange={(event) => setLiveTrialApproved(event.target.checked)}
                onLiveTrialPreview={handleLiveTrialPreview}
                onLiveTrialExecute={handleLiveTrialExecute}
                liveTrialLoading={liveTrialLoading}
                liveTrialError={liveTrialError}
                liveTrialPreview={liveTrialPreview}
                liveTrialResult={liveTrialResult}
                mode={mode}
                onModeToggle={handleModeToggle}
                modeUpdating={modeUpdating}
                instructions={instructions}
                onInstructionsChange={(event) => setInstructions(event.target.value)}
                remoteToken={remoteToken}
                onRemoteTokenChange={(event) => setRemoteToken(event.target.value)}
                remoteStatus={remoteStatus}
                remoteError={remoteError}
              />
            )}
          </div>{/* end space-y-6 */}
        </main>
      </div>{/* end flex-1 flex-col pl-16 */}

      {projectModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 px-4">
          <div className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-900 p-5 shadow-2xl shadow-slate-950">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[11px] uppercase tracking-[0.3em] text-slate-500">Create project</p>
                <h2 className="mt-2 text-lg font-semibold text-white">New orchestrator project</h2>
                <p className="mt-1 text-xs text-slate-400">
                  Name the project and point the orchestrator at its main root directory. The primary
                  source directory defaults to that root and can be refined later in Settings.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setProjectModalOpen(false)}
                className="rounded-full border border-slate-700 px-3 py-1 text-xs text-slate-300"
              >
                Close
              </button>
            </div>
            <div className="mt-4 space-y-3">
              <label className="flex flex-col gap-1 text-xs text-slate-400">
                Project name
                <input
                  value={newProjectName}
                  onChange={(event) => setNewProjectName(event.target.value)}
                  placeholder="Bookkeeping demo"
                  className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
                />
              </label>
              <p className="text-[11px] text-slate-500">
                Slug preview: {slugifyProjectName(newProjectName) || 'enter a project name'}
              </p>
              <label className="flex flex-col gap-1 text-xs text-slate-400">
                Project directory/root
                <input
                  value={newProjectRoot}
                  onChange={(event) => setNewProjectRoot(event.target.value)}
                  placeholder="E:\\Projects\\Bookkeeping"
                  className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200"
                />
              </label>
              <input
                ref={projectRootPickerRef}
                type="file"
                multiple
                webkitdirectory=""
                directory=""
                className="hidden"
                onChange={handleProjectRootPick}
              />
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={openProjectRootPicker}
                  className="rounded-full border border-slate-700 px-3 py-2 text-[11px] uppercase tracking-[0.3em] text-slate-200 transition hover:border-cyan-400/70 hover:text-cyan-200"
                >
                  Select project directory
                </button>
                <button
                  type="button"
                  onClick={handleCreateProject}
                  disabled={projectCreating}
                  className="rounded-full border border-cyan-500 px-3 py-2 text-[11px] uppercase tracking-[0.3em] text-cyan-200 transition hover:bg-cyan-500/20 disabled:opacity-50"
                >
                  {projectCreating ? 'Creating...' : 'Create project'}
                </button>
              </div>
              {newProjectError && <p className="text-xs text-rose-300">{newProjectError}</p>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

