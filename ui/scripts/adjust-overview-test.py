from pathlib import Path
path=Path('src/App.test.jsx')
text=path.read_text()
old="    const homeButton = screen.getByRole('button', { name: /Home/i });\n    expect(homeButton).toHaveClass('border-cyan-400');\n    expect(screen.getByText('System health')).toBeInTheDocument();\n    expect(screen.getByText(/Source directory/i)).toBeInTheDocument();\n    expect(screen.getByText(/Freshest update/i)).toBeInTheDocument();\n    expect(screen.getByText(/Alerts \\\\+ Tasks/i)).toBeInTheDocument();"
new="    const homeButton = screen.getByRole('button', { name: /Home/i });\n    expect(homeButton).toHaveClass('border-cyan-400');\n    expect(healthTiles[0]).toBeInTheDocument();\n    expect(screen.getByText(/Source directory/i)).toBeInTheDocument();\n    expect(screen.getByText(/Freshest update:/i)).toBeInTheDocument();\n    expect(screen.getByText(/Alerts \\\\+ Tasks/i)).toBeInTheDocument();"
if old not in text:
    raise SystemExit('overview text block not matched for update')
text=text.replace(old,new,1)
path.write_text(text)
print('adjusted overview tile assertions')
