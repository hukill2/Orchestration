import React from 'react';

export default function AlertCard({ alert, onAction }) {
  const actions = alert.actions ?? [];

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-[11px] text-slate-200">
      <div className="flex flex-col gap-2 md:flex-row md:items-start md:justify-between">
        <div>
          <p className="text-[10px] uppercase tracking-[0.28em] text-slate-500">{alert.type}</p>
          <p className="mt-1 font-semibold text-white">{alert.message}</p>
          <p className="mt-1 text-slate-400">{alert.detail || 'No additional detail'}</p>
          <div className="mt-2 flex flex-wrap gap-2 text-[10px] text-slate-500">
            <span>severity {alert.severity}</span>
            <span>task {alert.taskId || 'n/a'}</span>
            <span>corr {alert.correlationId || 'n/a'}</span>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {actions.map((action) => (
            <button
              key={action}
              onClick={() => onAction(alert, action)}
              className="rounded-full border border-slate-700 px-3 py-1 text-[10px] uppercase tracking-[0.28em] text-slate-300 transition hover:border-cyan-400 hover:text-white"
            >
              {action.replace('_', ' ')}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
