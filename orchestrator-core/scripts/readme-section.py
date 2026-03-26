from pathlib import Path
lines=Path('README.md').read_text().splitlines()
for idx in range(30, 90):
    print(f"{idx+1:03d}: {lines[idx]}")
