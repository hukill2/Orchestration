from pathlib import Path
lines=Path('src/App.test.jsx').read_text().splitlines()
for idx in range(190, 230):
    print(f'{idx+1:04d}: {lines[idx]}')
