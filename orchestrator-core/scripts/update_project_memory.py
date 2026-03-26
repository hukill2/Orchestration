from pathlib import Path
path = Path('src/project-memory.js')
content = path.read_text()
updates = [
    ("  architectureRules: '',", "  architectureRules: '',\n  sourceDirectory: '',"),
    ("    architectureRules: value.architectureRules ?? DEFAULT_MEMORY.architectureRules,\n", "    architectureRules: value.architectureRules ?? DEFAULT_MEMORY.architectureRules,\n    sourceDirectory: value.sourceDirectory ?? DEFAULT_MEMORY.sourceDirectory,\n"),
    ("    ensureString(payload.architectureRules, 'architectureRules');\n", "    ensureString(payload.architectureRules, 'architectureRules');\n    ensureString(payload.sourceDirectory, 'sourceDirectory');\n"),
    ("      ...updates,\n      sourceDocumentRefs", "      ...updates,\n      sourceDirectory: updates.sourceDirectory ?? current.sourceDirectory,\n      sourceDocumentRefs")
]
for old, new in updates:
    if old not in content:
        raise SystemExit(f'missing snippet: {old}')
    content = content.replace(old, new, 1)
path.write_text(content)
