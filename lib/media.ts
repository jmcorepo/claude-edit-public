// Thin wrappers around ffmpeg, ffprobe and the HyperFrames CLI.

import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import type { MediaInfo } from "./types.ts";
import { nominalFps } from "./timeline.ts";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const HYPERFRAMES = path.join(ROOT, "node_modules", ".bin", "hyperframes");

export interface RunOptions {
  cwd?: string;
  input?: string | Buffer;
  /** Resolve stdout as a Buffer instead of a string. */
  binary?: boolean;
  /** Copy the command's stderr to ours as it runs. */
  echo?: boolean;
  /** Added to this process's environment. */
  env?: Record<string, string>;
}

export interface RunResult<T extends string | Buffer> {
  stdout: T;
  stderr: string;
}

/**
 * Run a command and resolve with its output. Rejects with the tail of stderr
 * on a non-zero exit, so a failed ffmpeg run says why.
 */
export function run(cmd: string, args: readonly string[], opts: RunOptions & { binary: true }): Promise<RunResult<Buffer>>;
export function run(cmd: string, args: readonly string[], opts?: RunOptions & { binary?: false }): Promise<RunResult<string>>;
export function run(cmd: string, args: readonly string[], { cwd, input, binary = false, echo = false, env }: RunOptions = {}): Promise<RunResult<string | Buffer>> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, env: env ? { ...process.env, ...env } : process.env, stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.on("data", (d: Buffer) => {
      err.push(d);
      if (echo) process.stderr.write(d);
    });
    child.on("error", (e) => reject(new Error(`could not start ${cmd}: ${e.message}`)));
    child.on("close", (code) => {
      const stdout = Buffer.concat(out);
      const stderr = Buffer.concat(err).toString();
      if (code !== 0) {
        const tail = stderr.trim().split("\n").slice(-12).join("\n");
        // The output rides along on the error: some tools (hyperframes check) report through stdout and exit non-zero when they find problems.
        reject(Object.assign(new Error(`${cmd} exited with code ${code}\n${tail || stdout.toString().trim().split("\n").slice(-12).join("\n")}`), { code, stdout: stdout.toString(), stderr }));
      } else resolve({ stdout: binary ? stdout : stdout.toString(), stderr });
    });
    if (input) child.stdin.write(input);
    child.stdin.end();
  });
}

export const ffmpeg = (args: readonly string[], opts?: RunOptions & { binary?: false }): Promise<RunResult<string>> =>
  run("ffmpeg", ["-v", "error", "-nostdin", "-y", ...args], opts);

interface FfprobeStream {
  codec_type?: string;
  codec_name: string;
  width: number;
  height: number;
  avg_frame_rate?: string;
  r_frame_rate: string;
  duration?: string;
  pix_fmt?: string;
  color_transfer?: string;
  color_primaries?: string;
  channels?: number;
  disposition?: { attached_pic?: number };
  side_data_list?: { rotation?: unknown }[];
  tags?: { rotate?: string };
}

interface FfprobeOutput {
  streams: FfprobeStream[];
  format: { duration?: string; size?: string };
}

/** Describe a media file: size after rotation, frame rate, length, colour. */
export async function probe(file: string): Promise<MediaInfo> {
  const { stdout } = await run("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file]);
  const info = JSON.parse(stdout) as FfprobeOutput;
  const v = info.streams.find((s) => s.codec_type === "video" && s.disposition?.attached_pic !== 1);
  const a = info.streams.find((s) => s.codec_type === "audio");
  if (!v) throw new Error(`${file} has no video stream`);
  let rotation = 0;
  for (const sd of v.side_data_list ?? []) if (typeof sd.rotation === "number") rotation = sd.rotation;
  if (v.tags?.rotate) rotation = Number(v.tags.rotate);
  const turned = Math.abs(rotation) % 180 === 90;
  const duration = Number(info.format.duration ?? v.duration);
  return {
    width: turned ? v.height : v.width,
    height: turned ? v.width : v.height,
    rotation,
    fps: nominalFps(v.avg_frame_rate, v.r_frame_rate),
    duration,
    videoCodec: v.codec_name,
    pixFmt: v.pix_fmt,
    colorTransfer: v.color_transfer ?? null,
    colorPrimaries: v.color_primaries ?? null,
    hasAudio: Boolean(a),
    audioCodec: a?.codec_name ?? null,
    audioChannels: a?.channels ?? 0,
    sizeBytes: Number(info.format.size ?? 0),
  };
}

/** Count decoded video frames. Slow but exact; used to verify renders. */
export async function countFrames(file: string): Promise<number> {
  const { stdout } = await run("ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", file]);
  return Number(stdout.trim().split(/[,\n]/)[0]);
}

export interface PcmFormat {
  sampleRate?: number;
  channels?: number;
}

/** Decode a file's audio to interleaved 16-bit PCM. */
export async function decodePcm(file: string, { sampleRate = 48000, channels = 2 }: PcmFormat = {}): Promise<Int16Array> {
  const { stdout } = await run(
    "ffmpeg",
    ["-v", "error", "-nostdin", "-i", file, "-vn", "-ac", String(channels), "-ar", String(sampleRate), "-f", "s16le", "-"],
    { binary: true },
  );
  return new Int16Array(stdout.buffer, stdout.byteOffset, Math.floor(stdout.byteLength / 2));
}

/** Write interleaved 16-bit PCM as a WAV file. */
export async function writeWav(file: string, pcm: Int16Array, { sampleRate = 48000, channels = 2 }: PcmFormat = {}): Promise<void> {
  const data = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * 2, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  await writeFile(file, Buffer.concat([header, data]));
}

export interface WavFormat {
  format: number;
  channels: number;
  sampleRate: number;
  bits: number;
}

export interface Wav extends WavFormat {
  pcm: Int16Array;
}

/** Read a 16-bit PCM WAV written by ffmpeg or writeWav. */
export function parseWav(buf: Buffer): Wav {
  if (buf.toString("latin1", 0, 4) !== "RIFF" || buf.toString("latin1", 8, 12) !== "WAVE") throw new Error("not a WAV file");
  let pos = 12;
  let fmt: WavFormat | null = null;
  while (pos + 8 <= buf.length) {
    const id = buf.toString("latin1", pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (id === "fmt ") {
      fmt = { format: buf.readUInt16LE(body), channels: buf.readUInt16LE(body + 2), sampleRate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) };
    } else if (id === "data") {
      if (!fmt || fmt.format !== 1 || fmt.bits !== 16) throw new Error("only 16-bit PCM WAV is supported");
      // ffmpeg writes 0xFFFFFFFF as the size when streaming; take what is there.
      const len = Math.min(size, buf.length - body) & ~1;
      const copy = Buffer.from(buf.subarray(body, body + len));
      return { ...fmt, pcm: new Int16Array(copy.buffer, copy.byteOffset, len / 2) };
    }
    pos = body + size + (size % 2);
  }
  throw new Error("WAV has no data chunk");
}

export interface SpliceOptions {
  channels?: number;
  sampleRate?: number;
  /** Seconds of fade at each join. */
  fade?: number;
}

/**
 * Join slices of interleaved PCM, given as [fromSample, toSample) pairs in
 * frames-of-audio (not array indices). Each join gets a short fade out and in
 * so a cut in the middle of room tone does not click.
 */
export function splicePcm(pcm: Int16Array, ranges: readonly (readonly [number, number])[], { channels = 2, sampleRate = 48000, fade = 0.004 }: SpliceOptions = {}): Int16Array {
  const total = ranges.reduce((n, [a, b]) => n + (b - a), 0);
  const out = new Int16Array(total * channels);
  const fadeLen = Math.round(fade * sampleRate);
  let pos = 0;
  ranges.forEach(([a, b], k) => {
    const len = b - a;
    const available = Math.max(0, Math.min(len, Math.floor(pcm.length / channels) - a));
    out.set(pcm.subarray(a * channels, (a + available) * channels), pos * channels);
    const f = Math.min(fadeLen, Math.floor(len / 2));
    if (k > 0) for (let i = 0; i < f; i++) for (let c = 0; c < channels; c++) out[(pos + i) * channels + c] *= i / f;
    if (k < ranges.length - 1) {
      for (let i = 0; i < f; i++) for (let c = 0; c < channels; c++) out[(pos + len - 1 - i) * channels + c] *= i / f;
    }
    pos += len;
  });
  return out;
}

/** Run the project's pinned HyperFrames CLI. Telemetry is always off. */
export function hyperframes(args: readonly string[], opts: Omit<RunOptions, "binary"> = {}): Promise<RunResult<string>> {
  return run(HYPERFRAMES, args, { ...opts, env: { HYPERFRAMES_NO_TELEMETRY: "1", DO_NOT_TRACK: "1", HYPERFRAMES_SKIP_SKILLS: "1", ...(opts.env ?? {}) } });
}
