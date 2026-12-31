import { createPrng } from '../generator/prng';
import type { LoadedAudio } from './audioLoader';

const DEMO_SAMPLE_RATE = 44100;
const DEMO_BPM = 126;
const BEAT = 60 / DEMO_BPM; // ~0.47619 s
const DEMO_DURATION_SEC = 60.0;
const DEMO_TITLE = 'MIDNIGHT CIRCUIT (Demo 126 BPM)';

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

/**
 * Punchy synthwave kick with tight sub drop and subtle click transient.
 */
function scheduleKick(ctx: BaseAudioContext, dest: AudioNode, time: number, level = 0.85): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(165, time);
  osc.frequency.exponentialRampToValueAtTime(52, time + 0.09);
  osc.frequency.exponentialRampToValueAtTime(36, time + 0.28);

  gain.gain.setValueAtTime(0.0001, time);
  gain.gain.linearRampToValueAtTime(level, time + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.001, time + 0.30);

  osc.connect(gain);
  gain.connect(dest);
  osc.start(time);
  osc.stop(time + 0.32);

  // Subtle click beater transient for crisp beat detection & punch
  const click = ctx.createOscillator();
  const cg = ctx.createGain();
  click.type = 'triangle';
  click.frequency.setValueAtTime(820, time);
  click.frequency.exponentialRampToValueAtTime(180, time + 0.015);
  cg.gain.setValueAtTime(level * 0.28, time);
  cg.gain.exponentialRampToValueAtTime(0.001, time + 0.018);
  click.connect(cg);
  cg.connect(dest);
  click.start(time);
  click.stop(time + 0.022);
}

/**
 * Layered gated synthwave snare + crisp clap burst.
 */
function scheduleSnare(
  ctx: BaseAudioContext,
  dest: AudioNode,
  noiseBuffer: AudioBuffer,
  time: number,
  level = 0.42,
  decay = 0.17,
): void {
  // Gated noise tail
  const noise = ctx.createBufferSource();
  noise.buffer = noiseBuffer;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.setValueAtTime(2150, time);
  bp.Q.setValueAtTime(0.95, time);
  const ng = ctx.createGain();
  ng.gain.setValueAtTime(0.0001, time);
  ng.gain.linearRampToValueAtTime(level, time + 0.004);
  ng.gain.setValueAtTime(level * 0.72, time + decay * 0.4);
  ng.gain.exponentialRampToValueAtTime(0.001, time + decay);
  noise.connect(bp);
  bp.connect(ng);
  ng.connect(dest);
  noise.start(time);
  noise.stop(time + decay + 0.02);

  // Warm punchy snare body
  const body = ctx.createOscillator();
  body.type = 'triangle';
  body.frequency.setValueAtTime(220, time);
  body.frequency.exponentialRampToValueAtTime(118, time + 0.085);
  const bg = ctx.createGain();
  bg.gain.setValueAtTime(level * 0.72, time);
  bg.gain.exponentialRampToValueAtTime(0.001, time + 0.095);
  body.connect(bg);
  bg.connect(dest);
  body.start(time);
  body.stop(time + 0.11);
}

function scheduleClap(
  ctx: BaseAudioContext,
  dest: AudioNode,
  noiseBuffer: AudioBuffer,
  time: number,
  level = 0.24,
): void {
  for (let burst = 0; burst < 2; burst++) {
    const t = time + burst * 0.011;
    const n = ctx.createBufferSource();
    n.buffer = noiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1450 + burst * 400, t);
    bp.Q.setValueAtTime(1.6, t);
    const g = ctx.createGain();
    g.gain.setValueAtTime(level, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    n.connect(bp);
    bp.connect(g);
    g.connect(dest);
    n.start(t);
    n.stop(t + 0.1);
  }
}

function scheduleHat(
  ctx: BaseAudioContext,
  dest: AudioNode,
  noiseBuffer: AudioBuffer,
  time: number,
  level = 0.1,
  decay = 0.045,
): void {
  const n = ctx.createBufferSource();
  n.buffer = noiseBuffer;
  const hp = ctx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.setValueAtTime(7800, time);
  const g = ctx.createGain();
  g.gain.setValueAtTime(level, time);
  g.gain.exponentialRampToValueAtTime(0.001, time + decay);
  n.connect(hp);
  hp.connect(g);
  g.connect(dest);
  n.start(time);
  n.stop(time + decay + 0.02);
}

function scheduleRimTick(ctx: BaseAudioContext, dest: AudioNode, time: number, level = 0.18): void {
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(920, time);
  osc.frequency.exponentialRampToValueAtTime(340, time + 0.025);
  g.gain.setValueAtTime(level, time);
  g.gain.exponentialRampToValueAtTime(0.001, time + 0.032);
  osc.connect(g);
  g.connect(dest);
  osc.start(time);
  osc.stop(time + 0.04);
}

/**
 * Warm detuned stereo-like synth voice with resonant low-pass filter envelope.
 */
function scheduleSynth(
  ctx: BaseAudioContext,
  dest: AudioNode,
  time: number,
  duration: number,
  midi: number,
  level: number,
  opts: {
    type?: OscillatorType;
    detuneCents?: number;
    cutoffStart?: number;
    cutoffEnd?: number;
    attack?: number;
    release?: number;
    q?: number;
  } = {},
): void {
  const type = opts.type ?? 'sawtooth';
  const detune = opts.detuneCents ?? 8;
  const cut0 = opts.cutoffStart ?? 3200;
  const cut1 = opts.cutoffEnd ?? 1100;
  const attack = opts.attack ?? 0.01;
  const release = Math.min(opts.release ?? 0.08, duration * 0.4);
  const freq = midiToFreq(midi);

  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.Q.setValueAtTime(opts.q ?? 1.6, time);
  filter.frequency.setValueAtTime(cut0, time);
  filter.frequency.exponentialRampToValueAtTime(Math.max(120, cut1), time + duration);

  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, time);
  env.gain.linearRampToValueAtTime(level, time + attack);
  env.gain.setValueAtTime(level * 0.85, Math.max(time + attack, time + duration - release));
  env.gain.exponentialRampToValueAtTime(0.001, time + duration);

  for (const offset of detune > 0 ? [-detune, detune] : [0]) {
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, time);
    osc.detune.setValueAtTime(offset, time);
    osc.connect(filter);
    osc.start(time);
    osc.stop(time + duration + 0.03);
  }

  filter.connect(env);
  env.connect(dest);
}

/**
 * Generates a rich, cleanly mixed 60-second 126 BPM Synthwave / Neon Chiptune track
 * with sidechain-pumped bass/pads, filtered detuned leads, punchy gated drums,
 * clear verse / build-up / chorus drop / breakdown / final drop dynamics.
 */
export async function generateDemoTrack(): Promise<LoadedAudio> {
  const totalSamples = Math.floor(DEMO_SAMPLE_RATE * DEMO_DURATION_SEC);
  const offline = new OfflineAudioContext(2, totalSamples, DEMO_SAMPLE_RATE);

  const master = offline.createGain();
  master.gain.setValueAtTime(0.86, 0);
  // Smooth outro fade
  master.gain.setValueAtTime(0.86, 56.5);
  master.gain.linearRampToValueAtTime(0.001, 59.6);

  const comp = offline.createDynamicsCompressor();
  comp.threshold.setValueAtTime(-14, 0);
  comp.knee.setValueAtTime(10, 0);
  comp.ratio.setValueAtTime(4.5, 0);
  comp.attack.setValueAtTime(0.006, 0);
  comp.release.setValueAtTime(0.11, 0);

  // Sidechain-pumped bus for bass and warm pads (keeps kick punchy & zero mud!)
  const scBus = offline.createGain();
  scBus.gain.setValueAtTime(1.0, 0);

  // Subtle stereo ping-pong delay-like ambience for lead
  const delay = offline.createDelay(0.6);
  delay.delayTime.setValueAtTime(BEAT * 0.75, 0); // dotted-8th shimmer
  const delayFb = offline.createGain();
  delayFb.gain.setValueAtTime(0.24, 0);
  const delayFilter = offline.createBiquadFilter();
  delayFilter.type = 'lowpass';
  delayFilter.frequency.setValueAtTime(2200, 0);
  const delayWet = offline.createGain();
  delayWet.gain.setValueAtTime(0.22, 0);

  delay.connect(delayFilter);
  delayFilter.connect(delayFb);
  delayFb.connect(delay);
  delayFilter.connect(delayWet);
  delayWet.connect(master);

  const leadBus = offline.createGain();
  leadBus.gain.setValueAtTime(0.9, 0);
  leadBus.connect(master);
  leadBus.connect(delay);

  scBus.connect(master);
  master.connect(comp);
  comp.connect(offline.destination);

  const noiseBuffer = createNoiseBuffer(offline, 0x2026c0de, 0.35);

  // Lush synthwave progression: Am7 - Fmaj7 - Cmaj7 - G6
  const bassRoots = [33, 29, 36, 31]; // A1, F1, C2, G1
  const chords: number[][] = [
    [57, 60, 64, 67], // Am7
    [53, 57, 60, 64], // Fmaj7
    [60, 64, 67, 71], // Cmaj7
    [55, 59, 62, 64], // G6
  ];

  // Memorable catchy verse & chorus lead hooks (in 8th-note steps over 4 bars = 32 steps)
  const verseLead: Array<{ s: number; m: number; d: number }> = [
    { s: 0, m: 69, d: 1.4 },
    { s: 2, m: 72, d: 0.9 },
    { s: 3, m: 76, d: 2.2 },
    { s: 6, m: 74, d: 0.9 },
    { s: 7, m: 72, d: 0.9 },
    { s: 8, m: 69, d: 2.5 },
    { s: 12, m: 67, d: 1.4 },
    { s: 14, m: 69, d: 1.4 },
    { s: 16, m: 72, d: 1.8 },
    { s: 19, m: 74, d: 0.9 },
    { s: 20, m: 76, d: 2.4 },
    { s: 24, m: 74, d: 1.4 },
    { s: 26, m: 72, d: 1.4 },
    { s: 28, m: 71, d: 2.8 },
  ];

  const chorusLead: Array<{ s: number; m: number; d: number }> = [
    { s: 0, m: 76, d: 0.9 },
    { s: 1, m: 79, d: 0.9 },
    { s: 2, m: 81, d: 1.6 },
    { s: 4, m: 79, d: 0.9 },
    { s: 5, m: 76, d: 0.9 },
    { s: 6, m: 72, d: 1.6 },
    { s: 8, m: 77, d: 0.9 },
    { s: 9, m: 79, d: 0.9 },
    { s: 10, m: 81, d: 1.6 },
    { s: 12, m: 84, d: 2.2 },
    { s: 15, m: 81, d: 0.8 },
    { s: 16, m: 79, d: 0.9 },
    { s: 17, m: 76, d: 0.9 },
    { s: 18, m: 79, d: 1.6 },
    { s: 20, m: 83, d: 1.6 },
    { s: 22, m: 81, d: 1.6 },
    { s: 24, m: 79, d: 0.9 },
    { s: 25, m: 76, d: 0.9 },
    { s: 26, m: 74, d: 1.6 },
    { s: 28, m: 71, d: 2.8 },
  ];

  // Start beat 1 cleanly at 3.0s after intro count-in
  const beatStart = 3.0;
  // Sidechain helper ducking bass & pads on every kick
  const duckSidechain = (t: number, depth = 0.25) => {
    scBus.gain.cancelScheduledValues(t);
    scBus.gain.setValueAtTime(depth, t);
    scBus.gain.exponentialRampToValueAtTime(1.0, t + BEAT * 0.62);
  };

  // --- Intro (0.14s .. 3.0s): Atmospheric pad + 4-beat countdown rim/hat ticks ---
  for (const m of chords[0]) {
    scheduleSynth(offline, scBus, 0.2, 2.8, m, 0.06, {
      type: 'sawtooth',
      cutoffStart: 500,
      cutoffEnd: 1800,
      attack: 0.9,
      release: 0.4,
      detuneCents: 10,
    });
  }
  for (let i = 4; i >= 1; i--) {
    const t = beatStart - i * BEAT;
    if (t >= 0.05) {
      scheduleRimTick(offline, master, t, i === 1 ? 0.26 : 0.16);
      scheduleHat(offline, master, noiseBuffer, t, 0.06, 0.04);
    }
  }

  // --- Main Beat Arrangement (3.0s .. 58.0s) ---
  const totalBeats = Math.floor((58.0 - beatStart) / BEAT);

  for (let b = 0; b < totalBeats; b++) {
    const t = beatStart + b * BEAT;
    const bar = Math.floor(b / 4);
    const beatInBar = b % 4;
    const chordIdx = bar % 4;
    const root = bassRoots[chordIdx];
    const chord = chords[chordIdx];

    if (bar < 8) {
      // VERSE 1 (Bars 0..7): Groovy driving kick/snare + warm sidechain bass + gentle arp
      scheduleKick(offline, master, t, beatInBar === 0 ? 0.88 : 0.72);
      duckSidechain(t, 0.28);
      if (beatInBar === 1 || beatInBar === 3) {
        scheduleSnare(offline, master, noiseBuffer, t, 0.36, 0.15);
      }
      scheduleHat(offline, master, noiseBuffer, t + BEAT * 0.5, 0.11, 0.05);

      // Driving 8th-note synthwave bassline
      scheduleSynth(offline, scBus, t, BEAT * 0.46, root, 0.22, {
        type: 'sawtooth',
        cutoffStart: 620,
        cutoffEnd: 260,
        detuneCents: 5,
      });
      scheduleSynth(offline, scBus, t + BEAT * 0.5, BEAT * 0.44, root + (beatInBar === 3 ? 12 : 0), 0.18, {
        type: 'sawtooth',
        cutoffStart: 780,
        cutoffEnd: 300,
        detuneCents: 5,
      });

      if (beatInBar === 0) {
        for (const m of chord) {
          scheduleSynth(offline, scBus, t, BEAT * 3.85, m, 0.055, {
            type: 'triangle',
            cutoffStart: 1200,
            cutoffEnd: 700,
            attack: 0.08,
            release: 0.35,
            detuneCents: 9,
          });
        }
      }
    } else if (bar < 10) {
      // BUILD-UP (Bars 8..9): Rising snare roll + ascending sweep
      const prog = ((bar - 8) * 4 + beatInBar) / 8;
      const div = prog >= 0.5 ? 4 : 2;
      scheduleKick(offline, master, t, 0.65);
      for (let s = 0; s < div; s++) {
        const rt = t + (s / div) * BEAT;
        scheduleSnare(offline, master, noiseBuffer, rt, 0.18 + prog * 0.28, 0.11);
        scheduleHat(offline, master, noiseBuffer, rt, 0.07 + prog * 0.09, 0.035);
      }
      scheduleSynth(offline, scBus, t, BEAT * 0.9, 45 + Math.floor(prog * 24), 0.16 + prog * 0.08, {
        type: 'sawtooth',
        cutoffStart: 800 + prog * 3600,
        cutoffEnd: 1200 + prog * 4200,
        detuneCents: 12,
      });
    } else if (bar < 18) {
      // CHORUS DROP (Bars 10..17): Huge energy, punchy layered drums, shimmering chords
      scheduleKick(offline, master, t, beatInBar === 0 ? 0.95 : 0.82);
      duckSidechain(t, 0.18);
      if (beatInBar === 1 || beatInBar === 3) {
        scheduleSnare(offline, master, noiseBuffer, t, 0.44, 0.19);
        scheduleClap(offline, master, noiseBuffer, t, 0.22);
      }
      scheduleHat(offline, master, noiseBuffer, t, 0.08, 0.035);
      scheduleHat(offline, master, noiseBuffer, t + BEAT * 0.5, 0.14, 0.075);

      // Octave driving bass
      scheduleSynth(offline, scBus, t, BEAT * 0.44, root, 0.27, {
        type: 'sawtooth',
        cutoffStart: 1200,
        cutoffEnd: 340,
        detuneCents: 6,
      });
      scheduleSynth(offline, scBus, t + BEAT * 0.5, BEAT * 0.42, root + 12, 0.20, {
        type: 'sawtooth',
        cutoffStart: 1600,
        cutoffEnd: 460,
        detuneCents: 6,
      });

      // Downbeat crash & wide chord stab
      if (beatInBar === 0) {
        scheduleHat(offline, master, noiseBuffer, t, 0.20, 0.24);
        for (const m of chord) {
          scheduleSynth(offline, scBus, t, BEAT * 1.8, m, 0.075, {
            type: 'sawtooth',
            cutoffStart: 3000,
            cutoffEnd: 1100,
            attack: 0.015,
            release: 0.25,
            detuneCents: 11,
          });
        }
      }
    } else if (bar < 22) {
      // BREAKDOWN (Bars 18..21): Dreamy low-passed chords & soft glassy bells
      if (beatInBar === 0) {
        for (const m of chord) {
          scheduleSynth(offline, scBus, t, BEAT * 3.8, m, 0.085, {
            type: 'triangle',
            cutoffStart: 1400,
            cutoffEnd: 650,
            attack: 0.15,
            release: 0.45,
            detuneCents: 12,
          });
        }
      }
      // Glassy bell arp
      const arpNote = chord[beatInBar % chord.length] + 12;
      scheduleSynth(offline, leadBus, t, BEAT * 0.85, arpNote, 0.11, {
        type: 'sine',
        cutoffStart: 4200,
        cutoffEnd: 2600,
        detuneCents: 0,
      });
      if (beatInBar === 2) {
        scheduleHat(offline, master, noiseBuffer, t + BEAT * 0.5, 0.06, 0.04);
      }
    } else if (bar === 22) {
      // Quick 1-bar snare fill into Final Drop
      if (beatInBar < 2) {
        scheduleKick(offline, master, t, 0.72);
        scheduleSnare(offline, master, noiseBuffer, t + BEAT * 0.5, 0.26, 0.11);
      } else {
        for (let s = 0; s < 4; s++) {
          scheduleSnare(offline, master, noiseBuffer, t + (s / 4) * BEAT, 0.26 + s * 0.06, 0.1);
        }
      }
    } else {
      // FINAL CLIMAX DROP (Bars 23..end)
      scheduleKick(offline, master, t, 0.96);
      duckSidechain(t, 0.16);
      if (beatInBar === 1 || beatInBar === 3) {
        scheduleSnare(offline, master, noiseBuffer, t, 0.46, 0.2);
        scheduleClap(offline, master, noiseBuffer, t, 0.24);
      }
      scheduleHat(offline, master, noiseBuffer, t, 0.09, 0.03);
      scheduleHat(offline, master, noiseBuffer, t + BEAT * 0.25, 0.055, 0.025);
      scheduleHat(offline, master, noiseBuffer, t + BEAT * 0.5, 0.15, 0.075);
      scheduleHat(offline, master, noiseBuffer, t + BEAT * 0.75, 0.065, 0.025);

      scheduleSynth(offline, scBus, t, BEAT * 0.44, root, 0.28, {
        type: 'sawtooth',
        cutoffStart: 1500,
        cutoffEnd: 380,
        detuneCents: 6,
      });
      scheduleSynth(offline, scBus, t + BEAT * 0.5, BEAT * 0.42, root + 12, 0.21, {
        type: 'sawtooth',
        cutoffStart: 1850,
        cutoffEnd: 520,
        detuneCents: 6,
      });

      if (beatInBar === 0 || beatInBar === 2) {
        if (beatInBar === 0) scheduleHat(offline, master, noiseBuffer, t, 0.22, 0.26);
        for (const m of chord) {
          scheduleSynth(offline, scBus, t, BEAT * 1.4, m, 0.078, {
            type: 'sawtooth',
            cutoffStart: 3600,
            cutoffEnd: 1300,
            attack: 0.012,
            release: 0.2,
            detuneCents: 11,
          });
        }
      }
    }
  }

  // Schedule Lead Melodies (Verse 1, Chorus Drop, Final Drop)
  const schedulePhrase = (
    barStart: number,
    notes: Array<{ s: number; m: number; d: number }>,
    level: number,
    harmony = false,
  ) => {
    const t0 = beatStart + barStart * 4 * BEAT;
    for (const n of notes) {
      const nt = t0 + n.s * (BEAT / 2);
      if (nt >= 57.5) continue;
      scheduleSynth(offline, leadBus, nt, n.d * (BEAT / 2), n.m, level, {
        type: 'sawtooth',
        cutoffStart: 3800,
        cutoffEnd: 1700,
        attack: 0.012,
        release: 0.09,
        detuneCents: 9,
      });
      if (harmony) {
        // Subtle lush third/octave layer in chorus
        scheduleSynth(offline, leadBus, nt, n.d * (BEAT / 2), n.m - 12, level * 0.45, {
          type: 'triangle',
          cutoffStart: 2200,
          cutoffEnd: 1200,
          detuneCents: 4,
        });
      }
    }
  };

  schedulePhrase(0, verseLead, 0.13, false);
  schedulePhrase(4, verseLead, 0.145, false);
  schedulePhrase(10, chorusLead, 0.165, true);
  schedulePhrase(14, chorusLead, 0.17, true);
  schedulePhrase(23, chorusLead, 0.175, true);

  const rendered = await offline.startRendering();
  return {
    buffer: rendered,
    info: {
      trackId: 'demo:midnight-circuit-126bpm',
      title: DEMO_TITLE,
      sourceType: 'demo',
      duration: rendered.duration,
      sampleRate: rendered.sampleRate,
    },
  };
}
