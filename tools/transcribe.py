# /// script
# requires-python = ">=3.10,<3.13"
# dependencies = ["faster-whisper>=1.1"]
# ///
"""Transcribe a media file to word-level timestamps with faster-whisper.

Run through uv so nothing is installed into the system Python:

    uv run tools/transcribe.py <audio-or-video> <out.json> [--model M] [--language en] [--vocab FILE]

Writes {"model", "language", "duration", "words": [{"i", "text", "start", "end", "p"}]}.
Times are seconds in the source file. `p` is the model's confidence for the word.
"""

import argparse
import json
import subprocess
import sys
from pathlib import Path


def decode_audio(path: str):
    """Decode any media file to 16 kHz mono float32 with ffmpeg.

    faster-whisper's own decoder goes through PyAV, whose API has shifted
    between releases; ffmpeg is already required by the rest of the project.
    """
    import numpy as np

    proc = subprocess.run(
        ["ffmpeg", "-v", "error", "-nostdin", "-i", path, "-vn", "-ac", "1", "-ar", "16000", "-f", "s16le", "-"],
        capture_output=True,
    )
    if proc.returncode != 0:
        raise SystemExit(f"ffmpeg could not read {path}: {proc.stderr.decode(errors='replace').strip()}")
    if not proc.stdout:
        raise SystemExit(f"{path} has no audio track")
    return np.frombuffer(proc.stdout, dtype=np.int16).astype(np.float32) / 32768.0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("media")
    ap.add_argument("out")
    ap.add_argument("--model", default="large-v3-turbo")
    ap.add_argument("--language", default="en")
    ap.add_argument("--vocab", help="text file of names and terms the speaker uses, to bias spelling")
    args = ap.parse_args()

    from faster_whisper import WhisperModel

    # Whisper tidies speech by default and leaves out "um" and "uh". A prompt
    # written with those sounds in it makes it keep them, and the rough cut can
    # only remove a filler it can see.
    prompt = "Umm, let me think like, hmm... Okay, uh, here's what I'm, like, thinking."
    if args.vocab and Path(args.vocab).exists():
        terms = [t.strip() for t in Path(args.vocab).read_text().splitlines()]
        terms = [t for t in terms if t and not t.startswith("#")]
        if terms:
            prompt += " Names and terms: " + ", ".join(terms) + "."

    # CPU with int8 is the dependable path on Apple Silicon and runs a
    # one-minute clip in well under a minute on an M-series chip.
    model = WhisperModel(args.model, device="cpu", compute_type="int8")
    segments, info = model.transcribe(
        decode_audio(args.media),
        language=args.language,
        word_timestamps=True,
        initial_prompt=prompt,
        # Keep fillers and false starts in the text: the rough cut decides what
        # to remove, and it can only remove words it can see.
        condition_on_previous_text=False,
        vad_filter=False,
    )

    words = []
    for seg in segments:
        for w in seg.words or []:
            text = w.word.strip()
            if not text:
                continue
            words.append(
                {
                    "i": len(words),
                    "text": text,
                    "start": round(float(w.start), 3),
                    "end": round(float(w.end), 3),
                    "p": round(float(w.probability), 3),
                }
            )
        print(f"  {seg.end:7.1f}s  {seg.text.strip()}", file=sys.stderr)

    out = {
        "model": args.model,
        "language": info.language,
        "duration": round(float(info.duration), 3),
        "words": words,
    }
    Path(args.out).write_text(json.dumps(out, indent=1))
    print(f"{len(words)} words -> {args.out}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
