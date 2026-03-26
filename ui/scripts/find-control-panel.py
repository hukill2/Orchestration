from pathlib import Path
lines = Path('src/App.jsx').read_text().splitlines()
for idx, line in enumerate(lines):
    if 'Control Panel' in line:
        start = max(0, idx - 5)
        for j in range(start, start + 40):
            if j < len(lines):
                print(f'{j+1:04d}: {lines[j]}')
        break
