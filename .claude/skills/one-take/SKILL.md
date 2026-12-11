---
name: one-take
description: Turn 30 to 45 seconds of talking-head script into one continuous motion graphic with no cuts, generated with a video model on Higgsfield. Paid. Use for "one-take", "continuous shot", "documentary style section" or "make this part one animation".
---

# One-take

From Jack Roberts' "Claude Video Editing 2.0" resource pack. One clip, up to 45 seconds, no cuts. Every drawing lands on the word that says it. This spends Higgsfield credits: quote the real cost and wait for a yes before each paid step.

## 1. Pick the part
Read the transcript (`ve words <name>`). Find 30 to 45 seconds where the speaker explains one idea to camera. Show the part, its start and end, and why it fits. Wait for a yes.

## 2. Pick the look
Ask for a reference (a post, a video, a still). Write the look in five lines: the ground, the line or brush, the colours (one or two accents), how the camera moves, what never appears (text, logos, faces). Make one style frame. Wait for a yes.

## 3. Plan the beats
Cut the part into beats of 4 to 6 seconds. For each: the time, the words said, what is drawn. One focal point at a time, one thing moving at a time; things drawn stay until the camera moves past them. Save it as `plan.json` in the video's folder.

## 4. Make the keyframes
One keyframe per beat in the locked look, all 1920×1080. Code them as HyperFrames stills when the look is flat; use an image model when it is painted. Put all keyframes on one sheet in time order. Wait for a yes on the sheet.

## 5. Write the video prompt
Line 1: "One continuous [N] second shot, no cuts." Then the look. Then say the reference images are keyframes in time order and the shot passes through each exactly as drawn. Then one line per beat: "[START] to [END] s (image [N]): [what is drawn and how it moves]". End with what must never appear.

## 6. Make it
Happy Wan on Higgsfield unless told otherwise, generate mode, [N] seconds. Keyframes are the image references, in order; the speaker's voice for that part is the audio reference. State the credit cost first. A 480p test comes before 1080p whenever the look is new.

## 7. Check it
Pull a frame every 2 seconds. Check each keyframe shows on its word, the look holds, and nothing forbidden appears. Check the start and end join the edit. Then place it in the beat's scene as a muted video clip and show the person.
