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

In PowerShell, inside the unzipped folder (the one with `index.html`):

```powershell
py -m http.server 8000
# then open http://localhost:8000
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

## Reading your own book

Press **📖 Open book** and pick a DRM-free `.epub`. The book opens in the
reader and stays there after a refresh (it is kept in this browser only and
never uploaded). **Settings → Back to the Moby-Dick sample** switches back.

A book opened on its own is **tagged automatically** from its words, right
in the browser (no key, nothing uploaded): settings like "at sea" or "in a car",
weather, sound cues such as "slammed the door", and score moods. The rules are
in `autotag/rules.json`; see [autotag/README.md](autotag/README.md). Settings
shows where the sounds came from, with **Auto-tag again** and **Save tags**.

The automatic tags are rough. For better ones, run the Claude tagger on your
computer with your own Claude API key. It writes a `.ambience.json` file next
to the book, which replaces the automatic tags when you open it:

```powershell
py -m pip install anthropic pydantic        # once
$env:ANTHROPIC_API_KEY = "sk-ant-..."       # your key, for this PowerShell window
py tools\tag_book.py "C:\Books\My Book.epub" --dry-run   # chapters, word counts, rough cost
py tools\tag_book.py "C:\Books\My Book.epub"             # writes "My Book.ambience.json"
```

Then press **📖 Open book** again and pick both the `.epub` and the
`.ambience.json` (or just the `.ambience.json`, to add it to the book that's
open). `--dry-run` prints a rough cost first. With Claude Opus 5.5 it is about
40 cents per 6,000 words, so around $5 for a 90,000-word novel. `--chapters 3-10` tags part of a book (the
numbers come from `--dry-run`).

### Books on the server (`shelf/`)

To open a book on another device without picking files there, put
`<name>.epub` (and `<name>.ambience.json`, if you have one) in `shelf/` next to
`index.html`, then open `http://localhost:8000/?book=<name>`. Bookmark that
link. `shelf/` is gitignored, so your books never get committed.

What works and what doesn't:

- **DRM-free EPUBs** work: Project Gutenberg, Standard Ebooks, Calibre
  conversions of your own files, and stores that sell DRM-free. Books with DRM
  (most Kindle, Kobo, Apple and Google Play purchases) are refused with a
  message, by both the reader and the tagger, because their text is encrypted.
- The tagger reads the book's paragraphs (`<p>` elements). A book whose
  paragraphs are all `<div>`s would get no tags.
- The tag file remembers which copy of the book it was made from. If you
  open it with a different copy (another edition or conversion), the reader
  warns that sounds may be misplaced.

## How it works

```
source/melville-moby_dick.txt
        │  tools/build_epub.py
        ▼
book/moby-dick.epub      every paragraph gets an id: c3-p12 = chapter 3, paragraph 12
book/paragraphs.json     the same paragraphs, as plain text
        │  tools/tag_book.py (Claude)   or by hand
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
    `waves`, `fire`, `crowd`, `room`, `city`, `car`, `train`, `cafe`,
    `birds`, `stream`, `night`, `campfire`, `jungle`, `waterfall`, `insects`,
    `underwater`, `machinery`.
  - `oneshots` are random events with an average gap in seconds: `gull`,
    `bell`, `creak`, `clink`, `door`, `thunder`, `footsteps`, `gust`, `knock`,
    `clock`, `typing`, `glass`, `carhorn`, `siren`, `engine`, `airplane`,
    `helicopter`, `churchbells`, `dog`, `cat`, `rooster`, `crow`, `sheep`, `hen`, `swords`,
    `sworddraw`, `armor`, `anvil`, `chop`, `coins`, `pages`, `hooves`, `horse`, `owl`,
    `sheets`, `breathing`, `snoring`, `heartbeat`, `drips`, `frog`, `beeps`, `laser`, `metaldoor`,
    `monitor`.
    `sounds/catalog.json` says what each one is for (the tagger reads it).
  - `reverb` runs from 0 (open air) to about 0.7 (the chapel).
  - Indoors is inferred when `room` is above 0. Outdoor beds (wind, rain,
    waves, city, birds, stream, night, campfire, jungle, waterfall, insects) are then muffled, as if heard through walls. Set `indoors` to override this.

Cues are listed separately and play one sound when the reader reaches the phrase:

```json
"cues": [ { "at": "c3-p19", "phrase": "the door was flung open", "sound": "door" } ]
```

Spoken words are a few words from the book said aloud by an AI voice, with an
effect, when the reader reaches them (`app/voices.js`). Keep them rare, a
couple per chapter at most:

```json
"voices": [ { "at": "c1-p0", "phrase": "Call me Ishmael", "voice": "deep", "effect": "distant" } ]
```

  - `say` (optional) is what gets spoken when it differs from `phrase`.
  - `voice`: `woman`, `man`, `soft` (breathy, good for whispers), `deep`, `girl`,
    `british-woman`, `british-man`, `old`, or any Kokoro voice id such as `af_bella`.
  - `effect`: `distant` (far off, long reverb), `whisper` (close, drifts across your
    ears), `echo`, `wall` (muffled, through a wall), `radio`, `inside` (in your head).
  - Optional `pitch` (playback rate, e.g. 0.9 is deeper), `gain`, `pan`.
  - House style (Perry's pick): `soft` + `distant` for every line. Kokoro's male voices
    sound robotic, so avoid them unless a line really needs one.

The voice is [Kokoro](https://github.com/hexgrad/kokoro) (Apache-2.0) running in
the browser through kokoro-js (`app/vendor/kokoro.web.js`) in a worker. Its model
(about 90 MB) downloads from Hugging Face the first time a book with spoken words
opens and is then cached by the browser. Where it can't run, the browser's own
speech says the words without effects. Settings has a Spoken words switch and a
Voice volume. `?voice=test` uses a synthetic murmur instead (for tests).

Paragraph ids plus a verbatim phrase keep the sidecar independent of screen size and font. They are
also easy for an LLM to cite. The EPUB stays a normal EPUB: the reader numbers
paragraphs as each chapter loads (`app/library.js`, `assignParagraphIds`):
`c<n>-p<i>` is the `i`-th `<p>` (from 0) in the `n`-th document of the book's
reading order (from 1). `tools/tag_book.py` numbers them with the same rule,
so the ids work for any EPUB, not only ones built by `tools/build_epub.py`.

### Tagging with Claude (`tools/tag_book.py`)

The tagger reads any DRM-free EPUB, numbers its paragraphs, and sends one
chapter at a time (long chapters in parts of about 9,000 words) to Claude
(`claude-opus-5-5`, adaptive thinking, medium effort) with the paragraph ids
inline and the previous scene and mood for continuity. It gets back, as
structured output in one call per chapter: ambience scenes (with phrase-level
starts), cues for sounds the text describes happening, and score mood cues. Every
answer is checked against the book: scenes, cues and moods that point at a
paragraph that doesn't exist, or a phrase that isn't verbatim in it, are dropped.
Title pages and other documents under 60 words are skipped. If the API fails
partway, what was tagged so far is saved.

The tag file (`<book>.ambience.json`) combines both sidecars:

```json
{
  "format": "ebook-ambience-tags/1",
  "book": { "title": "…", "author": "…", "file": "My Book.epub", "sha256": "…" },
  "scenes": [ … same as book/scenes.json … ],
  "cues":   [ … same as book/scenes.json … ],
  "score":  { "cues": [ … same as book/score.json … ] }
}
```

The checked-in `book/scenes.json` and `book/score.json` for Moby-Dick were
tagged by hand in the same schema. The tagger has not been run against the real
API yet; `tests/tagger_mock.py` runs it end to end with a fake client.

### Sound (`app/sound-engine.js`)

Every sound has a version **synthesized live with the Web Audio API**
(filtered noise, oscillators, envelopes). On top of that, **recorded sounds**
(almost all CC0, from Freesound and SoundBible) in `sounds/` replace the
synthesized beds and one-shots once they load. `room` is still synthesized.
Animals, vehicles and the medieval and bedroom one-shots exist only as recordings. Anything whose file fails to load keeps its synthesized
version, and ⚙ Settings → "Recorded sounds" switches back to synthesized for
comparison. `sounds/README.md` explains the manifest and how to swap a file;
`sounds/CREDITS.md` lists every source and license.

Each bed runs continuously, and a scene only moves the bed levels. That makes
crossfades smooth and cheap. Recorded beds loop by overlapping each pass of the
file with the next (3 s equal-power crossfade), so the recordings don't need
to be seamless.

The synthesized versions:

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
and the other way round. The score stays off until you press its button: starting
the sound does not start the score.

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

```powershell
npm install                        # installs Playwright
npx playwright install chromium    # skip if you already have Chromium for Playwright
py -m http.server 8000             # in a second PowerShell window
npm test
npm run test:score
npm run test:own-book
npm run test:auto-tag
```

`npm run test:auto-tag` (27 checks) runs the automatic tagger on Moby-Dick
and prints its scenes next to the hand-made ones, checks fallbacks for sounds
the engine doesn't have yet, then opens an untagged EPUB in the reader.

`npm run test:own-book` builds the tag file for a test copy of *Alice's
Adventures in Wonderland* (`tests/fixtures/alice-test.epub`, laid out like a
typical store EPUB 2 by `tools/make_test_epub.py`) with a fake Claude client
(`tests/tagger_mock.py`, 7 checks, no key needed), then opens it in the reader
(`tests/own-book.mjs`, 19 checks): paragraph ids match the tagger's, cues land
on their phrases, scenes and score follow the tags, the book survives a
refresh, a book without tags is tagged automatically, a DRM-locked EPUB is refused, and
the Moby-Dick sample comes back.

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
- *Moby-Dick* and *Alice's Adventures in Wonderland* (test fixture) text:
  public domain, from Project Gutenberg via the NLTK Gutenberg corpus
- Recorded ambience sounds in `sounds/`: CC0 and public-domain recordings plus
  two CC BY ones (credited in the app under ⚙ Settings → Sound credits), listed
  with authors, licenses and links in `sounds/CREDITS.md`. Everything else is synthesized
  in code in this repository.
