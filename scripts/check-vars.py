from pathlib import Path
text = Path('orchestrator-core/src/create-app.js').read_text()
print('buildStatusPayload' in text)
print('HANDOFF_VERSION' in text)
