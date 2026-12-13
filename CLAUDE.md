# claude-edit

Edits talking-head videos (mostly 9:16 for Instagram) in stages the person approves on a local editor page. TypeScript throughout: the tools and server run directly on Node 24 (type stripping, no build step); the page is a Vite + React + shadcn app in `editor/web`, built with `npm run build`.

- To edit a video, apply notes, or save or reuse a look: use the `edit-video` skill. It is the workflow; do not improvise a different order.
- `node tools/ve.ts help` lists every command. `npm run editor` builds the page and serves it at http://localhost:4321 (`npm run serve` skips the build); `/llms.txt` there describes every route. `npm test` runs the unit and server tests; `npm run typecheck` runs `tsc`.
- Footage stays on this machine. HyperFrames telemetry is off, and nothing that uploads footage or spends credits runs without the person asking for it by name and, for paid work, agreeing to the cost.
- `lib/` is pure logic shared by the tools and the page (the page imports `lib/timeline.ts` and the data shapes in `lib/types.ts` directly, so neither may import Node). A change there needs a test in `test/`. Node runs the `.ts` files by stripping types, so use erasable syntax only (no enums, namespaces or parameter properties), `import type` for types, and `.ts` extensions on relative imports.
- Skills live in `.claude/skills/`, and `.agents/skills` links there so Codex finds them. `AGENTS.md` is Codex's copy of this file: change both together.
- Why it is built this way: `docs/design.md`.

## This copy

This is the shared copy of claude-edit. `tools/update.sh` runs each time Claude Code starts here and pulls the newest version, so keep tracked files exactly as they arrive: an edit to one can block the next update. Videos, `vocab.txt`, and everything in `raw/`, `references/` and `final/` belong to this computer and stay on it.

- A fresh Mac, or a tool is missing: follow `SETUP.md`.
- Paid generated footage (`overlay-pitch`, `one-take`) runs on the person's own Higgsfield account, through the Higgsfield connector in their Claude settings. When no Higgsfield tools are available, tell them it can be connected under Connectors, and carry on with their own footage, graphics and sound.
- When the person wants the tool itself changed, suggest they ask whoever shared it with them.
