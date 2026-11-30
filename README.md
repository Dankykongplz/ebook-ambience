# Ebook Ambience

A prototype ebook reader that plays ambient sound matched to the scene you are
reading. When Ishmael walks New Bedford's frozen streets you hear wind and
footsteps. When the Grampus's crew bursts into the Spouter-Inn the bar fills
with voices and clinking glasses. When Father Mapple's sermon turns to Jonah's
storm, thunder and waves roll in. Turning the page into a new scene crossfades
the sound over a few seconds.

The book is the first 13 chapters of *Moby-Dick* (public domain, Project
Gutenberg text), tagged into 20 scenes.

## Run it

Any static file server works. The page uses ES modules, so opening
`index.html` straight from disk will not work.

```sh
python3 -m http.server 8000
# open http://localhost:8000
```

Press **Sound off** to turn sound on (browsers only allow audio after a click).
Turn pages with the arrows, the arrow keys, or the space bar. The chapter menu
jumps around the book. The settings (⚙) menu has:

- **Mood music layer:** a quiet sustained chord that follows the scene's mood.
- **Pause sound after…:** fades out and suspends audio when you stop reading
  (no page turns, clicks, or keys) for 30 s to 5 min, or never. Switching
  tabs also pauses. The next page turn resumes.
- **Show scene card:** the strip at the bottom showing the current scene's
  tags and bed levels. It is handy for checking the tagging.

Your place, volume, and settings are remembered in the browser.

## How it works

```
source/melville-moby_dick.txt
        │  tools/build_epub.py
        ▼
book/moby-dick.epub      every paragraph gets an id: c3-p12 = chapter 3, paragraph 12
book/paragraphs.json     the same paragraphs, as input for the tagger
        │  tools/tag_scenes.py (Claude)   or by hand
        ▼
book/scenes.json         sidecar: scenes keyed by the paragraph where they start
        │
        ▼
index.html + app/        epub.js renders the book; on every page turn the reader finds
                         the first paragraph on the page, looks up its scene, and hands
                         the scene to the sound engine
```

### Scene sidecar (`book/scenes.json`)

Each scene starts at a paragraph and lasts until the next scene starts:

```json
{
  "id": "grampus-crew",
  "start": "c3-p18",
  "title": "The Grampus's crew storms the bar",
  "setting": "Crowded, rowdy bar room",
  "timeOfDay": "night",
  "mood": "lively",
  "intensity": 0.75,
  "ambience": {
    "layers": { "crowd": 0.8, "fire": 0.4, "wind": 0.2, "room": 0.2 },
    "oneshots": [ { "type": "clink", "every": 4 }, { "type": "door", "every": 30 } ],
    "reverb": 0.2
  }
}
```

- `setting`, `timeOfDay`, `mood`, `intensity` describe the scene.
- `ambience` is the sound recipe built from those tags:
  - `layers` sets the level (0 to 1) of each looping bed: `wind`, `rain`,
    `waves`, `fire`, `crowd`, `room`.
  - `oneshots` are random events with an average gap in seconds: `gull`,
    `bell`, `creak`, `clink`, `door`, `thunder`, `footsteps`.
  - `reverb` runs from 0 (open air) to about 0.7 (the chapel).
  - Indoors is inferred when `room` is above 0. Wind, rain, and waves are then
    muffled, as if heard through walls. Set `indoors` to override this.

Paragraph ids keep the sidecar independent of screen size and font. They are
also easy for an LLM to cite. The EPUB stays a normal EPUB.

### Tagging with Claude

`tools/tag_scenes.py` sends one chapter at a time to Claude with the paragraph
ids inline. It gets back scenes as structured output, using the same schema as
above with a fixed vocabulary of beds, one-shots, and moods. The result goes to
`book/scenes.generated.json`. The checked-in `scenes.json` was tagged by hand
in that same schema. The script validates against it, but it has not yet been
run against the API.

```sh
pip install anthropic pydantic
export ANTHROPIC_API_KEY=...
python3 tools/tag_scenes.py --chapters 1-13
```

### Sound (`app/sound-engine.js`)

All audio is **synthesized live with the Web Audio API**. Filtered noise,
oscillators, and envelopes make every sound, so there are no audio files and
no licenses to track. Each bed runs continuously, and a scene only moves the
bed levels. That makes crossfades smooth and cheap.

| Bed | Made from |
|---|---|
| wind | brown noise through a drifting band-pass, plus a resonant "howl", in random gusts |
| rain | high-passed white noise plus a low pink-noise body |
| waves | two overlapping swells of low-passed brown noise with a foam hiss at each crest |
| fire | low rumble plus randomly scheduled crackles and pops |
| crowd | seven formant-filtered "voices" talking in syllable bursts, muffled as if across a room |
| room | low room tone |

The mood layer is a soft detuned chord per mood. For example, `dread` is a low
tritone with slow tremolo and `warm` is an open G major.

## Testing

```sh
npm install              # installs Playwright
npx playwright install chromium   # skip if you already have Chromium for Playwright
python3 -m http.server 8000 &
npm test
```

`tests/smoke.mjs` loads the reader and turns sound on. It checks that audio is
playing, pages from chapter 3 into the bar-room scene, and checks that the
crowd bed rose and waves faded. It also checks that sound pauses and suspends
after an idle timeout, resumes on a page turn, and goes silent when switched
off. `npm run samples` records 15-second previews of a few scenes into
`samples/`.

## Third-party code and content

- [epub.js](https://github.com/futurepress/epub.js) 0.3.93: BSD-2-Clause,
  `app/vendor/epubjs-LICENSE`
- [JSZip](https://stuk.github.io/jszip/) 3.10.1: MIT or GPLv3,
  `app/vendor/jszip-LICENSE.md`
- *Moby-Dick* text: public domain, from Project Gutenberg via the NLTK
  Gutenberg corpus
- Sounds: none. Everything is synthesized in code in this repository.
