# Design

Written 2026-12-10, when the project was built.

## What it is for

A repeatable way to edit well-shot talking-head footage (the owner, or other people at the company) into moderately edited personal-brand shorts, mostly for Instagram, sometimes YouTube. The person editing is not a video editor and steers in plain language.

## Goals

- Raw footage in, finished vertical video out, with the person approving timing and look before anything expensive is rendered.
- A change to one moment re-renders that moment, not the video.
- Each finished video makes the next one cheaper: looks and graphics are saved and reused.
- Free per edit. Paid generation is opt-in, priced up front, per insert.

Not goals for now: 4K delivery, multi-camera sync, HDR or log footage (flagged on import, not converted), editing music videos or anything without speech.

What would make it a failure even if it runs: Claude delivering a finished edit nobody was asked about; a trim that silently breaks graphics timing; a cut that clips words.

## Approaches considered

1. **A full editor page**: trim on a timeline, review a storyboard, review the edit beat by beat with notes pinned to the second. Most to build, smoothest to use. **Chosen**, with the instruction to build it correctly rather than quickly.
2. **Chat only**: drafts and still sheets in chat, notes by timestamp. Nothing to build, but fixing timing means describing a cut instead of dragging it.
3. **A trim page only**, everything else in chat. A reasonable middle that was passed over because the page was judged worth building whole.

The page combines Chase's staged editor (trim, storyboard, beat review, approve at each stage) with two things from Jack's editing-system prompt: a transcript where a click jumps to the word, and a library tab.

## Decisions and why

- **The page never calls Claude.** It writes files; Claude reads them when told. This keeps the chat as the one place work is started, and means the page cannot spend anything.
- **Three clocks, one conversion.** Raw-footage seconds, output frames, cut seconds. Cuts are stored loosely in raw seconds and snapped to frames before any use (`lib/timeline.ts`), which keeps sound and picture the same length to the sample. The page imports the same module, so what plays is what renders.
- **The rough cut trusts the audio over the transcript.** Whisper's word times lean early after pauses and sometimes stretch a word across one. Word bounds are refined against loudness, and any real silence still inside a kept run is carved out (`lib/roughcut.ts`). Whisper is prompted to keep "um" and "uh" so they can be removed as words.
- **Beats are anchored to words, not seconds.** A trim moves times; it does not move words. Beat boundaries fall in the middle of the pause between beats.
- **One HyperFrames project per video, one scene per beat.** HyperFrames renders any time range of a project exactly (`render --start --end`), verified frame-for-frame against a full render, so a beat is re-rendered alone. Beat clips are joined by copying picture and re-laying sound at exact sample positions, because joining encoded audio drifts about 20 ms per join.
- **Approvals are fingerprints.** Approving a stage stores a hash of what was approved. Editing it afterwards shows as "changed" without anyone having to remember to un-approve.
- **Captions are generated.** Style lives in `captions.json`; the scene is rebuilt from the words on every sync, so a re-trim cannot leave stale captions.
- **The final is one full render**, not the stitched preview: no joins to worry about, then two-pass loudness to −14 LUFS.
- **Local by default.** HyperFrames telemetry is off (`hyperframes telemetry disable`, plus the env vars on every call), transcription is on-device, and the HyperFrames commands that upload or bill are listed in the skill as ask-first.

## Left to whoever works on it next

- Converting HDR and log footage on import.
- Syncing a separate microphone recording (a clap at the start makes this easy to add).
- A 16:9 export of the same edit for long-form YouTube.
- Snapping timeline drags to word edges.
