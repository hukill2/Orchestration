from pathlib import Path
lines=Path('src/create-app.js').read_text().splitlines()
for idx in range(370, 420):
    print(f"{idx+1:03d}: {lines[idx]}")
