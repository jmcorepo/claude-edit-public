# claude-edit

Edits talking-head videos (mostly 9:16 for Instagram) in stages the person approves on a local editor page. TypeScript throughout: tools and server run directly on Node 24; the page is a Vite + React + shadcn app in `editor/web`.

- To edit a video, apply notes, or save or reuse a look, follow `.claude/skills/edit-video/SKILL.md` step by step. It is the workflow; keep its order.
- `node tools/ve.ts help` lists every command. `npm run editor` builds and serves the page at http://localhost:4321. `http://localhost:4321/llms.txt` describes every route.
- Footage stays on this machine. Nothing that uploads footage or spends credits runs without the person asking for it by name and agreeing to the cost.
- Why it is built this way: `docs/design.md`.
