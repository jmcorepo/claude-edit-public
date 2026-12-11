// Starts the editor server against a throwaway videos folder and exercises
// the routes the page relies on. No ffmpeg or browser needed.

import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import http from "node:http";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 4700 + Math.floor(Math.random() * 200);
const base = `http://127.0.0.1:${PORT}`;
let dir: string;
let server: ChildProcess | undefined;

const word = (i: number, text: string, s: number, e: number) => ({ i, text, start: s, end: e, vs: s, ve: e });
// Responses vary by route; the assertions below say what each should contain.
type Json = any;
const call = async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; data: Json; headers: Headers }> => {
  const res = await fetch(base + url, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  let data: Json = null;
  try {
    data = await res.json();
  } catch {}
  return { status: res.status, data, headers: res.headers };
};

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "ve-server-"));
  const v = path.join(dir, "talk");
  await mkdir(v, { recursive: true });
  await writeFile(
    path.join(v, "video.json"),
    JSON.stringify({ slug: "talk", title: "Talk", source: { file: "/nowhere/talk.mp4", width: 1920, height: 1080, duration: 10, fps: "30/1" }, format: "9x16", width: 1080, height: 1920, fps: "30", framing: { x: 0.5, y: 0.5, zoom: 1 }, approvals: {}, built: {} }),
  );
  await writeFile(path.join(v, "transcript.json"), JSON.stringify({ words: [word(0, "One", 0.5, 0.9), word(1, "two.", 1.0, 1.4), word(2, "Three", 5.0, 5.4), word(3, "four.", 5.5, 5.9)] }));
  await writeFile(path.join(v, "cuts.json"), JSON.stringify({ segments: [{ start: 0.4, end: 1.6 }, { start: 4.9, end: 6.1 }], dropped: [], removed: [], params: {}, editedByHand: false }));
  await writeFile(path.join(v, "storyboard.json"), JSON.stringify({ beats: [{ id: "b01", fromWord: 0, toWord: 1, title: "A" }, { id: "b02", fromWord: 2, toWord: 3, title: "B" }] }));
  await writeFile(path.join(v, "notes.json"), JSON.stringify({ notes: [] }));
  await writeFile(path.join(v, "proxy.mp4"), Buffer.alloc(1000, 7));
  const child = spawn(process.execPath, [path.join(ROOT, "editor", "server.ts")], { env: { ...process.env, PORT: String(PORT), VE_VIDEOS: dir }, stdio: ["ignore", "pipe", "inherit"] });
  server = child;
  await new Promise<void>((resolve, reject) => {
    child.stdout.on("data", (d: Buffer) => String(d).includes("Editor is at") && resolve());
    child.on("exit", (code) => reject(new Error(`server exited with ${code}`)));
  });
});

after(async () => {
  server?.kill();
  await rm(dir, { recursive: true, force: true });
});

test("lists videos and returns one video's bundle", async () => {
  const list = await call("GET", "/api/videos");
  assert.deepEqual(list.data.map((v: { slug: string }) => v.slug), ["talk"]);
  const { data } = await call("GET", "/api/videos/talk");
  assert.equal(data.cut.totalFrames, 72); // 1.2s + 1.2s at 30 fps
  assert.equal(data.cut.duration, 2.4);
  // "two." ends at 1.0s in the cut and "Three" starts at 1.3s: the beats split in the middle, at frame 35.
  // The two pieces join at frame 36, between the beats' words, so the beat turns on that cut.
  assert.deepEqual(data.beats.map((b: { id: string; startFrame: number; endFrame: number }) => [b.id, b.startFrame, b.endFrame]), [["b01", 0, 36], ["b02", 36, 72]]);
  assert.deepEqual(data.approvals, { cut: "pending", storyboard: "pending", edit: "pending", sound: "pending" });
  assert.equal(data.preview.exists, false);
  assert.equal(data.words.length, 4);
});

test("saving a cut normalises it and marks it as trimmed by hand", async () => {
  const { status, data } = await call("PUT", "/api/videos/talk/cuts", { segments: [{ start: 4.9, end: 6.1 }, { start: -1, end: 1.0 }, { start: 0.9, end: 1.6 }, { start: 8, end: 99 }] });
  assert.equal(status, 200);
  assert.deepEqual(data.cuts.segments, [{ start: 0, end: 1.6 }, { start: 4.9, end: 6.1 }, { start: 8, end: 10 }]);
  assert.equal(data.cuts.editedByHand, true);
  const onDisk = JSON.parse(await readFile(path.join(dir, "talk", "cuts.json"), "utf8"));
  assert.equal(onDisk.editedByHand, true);
  assert.deepEqual(onDisk.dropped, [], "fields the page does not send are kept");
  assert.equal((await call("PUT", "/api/videos/talk/cuts", { segments: [] })).status, 400);
  assert.equal((await call("PUT", "/api/videos/talk/cuts", { segments: "all" })).status, 400);
});

test("approval follows the content: an edit after approving shows as changed", async () => {
  let r = await call("POST", "/api/videos/talk/approve", { stage: "cut", approved: true });
  assert.equal(r.data.approvals.cut, "approved");
  r = await call("PUT", "/api/videos/talk/cuts", { segments: [{ start: 0.4, end: 1.6 }, { start: 4.9, end: 6.1 }] });
  assert.equal(r.data.approvals.cut, "changed");
  r = await call("POST", "/api/videos/talk/approve", { stage: "cut", approved: true });
  assert.equal(r.data.approvals.cut, "approved");
  r = await call("PUT", "/api/videos/talk/framing", { x: 0.3, y: 0.5, zoom: 1.2 });
  assert.equal(r.data.approvals.cut, "changed", "reframing changes the cut too");
  r = await call("POST", "/api/videos/talk/approve", { stage: "cut", approved: false });
  assert.equal(r.data.approvals.cut, "pending");
  assert.equal((await call("POST", "/api/videos/talk/approve", { stage: "edit", approved: true })).status, 409, "nothing built, nothing to approve");
  assert.equal((await call("POST", "/api/videos/talk/approve", { stage: "nope", approved: true })).status, 400);
  assert.equal((await call("PUT", "/api/videos/talk/framing", { x: 2, y: 0.5, zoom: 1 })).status, 400);
});

test("notes can be added, reopened and deleted", async () => {
  let r = await call("POST", "/api/videos/talk/notes", { tab: "cut", t: 5.2, text: "  keep this pause  " });
  assert.equal(r.status, 201);
  assert.equal(r.data.text, "keep this pause");
  assert.equal(r.data.clock, "source");
  const id = r.data.id;
  r = await call("POST", "/api/videos/talk/notes", { tab: "edit", t: 1.5, beat: "b02", text: "more motion" });
  assert.equal(r.data.clock, "cut");
  assert.equal(r.data.beat, "b02");
  assert.equal((await call("POST", "/api/videos/talk/notes", { tab: "edit", text: "   " })).status, 400);
  assert.equal((await call("POST", "/api/videos/talk/notes", { tab: "elsewhere", text: "x" })).status, 400);
  r = await call("PATCH", `/api/videos/talk/notes/${id}`, { status: "done" });
  assert.equal(r.data.status, "done");
  r = await call("PATCH", `/api/videos/talk/notes/${id}`, { status: "open" });
  assert.equal(r.data.status, "open");
  assert.equal((await call("DELETE", `/api/videos/talk/notes/${id}`)).status, 200);
  assert.equal((await call("DELETE", `/api/videos/talk/notes/${id}`)).status, 404);
  const { data } = await call("GET", "/api/videos/talk");
  assert.equal(data.notes.length, 1);
});

test("the version changes when something on disk changes", async () => {
  const a = (await call("GET", "/api/videos/talk/version")).data.version;
  await new Promise((r) => setTimeout(r, 15));
  await call("POST", "/api/videos/talk/notes", { tab: "edit", t: 1, text: "x" });
  const b = (await call("GET", "/api/videos/talk/version")).data.version;
  assert.notEqual(a, b);
});

test("media is served with byte ranges", async () => {
  const res = await fetch(`${base}/media/talk/proxy.mp4`, { headers: { range: "bytes=100-199" } });
  assert.equal(res.status, 206);
  assert.equal(res.headers.get("content-range"), "bytes 100-199/1000");
  assert.equal((await res.arrayBuffer()).byteLength, 100);
  const past = await fetch(`${base}/media/talk/proxy.mp4`, { headers: { range: "bytes=5000-" } });
  assert.equal(past.status, 416);
  await past.arrayBuffer();
});

test("requests that should be refused are refused", async () => {
  assert.equal((await call("GET", "/api/videos/nope")).status, 404);
  assert.equal((await call("GET", "/api/videos/..%2F..%2Fetc")).status, 404);
  assert.equal((await call("GET", "/media/talk/..%2Fvideo.json")).status, 404);
  assert.equal((await call("GET", "/media/talk/video.json")).status, 404);
  assert.equal((await call("GET", "/..%2Fpackage.json")).status, 404);
  // fetch will not send a made-up Host header, so this one goes through node:http.
  const foreign = await new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port: PORT, path: "/api/videos", headers: { host: "evil.example" } }, (res) => (res.resume(), resolve(res.statusCode))).on("error", reject);
  });
  assert.equal(foreign, 403);
  assert.equal((await call("POST", "/api/videos/talk/notes", { tab: "edit", text: "x" }, { origin: "http://evil.example" })).status, 403);
  assert.equal((await call("DELETE", "/app.js")).status, 405);
});

test("the page is served", async () => {
  // Either the built web app or, before `npm run build`, a message saying to run it.
  const page = await fetch(base + "/");
  assert.equal(page.status, 200);
  await page.arrayBuffer();
});
