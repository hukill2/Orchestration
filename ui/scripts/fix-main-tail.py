from pathlib import Path
path=Path('src/App.jsx')
text=path.read_text()
old='        )}\n\n      </div>\n    </div>\n  );\n}'
new='        )}\n        </main>\n      </div>\n    </div>\n  );\n}'
if old not in text:
    raise SystemExit('tail block not found')
text=text.replace(old,new,1)
path.write_text(text)
print('tail fixed')
