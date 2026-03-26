from pathlib import Path
lines=Path('src/App.jsx').read_text().splitlines()
for idx,line in enumerate(lines,1):
    if 5470<=idx<=5560:
        print(f'{idx:04d}: {line}')
