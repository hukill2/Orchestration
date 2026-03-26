from pathlib import Path
path=Path('README.md')
text=path.read_text()
marker='## Execution contracts & validation'
if marker not in text:
    raise SystemExit('execution section missing')
addition='## Source directory inventory\nCall `GET /projects/:project/source-directory/inventory` after you set `memory.sourceDirectory` to surface a vetted listing of the folder you point the orchestrator at. Missing directories return 404 and invalid (out-of-tree) paths return 400 so the UI can show a safe source-of-truth reference.\n\n'
pos=text.index(marker)
text=text[:pos] + addition + text[pos:]
path.write_text(text)
print('source directory section inserted')
