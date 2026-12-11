#!/usr/bin/env node
// The editor page's local server. It serves the built web app, streams media
// with range support, and reads and writes the same files the `ve` tools use.
// It never talks to Claude and never starts work: the page saves trims, notes
// and approvals to disk, and Claude reads them and runs `ve` when asked in chat.
//
// Every route is one entry in ROUTES below. The router, GET /api and
// /llms.txt are all built from that list, so the docs cannot drift.

import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createReadStream } from "node:fs";
import { stat, readdir } from "node:fs/promises";
import path from "node:path";
import { ROOT } from "../lib/media.ts";
import { paths, assertSlug, readJson, writeJson, listVideos, loadBundle, loadVideo, saveVideo, approvalState, stageHash, STAGES, isStage, newId, exists, footageSize } from "../lib/store.ts";
import { normalizeSegments, fpsString } from "../lib/timeline.ts";
import { veCommands } from "../lib/cli-help.ts";
import { validateTakes, type TakeLine, type TakesFile } from "../lib/takes.ts";
import type { LibraryItem, LibraryResponse, Note, NotesFile, RouteDoc, Segment, SfxItem, SfxLibraryFile, Stage, VideoBundle, VideoListItem } from "../lib/types.ts";

const DIST = path.join(ROOT, "editor", "web", "dist");
const PORT = Number(process.env.PORT ?? 4321);
const HOST = "127.0.0.1";
const BASE = `http://localhost:${PORT}`;

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
};

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": TYPES[".json"], "content-length": Buffer.byteLength(text), "cache-control": "no-store" });
  res.end(text);
}

function sendText(res: ServerResponse, status: number, text: string, type = "text/plain; charset=utf-8") {
  res.writeHead(status, { "content-type": type, "content-length": Buffer.byteLength(text), "cache-control": "no-store" });
  res.end(text);
}

/** A parsed JSON request body. Fields are checked by each route. */
type Body = Record<string, unknown>;

async function readBody(req: IncomingMessage, limit = 2_000_000): Promise<Body> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, "request is too large: send at most 2 MB of JSON");
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Body;
  } catch {
    throw new HttpError(400, "request body is not valid JSON: send a JSON object with content-type: application/json");
  }
}

/** Resolve a request path inside a base folder, refusing anything that escapes it. */
function inside(base: string, relative: string): string {
  const target = path.resolve(base, relative);
  if (target !== base && !target.startsWith(base + path.sep)) throw new HttpError(403, "path is outside the project");
  return target;
}

/** Stream a file, honouring Range so video can seek. */
async function sendFile(req: IncomingMessage, res: ServerResponse, file: string, { cache = "no-cache" }: { cache?: string } = {}) {
  let info;
  try {
    info = await stat(file);
  } catch {
    throw new HttpError(404, "file not found");
  }
  if (!info.isFile()) throw new HttpError(404, "file not found");
  const type = TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
  const etag = `"${info.size}-${Math.round(info.mtimeMs)}"`;
  const base = { "content-type": type, "accept-ranges": "bytes", etag, "cache-control": cache };
  if (req.headers["if-none-match"] === etag && !req.headers.range) {
    res.writeHead(304, base);
    return res.end();
  }
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : info.size - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : info.size - 1;
    start = Math.max(0, start);
    end = Math.min(end, info.size - 1);
    if (start > end) {
      res.writeHead(416, { "content-range": `bytes */${info.size}` });
      return res.end();
    }
    res.writeHead(206, { ...base, "content-range": `bytes ${start}-${end}/${info.size}`, "content-length": end - start + 1 });
    if (req.method === "HEAD") return res.end();
    return createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...base, "content-length": info.size });
  if (req.method === "HEAD") return res.end();
  return createReadStream(file).pipe(res);
}

const mtime = async (file: string): Promise<number> => {
  try {
    return Math.round((await stat(file)).mtimeMs);
  } catch {
    return 0;
  }
};

/** A number that changes whenever anything the page shows has changed on disk. */
async function versionOf(slug: string): Promise<string> {
  const p = paths(slug);
  const stamps = await Promise.all([p.video, p.transcript, p.cuts, p.storyboard, p.takes, p.notes, p.manifest, p.preview, p.proxy, p.footage].map(mtime));
  return stamps.join(".");
}

/** takes.json, or no lines when it is missing. A file that does not fit the transcript is reported, not served half-right. */
async function loadTakes(file: string, wordCount: number): Promise<TakeLine[]> {
  const takes = await readJson<TakesFile | null>(file, null);
  if (!takes) return [];
  const problems = validateTakes(takes, wordCount);
  if (problems.length) throw new Error(`takes.json has problems:\n  ${problems.join("\n  ")}`);
  return takes.lines;
}

/** Everything the page needs for one video, in one response. */
async function bundleFor(slug: string): Promise<VideoBundle> {
  const p = paths(slug);
  const b = await loadBundle(slug);
  const { video, derived } = b;
  const rendered = new Map((b.manifest?.beats ?? []).map((x) => [x.id, x]));
  const beats = derived.beats.map((beat) => {
    const m = rendered.get(beat.id);
    const meta = (b.storyboard?.beats ?? []).find((x) => x.id === beat.id);
    return {
      ...beat,
      title: meta?.title ?? "",
      visual: meta?.visual ?? "",
      captions: meta?.captions ?? "on",
      stills: meta?.stills ?? [],
      stillsMadeAt: meta?.stillsMadeAt ?? null,
      rendered: Boolean(m && m.startFrame === beat.startFrame && m.endFrame === beat.endFrame && m.cutHash === derived.cutHash),
      renderedAt: m?.renderedAt ?? null,
    };
  });
  const footageBuilt = (await exists(p.footage)) && video.built?.cut?.hash === derived.cutHash;
  const previewAt = await mtime(p.preview);
  const previewCurrent = Boolean(previewAt) && beats.length > 0 && beats.every((x) => x.rendered) && b.manifest?.cutHash === derived.cutHash;
  return {
    version: await versionOf(slug),
    video: {
      slug: video.slug,
      title: video.title,
      width: video.width,
      height: video.height,
      fps: fpsString(derived.fps),
      framing: video.framing ?? { x: 0.5, y: 0.5, zoom: 1 },
      footage: footageSize(video),
      source: { width: video.source.width, height: video.source.height, duration: video.source.duration, name: path.basename(video.source.file) },
      final: video.built?.final ?? null,
    },
    words: (b.transcript?.words ?? []).map((w) => ({ i: w.i, text: w.text, s: w.vs ?? w.start, e: w.ve ?? w.end })),
    takes: await loadTakes(p.takes, b.transcript?.words.length ?? 0),
    cuts: b.cuts ? { segments: b.cuts.segments, editedByHand: Boolean(b.cuts.editedByHand) } : null,
    cut: { frameSegs: derived.frameSegs, totalFrames: derived.totalFrames, duration: derived.cutDuration, words: derived.cutWords, footageBuilt },
    beats,
    droppedBeats: derived.droppedBeats,
    notes: b.notes.notes ?? [],
    sound: b.manifest?.sound ?? [],
    preview: { exists: Boolean(previewAt), current: previewCurrent, at: previewAt },
    proxyAt: await mtime(p.proxy),
    approvals: Object.fromEntries(STAGES.map((s) => [s, approvalState(video, s, stageHash(s, b))])) as Record<Stage, "approved" | "changed" | "pending">,
  };
}

// ------------------------------------------------------------ markdown summary of a video

const secs = (t: number) => `${t.toFixed(2)}s`;

/** What an agent needs to know about one video, for `Accept: text/markdown`. */
function bundleMarkdown(b: VideoBundle): string {
  const v = b.video;
  const ve = (cmd: string) => `\`node tools/ve.ts ${cmd} ${v.slug}\``;
  const out: string[] = [];
  out.push(`# ${v.title} (${v.slug})`, "");
  out.push(`${v.width}x${v.height} at ${v.fps} fps. Raw footage ${secs(v.source.duration)} (${v.source.name}).`);
  out.push(b.cuts ? `Rough cut: ${b.cut.frameSegs.length} pieces, ${secs(b.cut.duration)}, ${b.cut.totalFrames} frames${b.cuts.editedByHand ? ", trimmed by hand on the page" : ""}.` : `No rough cut yet: run ${ve("roughcut")}.`);
  out.push(`Transcript: ${b.words.length ? `${b.words.length} words (read them with ${ve("words")})` : `none yet: run ${ve("transcribe")}`}.`, "");

  out.push("## Gates", "");
  out.push("| Stage | State |", "|---|---|");
  for (const s of STAGES) out.push(`| ${s} | ${b.approvals[s]} |`);
  out.push("", "approved = the person approved exactly what is there now; changed = approved, then edited; pending = never approved.", "");

  out.push("## What needs doing", "");
  const todo: string[] = [];
  if (b.cuts && !b.cut.footageBuilt) todo.push(`Cut footage is missing or older than the rough cut: run ${ve("cut")}.`);
  const stale = b.beats.filter((x) => !x.rendered).map((x) => x.id);
  if (stale.length) todo.push(`Beats without an up-to-date render: ${stale.join(", ")}. Run ${ve("render")}.`);
  if (b.beats.length && !stale.length && !b.preview.current) todo.push(`Every beat is rendered but the preview is stale: run ${ve("stitch")}.`);
  if (b.droppedBeats.length) todo.push(`Beats with no words left after the cut (left out): ${b.droppedBeats.join(", ")}. Fix storyboard.json.`);
  if (!b.beats.length && b.cuts) todo.push("No storyboard yet: write storyboard.json, then run `sync`.");
  const open = b.notes.filter((n) => n.status === "open");
  if (open.length) todo.push(`${open.length} open note${open.length === 1 ? "" : "s"} (below). Close each with ${"`node tools/ve.ts notes " + v.slug + " done <id> <what changed>`"}.`);
  if (!todo.length) todo.push(v.final ? `Nothing outstanding. Final: ${v.final.file}.` : "Nothing outstanding.");
  for (const t of todo) out.push(`- ${t}`);
  out.push("");

  out.push(`## Open notes (${open.length})`, "");
  if (!open.length) out.push("None.");
  for (const n of open) {
    const when = n.t === null ? "" : n.clock === "source" ? `, raw ${secs(n.t)}` : `, cut ${secs(n.t)}`;
    out.push(`- \`${n.id}\` [${n.tab}${when}${n.beat ? `, beat ${n.beat}` : ""}] ${n.text}`);
  }
  out.push("");

  out.push(`## Beats (${b.beats.length})`, "");
  if (!b.beats.length) out.push("None yet.");
  else {
    out.push("| Beat | Title | Cut time | Words | Captions | Rendered |", "|---|---|---|---|---|---|");
    for (const x of b.beats) out.push(`| ${x.id} | ${x.title.replace(/\|/g, "\\|")} | ${secs(x.start)}–${secs(x.end)} | ${x.firstWord}–${x.lastWord} | ${x.captions} | ${x.rendered ? "yes" : "no"} |`);
  }
  out.push("");
  out.push(`Preview: ${b.preview.exists ? (b.preview.current ? "current" : "stale") : "none yet"}. Sound effects placed: ${b.sound.length}.`);
  if (v.final) out.push(`Final render: ${v.final.file} (${v.final.at}).`);
  return out.join("\n") + "\n";
}

// ------------------------------------------------------------ sound library

const SFX_DIR = path.join(ROOT, "sfx");
const AUDIO_EXT = /\.(mp3|wav|m4a|ogg)$/i;

async function sfxLibrary(): Promise<SfxItem[]> {
  const lib = await readJson<SfxLibraryFile>(path.join(SFX_DIR, "library.json"), { sounds: {} });
  let files: string[] = [];
  try {
    files = (await readdir(SFX_DIR)).filter((f) => AUDIO_EXT.test(f)).sort();
  } catch {}
  return files.map((file) => ({ file, keep: lib.sounds[file]?.keep ?? null, description: lib.sounds[file]?.description ?? "", duration: lib.sounds[file]?.duration ?? null, source: lib.sounds[file]?.source ?? "" }));
}

// ------------------------------------------------------------ saved looks and graphics

interface CollectionMeta {
  name?: string;
  description?: string;
  tags?: unknown;
  preview?: unknown;
  still?: unknown;
  madeFor?: string | null;
}

async function collection(dirName: string, metaName: string): Promise<LibraryItem[]> {
  const dir = path.join(ROOT, dirName);
  let names: string[] = [];
  try {
    names = (await readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  } catch {}
  const out: LibraryItem[] = [];
  for (const name of names) {
    const meta = await readJson<CollectionMeta | null>(path.join(dir, name, metaName), null).catch(() => null);
    if (!meta) continue;
    const media = (file: unknown) => (typeof file === "string" && file ? `/files/${dirName}/${encodeURIComponent(name)}/${file.split("/").map(encodeURIComponent).join("/")}` : null);
    out.push({ id: name, name: meta.name ?? name, description: meta.description ?? "", tags: Array.isArray(meta.tags) ? meta.tags : [], preview: media(meta.preview), still: media(meta.still), madeFor: meta.madeFor ?? null });
  }
  return out;
}

// ------------------------------------------------------------ routes

interface Ctx {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  params: Record<string, string>;
}

interface Route extends RouteDoc {
  handler: (ctx: Ctx) => Promise<unknown>;
}

const curl = (method: string, route: string, body?: unknown) =>
  `curl -s${method === "GET" ? "" : ` -X ${method}`} ${BASE}${route}${body === undefined ? "" : ` -H 'content-type: application/json' -d '${JSON.stringify(body)}'`}`;

function slugParam(params: Record<string, string>): string {
  try {
    return assertSlug(params.slug);
  } catch {
    throw new HttpError(404, `no video called "${params.slug}". GET /api/videos lists the videos.`);
  }
}

async function findNote(slug: string, id: string | undefined): Promise<{ data: NotesFile; note: Note }> {
  const p = paths(slug);
  const data = await readJson<NotesFile>(p.notes, { notes: [] });
  const note = data.notes.find((n) => n.id === id);
  if (!note) throw new HttpError(404, `no note "${id}" on ${slug}. GET /api/videos/${slug} lists its notes.`);
  return { data, note };
}

const ROUTES: Route[] = [
  // ---- describing the server
  {
    method: "GET",
    path: "/api",
    summary: "This route list as JSON.",
    response: "RouteDoc[]: { method, path, summary, body?, response, example? }",
    handler: async ({ res }) => sendJson(res, 200, routeDocs()),
  },
  {
    method: "GET",
    path: "/llms.txt",
    summary: "This server described for agents, in markdown.",
    response: "text/plain (markdown)",
    handler: async ({ res }) => sendText(res, 200, llmsTxt()),
  },

  // ---- videos
  {
    method: "GET",
    path: "/api/videos",
    summary: "Every video in videos/.",
    response: "VideoListItem[]: { slug, title, duration, updatedAt }",
    example: curl("GET", "/api/videos"),
    handler: async ({ res }) => {
      const videos = await listVideos();
      return sendJson(res, 200, videos.map((v): VideoListItem => ({ slug: v.slug, title: v.title, duration: v.source.duration, updatedAt: v.updatedAt ?? v.createdAt })));
    },
  },
  {
    method: "GET",
    path: "/api/videos/:slug",
    summary:
      "Everything about one video: words, cut, beats, notes, sound, approvals. Send `Accept: text/markdown` for a short summary instead (gates, open notes with ids, beats with times, what needs rendering).",
    response:
      "VideoBundle: { version, video: { slug, title, width, height, fps, framing, footage, source, final }, words: { i, text, s, e }[], takes: { id, label, takes: { from, to }[] }[], cuts: { segments, editedByHand } | null, cut: { frameSegs, totalFrames, duration, words, footageBuilt }, beats: BundleBeat[], droppedBeats, notes: Note[], sound, preview: { exists, current, at }, proxyAt, approvals: { cut, storyboard, edit, sound } }, or markdown",
    example: `${curl("GET", "/api/videos/demo")}\ncurl -s -H 'accept: text/markdown' ${BASE}/api/videos/demo`,
    handler: async ({ req, res, params }) => {
      const bundle = await bundleFor(slugParam(params));
      if ((req.headers.accept ?? "").includes("text/markdown")) return sendText(res, 200, bundleMarkdown(bundle), "text/markdown; charset=utf-8");
      return sendJson(res, 200, bundle);
    },
  },
  {
    method: "GET",
    path: "/api/videos/:slug/version",
    summary: "A stamp that changes whenever any of the video's files change. Poll this, then refetch the bundle.",
    response: "{ version: string }",
    handler: async ({ res, params }) => sendJson(res, 200, { version: await versionOf(slugParam(params)) }),
  },
  {
    method: "GET",
    path: "/api/videos/:slug/peaks",
    summary: "Loudness of the raw footage for drawing a waveform.",
    response: "{ hop: seconds per value, floor: -90, db: number[] (dB + 90) }",
    handler: async ({ req, res, params }) => sendFile(req, res, paths(slugParam(params)).peaks),
  },
  {
    method: "PUT",
    path: "/api/videos/:slug/cuts",
    summary: "Replace the kept parts of the raw footage. Segments are sorted, merged, clamped to the footage and rounded to ms; the cut is marked as trimmed by hand.",
    body: "{ segments: { start, end }[] } (source seconds)",
    response: "VideoBundle",
    example: curl("PUT", "/api/videos/demo/cuts", { segments: [{ start: 0, end: 4.8 }, { start: 6.65, end: 12 }] }),
    handler: async ({ req, res, params }) => {
      const slug = slugParam(params);
      const p = paths(slug);
      const body = await readBody(req);
      if (!Array.isArray(body.segments)) throw new HttpError(400, "segments must be a list of { start, end } in source seconds");
      const video = await loadVideo(slug);
      const segments = normalizeSegments(body.segments as Segment[], video.source.duration).map((s) => ({ start: Math.round(s.start * 1000) / 1000, end: Math.round(s.end * 1000) / 1000 }));
      if (!segments.length) throw new HttpError(400, `the cut cannot be empty: keep at least one segment inside 0–${video.source.duration}s`);
      const cuts = (await readJson(p.cuts, null)) ?? { dropped: [], removed: [], params: {} };
      await writeJson(p.cuts, { ...cuts, segments, editedByHand: true, updatedAt: new Date().toISOString() });
      return sendJson(res, 200, await bundleFor(slug));
    },
  },
  {
    method: "PUT",
    path: "/api/videos/:slug/framing",
    summary: "Where the output frame sits in the source. Changes every frame, so it also changes the cut's approval.",
    body: "{ x: 0..1, y: 0..1, zoom: 1..3 }",
    response: "VideoBundle",
    example: curl("PUT", "/api/videos/demo/framing", { x: 0.5, y: 0.4, zoom: 1.1 }),
    handler: async ({ req, res, params }) => {
      const slug = slugParam(params);
      const body = await readBody(req);
      const num = (v: unknown, lo: number, hi: number, name: string) => {
        const n = Number(v);
        if (!Number.isFinite(n) || n < lo || n > hi) throw new HttpError(400, `${name} must be a number between ${lo} and ${hi}`);
        return Math.round(n * 1000) / 1000;
      };
      const video = await loadVideo(slug);
      video.framing = { x: num(body.x, 0, 1, "x"), y: num(body.y, 0, 1, "y"), zoom: num(body.zoom, 1, 3, "zoom") };
      await saveVideo(video);
      return sendJson(res, 200, await bundleFor(slug));
    },
  },

  // ---- notes
  {
    method: "POST",
    path: "/api/videos/:slug/notes",
    summary: "Add a review note. Notes on the cut tab are pinned to raw-footage seconds (clock: source); every other tab to cut seconds (clock: cut).",
    body: '{ tab: "cut" | "storyboard" | "edit" | "sound", text: string (max 4000), t?: seconds | null, beat?: beat id | null }',
    response: "201 Note: { id, tab, clock, t, beat, text, status: \"open\", reply: null, createdAt }",
    example: curl("POST", "/api/videos/demo/notes", { tab: "edit", t: 10.7, beat: "b03", text: "More motion on this card" }),
    handler: async ({ req, res, params }) => {
      const slug = slugParam(params);
      const p = paths(slug);
      const data = await readJson<NotesFile>(p.notes, { notes: [] });
      const body = await readBody(req);
      const text = String(body.text ?? "").trim();
      if (!text) throw new HttpError(400, "a note needs some text: send { text }");
      if (text.length > 4000) throw new HttpError(400, "that note is too long: keep it under 4000 characters");
      if (!isStage(body.tab)) throw new HttpError(400, `unknown tab: tab must be one of ${STAGES.join(", ")}`);
      const t = body.t === null || body.t === undefined ? null : Number(body.t);
      if (t !== null && (!Number.isFinite(t) || t < 0)) throw new HttpError(400, "bad time: t must be seconds (0 or more) or null");
      const note: Note = {
        id: newId("n"),
        tab: body.tab,
        // Notes on the Cut tab are pinned to the raw footage; every other tab is pinned to the cut.
        clock: body.tab === "cut" ? "source" : "cut",
        t: t === null ? null : Math.round(t * 1000) / 1000,
        beat: typeof body.beat === "string" && /^[a-z0-9][a-z0-9-]*$/.test(body.beat) ? body.beat : null,
        text,
        status: "open",
        reply: null,
        createdAt: new Date().toISOString(),
      };
      data.notes.push(note);
      await writeJson(p.notes, data);
      return sendJson(res, 201, note);
    },
  },
  {
    method: "PATCH",
    path: "/api/videos/:slug/notes/:id",
    summary: "Edit a note's text, or mark it done / open again. Claude closes notes with a reply through `ve notes <slug> done <id> <what changed>` instead.",
    body: '{ text?: string, status?: "open" | "done" }',
    response: "Note",
    example: curl("PATCH", "/api/videos/demo/notes/n_abc123", { status: "done" }),
    handler: async ({ req, res, params }) => {
      const slug = slugParam(params);
      const { data, note } = await findNote(slug, params.id);
      const body = await readBody(req);
      if (typeof body.text === "string") {
        if (!body.text.trim()) throw new HttpError(400, "a note needs some text: to remove it, DELETE it instead");
        note.text = body.text.trim().slice(0, 4000);
      }
      if (body.status === "open" || body.status === "done") {
        note.status = body.status;
        if (body.status === "open") note.doneAt = undefined;
      }
      await writeJson(paths(slug).notes, data);
      return sendJson(res, 200, note);
    },
  },
  {
    method: "DELETE",
    path: "/api/videos/:slug/notes/:id",
    summary: "Delete a note.",
    response: "{ ok: true }",
    example: curl("DELETE", "/api/videos/demo/notes/n_abc123"),
    handler: async ({ res, params }) => {
      const slug = slugParam(params);
      const { data, note } = await findNote(slug, params.id);
      data.notes = data.notes.filter((n) => n.id !== note.id);
      await writeJson(paths(slug).notes, data);
      return sendJson(res, 200, { ok: true });
    },
  },

  // ---- approvals
  {
    method: "POST",
    path: "/api/videos/:slug/approve",
    summary:
      "Approve a stage as it is now (stores a fingerprint; a later edit shows as \"changed\"), or withdraw approval with approved: false. Approving does not start any work.",
    body: '{ stage: "cut" | "storyboard" | "edit" | "sound", approved?: boolean }',
    response: "VideoBundle (409 when there is nothing to approve yet)",
    example: curl("POST", "/api/videos/demo/approve", { stage: "cut", approved: true }),
    handler: async ({ req, res, params }) => {
      const slug = slugParam(params);
      const p = paths(slug);
      const body = await readBody(req);
      if (!isStage(body.stage)) throw new HttpError(400, `unknown stage: stage must be one of ${STAGES.join(", ")}`);
      const stage = body.stage;
      const b = await loadBundle(slug);
      const video = b.video;
      video.approvals = video.approvals ?? {};
      if (body.approved === false) delete video.approvals[stage];
      else {
        if (stage === "cut" && !b.cuts) throw new HttpError(409, `there is no rough cut to approve yet: run \`node tools/ve.ts roughcut ${slug}\` first`);
        if (stage === "storyboard" && !b.derived.beats.length) throw new HttpError(409, "there is no storyboard to approve yet: write storyboard.json first");
        if ((stage === "edit" || stage === "sound") && !(await exists(p.preview))) throw new HttpError(409, `there is no edit to approve yet: run \`node tools/ve.ts render ${slug}\` first`);
        video.approvals[stage] = { hash: stageHash(stage, b), at: new Date().toISOString() };
      }
      await saveVideo(video);
      return sendJson(res, 200, await bundleFor(slug));
    },
  },

  // ---- sound library, looks and graphics
  {
    method: "GET",
    path: "/api/sfx",
    summary: "The sound effects in sfx/, with whether each was kept or rejected.",
    response: "SfxItem[]: { file, keep: true | false | null, description, duration, source }",
    example: curl("GET", "/api/sfx"),
    handler: async ({ res }) => sendJson(res, 200, await sfxLibrary()),
  },
  {
    method: "PUT",
    path: "/api/sfx/:file",
    summary: "Keep (true), reject (false) or reset (null) a sound effect.",
    body: "{ keep: true | false | null }",
    response: "{ ok: true }",
    example: curl("PUT", "/api/sfx/whoosh.mp3", { keep: true }),
    handler: async ({ req, res, params }) => {
      const file = params.file ?? "";
      if (!AUDIO_EXT.test(file) || file.includes("/") || !(await exists(path.join(SFX_DIR, file)))) throw new HttpError(404, `no sound called "${file}". GET /api/sfx lists them.`);
      const body = await readBody(req);
      if (!([true, false, null] as unknown[]).includes(body.keep)) throw new HttpError(400, "keep must be true, false or null");
      const libFile = path.join(SFX_DIR, "library.json");
      const lib = await readJson<SfxLibraryFile>(libFile, { sounds: {} });
      lib.sounds[file] = { ...(lib.sounds[file] ?? {}), keep: body.keep as boolean | null } as SfxLibraryFile["sounds"][string];
      await writeJson(libFile, lib);
      return sendJson(res, 200, { ok: true });
    },
  },
  {
    method: "GET",
    path: "/api/library",
    summary: "Saved looks (styles/) and reusable graphics (library/).",
    response: "{ styles: LibraryItem[], graphics: LibraryItem[] }; LibraryItem: { id, name, description, tags, preview, still, madeFor }",
    handler: async ({ res }) => {
      const body: LibraryResponse = { styles: await collection("styles", "style.json"), graphics: await collection("library", "item.json") };
      return sendJson(res, 200, body);
    },
  },

  // ---- media (GET and HEAD, with byte ranges)
  {
    method: "GET",
    path: "/media/:slug/proxy.mp4",
    summary: "The 720p preview copy of the raw footage (source time).",
    response: "video/mp4, Range supported",
    handler: async ({ req, res, params }) => sendFile(req, res, paths(slugParam(params)).proxy),
  },
  {
    method: "GET",
    path: "/media/:slug/preview.mp4",
    summary: "The stitched preview of the edit (cut time).",
    response: "video/mp4, Range supported",
    handler: async ({ req, res, params }) => sendFile(req, res, paths(slugParam(params)).preview),
  },
  {
    method: "GET",
    path: "/media/:slug/stills/:file",
    summary: "A storyboard still (.jpg or .png).",
    response: "image",
    handler: async ({ req, res, params }) => {
      const p = paths(slugParam(params));
      const file = params.file ?? "";
      if (!/^[\w.-]+\.(jpg|png)$/.test(file)) throw new HttpError(404, "file not found");
      return sendFile(req, res, inside(p.stills, file));
    },
  },
  {
    method: "GET",
    path: "/sfx/:file",
    summary: "A sound effect file from sfx/.",
    response: "audio",
    handler: async ({ req, res, params }) => {
      const file = params.file ?? "";
      if (!AUDIO_EXT.test(file)) throw new HttpError(404, "not found");
      return sendFile(req, res, inside(SFX_DIR, file));
    },
  },
  {
    method: "GET",
    path: "/files/:kind/:item/*file",
    summary: "A preview or still from styles/ or library/ (kind is styles or library). These URLs come from GET /api/library.",
    response: "video or image",
    handler: async ({ req, res, params }) => {
      const kind = params.kind;
      if (kind !== "styles" && kind !== "library") throw new HttpError(404, "not found");
      const file = inside(path.join(ROOT, kind), `${params.item}/${params.file}`);
      if (!/\.(mp4|webm|mov|jpg|jpeg|png|webp|gif)$/i.test(file)) throw new HttpError(404, "file not found");
      return sendFile(req, res, file);
    },
  },
  {
    method: "GET",
    path: "/",
    summary: "The editor page: the built web app from editor/web/dist. Any other path that is not a route above falls back to it.",
    response: "text/html",
    handler: async ({ req, res }) => servePage(req, res, []),
  },
];

function routeDocs(): RouteDoc[] {
  return ROUTES.map(({ handler: _handler, ...doc }) => doc);
}

/** Match a route pattern ("/api/videos/:slug", "/files/:kind/*path") against decoded path parts. */
function matchPath(pattern: string, parts: readonly string[]): Record<string, string> | null {
  const segs = pattern.split("/").filter(Boolean);
  const params: Record<string, string> = {};
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i]!;
    if (seg.startsWith("*")) {
      if (parts.length <= i) return null;
      params[seg.slice(1)] = parts.slice(i).join("/");
      return params;
    }
    const part = parts[i];
    if (part === undefined) return null;
    if (seg.startsWith(":")) params[seg.slice(1)] = part;
    else if (seg !== part) return null;
  }
  return parts.length === segs.length ? params : null;
}

function findRoute(method: string, parts: readonly string[], api: boolean): { route: Route; params: Record<string, string> } | null {
  for (const route of ROUTES) {
    if (route.path.startsWith("/api") !== api) continue;
    // Outside the API, HEAD is answered like GET.
    if (route.method !== method && !(!api && method === "HEAD" && route.method === "GET")) continue;
    const params = matchPath(route.path, parts);
    if (params) return { route, params };
  }
  return null;
}

// ------------------------------------------------------------ /llms.txt

function llmsTxt(): string {
  const out: string[] = [];
  out.push("# claude-edit editor server", "");
  out.push("> A local tool for editing talking-head footage into short vertical videos, in stages a person approves: rough cut, storyboard, edit, sound.");
  out.push(`> This server (${BASE}, localhost only) serves the editor page and reads and writes the same files under videos/<slug>/ that the \`ve\` command line uses.`);
  out.push("> The page and this API only record decisions (trims, framing, notes, approvals). They never start work: transcribing, cutting, rendering and every other job is Claude running `ve` commands.", "");

  out.push("## Rules", "");
  out.push("- The page never triggers work. After the person trims, approves or leaves notes, Claude reads the state (GET /api/videos/<slug>, or `node tools/ve.ts status <slug>`) and runs the `ve` commands that follow.");
  out.push("- Approvals are fingerprints of what was approved. Editing a stage afterwards shows it as \"changed\" without anyone un-approving it.");
  out.push("- Three clocks: source seconds (raw footage; cuts and Cut-tab notes), frames, and cut seconds (after removed parts close up; beats and other notes).");
  out.push("- Beats are anchored to transcript word indices (fromWord..toWord), not seconds, so re-trimming never makes the storyboard stale.");
  out.push("- Every write on a video answers with the full VideoBundle, so there is no need to refetch.");
  out.push('- Errors are JSON `{ "error": "..." }` with a message that says what to do next. Writes from another site are refused (403).');
  out.push("- Shapes named below (VideoBundle, Note, ...) are exported from lib/types.ts.", "");

  out.push("## HTTP routes", "");
  for (const r of routeDocs()) {
    out.push(`### ${r.method} ${r.path}`, "", r.summary, "");
    if (r.body) out.push(`- Body: \`${r.body}\``);
    out.push(`- Returns: ${r.response}`);
    if (r.example) out.push("", "```sh", r.example, "```");
    out.push("");
  }

  out.push("## ve commands", "");
  out.push("Run from the repo root as `node tools/ve.ts <command>` (or `npm run ve -- <command>`).", "");
  out.push("| Command | What it does |", "|---|---|");
  for (const c of veCommands()) out.push(`| \`${c.usage.replace(/\|/g, "\\|")}\` | ${c.description} |`);
  out.push("");
  return out.join("\n");
}

// ------------------------------------------------------------ the page

const NOT_BUILT = "The editor page has not been built yet. Run: npm run build (or npm run editor, which builds and then serves).\n";

/** Serve the built web app; unknown paths get index.html so the app can route them. */
async function servePage(req: IncomingMessage, res: ServerResponse, parts: readonly string[]) {
  if (parts.some((p) => p === ".." || p === "." || p.includes("/") || p.includes("\\") || p.includes("\0"))) throw new HttpError(404, "not found");
  const index = path.join(DIST, "index.html");
  if (parts.length) {
    const file = inside(DIST, parts.join("/"));
    const info = await stat(file).catch(() => null);
    if (info?.isFile() && file !== index) {
      // Vite puts content-hashed files under assets/, so they never change once served.
      return sendFile(req, res, file, { cache: parts[0] === "assets" ? "public, max-age=31536000, immutable" : "no-cache" });
    }
    if (parts[0] === "assets") throw new HttpError(404, "file not found");
  }
  if (!(await exists(index))) return sendText(res, parts.length ? 404 : 200, NOT_BUILT);
  return sendFile(req, res, index, { cache: "no-store" });
}

// ------------------------------------------------------------ server

const server = http.createServer(async (req, res) => {
  try {
    // Only answer requests addressed to this machine, so another site cannot reach the server through a look-alike hostname.
    const host = (req.headers.host ?? "").replace(/:\d+$/, "");
    if (!["localhost", "127.0.0.1", "[::1]"].includes(host)) throw new HttpError(403, "this server only answers on localhost");
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    const method = req.method ?? "GET";
    const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);

    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      if (method !== "GET" && req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) throw new HttpError(403, "cross-site request refused");
      if (parts[1] === "videos" && parts.length >= 3) {
        const slug = slugParam({ slug: parts[2]! });
        if (!(await exists(paths(slug).video))) throw new HttpError(404, `no video called "${slug}". GET /api/videos lists the videos.`);
      }
      const found = findRoute(method, parts, true);
      if (!found) throw new HttpError(404, `no route for ${method} ${url.pathname}. GET /api lists every route; /llms.txt explains them.`);
      return await found.route.handler({ req, res, url, params: found.params });
    }

    if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "method not allowed: only GET and HEAD outside /api");
    const found = findRoute(method, parts, false);
    if (found) return await found.route.handler({ req, res, url, params: found.params });
    if (/^\/(media|sfx|files)\//.test(url.pathname)) throw new HttpError(404, "file not found");
    return await servePage(req, res, parts);
  } catch (e) {
    const status = e instanceof HttpError ? e.status : e instanceof URIError ? 400 : 500;
    if (status === 500) console.error(e);
    if (!res.headersSent) sendJson(res, status, { error: (e as Error).message });
    else res.end();
  }
});

server.on("error", (e: NodeJS.ErrnoException) => {
  if (e.code === "EADDRINUSE") console.error(`Port ${PORT} is already in use. The editor may already be running at http://localhost:${PORT} (or set PORT to another number).`);
  else console.error(e);
  process.exit(1);
});

server.listen(PORT, HOST, () => console.log(`Editor is at http://localhost:${PORT}`));
