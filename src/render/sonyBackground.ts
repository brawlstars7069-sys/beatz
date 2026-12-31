import type { DynamicVisualState, RealtimeBands } from '../types/game';

interface HitBloom {
  x: number;
  y: number;
  radius: number;
  color: [number, number, number];
  life: number;
  maxLife: number;
  alpha: number;
}

interface DustMote {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  vx: number;
  vy: number;
  radius: number;
  alpha: number;
  phase: number;
  soft: boolean; // true = smooth radial out-of-focus mote (zero ring/border)
  tint: 0 | 1 | 2; // 0 = silver-white, 1 = dusty plum, 2 = pale cyan
}

interface WindWisp {
  side: -1 | 1;
  xNorm: number; // distance from horizon center
  yNorm: number;
  speed: number;
  len: number;
  tint: 0 | 1; // 0 = silver-teal, 1 = muted plum
}

const EQ_HALF_BANDS = 23;
const EQ_SLOTS = 16;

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

function parseHexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  if (clean.length === 6) {
    const n = parseInt(clean, 16);
    if (Number.isFinite(n)) {
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }
  }
  return [140, 210, 230];
}

/**
 * Generates a tileable 256x256 analog film grain texture canvas once at startup.
 */
function createGrainCanvas(): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const gctx = c.getContext('2d');
  if (!gctx) return null;

  const img = gctx.createImageData(size, size);
  const d = img.data;
  let seed = 0x9e3779b9;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let i = 0; i < d.length; i += 4) {
    const n = (rand() + rand()) * 0.5; // mildly bell-curved grain
    if (n > 0.5) {
      // Subtle bright cool-neutral film speck
      const lum = 195 + Math.floor((n - 0.5) * 110);
      d[i] = Math.min(255, lum - 4);
      d[i + 1] = Math.min(255, lum);
      d[i + 2] = Math.min(255, lum + 7);
      d[i + 3] = Math.floor((n - 0.5) * 44);
    } else {
      // Subtle dark matte film speck
      d[i] = 2;
      d[i + 1] = 4;
      d[i + 2] = 6;
      d[i + 3] = Math.floor((0.5 - n) * 52);
    }
  }
  gctx.putImageData(img, 0, 0);
  return c;
}

/**
 * Atmospheric obsidian & frosted smoky silk-wave backdrop matched 1-to-1 to the
 * user's desktop wallpaper (grainy charcoal-obsidian sky, warm espresso-amber
 * lower-left glow, dusty plum left entry, petrol-teal caustic folds, crisp
 * micro-dust motes with zero ring borders), paired with the 45-column
 * center-symmetrical pixelated horizon equalizer and neon divider bar.
 */
export class SonyReactiveBackground {
  private time = 0;
  private blooms: HitBloom[] = [];
  private dust: DustMote[] = [];
  private wisps: WindWisp[] = [];
  private glitchTimer = 0;
  private smoothBass = 0.08;
  private smoothMid = 0.08;
  private smoothHigh = 0.08;
  private dropBloom = 0;
  private dropBloomStrength = 0;

  // Cached tileable film-grain pattern
  private grainCanvas: HTMLCanvasElement | null = null;
  private grainPattern: CanvasPattern | null = null;
  private grainTickTimer = 0;
  private grainOffsetX = 0;
  private grainOffsetY = 0;

  // Smoothed dynamic section scalars (driven only when dyn.active is true in BeatZ)
  private smoothOverdrive = 0;
  private smoothBreakdown = 0;
  private smoothBuildup = 0;
  private smoothBrightness = 0.5;

  // Center-symmetrical edge-to-edge pixelated LED horizon equalizer with phosphor afterglow trails
  private eqLevels = new Float32Array(EQ_HALF_BANDS);
  private eqBandRef = new Float32Array(EQ_HALF_BANDS).fill(0.55);
  private eqSegGlow = new Float32Array(EQ_HALF_BANDS * EQ_SLOTS);

  // Scratch buffers to avoid per-frame allocations inside wave loop
  private waveXs: number[] = [];
  private waveTopYs: number[] = [];
  private waveBotYs: number[] = [];

  constructor() {
    this.grainCanvas = createGrainCanvas();

    // 95 realistic micro-dust motes (concentrated naturally around the smoky wave band)
    for (let i = 0; i < 95; i++) {
      const nearWave = i < 58;
      const y = nearWave
        ? 0.16 + Math.random() * 0.44
        : Math.random();
      const x = Math.random();
      const isSoft = Math.random() < 0.22;
      const tint: 0 | 1 | 2 = x < 0.22 && Math.random() < 0.55
        ? 1
        : x > 0.62 && Math.random() < 0.5
          ? 2
          : 0;

      this.dust.push({
        x,
        y,
        vx: (Math.random() - 0.5) * 0.008,
        vy: -(0.003 + Math.random() * 0.011),
        radius: isSoft ? 1.6 + Math.random() * 1.1 : 0.55 + Math.random() * 0.8,
        alpha: isSoft ? 0.26 + Math.random() * 0.18 : 0.14 + Math.random() * 0.48,
        phase: Math.random() * Math.PI * 2,
        soft: isSoft,
        tint,
      });
    }

    // Subtle atmospheric edge wisps for BeatZ overdrive (no loud neon streaks)
    for (let i = 0; i < 16; i++) {
      this.wisps.push({
        side: i % 2 === 0 ? -1 : 1,
        xNorm: 0.26 + Math.random() * 0.24,
        yNorm: 0.26 + Math.random() * 0.68,
        speed: 0.35 + Math.random() * 0.55,
        len: 42 + Math.random() * 88,
        tint: i % 3 === 0 ? 1 : 0,
      });
    }
  }

  public addRipple(x: number, y: number, color: string, intensity = 0.8): void {
    // Soft localized ambient mist bloom — NO harsh expanding circle stroke rings
    this.blooms.push({
      x,
      y,
      radius: 90 + intensity * 120,
      color: parseHexToRgb(color),
      life: 0,
      maxLife: 0.22,
      alpha: Math.min(0.15, 0.09 + intensity * 0.06),
    });
    if (this.blooms.length > 8) {
      this.blooms.shift();
    }
  }

  public triggerDropShockwave(_x: number, _y: number, strength = 1): void {
    // Realistic decaying ambient wave illumination breath (zero giant double circles)
    this.dropBloom = 1.0;
    this.dropBloomStrength = Math.max(0.4, Math.min(1.0, strength));
  }

  public triggerGlitch(durationSec = 0.09): void {
    this.glitchTimer = Math.max(this.glitchTimer, Math.min(0.11, durationSec));
  }

  public reset(): void {
    this.blooms = [];
    this.glitchTimer = 0;
    this.dropBloom = 0;
    this.dropBloomStrength = 0;
    this.smoothOverdrive = 0;
    this.smoothBreakdown = 0;
    this.smoothBuildup = 0;
    this.eqLevels.fill(0);
    this.eqBandRef.fill(0.55);
    this.eqSegGlow.fill(0);
  }

  public update(
    dt: number,
    bands: RealtimeBands,
    reducedEffects: boolean,
    dyn?: DynamicVisualState,
  ): void {
    const lerp = Math.min(1, dt * 9);
    this.smoothBass += (bands.bass - this.smoothBass) * lerp;
    this.smoothMid += (bands.mid - this.smoothMid) * lerp;
    this.smoothHigh += (bands.high - this.smoothHigh) * lerp;

    const dynLerp = Math.min(1, dt * 3.8);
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
    const targetBrightness = active ? dyn!.brightness : 0.5;

    this.smoothOverdrive = lerpVal(this.smoothOverdrive, targetOverdrive, dynLerp);
    this.smoothBreakdown = lerpVal(this.smoothBreakdown, targetBreakdown, dynLerp);
    this.smoothBuildup = lerpVal(this.smoothBuildup, targetBuildup, Math.min(1, dt * 6));
    this.smoothBrightness = lerpVal(this.smoothBrightness, targetBrightness, dynLerp);

    const speedBoost =
      (1 + this.smoothBass * 0.55 + this.smoothMid * 0.3) *
      (1 + this.smoothOverdrive * 0.45 - this.smoothBreakdown * 0.4);
    this.time += dt * Math.max(0.28, speedBoost);
    this.dropBloom = Math.max(0, this.dropBloom - dt * 1.54); // ~0.65s smooth fade
    this.glitchTimer = Math.max(0, this.glitchTimer - dt);

    // Subtle film-grain jitter every ~55ms (static under reducedEffects)
    if (!reducedEffects) {
      this.grainTickTimer += dt;
      if (this.grainTickTimer >= 0.055) {
        this.grainTickTimer = 0;
        this.grainOffsetX = Math.floor(Math.random() * 256);
        this.grainOffsetY = Math.floor(Math.random() * 256);
      }
    }

    // Soft hit mist blooms
    for (let i = this.blooms.length - 1; i >= 0; i--) {
      const b = this.blooms[i];
      b.life += dt;
      if (b.life >= b.maxLife) {
        this.blooms.splice(i, 1);
      }
    }

    // Natural gentle dust mote drift
    const driftMult = reducedEffects
      ? 0.3
      : 1 + this.smoothBass * 0.45 + this.smoothOverdrive * 0.35 - this.smoothBreakdown * 0.35;
    for (const p of this.dust) {
      p.x += (p.vx + Math.sin(this.time * 0.35 + p.phase) * 0.0025) * dt * driftMult;
      p.y += p.vy * dt * driftMult;
      if (p.y < -0.02) {
        p.y = 1.02;
        p.x = Math.random();
      }
      if (p.x < -0.02) p.x = 1.02;
      else if (p.x > 1.02) p.x = -0.02;
    }

    // Subtle atmospheric edge wisps during BeatZ overdrive
    if (this.smoothOverdrive > 0.06 && !reducedEffects) {
      const wScale = 0.7 + this.smoothOverdrive * 1.1;
      for (const ws of this.wisps) {
        ws.xNorm += dt * ws.speed * 0.12 * wScale;
        if (ws.xNorm > 0.56) {
          ws.xNorm = 0.22 + Math.random() * 0.08;
          ws.yNorm = 0.25 + Math.random() * 0.68;
        }
      }
    }

    // 23-band logarithmic radial horizon equalizer (mirrored symmetrically from center outward)
    const decayRate = reducedEffects
      ? 6.5
      : Math.max(2.4, 4.0 + this.smoothOverdrive * 1.4 - this.smoothBreakdown * 1.2);
    const decayMul = Math.exp(-dt * decayRate);
    for (let k = 0; k < this.eqSegGlow.length; k++) {
      const g = this.eqSegGlow[k] * decayMul;
      this.eqSegGlow[k] = g < 0.01 ? 0 : g;
    }

    const spec = bands.spectrum;
    const specLen = spec.length;
    if (specLen > 2) {
      const maxBinCap = Math.min(specLen - 1, 115);
      for (let i = 0; i < EQ_HALF_BANDS; i++) {
        const bandNorm = i / Math.max(1, EQ_HALF_BANDS - 1);
        const f0 = Math.pow(i / EQ_HALF_BANDS, 1.48);
        const f1 = Math.pow((i + 1) / EQ_HALF_BANDS, 1.48);
        const b0 = Math.max(1, Math.min(maxBinCap, Math.floor(1 + f0 * (maxBinCap - 1))));
        const b1 = Math.max(b0, Math.min(maxBinCap, Math.floor(1 + f1 * (maxBinCap - 1))));

        let sum = 0;
        let maxVal = 0;
        let cnt = 0;
        for (let b = b0; b <= b1; b++) {
          const v = spec[b];
          sum += v;
          if (v > maxVal) maxVal = v;
          cnt++;
        }
        const avgVal = cnt > 0 ? sum / cnt : 0;
        let raw = (0.65 * maxVal + 0.35 * avgVal) / 255;
        // Pink-noise high-frequency tilt so outer wing columns stay energetic
        raw *= 0.88 + 0.85 * Math.pow(bandNorm, 0.85);

        // Slow adaptive per-band reference peak (keeps mid/high wings lively without faking silence)
        const ref = this.eqBandRef[i];
        if (raw > ref) {
          this.eqBandRef[i] = ref + (raw - ref) * Math.min(1, dt * 4.0);
        } else {
          this.eqBandRef[i] = ref + (0.42 - ref) * Math.min(1, dt * 0.22);
        }

        const balanced = Math.max(
          0,
          Math.min(1, raw / Math.max(0.38, this.eqBandRef[i] * 0.70 + 0.28)),
        );
        const target = Math.pow(balanced, 1.15);
        const prev = this.eqLevels[i];
        const rate = target > prev ? 26 : 11;
        const cur = prev + (target - prev) * Math.min(1, dt * rate);
        this.eqLevels[i] = cur;

        const activeSlots = Math.round(cur * EQ_SLOTS);
        const rowOff = i * EQ_SLOTS;
        for (let s = 0; s < activeSlots; s++) {
          this.eqSegGlow[rowOff + s] = 1.0;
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
    const dBreath = this.dropBloom * this.dropBloomStrength;
    const waveCenterY = horizonY + Math.max(48, (h - horizonY) * 0.16);

    // 1. Exact obsidian charcoal base sky with subtle top-right slate-teal wash
    const sky = ctx.createLinearGradient(0, 0, w, h);
    sky.addColorStop(0, '#03060a');
    sky.addColorStop(0.45, '#03080d');
    sky.addColorStop(0.85, '#051118');
    sky.addColorStop(1, '#020407');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);

    // 2. Bottom-left warm espresso-amber ambient glow (matched 1-to-1 to wallpaper)
    const warmR = Math.max(w, h) * 0.56;
    const warmGrad = ctx.createRadialGradient(w * 0.16, h * 0.96, 10, w * 0.16, h * 0.96, warmR);
    warmGrad.addColorStop(0, `rgba(46, 25, 11, ${(0.56 * (1 - bd * 0.35)).toFixed(3)})`);
    warmGrad.addColorStop(0.48, `rgba(22, 12, 7, ${(0.24 * (1 - bd * 0.35)).toFixed(3)})`);
    warmGrad.addColorStop(1, 'rgba(3, 6, 10, 0)');
    ctx.fillStyle = warmGrad;
    ctx.fillRect(0, 0, w, h);

    // Subtle upper-right deep slate-teal ambient sheen
    const topRightR = Math.max(w, h) * 0.48;
    const trGrad = ctx.createRadialGradient(w * 0.88, h * 0.18, 10, w * 0.88, h * 0.18, topRightR);
    trGrad.addColorStop(0, 'rgba(8, 28, 36, 0.30)');
    trGrad.addColorStop(1, 'rgba(3, 6, 10, 0)');
    ctx.fillStyle = trGrad;
    ctx.fillRect(0, 0, w, h);

    // Far-left dusty plum-magenta kiss entering the smoky wave
    const plumR = Math.max(w * 0.28, 220);
    const plumAlpha = (0.36 + od * 0.16 + dBreath * 0.14) * (1 - bd * 0.3);
    const plumGrad = ctx.createRadialGradient(0, waveCenterY, 4, 0, waveCenterY, plumR);
    plumGrad.addColorStop(0, `rgba(128, 30, 100, ${plumAlpha.toFixed(3)})`);
    plumGrad.addColorStop(0.5, `rgba(76, 20, 68, ${(plumAlpha * 0.34).toFixed(3)})`);
    plumGrad.addColorStop(1, 'rgba(3, 6, 10, 0)');
    ctx.fillStyle = plumGrad;
    ctx.fillRect(0, Math.max(0, waveCenterY - plumR), plumR, plumR * 2);

    // Mid-right smoky petrol-teal caustic glow inside the wave folds
    const tealR = Math.max(w * 0.34, 260);
    const tealAlpha = (0.26 + od * 0.14 + dBreath * 0.14) * (1 - bd * 0.3);
    const tealGrad = ctx.createRadialGradient(
      w * 0.74,
      waveCenterY + 10,
      8,
      w * 0.74,
      waveCenterY + 10,
      tealR,
    );
    tealGrad.addColorStop(0, `rgba(20, 126, 144, ${tealAlpha.toFixed(3)})`);
    tealGrad.addColorStop(0.52, `rgba(10, 74, 92, ${(tealAlpha * 0.31).toFixed(3)})`);
    tealGrad.addColorStop(1, 'rgba(3, 6, 10, 0)');
    ctx.fillStyle = tealGrad;
    ctx.fillRect(
      Math.max(0, w * 0.74 - tealR),
      Math.max(0, waveCenterY + 10 - tealR),
      tealR * 2,
      tealR * 2,
    );

    // Subtle decaying horizon light breath on BeatZ drop (replaces cartoonish neon rings)
    if (dBreath > 0.01) {
      const dbR = Math.max(w, h) * 0.44;
      const dbGrad = ctx.createRadialGradient(w * 0.5, horizonY + 12, 8, w * 0.5, horizonY + 12, dbR);
      dbGrad.addColorStop(0, `rgba(120, 185, 208, ${(dBreath * 0.18).toFixed(3)})`);
      dbGrad.addColorStop(0.42, `rgba(98, 46, 94, ${(dBreath * 0.10).toFixed(3)})`);
      dbGrad.addColorStop(1, 'rgba(3, 6, 10, 0)');
      ctx.fillStyle = dbGrad;
      ctx.fillRect(0, 0, w, h);
    }

    // 3. Smoky Frosted Multi-Fold Silk Wave (1-to-1 to wallpaper — ZERO sharp wireframe lines)
    this.renderSmokySilkWave(ctx, w, h, waveCenterY, reducedEffects, od, bd, bu, dBreath);

    // 4. Realistic Micro-Dust Motes (sharp tiny specks + soft out-of-focus dots, ZERO rings!)
    this.renderMicroDust(ctx, w, h, reducedEffects, bd);

    // 5. Soft hit ambient mist blooms (NO circle stroke rings)
    if (this.blooms.length > 0) {
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      for (const b of this.blooms) {
        const t = b.life / b.maxLife;
        const a = b.alpha * (1 - t) * (1 - t);
        if (a <= 0.004) continue;
        const rg = ctx.createRadialGradient(b.x, b.y, 0, b.x, b.y, b.radius);
        rg.addColorStop(0, rgba(b.color, a));
        rg.addColorStop(0.5, rgba(b.color, a * 0.35));
        rg.addColorStop(1, rgba(b.color, 0));
        ctx.fillStyle = rg;
        ctx.fillRect(b.x - b.radius, b.y - b.radius, b.radius * 2, b.radius * 2);
      }
      ctx.restore();
    }

    // 6. Subtle BeatZ overdrive atmospheric wisps & buildup vignette
    if (dyn?.active) {
      if (!reducedEffects && od > 0.06) {
        const cx = w * 0.5;
        ctx.save();
        ctx.lineWidth = 1;
        for (const ws of this.wisps) {
          const x0 = cx + ws.side * ws.xNorm * w;
          const x1 = x0 + ws.side * ws.len;
          const y = ws.yNorm * h;
          ctx.strokeStyle =
            ws.tint === 0
              ? `rgba(148, 206, 218, ${(od * 0.11).toFixed(3)})`
              : `rgba(176, 98, 152, ${(od * 0.09).toFixed(3)})`;
          ctx.beginPath();
          ctx.moveTo(x0, y);
          ctx.lineTo(x1, y + ws.side * 6);
          ctx.stroke();
        }
        ctx.restore();
      }

      if (bu > 0.05) {
        const vig = ctx.createRadialGradient(
          w * 0.5,
          horizonY,
          Math.min(w, h) * 0.28,
          w * 0.5,
          h * 0.5,
          Math.max(w, h) * 0.78,
        );
        vig.addColorStop(0, 'rgba(0, 0, 0, 0)');
        vig.addColorStop(1, `rgba(2, 3, 6, ${(bu * 0.38).toFixed(3)})`);
        ctx.fillStyle = vig;
        ctx.fillRect(0, 0, w, h);

        const beamHalf = w * 0.42 * bu;
        ctx.fillStyle = `rgba(235, 188, 92, ${(0.18 + bu * 0.34).toFixed(3)})`;
        ctx.fillRect(w * 0.5 - beamHalf, horizonY - 2, beamHalf * 2, 2);
      }
    }

    // 7. Tileable Analog Film Grain (gives the exact matte tactile wallpaper texture)
    if (this.grainCanvas) {
      if (!this.grainPattern) {
        this.grainPattern = ctx.createPattern(this.grainCanvas, 'repeat');
      }
      if (this.grainPattern) {
        ctx.save();
        ctx.globalAlpha = reducedEffects ? 0.18 : 0.34;
        ctx.translate(this.grainOffsetX, this.grainOffsetY);
        ctx.fillStyle = this.grainPattern;
        ctx.fillRect(-this.grainOffsetX, -this.grainOffsetY, w, h);
        ctx.restore();
      }
    }

    // 8. Center-symmetrical 45-col (25 mobile) pixelated horizon equalizer + neon divider bar
    this.renderHorizonEqualizer(ctx, w, horizonY, reducedEffects, od, bd, bu);

    // 9. Realistic subtle CRT horizontal sync-flicker tear lines on miss (NO giant colored blocks)
    if (!reducedEffects && this.glitchTimer > 0) {
      ctx.save();
      const lines = 2 + Math.floor(Math.random() * 2);
      for (let i = 0; i < lines; i++) {
        const ly = Math.floor(Math.random() * h);
        const lh = 1 + Math.floor(Math.random() * 2);
        const shift = Math.floor((Math.random() - 0.5) * 24);
        ctx.fillStyle =
          i % 2 === 0
            ? `rgba(180, 224, 236, ${(0.08 + Math.random() * 0.04).toFixed(3)})`
            : `rgba(186, 98, 148, ${(0.08 + Math.random() * 0.04).toFixed(3)})`;
        ctx.fillRect(shift, ly, w, lh);
      }
      ctx.restore();
    }
  }

  private renderSmokySilkWave(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    waveCenterY: number,
    reducedEffects: boolean,
    od: number,
    bd: number,
    bu: number,
    dBreath: number,
  ): void {
    const layerCount = reducedEffects ? 5 : 8;
    const step = Math.max(12, Math.floor(w / 72));
    const ampScale = (1 + this.smoothBass * 0.24 + od * 0.16 + dBreath * 0.14) * (1 - bd * 0.28);
    const waveAlphaScale = (1 + od * 0.14 + dBreath * 0.22) * (1 - bd * 0.28);

    // Horizontal smoky color-tint gradient matching wallpaper (plum -> silver-slate -> petrol-teal)
    const tintGrad = ctx.createLinearGradient(0, 0, w, 0);
    tintGrad.addColorStop(0, rgba([158, 56, 128], 0.85));
    tintGrad.addColorStop(0.18, rgba([136, 148, 166], 0.82));
    tintGrad.addColorStop(0.46, rgba([168, 188, 204], 0.90));
    tintGrad.addColorStop(0.68, rgba([66, 154, 172], 0.92));
    tintGrad.addColorStop(1, rgba([52, 134, 154], 0.82));

    ctx.save();
    ctx.globalCompositeOperation = 'screen';

    for (let layer = 0; layer < layerCount; layer++) {
      const frac = layer / Math.max(1, layerCount - 1);
      const yBase = waveCenterY - 38 + frac * 76;
      const baseFreq = 0.0021 + layer * 0.00038;
      const speed = this.time * (0.24 + layer * 0.045);
      const phase = layer * 1.18 + this.smoothBrightness * 0.55;
      const amp = (16 + frac * 14) * ampScale;

      const xs = this.waveXs;
      const topYs = this.waveTopYs;
      const botYs = this.waveBotYs;
      xs.length = 0;
      topYs.length = 0;
      botYs.length = 0;

      for (let x = -24; x <= w + 24 + step; x += step) {
        // 4-octave organic wave displacement for authentic frosted silk crinkles
        const o1 = Math.sin(x * baseFreq + speed + phase);
        const o2 = 0.45 * Math.sin(x * (baseFreq * 1.83) - speed * 0.68 + phase * 1.4);
        const o3 = 0.22 * Math.sin(x * (baseFreq * 3.17) + speed * 0.92 + layer * 2.1);
        const o4 = 0.10 * Math.sin(x * (baseFreq * 5.10) - speed * 1.18 + layer * 0.9);
        const disp = (o1 + o2 + o3 + o4) * amp;

        const pinch =
          0.56 +
          0.44 * Math.sin(x * baseFreq * 1.42 - speed * 0.45 + layer * 1.7) +
          0.16 * Math.cos(x * baseFreq * 2.9 + speed * 0.3);
        const thick = (24 + frac * 48 + this.smoothBass * 10) * Math.max(0.32, pinch);

        xs.push(x);
        topYs.push(yBase + disp - thick * 0.35);
        botYs.push(yBase + disp + thick * 0.65);
      }

      // Soft 4-stop feathered vertical gradient (0% -> misty ridge -> smoky body -> 0%)
      const vGrad = ctx.createLinearGradient(0, yBase - amp - 32, 0, yBase + amp + 76);
      const peakA = (0.11 + (1 - Math.abs(frac - 0.35)) * 0.07) * waveAlphaScale;
      const bodyA = (0.05 + (1 - frac) * 0.04) * waveAlphaScale;

      const sheetTint =
        frac < 0.25
          ? lerpRgb([184, 206, 222], [218, 178, 206], od * 0.22)
          : frac > 0.68
            ? lerpRgb([118, 162, 178], [160, 128, 164], od * 0.18)
            : [152, 176, 194] as [number, number, number];
      const warmLift = bu > 0.1 ? lerpRgb(sheetTint, [214, 186, 152], bu * 0.18) : sheetTint;

      vGrad.addColorStop(0, rgba(warmLift, 0));
      vGrad.addColorStop(0.20, rgba(warmLift, peakA));
      vGrad.addColorStop(0.55, rgba(warmLift, bodyA));
      vGrad.addColorStop(1, rgba(warmLift, 0));

      ctx.beginPath();
      ctx.moveTo(xs[0], topYs[0]);
      for (let i = 1; i < xs.length; i++) {
        ctx.lineTo(xs[i], topYs[i]);
      }
      for (let i = xs.length - 1; i >= 0; i--) {
        ctx.lineTo(xs[i], botYs[i]);
      }
      ctx.closePath();
      ctx.fillStyle = vGrad;
      ctx.fill();

      // Delicate feathered mist ridge strictly on the 2 primary folds (NO sharp opaque strokes!)
      if (layer === 1 || layer === 3) {
        ctx.beginPath();
        ctx.moveTo(xs[0], topYs[0] + 6);
        for (let i = 1; i < xs.length; i++) {
          ctx.lineTo(xs[i], topYs[i] + 6);
        }
        ctx.strokeStyle = tintGrad;
        ctx.globalAlpha = 0.055 * waveAlphaScale;
        ctx.lineWidth = 3.5;
        ctx.stroke();

        ctx.globalAlpha = 0.11 * waveAlphaScale;
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }

    // Soft drifting teal caustic pools nestled inside the wave folds
    const pools = [
      { cx: w * (0.46 + 0.025 * Math.sin(this.time * 0.2)), cy: waveCenterY - 8, r: 95, c: [28, 128, 146] as [number, number, number], a: 0.11 },
      { cx: w * (0.76 + 0.03 * Math.cos(this.time * 0.17)), cy: waveCenterY + 6, r: 120, c: [22, 134, 152] as [number, number, number], a: 0.13 },
      { cx: w * (0.08 + 0.02 * Math.sin(this.time * 0.22)), cy: waveCenterY + 2, r: 105, c: [122, 38, 102] as [number, number, number], a: 0.11 },
    ];
    for (const pool of pools) {
      const pg = ctx.createRadialGradient(pool.cx, pool.cy, 0, pool.cx, pool.cy, pool.r);
      const pa = pool.a * waveAlphaScale;
      pg.addColorStop(0, rgba(pool.c, pa));
      pg.addColorStop(1, rgba(pool.c, 0));
      ctx.fillStyle = pg;
      ctx.fillRect(pool.cx - pool.r, pool.cy - pool.r, pool.r * 2, pool.r * 2);
    }

    // Seamless horizontal color-grade wash over the wave band (feathered vertically so zero hard edge!)
    const bandTop = Math.max(0, waveCenterY - 96);
    const bandBot = Math.min(h, waveCenterY + 112);
    const bandH = bandBot - bandTop;
    if (bandH > 10) {
      // Mask tintGrad cleanly using per-slice feathered alpha bands
      const sliceSteps = 12;
      const sliceH = bandH / sliceSteps;
      for (let k = 0; k < sliceSteps; k++) {
        const vNorm = (k + 0.5) / sliceSteps;
        const env = Math.sin(vNorm * Math.PI); // smooth 0 -> 1 -> 0 vertical bell
        ctx.globalAlpha = 0.16 * env * env * waveAlphaScale;
        ctx.fillStyle = tintGrad;
        ctx.fillRect(0, bandTop + k * sliceH, w, sliceH + 1);
      }
      ctx.globalAlpha = 1;
    }

    ctx.restore();
  }

  private renderMicroDust(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    reducedEffects: boolean,
    bd: number,
  ): void {
    const count = reducedEffects ? 40 : this.dust.length;
    const alphaScale = 1 - bd * 0.25;

    ctx.save();
    for (let i = 0; i < count; i++) {
      const p = this.dust[i];
      const px = p.x * w;
      const py = p.y * h;
      const twinkle = 0.78 + 0.22 * Math.sin(this.time * 1.4 + p.phase);
      const a = p.alpha * twinkle * alphaScale;
      const col: [number, number, number] =
        p.tint === 1 ? [226, 188, 214] : p.tint === 2 ? [178, 224, 236] : [220, 231, 239];

      if (p.soft) {
        // Genuine out-of-focus camera bokeh dot (smooth fade to 0 — ZERO ring/border!)
        const rg = ctx.createRadialGradient(px, py, 0, px, py, p.radius);
        rg.addColorStop(0, rgba(col, a));
        rg.addColorStop(0.55, rgba(col, a * 0.35));
        rg.addColorStop(1, rgba(col, 0));
        ctx.fillStyle = rg;
        ctx.fillRect(px - p.radius, py - p.radius, p.radius * 2, p.radius * 2);
      } else {
        // Crisp tiny film dust speck
        ctx.fillStyle = rgba(col, a);
        ctx.beginPath();
        ctx.arc(px, py, p.radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  private renderHorizonEqualizer(
    ctx: CanvasRenderingContext2D,
    w: number,
    horizonY: number,
    reducedEffects: boolean,
    od: number,
    bd: number,
    bu: number,
  ): void {
    const isNarrow = w < 640;
    const colCount = isNarrow ? 25 : 45;
    const padX = 2;
    const colGap = isNarrow ? 2 : 3;
    const stepX = (w - padX * 2 + colGap) / colCount;
    const colW = Math.max(3, Math.round(stepX - colGap));
    const center = (colCount - 1) * 0.5;

    const baseY = Math.floor(horizonY - 4);
    const availH = Math.max(96, baseY - 10);
    const segPitch = Math.max(7, Math.min(12, Math.floor(availH / EQ_SLOTS)));
    const segGap = segPitch >= 9 ? 3 : 2;
    const segH = Math.max(5, segPitch - segGap);
    const hlH = segH >= 6 ? 2 : 1;
    const hlInset = colW >= 8 ? 2 : 1;

    // Clean sapphire/cerulean/ice-cyan palette harmonized with the moody obsidian wallpaper
    const normalLow: [number, number, number] = [14, 62, 114];
    const normalMid: [number, number, number] = [32, 154, 240];
    const normalHigh: [number, number, number] = [82, 228, 255];
    const normalPeak: [number, number, number] = [212, 255, 255];

    const odLow: [number, number, number] = [34, 48, 92];
    const odMid: [number, number, number] = [148, 62, 146];
    const odHigh: [number, number, number] = [198, 92, 186];
    const odPeak: [number, number, number] = [232, 246, 252];

    const trailBase: [number, number, number] = lerpRgb([18, 86, 102], [74, 42, 86], od * 0.55);
    const alphaScale = (reducedEffects ? 0.78 : 1.0) * (1 - bd * 0.28);

    ctx.save();

    for (let i = 0; i < colCount; i++) {
      // Symmetrical center-outward mapping: bass in center, mids/highs cascade to both edges
      const distNorm = Math.abs(i - center) / Math.max(1, center);
      const bandIdx = Math.min(EQ_HALF_BANDS - 1, Math.round(distNorm * (EQ_HALF_BANDS - 1)));
      const level = this.eqLevels[bandIdx];
      const activeSlots = Math.round(level * EQ_SLOTS);
      const rowOff = bandIdx * EQ_SLOTS;
      const bx = Math.round(padX + i * stepX);
      const isAltOdCol = bandIdx % 2 === 1;

      for (let s = 0; s < EQ_SLOTS; s++) {
        const sy = Math.floor(baseY - (s + 1) * segPitch + segGap);
        const hFrac = s / (EQ_SLOTS - 1);
        const isLit = s < activeSlots;

        if (!isLit) {
          const glow = this.eqSegGlow[rowOff + s];
          if (glow >= 0.04) {
            const trailAlpha = glow * 0.44 * (0.45 + 0.55 * hFrac) * alphaScale;
            ctx.fillStyle = rgba(trailBase, trailAlpha);
            ctx.fillRect(bx, sy, colW, segH);
          }
          continue;
        }

        // 4-stop vertical phosphor gradient from deep sapphire base to incandescent cyan-white peak
        const cLow = lerpRgb(normalLow, odLow, od);
        const cMid = lerpRgb(normalMid, isAltOdCol ? odMid : [44, 152, 188], od);
        const cHigh = lerpRgb(normalHigh, isAltOdCol ? odHigh : [96, 214, 232], od);
        const cPeak = lerpRgb(normalPeak, odPeak, od);

        let segCol: [number, number, number];
        if (hFrac < 0.48) {
          segCol = lerpRgb(cLow, cMid, hFrac / 0.48);
        } else if (hFrac < 0.80) {
          segCol = lerpRgb(cMid, cHigh, (hFrac - 0.48) / 0.32);
        } else {
          segCol = lerpRgb(cHigh, cPeak, (hFrac - 0.80) / 0.20);
        }

        if (bu > 0.08 && hFrac > 0.65) {
          const buMix = bu * ((hFrac - 0.65) / 0.35) * 0.5;
          segCol = lerpRgb(segCol, [238, 192, 92], buMix);
        }

        const segAlpha = (0.60 + hFrac * 0.34) * alphaScale;
        ctx.fillStyle = rgba(segCol, segAlpha);
        ctx.fillRect(bx, sy, colW, segH);

        // Chunky 8-bit pixel brick shading: inner top highlight + glint + dark bottom rim
        const hlW = Math.max(1, colW - hlInset * 2);
        ctx.fillStyle = `rgba(255, 255, 255, ${((0.19 + hFrac * 0.24) * alphaScale).toFixed(3)})`;
        ctx.fillRect(bx + hlInset, sy, hlW, hlH);

        const glintW = Math.min(2, colW);
        ctx.fillStyle = `rgba(255, 255, 255, ${((0.32 + hFrac * 0.26) * alphaScale).toFixed(3)})`;
        ctx.fillRect(bx, sy, glintW, 1);

        ctx.fillStyle = `rgba(2, 6, 14, ${(0.46 * alphaScale).toFixed(3)})`;
        ctx.fillRect(bx, sy + segH - 1, colW, 1);
      }

      // Faint 2-brick mirrored horizon reflection softly below the divider bar
      const reflAlphas = [0.07, 0.03];
      const reflCount = Math.min(2, activeSlots);
      const reflCol = lerpRgb(normalLow, odMid, od * 0.45);
      for (let s = 0; s < reflCount; s++) {
        const sy = Math.floor(horizonY + 4 + s * segPitch);
        ctx.fillStyle = rgba(reflCol, reflAlphas[s] * alphaScale);
        ctx.fillRect(bx, sy, colW, Math.max(3, segH - 1));
      }
    }

    // Full-width neon horizon divider bar anchoring the equalizer base to the top of the road
    const barY = Math.floor(horizonY);
    const barCol: [number, number, number] = lerpRgb(
      lerpRgb([48, 224, 255], [235, 184, 82], bu * 0.8),
      [212, 82, 182],
      od * 0.85,
    );
    const barFinal: [number, number, number] = lerpRgb(barCol, [88, 138, 178], bd * 0.55);

    ctx.fillStyle = 'rgba(3, 6, 14, 0.94)';
    ctx.fillRect(0, barY - 4, w, 6);

    ctx.fillStyle = rgba(barFinal, (0.22 + od * 0.12 + bu * 0.10) * (1 - bd * 0.35));
    ctx.fillRect(0, barY - 5, w, 10);

    ctx.fillStyle = rgba(barFinal, 0.90 - bd * 0.25);
    ctx.fillRect(0, barY - 2, w, 2);

    ctx.fillStyle = `rgba(230, 252, 255, ${(0.82 - bd * 0.35).toFixed(3)})`;
    ctx.fillRect(0, barY - 2, w, 1);

    ctx.fillStyle = rgba(barFinal, 0.32 - bd * 0.15);
    for (let tx = 4; tx < w; tx += 16) {
      ctx.fillRect(tx, barY + 1, 4, 1);
    }

    ctx.restore();
  }
}
