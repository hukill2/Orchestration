const fs = require('fs');
const path = require('path');
const filePath = path.join(__dirname, '..', 'src', 'App.jsx');
let content = fs.readFileSync(filePath, 'utf8');
const marker = `        <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
          <h3 className="text-sm uppercase tracking-[0.3em] text-slate-400">Agent stream preview</h3>`;
if (!content.includes('<h3 className="text-sm uppercase tracking-[0.3em] text-slate-400">Run timeline</h3>')) {
  const block = `        <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm uppercase tracking-[0.3em] text-slate-400">Run timeline</h3>
            <span className="text-[11px] text-slate-500">replay</span>
          </div>
          <div className="mt-3 grid gap-2 text-xs md:grid-cols-4">
            <label className="flex flex-col gap-1 text-slate-400">
              Task ID
              <input
                value={timelineFilters.taskId}
                onChange={(event) => timelineField('taskId', event.target.value)}
                placeholder="(selected task)"
                className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-[11px] text-slate-200"
              />
            </label>
            <label className="flex flex-col gap-1 text-slate-400">
              Correlation
              <input
                value={timelineFilters.correlationId}
                onChange={(event) => timelineField('correlationId', event.target.value)}
                className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-[11px] text-slate-200"
              />
            </label>
            <label className="flex flex-col gap-1 text-slate-400">
              Outcome
              <input
                value={timelineFilters.outcome}
                onChange={(event) => timelineField('outcome', event.target.value)}
                className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-[11px] text-slate-200"
              />
            </label>
            <label className="flex flex-col gap-1 text-slate-400">
              Event type
              <input
                value={timelineFilters.eventType}
                onChange={(event) => timelineField('eventType', event.target.value)}
                className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-[11px] text-slate-200"
              />
            </label>
          </div>
          <div className="mt-3 flex flex-wrap gap-2 text-xs">
            <button
              onClick={() => timelineField('taskId', selectedTask?.id ?? '')}
              className="rounded-full border border-cyan-500 px-3 py-1 uppercase tracking-[0.3em] text-cyan-200"
            >
              Focus task
            </button>
            <button
              onClick={() => {
                setTimelineFilters({ taskId: '', correlationId: '', outcome: '', eventType: '' });
              }}
              className="rounded-full border border-slate-800 px-3 py-1 uppercase tracking-[0.3em] text-slate-400 hover:border-slate-500"
            >
              Clear filters
            </button>
          </div>
          <div className="mt-4 max-h-80 space-y-2 overflow-y-auto text-xs text-slate-300">
            {timelineLoading && <p className="text-slate-500">Loading timeline…</p>}
            {!timelineLoading && timelineEntries.length === 0 && (
              <p className="text-slate-500">No timeline entries found for this filter set.</p>
            )}
            {!timelineLoading && timelineEntries.map((entry) => (
              <div
                key={`${entry.timestamp}-${entry.taskId ?? entry.correlationId ?? entry.type}-${entry.message}`}
                className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-[12px] text-slate-200"
              >
                <div className="flex items-center justify-between text-[10px] text-slate-500">
                  <span>{new Date(entry.timestamp).toLocaleTimeString()}</span>
                  <span>{entry.type ?? entry.eventType ?? 'event'}</span>
                </div>
                <p className="mt-1 text-[13px] font-semibold text-white">
                  {entry.message || 'Timeline event'}
                </p>
                <div className="mt-1 flex flex-wrap gap-2 text-[11px] text-slate-400">
                  <span>task {entry.taskId ?? '—'}</span>
                  <span>corr {entry.correlationId || '—'}</span>
                  <span>source {entry.decisionSource ?? '—'}</span>
                  <span>risk {entry.riskLevel || '—'}</span>
                  <span>outcome {entry.outcome || '—'}</span>
                </div>
                {entry.failureReason && (
                  <p className="text-[11px] text-rose-300">Failure: {entry.failureReason}</p>
                )}
              </div>
            ))}
          </div>
          {timelineError && <p className="mt-2 text-xs text-rose-300">{timelineError}</p>}
        </section>
`;
  if (!content.includes(marker)) {
    throw new Error('Agent stream section marker missing');
  }
  content = content.replace(marker, block + marker);
  fs.writeFileSync(filePath, content, 'utf8');
}
