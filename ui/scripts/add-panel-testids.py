from pathlib import Path
path=Path('src/App.jsx')
text=path.read_text()
old='            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-xs text-slate-300">\n              <p className="text-[11px] text-slate-500">Codex</p>'
new='            <div data-testid="codex-panel" className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-xs text-slate-300">\n              <p className="text-[11px] text-slate-500">Codex</p>'
if old not in text:
    raise SystemExit('codex block not found')
text=text.replace(old,new,1)
old_chat='            <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-xs text-slate-300">\n              <p className="text-[11px] text-slate-500">ChatGPT</p>'
new_chat='            <div data-testid="chat-panel" className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-xs text-slate-300">\n              <p className="text-[11px] text-slate-500">ChatGPT</p>'
if old_chat not in text:
    raise SystemExit('chat block not found')
text=text.replace(old_chat,new_chat,1)
path.write_text(text)
print('assigned data-testid to terminals')
