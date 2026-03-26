from pathlib import Path
text = Path('orchestrator-core/src/create-app.js').read_text()
start = text.index('const buildStatusPayload')
end = text.index('const withProject', start)
print(text[start:end])
