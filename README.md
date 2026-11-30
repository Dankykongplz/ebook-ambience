# Ebook Ambience

A prototype ebook reader that plays ambient sound matched to the scene you are
reading. When Ishmael walks New Bedford's frozen streets you hear wind and
footsteps. When the Grampus's crew bursts into the Spouter-Inn the bar fills
with voices and clinking glasses. When Father Mapple's sermon turns to Jonah's
storm, thunder and waves roll in. Turning the page into a new scene crossfades
the sound over a few seconds.

The book is the first 13 chapters of *Moby-Dick* (public domain, Project
Gutenberg text), tagged into 20 scenes with 16 sound cues pinned to exact
phrases ("the door was flung open" bangs a door as you read it).

## Run it

Any static file server works. The page uses ES modules, so opening
`index.html` straight from disk will not work.

```sh
python3 -m http.server 8000
# open http://localhost:8000
```

Press **Sound off** to turn sound on (browsers only allow audio after a click).
Turn pages with the arrows, the arrow keys, or the space bar. The chapter menu
jumps around the book.

### How sound follows your reading

A page has no scroll position, so the reader **estimates where your eyes are**:
a reading cursor starts at the top of each new page (after a 1.5 s glance) and
moves down at your reading speed. Scene changes and sound cues are pinned to
phrases in the text and play when the cursor reaches them, so a scene that
begins halfway down the page starts halfway down the page.

- **Reading speed is learned.** Each normal forward page turn updates your
  words-per-minute (skims and long breaks are ignored). You can also set it by
  hand in settings.
- **Tap a paragraph** to tell the reader "I'm here". The cursor jumps there
  and the sound catches up (or rewinds) to that point.
- **Tap an underlined phrase** to play its sound right away.
- **⏮ ⏭** in the scene card play the previous or next scene's sound until you
  turn the page. **📌** holds the current scene's sound until you release it.
- A faint bar in the margin marks the paragraph the reader thinks you are on
  (turn off with "Mark where I'm reading").

The settings (⚙) menu has:

- **Ambience mood chord** (off by default): a quiet sustained chord that follows the scene's mood. The score layer below is the fuller version of this idea.
- **Pause sound after…:** fades out and suspends audio when you stop reading
  (no page turns, clicks, or keys) for 30 s to 5 min, or never. Switching
  tabs also pauses. The next page turn resumes.
- **Show scene card:** the strip at the bottom showing the current scene's
  tags, bed levels, and override buttons.
- **Underline sound cues**, **Mark where I'm reading**, and **Reading speed**
  (with "Learn my speed from page turns").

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
index.html + app/        epub.js renders the book. As each chapter loads, scene starts and
                         cues become marker elements in its HTML (app/reading.js). On each
                         page, a reading cursor advances at the reader's pace and fires
                         every marker it passes (app/main.js) into the sound engine.
```

Other code can follow the reader without touching `main.js`:

```js
window.addEventListener('reading:paragraph', (e) => e.detail.id);   // "c3-p19", when the cursor moves to a new paragraph
window.addEventListener('reading:scene', (e) => e.detail.scene);    // scene object now playing (auto or manual)
```

### Scene sidecar (`book/scenes.json`)

Each scene starts at a paragraph (optionally at a `phrase` inside it) and
lasts until the next scene starts:

```json
{
  "id": "grampus-crew",
  "start": "c3-p18",
  "phrase": "Presently a rioting noise",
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
    `bell`, `creak`, `clink`, `door`, `thunder`, `footsteps`, `splash`, `gust`.
  - `reverb` runs from 0 (open air) to about 0.7 (the chapel).
  - Indoors is inferred when `room` is above 0. Wind, rain, and waves are then
    muffled, as if heard through walls. Set `indoors` to override this.

Cues are listed separately and play one sound when the reader reaches the phrase:

```json
"cues": [ { "at": "c3-p19", "phrase": "the door was flung open", "sound": "door" } ]
```

Paragraph ids plus a verbatim phrase keep the sidecar independent of screen size and font. They are
also easy for an LLM to cite. The EPUB stays a normal EPUB.

### Tagging with Claude

`tools/tag_scenes.py` sends one chapter at a time to Claude with the paragraph
ids inline. It gets back scenes (with phrase-level starts) and cues for sounds
the text describes happening, as structured output, using the same schema as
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

## Musical score (`app/score.js`, `app/score-engine.js`, `book/score.json`)

A second, independent music layer that follows the emotional tone of the
paragraph you are reading. It has its own **🎼 Score** button in the header and
a **Score volume** slider in settings, so it can be on while ambience is off
and the other way round.

- `book/score.json` holds mood cues keyed by paragraph id, like scenes but
  finer grained (84 cues in chapters 1 to 13): `{ "start": "c3-p60", "mood":
  "tense", "intensity": 0.9 }`. A cue lasts until the next one. Moods:
  `neutral`, `ominous`, `tense`, `relief`, `warm`, `melancholy`, `wonder`,
  `playful`.
- `app/score.js` listens to the reader's `reading:paragraph` event, finds the
  cue, and hands it to the engine. It also adds its own controls and follows
  the reader's idle pause. `main.js` only imports it.
- `app/score-engine.js` synthesizes a short generative piece per mood (pads,
  bass, plucks, bells, pulses; new notes every bar so it never loops
  exactly). Intensity makes a piece louder, brighter and busier, for example
  ominous adds a heartbeat above 45%, tense switches to 16th notes above 70%.
  A new mood has to hold for 1.2 s before the music changes, so flipping
  pages fast doesn't thrash it. The crossfade then takes 2 s into tense and
  up to 5 s otherwise.
- Recorded or licensed loops can replace any mood without code changes: see
  `score/loops/README.md`.

`npm run test:score` checks the score plays on its own, crossfades to tense
at the tomahawk scene, pauses when idle, and goes silent when switched off.
`npm run samples:score` records a 14-second preview of each mood.

## Testing

```sh
npm install              # installs Playwright
npx playwright install chromium   # skip if you already have Chromium for Playwright
python3 -m http.server 8000 &
npm test
```

`tests/smoke.mjs` (21 checks) covers pace learning, sound starting, a scene
change that waits until the reading cursor reaches its phrase mid-page, cues
firing in text order, tapping a paragraph to move back, tapping a cue, the
skip and hold buttons, the `reading:paragraph` event, idle pause and resume,
and the off switch. The page accepts `?wpm=` and `?idle=` to speed tests up. `npm run samples` records 15-second previews of a few scenes into
`samples/`.

## Third-party code and content

- [epub.js](https://github.com/futurepress/epub.js) 0.3.93: BSD-2-Clause,
  `app/vendor/epubjs-LICENSE`
- [JSZip](https://stuk.github.io/jszip/) 3.10.1: MIT or GPLv3,
  `app/vendor/jszip-LICENSE.md`
- *Moby-Dick* text: public domain, from Project Gutenberg via the NLTK
  Gutenberg corpus
- Sounds: none. Everything is synthesized in code in this repository.
