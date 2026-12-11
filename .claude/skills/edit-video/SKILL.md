---
name: edit-video
description: Edit a talking-head video through the cutting-room stages (rough cut, storyboard, beat-by-beat graphics, sound, final render) with a gate the person approves at each one. Use when given raw footage to edit, when told "apply my notes" or that a stage is approved, or when asked to save or reuse a look.
---

# Edit a video

The person steers on the editor page (http://localhost:4321); you do the work with `node tools/ve.ts` (run `help` for every command). `http://localhost:4321/llms.txt` lists the page's HTTP routes, and `curl -H 'accept: text/markdown' http://localhost:4321/api/videos/<name>` summarises where a video stands. The page never calls you. It saves trims, notes and approvals to `videos/<name>/`, and you read them when the person says so in chat.

Two words carry the method:

- **Gate**: a stage the person approves on the page. `ve status <name>` shows each gate as `pending`, `approved` or `changed` (edited after approval). A stage is done when its gate reads `approved` and `ve notes <name>` lists nothing open for it.
- **Beat**: a few seconds of the video where one thing happens on screen. Beats are anchored to transcript words, so trims never break them, and each renders as its own clip, so a change re-renders one beat.

Order of cost: stills are cheap, renders are dear. Every creative decision is settled on stills before anything moves.

## 0. Set up

The person usually hands everything over in one chat message: "here's the inspo, here are the videos to edit". Sort it first. Footage to edit is copied into `raw/`, inspiration into `references/` (a link is downloaded there with `uvx yt-dlp`; if the site blocks it, ask for the file). Files attached in chat arrive as paths: copy them, never edit them in place. Several videos to edit means one `ve new` each, all sharing the same references; take them through the gates one at a time unless told otherwise, starting with the first.

1. Start the page if it is not running: `npm run editor` in the background. "Port already in use" means it is running.
2. `ve new <name> <footage>` (a path, or a file in `raw/`), then `ve transcribe <name>`. Add brand and people names to `vocab.txt` first if the footage uses them.
3. Collect the direction: reference videos (`references/` or links), the feel in a sentence, and whether to start from a saved look (`styles/`). With a saved look named, read [looks.md](looks.md) and start from it.

Done when `ve status` shows a transcript and you can state the direction back in two sentences.

## 1. Rough cut (gate: cut)

1. `ve roughcut <name>` removes dead air and fillers.
2. Read `ve words <name>`. Find every retake and false start: a sentence begun twice, a line repeated after "let me say that again". Keep the last complete take and `ve drop <name> <word numbers>` the rest, the abandoned words and the reset phrase included.
3. Write `videos/<name>/takes.json`: each scripted line with every complete attempt at it, `{ "lines": [{ "id", "label", "takes": [{ "from", "to" }] }] }` in word numbers (`lib/takes.ts`). The Cut tab shows them as Takes: the person plays each attempt and keeps one, which cuts the others. Partial attempts and direction between takes stay out.
4. `ve cut <name>` to build the footage the storyboard sits on.
5. Tell the person the Cut tab is ready, and start stage 2 while they trim and pick takes.

When they say the cut is approved: `ve notes <name>` and act on every open cut note (`drop`, `restore`, or tell them which edge to drag), then `ve cut <name>` again. Done when the cut gate reads `approved` and `ve status` shows the cut footage as built.

## 2. Storyboard (gate: storyboard)

Runs while the person trims. Nothing is rendered in this stage.

1. With references, use the `design-loop` skill's teardown: write what makes the reference work as 5 to 7 checkable mechanisms in `videos/<name>/bar.md`.
2. Write `videos/<name>/storyboard.json`: beats covering every word in order. For short-form, a new beat every 2 to 4 seconds and a hook in the first one. Each beat gets a `title` and a one-line `visual` the person can picture. Format and authoring rules are in [authoring.md](authoring.md); read it before writing a scene.
3. Build each beat's scene as a still layout: everything in its landed position, no motion yet.
4. `ve check <name>`, then `ve stills <name>`. Open every still yourself and fix what is wrong before the person sees it.
5. Tell the person the Storyboard tab is ready.

When they report notes: `ve notes <name>`, change those beats, `ve stills <name> --beats <ids>`, and close each note with `ve notes <name> done <id> <what changed>`. Done when the storyboard gate reads `approved` with no open storyboard notes.

Paid footage (a second camera angle, a new background, generated overlays) is pitched here as stills and costs, through the `overlay-pitch` skill. It is made only after a yes that names the cost.

## 3. Edit (gate: edit)

Starts when the cut gate and the storyboard gate both read `approved`.

1. Add the motion to each approved scene.
2. `ve check <name>` until it reports no errors, then `ve render <name>`.
3. Send a fresh subagent that did not build the scenes to judge the rendered frames against `storyboard.json` and `bar.md`. Give it the frame strips from `ve hf <name> -- snapshot --review`, not the code. Fix what it finds and re-render those beats.
4. Tell the person the Edit tab is ready.

Notes loop, each time they say to apply notes: `ve notes <name>`, fix only the beats named, `ve render <name> --beats <ids>`, close each note with what changed. Done when the edit gate reads `approved` with no open edit notes.

## 4. Sound (gate: sound)

Use only sounds marked `"keep": true` in `sfx/library.json`. If none are kept, ask the person to audition the library on the Sound tab first. Placement rules are in [sound.md](sound.md). Render the beats you touched, then tell the person the Sound tab is ready. Done when the sound gate reads `approved`.

## 5. Final

`ve final <name>` renders the whole video at delivery quality into `final/` and sets loudness for social apps. It refuses while a gate or a note is open; that refusal is the checklist. Report the file, its length and its measured loudness.

## 6. Keep what worked

When the person likes the result, offer to save the look and the graphics for next time ([looks.md](looks.md)).

## Standing rules

- Work local. `transcribe` runs on this machine and HyperFrames telemetry is off. These HyperFrames commands upload footage or spend credits, so run them only when the person asks for that by name: `auto`, `transcribe --engine heygen`, `media-use generate`, `share`, `publish`, `cloud`, `auth`.
- Spend nothing unasked. Any paid generation (Higgsfield or other) waits for a yes that names its cost.
- In `comp/index.html`, the blocks between `<!-- ve:… -->` markers belong to the tools. Everything else is yours.
- After any trim, `ve cut` before `stills` or `render`; the tools refuse stale footage and say so.
