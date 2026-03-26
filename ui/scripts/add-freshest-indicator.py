from pathlib import Path
path=Path('src/App.jsx')
text=path.read_text()
marker='                  <p>Last remote status: <span className="text-slate-200">{remoteStatus || \'Awaiting sync\'}</span></p>'
if marker not in text:
    raise SystemExit('last status marker missing')
insert='                  <p>Freshest update: <span className="text-slate-200">{freshestSourceLabel}</span></p>'
text=text.replace(marker, marker + '\n' + insert, 1)
path.write_text(text)
print('freshest indicator inserted')
