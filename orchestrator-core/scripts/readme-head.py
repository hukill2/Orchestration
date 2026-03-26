from pathlib import Path
print(Path('README.md').read_text()[:400])
