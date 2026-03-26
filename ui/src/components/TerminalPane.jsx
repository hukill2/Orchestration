import React, { useEffect, useRef, useState } from 'react';
import { formatLocalTimestamp } from '../utils/dateTime';

const TONE_DOT = {
  slate: 'bg-slate-500',
  cyan: 'bg-cyan-400',
  emerald: 'bg-emerald-400',
  amber: 'bg-amber-400',
  rose: 'bg-rose-400'
};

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

async function copyText(text) {
  if (navigator?.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'absolute';
  ta.style.left = '-9999px';
  document.body.appendChild(ta);
  ta.select();
  document.execCommand('copy');
  document.body.removeChild(ta);
}

export default function TerminalPane({
  title = 'Terminal',
  entries = [],
  laneStatus = 'Idle',
  laneTone = 'slate',
  isActive = false,
  onSelect,
  runtimeState = null,
  loading = false,
  errorMessage = '',
  onClearChat,
  footer = null
}) {
  const bottomRef = useRef(null);
  const [copiedId, setCopiedId] = useState('');

  // Auto-scroll to bottom whenever new entries arrive
  useEffect(() => {
    bottomRef.current?.scrollIntoView?.({ behavior: 'smooth' });
  }, [entries.length]);

  const handleCopy = async (e, entry) => {
    e.stopPropagation();
    if (!entry?.text) return;
    try {
      await copyText(entry.text);
      setCopiedId(entry.id);
      setTimeout(() => setCopiedId((cur) => (cur === entry.id ? '' : cur)), 1500);
    } catch (err) {
      console.error('[terminal-copy]', err);
    }
  };

  const isThinking = runtimeState?.phase === 'thinking';
  const isError = !!(errorMessage || runtimeState?.phase === 'error');

  return (
    <div
      onClick={onSelect}
      className={`flex flex-col rounded-xl border transition ${
        isActive
          ? 'border-emerald-500/60 shadow-[0_0_0_1px_rgba(52,211,153,0.2)]'
          : 'border-slate-800 hover:border-slate-700'
      } ${onSelect ? 'cursor-pointer' : ''}`}
    >
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between border-b border-slate-800 bg-slate-900/80 px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <span className={`h-2 w-2 rounded-full ${TONE_DOT[laneTone] ?? TONE_DOT.slate}`} />
          <span className="text-sm font-medium text-slate-200">{title}</span>
          <span className="text-xs text-slate-500">{laneStatus}</span>
        </div>
        <div className="flex items-center gap-3">
          {isThinking && (
            <span className="animate-pulse text-xs text-emerald-400">Thinking…</span>
          )}
          {loading && !isThinking && (
            <span className="text-xs text-slate-500">Loading…</span>
          )}
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onClearChat?.(); }}
            className="text-xs text-slate-500 transition hover:text-rose-300"
          >
            Clear
          </button>
        </div>
      </div>

      {/* Error / runtime state banner */}
      {(isError || (runtimeState?.message && !isThinking)) && (
        <div className={`shrink-0 border-b px-4 py-2 text-xs ${
          isError
            ? 'border-rose-500/20 bg-rose-500/5 text-rose-300'
            : 'border-slate-800 bg-slate-950/50 text-slate-400'
        }`}>
          {errorMessage || runtimeState?.message}
        </div>
      )}

      {/* Message log — full scrollable history */}
      <div
        className="flex-1 overflow-y-auto bg-slate-950/60 px-4 py-3"
        style={{ maxHeight: '32rem', minHeight: '8rem' }}
      >
        {entries.length === 0 && (
          <p className="py-10 text-center text-sm text-slate-500">No messages yet.</p>
        )}
        <div className="space-y-3">
          {entries.map((entry) => {
            const isUser = isUserEntry(entry);
            const assistantLabel = title.replace(/\s+terminal$/i, '') || title;
            return (
              <article
                key={entry.id}
                className={`flex flex-col max-w-[92%] rounded-xl border px-3 py-2.5 ${
                  isUser
                    ? 'ml-auto border-slate-700 bg-slate-800'
                    : 'mr-auto border-slate-800 bg-slate-900/70'
                }`}
              >
                <div className="mb-1.5 flex items-center justify-between gap-3">
                  <span className="text-xs font-medium text-slate-500">
                    {isUser ? 'You' : assistantLabel}
                    {entry.timestamp ? ` · ${formatLocalTimestamp(entry.timestamp, '')}` : ''}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => handleCopy(e, entry)}
                    className="shrink-0 rounded border border-slate-700 px-2 py-0.5 text-xs text-slate-500 transition hover:border-cyan-500/50 hover:text-cyan-300"
                  >
                    {copiedId === entry.id ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <p className="whitespace-pre-wrap break-words font-mono text-sm leading-relaxed text-slate-100">
                  {entry.text}
                </p>
              </article>
            );
          })}
        </div>
        <div ref={bottomRef} />
      </div>

      {/* Footer slot — operator input */}
      {footer && (
        <div className="shrink-0 border-t border-slate-800 bg-slate-900/60 px-4 py-3">
          {footer}
        </div>
      )}
    </div>
  );
}
