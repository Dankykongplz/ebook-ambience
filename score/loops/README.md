# Recorded score loops (optional)

The score plays synthesized music for every mood out of the box. Any mood can
be swapped for a recorded loop, whether it is licensed library music,
generated music, or something you make yourself. No code changes needed.

1. Put audio files in this folder (`.ogg`, `.mp3`, `.wav`, `.m4a`; whatever
   the browser decodes).
2. Copy `manifest.example.json` to `manifest.json` and list them by mood.
3. Reload the reader.

Moods: `neutral`, `ominous`, `tense`, `relief`, `warm`, `melancholy`,
`wonder`, `playful` (defined in `book/score.json`).

Each mood takes either:

- **one loop**: `"warm": "warm.ogg"`. Intensity just nudges its volume.
- **a low/high pair**: `"tense": { "low": "tense-low.ogg", "high": "tense-high.ogg" }`.
  Both play in sync, and the paragraph's intensity blends between them, so a
  quiet tense paragraph plays mostly `low` and a fight plays mostly `high`.
  The two files must be the same length (for example, the same stem with and
  without drums).

Tips for loops that work here:

- 30 to 90 seconds, seamless (the end flows back into the start). Trim to an
  exact bar length so it doesn't hiccup.
- Mostly background: no vocals, soft attacks, not too much low end, so the
  ambience and the reading voice in your head still sit on top.
- Mood changes crossfade over 2 to 5 seconds, so loops don't need intros or
  endings.

Where licensed music could come from: royalty-free libraries that allow use in
apps (check the license covers distribution inside software, not only video),
Creative Commons tracks marked CC0 or CC-BY (credit them in the main README),
or AI music generators whose terms grant commercial use. Record each file's
source and license next to it in this folder.
