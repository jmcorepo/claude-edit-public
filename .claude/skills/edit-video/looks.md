# Looks and the graphics library

A **look** is everything needed to make the next video feel like this one from a single line. A **library graphic** is one reusable motion graphic. Both show on the page's Library tab. The person pays to build each once.

## Saving a look

When the person likes a finished video, write `styles/<look-name>/`:

```
style.json     { "name", "description", "tags": [], "preview": "preview.mp4", "still": "still.jpg", "madeFor": "<video name>" }
style.md       the look in checkable terms: colours (hex), fonts and sizes, spacing, how things enter and leave (ease, duration), pacing (beats per 10 s), sound palette
bar.md         copied from the video
captions.json  copied from the video
scenes/        the scene files worth starting from, with copy replaced by obvious placeholders
preview.mp4    6 to 10 seconds cut from final/<name>.mp4 (ffmpeg -ss … -t 8 -c copy)
still.jpg      one frame
```

`style.md` holds numbers, not adjectives: a later session has to rebuild the look from it without seeing this one.

## Using a look

"Use <look-name>": read its `style.md` and `bar.md`, copy its `captions.json` into the new video, and start each beat from the closest file in `scenes/`. Change the words, never the system. When the person's notes improve the look, write the improvement back into `styles/<look-name>/` and say you did.

## The graphics library

After building any motion graphic that could serve another video (a lower third, a stat card, a numbered list, a logo reveal), save it to `library/<graphic-name>/`:

```
item.json      { "name", "description", "tags": ["lower third", "stat"], "preview": "preview.mp4", "still": "still.jpg", "madeFor": "<video name>" }
scene.html     the scene file, copy replaced by placeholders
preview.mp4    about 3 seconds
still.jpg      one frame
```

Before building a new graphic, search `library/*/item.json` by tag. When one is close, reuse it, changing only words, colours and timing, and tell the person which one you reused.

## Variants

A finished video can be re-cut cheaply because every part is a file:

- A recolour: `ve copy <name> <new>`, change the palette in the copy's scenes and `captions.json`, then `ve render <new> --all`. The copy starts with its gates open, so the person approves it on the page before `ve final <new>`.
- Alternate hooks: when the raw footage has several takes of the opening, finish the edit on the first. Then `ve copy`, `restore` another take and `drop` the first in the copy, `ve cut`, rework the first beat's scene to the new words, and `ve render`.
