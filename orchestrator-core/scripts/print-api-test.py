from pathlib import Path
lines=Path('test/api.test.js').read_text().splitlines()
for idx,line in enumerate(lines[:200],1):
    print(f"{idx:04d}: {line}")
