from pathlib import Path
path = Path('src/App.jsx')
text = path.read_text()
marker = '      <div className="mx-auto max-w-6xl space-y-6 px-4 py-6">'
if marker not in text:
    raise SystemExit('marker missing')
new_start = ('      <div className="mx-auto flex max-w-6xl gap-6 px-4 py-6">\n'
             '        <aside className="hidden w-52 flex-col gap-6 rounded-2xl border border-slate-800 bg-slate-900/70 p-5 text-xs uppercase tracking-[0.3em] text-slate-500 md:flex">\n'
             '          <p className="text-[11px] text-slate-400">Operator navigation</p>\n'
             '          <nav className="flex flex-col gap-3 text-sm uppercase tracking-[0.3em] text-slate-400">\n'
             '            <button className="rounded-full border border-slate-800/60 px-3 py-2 text-left text-[11px] text-slate-200 transition hover:border-cyan-400/60">Home</button>\n'
             '            <button className="rounded-full border border-slate-800/60 px-3 py-2 text-left text-[11px] text-slate-200 transition hover:border-cyan-400/60">Alerts</button>\n'
             '            <button className="rounded-full border border-slate-800/60 px-3 py-2 text-left text-[11px] text-slate-200 transition hover:border-cyan-400/60">Tasks</button>\n'
             '          </nav>\n'
             '          <p className="text-[10px] text-slate-500">Quick access to home, alert, and task views.</p>\n'
             '        </aside>\n'
             '        <main className="flex-1 space-y-6">\n')
text = text.replace(marker, new_start, 1)
idx = text.rfind('</section>')
if idx == -1:
    raise SystemExit('no closing section')
tail = ('        </section>\n\n'
        '      </main>\n'
        '    </div>\n'
        '  </div>\n'
        '  );\n'
        '}\n')
text = text[:idx] + tail
path.write_text(text)
print('layout updated')
