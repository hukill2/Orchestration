from pathlib import Path
path = Path('src/App.jsx')
text = path.read_text()
old = (
    '          <div className="mt-4 flex flex-col gap-3">\n'
    '            <div className="flex flex-wrap gap-2">\n'
    '              <button\n'
    '                onClick={() => handleRemoteAction('approve')}\n'
    '                className="rounded-full border border-cyan-500 px-4 py-2 text-xs uppercase tracking-[0.4em] text-cyan-200 transition hover:bg-cyan-500/20"\n'
    '              >\n'
    '                Approve\n'
    '              </button>\n'
    '              <button\n'
    '                className="rounded-full border border-slate-800 px-4 py-2 text-xs uppercase tracking-[0.4em] text-slate-300 transition hover:border-cyan-400 hover:text-white"\n'
    '              >\n'
    '                Edit\n'
    '              </button>\n'
    '              <button\n'
    '                onClick={() => handleRemoteAction('reject')}\n'
    '                className="rounded-full border border-rose-500 px-4 py-2 text-xs uppercase tracking-[0.4em] text-rose-200 transition hover:bg-rose-500/20"\n'
    '              >\n'
    '                Reject\n'
    '              </button>\n'
    '            </div>\n'
    '            <div className="space-y-2 text-sm">\n'
)
new = (
    '          <div className="mt-4 flex flex-col gap-3">\n'
    '            <div className="space-y-2 text-sm">\n'
)
if old not in text:
    raise SystemExit('control panel block not found')
text = text.replace(old, new, 1)
path.write_text(text)
print('control panel buttons removed')
