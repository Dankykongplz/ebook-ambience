#!/usr/bin/env python3
"""Tag scenes in a book with Claude and write the sidecar JSON the reader uses.

Input:  book/paragraphs.json (written by tools/build_epub.py): a list of
        {"id": "c3-p12", "chapter": 3, "text": "..."}.
Output: book/scenes.generated.json, same schema as book/scenes.json.

The model reads one chapter at a time (with the previous chapter's last scene
for continuity), splits it into scenes at paragraph boundaries, and picks a
sound recipe from the fixed palette the engine supports.

Usage:
    pip install anthropic pydantic
    export ANTHROPIC_API_KEY=...        # or `ant auth login`
    python3 tools/tag_scenes.py [--chapters 1-13]

The checked-in book/scenes.json was tagged by hand with the same schema;
this script has not yet been run against the API.
"""
import argparse, json, pathlib
from typing import Literal, Optional

import anthropic
from pydantic import BaseModel, Field

ROOT = pathlib.Path(__file__).resolve().parent.parent
MODEL = "claude-opus-5-5"

Bed = Literal["wind", "rain", "waves", "fire", "crowd", "room"]
OneshotType = Literal["gull", "bell", "creak", "clink", "door", "thunder", "footsteps"]
Mood = Literal["calm", "wistful", "lonely", "warm", "lively", "uneasy", "tense", "solemn", "dread", "exhilarated"]


class Layers(BaseModel):
    wind: float = 0
    rain: float = 0
    waves: float = 0
    fire: float = 0
    crowd: float = 0
    room: float = 0


class Oneshot(BaseModel):
    type: OneshotType
    every: float = Field(description="Average seconds between occurrences, 3 to 90")


class Ambience(BaseModel):
    layers: Layers
    oneshots: list[Oneshot]
    reverb: float = Field(description="0 = open air, 0.7 = large stone or wooden hall")
    indoors: Optional[bool] = None


class Scene(BaseModel):
    id: str = Field(description="short kebab-case slug")
    start: str = Field(description="paragraph id where the scene begins, e.g. c3-p18")
    title: str
    setting: str
    timeOfDay: str
    mood: Mood
    intensity: float = Field(description="0 (still) to 1 (chaotic)")
    ambience: Ambience


class ChapterScenes(BaseModel):
    scenes: list[Scene]


SYSTEM = """You design ambient soundscapes for an ebook reader.
Split the chapter into scenes wherever the physical setting, time, or emotional
intensity changes enough that a listener would notice a different soundscape.
Most chapters have 1 to 3 scenes; do not split for small shifts.
Each scene starts at a paragraph id from the chapter. The first scene must start
at the chapter's first paragraph.
Choose sounds for what the narrator would physically hear, not for metaphors,
except when a passage vividly narrates a scene (for example, a sermon describing
a storm at sea) and the reader would enjoy hearing it.
Bed levels are 0 to 1; keep the total of all beds under about 1.6.
Use `room` for any indoor scene; outdoor beds are muffled automatically indoors."""


def chapter_ranges(spec):
    a, _, b = spec.partition("-")
    return range(int(a), int(b or a) + 1)


def tag_chapter(client, chapter, paras, previous):
    text = "\n\n".join(f"[{p['id']}] {p['text']}" for p in paras)
    prev = f"The previous scene was: {previous.model_dump_json()}\n\n" if previous else ""
    response = client.beta.messages.parse(
        model=MODEL,
        max_tokens=16000,
        thinking={"type": "adaptive"},
        output_config={"effort": "medium"},
        betas=["server-side-fallback-2026-07-01"],
        fallbacks="default",
        system=SYSTEM,
        messages=[{"role": "user", "content": f"{prev}Chapter {chapter}:\n\n{text}"}],
        output_format=ChapterScenes,
    )
    if response.stop_reason == "refusal":
        raise RuntimeError(f"chapter {chapter}: request was declined")
    return response.parsed_output.scenes


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--chapters", default="1-13")
    args = ap.parse_args()
    paragraphs = json.loads((ROOT / "book" / "paragraphs.json").read_text())
    client = anthropic.Anthropic()
    scenes, previous = [], None
    for ch in chapter_ranges(args.chapters):
        paras = [p for p in paragraphs if p["chapter"] == ch]
        if not paras:
            continue
        found = tag_chapter(client, ch, paras, previous)
        ids = {p["id"] for p in paras}
        found = [s for s in found if s.start in ids]  # drop any invented positions
        print(f"chapter {ch}: {len(found)} scene(s): " + ", ".join(s.title for s in found))
        scenes += found
        previous = found[-1] if found else previous
    out = ROOT / "book" / "scenes.generated.json"
    out.write_text(json.dumps({
        "book": "Moby-Dick",
        "version": 1,
        "generatedBy": f"tools/tag_scenes.py with {MODEL}",
        "scenes": [s.model_dump(exclude_none=True) for s in scenes],
    }, indent=2))
    print(f"wrote {out}")


if __name__ == "__main__":
    main()
