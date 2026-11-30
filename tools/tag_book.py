#!/usr/bin/env python3
"""Tag any DRM-free EPUB with Claude and write the sound-tag file the reader uses.

    py tools/tag_book.py "C:\\Books\\My Book.epub"

writes "My Book.ambience.json" next to the EPUB. In the reader, press
"Open book" and pick both files (or the EPUB first, then the tag file).

What it does:
  1. Reads the EPUB's chapters in reading order and numbers every <p> the same
     way the reader does: "c3-p12" = 3rd document in the book, paragraph 12.
  2. Sends one chapter at a time (long chapters in parts) to Claude, which
     returns ambience scenes, phrase-pinned sound cues, and score moods,
     using the same fixed vocabulary the sound engines support.
  3. Drops anything that points at a paragraph or phrase that isn't really in
     the book, and writes everything to one JSON file.

Options:
  --dry-run          only list chapters, word counts and a rough cost; no API calls
  --chapters 3-10    tag only these documents (numbers from --dry-run)
  --out FILE         where to write the tag file
  --model MODEL      default claude-opus-5-5

Setup (Windows PowerShell):
  py -m pip install anthropic pydantic
  $env:ANTHROPIC_API_KEY = "sk-ant-..."

Your book never leaves your computer except for the chapter text sent to the
Claude API for tagging. Use this on books you own or that are public domain.
"""
import argparse, hashlib, html.parser, json, pathlib, posixpath, re, sys, zipfile
from typing import Literal, Optional
from urllib.parse import unquote

# Windows consoles may not handle curly quotes or em dashes in titles.
for stream in (sys.stdout, sys.stderr):
    try:
        stream.reconfigure(errors="replace")
    except AttributeError:
        pass

MODEL = "claude-opus-5-5"
# The sounds Claude can pick, with a note on each: sounds/catalog.json.
CATALOG = json.loads((pathlib.Path(__file__).resolve().parent.parent / "sounds" / "catalog.json").read_text("utf-8"))
PART_WORDS = 9000           # longer chapters are sent in parts of about this size
MIN_WORDS = 60              # documents shorter than this (title pages etc.) are skipped
PRICE_IN, PRICE_OUT = 4.00, 20.00  # USD per million tokens for claude-opus-5-5

# ---------------------------------------------------------------- EPUB reading

FONT_OBFUSCATION = {"http://www.idpf.org/2008/embedding", "http://ns.adobe.com/pdf/enc#RC"}


class EpubError(Exception):
    pass


class _Paragraphs(html.parser.HTMLParser):
    """Collect the text of every <p>, in document order (nested <p> counted once each)."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.paras, self.stack, self.skip = [], [], 0

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style"):
            self.skip += 1
        if tag == "p":
            self.paras.append([])
            self.stack.append(len(self.paras) - 1)

    def handle_startendtag(self, tag, attrs):
        if tag == "p":
            self.paras.append([])
        elif tag == "br" and self.stack:
            self.paras[self.stack[-1]].append(" ")

    def handle_endtag(self, tag):
        if tag in ("script", "style"):
            self.skip = max(0, self.skip - 1)
        if tag == "p" and self.stack:
            self.stack.pop()

    def handle_data(self, data):
        if self.stack and not self.skip:
            self.paras[self.stack[-1]].append(data)


def read_epub(path):
    """Return (title, author, docs) where docs = [{"n", "href", "paras": [{"id", "text"}]}]."""
    try:
        z = zipfile.ZipFile(path)
    except zipfile.BadZipFile:
        raise EpubError(f"{path} is not a valid EPUB (not a zip file).")
    names = set(z.namelist())
    if "META-INF/encryption.xml" in names:
        enc = z.read("META-INF/encryption.xml").decode("utf-8", "replace")
        algos = set(re.findall(r'EncryptionMethod[^>]*Algorithm="([^"]+)"', enc))
        if algos - FONT_OBFUSCATION:
            raise EpubError("This EPUB is DRM-protected (its text is encrypted). Only DRM-free EPUBs can be tagged.")
    try:
        container = z.read("META-INF/container.xml").decode("utf-8", "replace")
    except KeyError:
        raise EpubError("Not a valid EPUB: META-INF/container.xml is missing.")
    opf_path = re.search(r'full-path="([^"]+)"', container).group(1)
    opf = z.read(opf_path).decode("utf-8", "replace")
    base = posixpath.dirname(opf_path)

    def meta(tag):
        m = re.search(rf"<dc:{tag}[^>]*>(.*?)</dc:{tag}>", opf, re.S)
        return re.sub(r"<[^>]+>", "", m.group(1)).strip() if m else ""

    manifest = {}
    for item in re.findall(r"<item\b[^>]*>", opf):
        attrs = dict(re.findall(r'([\w:-]+)="([^"]*)"', item))
        manifest[attrs.get("id")] = attrs
    spine = [dict(re.findall(r'([\w:-]+)="([^"]*)"', ref)).get("idref") for ref in re.findall(r"<itemref\b[^>]*>", opf)]

    docs = []
    # The reader (epub.js) numbers every spine item, so do the same, in order.
    for n, idref in enumerate(spine, start=1):
        item = manifest.get(idref, {})
        href = unquote(item.get("href", ""))
        full = posixpath.normpath(posixpath.join(base, href)) if base else href
        paras = []
        if full in names and "html" in item.get("media-type", "html"):
            parser = _Paragraphs()
            parser.feed(z.read(full).decode("utf-8", "replace"))
            for i, parts in enumerate(parser.paras):
                text = re.sub(r"\s+", " ", "".join(parts)).strip()
                if text:
                    paras.append({"id": f"c{n}-p{i}", "text": text})
        docs.append({"n": n, "href": href, "paras": paras})
    return meta("title") or pathlib.Path(path).stem, meta("creator"), docs


def words(paras):
    return sum(len(p["text"].split()) for p in paras)


def parts_of(paras):
    part, count = [], 0
    for p in paras:
        part.append(p)
        count += len(p["text"].split())
        if count >= PART_WORDS:
            yield part
            part, count = [], 0
    if part:
        yield part


# ---------------------------------------------------------------- Claude tagging

def build_models():
    from pydantic import BaseModel, Field, create_model

    OneshotType = Literal[tuple(CATALOG["oneshots"])]
    Mood = Literal["calm", "wistful", "lonely", "warm", "lively", "uneasy", "tense", "solemn", "dread", "exhilarated"]
    ScoreMood = Literal["neutral", "ominous", "tense", "relief", "warm", "melancholy", "wonder", "playful"]

    Layers = create_model("Layers", **{name: (float, 0) for name in CATALOG["beds"]})

    class Oneshot(BaseModel):
        type: OneshotType
        every: float = Field(description="Average seconds between occurrences, 3 to 90")

    class Ambience(BaseModel):
        layers: Layers
        oneshots: list[Oneshot]
        reverb: float = Field(description="0 = open air, 0.7 = large stone or wooden hall")
        indoors: Optional[bool] = None

    class Scene(BaseModel):
        id: str = Field(description="short kebab-case slug, unique in the book")
        start: str = Field(description="paragraph id where the scene begins, e.g. c3-p18")
        phrase: Optional[str] = Field(None, description="exact words in that paragraph where the scene begins, if not at its start")
        title: str
        setting: str
        timeOfDay: str
        mood: Mood
        intensity: float = Field(description="0 (still) to 1 (chaotic)")
        ambience: Ambience

    class Cue(BaseModel):
        at: str = Field(description="paragraph id")
        phrase: str = Field(description="exact words (3-8) in that paragraph; the sound plays as the reader reaches them")
        sound: OneshotType

    class ScoreCue(BaseModel):
        start: str = Field(description="paragraph id where this mood begins")
        mood: ScoreMood
        intensity: float = Field(description="0 (barely there) to 1 (full)")

    class Tags(BaseModel):
        scenes: list[Scene]
        cues: list[Cue]
        score: list[ScoreCue]

    return Tags


SYSTEM = """You design sound for an ebook reader that plays ambience and a mood score as people read.

AMBIENCE SCENES. Split the text into scenes wherever the physical setting, time,
or emotional intensity changes enough that a listener would notice a different
soundscape. Most chapters have 1 to 3 scenes; do not split for small shifts.
Each scene starts at a paragraph id from the text. The first scene of a chapter
must start at its first paragraph (unless the text continues the previous scene,
which you are told about). Choose sounds for what the characters would physically
hear, not for metaphors. The palette is limited: pick the closest beds and
one-shots from the lists below, and build settings that have no bed of their own
from the mixes listed after them.
Bed levels are 0 to 1; keep the total of all beds under about 1.6. Use `room` for
any indoor scene; outdoor beds are muffled automatically indoors. If a scene
changes mid-paragraph, give the exact words where it changes as `phrase`.

CUES. Add cues for sounds the text explicitly describes happening (a door slams,
thunder, footsteps on the stairs, a glass clinks), copying 3 to 8 words verbatim
from the paragraph. Skip sounds that are only mentioned, remembered, or metaphorical.
Use at most about one cue per 300 words.

SCORE. Give the emotional tone of the music, as mood cues that each start at a
paragraph id and last until the next. Change mood when the feeling of the prose
changes (dread building, a moment of relief, warmth between characters), usually
every few paragraphs to every page, not every paragraph. Moods: neutral (plain
narration), ominous (foreboding), tense (danger or conflict now), relief (tension
released), warm (comfort, affection), melancholy (sadness, loss), wonder (awe),
playful (humor, lightness). The first score cue must start at the first paragraph.

BEDS (continuous layers):
""" + "\n".join(f"- {k}: {v}" for k, v in CATALOG["beds"].items()) + """

ONE-SHOTS (for scene `oneshots` and for cues):
""" + "\n".join(f"- {k}: {v}" for k, v in CATALOG["oneshots"].items() if not k.startswith("_")) + """

SETTINGS WITHOUT A BED OF THEIR OWN (mix them like this):
""" + "\n".join(f"- {k}: {v}" for k, v in CATALOG.get("mixes", {}).items())


def tag_part(client, model, Tags, label, paras, prev_scene, prev_mood):
    text = "\n\n".join(f"[{p['id']}] {p['text']}" for p in paras)
    context = ""
    if prev_scene:
        context += f"The scene playing before this text: {json.dumps(prev_scene)}\n"
    if prev_mood:
        context += f"The score mood before this text: {json.dumps(prev_mood)}\n"
    response = client.beta.messages.parse(
        model=model,
        max_tokens=16000,
        thinking={"type": "adaptive"},
        output_config={"effort": "medium"},
        betas=["server-side-fallback-2026-07-01"],
        fallbacks="default",
        system=SYSTEM,
        messages=[{"role": "user", "content": f"{context}\n{label}:\n\n{text}"}],
        output_format=Tags,
    )
    if response.stop_reason == "refusal":
        raise RuntimeError(f"{label}: the request was declined")
    if response.stop_reason == "max_tokens":
        raise RuntimeError(f"{label}: the answer was cut off; try a smaller PART_WORDS")
    return response.parsed_output, response.usage


def clamp(x, lo=0.0, hi=1.0):
    return max(lo, min(hi, x))


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("epub")
    ap.add_argument("--out")
    ap.add_argument("--chapters", help="document numbers to tag, e.g. 3-10 (see --dry-run)")
    ap.add_argument("--model", default=MODEL)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    epub = pathlib.Path(args.epub)
    try:
        title, author, docs = read_epub(epub)
    except EpubError as e:
        sys.exit(str(e))
    sha = hashlib.sha256(epub.read_bytes()).hexdigest()
    out = pathlib.Path(args.out) if args.out else epub.with_name(epub.stem + ".ambience.json")

    if args.chapters:
        a, _, b = args.chapters.partition("-")
        wanted = set(range(int(a), int(b or a) + 1))
        docs = [d for d in docs if d["n"] in wanted]
    todo = [d for d in docs if words(d["paras"]) >= MIN_WORDS]

    total = sum(words(d["paras"]) for d in todo)
    print(f"{title}{' by ' + author if author else ''}")
    print(f"{len(todo)} chapter documents to tag, {total:,} words")
    if args.dry_run:
        for d in docs:
            w = words(d["paras"])
            first = d["paras"][0]["text"][:60] if d["paras"] else ""
            print(f"  c{d['n']:<4} {w:>7,} words  {'skip ' if w < MIN_WORDS else '     '}{d['href']}  {first}")
        tokens_in = total * 1.4 + len(todo) * 1500
        tokens_out = len(todo) * 6000  # includes thinking
        cost = tokens_in / 1e6 * PRICE_IN + tokens_out / 1e6 * PRICE_OUT
        print(f"Rough cost with {MODEL}: ${cost:.2f} (estimate; real cost depends on chapter length and thinking)")
        return

    try:
        import anthropic
    except ImportError:
        sys.exit("Install the tagger's packages first:  py -m pip install anthropic pydantic")
    Tags = build_models()
    client = anthropic.Anthropic()

    scenes, cues, score = [], [], []
    prev_scene = prev_mood = None
    spent_in = spent_out = 0
    for d in todo:
        chunks = list(parts_of(d["paras"]))
        for k, paras in enumerate(chunks):
            label = f"Chapter document c{d['n']}" + (f", part {k + 1} of {len(chunks)}" if len(chunks) > 1 else "")
            try:
                result, usage = tag_part(client, args.model, Tags, label, paras, prev_scene, prev_mood)
            except (anthropic.APIError, RuntimeError) as e:
                if scenes:
                    write(out, title, author, epub, sha, args.model, scenes, cues, score)
                sys.exit(f"{label}: {e}\n"
                         + (f"Saved what was tagged so far to {out}.\n" if scenes else "")
                         + f"Fix the problem and run again (add --chapters {d['n']}-{todo[-1]['n']} --out part2.json to tag only the rest).")
            spent_in += usage.input_tokens
            spent_out += usage.output_tokens
            text = {p["id"]: p["text"] for p in paras}
            ids = list(text)

            # Keep only what points at real paragraphs and verbatim phrases.
            found = []
            for s in result.scenes:
                if s.start not in text:
                    continue
                if s.phrase and s.phrase not in text[s.start]:
                    s.phrase = None
                s.intensity = clamp(s.intensity)
                found.append(s)
            new_cues = [c for c in result.cues if c.at in text and c.phrase in text[c.at]]
            moods = [m for m in result.score if m.start in text]
            for m in moods:
                m.intensity = clamp(m.intensity)
            # A chapter must open with a scene and a mood, or the previous ones carry on.
            if prev_scene is None and found and found[0].start != ids[0]:
                found[0].start, found[0].phrase = ids[0], None
            if prev_mood is None and moods and moods[0].start != ids[0]:
                moods[0].start = ids[0]

            used = {s["id"] for s in scenes}
            for s in found:
                base, i = s.id, 2
                while s.id in used:
                    s.id, i = f"{base}-{i}", i + 1
                used.add(s.id)
            scenes += [s.model_dump(exclude_none=True) for s in found]
            cues += [c.model_dump() for c in new_cues]
            score += [m.model_dump() for m in moods]
            prev_scene = scenes[-1] if scenes else None
            prev_mood = score[-1] if score else None
            print(f"  {label}: {len(found)} scene(s), {len(new_cues)} cue(s), {len(moods)} mood change(s)"
                  + (": " + "; ".join(s.title for s in found) if found else ""))

    write(out, title, author, epub, sha, args.model, scenes, cues, score)
    cost = spent_in / 1e6 * PRICE_IN + spent_out / 1e6 * PRICE_OUT
    print(f"Wrote {out}: {len(scenes)} scenes, {len(cues)} cues, {len(score)} score moods. "
          f"API use about ${cost:.2f}.")


def write(out, title, author, epub, sha, model, scenes, cues, score):
    doc = {
        "format": "ebook-ambience-tags/1",
        "book": {"title": title, "author": author, "file": epub.name, "sha256": sha},
        "generatedBy": f"tools/tag_book.py with {model}",
        "positionKey": "c<n>-p<i>: n-th document in the EPUB's reading order (from 1), i-th <p> in it (from 0).",
        "scenes": scenes,
        "cues": cues,
        "score": {"cues": score},
    }
    out.write_text(json.dumps(doc, indent=1, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    main()
