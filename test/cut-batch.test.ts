import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import path from "node:path";
import { batchFilters } from "../lib/timeline.ts";

const pexec = promisify(execFile);
const FIXTURE = path.join(import.meta.dirname, "fixtures", "talk.mp4");

test("batchFilters trims by frame and numbers the picks from the trim's first frame", () => {
  const { trim, select } = batchFilters([
    { a: 600, b: 603 },
    { a: 900, b: 902 },
  ]);
  assert.equal(trim, "trim=start_frame=600:end_frame=902");
  assert.equal(select, "select='between(n,0,2)+between(n,300,301)'");
});

test("batchFilters refuses an empty batch", () => {
  assert.throws(() => batchFilters([]));
});

// The regression this guards: a batch that does not start at frame 0 used to
// pick frames shifted by its start, or none at all near the end of the file.
// The clip is not in git (see .gitignore), so a fresh checkout skips this one.
const noFixture = !existsSync(FIXTURE) && "needs test/fixtures/talk.mp4";
test("a batch far into the source picks exactly its own frames from ffmpeg", { skip: noFixture }, async () => {
  const batch = [
    { a: 600, b: 603 },
    { a: 900, b: 902 },
  ];
  const { trim, select } = batchFilters(batch);
  const { stderr } = await pexec("ffmpeg", ["-hide_banner", "-nostdin", "-i", FIXTURE, "-an", "-vf", `fps=30000/1001:start_time=0,${trim},${select},showinfo`, "-f", "null", "-"], { maxBuffer: 1 << 24 });
  // On the 30000/1001 grid the time base is 1001/30000, so a frame's pts is its index.
  const picked = [...stderr.matchAll(/n:\s*\d+\s+pts:\s*(\d+)/g)].map((m) => Number(m[1]));
  assert.deepEqual(picked, [600, 601, 602, 900, 901]);
});
