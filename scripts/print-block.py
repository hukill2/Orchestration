from pathlib import Path
text = Path('ui/src/App.jsx').read_text()
start = text.index('const handleRemoteAction = async (action) => {')
end = text.index('const handlePendingTaskPropose', start)
print(text[start:end])
