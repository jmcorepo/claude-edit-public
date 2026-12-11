#!/usr/bin/env node
// ve: the video-edit command line. One command per step of the workflow.
// Run `node tools/ve.ts help` for the list.

import { mkdir, readFile, writeFile, rm, cp, copyFile, readdir, rename } from "node:fs/promises";
import { spawn } from "node:child_process";
import path from "node:path";
import { ROOT, run, ffmpeg, probe, countFrames, decodePcm, writeWav, parseWav, splicePcm, hyperframes } from "../lib/media.ts";
import {
  paths,
  assertSlug,
  exists,
  readJson,
  writeJson,
  listVideos,
  loadVideo,
  saveVideo,
  loadBundle,
  approvalState,
  stageHash,
  footageSize,
  STAGES,
} from "../lib/store.ts";
import type { VideoPaths } from "../lib/store.ts";
import { parseFps, outputFps, fpsString, fpsValue, frameToTime, srcToCut, subtractInterval, addInterval, validateBeats, wordSpan, batchFilters, dropWordlessSlivers, tightenSegments } from "../lib/timeline.ts";
import { loudness, speechThreshold, refineWords, buildSegments, findSilences, parseWordRanges, DEFAULTS as CUT_DEFAULTS } from "../lib/roughcut.ts";
import { groupWords, captionsScene, CAPTION_DEFAULTS } from "../lib/captions.ts";
import { syncComp } from "../lib/comp.ts";
import { VE_HELP } from "../lib/cli-help.ts";
import type {
  BeatBound,
  Bundle,
  CaptionStyle,
  CutWord,
  ManifestBeat,
  Manifest,
  NotesFile,
  Peaks,
  RawWord,
  SfxEntry,
  SfxLibraryFile,
  SoundCue,
  Storyboard,
  Transcript,
  Video,
  Cuts,
  Framing,
} from "../lib/types.ts";

type Flags = Record<string, string | true>;
interface Args {
  pos: string[];
  flags: Flags;
}

const FORMATS: Record<string, [number, number]> = { "9x16": [1080, 1920], "16x9": [1920, 1080], "1x1": [1080, 1080], "4x5": [1080, 1350] };
const SR = 48000;
const rel = (f: string): string => path.relative(ROOT, f);
const log = (...a: unknown[]): void => console.log(...a);
const fmt = (t: number): string => {
  const m = Math.floor(t / 60);
  return `${m}:${(t - m * 60).toFixed(2).padStart(5, "0")}`;
};

function parseArgs(argv: string[]): Args {
  const pos: string[] = [];
  const flags: Flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 0) flags[a.slice(2, eq)] = a.slice(eq + 1);
      else if (i + 1 < argv.length && !argv[i + 1]!.startsWith("--")) flags[a.slice(2)] = argv[++i]!;
      else flags[a.slice(2)] = true;
    } else pos.push(a);
  }
  return { pos, flags };
}

function need(value: string | true | undefined, what: string): string {
  if (value === undefined || value === true || value === "") throw new Error(`missing ${what}. Run: node tools/ve.ts help`);
  return value;
}

interface HfTimeline {
  timeline?: { tracks?: { rows?: { kind: string; id: string; src: string; absStart: number; absEnd: number; volume?: number }[] }[] };
}

interface CheckFinding {
  severity?: string;
  level?: string;
  rule?: string;
  code?: string;
  message?: string;
  file?: string;
  time?: number;
  fix?: string;
}

// ---------------------------------------------------------------- new

async function cmdNew({ pos, flags }: Args): Promise<void> {
  const slug = assertSlug(need(pos[0], "a name for the video"));
  let file = need(pos[1], "the path to the raw footage");
  if (!path.isAbsolute(file)) {
    const inRaw = path.join(ROOT, "raw", file);
    file = (await exists(path.resolve(file))) ? path.resolve(file) : inRaw;
  }
  if (!(await exists(file))) throw new Error(`cannot find footage at ${file}`);
  const p = paths(slug);
  if ((await exists(p.video)) && !flags.force) throw new Error(`a video called "${slug}" already exists. Pick another name or pass --force to start it again.`);

  const format = String(flags.format ?? "9x16");
  if (!FORMATS[format]) throw new Error(`unknown format "${format}". Use one of: ${Object.keys(FORMATS).join(", ")}`);
  const [width, height] = FORMATS[format]!;
  // --footage keeps the shot at another shape inside the frame (a 16:9 shot letterboxed in 9:16).
  let footage: { width: number; height: number } | undefined;
  if (flags.footage !== undefined) {
    const shape = String(flags.footage);
    if (!FORMATS[shape]) throw new Error(`unknown footage shape "${shape}". Use one of: ${Object.keys(FORMATS).join(", ")}`);
    const [fw, fh] = FORMATS[shape]!;
    if (fw * height !== fh * width) footage = { width: fw, height: fh };
  }
  const info = await probe(file);
  if (!info.hasAudio) throw new Error(`${file} has no audio track, so there is nothing to transcribe or cut on`);
  const fps = flags.fps ? parseFps(String(flags.fps)) : outputFps(info.fps);

  await mkdir(p.dir, { recursive: true });
  log(`Reading ${path.basename(file)}: ${info.width}x${info.height}, ${info.fps} fps, ${fmt(info.duration)}`);

  // One clock for everything: audio and picture both start at container time
  // zero, so transcript times, the browser preview and the final cut agree.
  await ffmpeg(["-i", file, "-vn", "-af", "aresample=async=1:first_pts=0", "-ac", "2", "-ar", String(SR), "-c:a", "pcm_s16le", p.audio]);

  log("Making the preview copy for the editor page…");
  const scale = info.width >= info.height ? "scale=-2:720" : "scale=720:-2";
  await ffmpeg([
    "-i", file, "-i", p.audio,
    "-map", "0:v:0", "-map", "1:a:0",
    "-vf", `fps=${fpsString(fps)}:start_time=0,${scale},format=yuv420p`,
    // A keyframe every quarter second: the page skips removed ranges by seeking.
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-g", String(Math.max(2, Math.round(fpsValue(fps) / 4))),
    "-c:a", "aac", "-b:a", "128k", "-shortest", "-movflags", "+faststart", p.proxy,
  ]);

  const mono = await decodePcm(p.audio, { sampleRate: 16000, channels: 1 });
  const db = loudness(mono, 16000, 0.01);
  await writeJson(p.peaks, { hop: 0.01, floor: -90, db: Array.from(db, (v) => Math.round(v + 90)) });

  const hdr = info.colorTransfer !== null && ["smpte2084", "arib-std-b67"].includes(info.colorTransfer);
  const video: Video = {
    slug,
    title: typeof flags.title === "string" ? flags.title : slug,
    createdAt: new Date().toISOString(),
    source: { file, ...info },
    format,
    width,
    height,
    fps: fpsString(fps),
    framing: { x: 0.5, y: 0.5, zoom: 1 },
    ...(footage ? { footage } : {}),
    approvals: {},
    built: {},
  };
  await saveVideo(video);
  await writeJson(p.notes, { notes: [] });
  log(`Created ${rel(p.dir)} (${width}x${height} at ${fpsString(fps)} fps${footage ? `, footage kept at ${footage.width}x${footage.height} inside the frame` : ""}).`);
  if (hdr) log(`Warning: this footage is HDR (${info.colorTransfer}). It will look washed out until it is converted to SDR; tell the person before going further.`);
  else if (/10le|10be|12le/.test(info.pixFmt ?? "") && !info.colorTransfer) log("Note: 10-bit footage with no colour tag. If it looks flat it is log footage and needs a LUT before editing.");
  log(`Next: node tools/ve.ts transcribe ${slug}`);
}

// ---------------------------------------------------------------- transcribe

async function cmdTranscribe({ pos, flags }: Args): Promise<void> {
  const slug = need(pos[0], "the video name");
  const p = paths(slug);
  const video = await loadVideo(slug);
  const tmp = path.join(p.dir, "transcript.raw.json");
  const args = ["run", "--quiet", path.join(ROOT, "tools", "transcribe.py"), p.audio, tmp];
  if (typeof flags.model === "string") args.push("--model", flags.model);
  if (typeof flags.language === "string") args.push("--language", flags.language);
  const vocab = path.join(ROOT, "vocab.txt");
  if (await exists(vocab)) args.push("--vocab", vocab);
  log("Transcribing (the first run downloads the speech model)…");
  await run("uv", args, { echo: true });
  const raw = await readJson<{ model?: string; language?: string; words: RawWord[] }>(tmp);
  const peaks = await readJson<Peaks>(p.peaks);
  const db = Float32Array.from(peaks.db, (v) => v - 90);
  const threshold = speechThreshold(db);
  const words = refineWords(raw.words, db, peaks.hop, threshold);
  await writeJson(p.transcript, { model: raw.model, language: raw.language, duration: video.source.duration, speechThreshold: Math.round(threshold * 10) / 10, words });
  await rm(tmp, { force: true });
  log(`${words.length} words. Read them with: node tools/ve.ts words ${slug}`);
}

// ---------------------------------------------------------------- words

async function cmdWords({ pos, flags }: Args): Promise<void> {
  const slug = need(pos[0], "the video name");
  const b = await loadBundle(slug);
  if (!b.transcript) throw new Error(`no transcript yet. Run: node tools/ve.ts transcribe ${slug}`);
  const { words } = b.transcript;
  const cutByIndex = new Map(b.derived.cutWords.map((w) => [w.i, w]));
  const hasCut = Boolean(b.cuts);
  let from = 0;
  let to = words.length - 1;
  if (typeof flags.beat === "string") {
    const beat = (b.storyboard?.beats ?? []).find((x) => x.id === flags.beat);
    if (!beat) throw new Error(`no beat "${flags.beat}" in the storyboard`);
    from = beat.fromWord;
    to = beat.toWord;
  }
  if (flags.from !== undefined) from = Number(flags.from);
  if (flags.to !== undefined) to = Number(flags.to);
  const beatStart = typeof flags.beat === "string" ? (b.derived.beats.find((x) => x.id === flags.beat)?.start ?? 0) : 0;

  if (flags.json) {
    const out = words.slice(from, to + 1).map((w) => {
      const c = cutByIndex.get(w.i);
      return { i: w.i, text: w.text, src: [wordSpan(w).start, wordSpan(w).end], kept: !hasCut || Boolean(c), cut: c ? [c.start, c.end] : null, beatLocal: c ? [round3(c.start - beatStart), round3(c.end - beatStart)] : null };
    });
    log(JSON.stringify(out, null, 1));
    return;
  }

  log(hasCut ? "Words by number. [brackets] are cut out. Times are in the rough cut." : "Words by number. No rough cut yet, so times are in the raw footage.");
  if (typeof flags.beat === "string") log(`Beat ${flags.beat} starts at ${fmt(beatStart)} in the cut; times below are seconds from the start of the beat.`);
  let line: string[] = [];
  let lineStart: string | null = null;
  const flush = () => {
    if (!line.length) return;
    log(`${String(lineStart ?? "").padStart(8)}  ${line.join(" ")}`);
    line = [];
    lineStart = null;
  };
  for (let k = from; k <= to && k < words.length; k++) {
    const w = words[k]!;
    const c = cutByIndex.get(w.i);
    const kept = !hasCut || c;
    if (lineStart === null) {
      const t = hasCut ? (c ? c.start - beatStart : null) : wordSpan(w).start;
      lineStart = t === null ? "" : typeof flags.beat === "string" ? t.toFixed(2) : fmt(t);
    }
    line.push(kept ? `${w.i}:${w.text}` : `[${w.i}:${w.text}]`);
    const next = words[k + 1];
    const pause = next ? wordSpan(next).start - wordSpan(w).end : 0;
    if (/[.!?]$/.test(w.text) || pause > 0.6 || line.length >= 14) flush();
  }
  flush();
}

// ---------------------------------------------------------------- roughcut / drop / restore

async function cmdRoughcut({ pos, flags }: Args): Promise<void> {
  const slug = need(pos[0], "the video name");
  const p = paths(slug);
  const video = await loadVideo(slug);
  const transcript = await readJson<Transcript | null>(p.transcript, null);
  if (!transcript) throw new Error(`no transcript yet. Run: node tools/ve.ts transcribe ${slug}`);
  const existing = await readJson<Cuts | null>(p.cuts, null);
  if (existing?.editedByHand && !flags.force) {
    throw new Error("the rough cut has been trimmed by hand on the editor page. Rebuilding it would throw those trims away. Use `drop` and `restore` to change it, or pass --force to start again.");
  }
  const dropped = typeof flags.drop === "string" ? parseWordRanges(flags.drop) : new Set<number>(existing?.dropped ?? []);
  const params = {
    maxPause: flags["max-pause"] !== undefined ? Number(flags["max-pause"]) : (existing?.params?.maxPause ?? CUT_DEFAULTS.maxPause),
    removeFillers: flags["keep-fillers"] ? false : (existing?.params?.removeFillers ?? true),
  };
  if (!Number.isFinite(params.maxPause) || params.maxPause <= 0) throw new Error("--max-pause must be a number of seconds, like 0.4");
  const peaks = await readJson<Peaks>(p.peaks);
  const db = Float32Array.from(peaks.db, (v) => v - 90);
  const silences = findSilences(db, peaks.hop, transcript.speechThreshold ?? speechThreshold(db), { minLen: params.maxPause });
  const { segments, removed } = buildSegments(transcript.words, { dropped, duration: video.source.duration, silences, ...params });
  if (!segments.length) throw new Error("the rough cut came out empty: every word was removed");
  await writeJson(p.cuts, { segments, dropped: [...dropped].sort((a, b) => a - b), removed, params, editedByHand: false, updatedAt: new Date().toISOString() });
  const kept = segments.reduce((n, s) => n + (s.end - s.start), 0);
  log(`Rough cut: ${segments.length} pieces, ${fmt(kept)} kept of ${fmt(video.source.duration)} (${removed.length} words removed).`);
  log(`Review it on the editor page, or read it with: node tools/ve.ts words ${slug}`);
}

async function editWords(slug: string, ranges: string, mode: "drop" | "restore"): Promise<void> {
  const p = paths(slug);
  const transcript = await readJson<Transcript | null>(p.transcript, null);
  const cuts = await readJson<Cuts | null>(p.cuts, null);
  if (!transcript || !cuts) throw new Error(`run transcribe and roughcut first`);
  const set = [...parseWordRanges(ranges)].sort((a, b) => a - b);
  const byIndex = new Map(transcript.words.map((w) => [w.i, w]));
  for (const i of set) if (!byIndex.has(i)) throw new Error(`there is no word ${i} (the transcript has ${transcript.words.length} words, numbered from 0)`);
  // Work on runs of consecutive words so the air between them goes too.
  const runs: [number, number][] = [];
  for (const i of set) {
    const last = runs[runs.length - 1];
    if (last && last[1] === i - 1) last[1] = i;
    else runs.push([i, i]);
  }
  let segments = cuts.segments;
  for (const [a, b] of runs) {
    const first = byIndex.get(a)!;
    const last = byIndex.get(b)!;
    if (mode === "drop") segments = subtractInterval(segments, first.vs - 0.01, last.ve + 0.01);
    else segments = addInterval(segments, Math.max(0, first.vs - CUT_DEFAULTS.padIn), last.ve + CUT_DEFAULTS.padOut);
  }
  const dropped = new Set(cuts.dropped ?? []);
  for (const i of set) mode === "drop" ? dropped.add(i) : dropped.delete(i);
  // The padding around dropped words would otherwise flash for a few frames at each join.
  if (mode === "drop") {
    const before = segments.length;
    segments = dropWordlessSlivers(segments, transcript.words.filter((w) => !dropped.has(w.i)));
    if (segments.length < before) log(`Also removed ${before - segments.length} wordless sliver${before - segments.length === 1 ? "" : "s"} left by the dropped words' padding.`);
  }
  await writeJson(p.cuts, { ...cuts, segments, dropped: [...dropped].sort((x, y) => x - y), updatedAt: new Date().toISOString() });
  log(`${mode === "drop" ? "Removed" : "Restored"} ${set.length} word${set.length === 1 ? "" : "s"}. The rough cut now has ${segments.length} pieces.`);
}

// ---------------------------------------------------------------- tighten

async function cmdTighten({ pos, flags }: Args): Promise<void> {
  const slug = need(pos[0], "the video name");
  const p = paths(slug);
  const transcript = await readJson<Transcript | null>(p.transcript, null);
  const cuts = await readJson<Cuts | null>(p.cuts, null);
  if (!transcript || !cuts) throw new Error("run transcribe and roughcut first");
  const lead = flags.lead !== undefined ? Number(flags.lead) : 0.03;
  const tail = flags.tail !== undefined ? Number(flags.tail) : 0.05;
  if (!(lead >= 0 && lead < 1) || !(tail >= 0 && tail < 1)) throw new Error("--lead and --tail are seconds, like 0.03");
  const before = cuts.segments.reduce((n, s) => n + (s.end - s.start), 0);
  const segments = tightenSegments(cuts.segments, transcript.words, { lead, tail });
  const after = segments.reduce((n, s) => n + (s.end - s.start), 0);
  await writeJson(p.cuts, { ...cuts, segments, updatedAt: new Date().toISOString() });
  log(`Tightened ${cuts.segments.length} pieces to ${segments.length}: ${lead}s before the first word, ${tail}s after the last. Removed ${fmt(before - after)} of air.`);
}

// ---------------------------------------------------------------- cut

function cropFilter(video: Video): string {
  const { width: sw, height: sh } = video.source;
  const { width: W, height: H } = footageSize(video);
  const { x = 0.5, y = 0.5, zoom = 1 }: Partial<Framing> = video.framing ?? {};
  const z = Math.max(1, Number(zoom) || 1);
  let cw = Math.min(sw, (sh * W) / H) / z;
  let ch = (cw * H) / W;
  const even = (n: number): number => Math.max(2, Math.floor(n / 2) * 2);
  cw = even(cw);
  ch = even(Math.min(ch, sh));
  const cx = Math.round((sw - cw) * Math.min(1, Math.max(0, x)));
  const cy = Math.round((sh - ch) * Math.min(1, Math.max(0, y)));
  return `crop=${cw}:${ch}:${cx}:${cy},scale=${W}:${H}:flags=lanczos`;
}

async function cmdCut({ pos }: Args): Promise<void> {
  const slug = need(pos[0], "the video name");
  const p = paths(slug);
  const b = await loadBundle(slug);
  const { video, cuts, derived } = b;
  if (!cuts) throw new Error(`no rough cut yet. Run: node tools/ve.ts roughcut ${slug}`);
  const { fps, frameSegs, totalFrames } = derived;
  if (!totalFrames) throw new Error("the rough cut keeps nothing");
  await mkdir(p.compAssets, { recursive: true });
  const work = path.join(p.dir, ".work");
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });

  log(`Cutting ${frameSegs.length} pieces (${fmt(derived.cutDuration)}) from the raw footage…`);
  const gop = Math.max(1, Math.round(fpsValue(fps)));
  // Picture: pick frames by index on the output frame grid, so every piece
  // starts and ends on exactly the frame the timeline maths says it does.
  // Long cuts are done in batches to keep ffmpeg's expression short.
  const BATCH = 40;
  const parts: string[] = [];
  for (let k = 0; k < frameSegs.length; k += BATCH) {
    const batch = frameSegs.slice(k, k + BATCH);
    const { trim, select } = batchFilters(batch);
    const out = path.join(work, `part${String(parts.length).padStart(3, "0")}.mp4`);
    await ffmpeg([
      "-i", video.source.file, "-an",
      "-vf", `fps=${fpsString(fps)}:start_time=0,${trim},${select},setpts=N*${fps.den}/${fps.num}/TB,${cropFilter(video)},format=yuv420p`,
      "-r", fpsString(fps), "-c:v", "libx264", "-preset", "fast", "-crf", "14", "-g", String(gop), "-bf", "2",
      "-movflags", "+faststart", out,
    ]);
    parts.push(out);
  }
  let picture = parts[0]!;
  if (parts.length > 1) {
    const list = path.join(work, "parts.txt");
    await writeFile(list, parts.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n") + "\n");
    picture = path.join(work, "picture.mp4");
    await ffmpeg(["-f", "concat", "-safe", "0", "-i", list, "-c", "copy", picture]);
  }

  // Sound: spliced from the same frame boundaries, to the sample, with a few
  // milliseconds of fade at each join so cuts in room tone do not click.
  const wav = parseWav(await readFile(p.audio));
  if (wav.sampleRate !== SR || wav.channels !== 2) throw new Error("audio.wav is not 48 kHz stereo; run `new` again");
  const toSample = (frame: number): number => Math.round((frame * fps.den * SR) / fps.num);
  const spliced = splicePcm(wav.pcm, frameSegs.map((s) => [toSample(s.a), toSample(s.b)] as const), { channels: 2, sampleRate: SR });
  const cutWav = path.join(work, "cut.wav");
  await writeWav(cutWav, spliced, { sampleRate: SR, channels: 2 });

  const tmpOut = path.join(work, "footage.mp4");
  await ffmpeg(["-i", picture, "-i", cutWav, "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart", tmpOut]);
  const frames = await countFrames(tmpOut);
  if (frames !== totalFrames) throw new Error(`the cut has ${frames} frames but the timeline expects ${totalFrames}. Nothing was replaced; this is a bug in the cut step.`);
  await rename(tmpOut, p.footage);
  await rm(work, { recursive: true, force: true });

  await writeJson(p.cutWords, derived.cutWords);
  video.built = { ...(video.built ?? {}), cut: { hash: derived.cutHash, frames: totalFrames, at: new Date().toISOString() } };
  await saveVideo(video);
  log(`Wrote ${rel(p.footage)}: ${totalFrames} frames, ${fmt(derived.cutDuration)}.`);
  await doSync(slug, { quiet: false });
}

// ---------------------------------------------------------------- sync / captions

async function loadCaptionStyle(p: VideoPaths): Promise<CaptionStyle> {
  const file = path.join(p.dir, "captions.json");
  const saved = await readJson<Partial<CaptionStyle> | null>(file, null);
  if (!saved) await writeJson(file, CAPTION_DEFAULTS);
  return { ...CAPTION_DEFAULTS, ...(saved ?? {}) };
}

async function doSync(slug: string, { quiet = true }: { quiet?: boolean } = {}): Promise<Bundle> {
  const p = paths(slug);
  const b = await loadBundle(slug);
  const { video, storyboard, derived } = b;
  if (!derived.totalFrames) throw new Error("there is no rough cut to build from yet");
  const problems = validateBeats(storyboard?.beats ?? [], b.transcript?.words.length ?? 0);
  if (problems.length) throw new Error(`storyboard.json has problems:\n  ${problems.join("\n  ")}`);
  const style = await loadCaptionStyle(p);
  const ctx = { width: video.width, height: video.height, duration: derived.cutDuration, fps: derived.fps, footage: video.footage };
  const { created } = await syncComp(p, { ...ctx, beats: derived.beats, captionsOn: style.enabled });
  if (style.enabled) {
    const off = new Set((storyboard?.beats ?? []).filter((x) => x.captions === "off").map((x) => x.id));
    const quiet2 = derived.beats.filter((x) => off.has(x.id)).map((x): [number, number] => [x.start, x.end]);
    // Where one kept piece meets the next, in cut seconds: a caption waits for the cut rather than leading into the old shot.
    const joins: number[] = [];
    for (let k = 0, f = 0; k < derived.frameSegs.length - 1; k++) joins.push(frameToTime((f += derived.frameSegs[k]!.b - derived.frameSegs[k]!.a), derived.fps));
    const groups = groupWords(derived.cutWords, { ...style, quiet: quiet2, joins });
    await writeFile(path.join(p.compScenes, "captions.html"), captionsScene(groups, style, ctx));
  }
  await writeJson(p.cutWords, derived.cutWords);
  if (!quiet) {
    log(`Composition is in step with the cut: ${derived.beats.length} beat${derived.beats.length === 1 ? "" : "s"}, captions ${style.enabled ? "on" : "off"}.`);
    if (created.length) log(`Created: ${created.join(", ")}`);
    if (derived.droppedBeats.length) log(`Warning: these beats have no words left after the cut and were left out: ${derived.droppedBeats.join(", ")}`);
  }
  return b;
}

// ---------------------------------------------------------------- stills

async function cmdStills({ pos, flags }: Args): Promise<void> {
  const slug = need(pos[0], "the video name");
  const p = paths(slug);
  const b = await doSync(slug);
  await requireFootage(b, slug);
  const want = typeof flags.beats === "string" ? new Set(flags.beats.split(",").map((s) => s.trim())) : null;
  const beats = b.derived.beats.filter((x) => !want || want.has(x.id));
  if (!beats.length) throw new Error("no beats to capture. Write storyboard.json first.");
  const board = new Map((b.storyboard?.beats ?? []).map((x) => [x.id, x]));
  const shots: { id: string; k: number; time: number }[] = [];
  for (const beat of beats) {
    // Default: one frame mid-beat and one near the end, where graphics have landed.
    const saved = board.get(beat.id)?.stillsAt;
    const at = Array.isArray(saved) && saved.length ? saved : [beat.duration * 0.45, beat.duration * 0.9];
    at.forEach((local, k) => shots.push({ id: beat.id, k, time: round3(Math.min(beat.end - 0.02, beat.start + Math.max(0, Number(local)))) }));
  }
  const out = path.join(p.dir, ".stills");
  await rm(out, { recursive: true, force: true });
  log(`Capturing ${shots.length} stills…`);
  const { stdout } = await hyperframes(["snapshot", p.comp, "--at", shots.map((s) => s.time).join(","), "--no-end", "-o", out, "--json"]);
  const result = JSON.parse(stdout.slice(stdout.indexOf("{"))) as { ok?: boolean; frames: { path: string }[] };
  if (!result.ok || result.frames.length !== shots.length) throw new Error(`still capture failed: expected ${shots.length} frames, got ${result.frames?.length ?? 0}`);
  await mkdir(p.stills, { recursive: true });
  const perBeat = new Map<string, string[]>();
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i]!;
    const name = `${s.id}-${s.k + 1}.jpg`;
    await ffmpeg(["-i", result.frames[i]!.path, "-vf", "scale=720:-2:flags=lanczos", "-q:v", "3", path.join(p.stills, name)]);
    if (!perBeat.has(s.id)) perBeat.set(s.id, []);
    perBeat.get(s.id)!.push(`stills/${name}`);
  }
  await rm(out, { recursive: true, force: true });
  const storyboard = await readJson<Storyboard>(p.storyboard);
  const stamp = new Date().toISOString();
  for (const beat of storyboard.beats) if (perBeat.has(beat.id)) Object.assign(beat, { stills: perBeat.get(beat.id), stillsAt: beat.stillsAt, stillsMadeAt: stamp });
  await writeJson(p.storyboard, storyboard);
  log(`Stills are in ${rel(p.stills)} and on the Storyboard tab.`);
}

// ---------------------------------------------------------------- render / stitch

async function requireFootage(b: Bundle, slug: string): Promise<void> {
  const p = paths(slug);
  if (!(await exists(p.footage)) || b.video.built?.cut?.hash !== b.derived.cutHash) {
    throw new Error(`the cut footage is missing or older than the rough cut. Run: node tools/ve.ts cut ${slug}`);
  }
}

const QUALITIES = ["draft", "looks", "delivery"];

async function cmdRender({ pos, flags }: Args): Promise<void> {
  const slug = need(pos[0], "the video name");
  const p = paths(slug);
  const b = await doSync(slug);
  await requireFootage(b, slug);
  const { derived } = b;
  if (!derived.beats.length) throw new Error("no beats. Write storyboard.json first.");
  const quality = typeof flags.quality === "string" ? flags.quality : "looks";
  if (!QUALITIES.includes(quality)) throw new Error(`--quality must be one of: ${QUALITIES.join(", ")}`);

  const old = new Map(((await readJson<Manifest | null>(p.manifest, null))?.beats ?? []).map((x) => [x.id, x]));
  const fresh = async (beat: BeatBound): Promise<boolean> => {
    const o = old.get(beat.id);
    return Boolean(o && o.startFrame === beat.startFrame && o.endFrame === beat.endFrame && o.cutHash === derived.cutHash && (await exists(path.join(p.beats, o.file))));
  };
  let targets: BeatBound[];
  if (flags.all) targets = derived.beats;
  else if (typeof flags.beats === "string") {
    const want = flags.beats.split(",").map((s) => s.trim()).filter(Boolean);
    for (const id of want) if (!derived.beats.some((x) => x.id === id)) throw new Error(`no beat "${id}". Beats: ${derived.beats.map((x) => x.id).join(", ")}`);
    targets = derived.beats.filter((x) => want.includes(x.id));
    // A beat that was never rendered, or whose timing moved, has to be rendered too or the stitch would be wrong.
    for (const beat of derived.beats) if (!targets.includes(beat) && !(await fresh(beat))) targets.push(beat);
  } else {
    targets = [];
    for (const beat of derived.beats) if (!(await fresh(beat))) targets.push(beat);
    if (!targets.length) log("Every beat already has a render for this cut. Name the ones you changed with --beats, or pass --all.");
  }

  await mkdir(p.beats, { recursive: true });
  const entries = new Map<string, ManifestBeat>();
  for (const beat of derived.beats) if (old.has(beat.id) && !targets.includes(beat)) entries.set(beat.id, old.get(beat.id)!);
  for (const beat of targets) {
    const file = `${beat.id}.mp4`;
    const tmp = path.join(p.beats, `.${beat.id}.tmp.mp4`);
    const t0 = Date.now();
    await hyperframes(["render", p.comp, "--start", String(beat.start), "--end", String(beat.end), "--quality", quality, "--output", tmp, "--quiet"]);
    const frames = await countFrames(tmp);
    const expected = beat.endFrame - beat.startFrame;
    if (frames !== expected) {
      await rm(tmp, { force: true });
      throw new Error(`beat ${beat.id} rendered ${frames} frames, expected ${expected}. Its clip was not replaced.`);
    }
    await rename(tmp, path.join(p.beats, file));
    entries.set(beat.id, { id: beat.id, file, startFrame: beat.startFrame, endFrame: beat.endFrame, start: beat.start, end: beat.end, quality, cutHash: derived.cutHash, renderedAt: new Date().toISOString() });
    log(`  ${beat.id}  ${fmt(beat.start)}–${fmt(beat.end)}  rendered in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  }

  const sound = await listSound(p);
  await writeJson(p.manifest, {
    fps: fpsString(derived.fps),
    totalFrames: derived.totalFrames,
    cutHash: derived.cutHash,
    beats: derived.beats.map((x) => entries.get(x.id)).filter(Boolean),
    sound,
    updatedAt: new Date().toISOString(),
  });
  if (!flags["no-stitch"]) await cmdStitch({ pos: [slug], flags: {} });
}

/** Sound effects placed in the composition: every audio clip except the footage. */
async function listSound(p: VideoPaths): Promise<SoundCue[]> {
  try {
    const { stdout } = await hyperframes(["timeline", p.comp, "--json"]);
    const data = JSON.parse(stdout.slice(stdout.indexOf("{"))) as HfTimeline;
    const rows = (data.timeline?.tracks ?? []).flatMap((t) => t.rows ?? []);
    return rows
      .filter((r) => r.kind === "audio")
      .map((r) => ({ id: r.id, src: r.src, start: round3(r.absStart), end: round3(r.absEnd), volume: r.volume }))
      .sort((x, y) => x.start - y.start);
  } catch (e) {
    console.error(`could not read the sound effects list: ${(e as Error).message.split("\n")[0]}`);
    return [];
  }
}

async function cmdStitch({ pos }: Pick<Args, "pos"> & Partial<Args>): Promise<void> {
  const slug = need(pos[0], "the video name");
  const p = paths(slug);
  const b = await loadBundle(slug);
  const { derived, manifest } = b;
  const byId = new Map((manifest?.beats ?? []).map((x) => [x.id, x]));
  const missing = derived.beats.filter((x) => {
    const m = byId.get(x.id);
    return !m || m.startFrame !== x.startFrame || m.endFrame !== x.endFrame || m.cutHash !== derived.cutHash;
  });
  if (missing.length) throw new Error(`these beats have no up-to-date render: ${missing.map((x) => x.id).join(", ")}. Run: node tools/ve.ts render ${slug}`);
  const work = path.join(p.dir, ".work");
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  const files = derived.beats.map((x) => path.join(p.beats, byId.get(x.id)!.file));

  const list = path.join(work, "beats.txt");
  await writeFile(list, files.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n") + "\n");
  const picture = path.join(work, "picture.mp4");
  await ffmpeg(["-f", "concat", "-safe", "0", "-i", list, "-map", "0:v:0", "-c", "copy", picture]);

  // Each clip's sound is decoded and laid at its exact sample position, then
  // encoded once. Joining the encoded audio directly would add a few
  // milliseconds of drift at every beat.
  const { fps } = derived;
  const toSample = (frame: number): number => Math.round((frame * fps.den * SR) / fps.num);
  const mix = new Int16Array(toSample(derived.totalFrames) * 2);
  for (let k = 0; k < derived.beats.length; k++) {
    const beat = derived.beats[k]!;
    const pcm = await decodePcm(files[k]!, { sampleRate: SR, channels: 2 });
    const at = toSample(beat.startFrame) * 2;
    const len = (toSample(beat.endFrame) - toSample(beat.startFrame)) * 2;
    mix.set(pcm.subarray(0, Math.min(len, pcm.length)), at);
  }
  const wav = path.join(work, "mix.wav");
  await writeWav(wav, mix, { sampleRate: SR, channels: 2 });
  const tmp = path.join(work, "preview.mp4");
  await ffmpeg(["-i", picture, "-i", wav, "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart", tmp]);
  const frames = await countFrames(tmp);
  if (frames !== derived.totalFrames) throw new Error(`the stitched preview has ${frames} frames, expected ${derived.totalFrames}. The old preview was kept.`);
  await rename(tmp, p.preview);
  await rm(work, { recursive: true, force: true });
  log(`Stitched ${derived.beats.length} beats into ${rel(p.preview)} (${fmt(derived.cutDuration)}).`);
}

// ---------------------------------------------------------------- final

async function cmdFinal({ pos, flags }: Args): Promise<void> {
  const slug = need(pos[0], "the video name");
  const p = paths(slug);
  const b = await doSync(slug);
  await requireFootage(b, slug);
  const { video, derived } = b;
  const states = Object.fromEntries(STAGES.map((s) => [s, approvalState(video, s, stageHash(s, b))]));
  const open = (b.notes.notes ?? []).filter((n) => n.status === "open");
  const blockers: string[] = [];
  for (const s of ["cut", "storyboard", "edit"] as const) if (states[s] !== "approved") blockers.push(`${s} is ${states[s]}`);
  if (open.length) blockers.push(`${open.length} note${open.length === 1 ? " is" : "s are"} still open`);
  if (blockers.length && !flags.force) throw new Error(`not ready for the final render: ${blockers.join("; ")}. Finish the review on the editor page, or pass --force.`);

  const work = path.join(p.dir, ".work");
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  const master = path.join(work, "master.mp4");
  log(`Rendering the whole video at delivery quality (${fmt(derived.cutDuration)})…`);
  const t0 = Date.now();
  const args = ["render", p.comp, "--quality", "delivery", "--output", master, "--quiet", "--strict"];
  if (flags.gpu) args.push("--gpu");
  if (flags.crf !== undefined) {
    // Lower is cleaner and bigger. Social apps re-encode everything, so a cleaner master survives that one pass better.
    const crf = Number(flags.crf);
    if (!Number.isInteger(crf) || crf < 0 || crf > 30) throw new Error("--crf is a whole number from 0 (lossless) to 30, like 10");
    args.push("--crf", String(crf));
  }
  await hyperframes(args);
  const frames = await countFrames(master);
  if (frames !== derived.totalFrames) throw new Error(`the final render has ${frames} frames, expected ${derived.totalFrames}`);
  log(`  picture done in ${((Date.now() - t0) / 1000).toFixed(0)}s. Setting loudness…`);

  // Two-pass loudness: measure, then apply one fixed gain. Social apps play at
  // about -14 LUFS; one fixed gain avoids the pumping a live limiter adds.
  const target = { I: -14, TP: -1.5, LRA: 11 };
  const measure = await run("ffmpeg", ["-hide_banner", "-nostdin", "-i", master, "-vn", "-af", `loudnorm=I=${target.I}:TP=${target.TP}:LRA=${target.LRA}:print_format=json`, "-f", "null", "-"]);
  const m = JSON.parse(measure.stderr.slice(measure.stderr.lastIndexOf("{"), measure.stderr.lastIndexOf("}") + 1)) as Record<string, string>;
  const outDir = path.join(ROOT, "final");
  await mkdir(outDir, { recursive: true });
  const name = typeof flags.name === "string" ? flags.name.replace(/[^\w.-]+/g, "-") : slug;
  const out = path.join(outDir, `${name}.mp4`);
  const tmp = path.join(work, "final.mp4");
  const measured = Number.isFinite(Number(m.input_i)) && Number(m.input_i) > -70;
  const af = measured
    ? `loudnorm=I=${target.I}:TP=${target.TP}:LRA=${target.LRA}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true,aresample=${SR}`
    : `aresample=${SR}`;
  // -t holds the sound to the picture's length: the loudness filter otherwise leaves a short tail.
  await ffmpeg(["-i", master, "-map", "0:v:0", "-map", "0:a:0", "-c:v", "copy", "-af", af, "-c:a", "aac", "-b:a", "256k", "-t", derived.cutDuration.toFixed(6), "-movflags", "+faststart", tmp]);
  if ((await countFrames(tmp)) !== derived.totalFrames) throw new Error("the final file lost frames while the sound was set; nothing was written to final/");
  await rename(tmp, out);
  await rm(work, { recursive: true, force: true });
  const info = await probe(out);
  video.built = { ...(video.built ?? {}), final: { file: rel(out), at: new Date().toISOString(), loudness: measured ? Number(m.input_i) : null } };
  await saveVideo(video);
  log(`Final: ${rel(out)}  ${info.width}x${info.height}, ${fmt(info.duration)}, ${(info.sizeBytes / 1e6).toFixed(1)} MB${measured ? `, loudness ${m.input_i} → ${target.I} LUFS` : ""}`);
}

// ---------------------------------------------------------------- notes / status / list

async function cmdNotes({ pos, flags }: Args): Promise<void> {
  const slug = need(pos[0], "the video name");
  const p = paths(slug);
  const b = await loadBundle(slug);
  if (pos[1] === "done") {
    const id = need(pos[2], "the note id");
    const reply = need(pos.slice(3).join(" ") || undefined, "a line saying what changed");
    const data = await readJson<NotesFile>(p.notes, { notes: [] });
    const note = data.notes.find((n) => n.id === id);
    if (!note) throw new Error(`no note with id ${id}`);
    Object.assign(note, { status: "done", reply, doneAt: new Date().toISOString() });
    await writeJson(p.notes, data);
    log(`Marked ${id} done.`);
    return;
  }
  const list = (b.notes.notes ?? []).filter((n) => flags.all || n.status === "open");
  if (flags.json) return log(JSON.stringify(list, null, 1));
  if (!list.length) return log(flags.all ? "No notes." : "No open notes.");
  for (const n of list) {
    const where = n.beat ? `beat ${n.beat}` : n.tab;
    const beat = n.beat ? b.derived.beats.find((x) => x.id === n.beat) : null;
    const t = n.t;
    const local = beat && t !== null && Number.isFinite(t) ? `, ${(t - beat.start).toFixed(2)}s into the beat` : "";
    // Cut-tab notes are pinned to the raw footage, so say where that lands in the cut as well.
    let when = "";
    if (t !== null && Number.isFinite(t)) {
      if (n.clock === "source") {
        const inCut = srcToCut(t, b.derived.frameSegs, b.derived.fps);
        const word = (b.transcript?.words ?? []).find((w) => wordSpan(w).end >= t);
        when = ` raw ${fmt(t)}, ${inCut === null ? "in a removed part" : `${fmt(inCut)} in the cut`}${word ? `, near word ${word.i} "${word.text}"` : ""}`;
      } else when = ` ${fmt(t)}`;
    }
    log(`${n.status === "open" ? "•" : "✓"} ${n.id}  [${n.tab}${when}${n.beat ? ` · ${where}${local}` : ""}]  ${n.text}${n.reply ? `\n      → ${n.reply}` : ""}`);
  }
}

async function cmdStatus({ pos }: Args): Promise<void> {
  const slug = need(pos[0], "the video name");
  const p = paths(slug);
  const b = await loadBundle(slug);
  const { video, derived } = b;
  log(`${video.title} (${slug})  ${video.width}x${video.height} at ${video.fps} fps`);
  log(`  raw footage   ${fmt(video.source.duration)}  ${video.source.file}`);
  log(`  transcript    ${b.transcript ? `${b.transcript.words.length} words` : "not yet"}`);
  log(`  rough cut     ${b.cuts ? `${derived.frameSegs.length} pieces, ${fmt(derived.cutDuration)}${b.cuts.editedByHand ? " (trimmed by hand)" : ""}` : "not yet"}`);
  const footageOk = (await exists(p.footage)) && video.built?.cut?.hash === derived.cutHash;
  log(`  cut footage   ${footageOk ? "built" : b.cuts ? "out of date: run `cut`" : "not yet"}`);
  log(`  storyboard    ${b.storyboard?.beats?.length ? `${b.storyboard.beats.length} beats` : "not yet"}`);
  const rendered = new Map((b.manifest?.beats ?? []).map((x) => [x.id, x]));
  const stale = derived.beats.filter((x) => {
    const m = rendered.get(x.id);
    return !m || m.startFrame !== x.startFrame || m.endFrame !== x.endFrame || m.cutHash !== derived.cutHash;
  });
  if (derived.beats.length) log(`  beat renders  ${derived.beats.length - stale.length}/${derived.beats.length} up to date${stale.length ? ` (need render: ${stale.map((x) => x.id).join(", ")})` : ""}`);
  for (const s of STAGES) log(`  approval      ${s.padEnd(11)} ${approvalState(video, s, stageHash(s, b))}`);
  const open = (b.notes.notes ?? []).filter((n) => n.status === "open").length;
  log(`  open notes    ${open}`);
  if (video.built?.final) log(`  final         ${video.built.final.file}`);
}

async function cmdList(): Promise<void> {
  const videos = await listVideos();
  if (!videos.length) return log("No videos yet. Start one with: node tools/ve.ts new <name> <footage>");
  for (const v of videos) log(`${v.slug.padEnd(28)} ${fmt(v.source.duration).padStart(8)}  ${v.title}`);
}

// ---------------------------------------------------------------- copy

/** Duplicate a video under a new name, for a recolour or an alternate hook. Renders and approvals start fresh. */
async function cmdCopy({ pos, flags }: Args): Promise<void> {
  const from = need(pos[0], "the video to copy");
  const to = assertSlug(need(pos[1], "a name for the copy"));
  const a = paths(from);
  const b = paths(to);
  const video = await loadVideo(from);
  if (await exists(b.dir)) throw new Error(`"${to}" already exists`);
  await cp(a.dir, b.dir, {
    recursive: true,
    filter: (src: string) => {
      const r = path.relative(a.dir, src);
      return !(r === "beats" || r.startsWith(`beats${path.sep}`) || r === "preview.mp4" || r.startsWith(".work") || r.startsWith(".stills") || r.includes(`${path.sep}.hyperframes`));
    },
  });
  await writeJson(b.video, { ...video, slug: to, title: typeof flags.title === "string" ? flags.title : `${video.title} (${to})`, approvals: {}, built: { cut: video.built?.cut }, createdAt: new Date().toISOString() });
  await writeJson(b.notes, { notes: [] });
  log(`Copied ${from} to ${to}. Its cut footage and scenes came with it; render it with: node tools/ve.ts render ${to} --all`);
}

// ---------------------------------------------------------------- check / hf / sfx

async function cmdCheck({ pos }: Args): Promise<void> {
  const slug = need(pos[0], "the video name");
  const p = paths(slug);
  const b = await doSync(slug);
  let stdout: string;
  try {
    // Instagram is the main destination, so text is held to the Reels safe area unless the video says otherwise.
    const zone = (await loadVideo(slug)).safeZone ?? (b.video.width < b.video.height ? "reels" : "standard");
    ({ stdout } = await hyperframes(["check", p.comp, "--json", "--safe-zone", zone]));
  } catch (e) {
    // It exits non-zero when it finds errors, with the report still on stdout.
    stdout = String((e as { stdout?: unknown }).stdout ?? "");
    if (stdout.indexOf("{") < 0) console.error((e as Error).message);
  }
  const start = stdout.indexOf("{");
  if (start < 0) throw new Error("the check did not return a report");
  const report = JSON.parse(stdout.slice(start)) as Record<string, { findings?: CheckFinding[] } | undefined>;
  let errors = 0;
  let warnings = 0;
  for (const part of ["lint", "runtime", "layout"]) {
    for (const f of report[part]?.findings ?? []) {
      const sev = f.severity ?? f.level ?? "warning";
      sev === "error" ? errors++ : warnings++;
      log(`${sev.toUpperCase().padEnd(7)} ${part}  ${f.rule ?? f.code ?? ""}  ${f.message ?? ""}${f.file ? `  (${f.file}${f.time !== undefined ? ` @ ${f.time}s` : ""})` : ""}${f.fix ? `\n        Fix: ${f.fix}` : ""}`);
    }
  }
  log(errors || warnings ? `${errors} error${errors === 1 ? "" : "s"}, ${warnings} warning${warnings === 1 ? "" : "s"}.` : "Check passed with no findings.");
  if (errors) process.exitCode = 1;
}

async function cmdHf({ pos, rest }: Args & { rest: string[] }): Promise<void> {
  const slug = need(pos[0], "the video name");
  const p = paths(slug);
  const child = spawn(path.join(ROOT, "node_modules", ".bin", "hyperframes"), rest, {
    cwd: p.comp,
    stdio: "inherit",
    env: { ...process.env, HYPERFRAMES_NO_TELEMETRY: "1", DO_NOT_TRACK: "1", HYPERFRAMES_SKIP_SKILLS: "1" },
  });
  await new Promise<void>((resolve) => child.on("close", (code) => ((process.exitCode = code ?? 1), resolve())));
}

async function cmdSfxInit(): Promise<void> {
  const src = path.join(ROOT, "node_modules", "hyperframes", "dist", "skills", "media-use", "audio", "assets", "sfx");
  const dest = path.join(ROOT, "sfx");
  await mkdir(dest, { recursive: true });
  const manifest = await readJson<Record<string, Partial<SfxEntry> & { file?: string }>>(path.join(src, "manifest.json"), {});
  const library = await readJson<SfxLibraryFile>(path.join(dest, "library.json"), { sounds: {} });
  let added = 0;
  for (const name of (await readdir(src)).filter((f) => /\.(mp3|wav|m4a|ogg)$/i.test(f)).sort()) {
    if (!(await exists(path.join(dest, name)))) {
      await copyFile(path.join(src, name), path.join(dest, name));
      added++;
    }
    const key = name.replace(/\.[^.]+$/, "");
    const meta = manifest[key] ?? Object.values(manifest).find((m) => m?.file === name) ?? {};
    library.sounds[name] ??= { keep: null, description: meta.description ?? "", duration: meta.duration ?? null, source: "HyperFrames bundled library" };
  }
  await writeJson(path.join(dest, "library.json"), library);
  log(`Sound library: ${Object.keys(library.sounds).length} sounds in sfx/ (${added} new). Approve or reject them on the Sound tab.`);
}

// ---------------------------------------------------------------- main

const HELP = VE_HELP;

const round3 = (x: number): number => Math.round(x * 1000) / 1000;

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const dash = argv.indexOf("--");
  const rest = dash >= 0 ? argv.slice(dash + 1) : [];
  const args = parseArgs(dash >= 0 ? argv.slice(1, dash) : argv.slice(1));
  const table: Record<string, (a: Args) => Promise<unknown>> = {
    new: cmdNew,
    transcribe: cmdTranscribe,
    words: cmdWords,
    roughcut: cmdRoughcut,
    drop: ({ pos }) => editWords(need(pos[0], "the video name"), need(pos[1], "word numbers, like 12-18"), "drop"),
    restore: ({ pos }) => editWords(need(pos[0], "the video name"), need(pos[1], "word numbers, like 12-18"), "restore"),
    tighten: cmdTighten,
    cut: cmdCut,
    sync: ({ pos }) => doSync(need(pos[0], "the video name"), { quiet: false }),
    captions: ({ pos }) => doSync(need(pos[0], "the video name"), { quiet: false }),
    stills: cmdStills,
    check: cmdCheck,
    render: cmdRender,
    stitch: cmdStitch,
    final: cmdFinal,
    notes: cmdNotes,
    status: cmdStatus,
    list: cmdList,
    copy: cmdCopy,
    hf: (a) => cmdHf({ ...a, rest }),
    "sfx-init": cmdSfxInit,
  };
  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") return log(HELP);
  if (!table[cmd]) throw new Error(`unknown command "${cmd}".\n\n${HELP}`);
  await table[cmd]!(args);
}

main().catch((e: unknown) => {
  console.error(`Error: ${(e as Error).message}`);
  process.exit(1);
});
