#!/usr/bin/env python3
"""
Analyse a song's audio so the visuals can pulse on the beat and swell with loudness.

Usage:
    python tools/analyze.py public/songs/<slug>/audio.mp3

Writes public/songs/<slug>/analysis.json next to the audio file, containing:
    duration  - song length in seconds
    tempo     - estimated BPM
    rate      - samples per second of the curves below (30)
    energy    - overall loudness curve, 0..1
    bass      - low frequency (kick / bass) curve, 0..1
    treble    - high frequency (hats / shimmer) curve, 0..1
    beats     - list of beat times in seconds
    onsets    - list of strong hit times in seconds (accents)

It also prints a rough loudness map of the song (one row per 5 seconds) to help
you see where the quiet verses and loud choruses are when writing song.json.

Requires: pip install -r tools/requirements.txt
"""
import json
import os
import sys

import numpy as np
import librosa

RATE = 30  # curve samples per second


def norm(curve):
    """Scale a curve to 0..1 using robust percentiles, so one spike does not flatten everything."""
    lo = np.percentile(curve, 5)
    hi = np.percentile(curve, 97)
    if hi - lo < 1e-9:
        return np.zeros_like(curve)
    return np.clip((curve - lo) / (hi - lo), 0, 1)


def smooth(curve, n):
    if n <= 1:
        return curve
    k = np.hanning(n * 2 + 1)
    k /= k.sum()
    return np.convolve(curve, k, mode="same")


def resample(curve, src_rate, n_out):
    src_t = np.arange(len(curve)) / src_rate
    out_t = np.arange(n_out) / RATE
    return np.interp(out_t, src_t, curve)


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    path = sys.argv[1]
    out_path = os.path.join(os.path.dirname(os.path.abspath(path)), "analysis.json")

    y, sr = librosa.load(path, sr=22050, mono=True)
    duration = len(y) / sr
    hop = 512
    frame_rate = sr / hop
    n_out = int(np.ceil(duration * RATE))

    # Loudness
    rms = librosa.feature.rms(y=y, hop_length=hop)[0]
    energy = norm(smooth(rms, 4))

    # Frequency bands
    S = np.abs(librosa.stft(y, n_fft=2048, hop_length=hop))
    freqs = librosa.fft_frequencies(sr=sr, n_fft=2048)
    bass = S[(freqs >= 30) & (freqs < 160)].mean(axis=0)
    treble = S[(freqs >= 4000) & (freqs < 11000)].mean(axis=0)
    bass = norm(smooth(bass, 2))
    treble = norm(smooth(treble, 2))

    # Beats and onsets
    onset_env = librosa.onset.onset_strength(y=y, sr=sr, hop_length=hop)
    tempo, beat_frames = librosa.beat.beat_track(onset_envelope=onset_env, sr=sr, hop_length=hop)
    beats = librosa.frames_to_time(beat_frames, sr=sr, hop_length=hop)
    onset_frames = librosa.onset.onset_detect(onset_envelope=onset_env, sr=sr, hop_length=hop, backtrack=False)
    strengths = onset_env[onset_frames]
    strong = onset_frames[strengths > np.percentile(strengths, 70)] if len(strengths) else onset_frames
    onsets = librosa.frames_to_time(strong, sr=sr, hop_length=hop)

    data = {
        "version": 1,
        "duration": round(float(duration), 3),
        "tempo": round(float(np.atleast_1d(tempo)[0]), 2),
        "rate": RATE,
        "energy": [round(float(v), 3) for v in resample(energy, frame_rate, n_out)],
        "bass": [round(float(v), 3) for v in resample(bass, frame_rate, n_out)],
        "treble": [round(float(v), 3) for v in resample(treble, frame_rate, n_out)],
        "beats": [round(float(b), 3) for b in beats],
        "onsets": [round(float(o), 3) for o in onsets],
    }
    with open(out_path, "w") as f:
        json.dump(data, f, separators=(",", ":"))

    print(f"Wrote {out_path}")
    print(f"Duration {data['duration']}s, tempo {data['tempo']} BPM, {len(beats)} beats, {len(onsets)} accents")
    print("\nLoudness map (each row is 5 seconds, longer bar = louder):")
    e = np.array(data["energy"])
    for start in range(0, int(duration), 5):
        seg = e[start * RATE:(start + 5) * RATE]
        if len(seg) == 0:
            continue
        lvl = float(seg.mean())
        print(f"  {start // 60}:{start % 60:02d}  {'#' * int(round(lvl * 40)):<40} {lvl:.2f}")


if __name__ == "__main__":
    main()
