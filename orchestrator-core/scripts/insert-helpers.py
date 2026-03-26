from pathlib import Path
path=Path('src/create-app.js')
text=path.read_text()
marker='    return {\n       apiReachable: true,\n'
if marker not in text:
    raise SystemExit('marker not found')
insert_pos=text.find('    return {')
if insert_pos==-1:
    raise SystemExit('return block not found')
insert_after = text.find('  };', insert_pos)
if insert_after==-1:
    raise SystemExit('end of ensureStatusPayload missing')
insert_after += len('  };')
helpers="""\n  const resolveSavedSourceDirectory = (projectSlug, rawSource) => {\n    const normalized = (rawSource ?? '').trim();\n    if (!normalized) {\n      return null;\n    }\n    const projectDir = stateManager.resolveProjectDir(projectSlug);\n    const candidate = path.isAbsolute(normalized) ? normalized : path.join(projectDir, normalized);\n    return ensureSafePath(projectDir, candidate);\n  };\n\n  const listDirectoryInventory = async (directory) => {\n    const entries = await fs.promises.readdir(directory, { withFileTypes: true });\n    return entries.slice(0, 200).map((entry) => ({\n      name: entry.name,\n      type: entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : 'other'\n    }));\n  };\n\n"""
text=text[:insert_after] + helpers + text[insert_after:]
path.write_text(text)
print('helpers inserted')
