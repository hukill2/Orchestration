from pathlib import Path
path=Path('src/create-app.js')
text=path.read_text()
old="const { sanitizeProjectSlug, validateAgentId } = require('./utils/validation');"
new="const { sanitizeProjectSlug, validateAgentId, ensureSafePath } = require('./utils/validation');"
if old not in text:
    raise SystemExit('import line missing')
text=text.replace(old,new,1)
path.write_text(text)
print('import updated')
