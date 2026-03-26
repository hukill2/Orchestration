from pathlib import Path
path = Path('src/App.jsx')
text = path.read_text()
marker = '              <h3 className="text-sm uppercase tracking-[0.3em] text-slate-400">Control Panel</h3>'
idx = text.find(marker)
if idx == -1:
    raise SystemExit('control panel header missing')
start = text.rfind('\n            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">', 0, idx)
if start == -1:
    raise SystemExit('panel wrapper not found')
end = text.find('</section>', idx)
if end == -1:
    raise SystemExit('closing section missing')
replacement = '''            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
              <div className="flex items-center justify-between">
                <h3 className="text-sm uppercase tracking-[0.3em] text-slate-400">Control Panel</h3>
                <span className="text-[11px] text-slate-500">Global view</span>
              </div>
              <p className="text-xs text-slate-500">Global orchestrator context and quick status.</p>
              <div className="mt-4 space-y-3 text-sm">
                <div className="flex flex-wrap gap-2">
                  {['manual', 'auto', 'remote'].map((option) => (
                    <button
                      key={option}
                      onClick={() => handleModeToggle(option)}
                      disabled={modeUpdating}
                      className={`rounded-full border px-3 py-2 text-left text-[11px] transition ${
                        mode === option
                          ? 'border-cyan-400 bg-cyan-500/10 text-white'
                          : 'border-slate-800 bg-slate-900/40 text-slate-400 hover:border-cyan-400/60'
                      }`}
                    >
                      <span className="text-xs uppercase tracking-[0.3em] text-slate-500">{option}</span>
                    </button>
                  ))}
                </div>
                <div className="rounded-xl border border-slate-800/70 bg-slate-950/60 p-3 text-xs text-slate-300 space-y-1">
                  <p>Project slug: <span className="text-slate-200">{remoteProject || 'default'}</span></p>
                  <p>Source directory: <span className="text-slate-200">{statusInfo?.memorySummary?.sourceDirectory || 'Not set'}</span></p>
                  <p>Last remote status: <span className="text-slate-200">{remoteStatus || 'Awaiting sync'}</span></p>
                </div>
              </div>
            </div>
          </section>'''
text = text[:start] + replacement + text[end+len('</section>'):]
path.write_text(text)
print('control panel refreshed with closing section')
