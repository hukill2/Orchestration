import React, { useRef } from 'react';

const TONE_CLASSES = {
  slate: 'border-slate-800 bg-slate-950/60 text-slate-300',
  cyan: 'border-cyan-500/30 bg-cyan-500/5 text-cyan-100',
  emerald: 'border-emerald-500/30 bg-emerald-500/5 text-emerald-100',
  amber: 'border-amber-500/30 bg-amber-500/5 text-amber-100',
  rose: 'border-rose-500/30 bg-rose-500/5 text-rose-100'
};

function formatRouteReason(route) {
  if (!route) return 'Policy route';
  if (route.reasonCategory === 'operator_override') return 'Operator override';
  if (!route.escalated || !route.reasonCategory) return 'Policy route';
  return route.reasonCategory.replace(/_/g, ' ');
}

export default function OperatorInputArea({
  terminalLabel = 'Terminal',
  operatorInput = '',
  onOperatorInputChange,
  uploadedFiles = [],
  onUploadedFiles,
  onClearUploadedFiles,
  onReviewed,
  onApprove,
  onRejectRetry,
  onSend,
  activeControlMessage = '',
  activeReviewStage = null,
  currentTaskPlan = null,
  currentTaskModelRouting = null,
  planReferenceEnabled = true,
  onPlanReferenceEnabledChange,
  taskModelOverrideSelection = '',
  onTaskModelOverrideSelectionChange,
  taskModelOverrideCustomModel = '',
  onTaskModelOverrideCustomModelChange,
  taskModelOverrideReason = '',
  onTaskModelOverrideReasonChange,
  taskModelOverrideOptions = [],
  activeTerminalCanOverrideTaskModel = false,
  operatorInterjectionRequired = false,
  operatorInterjectionReason = ''
}) {
  const fileInputRef = useRef(null);

  return (
    <div className="space-y-3">
      {/* Operator interjection flag */}
      {operatorInterjectionRequired && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-100">
          <p className="font-medium uppercase tracking-wider text-amber-300">Operator input flagged</p>
          <p className="mt-1 text-slate-200">{operatorInterjectionReason || 'This task needs your input before the next run.'}</p>
        </div>
      )}

      {/* Textarea */}
      <textarea
        value={operatorInput}
        onChange={(e) => onOperatorInputChange(e.target.value)}
        placeholder={`Message ${terminalLabel} or leave blank to approve the reviewed handoff as-is.`}
        rows={3}
        className="w-full rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 font-mono text-sm text-slate-200 placeholder-slate-600 resize-none focus:border-slate-600 focus:outline-none"
      />

      {/* Uploaded files */}
      {uploadedFiles.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {uploadedFiles.map((file) => (
            <span
              key={`${file.name}-${file.size}`}
              className="rounded-full border border-cyan-500/30 bg-cyan-500/5 px-2.5 py-0.5 text-xs text-cyan-200"
            >
              {file.name}
            </span>
          ))}
        </div>
      )}

      {/* Action buttons */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onSend}
          className="rounded-lg border border-cyan-500/80 px-4 py-2 text-sm font-medium text-cyan-100 transition hover:bg-cyan-500/20"
        >
          Send
        </button>
        <button
          type="button"
          onClick={onReviewed}
          className={`rounded-lg border px-3 py-2 text-sm font-medium transition ${
            activeReviewStage
              ? 'border-emerald-500 bg-emerald-500/15 text-emerald-100'
              : 'border-slate-700 text-slate-300 hover:border-slate-500'
          }`}
        >
          Review
        </button>
        <button
          type="button"
          onClick={onApprove}
          disabled={!activeReviewStage?.text}
          className="rounded-lg border border-emerald-500/70 px-3 py-2 text-sm font-medium text-emerald-200 transition hover:bg-emerald-500/15 disabled:opacity-40"
        >
          Approve
        </button>
        <button
          type="button"
          onClick={onRejectRetry}
          className="rounded-lg border border-rose-500/70 px-3 py-2 text-sm font-medium text-rose-200 transition hover:bg-rose-500/15"
        >
          Retry
        </button>
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="ml-auto rounded-lg border border-slate-700 px-3 py-2 text-sm text-slate-400 transition hover:border-slate-500 hover:text-slate-200"
        >
          Attach
        </button>
        {uploadedFiles.length > 0 && (
          <button
            type="button"
            onClick={onClearUploadedFiles}
            className="rounded-lg border border-slate-700 px-2 py-2 text-xs text-slate-500 transition hover:text-rose-300"
          >
            Clear files
          </button>
        )}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          aria-label="Upload file"
          onChange={(e) => onUploadedFiles(e.target.files)}
        />
      </div>

      {/* Advanced controls in a collapsible */}
      <details className="rounded-lg border border-slate-800 bg-slate-950/40">
        <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-slate-500 hover:text-slate-300">
          Advanced options
        </summary>
        <div className="space-y-3 px-3 pb-3 pt-2">
          {/* Plan reference toggle */}
          <label className="flex items-center justify-between gap-3 text-xs text-slate-400">
            <span>Reference stored Claude plan when forwarding to Claude Code.</span>
            <input
              type="checkbox"
              checked={planReferenceEnabled}
              onChange={(e) => onPlanReferenceEnabledChange(e.target.checked)}
              className="h-4 w-4 rounded border-slate-700 bg-slate-950 text-emerald-500"
            />
          </label>

          {/* Model override */}
          <div>
            <p className="mb-1.5 text-xs font-medium uppercase tracking-widest text-slate-500">One-off model override</p>
            {currentTaskModelRouting?.selectedModel && (
              <p className="mb-2 text-xs text-slate-500">
                Policy: {currentTaskModelRouting.selectedModel}
                {currentTaskModelRouting.escalated ? ' (escalated)' : ''} — {formatRouteReason(currentTaskModelRouting)}
              </p>
            )}
            <select
              aria-label="One-off task model override"
              value={taskModelOverrideSelection}
              onChange={(e) => onTaskModelOverrideSelectionChange(e.target.value)}
              disabled={!activeTerminalCanOverrideTaskModel}
              className="w-full rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-200 disabled:opacity-50"
            >
              <option value="">Use policy route</option>
              {taskModelOverrideOptions.map((opt) => (
                <option key={opt} value={opt}>{opt}</option>
              ))}
              <option value="__custom__">Custom model…</option>
            </select>
            {taskModelOverrideSelection === '__custom__' && (
              <input
                aria-label="Custom task model override"
                value={taskModelOverrideCustomModel}
                onChange={(e) => onTaskModelOverrideCustomModelChange(e.target.value)}
                disabled={!activeTerminalCanOverrideTaskModel}
                placeholder="Custom model id"
                className="mt-2 w-full rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-200 disabled:opacity-50"
              />
            )}
            <input
              aria-label="Task model override reason"
              value={taskModelOverrideReason}
              onChange={(e) => onTaskModelOverrideReasonChange(e.target.value)}
              disabled={!activeTerminalCanOverrideTaskModel}
              placeholder="Audit reason for this override"
              className="mt-2 w-full rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-200 disabled:opacity-50"
            />
            {!activeTerminalCanOverrideTaskModel && (
              <p className="mt-1 text-xs text-slate-500">Select the terminal that owns the current task to override the model.</p>
            )}
          </div>

          {/* Current plan */}
          {(currentTaskPlan?.summary || currentTaskPlan?.directive) && (
            <div className="rounded-lg border border-cyan-500/20 bg-cyan-500/5 p-3">
              <p className="text-xs font-medium uppercase tracking-widest text-cyan-400">Stored plan</p>
              {currentTaskPlan.summary && (
                <pre className="mt-2 whitespace-pre-wrap break-words font-sans text-xs leading-relaxed text-slate-200">
                  {currentTaskPlan.summary}
                </pre>
              )}
            </div>
          )}

          {activeControlMessage && (
            <p className="text-xs text-slate-500">{activeControlMessage}</p>
          )}
        </div>
      </details>
    </div>
  );
}
