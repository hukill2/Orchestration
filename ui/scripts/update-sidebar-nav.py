from pathlib import Path
path = Path('src/App.jsx')
text = path.read_text()
old = ('          <nav className="flex flex-col gap-3 text-sm uppercase tracking-[0.3em] text-slate-400">\n'
       '            <button className="rounded-full border border-slate-800/60 px-3 py-2 text-left text-[11px] text-slate-200 transition hover:border-cyan-400/60">Home</button>\n'
       '            <button className="rounded-full border border-slate-800/60 px-3 py-2 text-left text-[11px] text-slate-200 transition hover:border-cyan-400/60">Alerts</button>\n'
       '            <button className="rounded-full border border-slate-800/60 px-3 py-2 text-left text-[11px] text-slate-200 transition hover:border-cyan-400/60">Tasks</button>\n'
       '          </nav>')
new = ('          <nav className="flex flex-col gap-3 text-sm uppercase tracking-[0.3em] text-slate-400">\n'
       '            <button onClick={() => setSelectedView(\'home\')} className={`rounded-full border px-3 py-2 text-left text-[11px] transition ${selectedView === \'home\' ? \"border-cyan-400 text-white\" : \"border-slate-800/60 text-slate-200 hover:border-cyan-400/60\"}`}>Home</button>\n'
       '            <button onClick={() => setSelectedView(\'alerts\')} className={`rounded-full border px-3 py-2 text-left text-[11px] transition ${selectedView === \'alerts\' ? \"border-cyan-400 text-white\" : \"border-slate-800/60 text-slate-200 hover:border-cyan-400/60\"}`}>Alerts</button>\n'
       '            <button onClick={() => setSelectedView(\'tasks\')} className={`rounded-full border px-3 py-2 text-left text-[11px] transition ${selectedView === \'tasks\' ? \"border-cyan-400 text-white\" : \"border-slate-800/60 text-slate-200 hover:border-cyan-400/60\"}`}>Tasks</button>\n'
       '          </nav>')
if old not in text:
    raise SystemExit('nav block missing for replacement')
text = text.replace(old, new, 1)
path.write_text(text)
print('nav buttons updated')
