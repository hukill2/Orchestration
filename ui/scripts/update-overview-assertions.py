from pathlib import Path
path=Path('src/App.test.jsx')
text=path.read_text()
old="    const homeButton = screen.getByRole('button', { name: /Home/i });\n    expect(homeButton).toHaveClass('border-cyan-400');\n    expect(screen.getByText('System health')).toBeInTheDocument();\n    expect(screen.getByText(/Source directory/i)).toBeInTheDocument();\n    expect(screen.getByText(/Freshest update/i)).toBeInTheDocument();\n    expect(screen.getByText(/Alerts \\+ Tasks/i)).toBeInTheDocument();"
if old not in text:
    raise SystemExit('overview block not matched for rewrite')
new="    const homeButton = screen.getByRole('button', { name: /Home/i });\n    expect(homeButton).toHaveClass('border-cyan-400');\n    expect(healthTiles[0]).toBeInTheDocument();\n    expect(screen.getByText(/Source directory/i)).toBeInTheDocument();\n    expect(screen.getByText(/Freshest update:/i)).toBeInTheDocument();\n    expect(screen.getByText(/Alerts \\+ Tasks/i)).toBeInTheDocument();"
path.write_text(text.replace(old,new,1))
print('overview assertions updated')
