// Where each video's files live and how they are read and written.
// The command-line tools and the editor server both go through this module,
// so there is one definition of what a video workspace contains.

import { mkdir, readFile, writeFile, rename, readdir, stat } from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import { ROOT } from "./media.ts";
import { parseFps, snapSegments, cutFrames, wordsInCut, beatBounds, frameToTime, wordKept } from "./timeline.ts";
import type { ApprovalState, Bundle, Cuts, Derived, Fps, FrameSeg, Manifest, NotesFile, Stage, Storyboard, Transcript, Video } from "./types.ts";

// VE_VIDEOS points the tools at another folder; the tests use it to work on a throwaway copy.
export const VIDEOS = process.env.VE_VIDEOS ? path.resolve(process.env.VE_VIDEOS) : path.join(ROOT, "videos");
export const STAGES: readonly Stage[] = ["cut", "storyboard", "edit", "sound"];

export const isStage = (value: unknown): value is Stage => (STAGES as readonly unknown[]).includes(value);

export function assertSlug(slug: unknown): string {
  if (typeof slug !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug)) {
    throw new Error(`"${slug}" is not a valid video name: use lowercase letters, digits and dashes`);
  }
  return slug;
}

/** Paths inside one video's workspace. */
export function paths(slug: string) {
  const dir = path.join(VIDEOS, assertSlug(slug));
  const comp = path.join(dir, "comp");
  return {
    dir,
    video: path.join(dir, "video.json"),
    proxy: path.join(dir, "proxy.mp4"),
    audio: path.join(dir, "audio.wav"),
    peaks: path.join(dir, "peaks.json"),
    transcript: path.join(dir, "transcript.json"),
    cuts: path.join(dir, "cuts.json"),
    storyboard: path.join(dir, "storyboard.json"),
    takes: path.join(dir, "takes.json"),
    notes: path.join(dir, "notes.json"),
    stills: path.join(dir, "stills"),
    beats: path.join(dir, "beats"),
    manifest: path.join(dir, "beats", "manifest.json"),
    preview: path.join(dir, "preview.mp4"),
    comp,
    compIndex: path.join(comp, "index.html"),
    compScenes: path.join(comp, "compositions"),
    compAssets: path.join(comp, "assets"),
    footage: path.join(comp, "assets", "footage.mp4"),
    cutWords: path.join(comp, "assets", "words.json"),
  };
}

export type VideoPaths = ReturnType<typeof paths>;

export async function exists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Read a JSON file. With a fallback, a missing file returns the fallback;
 * without one, it throws. The type parameter is trusted, not checked.
 */
export async function readJson<T = unknown>(file: string, fallback?: T): Promise<T> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT" && fallback !== undefined) return fallback;
    throw e;
  }
  try {
    return JSON.parse(text) as T;
  } catch (e) {
    throw new Error(`${path.relative(ROOT, file)} is not valid JSON: ${(e as Error).message}`);
  }
}

/**
 * Write JSON through a temporary file and a rename, so a reader never sees a
 * half-written file and a crash never leaves one behind.
 */
export async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 1) + "\n");
  await rename(tmp, file);
}

export async function listVideos(): Promise<Video[]> {
  let names: string[];
  try {
    names = await readdir(VIDEOS);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  const out: Video[] = [];
  for (const name of names.sort()) {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) continue;
    const video = await readJson<Video | null>(path.join(VIDEOS, name, "video.json"), null);
    if (video) out.push(video);
  }
  return out;
}

export async function loadVideo(slug: string): Promise<Video> {
  const video = await readJson<Video | null>(paths(slug).video, null);
  if (!video) throw new Error(`no video called "${slug}". Run: node tools/ve.ts list`);
  return video;
}

export const saveVideo = (video: Video): Promise<void> => writeJson(paths(video.slug).video, { ...video, updatedAt: new Date().toISOString() });

/** A short fingerprint of a value, used to tell whether something changed after it was approved or built. */
export function hashOf(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 12);
}

export interface EffectiveCut {
  fps: Fps;
  frameSegs: FrameSeg[];
  totalFrames: number;
  hash: string;
}

/** The size the cut footage is built at: the output frame, unless the video letterboxes another shape inside it. */
export function footageSize(video: Pick<Video, "width" | "height" | "footage">): { width: number; height: number } {
  return video.footage ? { width: video.footage.width, height: video.footage.height } : { width: video.width, height: video.height };
}

/** The cut as the renderer sees it: segments snapped to whole frames. */
export function effectiveCut(video: Video, cuts: Cuts | null | undefined): EffectiveCut {
  const fps = parseFps(video.fps);
  const frameSegs = snapSegments(cuts?.segments ?? [], fps, video.source.duration);
  // Framing, output size and footage shape are part of the fingerprint: changing any of them changes every frame of the cut.
  // The footage shape is only added when set, so videos without one keep the fingerprint (and the approvals) they had.
  const parts: unknown[] = [frameSegs, video.framing ?? null, video.width, video.height];
  if (video.footage) parts.push(video.footage);
  return { fps, frameSegs, totalFrames: cutFrames(frameSegs), hash: hashOf(parts) };
}

/**
 * Everything derived from the cut: surviving words in cut time and the
 * frame-exact beats. Computed fresh on every read so it can never go stale.
 */
export function derive(video: Video, transcript: Transcript | null, cuts: Cuts | null, storyboard: Storyboard | null): Derived {
  const { fps, frameSegs, totalFrames, hash } = effectiveCut(video, cuts);
  const words = transcript?.words ?? [];
  const cutWords = wordsInCut(words, frameSegs, fps);
  const keptSet = new Set(cutWords.map((w) => w.i));
  // Where one kept piece meets the next, in cut frames: beats turn on these when one falls between them.
  const joins: number[] = [];
  for (let k = 0, f = 0; k < frameSegs.length - 1; k++) joins.push((f += frameSegs[k]!.b - frameSegs[k]!.a));
  const { beats, dropped } = beatBounds(storyboard?.beats ?? [], cutWords, totalFrames, fps, joins);
  return {
    fps,
    frameSegs,
    totalFrames,
    cutHash: hash,
    cutDuration: frameToTime(totalFrames, fps),
    cutWords,
    kept: words.map((w) => keptSet.has(w.i)),
    beats,
    droppedBeats: dropped,
  };
}

export { wordKept };

/** Read every file the editor page and the tools need for one video. */
export async function loadBundle(slug: string): Promise<Bundle> {
  const p = paths(slug);
  const video = await loadVideo(slug);
  const [transcript, cuts, storyboard, notes, manifest] = await Promise.all([
    readJson<Transcript | null>(p.transcript, null),
    readJson<Cuts | null>(p.cuts, null),
    readJson<Storyboard | null>(p.storyboard, null),
    readJson<NotesFile>(p.notes, { notes: [] }),
    readJson<Manifest | null>(p.manifest, null),
  ]);
  return { video, transcript, cuts, storyboard, notes, manifest, derived: derive(video, transcript, cuts, storyboard) };
}

/**
 * Where a stage stands.
 *   approved  the person approved exactly what is there now
 *   changed   it was approved, then edited
 *   pending   never approved
 */
export function approvalState(video: Video, stage: Stage, currentHash: string): ApprovalState {
  const a = video.approvals?.[stage];
  if (!a) return "pending";
  return a.hash === currentHash ? "approved" : "changed";
}

/** The fingerprint each stage is approved against. */
export function stageHash(stage: Stage, bundle: Pick<Bundle, "derived" | "storyboard" | "manifest">): string {
  const { derived, storyboard, manifest } = bundle;
  if (stage === "cut") return derived.cutHash;
  if (stage === "storyboard") {
    return hashOf((storyboard?.beats ?? []).map((b) => [b.id, b.fromWord, b.toWord, b.title ?? "", b.visual ?? "", b.stills ?? []]));
  }
  if (stage === "edit") return hashOf((manifest?.beats ?? []).map((b) => [b.id, b.startFrame, b.endFrame, b.renderedAt]));
  if (stage === "sound") return hashOf([(manifest?.beats ?? []).map((b) => [b.id, b.renderedAt]), manifest?.sound ?? []]);
  throw new Error(`unknown stage "${stage}"`);
}

export const newId = (prefix: string): string => `${prefix}_${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
