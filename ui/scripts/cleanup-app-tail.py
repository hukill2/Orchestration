from pathlib import Path
path = Path('src/App.jsx')
lines = path.read_text().splitlines()
idx = len(lines) - 1
while idx >= 0 and lines[idx].strip() == '':
    idx -= 1
if idx < 0:
    raise SystemExit('file empty')
last_section = -1
for i, line in enumerate(lines):
    if line.strip() == '</section>':
        last_section = i
if last_section == -1:
    raise SystemExit('missing closing section')
lines[last_section] = '        </section>'
tail = ['', '      </main>', '      </div>', '    </div>', '  );', '}']
lines = lines[:last_section + 1] + tail
path.write_text('\n'.join(lines) + '\n')
print('tail cleaned')
