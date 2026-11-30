# Recorded ambience sounds

The reader can synthesize every sound itself, but recordings sound much more
real. Anything listed in `manifest.json` replaces the synthesized version once
it loads. If a file is missing or won't decode, that sound quietly falls back
to the synthesized one (the browser console says which file failed). The
"Recorded sounds" switch in ⚙ Settings turns all of them off, for comparison.

Where each file came from, and its license, is in [CREDITS.md](CREDITS.md).

## manifest.json

```json
{
  "beds":     { "crowd": { "files": ["crowd-651364.mp3", "crowd-326313.mp3"], "gain": 0.8 } },
  "oneshots": { "gull":  { "files": ["gull-510917a.mp3", "gull-263786.mp3"], "gain": 1 } }
}
```

- **beds** are the continuous layers a scene mixes: `wind`, `rain`, `waves`,
  `fire`, `crowd`, `room`. Each pass of a file overlaps the next by 3 seconds
  with a crossfade, so recordings don't need to be seamless loops. With
  several files the bed alternates between them. 20 to 60 seconds each is plenty.
- **oneshots** are the short events scenes and phrase cues fire: `gull`, `bell`,
  `creak`, `clink`, `door`, `thunder`, `footsteps`, `splash`, `gust`. Each time
  one plays, a different file from the list is picked (never the same one twice
  in a row) with a slight random pitch change.
- **gain** scales that sound's volume (1 = as recorded). The current values
  sit the recordings softly under reading, about 8.5 dB below the synthesized
  levels the scenes were tagged with. Listeners can also adjust background
  loops, effects, score and overall volume in ⚙ Settings.
- Any bed or one-shot left out of the manifest stays synthesized (`room` is,
  for now).

## Adding or swapping a sound

1. Prefer CC0. CC-BY is fine if you add the credit to CREDITS.md and show it in
   the app. Skip anything non-commercial (CC-BY-NC).
2. Trim it, keep it small (MP3 or M4A around 96 kbps works everywhere; Safari
   can't play OGG on older devices), and put it in this folder.
3. Add its file name to `manifest.json`, then reload the reader.
