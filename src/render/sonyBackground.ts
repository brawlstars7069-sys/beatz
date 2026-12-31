import { LANE_COLORS } from '../config/constants';
import type { RealtimeBands } from '../types/game';

interface Ripple {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  color: string;
  alpha: number;
}

interface DustParticle {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  speed: number;
  size: number;
  hueIdx: number;
  phase: number;
}

/**
 * Abstract reactive background inspired by iconic flowing neon waves,
 * spectral bands, gradients, and particle fields (no brand logos or trademarks).
 * Reacts smoothly to bass/mid/high audio bands, player hits, and misses.
 */
export class SonyReactiveBackground {
  private time = 0;
  private ripples: Ripple[] = [];
  private dust: DustParticle[] = [];
  private glitchTimer = 0;
  private smoothBass = 0.1;
  private smoothMid = 0.1;
  private smoothHigh = 0.1;
  private pulseFlash = 0;

  constructor() {
    for (let i = 0; i < 42; i++) {
      this.dust.push({
        x: Math.random(),
        y: Math.random(),
        speed: 0.015 + Math.random() * 0.045,
        size: 2 + Math.floor(Math.random() * 3) * 2,
        hueIdx: i % 4,
        phase: Math.random() * Math.PI * 2,
      });
    }
  }

  public addRipple(x: number, y: number, color: string, intensity = 0.8): void {
    this.ripples.push({
      x,
      y,
      radius: 14,
      maxRadius: 190 + intensity * 260,
      color,
      alpha: 0.48 * Math.min(1, intensity),
    });
    this.pulseFlash = Math.min(0.28, this.pulseFlash + intensity * 0.12);
    if (this.ripples.length > 14) {
      this.ripples.shift();
    }
  }

  public triggerGlitch(durationSec = 0.18): void {
    this.glitchTimer = Math.max(this.glitchTimer, durationSec);
  }

  public reset(): void {
    this.ripples = [];
    this.glitchTimer = 0;
    this.pulseFlash = 0;
  }

  public update(dt: number, bands: RealtimeBands, reducedEffects: boolean): void {
    const lerp = Math.min(1, dt * 10);
    this.smoothBass += (bands.bass - this.smoothBass) * lerp;
    this.smoothMid += (bands.mid - this.smoothMid) * lerp;
    this.smoothHigh += (bands.high - this.smoothHigh) * lerp;

    const speedBoost = 1 + this.smoothBass * 1.4 + this.smoothMid * 0.8;
    this.time += dt * speedBoost;
    this.pulseFlash = Math.max(0, this.pulseFlash - dt * 1.4);
    this.glitchTimer = Math.max(0, this.glitchTimer - dt);

    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const r = this.ripples[i];
      r.radius += dt * (460 + this.smoothBass * 200);
      r.alpha -= dt * 0.9;
      if (r.alpha <= 0 || r.radius >= r.maxRadius) {
        this.ripples.splice(i, 1);
      }
    }

    const dustMult = reducedEffects ? 0.4 : 1 + this.smoothHigh * 2.2;
    for (const p of this.dust) {
      p.y -= p.speed * dt * dustMult;
      if (p.y < -0.02) {
        p.y = 1.02;
        p.x = Math.random();
      }
    }
  }

  public render(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    horizonY: number,
    bands: RealtimeBands,
    reducedEffects: boolean,
  ): void {
    const hueShift = (this.time * 9 + this.smoothMid * 42) % 360;

    // 1. Dynamic dark atmospheric gradient so the road stays crisp & readable
    const sky = ctx.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, `hsl(${(252 + hueShift * 0.14) % 360}, 62%, 7%)`);
    sky.addColorStop(0.28, `hsl(${(274 + hueShift * 0.18) % 360}, 65%, ${11 + this.smoothBass * 7}%)`);
    sky.addColorStop(0.65, '#090418');
    sky.addColorStop(1, '#060312');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);

    // 2. Ambient radial bass aura behind the horizon
    const auraR = Math.min(w, h) * (0.34 + this.smoothBass * 0.18);
    const aura = ctx.createRadialGradient(w * 0.5, horizonY, 8, w * 0.5, horizonY, auraR);
    aura.addColorStop(0, `hsla(${(305 + hueShift * 0.35) % 360}, 95%, 60%, ${0.26 + this.smoothBass * 0.2})`);
    aura.addColorStop(0.45, `hsla(${(190 + hueShift * 0.25) % 360}, 95%, 55%, ${0.14 + this.smoothMid * 0.1})`);
    aura.addColorStop(1, 'rgba(9, 4, 24, 0)');
    ctx.fillStyle = aura;
    ctx.fillRect(0, Math.max(0, horizonY - auraR), w, auraR * 2);

    // 3. Abstract flowing neon silk waves (Sony-inspired spectral ribbons)
    const waveCount = reducedEffects ? 2 : 4;
    const baseAmp = reducedEffects ? 16 : 24 + this.smoothBass * 46;
    const chromaticOffset = this.glitchTimer > 0 && !reducedEffects ? 9 : this.smoothMid * 4;

    ctx.save();
    for (let layer = 0; layer < waveCount; layer++) {
      const yCenter = horizonY + (layer - 1.5) * 26;
      const freq = 0.0042 + layer * 0.0014;
      const amp = baseAmp * (0.55 + layer * 0.22);
      const speed = this.time * (0.85 + layer * 0.28);
      const color = LANE_COLORS[layer % LANE_COLORS.length];

      ctx.beginPath();
      const step = Math.max(10, Math.floor(w / 64));
      for (let x = -step; x <= w + step; x += step) {
        const y =
          yCenter +
          Math.sin(x * freq + speed) * amp * 0.65 +
          Math.sin(x * freq * 2.1 - speed * 1.4) * amp * 0.35;
        if (x === -step) ctx.moveTo(x + chromaticOffset * (layer % 2 === 0 ? 1 : -1), y);
        else ctx.lineTo(x + chromaticOffset * (layer % 2 === 0 ? 1 : -1), y);
      }
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.16 + this.smoothMid * 0.14;
      ctx.lineWidth = layer === 0 ? 3 : 2;
      ctx.stroke();
    }
    ctx.restore();

    // 4. Pixel spectral equalizer bars along the horizon line
    const barCount = Math.min(48, Math.max(24, Math.floor(w / 28)));
    const barW = w / barCount;
    const spec = bands.spectrum;
    ctx.save();
    for (let i = 0; i < barCount; i++) {
      // Mirror spectrum around the center for symmetrical futuristic look
      const distNorm = Math.abs(i - (barCount - 1) * 0.5) / (barCount * 0.5);
      const binIdx = Math.min(spec.length - 1, Math.floor(distNorm * 58));
      const val = (spec[binIdx] ?? 0) / 255;
      const barH = 4 + val * (reducedEffects ? 38 : 78 + this.smoothBass * 28);
      const bx = Math.floor(i * barW);
      ctx.fillStyle = LANE_COLORS[Math.min(3, Math.floor(distNorm * 4))];
      ctx.globalAlpha = 0.12 + val * 0.32;
      ctx.fillRect(bx + 2, Math.floor(horizonY - barH), Math.max(3, Math.floor(barW - 4)), Math.floor(barH));
    }
    ctx.restore();

    // 5. Drifting neon pixel dust particles
    ctx.save();
    for (const p of this.dust) {
      const px = Math.floor((p.x + Math.sin(this.time * 0.5 + p.phase) * 0.015) * w);
      const py = Math.floor(p.y * h);
      ctx.fillStyle = LANE_COLORS[p.hueIdx];
      ctx.globalAlpha = 0.25 + this.smoothHigh * 0.38;
      ctx.fillRect(px, py, p.size, p.size);
    }
    ctx.restore();

    // 6. Player hit shockwave ripples
    ctx.save();
    for (const r of this.ripples) {
      ctx.beginPath();
      ctx.arc(r.x, r.y, r.radius, 0, Math.PI * 2);
      ctx.strokeStyle = r.color;
      ctx.globalAlpha = Math.max(0, r.alpha);
      ctx.lineWidth = 3;
      ctx.stroke();
    }
    ctx.restore();

    // Subtle soft flash on strong hits (kept well below WCAG 2.3.1 limit)
    if (!reducedEffects && this.pulseFlash > 0.01) {
      ctx.fillStyle = `rgba(255, 255, 255, ${this.pulseFlash * 0.18})`;
      ctx.fillRect(0, 0, w, h);
    }

    // Brief horizontal glitch slices on miss
    if (!reducedEffects && this.glitchTimer > 0) {
      ctx.save();
      const slices = 5;
      for (let i = 0; i < slices; i++) {
        const sy = Math.floor(Math.random() * h);
        const sh = 6 + Math.floor(Math.random() * 18);
        const shift = (Math.random() - 0.5) * 28;
        ctx.fillStyle = i % 2 === 0 ? 'rgba(255, 43, 214, 0.22)' : 'rgba(0, 245, 255, 0.22)';
        ctx.fillRect(shift, sy, w, sh);
      }
      ctx.restore();
    }
  }
}
