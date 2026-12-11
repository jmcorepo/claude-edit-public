import test from "node:test";
import assert from "node:assert/strict";
import { loudness, speechThreshold, refineWords, buildSegments, isFiller, parseWordRanges } from "../lib/roughcut.ts";

const SR = 16000;
const HOP = 0.01;

/** PCM with a steady tone wherever `spans` says there is speech, near-silence elsewhere. */
function makePcm(duration: number, spans: [number, number][], { noise = 20 } = {}): Int16Array {
  const pcm = new Int16Array(Math.round(duration * SR));
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
  for (let i = 0; i < pcm.length; i++) pcm[i] = Math.round(rand() * noise);
  for (const [a, b] of spans) {
    for (let i = Math.round(a * SR); i < Math.round(b * SR); i++) pcm[i] = Math.round(8000 * Math.sin(i * 0.2));
  }
  return pcm;
}

test("loudness separates speech from room noise", () => {
  const db = loudness(makePcm(2, [[0.5, 1.5]]), SR, HOP);
  assert.equal(db.length, 200);
  assert.ok(db[100] > -20);
  assert.ok(db[10] < -55);
  const thr = speechThreshold(db);
  assert.ok(thr > db[10] && thr < db[100]);
});

test("threshold adapts to a noisy room", () => {
  const quiet = speechThreshold(loudness(makePcm(4, [[1, 3]], { noise: 5 }), SR, HOP));
  const noisy = speechThreshold(loudness(makePcm(4, [[1, 3]], { noise: 600 }), SR, HOP));
  assert.ok(noisy > quiet);
  assert.ok(noisy < -15);
});

test("refineWords pulls an early Whisper start forward to the real sound", () => {
  // Sound is at 1.00-1.40 and 1.40-1.80; Whisper says the first word starts at 0.40.
  const db = loudness(makePcm(3, [[1.0, 1.8]]), SR, HOP);
  const words = [
    { i: 0, text: "Most", start: 0.4, end: 1.4 },
    { i: 1, text: "people.", start: 1.4, end: 1.7 },
  ];
  const out = refineWords(words, db, HOP);
  assert.ok(Math.abs(out[0].vs - 1.0) < 0.03, `vs ${out[0].vs}`);
  assert.ok(Math.abs(out[1].ve - 1.8) < 0.03, `ve ${out[1].ve}`);
  assert.ok(out[1].vs >= out[0].ve);
});

test("refineWords falls back to Whisper's times when it hears nothing", () => {
  const db = loudness(makePcm(2, []), SR, HOP);
  const out = refineWords([{ i: 0, text: "ghost", start: 0.5, end: 0.9 }], db, HOP, -30);
  assert.equal(out[0].vs, 0.5);
  assert.equal(out[0].ve, 0.9);
});

const w = (i: number, text: string, vs: number, ve: number) => ({ i, text, start: vs, end: ve, vs, ve });

test("buildSegments shortens long pauses and keeps short ones", () => {
  const words = [w(0, "Hello", 1.0, 1.4), w(1, "there.", 1.5, 1.9), w(2, "Next", 4.0, 4.3), w(3, "bit", 4.4, 4.7)];
  const { segments, removed } = buildSegments(words);
  assert.deepEqual(removed, []);
  assert.deepEqual(segments, [
    { start: 0.93, end: 2.1 }, // padIn 0.07, sentence padOut 0.2
    { start: 3.93, end: 4.83 }, // padOut 0.13
  ]);
});

test("buildSegments removes fillers without clipping their neighbours", () => {
  const words = [w(0, "So,", 0.5, 0.8), w(1, "um,", 0.85, 1.2), w(2, "today", 1.24, 1.6)];
  const { segments, removed } = buildSegments(words);
  assert.deepEqual(removed, [1]);
  assert.equal(segments.length, 2);
  assert.ok(segments[0].end <= 0.84 + 1e-9, "first run stops before the um");
  assert.ok(segments[0].end >= 0.8, "and does not clip 'So'");
  assert.ok(segments[1].start >= 1.21 - 1e-9, "second run starts after the um");
  assert.ok(segments[1].start <= 1.24);
});

test("buildSegments drops retakes named by word index", () => {
  const words = [w(0, "It", 0, 0.2), w(1, "takes", 0.25, 0.5), w(2, "hours.", 0.55, 0.9), w(3, "It", 3, 3.2), w(4, "takes", 3.25, 3.5), w(5, "minutes.", 3.55, 4)];
  const { segments, removed } = buildSegments(words, { dropped: new Set([0, 1, 2]) });
  assert.deepEqual(removed, [0, 1, 2]);
  assert.deepEqual(segments, [{ start: 2.93, end: 4.2 }]);
});

test("buildSegments can keep fillers and respects the clip length", () => {
  const words = [w(0, "um", 0.1, 0.4), w(1, "end.", 0.5, 0.95)];
  const { segments, removed } = buildSegments(words, { removeFillers: false, duration: 1.0 });
  assert.deepEqual(removed, []);
  assert.deepEqual(segments, [{ start: 0.03, end: 1.0 }]);
});

test("buildSegments with every word removed keeps nothing", () => {
  const { segments } = buildSegments([w(0, "um", 0, 0.3), w(1, "uh", 0.5, 0.8)]);
  assert.deepEqual(segments, []);
});

test("isFiller ignores case and punctuation", () => {
  assert.ok(isFiller("Um,"));
  assert.ok(isFiller("uh."));
  assert.ok(!isFiller("umbrella"));
  assert.ok(!isFiller("a"));
});

test("parseWordRanges reads lists and ranges", () => {
  assert.deepEqual([...parseWordRanges("3, 7-9,12")], [3, 7, 8, 9, 12]);
  assert.throws(() => parseWordRanges("9-7"));
  assert.throws(() => parseWordRanges("x"));
});

import { findSilences } from "../lib/roughcut.ts";

test("findSilences reports long quiet stretches and ignores clicks", () => {
  // speech 0.5-1.0, a 20 ms click at 2.0, speech 3.0-3.5
  const db = loudness(makePcm(4, [[0.5, 1.0], [2.0, 2.02], [3.0, 3.5]]), SR, HOP);
  const out = findSilences(db, HOP, speechThreshold(db), { minLen: 0.4 });
  assert.equal(out.length, 3);
  assert.ok(Math.abs(out[0].end - 0.5) < 0.02);
  assert.ok(Math.abs(out[1].start - 1.0) < 0.02 && Math.abs(out[1].end - 3.0) < 0.02, "the click did not split the silence");
  assert.ok(Math.abs(out[2].start - 3.5) < 0.02);
});

test("buildSegments carves out a pause Whisper hid inside a stretched word", () => {
  // "today" is reported as 1.0-3.0 but the sound stops at 1.4 and resumes at 2.6.
  const words = [w(0, "So", 0.5, 0.9), w(1, "today", 1.0, 3.0), w(2, "we", 3.05, 3.3)];
  const { segments } = buildSegments(words, { silences: [{ start: 1.4, end: 2.6 }] });
  assert.deepEqual(segments, [
    { start: 0.43, end: 1.53 },
    { start: 2.53, end: 3.43 },
  ]);
});

test("buildSegments leaves short silences alone", () => {
  const words = [w(0, "So", 0.5, 0.9), w(1, "today", 1.0, 1.6)];
  const { segments } = buildSegments(words, { silences: [{ start: 0.9, end: 1.0 }] });
  assert.equal(segments.length, 1);
});

test("refineWords does not mistake the previous word's tail for this word's start", () => {
  // "graphics." really ends at 1.05; "Number" is reported from 1.0 but sounds at 1.5-1.9.
  const db = loudness(makePcm(3, [[0.5, 1.05], [1.5, 1.9]]), SR, HOP);
  const words = [
    { i: 0, text: "graphics.", start: 0.5, end: 1.0 },
    { i: 1, text: "Number", start: 1.0, end: 1.9 },
  ];
  const out = refineWords(words, db, HOP);
  assert.ok(Math.abs(out[1].vs - 1.5) < 0.03, `vs ${out[1].vs}`);
  assert.ok(Math.abs(out[1].ve - 1.9) < 0.03, `ve ${out[1].ve}`);
  assert.ok(Math.abs(out[0].ve - 1.05) < 0.03, `prev ve ${out[0].ve}`);
});

test("refineWords keeps a word whole across a short stop inside it", () => {
  // "edit": sound, an 80 ms closure, sound.
  const db = loudness(makePcm(2, [[0.5, 0.7], [0.78, 1.0]]), SR, HOP);
  const out = refineWords([{ i: 0, text: "edit", start: 0.5, end: 1.0 }], db, HOP);
  assert.ok(Math.abs(out[0].vs - 0.5) < 0.03, `vs ${out[0].vs}`);
});

test("refineWords follows a word's tail across a short stop", () => {
  // "graphics": Whisper ends it at 1.0, but after a 70 ms closure the final "s" runs to 1.25.
  const db = loudness(makePcm(3, [[0.5, 1.0], [1.07, 1.25], [1.8, 2.2]]), SR, HOP);
  const words = [
    { i: 0, text: "graphics.", start: 0.5, end: 1.0 },
    { i: 1, text: "Number", start: 1.0, end: 2.2 },
  ];
  const out = refineWords(words, db, HOP);
  assert.ok(Math.abs(out[0].ve - 1.25) < 0.03, `ve ${out[0].ve}`);
  assert.ok(Math.abs(out[1].vs - 1.8) < 0.03, `vs ${out[1].vs}`);
});
