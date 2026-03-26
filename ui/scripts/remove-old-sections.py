from pathlib import Path
path=Path('src/App.jsx')
text=path.read_text()
def remove_section(marker):
    start=text.find(marker)
    if start==-1:
        raise SystemExit(f'{marker} missing')
    sec_start=text.rfind('<section',0,start)
    sec_end=text.find('</section>',start)
    if sec_start==-1 or sec_end==-1:
        raise SystemExit('section bounds not found')
    sec_end+=len('</section>')
    return text[:sec_start]+text[sec_end:]
text=remove_section('Control Panel</h3>')
text=remove_section('Project source directory')
path.write_text(text)
print('removed old Control Panel sections')
