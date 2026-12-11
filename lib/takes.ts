// Retakes. A speaker often says the same scripted line several times; a take
// line groups those attempts so the person can watch each one and keep one.
// Keeping a take cuts every other take of its line and puts the chosen one back
// the way the rough cut keeps speech: its words with a little air either side,
// and its long pauses still removed.
//
// Shared by the editor page and the tools, so no Node imports here.

import { addInterval, dropWordlessSlivers, normalizeSegments, subtractInterval, type Segment } from "./timeline.ts";

/** One attempt at a line: word numbers, inclusive. */
export interface Take {
  from: number;
  to: number;
}

/** A scripted line and every attempt at it, in the order they were said. */
export interface TakeLine {
  id: string;
  /** The line as scripted, for the person to recognise it. */
  label: string;
  takes: Take[];
}

/** videos/<slug>/takes.json */
export interface TakesFile {
  lines: TakeLine[];
}

/** A word's spoken span in source seconds, indexed by word number. */
export interface TakeWord {
  start: number;
  end: number;
}

export interface TakeOptions {
  /** Source length, so padding never runs past it. */
  duration: number;
  /** A pause this long inside a take stays cut, as in the rough cut. */
  maxPause: number;
  /** Air kept before and after each run of words. */
  padIn: number;
  padOut: number;
}

// Tight, like `ve tighten`: a kept take starts just before the voice and stops just after it.
export const TAKE_DEFAULTS: Omit<TakeOptions, "duration"> = { maxPause: 0.4, padIn: 0.03, padOut: 0.05 };

/** Problems with a takes file against a transcript of `wordCount` words, as readable sentences. */
export function validateTakes(file: TakesFile, wordCount: number): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const line of file.lines ?? []) {
    if (!line.id || ids.has(line.id)) problems.push(`line id "${line.id}" is missing or used twice`);
    ids.add(line.id);
    if (!line.takes?.length) problems.push(`line ${line.id} has no takes`);
    for (const t of line.takes ?? []) {
      if (!Number.isInteger(t.from) || !Number.isInteger(t.to) || t.from > t.to || t.from < 0 || t.to >= wordCount) {
        problems.push(`line ${line.id}: take ${t.from}-${t.to} must be word numbers from 0 to ${wordCount - 1}, from <= to`);
      }
    }
  }
  return problems;
}

/** The runs of a take that the cut keeps: its words, split wherever the speaker paused for at least maxPause. */
export function takeRuns(words: readonly TakeWord[], take: Take, maxPause: number): Segment[] {
  const runs: Segment[] = [];
  for (let i = take.from; i <= take.to; i++) {
    const w = words[i]!;
    const last = runs[runs.length - 1];
    if (last && w.start - last.end < maxPause) last.end = Math.max(last.end, w.end);
    else runs.push({ start: w.start, end: w.end });
  }
  return runs;
}

/**
 * The segments after keeping take `k` of `line`: every other take of the line
 * is cut, and the chosen one is put back run by run. The air added around it
 * never reaches into the words just outside the take.
 */
export function chooseTake(segments: readonly Segment[], words: readonly TakeWord[], line: TakeLine, k: number, options: TakeOptions): Segment[] {
  const chosen = line.takes[k];
  if (!chosen) throw new Error(`line ${line.id} has no take ${k + 1}`);
  const o = { ...TAKE_DEFAULTS, ...options };
  let next: Segment[] = [...segments];
  line.takes.forEach((t, j) => {
    if (j !== k) next = subtractInterval(next, words[t.from]!.start - 0.01, words[t.to]!.end + 0.01);
  });
  const floor = chosen.from > 0 ? words[chosen.from - 1]!.end : 0;
  const ceiling = chosen.to + 1 < words.length ? words[chosen.to + 1]!.start : o.duration;
  for (const r of takeRuns(words, chosen, o.maxPause)) {
    next = addInterval(next, Math.max(floor, r.start - o.padIn, 0), Math.min(ceiling, r.end + o.padOut, o.duration));
  }
  return dropWordlessSlivers(normalizeSegments(next, o.duration), words);
}

/** Which takes of a line the cut keeps: a take counts when most of its words survive. */
export function keptTakes(line: TakeLine, isWordKept: (i: number) => boolean): number[] {
  const kept: number[] = [];
  line.takes.forEach((t, j) => {
    let n = 0;
    for (let i = t.from; i <= t.to; i++) if (isWordKept(i)) n++;
    if (n / (t.to - t.from + 1) > 0.5) kept.push(j);
  });
  return kept;
}
