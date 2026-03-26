from pathlib import Path
path=Path('src/App.test.jsx')
text=path.read_text()
old="    expect(screen.getByText(/Source directory/i)).toBeInTheDocument();\n    expect(screen.getByText(/Freshest update:/i)).toBeInTheDocument();"
if old not in text:
    raise SystemExit('source/fresh snippet missing')
new="    const sourceLabels = screen.getAllByText(/Source directory/i);\n    expect(sourceLabels.length).toBeGreaterThan(0);\n    expect(screen.getByText(/Freshest update:/i)).toBeInTheDocument();"
text=text.replace(old,new,1)
path.write_text(text)
print('updated source tile assertion')
