from pathlib import Path
path=Path('README.md')
text=path.read_text()
marker="- `POST /projects/:project/tasks/:taskId/{approve,reject,execute,complete,fail,pause,resume}` – control workflow.\n"
if marker not in text:
    raise SystemExit('marker missing for workflow bullet')
addition="- `GET /projects/:project/source-directory/inventory` – lists the configured `memory.sourceDirectory` safely (must stay inside the project folder) so the UI can show available source-of-truth documents.\n"
text=text.replace(marker, marker + addition, 1)
path.write_text(text)
print('API bullet added')
