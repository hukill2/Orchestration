from pathlib import Path
path=Path('src/create-app.js')
text=path.read_text()
marker="  app.get('/status'"
if helper:= "  const resolveSavedSourceDirectory" in text:
    raise SystemExit('helpers already inserted? remove before reinsert?')
if marker not in text:
    raise SystemExit('marker missing')
helpers="""\n  const resolveSavedSourceDirectory = (projectSlug, rawSource) => {\n    const normalized = (rawSource ?? '').trim();\n    if (!normalized) {\n      return null;\n    }\n    const projectDir = stateManager.resolveProjectDir(projectSlug);\n    const candidate = path.isAbsolute(normalized) ? normalized : path.join(projectDir, normalized);\n    return ensureSafePath(projectDir, candidate);\n  };\n\n  const listDirectoryInventory = async (directory) => {\n    const entries = await fs.promises.readdir(directory, { withFileTypes: true });\n    return entries.slice(0, 200).map((entry) => ({\n      name: entry.name,\n      type: entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : 'other'\n    }));\n  };\n\n"""
pos=text.index(marker)
text=text[:pos] + helpers + text[pos:]
path.write_text(text)
print('helpers reinserted')
