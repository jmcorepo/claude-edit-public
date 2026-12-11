import test from "node:test";
import assert from "node:assert/strict";
import { CAPTION_DEFAULTS, captionsScene, displayText, groupWords } from "../lib/captions.ts";

test("displayText strips punctuation by default", () => {
  assert.equal(displayText("Surprisingly,", { uppercase: false }), "Surprisingly");
  assert.equal(displayText("right?", { uppercase: true }), "RIGHT");
});

test("displayText keeps the speaker's punctuation when the style asks", () => {
  assert.equal(displayText("Surprisingly,", { uppercase: false, punctuation: true }), "Surprisingly,");
  assert.equal(displayText(" right?", { uppercase: false, punctuation: true }), "right?");
});

test("groupWords carries kept punctuation into the caption text", () => {
  const words = [
    { i: 0, text: "Crazy,", start: 0.2, end: 0.5 },
    { i: 1, text: "right?", start: 0.55, end: 0.8 },
  ] as never;
  const [g] = groupWords(words, { uppercase: false, punctuation: true, maxWords: 5, maxChars: 30 });
  assert.deepEqual(g!.words.map((w) => w.text), ["Crazy,", "right?"]);
});

const size = { width: 1080, height: 1920, duration: 2 };

test("captionsScene declares a font face only when the style gives a source", () => {
  assert.doesNotMatch(captionsScene([], CAPTION_DEFAULTS, size), /@font-face/);
  const html = captionsScene([], { ...CAPTION_DEFAULTS, fontFamily: "Avenir Next", fontSrc: "local('Avenir Next')", fontWeight: 400 }, size);
  assert.match(html, /@font-face \{ font-family: "Avenir Next"; src: local\('Avenir Next'\); font-weight: 400; \}/);
});

const say = (text: string, from = 0, step = 0.3) =>
  text.split(" ").map((t, i) => ({ i, text: t, start: from + i * step, end: from + i * step + 0.25 })) as never;
const lines = (gs: { words: { text: string }[] }[]) => gs.map((g) => g.words.map((w) => w.text).join(" "));

test("groupWords fills each group to the limit by default", () => {
  const gs = groupWords(say("it started with literal paper cards."), { uppercase: false, punctuation: true, maxWords: 5, maxChars: 40 });
  assert.deepEqual(lines(gs), ["it started with literal paper", "cards."]);
});

test("balanced groups split a phrase evenly", () => {
  const gs = groupWords(say("it started with literal paper cards."), { uppercase: false, punctuation: true, maxWords: 5, maxChars: 40, balance: true });
  assert.deepEqual(lines(gs), ["it started", "with literal paper cards."]);
});

test("commaBreak starts a new group after a comma", () => {
  const gs = groupWords(say("Surprisingly, it started with paper cards."), { uppercase: false, punctuation: true, maxWords: 5, maxChars: 40, commaBreak: true, balance: true });
  assert.deepEqual(lines(gs), ["Surprisingly,", "it started with paper cards."]);
});

test("words are not padded apart unless they pop", () => {
  assert.match(captionsScene([], { ...CAPTION_DEFAULTS, pop: false }, size), /\.cw \{[^}]*margin: 0 0;/);
  assert.match(captionsScene([], { ...CAPTION_DEFAULTS, pop: true }, size), /\.cw \{[^}]*margin: 0 0\.11em;/);
});

test("a short interjection before a comma stays with what follows", () => {
  const gs = groupWords(say("Crazy, right? No, not really."), { uppercase: false, punctuation: true, maxWords: 5, maxChars: 40, commaBreak: true, balance: true });
  assert.deepEqual(lines(gs), ["Crazy, right?", "No, not really."]);
});

test("balanced groups do not end on a word that leans on the next", () => {
  const gs = groupWords(say("Having more tools on a bad offer just means you're paying more and keep less."), { uppercase: false, punctuation: true, maxWords: 5, maxChars: 40, balance: true });
  for (const l of lines(gs).slice(0, -1)) assert.doesNotMatch(l, / (a|on|just|and)$/, l);
  assert.equal(lines(gs).join(" "), "Having more tools on a bad offer just means you're paying more and keep less.");
});

test("captions can glide down into place as each group appears", () => {
  const groups = [{ id: "cg0", start: 1, end: 2, words: [{ i: 0, text: "Hi", start: 1, end: 1.5 }] }];
  assert.match(captionsScene(groups, CAPTION_DEFAULTS, size), /"enterOffset":0,/, "by default a group just appears");
  const html = captionsScene(groups, { ...CAPTION_DEFAULTS, enterOffset: 7, enterDuration: 0.18 }, size);
  assert.match(html, /"enterOffset":7,"enterDuration":0\.18/);
  assert.match(html, /tl\.fromTo\(line, \{ y: -STYLE\.enterOffset \}, \{ y: 0, duration: STYLE\.enterDuration/);
});

test("a caption's early start never reaches back across a cut", () => {
  const words = [
    { i: 0, text: "show", start: 0.5, end: 0.9 },
    { i: 1, text: "it.", start: 0.95, end: 1.2 },
    { i: 2, text: "So", start: 1.355, end: 1.4 },
    { i: 3, text: "people", start: 1.45, end: 1.7 },
  ] as never;
  const o = { uppercase: false, punctuation: true, maxWords: 5, maxChars: 30 };
  // Without the cut, the second caption shows 0.04 s before its first word.
  assert.deepEqual(groupWords(words, o).map((g) => [g.start, g.end]), [[0.46, 1.315], [1.315, 1.95]]);
  // A cut at 1.3527 s (frame 40.5 at 29.97 fps) falls inside that lead: the caption waits for the cut,
  // and the time is rounded down so the cut's own frame already shows it.
  assert.deepEqual(groupWords(words, { ...o, joins: [1.35268] }).map((g) => [g.start, g.end]), [[0.46, 1.352], [1.352, 1.95]]);
  // Word times are rounded, so a word can read a hair before the cut it starts on: still the cut.
  const rounded = [{ i: 0, text: "there?", start: 3.1, end: 3.4 }, { i: 1, text: "Surprisingly,", start: 3.57, end: 3.93 }] as never;
  assert.deepEqual(groupWords(rounded, { ...o, joins: [3.5702] }).map((g) => [g.start, g.end]), [[3.06, 3.57], [3.57, 4.18]]);
  // A word that starts a frame or two after the cut still changes the caption on the cut itself.
  const late = [{ i: 0, text: "gone.", start: 21.5, end: 21.9 }, { i: 1, text: "takes", start: 22.13, end: 22.4 }] as never;
  assert.deepEqual(groupWords(late, { ...o, joins: [22.0887] }).map((g) => [g.start, g.end]), [[21.46, 22.088], [22.088, 22.65]]);
  // A cut well before the word, or after it, changes nothing.
  assert.deepEqual(groupWords(words, { ...o, joins: [1.2, 1.37] }).map((g) => [g.start, g.end]), [[0.46, 1.315], [1.315, 1.95]]);
});
