from pathlib import Path
lines=Path('src/App.jsx').read_text().splitlines()
for i in range(3900, 3980):
    print(f'{i+1:04d}: {lines[i]}')
