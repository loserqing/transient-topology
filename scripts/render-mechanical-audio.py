#!/usr/bin/env python3
"""Render original, reproducible dry abstract textures using only Python's standard library.

No recordings, musical scales, downloaded samples, or model-generated audio are used.
Run from any directory: python3 scripts/render-mechanical-audio.py
"""

from array import array
import hashlib
import json
import math
from pathlib import Path
import random
import sys
import wave


ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "public" / "audio"
RATE = 48000
TAU = math.tau


def noise(count, seed):
    rng = random.Random(seed)
    return array("d", (rng.uniform(-1.0, 1.0) for _ in range(count)))


def lowpass(source, cutoff, cyclic=False):
    alpha = 1.0 - math.exp(-TAU * cutoff / RATE)
    state = 0.0
    if cyclic:
        # One complete cycle warms the filter into its periodic steady state.
        for value in source:
            state += alpha * (value - state)
    result = array("d")
    for value in source:
        state += alpha * (value - state)
        result.append(state)
    return result


def band(source, lo, hi, cyclic=False):
    upper = lowpass(source, hi, cyclic)
    lower = lowpass(source, lo, cyclic)
    return array("d", (a - b for a, b in zip(upper, lower)))


def unit_rms(source):
    rms = math.sqrt(sum(x * x for x in source) / len(source))
    return array("d", (x / max(rms, 1e-9) for x in source))


def silence(duration):
    return array("d", [0.0]) * round(duration * RATE)


def admission():
    """A dry split and dragged edge, without a pitched impact or alert contour."""
    result = silence(.68)
    coarse = unit_rms(band(noise(len(result), 26101501), 180, 3200))
    edge = unit_rms(band(noise(len(result), 26101502), 1100, 4700))
    body = unit_rms(band(noise(len(result), 26101503), 135, 530))
    for i in range(len(result)):
        t = i / RATE
        # Unequal cuts leave air between fractured rubbing surfaces.
        first = (1 - math.exp(-t / .002)) * math.exp(-t / .044)
        after = max(0, t - .107)
        second = (1 - math.exp(-after / .008)) * math.exp(-after / .073)
        scrape = max(0, t - .245)
        tail = (1 - math.exp(-scrape / .014)) * math.exp(-scrape / .054)
        result[i] = .57 * coarse[i] * first + .33 * edge[i] * second + .26 * body[i] * tail
    return result


def permit():
    """An almost incidental grit, never a notification click or musical note."""
    result = silence(.12)
    rough = unit_rms(band(noise(len(result), 26101504), 680, 3300))
    for i in range(len(result)):
        t = i / RATE
        envelope = (1 - math.exp(-t / .0018)) * math.exp(-t / .009)
        result[i] = rough[i] * envelope
    return result


def plate():
    """Short split scrape, shaped as an excitation for a physical sheet."""
    result = silence(.24)
    coarse = unit_rms(band(noise(len(result), 26110601), 160, 2500))
    fine = unit_rms(band(noise(len(result), 26110602), 950, 3700))
    for i in range(len(result)):
        t = i / RATE
        first = (1 - math.exp(-t / .006)) * math.exp(-t / .042)
        after = max(0, t - .063)
        second = (1 - math.exp(-after / .004)) * math.exp(-after / .026)
        result[i] = first * coarse[i] * (.68 + .32 * math.sin(TAU * 53 * t)) + .48 * second * fine[i]
    return result


def dissolve():
    """An erasing scrape that contracts into silence rather than a release effect."""
    result = silence(1.26)
    edge = unit_rms(band(noise(len(result), 26101505), 520, 2400))
    under = unit_rms(band(noise(len(result), 26101506), 160, 640))
    for i in range(len(result)):
        t = i / RATE
        envelope = (1 - math.exp(-t / .027)) * math.exp(-t / .17)
        roughness = .67 + .18 * math.sin(TAU * (43 * t + 21 * t * t))
        result[i] = envelope * (.69 * edge[i] * roughness + .31 * under[i])
    return result


def drive():
    """Taut, narrow rubbing with long gaps, no motor floor or sub-bass hum."""
    duration = 8.4
    result = silence(duration)
    dry = unit_rms(band(noise(len(result), 26101507), 170, 690, cyclic=True))
    edge = unit_rms(band(noise(len(result), 26101508), 650, 1180, cyclic=True))
    for i in range(len(result)):
        t = i / RATE
        fold = max(0, math.sin(TAU * (t / duration + .13))) ** 4
        strain = .11 + .89 * fold
        irregular = .7 + .19 * math.sin(TAU * 37 * t / duration) + .11 * math.sin(TAU * 83 * t / duration)
        result[i] = strain * (.85 * dry[i] + .15 * edge[i] * irregular)
    return result


def circular_contacts(duration, count, seed, length_range, cutoff):
    """Seeded irregular micro-contacts whose tails wrap across the loop seam."""
    result = silence(duration)
    rng = random.Random(seed)
    for n in range(count):
        onset = rng.uniform(0, duration)
        start = round(onset * RATE)
        length = round(rng.uniform(*length_range) * RATE)
        contact = band(noise(length, seed + n + 101), 145, cutoff)
        strength = rng.uniform(.28, 1.0)
        attack = rng.uniform(.0015, .0035)
        decay = rng.uniform(.009, .023)
        for i in range(length):
            t = i / RATE
            envelope = (1 - math.exp(-t / attack)) * math.exp(-t / decay)
            # Cosine tail removes the individual grain's finite-buffer edge.
            tail = .5 + .5 * math.cos(math.pi * i / max(length - 1, 1))
            result[(start + i) % len(result)] += strength * contact[i] * envelope * tail
    return result


def gear():
    """Uneven clustered contact against a sparse, papery friction field."""
    duration = 7.1
    result = silence(duration)
    friction = unit_rms(band(noise(len(result), 26101509), 360, 2300, cyclic=True))
    contacts = unit_rms(circular_contacts(duration, 53, 26101510, (.016, .073), 4100))
    for i in range(len(result)):
        t = i / RATE
        cluster = max(0, math.sin(TAU * (3 * t / duration + .21))) ** 6
        thin = .5 + .5 * math.sin(TAU * (t / duration + .43))
        result[i] = .18 * friction[i] * thin * thin + .82 * contacts[i] * (.025 + .975 * cluster)
    return array("d", (math.tanh(value * 1.8) for value in result))


def grain():
    """Tiny brittle splits with empty space, no regular electrical chatter."""
    duration = 9.3
    result = circular_contacts(duration, 37, 26101511, (.009, .045), 5200)
    result = unit_rms(band(result, 980, 4800, cyclic=True))
    dust = unit_rms(band(noise(len(result), 26101512), 1500, 4200, cyclic=True))
    for i in range(len(result)):
        t = i / RATE
        aperture = max(0, math.sin(TAU * (2 * t / duration + .14))) ** 8
        result[i] = .96 * result[i] * (.035 + .965 * aperture) + .012 * dust[i] * aperture
    return array("d", (math.tanh(value * 1.4) for value in result))


def prepare(source, peak, loop=False):
    # PCM has generous peak headroom; remove DC before short outer safety ramps.
    mean = sum(source) / len(source)
    result = array("d", (x - mean for x in source))
    ramp = round((.014 if loop else .004) * RATE)
    for i in range(ramp):
        weight = .5 - .5 * math.cos(math.pi * i / (ramp - 1))
        result[i] *= weight
        result[-1 - i] *= weight
    gain = peak / max(abs(x) for x in result)
    return array("d", (x * gain for x in result))


def db(value):
    return round(20 * math.log10(max(value, 1e-12)), 2)


def write(name, source, peak, loop=False):
    prepared = prepare(source, peak, loop)
    pcm = array("h", (round(max(-1., min(1., x)) * 32767) for x in prepared))
    if sys.byteorder != "little":
        pcm.byteswap()
    path = OUT / f"topology-{name}.wav"
    with wave.open(str(path), "wb") as output:
        output.setnchannels(1)
        output.setsampwidth(2)
        output.setframerate(RATE)
        output.writeframes(pcm.tobytes())
    # Analyze actual quantized samples instead of only the floating point precursor.
    with wave.open(str(path), "rb") as input_file:
        actual = array("h", input_file.readframes(input_file.getnframes()))
    if sys.byteorder != "little":
        actual.byteswap()
    actual = [x / 32768.0 for x in actual]
    rms = math.sqrt(sum(x * x for x in actual) / len(actual))
    difference_rms = math.sqrt(sum((b - a) ** 2 for a, b in zip(actual, actual[1:])) / (len(actual) - 1))
    boundary = abs(actual[0] - actual[-1])
    output = {
        "file": str(path.relative_to(ROOT)),
        "durationSeconds": len(actual) / RATE,
        "sampleRate": RATE,
        "channels": 1,
        "pcmBits": 16,
        "bytes": path.stat().st_size,
        "peakDbFS": db(max(abs(x) for x in actual)),
        "rmsDbFS": db(rms),
        "dcOffset": round(sum(actual) / len(actual), 9),
        "clippedSamples": sum(abs(x) >= 32767 / 32768 for x in actual),
        "firstSample": actual[0],
        "lastSample": actual[-1],
        "loop": loop,
        "seamStep": round(boundary, 8),
        "seamStepOverOrdinaryStepRms": round(boundary / max(difference_rms, 1e-12), 3),
        "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
    }
    return output


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    results = [
        write("admission", admission(), .72),
        write("permit", permit(), .48),
        write("plate", plate(), .7),
        write("dissolve", dissolve(), .62),
        write("drive", drive(), .53, loop=True),
        write("gear", gear(), .57, loop=True),
        write("grain", grain(), .46, loop=True),
    ]
    # Analysis goes to stdout. Re-rendering never accumulates process files.
    print(json.dumps({"source": "original procedural synthesis; dry abstract textures", "files": results}, indent=2))


if __name__ == "__main__":
    main()
