from pathlib import Path
text=Path('src/create-app.js').read_text()
print('resolveSavedSourceDirectory' in text)
print(text.count('resolveSavedSourceDirectory'))
