#!/usr/bin/env python3
"""Фоновая музыка для ролика-анонса: спокойный синтезированный пад.

Без внешних сэмплов и лицензий: всё считается синусами — аккорды Am–F–C–G,
мягкие арпеджио и низкий саб. Результат — announce/music.wav (44.1 кГц, стерео).

    python3 announce/make-music.py [длительность_сек]
"""
import sys
import wave

import numpy as np

SR = 44100
DUR = float(sys.argv[1]) if len(sys.argv) > 1 else 34.0
OUT = 'announce/music.wav'

# аккорды: (root_midi, [тоны])
CHORDS = [
    (57, [57, 60, 64]),   # A3  C4  E4  — Am
    (53, [53, 57, 60]),   # F3  A3  C4  — F
    (48, [48, 52, 55]),   # C3  E3  G3  — C
    (55, [55, 59, 62]),   # G3  B3  D4  — G
]


def midi_hz(m):
    return 440.0 * 2 ** ((m - 69) / 12)


def adsr(n, attack, release, sr=SR):
    env = np.ones(n)
    a = int(attack * sr)
    r = int(release * sr)
    if a:
        env[:a] = np.linspace(0, 1, a) ** 1.5
    if r:
        env[-r:] = np.linspace(1, 0, r) ** 1.5
    return env


def main():
    n = int(DUR * SR)
    t = np.arange(n) / SR
    left = np.zeros(n)
    right = np.zeros(n)

    chord_len = DUR / len(CHORDS)
    xfade = 1.2

    # --- пад: аккорды с перекрёстным затуханием
    for i, (root, tones) in enumerate(CHORDS):
        start = int(i * chord_len * SR)
        length = int((chord_len + xfade) * SR)
        end = min(n, start + length)
        seg_len = end - start
        if seg_len <= 0:
            continue
        tt = np.arange(seg_len) / SR
        seg = np.zeros(seg_len)
        for tone in tones:
            for detune in (-0.12, 0.0, 0.12):
                f = midi_hz(tone) * (1 + detune / 100)
                # мягкая атака тембра: два обертона
                seg += 0.30 * np.sin(2 * np.pi * f * tt)
                seg += 0.06 * np.sin(2 * np.pi * f * 2 * tt + 0.7)
        # медленное дыхание
        seg *= 1 + 0.06 * np.sin(2 * np.pi * 0.11 * tt + i)
        seg *= adsr(seg_len, 0.8, xfade + 0.2)
        # стерео-разведение: чуть разные фазы
        left[start:end] += seg * 0.9
        right[start:end] += seg * np.roll(np.linspace(0.85, 1.0, seg_len), 0)

    # --- саб: корень аккорда октавой ниже
    for i, (root, _) in enumerate(CHORDS):
        start = int(i * chord_len * SR)
        end = min(n, int((i + 1) * chord_len * SR))
        tt = np.arange(end - start) / SR
        sub = 0.35 * np.sin(2 * np.pi * midi_hz(root - 12) * tt)
        sub *= adsr(len(tt), 0.4, 0.5)
        left[start:end] += sub
        right[start:end] += sub

    # --- арпеджио: короткие «капли» по тонам аккорда
    rng = np.random.default_rng(7)
    step = 0.5
    k = 0
    while k * step < DUR - 0.5:
        chord = CHORDS[int((k * step) // chord_len) % len(CHORDS)]
        tone = chord[1][(k % 4) % len(chord[1])] + (12 if k % 8 in (3, 6) else 0)
        f = midi_hz(tone)
        start = int(k * step * SR)
        length = int(0.9 * SR)
        end = min(n, start + length)
        seg_len = end - start
        tt = np.arange(seg_len) / SR
        env = np.exp(-tt * 4.2)
        pluck = 0.13 * np.sin(2 * np.pi * f * tt) * env
        pan = 0.35 + 0.3 * rng.random()
        left[start:end] += pluck * (1 - pan)
        right[start:end] += pluck * pan
        k += 1

    # --- общая огибающая и нормализация
    master = adsr(n, 1.6, 2.4)
    left *= master
    right *= master
    peak = max(np.abs(left).max(), np.abs(right).max()) or 1.0
    gain = 0.89 / peak
    stereo = np.stack([left * gain, right * gain * 0.98], axis=1)
    pcm = (np.clip(stereo, -1, 1) * 32767).astype(np.int16)

    with wave.open(OUT, 'wb') as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())

    print(f'{OUT}: {DUR:.1f} с, {SR} Гц, пик {peak:.2f} → нормировано, {len(pcm)} сэмплов')


if __name__ == '__main__':
    main()
