// The HyperFrames project inside each video workspace (videos/<slug>/comp).
//
// index.html is shared: parts of it are written by hand (styles, punch-ins on
// the main timeline, sound effects) and parts are owned by the tools (the root
// size and length, the footage clip, one host per beat, the captions host).
// The tool-owned parts sit between `<!-- ve:NAME -->` markers and are the only
// thing `syncComp` rewrites, so hand edits survive every re-sync.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { exists } from "./store.ts";
import type { VideoPaths } from "./store.ts";
import { fpsString } from "./timeline.ts";
import type { BeatBound, Fps } from "./types.ts";

interface Size {
  width: number;
  height: number;
}

interface CompContext extends Size {
  duration: number;
  fps: Fps;
  /** The cut footage's shape, when it differs from the frame (letterboxed). */
  footage?: Size;
}

export interface Band extends Size {
  left: number;
  top: number;
}

/**
 * Where footage of another shape sits in the frame: as large as fits, centred
 * (a 16:9 shot in a 9:16 frame is a full-width band across the middle).
 * Null when the footage has the frame's shape and simply fills it.
 */
export function letterboxBand(frame: Size, footage: Size | undefined): Band | null {
  if (!footage || footage.width * frame.height === footage.height * frame.width) return null;
  const scale = Math.min(frame.width / footage.width, frame.height / footage.height);
  const even = (n: number): number => Math.round(n / 2) * 2;
  const width = Math.min(frame.width, even(footage.width * scale));
  const height = Math.min(frame.height, even(footage.height * scale));
  return { left: Math.round((frame.width - width) / 2), top: Math.round((frame.height - height) / 2), width, height };
}

const GSAP = "https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js";
const sec = (x: number): string => Number(x).toFixed(6).replace(/\.?0+$/, "") || "0";

function block(name: string, body: string): string {
  return `<!-- ve:${name} -->\n${body}\n      <!-- /ve:${name} -->`;
}

function replaceBlock(html: string, name: string, body: string): string {
  const re = new RegExp(`<!-- ve:${name} -->[\\s\\S]*?<!-- /ve:${name} -->`);
  if (!re.test(html)) {
    throw new Error(`comp/index.html has lost its "ve:${name}" markers. Restore the <!-- ve:${name} --> … <!-- /ve:${name} --> block (see lib/comp.ts) and run sync again.`);
  }
  return html.replace(re, () => block(name, body));
}

function rootTag({ width, height, duration, fps }: CompContext): string {
  return `    <div id="root" data-composition-id="main" data-start="0" data-duration="${sec(duration)}" data-fps="${fpsString(fps)}" data-width="${width}" data-height="${height}">`;
}

function footageTag({ duration }: Pick<CompContext, "duration">, keep = ""): string {
  return `        <video id="footage" class="clip" src="assets/footage.mp4" playsinline data-has-audio="true" data-start="0" data-duration="${sec(duration)}" data-track-index="0"${keep}></video>`;
}

/** Attributes on the footage tag that other tools own, which a re-sync must keep. */
const KEPT_FOOTAGE_ATTRIBUTES = [
  "data-color-grading", // the colour grade `hyperframes media-treatment` writes
  "data-fx-chain", // the voice treatment (EQ, compression) on the footage's sound
];

export function keptFootageAttributes(html: string): string {
  const block = /<!-- ve:footage -->([\s\S]*?)<!-- \/ve:footage -->/.exec(html)?.[1] ?? "";
  return KEPT_FOOTAGE_ATTRIBUTES.map((name) => new RegExp(`\\s${name}=("[^"]*"|'[^']*')`).exec(block)?.[0] ?? "").join("");
}

function beatHosts(beats: readonly BeatBound[], { width, height }: Size): string {
  if (!beats.length) return "      <!-- no beats yet: write storyboard.json, then run sync -->";
  return beats
    .map(
      (b) =>
        `      <div id="${b.id}" class="beat-host" data-beat="${b.id}" data-composition-id="${b.id}" data-composition-src="compositions/${b.id}.html" data-track-kind="graphics" data-start="${sec(b.start)}" data-duration="${sec(b.duration)}" data-track-index="1" data-width="${width}" data-height="${height}"></div>`,
    )
    .join("\n");
}

function captionsHost({ width, height, duration }: Omit<CompContext, "fps">, enabled: boolean): string {
  if (!enabled) return "      <!-- captions are off (captions.json) -->";
  return `      <div id="captions" data-composition-id="captions" data-composition-src="compositions/captions.html" data-track-kind="captions" data-start="0" data-duration="${sec(duration)}" data-track-index="2" data-width="${width}" data-height="${height}"></div>`;
}

function indexHtml(ctx: CompContext, beats: readonly BeatBound[], captionsOn: boolean): string {
  const { width, height } = ctx;
  const band = letterboxBand(ctx, ctx.footage);
  // Letterboxed footage sits in #band, which clips punch-ins on #stage to the shot's own edges.
  const footageCss = band
    ? `      /* The shot is letterboxed: #band is where it sits in the frame and clips it; punch-ins move #stage inside it. */
      #band { position: absolute; left: ${band.left}px; top: ${band.top}px; width: ${band.width}px; height: ${band.height}px; overflow: hidden; z-index: 1; }
      #stage { position: absolute; inset: 0; transform-origin: 50% 38%; }
      #footage { position: absolute; left: 0; top: 0; width: ${band.width}px; height: ${band.height}px; object-fit: cover; }`
    : `      /* The footage sits in #stage so punch-ins move the wrapper, never the <video>. */
      #stage { position: absolute; inset: 0; z-index: 1; transform-origin: 50% 38%; }
      #footage { position: absolute; left: 0; top: 0; width: ${width}px; height: ${height}px; object-fit: cover; }`;
  const stage = `      <div id="stage">
${block("footage", footageTag(ctx))}
      </div>`;
  return `<!doctype html>
<html lang="en" data-resolution="${width < height ? "portrait" : "landscape"}">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=${width}, height=${height}" />
    <script src="${GSAP}"></script>
    <style>
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body { margin: 0; width: ${width}px; height: ${height}px; overflow: hidden; background: #000; }
${footageCss}
      .beat-host { z-index: 2; }
      #captions { z-index: 3; }
    </style>
  </head>
  <body>
${block("root", rootTag(ctx))}
${band ? `      <div id="band">\n${stage}\n      </div>` : stage}
${block("beats", beatHosts(beats, ctx))}
${block("captions", captionsHost(ctx, captionsOn))}
      <!-- Sound effects: one <audio class="clip" id="sfx-…"> per hit, all on data-track-index="5". -->
    </div>
    <script>
      // Main timeline: punch-ins and other moves on #stage go here, timed in cut seconds.
      const tl = gsap.timeline({ paused: true });
      window.__timelines["main"] = tl;
    </script>
  </body>
</html>
`;
}

/** An empty scene for a beat that has no graphics yet. */
export function stubScene(id: string, { width, height }: Size): string {
  return `<template>
  <style>
    #root { position: absolute; inset: 0; }
  </style>
  <!-- Beat ${id}: nothing over the footage yet. When you add graphics, remove data-no-timeline
       and register a paused GSAP timeline as window.__timelines["${id}"]. Times are seconds from the start of this beat. -->
  <div id="root" data-composition-id="${id}" data-width="${width}" data-height="${height}" data-no-timeline></div>
</template>
`;
}

/**
 * Create the project if it is missing, then bring the tool-owned parts in
 * line with the current cut and storyboard. Returns what changed.
 */
export async function syncComp(
  p: VideoPaths,
  { width, height, duration, fps, footage, beats, captionsOn }: CompContext & { beats: readonly BeatBound[]; captionsOn: boolean },
): Promise<{ created: string[] }> {
  const ctx: CompContext = { width, height, duration, fps, footage };
  await mkdir(p.compScenes, { recursive: true });
  await mkdir(p.compAssets, { recursive: true });
  const created: string[] = [];

  let html: string;
  if (await exists(p.compIndex)) {
    html = await readFile(p.compIndex, "utf8");
    html = replaceBlock(html, "root", rootTag(ctx));
    html = replaceBlock(html, "footage", footageTag(ctx, keptFootageAttributes(html)));
    html = replaceBlock(html, "beats", beatHosts(beats, ctx));
    html = replaceBlock(html, "captions", captionsHost(ctx, captionsOn));
  } else {
    html = indexHtml(ctx, beats, captionsOn);
    created.push("index.html");
  }
  await writeFile(p.compIndex, html);

  const meta = path.join(p.comp, "hyperframes.json");
  if (!(await exists(meta))) {
    await writeFile(
      meta,
      JSON.stringify(
        {
          $schema: "https://hyperframes.heygen.com/schema/hyperframes.json",
          registry: "https://raw.githubusercontent.com/heygen-com/hyperframes/main/registry",
          paths: { blocks: "compositions", components: "compositions/components", assets: "assets" },
          media: { autoProxy: true },
        },
        null,
        2,
      ) + "\n",
    );
  }

  for (const b of beats) {
    const file = path.join(p.compScenes, `${b.id}.html`);
    if (!(await exists(file))) {
      await writeFile(file, stubScene(b.id, ctx));
      created.push(`compositions/${b.id}.html`);
    }
  }
  return { created };
}
