from pathlib import Path
lines=Path('src/App.jsx').read_text().splitlines()
for idx in range(520, 640):
    print(f"{idx+1:04d}: {lines[idx]}")
