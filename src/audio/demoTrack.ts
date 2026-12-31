import { createPrng } from '../generator/prng';
import type { LoadedAudio } from './audioLoader';

const DEMO_SAMPLE_RATE = 44100;
const DEMO_BPM = 128;
const BEAT = 60 / DEMO_BPM; // 0.46875 s
const DEMO_DURATION_SEC = 64.0;
const DEMO_TITLE = 'NEON OVERDRIVE (Demo 128 BPM)';

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function createNoiseBuffer(ctx: BaseAudioContext, seed: number, seconds: number): AudioBuffer {
  const length = Math.floor(ctx.sampleRate * seconds);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  const rng = createPrng(seed);
  for (let i = 0; i < length; i++) {
    data[i] = rng() * 2 - 1;
  }
  return buffer;
}

function scheduleKick(ctx: BaseAudioContext, dest: AudioNode, time: number, gainPeak = 0.68): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(148, time);
  osc.frequency.exponentialRampToValueAtTime(42, time + 0.14);

  gain.gain.setValueAtTime(0.0001, time);
  gain.gain.linearRampToValueAtTime(gainPeak, time + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.001, time + 0.24);

  osc.connect(gain);
  gain.connect(dest);
  osc.start(time);
  osc.stop(time + 0.26);
}

function scheduleSnare(
  ctx: BaseAudioContext,
  dest: AudioNode,
  noiseBuffer: AudioBuffer,
  time: number,
  gainPeak = 0.34,
): void {
  // Crisp filtered noise burst
  const noise = ctx.createBufferSource();
  noise.buffer = noiseBuffer;
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(1900, time);
  filter.Q.setValueAtTime(1.1, time);
  const ng = ctx.createGain();
  ng.gain.setValueAtTime(gainPeak, time);
  ng.gain.exponentialRampToValueAtTime(0.001, time + 0.14);
  noise.connect(filter);
  filter.connect(ng);
  ng.connect(dest);
  noise.start(time);
  noise.stop(time + 0.16);

  // Short punchy body
  const osc = ctx.createOscillator();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(210, time);
  osc.frequency.exponentialRampToValueAtTime(105, time + 0.08);
  const og = ctx.createGain();
  og.gain.setValueAtTime(gainPeak * 0.65, time);
  og.gain.exponentialRampToValueAtTime(0.001, time + 0.09);
  osc.connect(og);
  og.connect(dest);
  osc.start(time);
  osc.stop(time + 0.1);
}

function scheduleHat(
  ctx: BaseAudioContext,
  dest: AudioNode,
  noiseBuffer: AudioBuffer,
  time: number,
  gainPeak = 0.12,
  decay = 0.045,
): void {
  const noise = ctx.createBufferSource();
  noise.buffer = noiseBuffer;
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.setValueAtTime(7500, time);
  const g = ctx.createGain();
  g.gain.setValueAtTime(gainPeak, time);
  g.gain.exponentialRampToValueAtTime(0.001, time + decay);
  noise.connect(hp);
  hp.connect(g);
  g.connect(dest);
  noise.start(time);
  noise.stop(time + decay + 0.02);
}

function scheduleTone(
  ctx: BaseAudioContext,
  dest: AudioNode,
  time: number,
  duration: number,
  midi: number,
  type: OscillatorType,
  gainPeak: number,
  filterFreq = 4500,
): void {
  const osc = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  const g = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(midiToFreq(midi), time);

  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(filterFreq, time);

  const attack = 0.008;
  const release = Math.min(0.08, duration * 0.35);
  g.gain.setValueAtTime(0.0001, time);
  g.gain.linearRampToValueAtTime(gainPeak, time + attack);
  g.gain.setValueAtTime(gainPeak * 0.85, Math.max(time + attack, time + duration - release));
  g.gain.exponentialRampToValueAtTime(0.001, time + duration);

  osc.connect(filter);
  filter.connect(g);
  g.connect(dest);
  osc.start(time);
  osc.stop(time + duration + 0.02);
}

function scheduleChordImpact(
  ctx: BaseAudioContext,
  dest: AudioNode,
  time: number,
  midis: number[],
  duration: number,
  gainPeak: number,
): void {
  for (const m of midis) {
    scheduleTone(ctx, dest, time, duration, m, 'sawtooth', gainPeak / midis.length, 3200);
  }
}

/**
 * Generates a deterministic 64-second 128 BPM 8-bit chiptune / synthwave demo track.
 * Structured into Intro (0-3s), Verse 1, Build-Up Roll, Chorus Drop, Breakdown Pad, Final Drop.
 */
export async function generateDemoTrack(): Promise<LoadedAudio> {
  const totalSamples = Math.floor(DEMO_SAMPLE_RATE * DEMO_DURATION_SEC);
  const offline = new OfflineAudioContext(2, totalSamples, DEMO_SAMPLE_RATE);

  const master = offline.createGain();
  master.gain.setValueAtTime(0.82, 0);

  // Soft compressor to keep drops punchy without clipping
  const comp = offline.createDynamicsCompressor();
  comp.threshold.setValueAtTime(-12, 0);
  comp.knee.setValueAtTime(8, 0);
  comp.ratio.setValueAtTime(4, 0);
  comp.attack.setValueAtTime(0.005, 0);
  comp.release.setValueAtTime(0.12, 0);

  master.connect(comp);
  comp.connect(offline.destination);

  // Fade out tail cleanly between 61.5s and 63.8s
  master.gain.setValueAtTime(0.82, 61.5);
  master.gain.linearRampToValueAtTime(0.001, 63.8);

  const noiseBuffer = createNoiseBuffer(offline, 0xbea72026, 0.35);

  // Chord progression in A minor (Am - F - C - G)
  const bassRoots = [45, 41, 48, 43];
  const padChords = [
    [57, 60, 64], // Am
    [53, 57, 60], // F
    [60, 64, 67], // C
    [55, 59, 62], // G
  ];

  // Lead melody motifs (8th-note steps within a 4-bar phrase)
  const verseMelody: Array<{ step: number; midi: number; dur: number }> = [
    { step: 0, midi: 69, dur: 0.9 },
    { step: 2, midi: 72, dur: 0.9 },
    { step: 4, midi: 76, dur: 1.8 },
    { step: 8, midi: 74, dur: 0.9 },
    { step: 10, midi: 72, dur: 0.9 },
    { step: 12, midi: 69, dur: 2.2 },
    { step: 16, midi: 65, dur: 0.9 },
    { step: 18, midi: 69, dur: 0.9 },
    { step: 20, midi: 72, dur: 1.8 },
    { step: 24, midi: 76, dur: 0.9 },
    { step: 26, midi: 74, dur: 0.9 },
    { step: 28, midi: 72, dur: 1.2 },
    { step: 30, midi: 71, dur: 0.9 },
  ];

  const dropMelody: Array<{ step: number; midi: number; dur: number }> = [
    { step: 0, midi: 76, dur: 0.45 },
    { step: 1, midi: 79, dur: 0.45 },
    { step: 2, midi: 81, dur: 0.85 },
    { step: 4, midi: 76, dur: 0.45 },
    { step: 5, midi: 74, dur: 0.45 },
    { step: 6, midi: 72, dur: 0.85 },
    { step: 8, midi: 77, dur: 0.45 },
    { step: 9, midi: 79, dur: 0.45 },
    { step: 10, midi: 81, dur: 0.85 },
    { step: 12, midi: 84, dur: 1.2 },
    { step: 15, midi: 81, dur: 0.45 },
    { step: 16, midi: 79, dur: 0.45 },
    { step: 17, midi: 76, dur: 0.45 },
    { step: 18, midi: 79, dur: 0.85 },
    { step: 20, midi: 72, dur: 0.45 },
    { step: 21, midi: 74, dur: 0.45 },
    { step: 22, midi: 76, dur: 0.85 },
    { step: 24, midi: 79, dur: 0.45 },
    { step: 25, midi: 77, dur: 0.45 },
    { step: 26, midi: 74, dur: 0.45 },
    { step: 27, midi: 71, dur: 0.45 },
    { step: 28, midi: 69, dur: 1.8 },
  ];

  // Phase offset: start beat 1 slightly after 0s for realistic intro alignment
  const startOffset = 0.18;
  const totalBeats = Math.floor((DEMO_DURATION_SEC - startOffset) / BEAT);

  // --- Intro count-in (0.18s .. 3.0s) ---
  for (let b = 0; b < 6; b++) {
    const t = startOffset + b * BEAT;
    scheduleHat(offline, master, noiseBuffer, t, 0.09, 0.04);
    scheduleTone(offline, master, t, BEAT * 0.45, 57 + b * 3, 'triangle', 0.12, 2200);
  }

  for (let b = 0; b < totalBeats; b++) {
    const t = startOffset + b * BEAT;
    if (t < 3.0 || t > 62.5) continue;

    const bar = Math.floor(b / 4);
    const beatInBar = b % 4;
    const chordIdx = bar % 4;
    const root = bassRoots[chordIdx];
    const chord = padChords[chordIdx];

    // Section map by timestamp
    if (t < 18.0) {
      // VERSE 1: Punchy kick/snare + bassline + clear melody & occasional sustained holds
      scheduleKick(offline, master, t, beatInBar % 2 === 0 ? 0.62 : 0.44);
      if (beatInBar === 1 || beatInBar === 3) {
        scheduleSnare(offline, master, noiseBuffer, t, 0.3);
      }
      scheduleHat(offline, master, noiseBuffer, t + BEAT * 0.5, 0.11, 0.04);
      scheduleTone(offline, master, t, BEAT * 0.88, root, 'square', 0.14, 950);

      if (beatInBar === 0) {
        // Long sustained pad note (helps generate hold tiles cleanly)
        scheduleChordImpact(offline, master, t, chord, BEAT * 2.1, 0.14);
      }
    } else if (t < 24.0) {
      // BUILD-UP: Accelerating snare/hat roll (triggers combo tiles on Normal/Hard)
      const progress = (t - 18.0) / 6.0;
      const rollDiv = progress > 0.55 ? 4 : 2;
      scheduleKick(offline, master, t, 0.52);
      for (let s = 0; s < rollDiv; s++) {
        const rt = t + (s / rollDiv) * BEAT;
        scheduleSnare(offline, master, noiseBuffer, rt, 0.18 + progress * 0.22);
        scheduleHat(offline, master, noiseBuffer, rt, 0.08 + progress * 0.08, 0.03);
      }
      const riseMidi = 57 + Math.floor(progress * 24);
      scheduleTone(offline, master, t, BEAT * 0.85, riseMidi, 'sawtooth', 0.13 + progress * 0.1, 1200 + progress * 4800);
    } else if (t < 42.0) {
      // CHORUS / DROP: Full layered power (multi accents, holds, fast melody)
      scheduleKick(offline, master, t, beatInBar === 0 ? 0.78 : 0.64);
      if (beatInBar === 1 || beatInBar === 3) {
        scheduleSnare(offline, master, noiseBuffer, t, 0.42);
      }
      scheduleHat(offline, master, noiseBuffer, t, 0.13, 0.05);
      scheduleHat(offline, master, noiseBuffer, t + BEAT * 0.5, 0.15, 0.045);

      // Driving octave bass
      scheduleTone(offline, master, t, BEAT * 0.45, root, 'sawtooth', 0.22, 1300);
      scheduleTone(offline, master, t + BEAT * 0.5, BEAT * 0.42, root + 12, 'square', 0.16, 1500);

      if (beatInBar === 0) {
        scheduleChordImpact(offline, master, t, chord.map((n) => n + 12), BEAT * 1.4, 0.24);
        scheduleHat(offline, master, noiseBuffer, t, 0.2, 0.18); // crisp crash
      }
    } else if (t < 50.0) {
      // BREAKDOWN: Calm ambient sustained pads (dynamic density drop + holds)
      if (beatInBar === 0) {
        scheduleChordImpact(offline, master, t, chord, BEAT * 3.6, 0.22);
        scheduleTone(offline, master, t, BEAT * 1.8, chord[2] + 12, 'triangle', 0.18, 2800);
      }
      if (beatInBar === 2) {
        scheduleTone(offline, master, t, BEAT * 1.6, chord[1] + 12, 'triangle', 0.16, 2600);
      }
      scheduleHat(offline, master, noiseBuffer, t + BEAT * 0.5, 0.05, 0.03);
    } else if (t < 52.0) {
      // Short final snare fill
      for (let s = 0; s < 4; s++) {
        scheduleSnare(offline, master, noiseBuffer, t + (s / 4) * BEAT, 0.24 + s * 0.05);
      }
      scheduleTone(offline, master, t, BEAT * 0.9, 69 + (beatInBar * 3), 'sawtooth', 0.18, 4200);
    } else {
      // FINAL CLIMAX DROP
      scheduleKick(offline, master, t, 0.8);
      if (beatInBar === 1 || beatInBar === 3) {
        scheduleSnare(offline, master, noiseBuffer, t, 0.44);
      }
      scheduleHat(offline, master, noiseBuffer, t, 0.14, 0.045);
      scheduleHat(offline, master, noiseBuffer, t + BEAT * 0.25, 0.08, 0.025);
      scheduleHat(offline, master, noiseBuffer, t + BEAT * 0.5, 0.16, 0.045);
      scheduleHat(offline, master, noiseBuffer, t + BEAT * 0.75, 0.09, 0.025);

      scheduleTone(offline, master, t, BEAT * 0.45, root, 'sawtooth', 0.24, 1500);
      scheduleTone(offline, master, t + BEAT * 0.5, BEAT * 0.42, root + 12, 'square', 0.18, 1700);
      if (beatInBar === 0 || beatInBar === 2) {
        scheduleChordImpact(offline, master, t, chord.map((n) => n + 12), BEAT * 0.9, 0.24);
      }
    }
  }

  // Schedule lead melodies over Verse 1, Chorus Drop, and Final Drop
  const schedulePhrase = (
    phraseStartSec: number,
    notes: Array<{ step: number; midi: number; dur: number }>,
    type: OscillatorType,
    gain: number,
  ) => {
    for (const note of notes) {
      const nt = phraseStartSec + note.step * (BEAT / 2);
      if (nt >= 3.0 && nt < 62.5) {
        scheduleTone(offline, master, nt, note.dur * (BEAT / 2), note.midi, type, gain, 4600);
      }
    }
  };

  schedulePhrase(startOffset + 8 * BEAT, verseMelody, 'square', 0.16);
  schedulePhrase(startOffset + 24 * BEAT, verseMelody, 'square', 0.18);
  schedulePhrase(startOffset + 52 * BEAT, dropMelody, 'square', 0.22);
  schedulePhrase(startOffset + 68 * BEAT, dropMelody, 'sawtooth', 0.22);
  schedulePhrase(startOffset + 112 * BEAT, dropMelody, 'square', 0.24);

  const rendered = await offline.startRendering();
  return {
    buffer: rendered,
    info: {
      trackId: 'demo:neon-overdrive-128bpm',
      title: DEMO_TITLE,
      sourceType: 'demo',
      duration: rendered.duration,
      sampleRate: rendered.sampleRate,
    },
  };
}
