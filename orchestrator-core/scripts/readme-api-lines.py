from pathlib import Path
lines=Path('README.md').read_text().splitlines()
for idx,line in enumerate(lines,1):
    if 'API' in line:
        print(idx, line)
