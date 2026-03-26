from pathlib import Path
path=Path('src/App.jsx')
text=path.read_text()
marker="  const [directoryError, setDirectoryError] = useState('');\n"
if marker not in text:
    raise SystemExit('marker missing for state insert')
replacement=marker+"  const [sidebarOpen, setSidebarOpen] = useState(false);\n"
text=text.replace(marker, replacement,1)
path.write_text(text)
print('sidebar state added')
