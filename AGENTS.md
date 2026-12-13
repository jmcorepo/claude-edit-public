# claude-edit

Edits talking-head videos (mostly 9:16 for Instagram) in stages the person approves on a local editor page. TypeScript throughout: the tools and server run directly on Node 24 (type stripping, no build step); the page is a Vite + React + shadcn app in `editor/web`, built with `npm run build`.

- To edit a video, apply notes, or save or reuse a look: use the `edit-video` skill (`.claude/skills/edit-video/SKILL.md`). It is the workflow; do not improvise a different order.
- `node tools/ve.ts help` lists every command. `npm run editor` builds the page and serves it at http://localhost:4321 (`npm run serve` skips the build); `/llms.txt` there describes every route. `npm test` runs the unit and server tests; `npm run typecheck` runs `tsc`.
- Footage stays on this machine. HyperFrames telemetry is off, and nothing that uploads footage or spends credits runs without the person asking for it by name and, for paid work, agreeing to the cost.
- `lib/` is pure logic shared by the tools and the page (the page imports `lib/timeline.ts` and the data shapes in `lib/types.ts` directly, so neither may import Node). A change there needs a test in `test/`. Node runs the `.ts` files by stripping types, so use erasable syntax only (no enums, namespaces or parameter properties), `import type` for types, and `.ts` extensions on relative imports.
- Skills live in `.claude/skills/`, and `.agents/skills` links there so Codex finds them. `CLAUDE.md` is Claude Code's copy of this file: change both together.
- Why it is built this way: `docs/design.md`.
