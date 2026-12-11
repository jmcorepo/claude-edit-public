# Authoring beats

Graphics are HyperFrames scenes: HTML animated by a paused GSAP timeline and rendered frame by frame. Before writing your first scene in a session, read the render contract in `node_modules/hyperframes/dist/skills/hyperframes/SKILL.md` and these references beside it: `references/format.md`, `references/overlays.md`, `references/types/vertical.md`, `references/motion.md`. Take the contract and the craft from them. Their usage note, sign-in, desktop-app and preview steps do not apply here: this project runs local through `ve`.

## What lives where

```
videos/<name>/
  storyboard.json        the beats (yours)
  captions.json          caption style (yours)
  bar.md                 what makes the reference good (yours)
  comp/
    index.html           root: footage, one host per beat, captions host, sound effects, main timeline
    compositions/<beat>.html   one scene per beat (yours)
    compositions/captions.html generated from captions.json; edit the style, then `ve sync`
    assets/footage.mp4   the cut (built by `ve cut`)
    assets/words.json    surviving words with times in cut seconds
```

## storyboard.json

```json
{
  "beats": [
    { "id": "b01", "fromWord": 0, "toWord": 12, "title": "Hook", "visual": "Title card lands under the chin on 'minutes'.", "captions": "on", "stillsAt": [1.2, 3.4] }
  ]
}
```

- `fromWord` and `toWord` are word numbers from `ve words`, inclusive. Beats follow each other with no gap and no overlap; `ve sync` rejects anything else and says which beat.
- `captions: "off"` hides captions for a beat whose graphic carries the words itself.
- `stillsAt` (optional) picks the storyboard frames, in seconds from the start of the beat. The default is one mid-beat and one near the end.
- Ids are stable handles (`b01`, `b02`…). Notes, renders and scene files are keyed to them, so keep an id when you reword a beat and retire it when you delete one.

After editing it: `ve sync <name>` creates an empty scene for each new beat and retimes every host.

## Timing

- A scene's clock starts at 0 when its beat starts. `ve words <name> --beat b03` prints each word's time in that clock: land a graphic on the word that says it.
- The main timeline in `index.html` runs in cut seconds (`ve words <name>`). Punch-ins go there, on `#stage` (the footage wrapper), and move only between cards.
- A beat's length comes from its words. To hold a graphic longer, move the beat boundary by a word.

## A scene

```html
<template>
  <style>
    #root { position: absolute; inset: 0; }   /* transparent: the speaker shows through */
    #b03-chip { position: absolute; left: 120px; top: 330px; /* inside the safe area */ }
  </style>
  <div id="root" data-composition-id="b03" data-width="1080" data-height="1920">
    <div id="b03-chip-clip" class="clip" data-start="0.4" data-duration="3.1"><div id="b03-chip">hours → minutes</div></div>
  </div>
  <script>
    const tl = gsap.timeline({ paused: true });
    tl.fromTo("#b03-chip", { opacity: 0, y: 60 }, { opacity: 1, y: 0, duration: 0.4, ease: "power2.out" }, 0.4);
    window.__timelines["b03"] = tl;
  </script>
</template>
```

- Prefix every id with the beat id; ids are shared across the assembled page.
- Animate a child of the `.clip`, with `fromTo`.
- An empty beat keeps the generated stub (`data-no-timeline`). When you add graphics, remove that attribute and register the timeline.
- For the storyboard pass, write the layout with everything landed and leave the tweens for stage 3.

## Safe area and captions

On 1080×1920 keep words and key graphics between 288 and 1248 px down and 120 and 888 px across; apps draw their own buttons outside it. `ve check` flags anything outside. Captions sit at the bottom of that band, so keep cards above them or turn captions off for that beat. Change caption look in `captions.json` (font, size, colours, words per group, `bottom`), then `ve sync`.

## Reusing before building

- Saved graphics: search `library/` first ([looks.md](looks.md)).
- Ready-made effects, transitions and caption styles: `ve hf <name> -- catalog --json`, then `ve hf <name> -- add <block>`. The catalog is also the vocabulary for describing moves to the person: https://hyperframes.heygen.com/catalog
- B-roll: copy the clip into `comp/assets/`, place it in the beat's scene as a muted `<video class="clip">`, cut on the sentence.

## Checking your work

- `ve check <name>`: lint, layout and safe-area findings, each with a fix.
- `ve stills <name> [--beats …]`: the storyboard frames. Open them.
- `ve hf <name> -- snapshot --review`: a strip per beat and around every cut, for the reviewing subagent.
- `ve hf <name> -- snapshot --at 12.4,13.1`: exact moments.
