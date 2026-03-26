from pathlib import Path
lines=Path('src/App.jsx').read_text().splitlines()
for idx,line in enumerate(lines,1):
    if 5560 <= idx <= 5660:
        print(f"{idx:04d}: {line}")
