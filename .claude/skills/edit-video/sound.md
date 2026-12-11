# Sound effects

The sound library is `sfx/`, and `sfx/library.json` records the person's verdict on each sound. Use the ones with `"keep": true`. To grow the library, add files to `sfx/` with an entry (`keep: null`, a `description`, the `source` and its licence), and ask the person to audition them on the Sound tab. Only CC0 and CC BY sounds; a CC BY sound's credit goes in `sfx/CREDITS.md`.

## Placing a hit

1. Copy the file into `videos/<name>/comp/assets/sfx/`.
2. Add one clip to `comp/index.html`, inside `#root`, below the sound-effects comment:

```html
<audio id="sfx-b03-pop" class="clip" src="assets/sfx/pop.mp3" data-start="9.36" data-duration="0.6" data-volume="0.35" data-track-index="5"></audio>
```

- `data-start` is in cut seconds. Every `<audio>` needs a unique `id`, or it is left out of the mix.
- All effects share track 5; use track 6 only where two overlap.

## Rules that make it sound edited, not templated

- Every effect has a cause on screen: a card landing, a cut, a number popping. Few and exact.
- Line up the sound's first strong transient one frame after its picture. `ve hf <name> -- audio assets/sfx/pop.mp3 --json` lists transients under `onsets.events`; trim a quiet lead-in with `data-media-start`.
- Effects sit under the voice: volume around 0.35, never above 0.6.
- Rotate two or three takes of a repeated sound. The same whoosh on every cut is the commonest tell.
- A riser builds into its moment, so its peak, not its start, lands on the picture.

## After placing

`ve render <name> --beats <the beats those hits fall in>`. A sound whose tail crosses into the next beat needs that beat rendered too. The Sound tab then lists every placement with its time, and `ve hf <name> -- audio ../preview.mp4 --json` confirms the hits land where the picture does.
