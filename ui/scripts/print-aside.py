from pathlib import Path
lines=Path('src/App.jsx').read_text().splitlines()
for idx in range(3810, 3875):
    print(f"{idx:04d}: {lines[idx]}")
