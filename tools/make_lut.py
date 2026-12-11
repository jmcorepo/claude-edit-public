"""Build a 3D .cube LUT that moves one footage's look toward a reference's.

Lightness: histogram matching in CIE L*, so the tone curve follows the
reference's distribution (dark room, deep shadows). Colour: mean and spread
transfer of a* and b* (warmth, tint), with the spread ratio clamped so the
look is shifted, not exaggerated. Usage:
  uv run --with numpy --with pillow python -I tools/make_lut.py <ref_frames_dir> <our_frames_dir> <out.cube> [size]
(frames: PNGs of the shot only, no letterbox, captions or overlays; ~20 from each video)
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image


def srgb_to_lab(rgb):
    c = np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)
    m = np.array([[0.4124564, 0.3575761, 0.1804375], [0.2126729, 0.7151522, 0.0721750], [0.0193339, 0.1191920, 0.9503041]])
    xyz = c @ m.T / np.array([0.95047, 1.0, 1.08883])
    f = np.where(xyz > (6 / 29) ** 3, np.cbrt(xyz), xyz / (3 * (6 / 29) ** 2) + 4 / 29)
    L = 116 * f[..., 1] - 16
    a = 500 * (f[..., 0] - f[..., 1])
    b = 200 * (f[..., 1] - f[..., 2])
    return np.stack([L, a, b], -1)


def lab_to_srgb(lab):
    L, a, b = lab[..., 0], lab[..., 1], lab[..., 2]
    fy = (L + 16) / 116
    fx = fy + a / 500
    fz = fy - b / 200
    f = np.stack([fx, fy, fz], -1)
    xyz = np.where(f > 6 / 29, f**3, 3 * (6 / 29) ** 2 * (f - 4 / 29)) * np.array([0.95047, 1.0, 1.08883])
    m = np.array([[3.2404542, -1.5371385, -0.4985314], [-0.9692660, 1.8760108, 0.0415560], [0.0556434, -0.2040259, 1.0572252]])
    c = np.clip(xyz @ m.T, 0, 1)
    return np.where(c <= 0.0031308, 12.92 * c, 1.055 * c ** (1 / 2.4) - 0.055)


def pixels(folder):
    arrs = [np.asarray(Image.open(p).convert("RGB"), dtype=np.float64).reshape(-1, 3) / 255 for p in sorted(Path(folder).glob("*.png"))]
    return srgb_to_lab(np.concatenate(arrs))


def main():
    ref_dir, ours_dir, out = sys.argv[1], sys.argv[2], Path(sys.argv[3])
    size = int(sys.argv[4]) if len(sys.argv) > 4 else 33
    ref, ours = pixels(ref_dir), pixels(ours_dir)

    # L*: quantile mapping from our distribution to the reference's.
    q = np.linspace(0, 100, 201)
    src_q, ref_q = np.percentile(ours[:, 0], q), np.percentile(ref[:, 0], q)
    src_q = np.maximum.accumulate(src_q + np.arange(len(src_q)) * 1e-6)

    stats = {}
    for k, name in ((1, "a"), (2, "b")):
        ratio = np.clip(ref[:, k].std() / max(ours[:, k].std(), 1e-6), 0.7, 1.4)
        stats[name] = (ours[:, k].mean(), ref[:, k].mean(), ratio)

    g = np.linspace(0, 1, size)
    # .cube order: red changes fastest, then green, then blue.
    bb, gg, rr = np.meshgrid(g, g, g, indexing="ij")
    grid = np.stack([rr, gg, bb], -1).reshape(-1, 3)
    lab = srgb_to_lab(grid)
    lab[:, 0] = np.interp(lab[:, 0], src_q, ref_q)
    for k, name in ((1, "a"), (2, "b")):
        mu_s, mu_r, ratio = stats[name]
        lab[:, k] = (lab[:, k] - mu_s) * ratio + mu_r
    rgb = lab_to_srgb(lab)

    lines = ['TITLE "match reference look"', f"LUT_3D_SIZE {size}", "DOMAIN_MIN 0 0 0", "DOMAIN_MAX 1 1 1"]
    lines += [f"{r:.6f} {g_:.6f} {b_:.6f}" for r, g_, b_ in rgb]
    out.write_text("\n".join(lines) + "\n")
    print(f"ours L* p10/p50/p90 = {np.percentile(ours[:,0],[10,50,90]).round(1)}  ref = {np.percentile(ref[:,0],[10,50,90]).round(1)}")
    print(f"a*: ours {stats['a'][0]:.1f} -> ref {stats['a'][1]:.1f} (x{stats['a'][2]:.2f});  b*: ours {stats['b'][0]:.1f} -> ref {stats['b'][1]:.1f} (x{stats['b'][2]:.2f})")
    print(f"wrote {out} ({size}^3)")


main()
