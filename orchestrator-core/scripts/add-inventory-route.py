from pathlib import Path
path=Path('src/create-app.js')
text=path.read_text()
marker="  app.get('/projects/:project/timeline'"
if marker not in text:
    raise SystemExit('timeline marker missing')
route="""\n  app.get('/projects/:project/source-directory/inventory', withProject(async (req, res, projectSlug) => {\n    const memory = await projectMemory.readMemory(projectSlug);\n    const rawDirectory = (memory.sourceDirectory ?? '').trim();\n    if (!rawDirectory) {\n      return res.json({ sourceDirectory: '', inventory: [], message: 'Source directory not configured' });\n    }\n    let resolvedPath;\n    try {\n      resolvedPath = resolveSavedSourceDirectory(projectSlug, rawDirectory);\n    } catch (error) {\n      return res.status(400).json({ error: 'Invalid source directory', detail: error.message });\n    }\n    try {\n      const inventory = await listDirectoryInventory(resolvedPath);\n      return res.json({ sourceDirectory: rawDirectory, resolvedPath, inventory });\n    } catch (error) {\n      if (error.code === 'ENOENT') {\n        return res.status(404).json({ sourceDirectory: rawDirectory, resolvedPath, inventory: [], message: 'Directory not found' });\n      }\n      console.warn('Source directory inventory failed', error.message);\n      return res.status(500).json({ error: 'Unable to read source directory inventory', detail: error.message });\n    }\n  }));\n\n"""
pos=text.find("  app.get('/projects/:project/timeline'")
pos=text.find('\n  app.get('/projects/:project/alerts'', pos)
if pos==-1:
    raise SystemExit('alerts block missing')
text=text[:pos] + route + text[pos:]
path.write_text(text)
print('inventory route added')
