import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { splicePcm, writeWav, parseWav } from "../lib/media.ts";

test("splicePcm joins ranges to the exact sample count", () => {
  const pcm = new Int16Array(2000).fill(1000); // 1000 stereo frames
  const out = splicePcm(pcm, [
    [0, 100],
    [500, 700],
  ], { channels: 2, sampleRate: 1000, fade: 0.01 });
  assert.equal(out.length, 300 * 2);
  assert.equal(out[0], 1000, "the very start is not faded");
  assert.equal(out[out.length - 1], 1000, "the very end is not faded");
  assert.equal(out[99 * 2], 0, "the last sample before a join is silent");
  assert.equal(out[100 * 2], 0, "the first sample after a join is silent");
  assert.equal(out[150 * 2], 1000);
});

test("splicePcm pads with silence when a range runs past the audio", () => {
  const pcm = new Int16Array(100).fill(500); // 100 mono frames
  const out = splicePcm(pcm, [[90, 120]], { channels: 1, sampleRate: 1000, fade: 0 });
  assert.equal(out.length, 30);
  assert.equal(out[9], 500);
  assert.equal(out[10], 0);
});

test("writeWav and parseWav round-trip", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "ve-wav-"));
  try {
    const pcm = Int16Array.from({ length: 480 }, (_, i) => (i * 37) % 2000 - 1000);
    const file = path.join(dir, "a.wav");
    await writeWav(file, pcm, { sampleRate: 48000, channels: 2 });
    const back = parseWav(await readFile(file));
    assert.equal(back.sampleRate, 48000);
    assert.equal(back.channels, 2);
    assert.deepEqual([...back.pcm], [...pcm]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
