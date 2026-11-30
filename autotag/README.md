# Automatic sound tagging

When you open an EPUB without a `.ambience.json` tag file, the reader tags it
itself, in the browser, in well under a second. Nothing is uploaded and no API
key is needed. It works from the words on the page:

- **Scenes.** Every paragraph is scored against each *setting* below (at sea,
  in town, by the fire, in a car…). The reader looks six paragraphs ahead and
  starts a new scene when another setting clearly takes over, or at a chapter
  start. Scenes last at least four paragraphs, so a passing mention of "the
  street" doesn't flip the sound.
- **Weather.** Rain, storm, wind and snow are layered on top of whatever
  setting is playing when they come up a few times close together.
- **Sound cues.** Phrases that describe a sound happening ("slammed the door",
  "a knock", "the clock struck twelve", "thunder") get a one-shot sound pinned
  to them, like the hand-made cues. Cues are spaced out so they don't pile up.
- **Score moods.** Each passage gets one of the score's eight moods from word
  lists (ominous, tense, relief, warm, melancholy, wonder, playful, or
  neutral when nothing stands out), with intensity from how dense the words are.

It's rough. It knows "deck", "sail" and "whale" mean the sea; it doesn't know
the whale is only in a painting. For a book you care about, `tools/tag_book.py`
(Claude reads the story) does much better; its tag file replaces the automatic
tags as soon as you open it.

In the reader, ⚙ Settings shows where the book's sounds came from, with
**Auto-tag again** (redo them) and **Save tags** (download the `.ambience.json`
to keep or hand-edit; open it with the book later and it's used as-is). On the
Moby-Dick sample, **Try automatic tags** swaps the hand-made tags for the
tagger's, which is the easiest way to judge rule changes.

## Everything is in `rules.json`

| Section | What it does |
| --- | --- |
| `settings` | Scene types. `words` score 1 each, `strong` phrases score 2. `layers` are bed levels (0–1), `oneshots` play at random every *n* seconds, plus `reverb` and `indoors` (muffles wind/rain). |
| `weather` | Overlays added on top of a setting. |
| `default` | Used before any setting shows up. |
| `cues` | `patterns` are regular expressions (case-insensitive, matched on word edges) for a sound happening. |
| `cueSpacing` | Minimum paragraphs between two cues of the same sound / of any sound. |
| `moods`, `moodToChord` | Score mood word lists, and which ambience mood chord each one uses. |
| `timeOfDay` | Words that label the scene card's time of day. |
| `fallbacks` | What to use for a sound the sound engine doesn't have yet (see below). |

A word ending in `*` matches any ending: `whale*` matches whale, whales, whaling.

After editing, **bump `version`**. Books that were tagged automatically are
re-tagged with the new rules the next time they open.

## Adding a new sound

The rules already use the sounds from the "more sounds" work: beds `car`,
`train`, `city`, `cafe`, `birds`, `stream`, `night` and one-shots `knock`,
`clock`, `glass`, `churchbells`, `carhorn`, `siren`, `engine`, `airplane`,
`helicopter`, `typing`, `dog`, `cat`, `rooster`, `crow`, `sheep`, `hen`, and
the medieval/bedroom set (`swords`, `sworddraw`, `armor`, `anvil`, `chop`,
`coins`, `pages`, `hooves`, `horse`, `owl`, `sheets`, `breathing`, `snoring`,
`heartbeat`), with castle hall, battlefield, smithy and bedroom settings built
from the mixes in `sounds/catalog.json`.
Until the engine has a sound, its entry in `fallbacks` stands in for it (a car
scene plays wind and room tone; a `carhorn` cue is skipped).

The tagger asks the engine which sounds it has every time it tags (its
exported `BEDS` / `ONESHOTS` lists), so a newly added sound is picked up
automatically. To make books use one:

1. Mention it in a setting's `layers`/`oneshots` or add a `cues` entry.
2. Bump `version` so already-open books are re-tagged.

No code changes are needed for either step.

## Testing rule changes

```
py -m http.server 8000
node tests/auto-tag.mjs http://localhost:8000
```

prints the scenes, cues and moods the rules produce for Moby-Dick chapters
1–13 next to the hand-made ones, then checks the tagger in the browser.
