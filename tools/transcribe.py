#!/usr/bin/env python3
"""
Make a timed lyrics file (lyrics.lrc) from a song, entirely on this computer.

Usage:
    python tools/transcribe.py public/songs/<slug>/audio.mp3 [--model medium]

Writes public/songs/<slug>/lyrics.lrc. The words may have a few mistakes; that
is fine because lyrics are hidden unless a viewer presses the Lyrics button.
You can open lyrics.lrc in any text editor and fix words by hand. Keep the
[mm:ss.xx] time at the start of each line.

How it works (this recipe was tested on "Breathe Like the Breeze"):
  1. Demucs separates the vocals from the music.
  2. The vocal track is split into phrases at the silences.
  3. faster-whisper transcribes each phrase on its own (whole-song transcription
     skipped about half of the singing).

Requires: pip install -r tools/requirements-lyrics.txt   (CPU is fine; about 5-10 min per song)
The first run downloads models from huggingface.co and dl.fbaipublicfiles.com.
"""
import argparse
import os
import subprocess
import sys
import tempfile

import numpy as np
import soundfile as sf


def find_phrases(y, sr, thresh_db=-45.0, min_gap=0.35, min_len=0.4, pad=0.15, max_len=20.0):
    """Return (start, end) seconds of sung phrases, split at silences.

    A phrase longer than max_len seconds (a song whose backing vocals never stop)
    is cut again at its quietest moments, because Whisper skips words at the end
    of long clips."""
    hop = int(sr * 0.02)
    frames = len(y) // hop
    rms = np.array([np.sqrt(np.mean(y[i * hop:(i + 1) * hop] ** 2) + 1e-12) for i in range(frames)])
    db = 20 * np.log10(rms + 1e-12)
    voiced = db > thresh_db
    phrases, start, silent = [], None, 0
    gap_frames = int(min_gap / 0.02)
    for i, v in enumerate(voiced):
        if v:
            if start is None:
                start = i
            silent = 0
        elif start is not None:
            silent += 1
            if silent >= gap_frames:
                end = i - silent + 1
                if (end - start) * 0.02 >= min_len:
                    phrases.append((start * 0.02, end * 0.02))
                start, silent = None, 0
    if start is not None:
        phrases.append((start * 0.02, frames * 0.02))
    dur = len(y) / sr
    out = []
    for a, b in phrases:
        while b - a > max_len:
            lo, hi = int((a + max_len * 0.5) / 0.02), int((a + max_len) / 0.02)
            cut = (lo + int(np.argmin(db[lo:hi]))) * 0.02
            out.append((a, cut))
            a = cut
        out.append((a, b))
    return [(max(0, a - pad), min(dur, b + pad)) for a, b in out]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("audio")
    ap.add_argument("--model", default="medium", help="faster-whisper model: medium (faster) or large-v3 (more accurate)")
    args = ap.parse_args()
    os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
    out_path = os.path.join(os.path.dirname(os.path.abspath(args.audio)), "lyrics.lrc")

    with tempfile.TemporaryDirectory() as tmp:
        print("1/3 Separating vocals with Demucs (a few minutes)...")
        subprocess.run([sys.executable, "-m", "demucs", "--two-stems=vocals", "-n", "htdemucs", "-d", "cpu",
                        "-o", tmp, args.audio], check=True)
        name = os.path.splitext(os.path.basename(args.audio))[0]
        vocals = os.path.join(tmp, "htdemucs", name, "vocals.wav")
        mono = os.path.join(tmp, "vocals16k.wav")
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", vocals, "-ac", "1", "-ar", "16000", mono], check=True)
        y, sr = sf.read(mono, dtype="float32")

        print("2/3 Finding sung phrases...")
        phrases = find_phrases(y, sr)
        print(f"    {len(phrases)} phrases")

        print(f"3/3 Transcribing with faster-whisper {args.model}...")
        from faster_whisper import WhisperModel
        model = WhisperModel(args.model, device="cpu", compute_type="int8")
        lines = []
        for a, b in phrases:
            clip = y[int(a * sr):int(b * sr)]
            segs, _ = model.transcribe(clip, language="en", vad_filter=False, word_timestamps=True,
                                       condition_on_previous_text=False, beam_size=5)
            for s in segs:
                text = s.text.strip()
                if text:
                    start = a + (s.words[0].start if s.words else s.start)
                    lines.append((start, text))
                    print(f"    [{start:6.2f}] {text}")

    with open(out_path, "w") as f:
        for t, text in sorted(lines):
            f.write(f"[{int(t // 60):02d}:{t % 60:05.2f}]{text}\n")
    print(f"Wrote {out_path}")


if __name__ == "__main__":
    main()
