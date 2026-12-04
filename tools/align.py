#!/usr/bin/env python3
"""
Time the REAL lyrics of a song (lyrics.lrc) by lining them up with the singing.
Use this when you already know the correct words. It is better than
tools/transcribe.py, because the words come from your file and only the times
come from the audio.

Usage:
    python tools/align.py public/songs/<slug>/audio.mp3 public/songs/<slug>/lyrics.txt [--model medium]

lyrics.txt is plain text, one sung line per line. Lines in square brackets such
as [Chorus] or [Verse 1] are section labels and are skipped (they are kept in
the printout so you can see where sections start). Blank lines are skipped.

Writes public/songs/<slug>/lyrics.lrc and prints every line with its time and a
confidence mark:
    ok    most words of the line were heard at that time
    ~     few words heard; the time was estimated from the lines around it.
          Listen to these in the preview and fix the time by hand if needed.

How it works:
  1. Demucs separates the vocals from the music.
  2. The vocal track is split into phrases at the silences and faster-whisper
     transcribes each phrase with a time for every word.
  3. The words you gave are matched to the heard words in order (like a diff).
     Each line gets the time of its first matched word.

The heard words are saved next to the song as .words.json (git ignores it), so
running it again after fixing lyrics.txt takes seconds. Delete that file to
transcribe again.

Requires: pip install -r tools/requirements-lyrics.txt (CPU is fine; about 5 min per song)
"""
import argparse
import difflib
import json
import os
import re
import subprocess
import sys
import tempfile
import unicodedata

sys.stdout.reconfigure(line_buffering=True)  # show progress as it happens

import numpy as np
import soundfile as sf

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from transcribe import find_phrases  # noqa: E402

# Whisper often writes sung numbers as digits ("6, 7", "11"): turn them back
# into words so they match the lyrics.
NUMBERS = {str(i): w for i, w in enumerate(
    "zero one two three four five six seven eight nine ten eleven twelve thirteen "
    "fourteen fifteen sixteen seventeen eighteen nineteen twenty".split())}
NUMBERS.update({"30": "thirty", "40": "forty", "50": "fifty", "100": "hundred"})


def norm_words(text):
    """Lowercase words without punctuation: "Don’t look!" -> ["dont", "look"]."""
    text = unicodedata.normalize("NFKD", text).replace("’", "'").lower()
    text = re.sub(r"[—–-]", " ", text)
    out = []
    for w in re.findall(r"[a-z0-9']+", text):
        w = w.replace("'", "")
        if w:
            out.append(NUMBERS.get(w, w))
    return out


def similar(a, b):
    if a == b:
        return True
    if len(a) >= 3 and len(b) >= 3 and (a.startswith(b[:3]) or b.startswith(a[:3])):
        return difflib.SequenceMatcher(None, a, b).ratio() >= 0.6
    return False


def heard_words(audio, model_name, cache):
    if os.path.exists(cache):
        with open(cache) as f:
            return json.load(f)
    os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
    with tempfile.TemporaryDirectory() as tmp:
        print("1/3 Separating vocals with Demucs (a few minutes)...")
        subprocess.run([sys.executable, "-m", "demucs", "--two-stems=vocals", "-n", "htdemucs", "-d", "cpu",
                        "-o", tmp, audio], check=True)
        name = os.path.splitext(os.path.basename(audio))[0]
        vocals = os.path.join(tmp, "htdemucs", name, "vocals.wav")
        mono = os.path.join(tmp, "vocals16k.wav")
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", vocals, "-ac", "1", "-ar", "16000", mono], check=True)
        y, sr = sf.read(mono, dtype="float32")
        print("2/3 Finding sung phrases...")
        phrases = find_phrases(y, sr)
        print(f"    {len(phrases)} phrases")
        print(f"3/3 Listening with faster-whisper {model_name}...")
        from faster_whisper import WhisperModel
        model = WhisperModel(model_name, device="cpu", compute_type="int8")
        words = []
        for a, b in phrases:
            clip = y[int(a * sr):int(b * sr)]
            segs, _ = model.transcribe(clip, language="en", vad_filter=False, word_timestamps=True,
                                       condition_on_previous_text=False, beam_size=5)
            for s in segs:
                for w in s.words or []:
                    words.append({"w": w.word.strip(), "start": round(a + w.start, 2), "end": round(a + w.end, 2)})
                print(f"    [{a + s.start:6.2f}] {s.text.strip()}")
    with open(cache, "w") as f:
        json.dump(words, f, indent=0)
    return words


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("audio")
    ap.add_argument("lyrics", help="plain text lyrics, one line per sung line")
    ap.add_argument("--model", default="medium", help="faster-whisper model: medium or large-v3")
    args = ap.parse_args()
    song_dir = os.path.dirname(os.path.abspath(args.audio))
    out_path = os.path.join(song_dir, "lyrics.lrc")
    cache = os.path.join(song_dir, ".words.json")

    lines = []  # (section, text)
    section = ""
    with open(args.lyrics, encoding="utf-8") as f:
        for raw in f:
            s = raw.strip()
            if not s:
                continue
            if re.fullmatch(r"\[[^\]]*\]", s):
                section = s
                continue
            lines.append((section, s))
            section = ""

    heard = heard_words(args.audio, args.model, cache)
    # flatten heard words (one heard token may hold two words, e.g. "didn't-fart")
    hw, ht = [], []
    for w in heard:
        for p in norm_words(w["w"]):
            hw.append(p)
            ht.append(w["start"])

    lw, lline = [], []
    for li, (_, text) in enumerate(lines):
        for p in norm_words(text):
            lw.append(p)
            lline.append(li)

    # Dynamic-programming alignment (like a diff that allows near matches).
    n, m = len(lw), len(hw)
    INF = 10 ** 9
    cost = np.full((n + 1, m + 1), INF, dtype=np.int64)
    back = np.zeros((n + 1, m + 1), dtype=np.int8)
    cost[0, :] = np.arange(m + 1)
    cost[:, 0] = np.arange(n + 1) * 2
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            best, how = cost[i - 1, j] + 2, 1  # lyric word not heard
            if cost[i, j - 1] + 1 < best:
                best, how = cost[i, j - 1] + 1, 2  # extra heard word
            if similar(lw[i - 1], hw[j - 1]) and cost[i - 1, j - 1] < best:
                best, how = cost[i - 1, j - 1], 3  # match
            cost[i, j], back[i, j] = best, how
    match = {}
    i, j = n, m
    while i > 0 and j > 0:
        how = back[i, j]
        if how == 3:
            match[i - 1] = j - 1
            i, j = i - 1, j - 1
        elif how == 1:
            i -= 1
        else:
            j -= 1

    # time of each line = first matched word, minus the words sung before it
    times, conf = [], []
    for li in range(len(lines)):
        idx = [k for k in range(n) if lline[k] == li]
        got = [(k, match[k]) for k in idx if k in match]
        if got:
            k, j = got[0]
            t = ht[j] - 0.3 * (k - idx[0])  # roughly 0.3s per word skipped at the start
            times.append(max(0.0, t))
            conf.append("ok" if len(got) >= max(1, len(idx) // 2) else "~")
        else:
            times.append(None)
            conf.append("~")
    # fill lines that were not heard at all, evenly between their neighbours
    for li in range(len(times)):
        if times[li] is None:
            prev = next((times[k] for k in range(li - 1, -1, -1) if times[k] is not None), 0.0)
            nxt_k = next((k for k in range(li + 1, len(times)) if times[k] is not None), None)
            if nxt_k is None:
                times[li] = prev + 3.0
            else:
                gap = nxt_k - (li - 1)
                times[li] = prev + (times[nxt_k] - prev) / gap
    # keep times increasing
    for li in range(1, len(times)):
        if times[li] <= times[li - 1]:
            times[li] = times[li - 1] + 0.3
            conf[li] = "~"

    with open(out_path, "w", encoding="utf-8") as f:
        for t, (_, text) in zip(times, lines):
            f.write(f"[{int(t // 60):02d}:{t % 60:05.2f}]{text}\n")
    for t, c, (sec, text) in zip(times, conf, lines):
        if sec:
            print(f"          {sec}")
        print(f"  {c:2s} [{int(t // 60):02d}:{t % 60:05.2f}] {text}")
    unsure = conf.count("~")
    print(f"Wrote {out_path}  ({len(lines)} lines, {unsure} marked ~ to check by ear)")


if __name__ == "__main__":
    main()
