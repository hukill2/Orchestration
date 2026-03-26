from pathlib import Path
lines=Path('src/create-app.js').read_text().splitlines()
for idx,line in enumerate(lines,1):
    if 'withProject' in line:
        print(f"{idx:04d}: {line}")
