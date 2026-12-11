import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { letterboxBand, syncComp } from "../lib/comp.ts";
import { effectiveCut, footageSize } from "../lib/store.ts";
import type { VideoPaths } from "../lib/store.ts";
import type { Video } from "../lib/types.ts";

const portrait = { width: 1080, height: 1920 };

test("letterboxBand puts a 16:9 shot across the middle of a 9:16 frame", () => {
  assert.deepEqual(letterboxBand(portrait, { width: 1920, height: 1080 }), { left: 0, top: 656, width: 1080, height: 608 });
});

test("letterboxBand pillarboxes a 9:16 shot in a 16:9 frame", () => {
  assert.deepEqual(letterboxBand({ width: 1920, height: 1080 }, { width: 1080, height: 1920 }), { left: 656, top: 0, width: 608, height: 1080 });
});

test("letterboxBand is null when the footage already has the frame's shape", () => {
  assert.equal(letterboxBand(portrait, undefined), null);
  assert.equal(letterboxBand(portrait, { width: 1080, height: 1920 }), null);
  assert.equal(letterboxBand(portrait, { width: 540, height: 960 }), null);
});

function video(extra: Partial<Video> = {}): Video {
  return {
    slug: "t",
    title: "t",
    createdAt: "2026-01-01T00:00:00.000Z",
    source: { file: "/x.mp4", width: 3840, height: 2160, rotation: 0, fps: "30000/1001", duration: 10, videoCodec: "h264", pixFmt: "yuv420p", colorTransfer: null, colorPrimaries: null, hasAudio: true, audioCodec: "aac", audioChannels: 2, sizeBytes: 1 },
    format: "9x16",
    width: 1080,
    height: 1920,
    fps: "30000/1001",
    framing: { x: 0.5, y: 0.5, zoom: 1 },
    ...extra,
  } as Video;
}

test("footageSize is the frame unless the video keeps another shape", () => {
  assert.deepEqual(footageSize(video()), { width: 1080, height: 1920 });
  assert.deepEqual(footageSize(video({ footage: { width: 1920, height: 1080 } })), { width: 1920, height: 1080 });
});

test("the cut fingerprint changes with the footage shape and is unchanged without one", () => {
  const cuts = { segments: [{ start: 1, end: 4 }] } as never;
  const plain = effectiveCut(video(), cuts).hash;
  const boxed = effectiveCut(video({ footage: { width: 1920, height: 1080 } }), cuts).hash;
  assert.notEqual(plain, boxed);
  // Videos made before footage shapes existed keep the hash their approvals were stamped with.
  assert.equal(plain, effectiveCut(video({ footage: undefined }), cuts).hash);
});

async function compPaths(): Promise<{ p: VideoPaths; done(): Promise<void> }> {
  const dir = await mkdtemp(path.join(tmpdir(), "ve-letterbox-"));
  const comp = path.join(dir, "comp");
  const p = { dir, comp, compIndex: path.join(comp, "index.html"), compScenes: path.join(comp, "compositions"), compAssets: path.join(comp, "assets") } as VideoPaths;
  return { p, done: () => rm(dir, { recursive: true, force: true }) };
}

const fps = { num: 30000, den: 1001 };

test("a new letterboxed composition clips the footage to its band", async () => {
  const { p, done } = await compPaths();
  try {
    await syncComp(p, { ...portrait, duration: 5, fps, footage: { width: 1920, height: 1080 }, beats: [], captionsOn: false });
    const html = await readFile(p.compIndex, "utf8");
    assert.match(html, /#band \{ position: absolute; left: 0px; top: 656px; width: 1080px; height: 608px; overflow: hidden;/);
    assert.match(html, /#footage \{[^}]*width: 1080px; height: 608px;/);
    assert.match(html, /<div id="band">\s*<div id="stage">\s*<!-- ve:footage -->/);
  } finally {
    await done();
  }
});

test("a full-frame composition has no band", async () => {
  const { p, done } = await compPaths();
  try {
    await syncComp(p, { ...portrait, duration: 5, fps, beats: [], captionsOn: false });
    const html = await readFile(p.compIndex, "utf8");
    assert.doesNotMatch(html, /id="band"|#band/);
    assert.match(html, /#footage \{[^}]*width: 1080px; height: 1920px;/);
  } finally {
    await done();
  }
});

test("a re-sync keeps the colour grade on the footage tag and updates its length", async () => {
  const { p, done } = await compPaths();
  try {
    await syncComp(p, { ...portrait, duration: 5, fps, beats: [], captionsOn: false });
    const graded = (await readFile(p.compIndex, "utf8")).replace('data-track-index="0"></video>', `data-track-index="0" data-color-grading="{&quot;lut&quot;:{&quot;src&quot;:&quot;assets/grade/x.cube&quot;}}"></video>`);
    const { writeFile } = await import("node:fs/promises");
    await writeFile(p.compIndex, graded);
    await syncComp(p, { ...portrait, duration: 7, fps, beats: [], captionsOn: false });
    const html = await readFile(p.compIndex, "utf8");
    assert.match(html, /<video id="footage"[^>]*data-duration="7"[^>]*data-color-grading="\{&quot;lut&quot;/);
    assert.equal(html.match(/data-color-grading=/g)?.length, 1);
  } finally {
    await done();
  }
});

test("a re-sync also keeps the voice treatment on the footage tag", async () => {
  const { p, done } = await compPaths();
  try {
    await syncComp(p, { ...portrait, duration: 5, fps, beats: [], captionsOn: false });
    const chain = `data-fx-chain="{&quot;version&quot;:1,&quot;nodes&quot;:[]}"`;
    const html0 = (await readFile(p.compIndex, "utf8")).replace('data-track-index="0"></video>', `data-track-index="0" data-color-grading="{}" ${chain}></video>`);
    const { writeFile } = await import("node:fs/promises");
    await writeFile(p.compIndex, html0);
    await syncComp(p, { ...portrait, duration: 6, fps, beats: [], captionsOn: false });
    const html = await readFile(p.compIndex, "utf8");
    assert.ok(html.includes(chain), "fx chain kept");
    assert.ok(html.includes('data-color-grading="{}"'), "grade kept");
  } finally {
    await done();
  }
});
