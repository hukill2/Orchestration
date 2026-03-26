from pathlib import Path
lines=Path('src/App.jsx').read_text().splitlines()
start=None
end=None
for idx,line in enumerate(lines):
    if '<main className="flex-1 space-y-6">' in line:
        start=idx
    if start is not None and line.strip() == '</main>' and idx > start:
        end=idx
        break
print('main indices', start, end)
print('\n'.join(f'{i+1:04d}: {lines[i]}' for i in range(start, min(len(lines), start+40))))
if end is not None:
    print('--- closing ---')
    print('\n'.join(f'{i+1:04d}: {lines[i]}' for i in range(end-5, end+5)))
