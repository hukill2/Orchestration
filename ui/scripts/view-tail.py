from pathlib import Path
print(Path('src/App.jsx').read_text()[-400:])
