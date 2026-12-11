import test from "node:test";
import assert from "node:assert/strict";
import {
  parseFps,
  outputFps,
  fpsString,
  normalizeSegments,
  snapSegments,
  cutFrames,
  cutDuration,
  srcToCut,
  cutToSrc,
  wordsInCut,
  wordKept,
  beatBounds,
  validateBeats,
  frameToTime,
  nominalFps,
} from "../lib/timeline.ts";

const fps30 = { num: 30, den: 1 };
const ntsc = { num: 30000, den: 1001 };

test("parseFps reads whole, rational and camera-decimal rates", () => {
  assert.deepEqual(parseFps("30"), { num: 30, den: 1 });
  assert.deepEqual(parseFps("30000/1001"), ntsc);
  assert.deepEqual(parseFps("29.97"), ntsc);
  assert.deepEqual(parseFps(23.976), { num: 24000, den: 1001 });
  assert.deepEqual(parseFps("59.94"), { num: 60000, den: 1001 });
  assert.throws(() => parseFps("0/0"));
  assert.throws(() => parseFps("fast"));
});

test("outputFps halves fast footage and leaves the rest alone", () => {
  assert.equal(fpsString(outputFps("60000/1001")), "30000/1001");
  assert.equal(fpsString(outputFps("60")), "30");
  assert.equal(fpsString(outputFps("120")), "30");
  assert.equal(fpsString(outputFps("24000/1001")), "24000/1001");
  assert.equal(fpsString(outputFps("25")), "25");
});

test("normalizeSegments sorts, clamps, merges and drops empties", () => {
  const out = normalizeSegments(
    [
      { start: 5, end: 7 },
      { start: -1, end: 2 },
      { start: 1.5, end: 3 },
      { start: 4, end: 4 },
      { start: 9, end: 20 },
    ],
    10,
  );
  assert.deepEqual(out, [
    { start: 0, end: 3 },
    { start: 5, end: 7 },
    { start: 9, end: 10 },
  ]);
});

test("snapSegments lands on whole frames and merges touching pieces", () => {
  const segs = snapSegments(
    [
      { start: 0.01, end: 1.02 },
      { start: 1.03, end: 2.0 },
      { start: 3.0, end: 3.01 },
    ],
    fps30,
  );
  // 1.02 and 1.03 both round to frame 31, so the two pieces join; the third is under a frame.
  assert.deepEqual(segs, [{ a: 0, b: 60 }]);
  assert.equal(cutFrames(segs), 60);
  assert.equal(cutDuration(segs, fps30), 2);
});

test("snapSegments never runs past the last whole frame of the source", () => {
  const segs = snapSegments([{ start: 0, end: 100 }], ntsc, 35.568867);
  assert.equal(segs[0].b, Math.floor((35.568867 * 30000) / 1001));
});

test("srcToCut and cutToSrc are inverses on kept footage", () => {
  const segs = [
    { a: 30, b: 90 }, // 1s..3s
    { a: 150, b: 180 }, // 5s..6s
  ];
  assert.equal(srcToCut(1, segs, fps30), 0);
  assert.equal(srcToCut(2.5, segs, fps30), 1.5);
  assert.equal(srcToCut(5.5, segs, fps30), 2.5);
  assert.equal(srcToCut(4, segs, fps30), null);
  assert.equal(srcToCut(4, segs, fps30, { clamp: true }), 2);
  assert.equal(srcToCut(0.2, segs, fps30, { clamp: true }), 0);
  assert.equal(srcToCut(99, segs, fps30, { clamp: true }), 3);
  for (const tc of [0, 0.4, 1.99, 2, 2.7]) {
    assert.ok(Math.abs(srcToCut(cutToSrc(tc, segs, fps30), segs, fps30)! - tc) < 1e-9);
  }
  assert.equal(cutToSrc(50, segs, fps30), 6);
});

test("wordsInCut keeps words by their middle and clips them to the segment", () => {
  const words = [
    { i: 0, text: "one", start: 0.9, end: 1.3 }, // middle 1.1, kept, start clipped to 1.0
    { i: 1, text: "two", start: 2.0, end: 2.4 },
    { i: 2, text: "gone", start: 3.5, end: 4.0 },
    { i: 3, text: "three", start: 5.2, end: 5.6, vs: 5.3, ve: 5.5 },
  ];
  const segs = [
    { a: 30, b: 90 },
    { a: 150, b: 180 },
  ];
  const out = wordsInCut(words, segs, fps30);
  assert.deepEqual(
    out.map((w) => w.i),
    [0, 1, 3],
  );
  assert.deepEqual(out[0], { i: 0, text: "one", start: 0, end: 0.3 });
  assert.deepEqual(out[1], { i: 1, text: "two", start: 1, end: 1.4 });
  assert.deepEqual(out[2], { i: 3, text: "three", start: 2.3, end: 2.5 });
  assert.equal(wordKept(words[2], segs, fps30), false);
});

test("beatBounds splits on the middle of the pause and covers every frame", () => {
  const cutWords = [
    { i: 0, text: "a", start: 0.1, end: 0.5 },
    { i: 1, text: "b", start: 0.6, end: 1.0 },
    { i: 3, text: "c", start: 1.4, end: 1.8 },
    { i: 4, text: "d", start: 2.4, end: 2.9 },
  ];
  const beats = [
    { id: "b01", fromWord: 0, toWord: 1 },
    { id: "b02", fromWord: 2, toWord: 3 },
    { id: "b03", fromWord: 4, toWord: 4 },
  ];
  const { beats: out, dropped } = beatBounds(beats, cutWords, 90, fps30);
  assert.deepEqual(dropped, []);
  assert.deepEqual(
    out.map((b) => [b.id, b.startFrame, b.endFrame]),
    [
      ["b01", 0, 36], // (1.0 + 1.4) / 2 = 1.2s
      ["b02", 36, 63], // (1.8 + 2.4) / 2 = 2.1s
      ["b03", 63, 90],
    ],
  );
  assert.equal(
    out.reduce((n, b) => n + (b.endFrame - b.startFrame), 0),
    90,
  );
  assert.equal(out[1].start, 1.2);
});

test("beatBounds drops a beat whose words were all cut", () => {
  const cutWords = [
    { i: 0, text: "a", start: 0, end: 0.5 },
    { i: 5, text: "f", start: 1, end: 1.5 },
  ];
  const beats = [
    { id: "b01", fromWord: 0, toWord: 1 },
    { id: "b02", fromWord: 2, toWord: 4 },
    { id: "b03", fromWord: 5, toWord: 5 },
  ];
  const { beats: out, dropped } = beatBounds(beats, cutWords, 60, fps30);
  assert.deepEqual(dropped, ["b02"]);
  assert.deepEqual(
    out.map((b) => b.id),
    ["b01", "b03"],
  );
  assert.equal(out[0].endFrame, out[1].startFrame);
  assert.equal(out[1].endFrame, 60);
});

test("beat times are exact on a 29.97 grid", () => {
  const cutWords = [
    { i: 0, text: "a", start: 0, end: 1 },
    { i: 1, text: "b", start: 2, end: 3 },
  ];
  const { beats } = beatBounds(
    [
      { id: "b01", fromWord: 0, toWord: 0 },
      { id: "b02", fromWord: 1, toWord: 1 },
    ],
    cutWords,
    100,
    ntsc,
  );
  assert.equal(beats[0].endFrame, 45);
  assert.ok(Math.abs(beats[0].end - frameToTime(45, ntsc)) < 1e-6);
});

test("validateBeats catches gaps, overlaps and bad ids", () => {
  assert.deepEqual(
    validateBeats(
      [
        { id: "b01", fromWord: 0, toWord: 4 },
        { id: "b02", fromWord: 5, toWord: 9 },
      ],
      10,
    ),
    [],
  );
  const problems = validateBeats(
    [
      { id: "b01", fromWord: 0, toWord: 4 },
      { id: "b01", fromWord: 6, toWord: 12 },
      { id: "Bad Id", fromWord: 13, toWord: 13 },
    ],
    10,
  );
  assert.equal(problems.length, 5);
});

import { subtractInterval, addInterval } from "../lib/timeline.ts";

test("subtractInterval splits, trims and removes segments", () => {
  const segs = [
    { start: 0, end: 4 },
    { start: 6, end: 8 },
  ];
  assert.deepEqual(subtractInterval(segs, 1, 2), [
    { start: 0, end: 1 },
    { start: 2, end: 4 },
    { start: 6, end: 8 },
  ]);
  assert.deepEqual(subtractInterval(segs, 3, 7), [
    { start: 0, end: 3 },
    { start: 7, end: 8 },
  ]);
  assert.deepEqual(subtractInterval(segs, 5.5, 9), [{ start: 0, end: 4 }]);
  assert.deepEqual(subtractInterval(segs, 4, 6), segs);
});

test("addInterval restores a range and joins what it touches", () => {
  const segs = [
    { start: 0, end: 1 },
    { start: 2, end: 4 },
  ];
  assert.deepEqual(addInterval(segs, 1, 2), [{ start: 0, end: 4 }]);
  assert.deepEqual(addInterval(segs, 5, 6), [...segs, { start: 5, end: 6 }]);
});

import { dropWordlessSlivers } from "../lib/timeline.ts";

test("dropWordlessSlivers removes the padding a dropped word leaves at a join", () => {
  // From a real cut: "cards" (dropped) left a 0.12 s tail, "nice" (dropped) a 0.06 s lead.
  const kept = [
    { start: 106.48, end: 106.9, vs: 106.48, ve: 106.9 },
    { start: 108.6, end: 109.04, vs: 108.57, ve: 108.94 },
  ];
  const segments = [
    { start: 105.58, end: 105.7 },
    { start: 106.55, end: 109.07 },
    { start: 109.3, end: 109.36 },
  ];
  assert.deepEqual(dropWordlessSlivers(segments, kept), [{ start: 106.55, end: 109.07 }]);
});

test("dropWordlessSlivers keeps a short piece that holds a word and a long wordless pause", () => {
  const words = [{ start: 10.0, end: 10.2, vs: 10.0, ve: 10.2 }];
  const segments = [
    { start: 9.95, end: 10.25 },
    { start: 20, end: 21.5 },
  ];
  assert.deepEqual(dropWordlessSlivers(segments, words), segments);
});

import { tightenSegments } from "../lib/timeline.ts";

test("tightenSegments trims each piece to its speech and drops wordless pieces", () => {
  const words = [
    { start: 1.0, end: 1.4, vs: 1.05, ve: 1.35 },
    { start: 1.4, end: 2.0, vs: 1.45, ve: 1.9 },
    { start: 5.0, end: 5.5, vs: 5.0, ve: 5.5 },
  ];
  const out = tightenSegments([{ start: 0.9, end: 2.2 }, { start: 3, end: 3.3 }, { start: 4.99, end: 5.52 }], words);
  assert.deepEqual(out.map((s) => ({ start: +s.start.toFixed(3), end: +s.end.toFixed(3) })), [
    { start: 1.02, end: 1.95 },
    { start: 4.99, end: 5.52 },
  ]);
});

test("beatBounds turns a beat on a cut that falls between its words", () => {
  // Two tight pieces joined at frame 31; the pause's middle alone would round to frame 30.
  const cutWords = [
    { i: 0, text: "one", start: 0.1, end: 0.98 },
    { i: 1, text: "two", start: 1.04, end: 1.9 },
  ] as never;
  const beats = [
    { id: "a", fromWord: 0, toWord: 0 },
    { id: "b", fromWord: 1, toWord: 1 },
  ];
  assert.equal(beatBounds(beats, cutWords, 60, fps30).beats[1]!.startFrame, 30);
  assert.equal(beatBounds(beats, cutWords, 60, fps30, [31]).beats[1]!.startFrame, 31);
  // A cut outside the pause changes nothing.
  assert.equal(beatBounds(beats, cutWords, 60, fps30, [45]).beats[1]!.startFrame, 30);
});

test("nominalFps keeps the stream's nominal rate when uneven timestamps only nudge the average", () => {
  // A 29.97 recording whose timestamps drift: ffprobe's average reads 29.968.
  assert.equal(nominalFps("495900000/16547531", "30000/1001"), "30000/1001");
  assert.equal(nominalFps("30000/1001", "30000/1001"), "30000/1001");
  // A real difference (a 60 fps tick rate on 30 fps footage) keeps the average, as before.
  assert.equal(nominalFps("30/1", "60/1"), "30/1");
  // No average: the nominal rate.
  assert.equal(nominalFps(undefined, "25/1"), "25/1");
  assert.equal(nominalFps("0/0", "25/1"), "25/1");
});
