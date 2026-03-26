from pathlib import Path
lines=Path('src/App.jsx').read_text().splitlines()
for idx in range(5470, 5590):
    if idx < len(lines):
        print(f"{idx+1:04d}: {lines[idx]}")
