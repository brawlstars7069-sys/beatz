import type { RealtimeBands } from '../types/game';

/**
 * Manages Web Audio playback clock, master volume, real-time analyser bands,
 * and subtle procedural 8-bit SFX.
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private sfxGain: GainNode | null = null;
  private freqData: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(256));

  private sfxNoiseBuffer: AudioBuffer | null = null;
  private sourceNode: AudioBufferSourceNode | null = null;
  private activeBuffer: AudioBuffer | null = null;
  private isPlaying = false;
  private startCtxTime = 0;
  private pausedOffset = 0;
  private volume = 0.75;
  private onEndedCallback: (() => void) | null = null;

  public ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.volume;

      this.sfxGain = this.ctx.createGain();
      this.sfxGain.gain.value = this.volume * 0.42;

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 1024;
      this.analyser.minDecibels = -82;
      this.analyser.maxDecibels = -12;
      this.analyser.smoothingTimeConstant = 0.62;
      this.freqData = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));

      this.masterGain.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);
      this.sfxGain.connect(this.ctx.destination);

      // Pre-build short noise burst buffer for neutral micro-percussion hit ticks
      const nLen = Math.floor(this.ctx.sampleRate * 0.03);
      const nBuf = this.ctx.createBuffer(1, nLen, this.ctx.sampleRate);
      const ch = nBuf.getChannelData(0);
      let s = 0x517cc1b7;
      for (let i = 0; i < nLen; i++) {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        ch[i] = (s / 4294967296) * 2 - 1;
      }
      this.sfxNoiseBuffer = nBuf;
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  public setVolume(vol: number): void {
    this.volume = Math.min(1, Math.max(0, vol));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.015);
    }
    if (this.sfxGain && this.ctx) {
      this.sfxGain.gain.setTargetAtTime(this.volume * 0.42, this.ctx.currentTime, 0.015);
    }
  }

  public play(buffer: AudioBuffer, onEnded?: () => void): void {
    this.stop();
    const ctx = this.ensureContext();
    this.activeBuffer = buffer;
    this.onEndedCallback = onEnded ?? null;

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.masterGain!);
    src.onended = () => {
      if (this.sourceNode === src && this.isPlaying) {
        this.isPlaying = false;
        this.sourceNode = null;
        this.onEndedCallback?.();
      }
    };

    this.pausedOffset = 0;
    this.startCtxTime = ctx.currentTime;
    this.sourceNode = src;
    this.isPlaying = true;
    src.start(0, 0);
  }

  public pause(): void {
    if (!this.isPlaying || !this.ctx || !this.sourceNode) return;
    this.pausedOffset = Math.max(0, this.ctx.currentTime - this.startCtxTime);
    const oldSrc = this.sourceNode;
    this.sourceNode = null;
    this.isPlaying = false;
    try {
      oldSrc.onended = null;
      oldSrc.stop();
      oldSrc.disconnect();
    } catch {
      // Ignore already stopped source
    }
  }

  public resume(): void {
    if (this.isPlaying || !this.activeBuffer) return;
    const ctx = this.ensureContext();
    const src = ctx.createBufferSource();
    src.buffer = this.activeBuffer;
    src.connect(this.masterGain!);
    src.onended = () => {
      if (this.sourceNode === src && this.isPlaying) {
        this.isPlaying = false;
        this.sourceNode = null;
        this.onEndedCallback?.();
      }
    };
    this.startCtxTime = ctx.currentTime - this.pausedOffset;
    this.sourceNode = src;
    this.isPlaying = true;
    src.start(0, Math.min(this.pausedOffset, Math.max(0, this.activeBuffer.duration - 0.05)));
  }

  public stop(): void {
    this.isPlaying = false;
    this.pausedOffset = 0;
    if (this.sourceNode) {
      const old = this.sourceNode;
      this.sourceNode = null;
      try {
        old.onended = null;
        old.stop();
        old.disconnect();
      } catch {
        // Ignore already stopped source
      }
    }
  }

  public getOutputLatencySec(): number {
    if (!this.ctx) return 0;
    const extended = this.ctx as AudioContext & { outputLatency?: number };
    const total = (this.ctx.baseLatency || 0) + (extended.outputLatency || 0);
    return Math.min(0.25, Math.max(0, Number.isFinite(total) ? total : 0));
  }

  public getCurrentTime(): number {
    if (!this.ctx) return 0;
    if (!this.isPlaying) return this.pausedOffset;
    const raw = this.ctx.currentTime - this.startCtxTime - this.getOutputLatencySec();
    return Math.max(0, raw);
  }

  public getPlaying(): boolean {
    return this.isPlaying;
  }

  public getRealtimeBands(): RealtimeBands {
    if (!this.analyser || !this.isPlaying) {
      return { bass: 0.08, mid: 0.06, high: 0.05, energy: 0.06, spectrum: this.freqData };
    }
    this.analyser.getByteFrequencyData(this.freqData);
    const n = this.freqData.length;
    const avg = (start: number, end: number): number => {
      let sum = 0;
      const s = Math.max(0, start);
      const e = Math.min(n, end);
      if (e <= s) return 0;
      for (let i = s; i < e; i++) sum += this.freqData[i];
      return sum / ((e - s) * 255);
    };

    const bass = avg(1, 7);
    const mid = avg(7, 56);
    const high = avg(56, 220);
    const energy = Math.min(1, bass * 0.5 + mid * 0.32 + high * 0.18);
    return { bass, mid, high, energy, spectrum: this.freqData };
  }

  // --- Lightweight procedural 8-bit SFX ---

  public playHitSfx(isPerfect: boolean): void {
    if (this.volume <= 0.001) return;
    const ctx = this.ctx;
    if (!ctx || !this.sfxGain || ctx.state !== 'running') return;
    const now = ctx.currentTime;

    // Pitch-neutral crisp micro-percussion tick (never clashes out-of-key with songs)
    if (this.sfxNoiseBuffer) {
      const src = ctx.createBufferSource();
      src.buffer = this.sfxNoiseBuffer;
      const hp = ctx.createBiquadFilter();
      hp.type = 'bandpass';
      hp.frequency.setValueAtTime(isPerfect ? 3600 : 2400, now);
      hp.Q.setValueAtTime(1.8, now);
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(isPerfect ? 0.14 : 0.09, now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.02);
      src.connect(hp);
      hp.connect(ng);
      ng.connect(this.sfxGain);
      src.start(now);
      src.stop(now + 0.025);
    }

    // Subtle soft woody click body (18 ms)
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(isPerfect ? 260 : 190, now);
    osc.frequency.exponentialRampToValueAtTime(95, now + 0.018);
    g.gain.setValueAtTime(isPerfect ? 0.07 : 0.05, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.022);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.026);
  }

  public playComboTapSfx(step: number): void {
    if (this.volume <= 0.001) return;
    const ctx = this.ctx;
    if (!ctx || !this.sfxGain || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'square';
    const freq = 520 + Math.min(step, 10) * 65;
    osc.frequency.setValueAtTime(freq, now);
    osc.frequency.exponentialRampToValueAtTime(freq * 1.15, now + 0.04);
    g.gain.setValueAtTime(0.11, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.06);
  }

  public playMissSfx(): void {
    if (this.volume <= 0.001) return;
    const ctx = this.ctx;
    if (!ctx || !this.sfxGain || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(165, now);
    osc.frequency.exponentialRampToValueAtTime(88, now + 0.12);
    g.gain.setValueAtTime(0.12, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.14);
  }

  public playTileBreakSfx(): void {
    if (this.volume <= 0.001) return;
    const ctx = this.ensureContext();
    if (!this.sfxGain) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(720, now);
    osc.frequency.exponentialRampToValueAtTime(180, now + 0.09);
    g.gain.setValueAtTime(0.13, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.11);
  }

  public playUiClickSfx(): void {
    if (this.volume <= 0.001) return;
    const ctx = this.ensureContext();
    if (!this.sfxGain) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(580, now);
    osc.frequency.setValueAtTime(840, now + 0.025);
    g.gain.setValueAtTime(0.08, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
    osc.connect(g);
    g.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + 0.065);
  }
}
