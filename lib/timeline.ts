// Pure timeline maths. No file or process access, so every function here is
// unit-tested in test/timeline.test.ts. The web app imports this file directly,
// so it must never import anything from Node.
//
// Three clocks are in play:
//   source time  seconds in the raw footage (what the transcript is in)
//   frames       integer frame indices on the output frame grid
//   cut time     seconds in the rough cut, after removed ranges are closed up
//
// Cuts are stored as loose source-time segments (what the person dragged), and
// snapped to the frame grid before anything is rendered or mapped. Snapping
// first is what keeps audio and picture the same length to the sample.

/** An exact rational frame rate. */
export interface Fps {
  num: number;
  den: number;
}

/** Anything parseFps accepts: "30", "29.97", "30000/1001", 30, or an Fps. */
export type FpsInput = Fps | string | number;

/** Source seconds, start < end. */
export interface Segment {
  start: number;
  end: number;
}

/** Source frames, [a, b). */
export interface FrameSeg {
  a: number;
  b: number;
}

/**
 * The fields of a transcript word the timeline maths reads. `vs`/`ve` are the
 * audio-refined bounds when present.
 */
export interface WordTiming {
  i: number;
  text: string;
  start: number;
  end: number;
  vs?: number;
  ve?: number;
}

/** A word that survived the cut, with times in cut seconds. */
export interface CutWord {
  i: number;
  text: string;
  start: number;
  end: number;
}

/** The fields of a storyboard beat the timeline maths reads. */
export interface BeatAnchor {
  id: string;
  /** First transcript word index, inclusive. */
  fromWord: number;
  /** Last transcript word index, inclusive. */
  toWord: number;
}

/** A beat placed on the cut's frame grid. */
export interface BeatBound {
  id: string;
  startFrame: number;
  endFrame: number;
  firstWord: number;
  lastWord: number;
  start: number;
  end: number;
  duration: number;
}

export interface BeatBoundsResult {
  beats: BeatBound[];
  /** Ids of beats whose words were all cut. */
  dropped: string[];
}

/** Parse "30", "29.97", "30000/1001" or a number into an exact rational. */
export function parseFps(value: FpsInput): Fps {
  if (value && typeof value === "object" && value.num && value.den) return { num: value.num, den: value.den };
  const s = String(value).trim();
  const m = s.match(/^(\d+)\s*\/\s*(\d+)$/);
  if (m) {
    const num = Number(m[1]);
    const den = Number(m[2]);
    if (!num || !den) throw new Error(`bad frame rate: ${value}`);
    return { num, den };
  }
  const f = Number(s);
  if (!Number.isFinite(f) || f <= 0) throw new Error(`bad frame rate: ${value}`);
  // Camera rates written as decimals are the NTSC rationals, not 29.97 exactly.
  for (const base of [24, 30, 48, 60, 120]) {
    if (Math.abs(f - (base * 1000) / 1001) < 0.005) return { num: base * 1000, den: 1001 };
  }
  if (Number.isInteger(f)) return { num: f, den: 1 };
  return { num: Math.round(f * 1000), den: 1000 };
}

export const fpsValue = (fps: Fps): number => fps.num / fps.den;

/**
 * The frame rate to treat a file as having, from ffprobe's average and nominal
 * (r_frame_rate) rates. Uneven timestamps nudge the average off the real rate
 * (29.968 for a 29.97 recording), which would make every frame time slightly
 * wrong; a nominal rate within 0.5% of the average is the real one.
 */
export function nominalFps(avg: string | undefined, nominal: string): string {
  if (!avg || avg === "0/0") return nominal;
  try {
    const a = fpsValue(parseFps(avg));
    const n = fpsValue(parseFps(nominal));
    return Math.abs(a - n) / n <= 0.005 ? nominal : avg;
  } catch {
    return avg;
  }
}
export const fpsString = (fps: Fps): string => (fps.den === 1 ? String(fps.num) : `${fps.num}/${fps.den}`);
export const frameToTime = (n: number, fps: Fps): number => (n * fps.den) / fps.num;
export const timeToFrame = (t: number, fps: Fps): number => Math.round((t * fps.num) / fps.den);

/**
 * Pick the output frame rate for a source. Anything up to 30 fps is kept;
 * faster footage is halved until it fits, so 59.94 becomes 29.97 by dropping
 * every other frame rather than by blending.
 */
export function outputFps(sourceFps: FpsInput, max = 30.5): Fps {
  let { num, den } = parseFps(sourceFps);
  while (num / den > max) den *= 2;
  const g = gcd(num, den);
  return { num: num / g, den: den / g };
}

function gcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b];
  return a;
}

/** Sort, drop empties, clamp to [0, duration] and merge overlaps. */
export function normalizeSegments(segments: readonly Segment[], duration = Infinity): Segment[] {
  const list = segments
    .map((s) => ({ start: Math.max(0, Number(s.start)), end: Math.min(duration, Number(s.end)) }))
    .filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start)
    .sort((x, y) => x.start - y.start);
  const out: Segment[] = [];
  for (const s of list) {
    const last = out[out.length - 1];
    if (last && s.start <= last.end) last.end = Math.max(last.end, s.end);
    else out.push({ ...s });
  }
  return out;
}

/** Snap source-time segments to whole frames. Segments under one frame vanish. */
export function snapSegments(segments: readonly Segment[], fps: Fps, duration = Infinity): FrameSeg[] {
  const maxFrame = Number.isFinite(duration) ? Math.floor((duration * fps.num) / fps.den + 1e-6) : Infinity;
  const out: FrameSeg[] = [];
  for (const s of normalizeSegments(segments, duration)) {
    const a = Math.max(0, timeToFrame(s.start, fps));
    const b = Math.min(maxFrame, timeToFrame(s.end, fps));
    if (b <= a) continue;
    const last = out[out.length - 1];
    if (last && a <= last.b) last.b = Math.max(last.b, b);
    else out.push({ a, b });
  }
  return out;
}

/**
 * The ffmpeg `trim` and `select` filters that pick one batch of cut pieces from
 * a stream already on the output frame grid (after `fps=…:start_time=0`).
 * `select` numbers frames from where `trim` starts, not from the start of the
 * file, so every piece is shifted by the trim's first frame.
 */
export function batchFilters(batch: readonly FrameSeg[]): { trim: string; select: string } {
  if (!batch.length) throw new Error("batchFilters needs at least one piece");
  const first = batch[0]!.a;
  const end = batch[batch.length - 1]!.b;
  const picks = batch.map((s) => `between(n,${s.a - first},${s.b - 1 - first})`).join("+");
  return { trim: `trim=start_frame=${first}:end_frame=${end}`, select: `select='${picks}'` };
}

export const cutFrames = (frameSegs: readonly FrameSeg[]): number => frameSegs.reduce((n, s) => n + (s.b - s.a), 0);
export const cutDuration = (frameSegs: readonly FrameSeg[], fps: Fps): number => frameToTime(cutFrames(frameSegs), fps);

/**
 * Map a source time into cut time.
 * Returns null when the moment was removed, unless `clamp` is set, in which
 * case it lands on the nearest surviving edge.
 */
export function srcToCut(t: number, frameSegs: readonly FrameSeg[], fps: Fps, { clamp = false }: { clamp?: boolean } = {}): number | null {
  let acc = 0;
  for (let i = 0; i < frameSegs.length; i++) {
    const s = frameSegs[i]!;
    const a = frameToTime(s.a, fps);
    const b = frameToTime(s.b, fps);
    if (t < a) return clamp ? frameToTime(acc, fps) : null;
    if (t <= b) return frameToTime(acc, fps) + (t - a);
    acc += s.b - s.a;
  }
  return clamp ? frameToTime(acc, fps) : null;
}

/** Map a cut time back to source time. Past the end returns the last kept moment. */
export function cutToSrc(tc: number, frameSegs: readonly FrameSeg[], fps: Fps): number {
  let acc = 0;
  for (const s of frameSegs) {
    const len = frameToTime(s.b - s.a, fps);
    if (tc < acc + len) return frameToTime(s.a, fps) + Math.max(0, tc - acc);
    acc += len;
  }
  const last = frameSegs[frameSegs.length - 1];
  return last ? frameToTime(last.b, fps) : 0;
}

/** Start and end of a word, preferring the audio-refined bounds when present. */
export const wordSpan = (w: Pick<WordTiming, "start" | "end" | "vs" | "ve">): Segment => ({
  start: Number.isFinite(w.vs) ? (w.vs as number) : w.start,
  end: Number.isFinite(w.ve) ? (w.ve as number) : w.end,
});

/** True when the middle of the word survives the cut. */
export function wordKept(w: Pick<WordTiming, "start" | "end" | "vs" | "ve">, frameSegs: readonly FrameSeg[], fps: Fps): boolean {
  const { start, end } = wordSpan(w);
  const mid = (start + end) / 2;
  for (const s of frameSegs) {
    if (mid >= frameToTime(s.a, fps) && mid < frameToTime(s.b, fps)) return true;
  }
  return false;
}

/**
 * Words that survive the cut, with times in cut seconds.
 * A word clipped by a segment edge keeps the part that is left.
 */
export function wordsInCut(words: readonly WordTiming[], frameSegs: readonly FrameSeg[], fps: Fps): CutWord[] {
  const out: CutWord[] = [];
  for (const w of words) {
    const { start, end } = wordSpan(w);
    const mid = (start + end) / 2;
    let acc = 0;
    for (const s of frameSegs) {
      const a = frameToTime(s.a, fps);
      const b = frameToTime(s.b, fps);
      if (mid >= a && mid < b) {
        const offset = frameToTime(acc, fps) - a;
        const cs = Math.min(Math.max(start, a), b) + offset;
        const ce = Math.min(Math.max(end, a), b) + offset;
        out.push({ i: w.i, text: w.text, start: round3(cs), end: round3(Math.max(ce, cs + 0.01)) });
        break;
      }
      acc += s.b - s.a;
    }
  }
  return out;
}

/**
 * Turn word-anchored beats into frame-exact beats in cut time.
 *
 * A beat names the transcript words it covers (`fromWord`..`toWord`, inclusive,
 * indices into the full transcript). Anchoring to words rather than seconds is
 * what lets the rough cut change without the storyboard going stale. The
 * boundary between two beats is the middle of the pause between them, so a
 * graphic never starts on the tail of the previous sentence.
 *
 * Beats whose words were all cut are dropped and listed in `dropped`.
 */
/**
 * Frame-exact beat slots. A beat turns in the middle of the pause between its first word and the last
 * word of the beat before, unless a cut (`joins`: cut-time frames where one kept piece meets the next)
 * falls in that pause: then it turns on the cut, so whatever leaves with the beat leaves on the cut.
 */
export function beatBounds(beats: readonly BeatAnchor[], cutWords: readonly CutWord[], totalFrames: number, fps: Fps, joins: readonly number[] = []): BeatBoundsResult {
  const byIndex = new Map(cutWords.map((w) => [w.i, w]));
  const live: { beat: BeatAnchor; first: CutWord; last: CutWord }[] = [];
  const dropped: string[] = [];
  for (const beat of beats) {
    let first: CutWord | null = null;
    let last: CutWord | null = null;
    for (let i = beat.fromWord; i <= beat.toWord; i++) {
      const w = byIndex.get(i);
      if (!w) continue;
      first ??= w;
      last = w;
    }
    if (first && last) live.push({ beat, first, last });
    else dropped.push(beat.id);
  }
  live.sort((x, y) => x.first.start - y.first.start);
  const out: Omit<BeatBound, "start" | "end" | "duration">[] = [];
  for (let k = 0; k < live.length; k++) {
    const { beat, first, last } = live[k]!;
    const prev = live[k - 1];
    let turn = prev ? timeToFrame((prev.last.end + first.start) / 2, fps) : 0;
    if (prev) {
      const lo = Math.floor((prev.last.end * fps.num) / fps.den - 1e-6);
      const hi = Math.ceil((first.start * fps.num) / fps.den + 1e-6);
      const inGap = joins.filter((j) => j >= lo && j <= hi);
      if (inGap.length) turn = inGap.reduce((best, j) => (Math.abs(j - turn) < Math.abs(best - turn) ? j : best));
    }
    const startFrame = k === 0 || !prev ? 0 : Math.min(totalFrames, Math.max(out[k - 1]!.startFrame + 1, turn));
    out.push({ id: beat.id, startFrame, endFrame: totalFrames, firstWord: first.i, lastWord: last.i });
  }
  for (let k = 0; k < out.length - 1; k++) out[k]!.endFrame = out[k + 1]!.startFrame;
  return {
    beats: out
      .filter((b) => b.endFrame > b.startFrame)
      .map((b) => ({
        ...b,
        start: round6(frameToTime(b.startFrame, fps)),
        end: round6(frameToTime(b.endFrame, fps)),
        duration: round6(frameToTime(b.endFrame - b.startFrame, fps)),
      })),
    dropped,
  };
}

/** Check a storyboard's beats cover the words in order without gaps or overlap. */
export function validateBeats(beats: readonly BeatAnchor[], wordCount: number): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  let expected: number | null = null;
  for (const b of beats) {
    if (!b.id || !/^[a-z0-9][a-z0-9-]*$/.test(b.id)) problems.push(`beat id "${b.id}" must be lowercase letters, digits and dashes`);
    if (ids.has(b.id)) problems.push(`beat id "${b.id}" is used twice`);
    ids.add(b.id);
    if (!Number.isInteger(b.fromWord) || !Number.isInteger(b.toWord) || b.fromWord > b.toWord) {
      problems.push(`beat ${b.id}: fromWord and toWord must be whole numbers with fromWord <= toWord`);
      continue;
    }
    if (b.toWord >= wordCount) problems.push(`beat ${b.id}: toWord ${b.toWord} is past the last word (${wordCount - 1})`);
    if (expected !== null && b.fromWord !== expected) {
      problems.push(`beat ${b.id}: starts at word ${b.fromWord}, expected ${expected} (beats must follow each other with no gap or overlap)`);
    }
    expected = b.toWord + 1;
  }
  return problems;
}

const round3 = (x: number): number => Math.round(x * 1000) / 1000;
const round6 = (x: number): number => Math.round(x * 1e6) / 1e6;

/** Remove [start, end) from the kept segments. Used to drop a word or a retake. */
export function subtractInterval(segments: readonly Segment[], start: number, end: number): Segment[] {
  const out: Segment[] = [];
  for (const s of normalizeSegments(segments)) {
    if (end <= s.start || start >= s.end) out.push(s);
    else {
      if (start > s.start) out.push({ start: s.start, end: start });
      if (end < s.end) out.push({ start: end, end: s.end });
    }
  }
  return out.filter((s) => s.end - s.start > 1e-6);
}

/**
 * Drop the wordless slivers that cutting words out leaves behind: the rough
 * cut's padding around a dropped word survives as a few frames of another take
 * that flash at the join. A piece shorter than `maxLen` seconds with no word's
 * middle inside it goes; longer wordless pieces (a pause kept on purpose) stay.
 */
export function dropWordlessSlivers(segments: readonly Segment[], words: readonly Pick<WordTiming, "start" | "end" | "vs" | "ve">[], maxLen = 0.3): Segment[] {
  const mids = words.map((w) => {
    const { start, end } = wordSpan(w);
    return (start + end) / 2;
  });
  return segments.filter((s) => s.end - s.start >= maxLen || mids.some((m) => m >= s.start && m < s.end));
}

/** Put [start, end) back into the kept segments. Used to restore a word. */
export function addInterval(segments: readonly Segment[], start: number, end: number): Segment[] {
  return normalizeSegments([...segments, { start, end }]);
}

/**
 * Trim every kept piece to its speech: start `lead` seconds before its first
 * word's voice and end `tail` seconds after its last, so each cut lands right
 * where the speaker starts and stops. Pieces only ever shrink; a piece holding
 * no word goes. With the frame snapping the renderer applies (half a frame
 * either way), the defaults still keep every onset and word ending.
 */
export function tightenSegments(segments: readonly Segment[], words: readonly Pick<WordTiming, "start" | "end" | "vs" | "ve">[], { lead = 0.03, tail = 0.05 }: { lead?: number; tail?: number } = {}): Segment[] {
  const spans = words.map(wordSpan);
  const out: Segment[] = [];
  for (const s of normalizeSegments(segments)) {
    const inside = spans.filter((w) => {
      const m = (w.start + w.end) / 2;
      return m >= s.start && m < s.end;
    });
    if (!inside.length) continue;
    const start = Math.max(s.start, inside[0]!.start - lead);
    const end = Math.min(s.end, inside[inside.length - 1]!.end + tail);
    if (end > start) out.push({ start, end });
  }
  return out;
}
