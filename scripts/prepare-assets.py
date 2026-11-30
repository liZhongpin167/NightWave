from pathlib import Path
import argparse
import wave
import numpy as np
from PIL import Image

BASE = Path(__file__).resolve().parents[1]
ASSETS = BASE / "dist" / "assets"
ASSETS.mkdir(parents=True, exist_ok=True)
parser = argparse.ArgumentParser(description='Generate demo audio and resize supplied demo covers.')
parser.add_argument('--covers', type=Path, required=True, help='Directory containing night-drive.png, tides.png and echoes.png')
COVERS = parser.parse_args().covers
for source, target in [("night-drive.png", "night"), ("tides.png", "tides"), ("echoes.png", "echoes")]:
    with Image.open(COVERS / source) as image:
        image.convert("RGB").resize((900, 900), Image.Resampling.LANCZOS).save(ASSETS / f"{target}.jpg", quality=89, optimize=True)

RATE = 22050
DURATION = 48
rng = np.random.default_rng(9241)

def frequency(note):
    return 440 * 2 ** ((note - 69) / 12)

def make_track(name, chords, melody, tempo):
    n = RATE * DURATION
    sound = np.zeros(n, dtype=np.float64)
    beat = 60 / tempo
    def add_tone(start, length, note, level, pluck=False):
        offset = int(start * RATE)
        count = min(int(length * RATE), n - offset)
        if count <= 0:
            return
        time = np.arange(count) / RATE
        freq = frequency(note)
        if pluck:
            envelope = (1 - np.exp(-time * 100)) * np.exp(-time * 1.7)
            tone = (np.sin(2*np.pi*freq*time) + .22*np.sin(4*np.pi*freq*time)) * envelope
        else:
            attack = np.minimum(time / .8, 1)
            release = np.minimum((count/RATE-time)/1.3, 1)
            tone = (np.sin(2*np.pi*freq*time) + .17*np.sin(2*np.pi*freq*1.003*time) + .12*np.sin(4*np.pi*freq*time)) * attack * release
        sound[offset:offset+count] += tone * level
    for bar, start in enumerate(np.arange(0, DURATION, beat * 4)):
        chord = chords[bar % len(chords)]
        for note in chord:
            add_tone(start, beat*4+.6, note, .037)
        add_tone(start, beat*3.8, chord[0]-24, .07)
        for step in range(8):
            note = melody[(bar*8+step) % len(melody)]
            add_tone(start + step*beat/2, min(2.4, beat*2), note, .028, pluck=True)
    for step, start in enumerate(np.arange(0, DURATION, beat)):
        offset = int(start*RATE)
        count = min(int(.24*RATE), n-offset)
        time = np.arange(count)/RATE
        kick = np.sin(2*np.pi*(46*time+12*(1-np.exp(-time*22))/22))*np.exp(-time*18)
        if step % 2 == 0:
            sound[offset:offset+count] += .075*kick
        if step % 2 == 1:
            sound[offset:offset+count] += rng.normal(0,1,count)*np.exp(-time*28)*.008
    delay = int(.3*RATE)
    dry = sound.copy()
    for repeat, level in [(1,.16),(2,.085),(3,.04)]:
        samples = delay*repeat
        sound[samples:] += dry[:-samples]*level
    fade = np.minimum(np.arange(n)/RATE/2,1)*np.minimum((n-np.arange(n))/RATE/3,1)
    sound = np.tanh(sound*1.6)*fade
    pcm = (np.clip(sound,-1,1)*32767).astype('<i2')
    with wave.open(str(ASSETS / f"{name}.wav"),'wb') as output:
        output.setnchannels(1)
        output.setsampwidth(2)
        output.setframerate(RATE)
        output.writeframes(pcm.tobytes())

make_track('night', [[57,60,64,67],[53,57,60,64],[48,52,55,59],[55,59,62,65]], [76,79,72,74,76,71,72,67,69,72,76,74,72,67,71,72], 75)
make_track('tides', [[50,54,57,61],[47,50,54,57],[43,47,50,54],[45,49,52,57]], [78,81,74,76,78,73,74,69,71,74,78,76,74,69,73,74], 80)
make_track('echoes', [[56,59,63,66],[52,56,59,63],[47,51,54,58],[54,58,61,64]], [75,78,71,73,75,70,71,66,68,71,75,73,71,66,70,71], 70)
print("Prepared three original cover assets and three 48-second demo music tracks.")
