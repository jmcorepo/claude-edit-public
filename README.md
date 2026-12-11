# claude-edit

Hand Claude raw footage of someone talking and get back an edited short: dead air and filler words cut, graphics and captions built in code, sound effects, a final file ready to post. You steer at four gates on a local page, so the slow, expensive rendering only happens after you have agreed to what it will be.

## Setting up

On a Mac, open Claude Code anywhere, paste this, and let it work:

> Set up claude-edit on this Mac by following https://raw.githubusercontent.com/jmcorepo/claude-edit-public/main/SETUP.md

It installs what is missing, puts the tool in `~/claude-edit`, and adds a `claude-edit` command that opens it. The copy keeps itself up to date each time Claude Code starts there.


## Using it

1. Put the raw clip in `raw/`. Reference videos you like go in `references/`.
2. In Claude Code, in this folder, say what to edit and how it should feel:
   > Edit raw/founder-story.mp4. Punchy, like references/a.mp4. Give me a rough cut and storyboard it while I review.
3. Open http://localhost:4321 (Claude starts it; or run `npm run editor`).

| Tab | What you do | Then tell Claude |
| --- | --- | --- |
| Cut | Listen through. Drag the edge of a piece to trim, click a word to jump, select words and press Delete to cut. Approve. | "Rough cut approved." |
| Storyboard | Read each beat's stills. Leave notes. Approve. | "Storyboard approved, build it." |
| Edit | Watch the edit. Pause and leave notes pinned to the second. | "Apply my notes." Then approve. |
| Sound | Keep or reject library sounds; listen with effects in. Approve. | "Render the final." |
| Library | Looks and graphics saved from earlier videos. | "Use <look name>." |

The finished file lands in `final/`.

## Keys

Space plays and pauses. Arrow keys step a frame (Shift: a second). On the Cut tab: Delete cuts the selection, R puts it back, ⌘Z undoes. On Edit and Sound: `[` and `]` jump between beats, N starts a note.

## What it runs on

[HyperFrames](https://hyperframes.heygen.com) for graphics in code, faster-whisper for the transcript, FFmpeg for cutting and encoding. All local and free. Generated footage (a second camera angle, a new background) goes through Higgsfield on your own account and costs credits; Claude pitches each one with its price and waits for a yes.

Based on two walkthroughs: Chase AI's six-step Claude editing workflow, and Jack Roberts' "Claude Video Editing 2.0" resource pack (his skills are in `.claude/skills/`: `design-loop`, `fable-directs`, `one-take`, `overlay-pitch`).
