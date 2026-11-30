#!/usr/bin/env python3
"""Build a small EPUB 3 from the Project Gutenberg plain text of Moby-Dick.

Only the first N chapters are included to keep the prototype small.
Every paragraph gets a stable id ("c3-p12" = chapter 3, paragraph 12),
which the scene sidecar (book/scenes.json) uses as its position key.

Usage:  python3 tools/build_epub.py [--chapters 13]
Writes: book/moby-dick.epub and book/paragraphs.json (input for the tagger)
"""
import argparse, html, json, re, zipfile, pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = ROOT / "source" / "melville-moby_dick.txt"
OUT = ROOT / "book"


def parse_chapters(text, limit):
    parts = re.split(r"^CHAPTER (\d+)\s*$", text, flags=re.M)
    chapters = []
    for i in range(1, len(parts), 2):
        num = int(parts[i])
        if num > limit:
            break
        body = parts[i + 1].strip()
        blocks = [re.sub(r"\s+", " ", b).strip() for b in re.split(r"\n\s*\n", body)]
        blocks = [b for b in blocks if b]
        title, paras = blocks[0], blocks[1:]
        chapters.append({"num": num, "title": title.rstrip("."), "paras": paras})
    return chapters


def chapter_xhtml(ch):
    paras = "\n".join(
        f'<p id="c{ch["num"]}-p{i}">{html.escape(p)}</p>' for i, p in enumerate(ch["paras"])
    )
    return f"""<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>Chapter {ch["num"]}</title><link rel="stylesheet" href="style.css"/></head>
<body>
<h2>Chapter {ch["num"]}<br/><small>{html.escape(ch["title"])}</small></h2>
{paras}
</body>
</html>"""


def build(limit):
    chapters = parse_chapters(SRC.read_text(encoding="utf-8"), limit)
    OUT.mkdir(exist_ok=True)
    epub = OUT / "moby-dick.epub"
    manifest, spine, nav = [], [], []
    with zipfile.ZipFile(epub, "w") as z:
        z.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        z.writestr("META-INF/container.xml", """<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>""")
        z.writestr("OEBPS/style.css", "body{font-family:Georgia,serif;line-height:1.55} h2{text-align:center;margin:1.5em 0} h2 small{font-weight:normal;font-style:italic} p{text-indent:1.4em;margin:0 0 .4em}")
        for ch in chapters:
            href = f"ch{ch['num']:02d}.xhtml"
            z.writestr(f"OEBPS/{href}", chapter_xhtml(ch), compress_type=zipfile.ZIP_DEFLATED)
            manifest.append(f'<item id="ch{ch["num"]}" href="{href}" media-type="application/xhtml+xml"/>')
            spine.append(f'<itemref idref="ch{ch["num"]}"/>')
            nav.append(f'<li><a href="{href}">Chapter {ch["num"]}: {html.escape(ch["title"])}</a></li>')
        z.writestr("OEBPS/nav.xhtml", f"""<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>Contents</title></head>
<body><nav epub:type="toc"><h1>Contents</h1><ol>{"".join(nav)}</ol></nav></body></html>""")
        z.writestr("OEBPS/content.opf", f"""<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="bookid">urn:ebook-ambience:moby-dick-ch1-{limit}</dc:identifier>
<dc:title>Moby-Dick (Chapters 1-{limit})</dc:title>
<dc:creator>Herman Melville</dc:creator>
<dc:language>en</dc:language>
<dc:rights>Public domain (Project Gutenberg text)</dc:rights>
<meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
</metadata>
<manifest>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="css" href="style.css" media-type="text/css"/>
{chr(10).join(manifest)}
</manifest>
<spine>{"".join(spine)}</spine>
</package>""")
    paragraphs = [
        {"id": f"c{ch['num']}-p{i}", "chapter": ch["num"], "text": p}
        for ch in chapters for i, p in enumerate(ch["paras"])
    ]
    (OUT / "paragraphs.json").write_text(json.dumps(paragraphs, indent=0))
    print(f"wrote {epub} ({len(chapters)} chapters, {len(paragraphs)} paragraphs)")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--chapters", type=int, default=13)
    build(ap.parse_args().chapters)
