from pathlib import Path
lines=Path('src/create-app.js').read_text().splitlines()
for idx in range(1, 120):
    print(f"{idx:03d}: {lines[idx-1]}")
