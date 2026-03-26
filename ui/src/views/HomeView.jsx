import React from 'react';
import { formatLocalTimestamp } from '../utils/dateTime';
import { buildExecutionWriteSummary } from '../utils/executionSummary';

// ─── Tone helpers ─────────────────────────────────────────────────────────────

const KPI_TONE = {
  slate:   'border-slate-800 bg-slate-900/60',
  cyan:    'border-cyan-500/20 bg-cyan-500/5',
  emerald: 'border-emerald-500/20 bg-emerald-500/5',
  amber:   'border-amber-500/20 bg-amber-500/5',
  rose:    'border-rose-500/20 bg-rose-500/5'
};

const KPI_VALUE_TONE = {
  slate:   'text-white',
  cyan:    'text-cyan-200',
  emerald: 'text-emerald-200',
  amber:   'text-amber-200',
  rose:    'text-rose-200'
};

const DOT_TONE = {
  slate:   'bg-slate-500',
  cyan:    'bg-cyan-400',
  emerald: 'bg-emerald-400',
  amber:   'bg-amber-400',
  rose:    'bg-rose-400'
};

// ─── Sub-components ───────────────────────────────────────────────────────────

function KpiCard({ label, value, tone = 'slate', sub = '' }) {
  return (
    <div className={`rounded-xl border p-4 ${KPI_TONE[tone] ?? KPI_TONE.slate}`}>
      <p className="text-xs font-medium uppercase tracking-widest text-slate-500">{label}</p>
      <p className={`mt-2 text-2xl font-semibold ${KPI_VALUE_TONE[tone] ?? 'text-white'}`}>{value}</p>
      {sub && <p className="mt-1 text-xs text-slate-500 break-words">{sub}</p>}
    </div>
  );
}

function NextActionBanner({ card, onNavigate }) {
  if (!card?.title) return null;
  return (
    <div className={`flex items-center justify-between gap-4 rounded-xl border px-4 py-3 ${
      card.tone === 'amber'
        ? 'border-amber-500/30 bg-amber-500/5'
        : card.tone === 'emerald'
          ? 'border-emerald-500/30 bg-emerald-500/5'
          : 'border-cyan-500/20 bg-cyan-500/5'
    }`}>
      <div className="min-w-0">
        <p className="text-xs font-medium uppercase tracking-widest text-slate-400">{card.title}</p>
        {card.description && <p className="mt-1 text-sm text-slate-200">{card.description}</p>}
      </div>
      {card.view && card.actionLabel && (
        <button
          type="button"
          onClick={() => onNavigate?.(card.view)}
          className="shrink-0 rounded-lg border border-slate-700 px-4 py-2 text-sm font-medium text-slate-200 transition hover:border-cyan-500/50 hover:text-cyan-200"
        >
          {card.actionLabel}
        </button>
      )}
    </div>
  );
}

function ActivityFeed({ entries = [] }) {
  const [expanded, setExpanded] = React.useState(false);
  const displayedEntries = expanded ? entries : entries.slice(-2);
  const hasMore = entries.length > 2;

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
      <div className="flex items-center justify-between gap-2 mb-4">
        <p className="text-xs font-medium uppercase tracking-widest text-slate-500">Recent Activity</p>
        {hasMore && (
          <button
            type="button"
            onClick={() => setExpanded(!expanded)}
            className="text-xs text-slate-400 transition hover:text-cyan-300"
          >
            {expanded ? 'Show less' : 'Show all'}
          </button>
        )}
      </div>
      <div className="divide-y divide-slate-800/60">
        {entries.length === 0 && (
          <p className="py-4 text-sm text-slate-500">No recent activity.</p>
        )}
        {displayedEntries.map((entry, i) => {
          const writeSummary = buildExecutionWriteSummary({ run: entry, metadata: entry.metadata ?? {} });
          const tone = entry.tone ?? 'slate';
          const key = `${entry.timestamp || 'entry'}-${entry.type || 'event'}-${i}`;
          return (
            <div key={key} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
              <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${DOT_TONE[tone] ?? DOT_TONE.slate}`} />
              <div className="min-w-0 flex-1">
                <p className="text-sm text-slate-200 break-words">
                  {entry.message || entry.outcome || 'Event'}
                </p>
                {writeSummary?.detail && (
                  <p className="mt-0.5 text-xs text-slate-400 break-words">{writeSummary.label}: {writeSummary.detail}</p>
                )}
                <p className="mt-0.5 text-xs text-slate-500">
                  {entry.type || entry.eventType || 'event'}
                  {entry.timestamp ? ` · ${formatLocalTimestamp(entry.timestamp, '')}` : ''}
                </p>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function SystemStatusPanel({ items = [], loading = false, error = '' }) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
      <p className="text-xs font-medium uppercase tracking-widest text-slate-500">System Status</p>
      {loading && <p className="mt-4 text-sm text-slate-400">Loading status…</p>}
      {!loading && error && <p className="mt-4 text-sm text-rose-300">{error}</p>}
      {!loading && !error && (
        <div className="mt-4 divide-y divide-slate-800/60">
          {items.map((item) => (
            <div key={item.label} className="flex flex-col gap-1.5 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
              <span className="text-xs text-slate-400">{item.label}</span>
              <div className="flex items-center gap-2 min-w-0">
                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT_TONE[item.tone] ?? DOT_TONE.slate}`} />
                <span className="text-xs text-slate-200 break-words">{item.value}</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Helpers kept for statusItems computation ─────────────────────────────────

function getLanePath(enabled, profile, model) {
  if (!enabled) return 'Unavailable';
  return `Live ${profile || 'default'}${model ? ` (${model})` : ''}`;
}

function getLaneState({ isFreshest, runtimePhase, lane }) {
  if (runtimePhase === 'error') return 'rose';
  if (runtimePhase === 'thinking') return lane === 'claude-code' ? 'emerald' : 'cyan';
  if (isFreshest) return lane === 'claude-code' ? 'emerald' : 'cyan';
  return 'slate';
}

function formatRouteReason(route) {
  if (!route) return 'Policy route';
  if (route.reasonCategory === 'operator_override') return 'Operator override';
  if (!route.escalated || !route.reasonCategory) return 'Policy route';
  return route.reasonCategory.replace(/_/g, ' ');
}

// ─── Main component ───────────────────────────────────────────────────────────

export default function HomeView({
  statusLoading,
  statusError,
  statusInfo,
  activeProjectLabel,
  freshestSourceLabel,
  latestActivityEntries,
  wsState,
  activeTasks = [],
  approvalQueue = [],
  nextActionCard,
  onSetSelectedView,
  // Legacy props accepted but unused (terminal props removed from Home)
  gptThinking,
  codexThinking,
  freshestStream,
  currentTaskModelRouting,
  currentTaskExecutionAlert
}) {
  const liveSummary = statusInfo?.liveRunSummary ?? {};
  const sourceConfigured = Boolean(statusInfo?.memorySummary?.sourceDirectory);

  const gptTone = getLaneState({ isFreshest: freshestStream === 'claude', runtimePhase: gptThinking?.phase, lane: 'claude' });
  const codexTone = getLaneState({ isFreshest: freshestStream === 'claude-code', runtimePhase: codexThinking?.phase, lane: 'claude-code' });

  const statusItems = [
    {
      label: 'Backend',
      value: statusInfo?.apiReachable ? 'Reachable' : 'Offline',
      tone: statusInfo?.apiReachable ? 'emerald' : 'amber'
    },
    {
      label: 'Claude path',
      value: getLanePath(liveSummary.plannerEnabled, liveSummary.plannerProfile, liveSummary.plannerModel),
      tone: gptTone
    },
    {
      label: 'Claude Code path',
      value: getLanePath(liveSummary.executorEnabled, liveSummary.executorProfile, liveSummary.executorModel),
      tone: codexTone
    },
    {
      label: 'Project',
      value: activeProjectLabel || 'Default workspace',
      tone: 'cyan'
    },
    {
      label: 'Source directory',
      value: sourceConfigured ? statusInfo.memorySummary.sourceDirectory : 'Not configured',
      tone: sourceConfigured ? 'slate' : 'amber'
    },
    {
      label: 'Task model',
      value: currentTaskModelRouting?.selectedModel || 'Policy route',
      tone: currentTaskModelRouting?.escalated ? 'amber' : 'slate'
    },
    {
      label: 'Route reason',
      value: formatRouteReason(currentTaskModelRouting),
      tone: currentTaskModelRouting?.reasonCategory ? 'cyan' : 'slate'
    },
    {
      label: 'Execution mode',
      value: statusInfo?.mode || 'manual',
      tone: 'slate'
    }
  ];

  const wsConnected = wsState === 'open';

  return (
    <div className="space-y-5">

      {/* KPI Cards */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <KpiCard
          label="Active Tasks"
          value={activeTasks.length}
          tone="slate"
          sub={activeTasks.length === 1 ? '1 task in queue' : `${activeTasks.length} tasks in queue`}
        />
        <KpiCard
          label="Pending Approvals"
          value={approvalQueue.length}
          tone={approvalQueue.length > 0 ? 'amber' : 'slate'}
          sub={approvalQueue.length > 0 ? 'Decisions needed' : 'Queue clear'}
        />
        <KpiCard
          label="Agent Status"
          value={wsConnected ? 'Connected' : 'Offline'}
          tone={wsConnected ? 'emerald' : 'rose'}
          sub={wsConnected ? 'Real-time active' : 'Check server'}
        />
        <KpiCard
          label="Freshest Lane"
          value={freshestSourceLabel || 'None'}
          tone="cyan"
          sub="Last agent response"
        />
      </div>

      {/* Execution alert banner */}
      {currentTaskExecutionAlert && (
        <div className={`flex items-center gap-3 rounded-xl border px-4 py-3 ${
          currentTaskExecutionAlert.tone === 'rose'
            ? 'border-rose-500/30 bg-rose-500/5'
            : 'border-amber-500/30 bg-amber-500/5'
        }`}>
          <div className="min-w-0">
            <p className={`text-xs font-medium uppercase tracking-widest ${
              currentTaskExecutionAlert.tone === 'rose' ? 'text-rose-300' : 'text-amber-300'
            }`}>
              {currentTaskExecutionAlert.summary}
            </p>
            {currentTaskExecutionAlert.detail && (
              <p className="mt-1 text-sm text-slate-200">{currentTaskExecutionAlert.detail}</p>
            )}
          </div>
        </div>
      )}

      {/* Next action banner */}
      <NextActionBanner card={nextActionCard} onNavigate={onSetSelectedView} />

      {/* Main content: activity feed + system status */}
      <div className="grid gap-5 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <ActivityFeed entries={latestActivityEntries ?? []} />
        </div>
        <div>
          <SystemStatusPanel
            items={statusItems}
            loading={statusLoading}
            error={statusError}
          />
        </div>
      </div>

    </div>
  );
}
