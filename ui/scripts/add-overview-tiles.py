from pathlib import Path
path = Path('src/App.jsx')
text = path.read_text()
marker = '          <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">'
idx = text.find(marker)
if idx == -1:
    raise SystemExit('p-5 section not found')
overview = '''          <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-xs text-slate-300">
                <p className="text-[11px] text-slate-400">System health</p>
                <p className="text-lg font-semibold text-white">{statusInfo?.status ?? 'Unknown'}</p>
                <p className="text-[11px] text-slate-500">Mode: {mode}</p>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-xs text-slate-300">
                <p className="text-[11px] text-slate-400">Source directory</p>
                <p className="text-sm text-white">{statusInfo?.memorySummary?.sourceDirectory || 'Not set'}</p>
                <p className="text-[11px] text-slate-500">Saved with {remoteProject || 'default'}</p>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-xs text-slate-300">
                <p className="text-[11px] text-slate-400">Freshest update</p>
                <p className="text-lg font-semibold text-white">{freshestSourceLabel}</p>
                <p className="text-[11px] text-slate-500">Last timeline: {timelineEntries[0]?.eventType ?? 'unknown'}</p>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-xs text-slate-300">
                <p className="text-[11px] text-slate-400">Alerts + Tasks</p>
                <p className="text-sm text-white">{timelineEntries.length} timeline entries</p>
                <p className="text-[11px] text-slate-500">{activeTasks.length} tasks loaded</p>
              </div>
            </div>
          </section>
'''
text = text[:idx] + overview + text[idx:]
path.write_text(text)
print('overview tiles inserted')
