from pathlib import Path
path=Path('README.md')
text=path.read_text()
marker="## Observability\n- Logs include correlation IDs, decision sources, modes, risk levels, retry counts, and failure reasons to help replay what happened.\n- Every prompt, approval, retry, failure, pause, and resume is logged both in the task history and the project log file for auditability.\n\n## Execution contracts & validation\n"
if marker not in text:
    raise SystemExit('observability section not found')
addition="## Source directory inventory\nCall `GET /projects/:project/source-directory/inventory` after you set `memory.sourceDirectory` to surface a vetted listing of the folder you point the orchestrator at. Missing directories return 404 and invalid (out-of-tree) paths return 400 so the UI can show a safe source-of-truth reference.\n\n## Execution contracts & validation\n"
text=text.replace(marker, addition, 1)
path.write_text(text)
print('source directory inventory note added')
