#!/usr/bin/env python3
"""Run tools/tag_book.py end to end with a fake Claude client (no API key, no cost).

Checks that the tagger reads a third-party-style EPUB, sends each chapter, keeps
only scenes/cues/moods that point at real paragraphs and verbatim phrases,
de-duplicates scene ids, and writes a tag file the reader accepts.

    py tests/tagger_mock.py
Writes tests/fixtures/alice-test.ambience.json (used by tests/own-book.mjs).
"""
import json, pathlib, sys, types

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
import tag_book  # noqa: E402

EPUB = ROOT / "tests" / "fixtures" / "alice-test.epub"
OUT = ROOT / "tests" / "fixtures" / "alice-test.ambience.json"

def amb(**layers):
    one = layers.pop("oneshots", [])
    return {"layers": layers, "oneshots": one, "reverb": layers.pop("reverb", 0.1) if "reverb" in layers else 0.1}

# What a model might answer for each chapter, including mistakes the tagger must drop.
CANNED = {
    "c3": {
        "scenes": [
            {"id": "riverbank", "start": "c3-p0", "title": "A sleepy afternoon on the riverbank", "setting": "Grassy riverbank", "timeOfDay": "afternoon", "mood": "calm", "intensity": 0.15, "ambience": amb(wind=0.25, waves=0.1, oneshots=[{"type": "gull", "every": 40}])},
            {"id": "rabbit-hole", "start": "c3-p4", "phrase": "dipped suddenly down", "title": "Falling down the rabbit-hole", "setting": "Deep well-like tunnel", "timeOfDay": "–", "mood": "uneasy", "intensity": 0.45, "ambience": amb(wind=0.5, room=0.1, oneshots=[{"type": "gust", "every": 9}])},
            {"id": "hall-of-doors", "start": "c3-p10", "title": "The long hall of locked doors", "setting": "Low hall lit by lamps", "timeOfDay": "–", "mood": "lonely", "intensity": 0.25, "ambience": amb(room=0.5, reverb=0.45, oneshots=[{"type": "creak", "every": 25}])},
            {"id": "invented", "start": "c3-p999", "title": "Not in the book", "setting": "x", "timeOfDay": "x", "mood": "calm", "intensity": 2, "ambience": amb(room=1)},
        ],
        "cues": [
            {"at": "c3-p13", "phrase": "Alice opened the door", "sound": "door"},
            {"at": "c3-p11", "phrase": "words that are not in the paragraph", "sound": "door"},
        ],
        "score": [
            {"start": "c3-p0", "mood": "neutral", "intensity": 0.3},
            {"start": "c3-p2", "mood": "playful", "intensity": 0.5},
            {"start": "c3-p4", "mood": "wonder", "intensity": 0.6},
            {"start": "c3-p11", "mood": "melancholy", "intensity": 0.4},
            {"start": "c3-p16", "mood": "playful", "intensity": 0.55},
        ],
    },
    "c4": {
        "scenes": [
            {"id": "hall-of-doors", "start": "c4-p0", "title": "Growing huge in the hall", "setting": "Low hall lit by lamps", "timeOfDay": "–", "mood": "wistful", "intensity": 0.35, "ambience": amb(room=0.5, reverb=0.45)},
            {"id": "pool-of-tears", "start": "c4-p15", "phrase": "splash! she was up to her chin", "title": "Swimming in the pool of tears", "setting": "Salt-water pool", "timeOfDay": "–", "mood": "lively", "intensity": 0.55, "ambience": amb(waves=0.6, room=0.15, oneshots=[{"type": "splash", "every": 8}])},
        ],
        "cues": [
            {"at": "c4-p7", "phrase": "a little pattering of feet", "sound": "footsteps"},
            {"at": "c4-p15", "phrase": "splash! she was up to her chin", "sound": "splash"},
        ],
        "score": [
            {"start": "c4-p0", "mood": "playful", "intensity": 0.6},
            {"start": "c4-p5", "mood": "melancholy", "intensity": 0.55},
            {"start": "c4-p15", "mood": "tense", "intensity": 0.5},
            {"start": "c4-p18", "mood": "playful", "intensity": 0.5},
            {"start": "c4-p20", "mood": "tense", "intensity": 0.45},
        ],
    },
    "c5": {
        "scenes": [
            {"id": "caucus-race", "start": "c5-p0", "title": "The bedraggled party on the bank", "setting": "Riverbank, crowd of animals", "timeOfDay": "–", "mood": "lively", "intensity": 0.5, "ambience": amb(crowd=0.55, wind=0.3, oneshots=[{"type": "gull", "every": 20}, {"type": "footsteps", "every": 15}])},
        ],
        "cues": [],
        "score": [
            {"start": "c5-p1", "mood": "playful", "intensity": 0.55},
            {"start": "c5-p31", "mood": "melancholy", "intensity": 0.4},
            {"start": "c5-p46", "mood": "relief", "intensity": 0.3},
        ],
    },
}


class FakeUsage:
    input_tokens, output_tokens = 4000, 3000


class FakeMessages:
    def __init__(self):
        self.calls = []

    def parse(self, **kw):
        self.calls.append(kw)
        assert kw["model"] == "claude-opus-5-5" and kw["output_format"].__name__ == "Tags"
        text = kw["messages"][0]["content"]
        key = next(k for k in CANNED if f"[{k}-p" in text)
        return types.SimpleNamespace(stop_reason="end_turn", usage=FakeUsage(),
                                     parsed_output=kw["output_format"].model_validate(CANNED[key]))


fake = FakeMessages()
sys.modules["anthropic"] = types.SimpleNamespace(
    Anthropic=lambda: types.SimpleNamespace(beta=types.SimpleNamespace(messages=fake)),
    APIError=type("APIError", (Exception,), {}))
sys.argv = ["tag_book.py", str(EPUB), "--out", str(OUT)]
tag_book.main()

doc = json.loads(OUT.read_text(encoding="utf-8"))
ok = True
def check(name, cond):
    global ok
    print(("PASS " if cond else "FAIL ") + name)
    ok &= bool(cond)

check("one API call per chapter (cover and title page skipped)", len(fake.calls) == 3)
check("scene with an invented paragraph id dropped", all(s["start"] != "c3-p999" for s in doc["scenes"]))
check("cue whose phrase isn't verbatim dropped", len(doc["cues"]) == 3)
check("duplicate scene id renamed", [s["id"] for s in doc["scenes"]].count("hall-of-doors") == 1 and any(s["id"] == "hall-of-doors-2" for s in doc["scenes"]))
check("score cues kept across chapters", len(doc["score"]["cues"]) == 13)
check("book fingerprint recorded", len(doc["book"]["sha256"]) == 64 and doc["book"]["title"].startswith("Alice"))
check("previous scene passed to the next chapter", "previous" not in fake.calls[0]["messages"][0]["content"] and "scene playing before" in fake.calls[1]["messages"][0]["content"])
sys.exit(0 if ok else 1)
