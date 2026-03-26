from pathlib import Path
path=Path('test/api.test.js')
text=path.read_text()
marker="test('timeline endpoints expose structured logs and filters', async () => {"
insertTarget="const correlationEntry"
if marker not in text:
    raise SystemExit('timeline marker missing')
insert_pos=text.find("});", text.find(marker))
if insert_pos==-1:
    raise SystemExit('closing block not found')
insert_pos+=3
new_test="""\n\ntest('source directory inventory lists files safely', async () => {\n  await withTempDir(async (dir) => {\n    const request = buildRequest(dir);\n    const docsDir = path.join(dir, 'demo', 'docs');\n    fs.mkdirSync(docsDir, { recursive: true });\n    fs.writeFileSync(path.join(docsDir, 'notes.md'), 'memo');\n    await request\n      .post('/projects/demo/memory')\n      .set('X-Orchestrator-Token', TOKEN)\n      .send({ sourceDirectory: 'docs' });\n    const inventory = await request\n      .get('/projects/demo/source-directory/inventory')\n      .set('X-Orchestrator-Token', TOKEN);\n    assert.strictEqual(inventory.status, 200);\n    assert.strictEqual(inventory.body.sourceDirectory, 'docs');\n    assert.ok(inventory.body.inventory.some((entry) => entry.name === 'notes.md'));\n    await request\n      .post('/projects/demo/memory')\n      .set('X-Orchestrator-Token', TOKEN)\n      .send({ sourceDirectory: 'missing' });\n    const missing = await request\n      .get('/projects/demo/source-directory/inventory')\n      .set('X-Orchestrator-Token', TOKEN);\n    assert.strictEqual(missing.status, 404);\n    await request\n      .post('/projects/demo/memory')\n      .set('X-Orchestrator-Token', TOKEN)\n      .send({ sourceDirectory: '../outside' });\n    const invalid = await request\n      .get('/projects/demo/source-directory/inventory')\n      .set('X-Orchestrator-Token', TOKEN);\n    assert.strictEqual(invalid.status, 400);\n  });\n});\n"""
text=text[:insert_pos] + new_test + text[insert_pos:]
path.write_text(text)
print('inventory test inserted')
