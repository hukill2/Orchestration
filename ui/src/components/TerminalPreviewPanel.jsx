import React from 'react';
import { formatLocalTimestamp } from '../utils/dateTime';

const STATUS_TONE_CLASSES = {
  slate: 'border-slate-700 bg-slate-900/70 text-slate-200',
  cyan: 'border-cyan-500/40 bg-cyan-500/10 text-cyan-100',
  emerald: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-100',
  amber: 'border-amber-500/40 bg-amber-500/10 text-amber-100'
};

const EmptyState = ({ text }) => (
  <div className="rounded-xl border border-dashed border-slate-800/70 bg-slate-950/40 px-4 py-6 text-[11px] text-slate-500">
    {text}
  </div>
);

function isUserEntry(entry) {
  const type = String(entry?.type ?? '').trim().toLowerCase();
  return (
    type === 'prompt' ||
    type === 'operator' ||
    type === 'user' ||
    type === 'manual.operator' ||
    type === 'manual.prompt' ||
    type.endsWith('.prompt')
  );
}

function formatEntryTimestamp(value) {
  return formatLocalTimestamp(value, '');
}

async function copyMessageText(text) {
  if (navigator?.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', 'true');
  textarea.style.position = 'absolute';
  textarea.style.left = '-9999px';
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand('copy');
  document.body.removeChild(textarea);
}

export default function TerminalPreviewPanel({
  panelTestId,
  title,
  entries = [],
  latestEntryId,
  lastUserEntry = null,
  lastAgentEntry = null,
  laneStatus = 'Idle',
  lanePath = 'No execution path configured',
  laneTone = 'slate',
  isFreshest = false,
  isActive = false,
  onSelect,
  stageLabel = '',
  emptyAgentText = 'No agent response yet.',
  advancedSummary = 'Advanced details',
  runtimeState = null,
  loading = false,
  errorMessage = '',
  onClearChat,
  children
}) {
  const [copiedEntryId, setCopiedEntryId] = React.useState('');
  const latestEntry = entries.at(-1) ?? null;
  const recentEntries = entries.slice(-2);
  const assistantLabel = title.replace(/\s+terminal$/i, '') || title;
  const badgeClasses = STATUS_TONE_CLASSES[laneTone] ?? STATUS_TONE_CLASSES.slate;
  const showSelectionBadge = isActive && laneStatus.toLowerCase() !== 'selected';
  const panelClasses = isActive
    ? 'border-emerald-500 shadow-[0_0_0_1px_rgba(35,134,54,0.8),0_0_18px_rgba(35,134,54,0.18)]'
    : 'border-slate-800 hover:border-slate-600';

  const handleCopy = async (event, entry) => {
    event.stopPropagation();
    if (!entry?.text) {
      return;
    }
    try {
      await copyMessageText(entry.text);
      setCopiedEntryId(entry.id);
      window.setTimeout(() => {
        setCopiedEntryId((current) => (current === entry.id ? '' : current));
      }, 1500);
    } catch (error) {
      console.error('[terminal-copy] failed', error);
    }
  };

  return (
    <section
      data-testid={panelTestId}
      onClick={onSelect}
      className={`cursor-pointer rounded-2xl border bg-slate-900/70 p-4 shadow-lg shadow-slate-950/20 transition ${panelClasses}`}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">{title}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className={`rounded-full border px-3 py-1 text-[10px] uppercase tracking-[0.3em] ${badgeClasses}`}>
              {laneStatus}
            </span>
            {isFreshest && (
              <span className="rounded-full border border-cyan-500/40 bg-cyan-500/10 px-3 py-1 text-[10px] uppercase tracking-[0.3em] text-cyan-100">
                Freshest
              </span>
            )}
            {showSelectionBadge && (
              <span className="rounded-full border border-emerald-500/60 bg-emerald-500/10 px-3 py-1 text-[10px] uppercase tracking-[0.3em] text-emerald-100">
                Selected
              </span>
            )}
          </div>
          <p className="mt-2 text-[11px] text-slate-500">{lanePath}</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onClearChat?.();
            }}
            className="rounded-full border border-slate-700 px-3 py-2 text-[10px] uppercase tracking-[0.3em] text-slate-300 transition hover:border-rose-400 hover:text-rose-100"
          >
            Clear chat
          </button>
          <div className="rounded-xl border border-slate-800 bg-slate-950/50 px-3 py-2 text-right text-[11px] text-slate-400">
            <p>Last event</p>
            <p className="mt-1 text-slate-200">{latestEntry?.type || 'none'}</p>
          </div>
        </div>
      </div>

      {stageLabel ? (
        <div className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-[11px] text-amber-100">
          <p className="text-[10px] uppercase tracking-[0.3em] text-amber-200">Staged review</p>
          <p className="mt-2">{stageLabel}</p>
        </div>
      ) : null}

      {(loading || runtimeState?.message || errorMessage) ? (
        <div
          className={`mt-4 rounded-xl border px-3 py-2 text-[11px] ${
            errorMessage || runtimeState?.phase === 'error'
              ? 'border-rose-500/30 bg-rose-500/5 text-rose-100'
              : runtimeState?.phase === 'thinking'
                ? 'border-emerald-500/30 bg-emerald-500/5 text-emerald-100'
                : 'border-slate-800 bg-slate-950/50 text-slate-300'
          }`}
        >
          <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">Lane state</p>
          <p className="mt-2">
            {errorMessage || runtimeState?.message || (loading ? 'Refreshing terminal...' : '')}
          </p>
        </div>
      ) : null}

      <div className="mt-4 rounded-2xl border border-slate-800 bg-slate-950/50">
        <div className="border-b border-slate-800 px-4 py-3">
          <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">Recent messages</p>
          <p className="mt-2 text-[11px] text-slate-500">
            Scroll the latest exchange in this lane. Copy any individual message inline.
          </p>
        </div>
        <div className="max-h-[22rem] space-y-3 overflow-y-auto px-4 py-4 sm:max-h-[28rem]" data-testid={`${panelTestId}-message-feed`}>
          {recentEntries.length === 0 && (
            <EmptyState text={lastAgentEntry ? 'No recent thread entries yet.' : emptyAgentText} />
          )}
          {recentEntries.map((entry) => {
            const entryIsUser = isUserEntry(entry);
            const bubbleClasses = entryIsUser
              ? 'ml-auto border-slate-700 bg-slate-800/90 text-slate-100'
              : 'mr-auto border-slate-800 bg-slate-900/70 text-slate-100';
            const label = entryIsUser ? 'You' : title;
            return (
              <article
                key={entry.id}
                data-newest={entry.id === latestEntryId ? 'true' : 'false'}
                className={`max-w-[92%] rounded-2xl border p-3 shadow-sm ${bubbleClasses}`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">
                      {entryIsUser ? 'You' : assistantLabel}
                    </p>
                    <p className="mt-1 text-[10px] uppercase tracking-[0.2em] text-slate-600">
                      {entry.type || 'entry'}
                      {entry.timestamp ? ` · ${formatEntryTimestamp(entry.timestamp)}` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={(event) => handleCopy(event, entry)}
                    className="rounded-full border border-slate-700 px-2 py-1 text-[10px] uppercase tracking-[0.2em] text-slate-300 transition hover:border-cyan-400 hover:text-cyan-100"
                    aria-label={`Copy message ${entry.id}`}
                  >
                    {copiedEntryId === entry.id ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <p className="mt-3 whitespace-pre-wrap break-words text-[12px] leading-6 text-slate-100">
                  {entry.text}
                </p>
              </article>
            );
          })}
        </div>
      </div>

      <details
        data-testid={`${panelTestId}-advanced`}
        className="mt-4 rounded-xl border border-slate-800 bg-slate-950/50 p-3 text-[11px] text-slate-300"
      >
        <summary className="cursor-pointer text-[10px] uppercase tracking-[0.3em] text-slate-500">
          {advancedSummary}
        </summary>
        <div className="mt-3 space-y-3">
          <div>
            <p className="text-[10px] uppercase tracking-[0.3em] text-slate-500">Recent thread entries</p>
            <div className="mt-2 space-y-2">
              {recentEntries.length === 0 && <EmptyState text="No recent thread entries yet." />}
              {[...recentEntries].reverse().map((entry) => (
                <div
                  key={entry.id}
                  data-newest={entry.id === latestEntryId ? 'true' : 'false'}
                  className={`rounded-lg border border-slate-800 bg-slate-900/60 p-2 ${
                    entry.id === latestEntryId ? 'ring-2 ring-emerald-500/60' : ''
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] uppercase tracking-[0.3em] text-slate-500">
                      {entry.type || 'entry'}
                    </span>
                    {entry.id === latestEntryId && (
                      <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[9px] uppercase tracking-[0.3em] text-white">
                        Newest
                      </span>
                    )}
                  </div>
                  <p className="mt-2 whitespace-pre-wrap break-words text-[11px] leading-5 text-slate-200">
                    {entry.text}
                  </p>
                </div>
              ))}
            </div>
          </div>
          {children}
        </div>
      </details>
    </section>
  );
}
