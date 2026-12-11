// The automatic rough cut: which parts of the raw footage to keep.
//
// Whisper's word times are good to about a tenth of a second and lean early
// after a pause (the first word of a sentence "owns" the silence before it).
// Cutting on those times alone clips words, so every decision here is made on
// the loudness of the audio itself and the transcript only says which sounds
// are words we want.

import type { RawWord, Segment } from "./types.ts";

/** Filler sounds removed by default. Matched against the bare word. */
export const FILLERS: readonly string[] = ["um", "umm", "uh", "uhh", "uhm", "er", "erm", "ah", "ahh", "hmm", "mm", "mhm"];

export interface CutParams {
  /** Pauses longer than this are shortened. */
  maxPause: number;
  /** Air left before the first word of a kept run. */
  padIn: number;
  /** Air left after the last word of a kept run. */
  padOut: number;
  /** A little more after a sentence ends. */
  sentencePadOut: number;
  removeFillers: boolean;
  fillers: readonly string[];
}

export const DEFAULTS: CutParams = {
  maxPause: 0.4, // pauses longer than this are shortened
  padIn: 0.07, // air left before the first word of a kept run
  padOut: 0.13, // air left after the last word of a kept run
  sentencePadOut: 0.2, // a little more after a sentence ends
  removeFillers: true,
  fillers: FILLERS,
};

/** A word with its voiced bounds, as refineWords leaves it. */
export interface VoicedWord {
  i: number;
  text: string;
  vs: number;
  ve: number;
}

/** RMS loudness in dB for each `hop` seconds of 16-bit mono PCM. */
export function loudness(pcm: Int16Array, sampleRate: number, hop = 0.01): Float32Array {
  const size = Math.max(1, Math.round(sampleRate * hop));
  const frames = Math.floor(pcm.length / size);
  const db = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    const base = f * size;
    for (let i = 0; i < size; i++) {
      const v = pcm[base + i]! / 32768;
      sum += v * v;
    }
    db[f] = Math.max(-90, 10 * Math.log10(sum / size + 1e-12));
  }
  return db;
}

/**
 * The loudness above which a frame counts as speech: a third of the way from
 * the room's noise floor up to loud speech. Works for a silent studio and for
 * a room with a fan running, where a fixed threshold would not.
 */
export function speechThreshold(db: Float32Array): number {
  if (!db.length) return -50;
  const sorted = Float32Array.from(db).sort();
  const floor = Math.max(-80, sorted[Math.floor(sorted.length * 0.1)]!);
  const loud = sorted[Math.floor(sorted.length * 0.95)]!;
  return Math.min(floor + 0.35 * (loud - floor), loud - 12);
}

/** A gap this long inside a word's time window means the sound before it is not part of the word. */
const WORD_GAP = 0.15;

/**
 * Tighten each word's start and end to where its sound actually is.
 * Adds `vs` and `ve` (voiced start/end, seconds) to a copy of every word.
 */
export function refineWords<W extends RawWord>(words: readonly W[], db: Float32Array, hop: number, threshold: number = speechThreshold(db)): (W & { vs: number; ve: number })[] {
  type Working = W & { vs: number; ve: number; heard?: boolean };
  const duration = db.length * hop;
  const at = (t: number) => Math.min(db.length, Math.max(0, Math.round(t / hop)));
  const loud = (f: number) => f >= 0 && f < db.length && db[f]! >= threshold;

  // Pass 1. Whisper's word ends are dependable; its starts swallow any pause
  // that came before. So find where the sound ends, then walk back through it
  // until a real gap: that last cluster of sound is the word.
  const out: Working[] = words.map((w, k) => {
    const prev = words[k - 1];
    const lo = at(Math.max(0, w.start - 0.08, prev ? (prev.start + prev.end) / 2 : 0));
    let vs: number | null = null;
    let ve: number | null = null;
    for (let f = at(w.end) - 1; f >= at(w.start); f--) {
      if (!loud(f)) continue;
      ve = (f + 1) * hop;
      let quiet = 0;
      for (let g = f; g >= lo; g--) {
        if (loud(g)) {
          vs = g * hop;
          quiet = 0;
        } else if (++quiet * hop >= WORD_GAP) break;
      }
      break;
    }
    if (vs === null || ve === null) return { ...w, vs: w.start, ve: Math.max(w.end, w.start + 0.02), heard: false };
    return { ...w, vs, ve, heard: true };
  });

  // Pass 2. A word's tail (a held vowel, a final "s") often runs past the end
  // Whisper gives it. Follow the sound forward, but never into the next word.
  for (let k = 0; k < out.length; k++) {
    const w = out[k]!;
    const next = out[k + 1];
    if (w.heard) {
      const limit = at(Math.min(duration, w.end + 0.35, next ? next.vs : duration));
      let quiet = 0;
      for (let f = at(w.ve); f < limit; f++) {
        if (loud(f)) {
          w.ve = (f + 1) * hop;
          quiet = 0;
        } else if (++quiet * hop >= WORD_GAP) break;
      }
    }
    const prev = out[k - 1];
    if (prev && w.vs < prev.ve) w.vs = Math.min(prev.ve, w.ve - 0.01);
    w.vs = round3(w.vs);
    w.ve = round3(Math.max(w.ve, w.vs + 0.01));
    delete w.heard;
  }
  return out;
}

/**
 * Stretches where nobody is speaking, at least `minLen` seconds long.
 * A click or bump shorter than `blip` does not break a silence in two.
 */
export function findSilences(db: Float32Array, hop: number, threshold: number, { minLen = 0.4, blip = 0.05 }: { minLen?: number; blip?: number } = {}): Segment[] {
  const active = new Uint8Array(db.length);
  for (let f = 0; f < db.length; f++) active[f] = db[f]! >= threshold ? 1 : 0;
  const blipFrames = Math.round(blip / hop);
  for (let f = 0; f < active.length; ) {
    if (!active[f]) {
      f++;
      continue;
    }
    let end = f;
    while (end < active.length && active[end]) end++;
    if (end - f <= blipFrames) active.fill(0, f, end);
    f = end;
  }
  const out: Segment[] = [];
  for (let f = 0; f < active.length; ) {
    if (active[f]) {
      f++;
      continue;
    }
    let end = f;
    while (end < active.length && !active[end]) end++;
    if ((end - f) * hop >= minLen) out.push({ start: round3(f * hop), end: round3(end * hop) });
    f = end;
  }
  return out;
}

export function isFiller(text: string, fillers: readonly string[] = FILLERS): boolean {
  const bare = text.toLowerCase().replace(/[^a-z]/g, "");
  return fillers.includes(bare);
}

const endsSentence = (text: string) => /[.!?]["')\]]?$/.test(text);

export interface BuildOptions extends Partial<CutParams> {
  /** Word indices to remove on top of the fillers. */
  dropped?: Iterable<number>;
  duration?: number;
  /** From findSilences. */
  silences?: readonly Segment[];
}

/**
 * Build the kept segments from refined words.
 *
 * `dropped` is a set of word indices to remove on top of the fillers: retakes
 * and false starts, which need someone to read the transcript and decide.
 * Returns loose source-time segments plus the indices that were removed.
 */
export function buildSegments<W extends VoicedWord>(
  words: readonly W[],
  { dropped = new Set<number>(), duration = Infinity, silences = [], ...opts }: BuildOptions = {},
): { segments: Segment[]; removed: number[] } {
  const p: CutParams = { ...DEFAULTS, ...opts };
  const removed = new Set(dropped);
  if (p.removeFillers) for (const w of words) if (isFiller(w.text, p.fillers)) removed.add(w.i);

  const segments: Segment[] = [];
  let open: number | null = null; // start of the run being built
  let lastKept: W | null = null;
  let pending: { first: W; last: W } | null = null; // removed words seen since the last kept word

  const close = () => {
    const kept = lastKept as W;
    let end = kept.ve + (endsSentence(kept.text) ? p.sentencePadOut : p.padOut);
    // Never let the tail run into a removed word, and never clip the kept one.
    if (pending) end = Math.min(end, pending.first.vs - 0.01);
    end = Math.min(Math.max(end, kept.ve), duration);
    if (end > (open as number)) segments.push({ start: round3(open as number), end: round3(end) });
    open = null;
  };

  for (const w of words) {
    if (removed.has(w.i)) {
      pending = pending ? { first: pending.first, last: w } : { first: w, last: w };
      continue;
    }
    const gap = lastKept ? w.vs - lastKept.ve : Infinity;
    if (open === null || pending || gap > p.maxPause) {
      if (open !== null) close();
      let start = Math.max(0, w.vs - p.padIn);
      if (pending) start = Math.max(start, pending.last.ve + 0.01);
      start = Math.max(start, segments[segments.length - 1]?.end ?? 0);
      open = Math.min(start, w.vs);
    }
    lastKept = w;
    pending = null;
  }
  if (open !== null) close();

  // Whisper sometimes stretches one word across a pause, hiding it from the
  // word-gap logic above. The audio does not lie: take out every real silence
  // that is still inside a kept run, leaving the usual air on each side.
  let result = segments;
  for (const quiet of silences) {
    if (quiet.end - quiet.start <= p.maxPause) continue;
    const before = lastWordBefore(words, removed, quiet.start + 0.05);
    const tail = before && endsSentence(before.text) ? p.sentencePadOut : p.padOut;
    const from = quiet.start + tail;
    const to = quiet.end - p.padIn;
    if (to - from > 0.02) result = carve(result, from, to);
  }
  if (result !== segments) {
    segments.length = 0;
    segments.push(...result.map((x) => ({ start: round3(x.start), end: round3(x.end) })));
  }
  return { segments, removed: [...removed].sort((a, b) => a - b) };
}

function lastWordBefore<W extends VoicedWord>(words: readonly W[], removed: Set<number>, t: number): W | null {
  let found: W | null = null;
  for (const w of words) {
    if (w.ve > t) break;
    if (!removed.has(w.i)) found = w;
  }
  return found;
}

/** Remove [from, to) from a list of segments. */
function carve(segments: readonly Segment[], from: number, to: number): Segment[] {
  const out: Segment[] = [];
  for (const s of segments) {
    if (to <= s.start || from >= s.end) out.push(s);
    else {
      if (from > s.start) out.push({ start: s.start, end: from });
      if (to < s.end) out.push({ start: to, end: s.end });
    }
  }
  return out;
}

/** Parse "12-18,40,55-57" into a set of word indices. */
export function parseWordRanges(text: string | number): Set<number> {
  const out = new Set<number>();
  for (const part of String(text).split(",")) {
    const t = part.trim();
    if (!t) continue;
    const m = t.match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!m) throw new Error(`"${t}" is not a word number or range like 12-18`);
    const a = Number(m[1]);
    const b = m[2] === undefined ? a : Number(m[2]);
    if (b < a) throw new Error(`range ${t} runs backwards`);
    for (let i = a; i <= b; i++) out.add(i);
  }
  return out;
}

const round3 = (x: number): number => Math.round(x * 1000) / 1000;
