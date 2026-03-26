from pathlib import Path
path=Path('src/App.jsx')
text=path.read_text()
marker="  const latestChatSummary = chatEntries.at(-1)?.text ?? '';"
if marker not in text:
    raise SystemExit('latestChatSummary marker missing')
addition="""\n  const [freshestStream, setFreshestStream] = useState('chatgpt');\n\n  useEffect(() => {\n    setFreshestStream('chatgpt');\n  }, [chatEntries]);\n\n  useEffect(() => {\n    setFreshestStream('codex');\n  }, [codexEntries]);\n\n  const freshestSourceLabel = freshestStream === 'chatgpt' ? 'ChatGPT' : 'Codex';\n"""
text=text.replace(marker, marker + addition, 1)
path.write_text(text)
print('freshest state added')
