---
name: design-loop
description: Make a graphic as good as a real reference. Extracts what makes the reference work, then runs a builder and three fresh-context critics on each piece until all three agree ours wins. Use for "design loop", "as good as this reference", "run the critic loop", or when a motion graphic has to match a look.
---

# Design loop

From Jack Roberts' "Claude Video Editing 2.0" resource pack, fitted to this project. Four phases: interview, preflight, teardown, loop. Building starts in phase 4.

Inside the `edit-video` workflow, the storyboard stage uses phase 3 (the teardown into `bar.md`) on its own; run the full loop when a single graphic has to match a reference.

## Phase 1: Interview

Ask these three together, then wait.

1. What are you building, and how long or how big?
2. Name something that already does this brilliantly. A video, a post, a page: anything I can open. If nothing comes to mind, say skip.
3. Any files I should work from? Brand colours, fonts, a script, an existing draft, a saved look in `styles/`.

A vague bar ("Apple's website", "good motion design") is the main way this method fails: the critic invents a comparison and approves everything on round one. Push once for the specific video or page. On "skip", propose three candidate bars with one line each on why, and wait; with no answer, take the hardest.

## Phase 2: Preflight

A check, reported in one block before any work.

- Open the bar now: screenshot the URL, or pull a frame strip from the video. If it is blocked or missing, say so and ask for another.
- Confirm you can render ours: `ve stills` or `ve hf <name> -- snapshot` for frames. No render means no craft critic.
- Name any generation tools the goal needs (image, video, voice) and confirm they are connected.
- Confirm the input files exist.

Then print what works, what is missing, and which critic goes blind because of it. A critic that cannot see is named, never run quietly.

## Phase 3: Teardown

Study the reference and write 5 to 7 mechanisms to `bar.md`.

Mechanisms are things a critic can check by looking:

- headline is 5× body size, three type sizes in total
- one accent colour, used at most twice per screen
- motion always resolves in one direction
- nothing animates for under 400 ms
- at least 40% of the frame is empty

"Feels premium" is not a mechanism. Copy the reference's style, never its content. Show `bar.md` to the person before continuing.

## Phase 4: Loop

Split the goal into the smallest pieces that can be improved and judged on their own: three or four unless told otherwise, because each piece multiplies the run.

For each piece, send out a builder, then three critics, each with fresh context and no knowledge of how the builder worked.

- **Brief critic** judges against the stated goal only. Does it do the thing?
- **System critic** judges against the brand or look files only.
- **Craft critic** judges rendered frames against `bar.md`: ours beside the reference with labels stripped. It says which is better and names the single biggest gap.

Write each critic's brief yourself for this goal.

Rules:

- Critics judge rendered output. Code shows intent; frames show the result.
- Critics are harsh, and give a pass or a fail. Scores drift upward every round.
- All three must pass. A fail goes back to the builder with the single biggest gap named.
- The exit is winning, or the person stopping the run. Report the round count and each critic's verdict after every round so they can stop it.

## Cost

There is no dependable token count to show, so show rounds and pieces. When the person names a ceiling, pause at it and ask before going on. Say plainly that the real brake is them watching and stopping the run.
