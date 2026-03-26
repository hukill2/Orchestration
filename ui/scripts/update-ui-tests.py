from pathlib import Path
path=Path('src/App.test.jsx')
text=path.read_text()
old="    await screen.findByText(/System health/i);\n    const homeButton = screen.getByRole('button', { name: /Home/i });"
new="    const healthTiles = await screen.findAllByText(/System health/i);\n    expect(healthTiles.length).toBeGreaterThan(0);\n    const homeButton = screen.getByRole('button', { name: /Home/i });"
if old not in text:
    raise SystemExit('system health block not found')
text=text.replace(old,new,1)
old2="    await screen.findByText(/Freshest update/i);"
new2="    await screen.findByText(/Freshest update:/i);"
if old2 not in text:
    raise SystemExit('freshest wait block missing')
text=text.replace(old2,new2,1)
order_old="    await screen.findByText(/Agent stream preview/i);\n    const chatLabel = screen.getByText('ChatGPT', { selector: 'p' });\n    const codexLabel = screen.getByText('Codex', { selector: 'p' });\n    expect(codexLabel.compareDocumentPosition(chatLabel)).toBe(2);"
order_new="    await screen.findByText(/Agent stream preview/i);\n    const streamSection = screen.getByRole('heading', { name: /Agent stream preview/i }).closest('section');\n    const codexPanel = within(streamSection).getByTestId('codex-panel');\n    const chatPanel = within(streamSection).getByTestId('chat-panel');\n    expect(codexPanel.compareDocumentPosition(chatPanel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();"
if order_old not in text:
    raise SystemExit('terminal order block missing')
text=text.replace(order_old,order_new,1)
path.write_text(text)
print('updated UI tests for duplicates and order')
