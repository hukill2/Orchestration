from pathlib import Path
print(len(Path('src/create-app.js').read_text().splitlines()))
