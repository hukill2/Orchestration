from pathlib import Path
path=Path('src/App.jsx')
text=path.read_text()
marker='            <div className="flex flex-wrap gap-2">'
next_marker='            <div className="space-y-2 text-sm">'
start=text.find(marker)
if start==-1:
    raise SystemExit('start marker missing')
end=text.find(next_marker, start)
if end==-1:
    raise SystemExit('next marker missing')
text=text[:start]+text[end:]
path.write_text(text)
print('removed redundant control row')
