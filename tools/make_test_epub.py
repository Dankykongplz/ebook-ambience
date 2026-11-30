#!/usr/bin/env python3
"""Build tests/fixtures/alice-test.epub: the first chapters of Alice's Adventures
in Wonderland (public domain) laid out like a typical store/Calibre EPUB 2 (cover
and title pages, Text/ folder, escaped file names, toc.ncx only, styled <p>s with
their own ids, <em>, nested blocks). Used to test "Open book" and tools/tag_book.py
on a book that wasn't made by tools/build_epub.py.

Also writes tests/fixtures/locked-test.epub, a fake DRM-encrypted EPUB that both
the reader and the tagger must refuse.

Usage: py tools/make_test_epub.py path/to/carroll-alice.txt [--chapters 3]
"""
import argparse, html, re, zipfile, pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "tests" / "fixtures"


def esc(t):
    t = html.escape(t)
    return re.sub(r"\b([A-Z][A-Z'-]{2,}(?: [A-Z][A-Z'-]+)*)\b", r"<em>\1</em>", t)  # SHOUTED words in italics


def chapters(text, n):
    parts = re.split(r"^CHAPTER ([IVX]+)\. (.+)$", text, flags=re.M)
    out = []
    for i in range(1, len(parts), 3):
        paras = [re.sub(r"\s+", " ", b).strip() for b in re.split(r"\n\s*\n", parts[i + 2])]
        out.append((parts[i], parts[i + 1].strip(), [p for p in paras if p]))
        if len(out) == n:
            break
    return out


def page(title, body):
    return f"""<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>{title}</title>
<link href="../Styles/stylesheet.css" rel="stylesheet" type="text/css"/></head>
<body>{body}</body></html>"""


def build(src, n):
    chs = chapters(pathlib.Path(src).read_text(encoding="utf-8"), n)
    OUT.mkdir(parents=True, exist_ok=True)
    files = [("cover", "Text/cover.xhtml", page("Cover", '<div class="cover"><img src="../Images/cover.svg" alt="Cover"/></div>')),
             ("title", "Text/title page.xhtml", page("Title", '<div class="title"><h1>Alice’s Adventures in Wonderland</h1><p class="author">Lewis Carroll</p></div>'))]
    for k, (num, name, paras) in enumerate(chs, 1):
        body = [f'<h2 class="chapter" id="toc_{k}">Chapter {num}<br/>{html.escape(name)}</h2>']
        for i, p in enumerate(paras):
            if i == 3:  # a block wrapped in a div, as converters often do
                body.append(f'<div class="block"><p class="calibre1">{esc(p)}</p></div>')
            elif i % 5 == 0:
                body.append(f'<p class="calibre1" id="filepos{k}{i:04d}">{esc(p)}</p>')
            else:
                body.append(f'<p class="calibre1">{esc(p)}</p>')
        files.append((f"ch{k}", f"Text/chapter {k}.xhtml", page(name, "\n".join(body))))
    href = lambda f: f.replace(" ", "%20")
    with zipfile.ZipFile(OUT / "alice-test.epub", "w") as z:
        z.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        z.writestr("META-INF/container.xml", '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
        z.writestr("OEBPS/Styles/stylesheet.css", "p.calibre1{text-indent:1.5em;margin:0} .author{text-align:center} h2{text-align:center}")
        z.writestr("OEBPS/Images/cover.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800"><rect width="600" height="800" fill="#2f5d62"/><text x="300" y="400" font-size="40" text-anchor="middle" fill="#fff">Alice</text></svg>')
        for _, f, content in files:
            z.writestr(f"OEBPS/{f}", content, compress_type=zipfile.ZIP_DEFLATED)
        nav = "".join(f'<navPoint id="n{k}" playOrder="{k}"><navLabel><text>Chapter {num}: {html.escape(name)}</text></navLabel><content src="{href(f"Text/chapter {k}.xhtml")}"/></navPoint>'
                      for k, (num, name, _) in enumerate(chs, 1))
        z.writestr("OEBPS/toc.ncx", f'<?xml version="1.0" encoding="utf-8"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="alice-test"/></head><docTitle><text>Alice</text></docTitle><navMap>{nav}</navMap></ncx>')
        manifest = "\n".join(f'<item id="{i}" href="{href(f)}" media-type="application/xhtml+xml"/>' for i, f, _ in files)
        spine = "".join(f'<itemref idref="{i}"/>' for i, _, _ in files)
        z.writestr("OEBPS/content.opf", f"""<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="uid">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
<dc:title>Alice’s Adventures in Wonderland</dc:title><dc:creator opf:role="aut">Lewis Carroll</dc:creator>
<dc:identifier id="uid">urn:ebook-ambience:alice-test</dc:identifier><dc:language>en</dc:language></metadata>
<manifest><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
<item id="css" href="Styles/stylesheet.css" media-type="text/css"/>
<item id="coverimg" href="Images/cover.svg" media-type="image/svg+xml"/>
{manifest}</manifest>
<spine toc="ncx">{spine}</spine></package>""")
    with zipfile.ZipFile(OUT / "locked-test.epub", "w") as z:
        z.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        z.writestr("META-INF/container.xml", '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
        z.writestr("META-INF/encryption.xml", '<?xml version="1.0"?><encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#"><enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/><enc:CipherData><enc:CipherReference URI="OEBPS/ch1.xhtml"/></enc:CipherData></enc:EncryptedData></encryption>')
        z.writestr("OEBPS/content.opf", '<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata/><manifest><item id="c" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>')
        z.writestr("OEBPS/ch1.xhtml", "\x8f\x13 encrypted bytes \x00\x01")
    print(f"wrote {OUT / 'alice-test.epub'} ({len(chs)} chapters) and {OUT / 'locked-test.epub'}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("--chapters", type=int, default=3)
    a = ap.parse_args()
    build(a.src, a.chapters)
