from pathlib import Path
file = Path('src') / 'App.jsx'
text = file.read_text()
lt = chr(60)
grid_start_marker = '          ' + lt + 'div className=\'mt-3 grid gap-3 md:grid-cols-2\''
grid_end_marker = '          ' + lt + '/div        ' + lt + '/section
start = text.find(grid_start_marker)
if start == -1: raise SystemExit('grid start not found')
end = text.find(grid_end_marker, start)
if end == -1: raise SystemExit('grid end not found')
grid = text[start:end]
marker = '            ' + lt + 'div className=\'rounded-xl border border-slate-800 bg-slate-950/70 p-3 text-xs text-slate-300\''
pos = []
idx = 0
while True:
