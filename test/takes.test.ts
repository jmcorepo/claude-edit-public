import test from "node:test";
import assert from "node:assert/strict";
import { chooseTake, keptTakes, takeRuns, validateTakes, type TakeLine } from "../lib/takes.ts";

// Three attempts at "No, not really." (words 0-2, 3-5, 6-8), each a second
// apart; the middle take has a long pause after "No,".
const words = [
  { start: 1.0, end: 1.2 }, { start: 1.25, end: 1.45 }, { start: 1.5, end: 1.8 },
  { start: 3.0, end: 3.2 }, { start: 3.9, end: 4.1 }, { start: 4.15, end: 4.4 },
  { start: 6.0, end: 6.2 }, { start: 6.25, end: 6.45 }, { start: 6.5, end: 6.8 },
];
const line: TakeLine = { id: "l1", label: "No, not really.", takes: [{ from: 0, to: 2 }, { from: 3, to: 5 }, { from: 6, to: 8 }] };
const options = { duration: 10, maxPause: 0.4, padIn: 0.07, padOut: 0.13 };
const keptBy = (segments: { start: number; end: number }[]) => (i: number) => {
  const m = (words[i]!.start + words[i]!.end) / 2;
  return segments.some((s) => m >= s.start && m < s.end);
};

test("takeRuns splits a take where the speaker paused", () => {
  assert.deepEqual(takeRuns(words, line.takes[1]!, 0.4), [{ start: 3.0, end: 3.2 }, { start: 3.9, end: 4.4 }]);
});

test("chooseTake keeps the chosen take and cuts the other takes of the line", () => {
  // The rough cut kept the last take.
  const segments = [{ start: 5.93, end: 6.93 }];
  const next = chooseTake(segments, words, line, 0, options);
  assert.deepEqual(keptTakes(line, keptBy(next)), [0]);
  assert.deepEqual(next.map((s) => ({ start: +s.start.toFixed(3), end: +s.end.toFixed(3) })), [{ start: 0.93, end: 1.93 }]);
});

test("chooseTake keeps a long pause inside the take cut", () => {
  const next = chooseTake([], words, line, 1, options);
  assert.deepEqual(keptTakes(line, keptBy(next)), [1]);
  assert.equal(next.length, 2, "the pause after 'No,' stays out");
});

test("chooseTake never pads into the words either side of the take", () => {
  const tight = [{ start: 1.0, end: 1.2 }, { start: 1.22, end: 1.4 }, { start: 1.42, end: 1.6 }];
  const l: TakeLine = { id: "l", label: "", takes: [{ from: 1, to: 1 }] };
  const next = chooseTake([], tight, l, 0, { ...options, duration: 3 });
  assert.deepEqual(next, [{ start: 1.2, end: 1.42 }]);
});

test("keptTakes counts a take when most of its words survive", () => {
  assert.deepEqual(keptTakes(line, keptBy([{ start: 0, end: 1.5 }, { start: 6, end: 7 }])), [0, 2]);
});

test("validateTakes names bad word ranges and repeated ids", () => {
  const problems = validateTakes({ lines: [line, { id: "l1", label: "", takes: [{ from: 5, to: 99 }] }] }, words.length);
  assert.equal(problems.length, 2);
  assert.match(problems.join("\n"), /used twice/);
  assert.match(problems.join("\n"), /5-99/);
});
