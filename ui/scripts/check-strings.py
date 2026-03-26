from pathlib import Path
text=Path('src/App.jsx').read_text()
print('Manual instructions' in text)
print(text.count('Input System'))
