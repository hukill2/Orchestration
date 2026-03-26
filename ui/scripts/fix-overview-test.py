from pathlib import Path
path=Path('src/App.test.jsx')
text=path.read_text()
old="    await screen.findAllByText(/System health/i);\n    expect(healthTiles.length).toBeGreaterThan(0);\n    const homeButton = screen.getByRole('button', { name: /Home/i });"
if old not in text:
    # previous content uses findByText, not findAllByText
    pass
else:
    raise SystemExit('unexpected state after last update?')
old_block="    const homeButton = screen.getByRole('button', { name: /Home/i });\n    expect(homeButton).toHaveClass('border-cyan-400');\n    expect(screen.getByText('System health')).toBeInTheDocument();\n    expect(screen.getByText(/Source directory/i)).toBeInTheDocument();\n    expect(screen.getByText(/Freshest update:/i)).toBeInTheDocument();\n    expect(screen.getByText(/Alerts \\+ Tasks/i)).toBeInTheDocument();"
new_block="    const healthTiles = await screen.findAllByText(/System health/i);\n    expect(healthTiles.length).toBeGreaterThan(0);\n    const homeButton = screen.getByRole('button', { name: /Home/i });\n    expect(homeButton).toHaveClass('border-cyan-400');\n    expect(screen.getByText(/Source directory/i)).toBeInTheDocument();\n    expect(screen.getByText(/Freshest update:/i)).toBeInTheDocument();\n    expect(screen.getByText(/Alerts \\+ Tasks/i)).toBeInTheDocument();"
if old_block not in text:
    raise SystemExit('control panel test block not found for update')
text=text.replace(old_block,new_block,1)
path.write_text(text)
print('updated sidebar overview test to avoid duplicate matches')
