// Word-by-word captions: grouping (pure, tested) and the HyperFrames scene
// that shows them. The scene is generated, never hand-edited: change
// captions.json (the style) and run `ve captions` again.

import type { CaptionGroup, CaptionStyle, CutWord } from "./types.ts";

export const CAPTION_DEFAULTS: CaptionStyle = {
  enabled: true,
  maxWords: 3, // 2-3 reads as high energy, 3-5 conversational
  maxChars: 18,
  pauseBreak: 0.3, // a pause this long always starts a new group
  commaBreak: false, // a comma always starts a new group
  balance: false, // split a long phrase into near-equal groups instead of filling each one
  hold: 0.25, // how long a group may linger after its last word
  fontFamily: "Montserrat",
  fontSrc: "",
  fontWeight: 900,
  fontSize: 84,
  minFontSize: 48,
  maxWidth: 760,
  uppercase: true,
  punctuation: false,
  color: "#ffffff",
  activeColor: "#ffe14a", // the word being spoken
  stroke: "#000000",
  strokeWidth: 8,
  shadow: "0 6px 24px rgba(0,0,0,.55)",
  bottom: 700, // px from the bottom edge to the caption's bottom; 672 is the lowest every app leaves clear
  pop: true, // each word scales up slightly as it is spoken
  enterOffset: 0, // px a group starts above its place before gliding down into it
  enterDuration: 0.2,
};

/**
 * Split words into caption groups.
 * A group breaks at a sentence end, a real pause, or when it is full.
 * `quiet` is a list of [start, end) cut-time ranges where captions are hidden
 * (a beat whose graphic carries the words itself).
 */
export interface GroupOptions extends Partial<CaptionStyle> {
  /** [start, end) cut-time ranges where captions are hidden. */
  quiet?: readonly (readonly [number, number])[];
  /** Cut times where one kept piece meets the next: a caption's early start never reaches back across one. */
  joins?: readonly number[];
}

/** Words that read as unfinished at the end of a caption line, and natural at the start of one. */
const WEAK_ENDINGS = new Set(["a", "an", "the", "to", "of", "on", "in", "for", "with", "and", "or", "but", "just", "your", "my", "our", "their", "is", "are"]);

const lineChars = (texts: readonly string[]): number => texts.reduce((n, t) => n + t.length, 0) + Math.max(0, texts.length - 1);

/** Group sizes that fill each line up to the limits, in order. */
function fillSplit(texts: readonly string[], maxWords: number, maxChars: number): number[] {
  const sizes: number[] = [];
  let n = 0;
  for (let k = 0; k < texts.length; k++) {
    if (n && (n >= maxWords || lineChars(texts.slice(k - n, k + 1)) > maxChars)) {
      sizes.push(n);
      n = 0;
    }
    n++;
  }
  if (n) sizes.push(n);
  return sizes;
}

/**
 * Group sizes that split a phrase into even lines of about four words, never
 * ending a line on a word that leans on the next ("on a / bad offer") when a
 * nearby split avoids it. A small search over split points; phrases are short.
 */
function balancedSplit(texts: readonly string[], maxWords: number, maxChars: number): number[] {
  const n = texts.length;
  const ideal = Math.min(maxWords >= 4 ? maxWords - 1 : maxWords, n / Math.ceil(n / maxWords));
  const weak = (t: string): boolean => WEAK_ENDINGS.has(t.toLowerCase());
  const best: { cost: number; prev: number }[] = [{ cost: 0, prev: -1 }];
  for (let i = 1; i <= n; i++) {
    best[i] = { cost: Infinity, prev: -1 };
    for (let j = Math.max(0, i - maxWords); j < i; j++) {
      const size = i - j;
      if (size > 1 && lineChars(texts.slice(j, i)) > maxChars) continue;
      const cost = best[j]!.cost + 3 + (size - ideal) ** 2 + (i < n && weak(texts[i - 1]!) ? 6 : 0) - (j > 0 && weak(texts[j]!) ? 1 : 0);
      if (cost < best[i]!.cost) best[i] = { cost, prev: j };
    }
  }
  const sizes: number[] = [];
  for (let i = n; i > 0; i = best[i]!.prev) sizes.unshift(i - best[i]!.prev);
  return sizes;
}

interface WorkingGroup {
  words: { i: number; text: string; raw: string; start: number; end: number }[];
  start: number;
  end: number;
}

export function groupWords(words: readonly CutWord[], options: GroupOptions = {}): CaptionGroup[] {
  const o = { ...CAPTION_DEFAULTS, ...options };
  const quiet = options.quiet ?? [];
  const isQuiet = (t: number) => quiet.some(([a, b]) => t >= a && t < b);
  type GroupWord = WorkingGroup["words"][number];

  // Phrases: runs of words with no hard break inside (a sentence end, a real
  // pause, a hidden stretch, and a comma when the style breaks on commas).
  const phrases: GroupWord[][] = [];
  let phrase: GroupWord[] = [];
  const endPhrase = () => {
    if (phrase.length) phrases.push(phrase);
    phrase = [];
  };
  for (const w of words) {
    if (isQuiet((w.start + w.end) / 2)) {
      endPhrase();
      continue;
    }
    const text = displayText(w.text, o);
    if (!text) continue;
    const last = phrase[phrase.length - 1];
    // A lone short interjection ("No," "oh," "Crazy,") stays with what follows it.
    const interjection = phrase.length === 1 && last !== undefined && last.raw.replace(/\W/g, "").length <= 5;
    const comma = o.commaBreak && last !== undefined && /,["')\]]?$/.test(last.raw) && !interjection;
    if (last && (w.start - last.end >= o.pauseBreak || /[.!?]["')\]]?$/.test(last.raw) || comma)) endPhrase();
    phrase.push({ i: w.i, text, raw: w.text, start: w.start, end: w.end });
  }
  endPhrase();

  // Each phrase fills groups up to the word and character limits. Balanced, a
  // phrase that needs n groups splits into n near-equal ones ("it started with /
  // literal paper cards." rather than "it started with literal paper / cards.").
  const groups: WorkingGroup[] = [];
  for (const p of phrases) {
    const sizes = o.balance ? balancedSplit(p.map((w) => w.text), o.maxWords, o.maxChars) : fillSplit(p.map((w) => w.text), o.maxWords, o.maxChars);
    let k = 0;
    for (const n of sizes) {
      groups.push({ words: p.slice(k, k + n), start: 0, end: 0 });
      k += n;
    }
  }

  // A group shows a touch before its first word. When its first word starts on
  // a cut (within a few frames after it), it changes on the cut instead, so the
  // old shot never flashes the new words and the new shot never opens on the old ones.
  // The cut time is rounded down, so the cut's own frame already shows it.
  const joins = options.joins ?? [];
  const showAt = (wordStart: number) => {
    // Word times are rounded to the millisecond, so a word can read a hair before the cut it starts on.
    const cut = joins.find((j) => j > wordStart - 0.1 && j <= wordStart + 0.005);
    return cut !== undefined ? Math.floor(cut * 1000) / 1000 : round3(Math.max(0.1, wordStart - 0.04));
  };
  for (let k = 0; k < groups.length; k++) {
    const g = groups[k]!;
    const next = groups[k + 1];
    g.start = showAt(g.words[0]!.start);
    const lastEnd = g.words[g.words.length - 1]!.end;
    let end = lastEnd + o.hold;
    if (next) end = Math.min(end, showAt(next.words[0]!.start));
    for (const [a] of quiet) if (a > lastEnd - 0.01 && a < end) end = a;
    g.end = round3(Math.max(end, g.start + 0.12));
  }
  return groups.map((g, k) => ({
    id: `cg${k}`,
    start: g.start,
    end: g.end,
    words: g.words.map(({ i, text, start, end }) => ({ i, text, start, end })),
  }));
}

/** Strip the punctuation captions do not show (unless the style keeps it) and apply the case. */
export function displayText(text: string, o: Pick<CaptionStyle, "uppercase"> & Partial<Pick<CaptionStyle, "punctuation">> = CAPTION_DEFAULTS): string {
  const t = o.punctuation ? text.trim() : text.replace(/^["'(\[]+/, "").replace(/[.,;:!?"')\]]+$/, "");
  return o.uppercase ? t.toUpperCase() : t;
}

const esc = (s: unknown): string => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * The captions scene. Groups are plain layers driven by one timeline: each is
 * shown at its start, killed hard at its end, and the spoken word is lit while
 * it is said. Nothing here depends on wall-clock time, so renders are exact.
 */
export function captionsScene(groups: readonly CaptionGroup[], style: Partial<CaptionStyle>, { width, height, duration }: { width: number; height: number; duration: number }): string {
  const o = { ...CAPTION_DEFAULTS, ...style };
  const data = groups.map((g) => ({ id: g.id, s: g.start, e: g.end, w: g.words.map((w) => [w.start, w.end]) }));
  const layers = groups
    .map((g) => {
      const words = g.words.map((w, k) => `<span class="cw" id="${g.id}-w${k}">${esc(w.text)}</span>`).join(" ");
      return `    <div class="cg" id="${g.id}"><div class="cg-line" id="${g.id}-line">${words}</div></div>`;
    })
    .join("\n");
  return `<template>
  <!-- Generated by \`ve captions\` from assets/words.json and captions.json. Do not edit: change the style file and run it again. -->
  <style>${o.fontSrc ? `\n    @font-face { font-family: "${o.fontFamily}"; src: ${o.fontSrc}; font-weight: ${o.fontWeight}; }` : ""}
    #root { position: absolute; inset: 0; pointer-events: none; }
    .cg {
      position: absolute; left: 0; right: 0; bottom: ${o.bottom}px;
      text-align: center; opacity: 0; visibility: hidden; overflow: visible;
    }
    .cg-line {
      display: inline-block; max-width: ${o.maxWidth}px; overflow: visible;
      font-family: "${o.fontFamily}", sans-serif; font-weight: ${o.fontWeight}; font-size: ${o.fontSize}px;
      line-height: 1.08; letter-spacing: -0.01em; color: ${o.color};
      -webkit-text-stroke: ${o.strokeWidth}px ${o.stroke}; paint-order: stroke fill;
      text-shadow: ${o.shadow};
    }
    .cw { display: inline-block; white-space: nowrap; margin: 0 ${o.pop ? "0.11em" : "0"}; }
  </style>
  <div id="root" data-composition-id="captions" data-width="${width}" data-height="${height}" data-layout-allow-overlap>
${layers}
  </div>
  <script>
    (() => {
      const GROUPS = ${JSON.stringify(data)};
      const STYLE = ${JSON.stringify({ fontFamily: o.fontFamily, fontWeight: o.fontWeight, fontSize: o.fontSize, minFontSize: o.minFontSize, maxWidth: o.maxWidth, color: o.color, activeColor: o.activeColor, pop: o.pop, enterOffset: o.enterOffset, enterDuration: o.enterDuration })};
      const tl = gsap.timeline({ paused: true });
      const fit = window.__hyperframes && window.__hyperframes.fitTextFontSize;
      for (const g of GROUPS) {
        const el = document.getElementById(g.id);
        const line = document.getElementById(g.id + "-line");
        if (fit) {
          // Leave room for the spoken word to scale up without touching the edges.
          const r = fit(line.textContent, { fontFamily: STYLE.fontFamily, fontWeight: STYLE.fontWeight, maxWidth: STYLE.pop ? STYLE.maxWidth / 1.08 : STYLE.maxWidth, baseFontSize: STYLE.fontSize, minFontSize: STYLE.minFontSize });
          if (r && r.fontSize) line.style.fontSize = Math.min(STYLE.fontSize, r.fontSize) + "px";
        }
        tl.set(el, { visibility: "visible", opacity: 1 }, g.s);
        // A group can arrive a few px high and glide down into place, as it appears; it leaves with a cut.
        if (STYLE.enterOffset) tl.fromTo(line, { y: -STYLE.enterOffset }, { y: 0, duration: STYLE.enterDuration, ease: "sine.out" }, g.s);
        g.w.forEach(([ws, we], k) => {
          const word = document.getElementById(g.id + "-w" + k);
          tl.set(word, { color: STYLE.activeColor }, ws);
          if (STYLE.pop) {
            tl.fromTo(word, { scale: 0.92 }, { scale: 1.08, duration: 0.1, ease: "back.out(2.5)" }, ws);
            tl.to(word, { scale: 1, duration: 0.12, ease: "power2.out" }, Math.max(ws + 0.1, we));
          }
          tl.set(word, { color: STYLE.color }, Math.max(ws + 0.06, we));
        });
        tl.set(el, { opacity: 0, visibility: "hidden" }, g.e);
      }
      tl.set({}, {}, ${Number(duration).toFixed(4)});
      window.__timelines["captions"] = tl;
    })();
  </script>
</template>
`;
}

const round3 = (x: number): number => Math.round(x * 1000) / 1000;
