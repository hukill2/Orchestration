from pathlib import Path
path=Path('src/App.jsx')
text=path.read_text()
start_marker='        <aside className="hidden w-52 flex-col gap-6 rounded-2xl border border-slate-800 bg-slate-900/70 p-5 text-xs uppercase tracking-[0.3em] text-slate-500 md:flex">'
end_marker='          <p className="text-[10px] text-slate-500">Quick access to home, alert, and task views.</p>\n          </aside>'
start=text.find(start_marker)
if start==-1:
    raise SystemExit('old aside start not found')
end=text.find(end_marker,start)
if end==-1:
    raise SystemExit('old aside end not found')
end+=len(end_marker)
new_aside='        <aside className={`fixed inset-y-0 left-0 z-30 flex w-64 flex-col gap-6 overflow-y-auto rounded-2xl border border-slate-800 bg-slate-900/90 p-5 text-xs uppercase tracking-[0.3em] text-slate-500 transition-transform duration-200 md:static md:flex md:translate-x-0 ${sidebarOpen ? "translate-x-0" : "-translate-x-full"}`}>
          <p className="text-[11px] text-slate-400">Operator navigation</p>
          <nav className="flex flex-col gap-3 text-sm uppercase tracking-[0.3em] text-slate-400">
            <button
              onClick={() => setSelectedView('home')}
              className={`rounded-full border px-3 py-2 text-left text-[11px] transition ${
                selectedView === 'home' ? 'border-cyan-400 text-white' : 'border-slate-800/60 text-slate-200 hover:border-cyan-400/60'
              }`}
            >
              Home
            </button>
            <button
              onClick={() => setSelectedView('alerts')}
              className={`rounded-full border px-3 py-2 text-left text-[11px] transition ${
                selectedView === 'alerts' ? 'border-cyan-400 text-white' : 'border-slate-800/60 text-slate-200 hover:border-cyan-400/60'
              }`}
            >
              Alerts
            </button>
            <button
              onClick={() => setSelectedView('tasks')}
              className={`rounded-full border px-3 py-2 text-left text-[11px] transition ${
                selectedView === 'tasks' ? 'border-cyan-400 text-white' : 'border-slate-800/60 text-slate-200 hover:border-cyan-400/60'
              }`}
            >
              Tasks
            </button>
          </nav>
          <p className="text-[10px] text-slate-500">Quick access to home, alert, and task views.</p>
          <div className="mt-6 space-y-6">
            <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 text-xs text-slate-300 space-y-3">
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>Control Panel</span>
                <span className="text-[10px] uppercase tracking-[0.3em] text-slate-500">global</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {['manual', 'auto', 'remote'].map((option) => (
                  <button
                    key={option}
                    onClick={() => handleModeToggle(option)}
                    disabled={modeUpdating}
                    className={`rounded-full border px-3 py-1 text-left text-[11px] transition ${
                      mode === option
                        ? 'border-cyan-400 bg-cyan-500/10 text-white'
                        : 'border-slate-800 bg-slate-900/40 text-slate-400 hover:border-cyan-400/60'
                    }`}
                  >
                    {option}
                  </button>
                ))}
              </div>
              <div className="rounded-xl border border-slate-800/70 bg-slate-950/60 p-3 text-[11px] text-slate-300 space-y-1">
                <p>Mode: <span className="text-white">{mode}</span></p>
                <p>Source directory: <span className="text-white">{statusInfo?.memorySummary?.sourceDirectory || 'Not set'}</span></p>
                <p>Freshest update: <span className="text-white">{freshestSourceLabel}</span></p>
                <p>Last remote status: <span className="text-white">{remoteStatus || 'Awaiting sync'}</span></p>
              </div>
            </section>
            <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 text-xs text-slate-300 space-y-3">
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>Settings</span>
                <span className="text-[10px] uppercase tracking-[0.3em] text-slate-500">source</span>
              </div>
              <label className="flex flex-col gap-2 text-slate-400">
                <span className="text-xs text-slate-300">Project source directory</span>
                <div className="flex flex-col gap-2 md:flex-row">
                  <input
                    type="text"
                    value={sourceDirectory}
                    onChange={(event) => {
                      setDirectoryDirty(true);
                      setSourceDirectory(event.target.value);
                      setDirectoryError('');
                    }}
                    placeholder="Enter the project source directory (e.g. docs)"
                    className="flex-1 rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200 placeholder:text-slate-500"
                  />
                  <button
                    type="button"
                    onClick={handleDirectorySave}
                    disabled={directorySaving || !remoteProject}
                    className="rounded-xl border border-cyan-400/80 px-4 py-2 text-xs uppercase tracking-[0.4em] text-cyan-200 transition hover:bg-cyan-500/20 disabled:cursor-not-allowed disabled:border-slate-700 disabled:text-slate-500"
                  >
                    {directorySaving ? 'Saving...' : 'Save source directory'}
                  </button>
                </div>
                <span className="text-[11px] text-slate-500">
                  Current path: {statusInfo?.memorySummary?.sourceDirectory || 'Not set yet'}
                </span>
                {directoryError && <span className="text-[11px] text-rose-300">{directoryError}</span>}
              </label>
              <label className="flex flex-col gap-1 text-slate-400">
                Manual instructions
                <textarea
                  value={instructions}
                  onChange={(event) => setInstructions(event.target.value)}
                  rows={4}
                  placeholder="Summaries, priorities, context notes..."
                  className="resize-none rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-200 placeholder:text-slate-500"
                />
              </label>
              <button className="w-full rounded-xl border border-cyan-400/80 px-4 py-2 text-xs uppercase tracking-[0.4em] text-cyan-200 transition hover:bg-cyan-500/20">
                Save input
              </button>
            </section>
          </div>
        </aside>'
text=text[:start]+new_aside+text[end:]
path.write_text(text)
print('aside refreshed with mobile support and settings')
