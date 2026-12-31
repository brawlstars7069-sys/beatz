import type { RealtimeBands, DynamicVisualState } from '../types/game';

interface Ripple {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  color: string;
  alpha: number;
}

interface DropShockwave {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  strength: number;
  alpha: number;
}

interface Speedline {
  angle: number; // radial angle from horizon center
  dist: number; // normalized 0.15..1.4
  speed: number;
  length: number;
  width: number;
  colorIdx: number;
}

interface BokehParticle {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  speed: number;
  radius: number;
  phase: number;
  alpha: number;
  hueBias: number; // 0 = icy blue, 1 = cyan/white, 2 = warm tint on overdrive
}

const VFD_MAX_COLS = 32;
const VFD_SEG_COUNT = 12;
const VFD_HOLD_SEC = 0.24;
const VFD_FALL_SEGS_PER_SEC = 6.5;

const FREQ_LABELS: Array<{ normX: number; text: string }> = [
  { normX: 0.04, text: '63Hz' },
  { normX: 0.13, text: '160Hz' },
  { normX: 0.22, text: '400Hz' },
  { normX: 0.78, text: '2.5kHz' },
  { normX: 0.87, text: '6.3kHz' },
  { normX: 0.96, text: '16kHz' },
];

function lerpVal(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpRgb(
  c1: [number, number, number],
  c2: [number, number, number],
  t: number,
): [number, number, number] {
  const k = Math.max(0, Math.min(1, t));
  return [
    Math.round(c1[0] + (c2[0] - c1[0]) * k),
    Math.round(c1[1] + (c2[1] - c1[1]) * k),
    Math.round(c1[2] + (c2[2] - c1[2]) * k),
  ];
}

function rgba(c: [number, number, number], a: number): string {
  return `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${Math.max(0, Math.min(1, a)).toFixed(3)})`;
}

/**
 * Translucent volumetric 3D silk-wave backdrop inspired by deep sapphire desktop
 * wave aesthetics, paired with a retro 80s/90s JDM car-stereo VFD segmented
 * spectrum analyzer along the horizon. Zero brand logos or trademarks.
 */
export class SonyReactiveBackground {
  private time = 0;
  private ripples: Ripple[] = [];
  private shockwaves: DropShockwave[] = [];
  private speedlines: Speedline[] = [];
  private bokeh: BokehParticle[] = [];
  private glitchTimer = 0;
  private smoothBass = 0.1;
  private smoothMid = 0.1;
  private smoothHigh = 0.1;
  private pulseFlash = 0;

  // Smoothed dynamic section scalars (driven only when dyn.active is true in BeatZ)
  private smoothIntensity = 0.45;
  private smoothOverdrive = 0;
  private smoothBreakdown = 0;
  private smoothBuildup = 0;
  private smoothBrightness = 0.5;

  // JDM VFD per-column state
  private vfdLevels = new Float32Array(VFD_MAX_COLS);
  private vfdPeaks = new Float32Array(VFD_MAX_COLS);
  private vfdHoldTimers = new Float32Array(VFD_MAX_COLS);

  constructor() {
    for (let i = 0; i < 54; i++) {
      this.bokeh.push({
        x: Math.random(),
        y: Math.random(),
        speed: 0.012 + Math.random() * 0.036,
        radius: 1.5 + Math.random() * 4.5,
        phase: Math.random() * Math.PI * 2,
        alpha: 0.2 + Math.random() * 0.45,
        hueBias: i % 3,
      });
    }
    // Pre-seed peripheral speedlines strictly avoiding the central highway cone
    for (let i = 0; i < 28; i++) {
      const side = i % 2 === 0 ? 0 : Math.PI;
      const spread = (Math.random() - 0.5) * 0.92;
      this.speedlines.push({
        angle: side + spread,
        dist: 0.25 + Math.random() * 1.15,
        speed: 0.8 + Math.random() * 1.35,
        length: 0.08 + Math.random() * 0.18,
        width: 1.5 + Math.random() * 2.2,
        colorIdx: i % 3,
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
      alpha: 0.45 * Math.min(1, intensity),
    });
    this.pulseFlash = Math.min(0.24, this.pulseFlash + intensity * 0.1);
    if (this.ripples.length > 14) {
      this.ripples.shift();
    }
  }

  public triggerDropShockwave(x: number, y: number, strength = 1): void {
    const s = Math.max(0.35, Math.min(1.2, strength));
    this.shockwaves.push({
      x,
      y,
      radius: 18,
      maxRadius: 900 + s * 450,
      strength: s,
      alpha: Math.min(0.85, 0.55 + s * 0.28),
    });
    this.pulseFlash = Math.min(0.32, this.pulseFlash + 0.18 * s);
    if (this.shockwaves.length > 4) {
      this.shockwaves.shift();
    }
  }

  public triggerGlitch(durationSec = 0.18): void {
    this.glitchTimer = Math.max(this.glitchTimer, durationSec);
  }

  public reset(): void {
    this.ripples = [];
    this.shockwaves = [];
    this.glitchTimer = 0;
    this.pulseFlash = 0;
    this.smoothOverdrive = 0;
    this.smoothBreakdown = 0;
    this.smoothBuildup = 0;
    this.vfdLevels.fill(0);
    this.vfdPeaks.fill(0);
    this.vfdHoldTimers.fill(0);
  }

  public update(
    dt: number,
    bands: RealtimeBands,
    reducedEffects: boolean,
    dyn?: DynamicVisualState,
  ): void {
    const lerp = Math.min(1, dt * 10);
    this.smoothBass += (bands.bass - this.smoothBass) * lerp;
    this.smoothMid += (bands.mid - this.smoothMid) * lerp;
    this.smoothHigh += (bands.high - this.smoothHigh) * lerp;

    const dynLerp = Math.min(1, dt * 4.5);
    const active = Boolean(dyn?.active);
    const targetOverdrive = active
      ? dyn!.sectionKind === 'drop'
        ? 1.0
        : dyn!.sectionKind === 'surge'
          ? 0.45
          : 0
      : 0;
    const targetBreakdown = active && dyn!.sectionKind === 'breakdown' ? 1.0 : 0;
    const targetBuildup = active ? dyn!.buildupProgress : 0;
    const targetIntensity = active ? dyn!.intensity : 0.45;
    const targetBrightness = active ? dyn!.brightness : 0.5;

    this.smoothOverdrive = lerpVal(this.smoothOverdrive, targetOverdrive, dynLerp);
    this.smoothBreakdown = lerpVal(this.smoothBreakdown, targetBreakdown, dynLerp);
    this.smoothBuildup = lerpVal(this.smoothBuildup, targetBuildup, Math.min(1, dt * 7));
    this.smoothIntensity = lerpVal(this.smoothIntensity, targetIntensity, dynLerp);
    this.smoothBrightness = lerpVal(this.smoothBrightness, targetBrightness, dynLerp);

    const speedBoost =
      (1 + this.smoothBass * 1.1 + this.smoothMid * 0.65) *
      (1 + this.smoothOverdrive * 0.65 - this.smoothBreakdown * 0.45);
    this.time += dt * Math.max(0.32, speedBoost);
    this.pulseFlash = Math.max(0, this.pulseFlash - dt * 1.45);
    this.glitchTimer = Math.max(0, this.glitchTimer - dt);

    // Hit ripples
    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const r = this.ripples[i];
      r.radius += dt * (460 + this.smoothBass * 200);
      r.alpha -= dt * 0.9;
      if (r.alpha <= 0 || r.radius >= r.maxRadius) {
        this.ripples.splice(i, 1);
      }
    }

    // Expanding drop shockwave rings
    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const sw = this.shockwaves[i];
      sw.radius += dt * (780 + sw.strength * 340);
      sw.alpha -= dt * 1.05;
      if (sw.alpha <= 0 || sw.radius >= sw.maxRadius) {
        this.shockwaves.splice(i, 1);
      }
    }

    // Bokeh particles (pull gently toward horizon center on buildup; radiate on drop/surge)
    const dustMult = reducedEffects
      ? 0.35
      : 1 + this.smoothHigh * 1.6 + this.smoothOverdrive * 1.1 - this.smoothBreakdown * 0.45;
    for (const p of this.bokeh) {
      if (this.smoothBuildup > 0.12 && !reducedEffects) {
        const pull = dt * (0.28 + this.smoothBuildup * 0.52);
        p.x += (0.5 - p.x) * pull;
        p.y += (0.23 - p.y) * pull;
        if (Math.hypot(p.x - 0.5, p.y - 0.23) < 0.03) {
          p.x = Math.random();
          p.y = Math.random() < 0.5 ? 0.98 : 0.02;
        }
      } else if (this.smoothOverdrive > 0.2 && !reducedEffects) {
        const dx = p.x - 0.5;
        const dy = p.y - 0.23;
        const len = Math.max(0.06, Math.hypot(dx, dy));
        p.x += (dx / len) * dt * (0.14 + this.smoothOverdrive * 0.22);
        p.y += (dy / len) * dt * (0.14 + this.smoothOverdrive * 0.22);
        if (p.x < -0.05 || p.x > 1.05 || p.y < -0.05 || p.y > 1.05) {
          p.x = 0.5 + (Math.random() - 0.5) * 0.24;
          p.y = 0.23 + (Math.random() - 0.5) * 0.12;
        }
      } else {
        p.y -= p.speed * dt * dustMult;
        p.x += Math.sin(this.time * 0.25 + p.phase) * dt * 0.008;
        if (p.y < -0.04) {
          p.y = 1.04;
          p.x = Math.random();
        }
      }
    }

    // Peripheral speedlines
    if (this.smoothOverdrive > 0.05 && !reducedEffects) {
      const speedScale = 0.8 + this.smoothOverdrive * 1.45;
      for (const sl of this.speedlines) {
        sl.dist += sl.speed * dt * speedScale;
        if (sl.dist > 1.45) {
          sl.dist = 0.18 + Math.random() * 0.15;
        }
      }
    }

    // Classic JDM VFD spectrum analyzer columns (logarithmic frequency mapping)
    const spec = bands.spectrum;
    const specLen = spec.length;
    if (specLen > 0) {
      for (let i = 0; i < VFD_MAX_COLS; i++) {
        const f0 = Math.pow(i / VFD_MAX_COLS, 1.55);
        const f1 = Math.pow((i + 1) / VFD_MAX_COLS, 1.55);
        const b0 = Math.min(specLen - 1, Math.floor(f0 * (specLen * 0.78)));
        const b1 = Math.max(b0, Math.min(specLen - 1, Math.floor(f1 * (specLen * 0.78))));
        let sum = 0;
        let cnt = 0;
        for (let b = b0; b <= b1; b++) {
          sum += spec[b];
          cnt++;
        }
        const norm = (cnt > 0 ? sum / cnt : 0) / 255;
        // Slight high-band tilt so treble columns dance cleanly like a car stereo VFD
        const tilt = 0.92 + (i / VFD_MAX_COLS) * 0.55;
        const targetSeg = Math.min(VFD_SEG_COUNT, norm * tilt * VFD_SEG_COUNT * 1.15);

        const prev = this.vfdLevels[i];
        const rate = targetSeg > prev ? 22 : 10;
        const cur = prev + (targetSeg - prev) * Math.min(1, dt * rate);
        this.vfdLevels[i] = cur;

        if (cur >= this.vfdPeaks[i]) {
          this.vfdPeaks[i] = cur;
          this.vfdHoldTimers[i] = VFD_HOLD_SEC;
        } else if (this.vfdHoldTimers[i] > 0) {
          this.vfdHoldTimers[i] = Math.max(0, this.vfdHoldTimers[i] - dt);
        } else {
          this.vfdPeaks[i] = Math.max(cur, this.vfdPeaks[i] - VFD_FALL_SEGS_PER_SEC * dt);
        }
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
    dyn?: DynamicVisualState,
  ): void {
    void bands;
    const od = this.smoothOverdrive;
    const bd = this.smoothBreakdown;
    const bu = this.smoothBuildup;

    // 1. Deep Midnight-Sapphire atmospheric gradient (inspired by Wave PS3 desktop wallpaper)
    const topCol = lerpRgb(
      lerpRgb([2, 5, 15], [4, 7, 16], bd),
      [14, 4, 24],
      od,
    );
    const midCol = lerpRgb(
      lerpRgb([5, 14, 36], [7, 12, 24], bd),
      [34, 8, 52],
      od * 0.85,
    );
    const botCol = lerpRgb(
      [3, 8, 22],
      [10, 4, 20],
      od * 0.7,
    );

    const sky = ctx.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, rgba(topCol, 1));
    sky.addColorStop(0.32, rgba(midCol, 1));
    sky.addColorStop(0.72, rgba(botCol, 1));
    sky.addColorStop(1, '#02040d');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);

    // 2. Signature lower-left & horizon royal cerulean ambient light blooms
    const bloomAlpha = (0.48 + this.smoothBass * 0.18) * (1 - bd * 0.45);
    const llBloomR = Math.max(w, h) * 0.62;
    const llPrimary = lerpRgb([13, 86, 168], [160, 26, 122], od * 0.72);
    const llSecondary = lerpRgb([8, 41, 92], [58, 12, 86], od * 0.68);
    const llGrad = ctx.createRadialGradient(w * 0.14, h * 0.88, 10, w * 0.14, h * 0.88, llBloomR);
    llGrad.addColorStop(0, rgba(llPrimary, bloomAlpha * 0.72));
    llGrad.addColorStop(0.45, rgba(llSecondary, bloomAlpha * 0.36));
    llGrad.addColorStop(1, 'rgba(2, 5, 15, 0)');
    ctx.fillStyle = llGrad;
    ctx.fillRect(0, 0, w, h);

    // Subtle right-horizon atmospheric aura reacting to bass & buildup warmth
    const auraR = Math.min(w, h) * (0.42 + this.smoothBass * 0.18 + bu * 0.12);
    const auraCol = lerpRgb(
      lerpRgb([18, 102, 198], [235, 120, 42], bu * 0.55),
      [255, 43, 214],
      od * 0.62,
    );
    const aura = ctx.createRadialGradient(w * 0.5, horizonY, 8, w * 0.5, horizonY, auraR);
    aura.addColorStop(0, rgba(auraCol, (0.28 + this.smoothBass * 0.2 + od * 0.18) * (1 - bd * 0.4)));
    aura.addColorStop(0.5, rgba(lerpRgb([12, 58, 132], [85, 22, 118], od), 0.14));
    aura.addColorStop(1, 'rgba(2, 5, 15, 0)');
    ctx.fillStyle = aura;
    ctx.fillRect(0, Math.max(0, horizonY - auraR), w, auraR * 2);

    // 3. Layered Translucent 3D Silk Wave Ribbons (screen-blended volumetric cloth)
    const waveCount = reducedEffects ? 3 : 5;
    const baseAmp =
      (reducedEffects ? 18 : 28 + this.smoothBass * 34 + this.smoothMid * 16) *
      (1 + od * 0.32 - bd * 0.32);
    const chromaticOffset = this.glitchTimer > 0 && !reducedEffects ? 8 : 0;

    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    const step = Math.max(12, Math.floor(w / 56));

    for (let layer = 0; layer < waveCount; layer++) {
      const layerFrac = layer / Math.max(1, waveCount - 1);
      const yBase = horizonY - 46 + layerFrac * 136;
      const freq = 0.0024 + layer * 0.00055;
      const speed = this.time * (0.42 + layer * 0.14);
      const amp = baseAmp * (0.72 + layerFrac * 0.48);
      const phase = layer * 1.35 + this.smoothBrightness * 0.8;

      const crestBase: [number, number, number] = lerpRgb(
        lerpRgb([210, 236, 255], [150, 195, 235], layerFrac * 0.7),
        layer % 2 === 0 ? [0, 245, 255] : [255, 128, 220],
        od * 0.75 + bu * 0.25,
      );
      const bodyBase: [number, number, number] = lerpRgb(
        lerpRgb([22, 92, 190], [18, 52, 132], layerFrac),
        layer % 2 === 0 ? [125, 28, 175] : [220, 48, 140],
        od * 0.72,
      );

      // Build twisted volumetric silk sheet path (top ridge -> bottom fold)
      const xs: number[] = [];
      const topYs: number[] = [];
      const botYs: number[] = [];
      for (let x = -24; x <= w + 24 + step; x += step) {
        const yTop =
          yBase +
          Math.sin(x * freq + speed + phase) * amp * 0.68 +
          Math.sin(x * freq * 1.9 - speed * 0.72 + layer) * amp * 0.32;
        const twist = 0.55 + 0.45 * Math.sin(x * freq * 1.35 - speed * 0.9 + layer * 2.1);
        const thick = (34 + layerFrac * 56 + this.smoothBass * 22) * twist;
        xs.push(x + chromaticOffset * (layer % 2 === 0 ? 1 : -1));
        topYs.push(yTop);
        botYs.push(yTop + thick);
      }

      const sheetGrad = ctx.createLinearGradient(0, yBase - amp, 0, yBase + amp + 110);
      const topAlpha = (0.20 + (1 - layerFrac) * 0.14 + od * 0.08) * (1 - bd * 0.35);
      const midAlpha = (0.11 + (1 - layerFrac) * 0.06) * (1 - bd * 0.3);
      sheetGrad.addColorStop(0, rgba(crestBase, topAlpha));
      sheetGrad.addColorStop(0.32, rgba(bodyBase, midAlpha));
      sheetGrad.addColorStop(1, rgba(bodyBase, 0));

      ctx.beginPath();
      ctx.moveTo(xs[0], topYs[0]);
      for (let i = 1; i < xs.length; i++) {
        ctx.lineTo(xs[i], topYs[i]);
      }
      for (let i = xs.length - 1; i >= 0; i--) {
        ctx.lineTo(xs[i], botYs[i]);
      }
      ctx.closePath();
      ctx.fillStyle = sheetGrad;
      ctx.fill();

      // Luminous specular silk crest highlight along primary ridges
      ctx.beginPath();
      ctx.moveTo(xs[0], topYs[0]);
      for (let i = 1; i < xs.length; i++) {
        ctx.lineTo(xs[i], topYs[i]);
      }
      ctx.strokeStyle = rgba(
        crestBase,
        (layer < 2 ? 0.36 : 0.18) * (1 - bd * 0.35) + od * 0.12,
      );
      ctx.lineWidth = layer === 0 ? 2.2 : 1.25;
      ctx.stroke();
    }
    ctx.restore();

    // 4. Glowing Bokeh Micro-Particles (soft halo + crisp bright core)
    const bokehCount = reducedEffects ? 24 : this.bokeh.length;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < bokehCount; i++) {
      const p = this.bokeh[i];
      const px = p.x * w;
      const py = p.y * h;
      const twinkle = 0.72 + 0.28 * Math.sin(this.time * 1.9 + p.phase);
      const a = p.alpha * twinkle * (0.65 + this.smoothHigh * 0.35) * (1 - bd * 0.3);
      const r = p.radius * (1 + this.smoothHigh * 0.35 + od * 0.25);

      const coreCol: [number, number, number] =
        p.hueBias === 2 && od > 0.2
          ? lerpRgb([220, 240, 255], [255, 195, 110], od)
          : p.hueBias === 1
            ? lerpRgb([180, 232, 255], [0, 245, 255], od * 0.5)
            : [220, 240, 255];

      // Soft outer halo
      ctx.fillStyle = rgba(coreCol, a * 0.22);
      ctx.beginPath();
      ctx.arc(px, py, r * 2.6, 0, Math.PI * 2);
      ctx.fill();

      // Bright inner core
      ctx.fillStyle = rgba(coreCol, a * 0.82);
      ctx.beginPath();
      ctx.arc(px, py, Math.max(1, r * 0.65), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // 5. Classic 80s/90s JDM Car-Stereo VFD Segmented Spectrum Analyzer
    this.renderJdmVfd(ctx, w, h, horizonY, reducedEffects, od, bd);

    // 6. BeatZ dynamic transition effects (strictly when active in BeatZ)
    if (dyn?.active) {
      // Peripheral neon speedlines radiating from horizon center
      if (!reducedEffects && this.smoothOverdrive > 0.06) {
        const cx = w * 0.5;
        const maxDiag = Math.hypot(w * 0.55, h * 0.78);
        const roadKeepoutX = Math.min(w * 0.36, 430);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (const sl of this.speedlines) {
          const x0 = cx + Math.cos(sl.angle) * (sl.dist * maxDiag);
          const y0 = horizonY + Math.sin(sl.angle) * (sl.dist * maxDiag);
          const x1 = cx + Math.cos(sl.angle) * ((sl.dist + sl.length) * maxDiag);
          const y1 = horizonY + Math.sin(sl.angle) * ((sl.dist + sl.length) * maxDiag);
          if (Math.abs(x0 - cx) < roadKeepoutX && y0 > horizonY - 20) continue;

          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
          ctx.strokeStyle =
            sl.colorIdx === 0 ? '#00f5ff' : sl.colorIdx === 1 ? '#ff2bd6' : '#ffcf33';
          ctx.globalAlpha = this.smoothOverdrive * 0.36;
          ctx.lineWidth = sl.width;
          ctx.stroke();
        }
        ctx.restore();
      }

      // Expanding drop shockwave rings from horizon center
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (const sw of this.shockwaves) {
        ctx.beginPath();
        ctx.arc(sw.x, sw.y, sw.radius, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(255, 43, 214, ${Math.max(0, sw.alpha).toFixed(3)})`;
        ctx.lineWidth = 4 + sw.strength * 4;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(sw.x, sw.y, Math.max(4, sw.radius * 0.92), 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(0, 245, 255, ${Math.max(0, sw.alpha * 0.72).toFixed(3)})`;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.restore();

      // Build-up anticipation: darkening outer vignette + converging horizon charge line
      if (bu > 0.05) {
        const vig = ctx.createRadialGradient(
          w * 0.5,
          horizonY,
          Math.min(w, h) * 0.25,
          w * 0.5,
          h * 0.5,
          Math.max(w, h) * 0.75,
        );
        vig.addColorStop(0, 'rgba(0, 0, 0, 0)');
        vig.addColorStop(1, `rgba(2, 1, 10, ${(bu * 0.42).toFixed(3)})`);
        ctx.fillStyle = vig;
        ctx.fillRect(0, 0, w, h);

        const beamHalf = (w * 0.5) * bu;
        ctx.save();
        ctx.fillStyle = `rgba(255, 196, 56, ${(0.28 + bu * 0.5).toFixed(3)})`;
        ctx.fillRect(w * 0.5 - beamHalf, horizonY - 1.5, beamHalf * 2, 3);
        ctx.restore();
      }
    }

    // 7. Player hit shockwave ripples
    ctx.save();
    for (const r of this.ripples) {
      ctx.beginPath();
      ctx.arc(r.x, r.y, r.radius, 0, Math.PI * 2);
      ctx.strokeStyle = r.color;
      ctx.globalAlpha = Math.max(0, r.alpha);
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }
    ctx.restore();

    // Subtle soft flash on strong hits / drops (kept safely under WCAG 2.3.1 limit)
    if (!reducedEffects && this.pulseFlash > 0.01) {
      ctx.fillStyle = `rgba(220, 240, 255, ${this.pulseFlash * 0.16})`;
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

  private renderJdmVfd(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    horizonY: number,
    reducedEffects: boolean,
    od: number,
    bd: number,
  ): void {
    void h;
    const isNarrow = w < 640;
    const colCount = isNarrow ? 16 : 28;
    const padX = isNarrow ? 10 : 24;
    const totalW = Math.max(120, w - padX * 2);
    const colStride = totalW / colCount;
    const colW = Math.max(4, Math.floor(colStride - (isNarrow ? 4 : 6)));
    const segH = reducedEffects ? 5 : isNarrow ? 5 : 6;
    const segGap = 2;
    const vfdH = VFD_SEG_COUNT * (segH + segGap);
    const baseY = Math.floor(horizonY - 2);
    const topY = baseY - vfdH;

    ctx.save();

    // Smoked translucent VFD shelf faceplate behind analyzer
    ctx.fillStyle = 'rgba(2, 8, 16, 0.52)';
    ctx.fillRect(padX - 6, topY - 12, totalW + 12, vfdH + 22);
    ctx.strokeStyle = rgba([0, 245, 200], 0.16 + od * 0.12);
    ctx.lineWidth = 1;
    ctx.strokeRect(padX - 6, topY - 12, totalW + 12, vfdH + 22);

    // Faint horizontal dB grid lines
    const dbLines = [
      { row: VFD_SEG_COUNT - 1, label: '0dB' },
      { row: Math.floor(VFD_SEG_COUNT * 0.55), label: '-6dB' },
      { row: Math.floor(VFD_SEG_COUNT * 0.2), label: '-12dB' },
    ];
    ctx.font = `700 ${isNarrow ? 7 : 8}px "JetBrains Mono", monospace`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    for (const dl of dbLines) {
      const ly = baseY - (dl.row + 0.5) * (segH + segGap);
      ctx.fillStyle = 'rgba(0, 245, 200, 0.08)';
      ctx.fillRect(padX - 2, ly, totalW + 4, 1);
      if (!isNarrow) {
        ctx.fillStyle = 'rgba(130, 225, 215, 0.36)';
        ctx.fillText(dl.label, padX, ly - 5);
      }
    }

    // Active phosphor palette (subtle heat shift during BeatZ drop/overdrive)
    const mintCol: [number, number, number] = lerpRgb([0, 245, 200], [64, 245, 255], od * 0.38);
    const amberCol: [number, number, number] = [255, 207, 51];
    const redCol: [number, number, number] = [255, 46, 85];
    const vfdAlpha = 0.88 - bd * 0.26;

    for (let i = 0; i < colCount; i++) {
      // Sample evenly from VFD_MAX_COLS state
      const stateIdx = Math.min(
        VFD_MAX_COLS - 1,
        Math.floor((i / colCount) * VFD_MAX_COLS),
      );
      const level = this.vfdLevels[stateIdx];
      const peak = this.vfdPeaks[stateIdx];
      const activeSegs = Math.floor(level);
      const peakRow = Math.min(VFD_SEG_COUNT - 1, Math.floor(peak));
      const bx = Math.floor(padX + i * colStride + (colStride - colW) * 0.5);

      for (let s = 0; s < VFD_SEG_COUNT; s++) {
        const sy = Math.floor(baseY - (s + 1) * (segH + segGap) + segGap);
        const isLit = s < activeSegs;
        const isPeak = peak > 0.6 && s === peakRow && !isLit;

        if (!isLit && !isPeak) {
          // Unlit ghost VFD matrix
          ctx.fillStyle = 'rgba(15, 115, 120, 0.11)';
          ctx.fillRect(bx, sy, colW, segH);
          continue;
        }

        const baseColor = s >= 10 ? redCol : s >= 7 ? amberCol : mintCol;
        ctx.fillStyle = rgba(baseColor, isPeak ? Math.min(1, vfdAlpha + 0.12) : vfdAlpha);
        ctx.fillRect(bx, sy, colW, segH);

        // Bright inner fluorescent filament strip
        if (segH >= 4) {
          ctx.fillStyle = rgba([255, 255, 255], isPeak ? 0.55 : 0.28);
          ctx.fillRect(bx + 1, sy + Math.floor(segH * 0.35), Math.max(1, colW - 2), 1);
        }
      }

      // Faint 3-segment mirrored smoked-glass reflection below horizonY
      const reflMax = Math.min(3, activeSegs);
      for (let s = 0; s < reflMax; s++) {
        const sy = Math.floor(horizonY + 4 + s * (segH + segGap));
        const rAlpha = (0.14 - s * 0.04) * vfdAlpha;
        ctx.fillStyle = rgba(mintCol, rAlpha);
        ctx.fillRect(bx, sy, colW, Math.max(2, segH - 1));
      }
    }

    // Subtle retro frequency labels on the outer wings (unobstructed by the road)
    if (!isNarrow) {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.font = '700 8px "JetBrains Mono", monospace';
      ctx.fillStyle = 'rgba(120, 235, 220, 0.42)';
      for (const fl of FREQ_LABELS) {
        ctx.fillText(fl.text, padX + totalW * fl.normX, baseY + 4);
      }
    }

    ctx.restore();
  }
}
