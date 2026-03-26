from pathlib import Path
path = Path('src/App.jsx')
text = path.read_text()
if "const [selectedView" in text:
    raise SystemExit('selectedView already present')
marker = '  const [timelineError'
if marker not in text:
    raise SystemExit('timeline marker missing')
text = text.replace(marker, "  const [selectedView, setSelectedView] = useState('home');\n  " + marker, 1)
start = '        <main className="flex-1 space-y-6">'
if start not in text:
    raise SystemExit('main start missing')
prefix, rest = text.split(start, 1)
if '</main>' not in rest:
    raise SystemExit('main end missing')
inner, suffix = rest.split('</main>', 1)
home_inner = inner.strip('\n')
new_inner = (
    '        {selectedView === \'home\' ? (\n'
    '          <>\n'
    f'{home_inner}\n'
    '          </>\n'
    '        ) : selectedView === \'alerts\' ? (\n'
    '          <section className=\"rounded-2xl border border-slate-800 bg-slate-900/70 p-5\">\n'
    '            <h3 className=\"text-sm uppercase tracking-[0.3em] text-slate-400\">Alerts</h3>\n'
    '            <p className=\"text-xs text-slate-500\">Placeholder alert overview.</p>\n'
    '          </section>\n'
    '        ) : (\n'
    '          <section className=\"rounded-2xl border border-slate-800 bg-slate-900/70 p-5\">\n'
    '            <h3 className=\"text-sm uppercase tracking-[0.3em] text-slate-400\">Tasks</h3>\n'
    '            <p className=\"text-xs text-slate-500\">Placeholder task overview.</p>\n'
    '          </section>\n'
    '        )}\n'
)
text = prefix + start + '\n' + new_inner + suffix
path.write_text(text)
print('view state added')
