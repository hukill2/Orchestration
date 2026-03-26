from pathlib import Path
lines=Path('src/App.jsx').read_text().splitlines()
for idx in range(5530, 5585):
    print(idx+1, repr(lines[idx]))
