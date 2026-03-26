from pathlib import Path
lines=Path('src/state-manager.js').read_text().splitlines()
for idx in range(1,80):
    print(f"{idx:03d}: {lines[idx-1]}")
