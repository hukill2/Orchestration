from pathlib import Path
path = Path('src/App.jsx')
text = path.read_text()
marker = '            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">'
start = text.find(marker)
if start == -1:
    raise SystemExit('panel div not found')
section_end = text.find('</section>', start)
if section_end == -1:
    raise SystemExit('section end missing')
insert_pos = section_end + len('</section>')
if 'Project source directory' in text:
    raise SystemExit('project section already present?')
new_section = '''
          <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
            <div className="space-y-3 text-sm">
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
                    placeholder="Enter the project source directory (e.g. /projects/jupiter)"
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
            </div>
          </section>
'''
text = text[:insert_pos] + new_section + text[insert_pos:]
path.write_text(text)
print('reinserted directory stanza')
