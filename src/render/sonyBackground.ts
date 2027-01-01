import type { DynamicVisualState, RealtimeBands, RgbColor, TrackColorTheme } from '../types/game';

interface HitBloom {
  x: number;
  y: number;
  radius: number;
  color: RgbColor;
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
  tint: 0 | 1 | 2; // 0 = silver-white, 1 = left accent tint, 2 = right accent tint
}

interface WindWisp {
  side: -1 | 1;
  xNorm: number; // distance from horizon center
  yNorm: number;
  speed: number;
  len: number;
  tint: 0 | 1;
}

const EQ_HALF_BANDS = 32;
const EQ_SLOTS = 16;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerpVal(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpRgb(c1: RgbColor, c2: RgbColor, t: number): RgbColor {
  const k = clamp01(t);
  return [
    Math.round(c1[0] + (c2[0] - c1[0]) * k),
    Math.round(c1[1] + (c2[1] - c1[1]) * k),
    Math.round(c1[2] + (c2[2] - c1[2]) * k),
  ];
}

function rgba(c: RgbColor, a: number): string {
  return `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${clamp01(a).toFixed(3)})`;
}

function parseHexToRgb(hex: string): RgbColor {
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
    const n = (rand() + rand()) * 0.5;
    if (n > 0.5) {
      const lum = 195 + Math.floor((n - 0.5) * 110);
      d[i] = Math.min(255, lum - 4);
      d[i + 1] = Math.min(255, lum);
      d[i + 2] = Math.min(255, lum + 7);
      d[i + 3] = Math.floor((n - 0.5) * 44);
    } else {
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
 * Atmospheric obsidian & frosted smoky silk-wave backdrop matched to the user's
 * desktop wallpaper, enhanced with:
 * - true low-frequency bass-visualizer waves (tight calm ribbon with no bass;
 *   wide, fast, 3D counter-rotating folds on heavy bass hits);
 * - edge-weighted white bass light pulse fading smoothly toward screen center;
 * - edge-to-edge full-width center-symmetrical pixelated horizon equalizer;
 * - cinematic anamorphic lens flare & RGB convergence split on BeatZ drops;
 * - automatic cover-art color grading via `setTheme()`.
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

  // Dedicated rhythmic low-end / Reese-bass tracker & continuous wave rotation phases
  private bassDrive = 0.04;
  private bassCeiling = 0.55;
  private bassFloor = 0.06;
  private bassPunch = 0;
  private bassPower = 0;
  private waveDriftPhase = 0;
  private waveTwistPhase = 0;

  // Automatic cover-art color-grading theme (null = default obsidian/plum/petrol-teal wallpaper)
  private theme: TrackColorTheme | null = null;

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

  // Edge-to-edge center-symmetrical pixelated LED horizon equalizer (32 radial bands x 16 rows)
  private eqLevels = new Float32Array(EQ_HALF_BANDS);
  private eqBandRef = new Float32Array(EQ_HALF_BANDS).fill(0.55);
  private eqSegGlow = new Float32Array(EQ_HALF_BANDS * EQ_SLOTS);

  // Scratch buffers to avoid per-frame allocations inside wave loop
  private waveXs: number[] = [];
  private waveTopYs: number[] = [];
  private waveBotYs: number[] = [];

  constructor() {
    this.grainCanvas = createGrainCanvas();

    for (let i = 0; i < 95; i++) {
      const nearWave = i < 58;
      const y = nearWave ? 0.16 + Math.random() * 0.44 : Math.random();
      const x = Math.random();
      const isSoft = Math.random() < 0.22;
      const tint: 0 | 1 | 2 =
        x < 0.22 && Math.random() < 0.55 ? 1 : x > 0.62 && Math.random() < 0.5 ? 2 : 0;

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

    for (let i = 0; i < 18; i++) {
      this.wisps.push({
        side: i % 2 === 0 ? -1 : 1,
        xNorm: 0.24 + Math.random() * 0.26,
        yNorm: 0.25 + Math.random() * 0.68,
        speed: 0.4 + Math.random() * 0.6,
        len: 48 + Math.random() * 96,
        tint: i % 3 === 0 ? 1 : 0,
      });
    }
  }

  public setTheme(theme: TrackColorTheme | null): void {
    this.theme = theme;
  }

  public addRipple(x: number, y: number, color: string, intensity = 0.8): void {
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
    this.dropBloom = 1.0;
    this.dropBloomStrength = Math.max(0.45, Math.min(1.0, strength));
  }

  public triggerGlitch(durationSec = 0.09): void {
    this.glitchTimer = Math.max(this.glitchTimer, Math.min(0.11, durationSec));
  }

  public reset(): void {
    this.blooms = [];
    this.glitchTimer = 0;
    this.dropBloom = 0;
    this.dropBloomStrength = 0;
    this.bassDrive = 0.04;
    this.bassCeiling = 0.55;
    this.bassFloor = 0.06;
    this.bassPunch = 0;
    this.bassPower = 0;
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
          ? 0.48
          : 0
      : 0;
    const targetBreakdown = active && dyn!.sectionKind === 'breakdown' ? 1.0 : 0;
    const targetBuildup = active ? dyn!.buildupProgress : 0;
    const targetBrightness = active ? dyn!.brightness : 0.5;

    this.smoothOverdrive = lerpVal(this.smoothOverdrive, targetOverdrive, dynLerp);
    this.smoothBreakdown = lerpVal(this.smoothBreakdown, targetBreakdown, dynLerp);
    this.smoothBuildup = lerpVal(this.smoothBuildup, targetBuildup, Math.min(1, dt * 6));
    this.smoothBrightness = lerpVal(this.smoothBrightness, targetBrightness, dynLerp);

    // Dedicated rhythmic low-end / Reese-bass tracker (snaps shut fast in dips/decays!)
    const spec = bands.spectrum;
    const specLen = spec.length;
    const rawLow =
      specLen >= 6
        ? (spec[1] * 0.26 + spec[2] * 0.34 + spec[3] * 0.26 + spec[4] * 0.14) / 255
        : bands.bass;

    // Sliding local bass ceiling & valley floor isolate rhythmic Reese-bass swells & kicks
    if (rawLow > this.bassCeiling) {
      this.bassCeiling += (rawLow - this.bassCeiling) * Math.min(1, dt * 3.5);
    } else {
      this.bassCeiling += (0.45 - this.bassCeiling) * Math.min(1, dt * 0.25);
    }
    if (rawLow < this.bassFloor) {
      this.bassFloor += (rawLow - this.bassFloor) * Math.min(1, dt * 2.5);
    } else {
      this.bassFloor += (rawLow - this.bassFloor) * Math.min(1, dt * 0.45);
    }
    this.bassFloor = Math.min(this.bassFloor, this.bassCeiling - 0.20);

    const relLow = clamp01(
      (rawLow - this.bassFloor * 0.82) / Math.max(0.26, this.bassCeiling - this.bassFloor * 0.72),
    );
    const absGate = clamp01((rawLow - 0.16) / 0.54);
    const instantBass = relLow * absGate;

    // Fast attack AND fast snap-shut release so waves contract immediately when bass fades
    const bassRate = instantBass > this.bassDrive ? 30 : 12;
    this.bassDrive += (instantBass - this.bassDrive) * Math.min(1, dt * bassRate);
    const rawPunch = Math.max(0, instantBass - this.bassDrive * 0.85);
    const punchRate = rawPunch > this.bassPunch ? 32 : 14;
    this.bassPunch += (rawPunch - this.bassPunch) * Math.min(1, dt * punchRate);
    this.bassPower = Math.pow(this.bassDrive, 1.45);

    const odBoost = 1 + this.smoothOverdrive * 0.42;
    const bdCalm = 1 - this.smoothBreakdown * 0.45;
    this.waveDriftPhase +=
      dt * Math.max(0.14, (0.24 + this.bassPower * 3.8 + this.bassPunch * 4.2 + this.smoothOverdrive * 1.0) * bdCalm * (reducedEffects ? 0.45 : 1));
    this.waveTwistPhase +=
      dt * Math.max(0.18, (0.30 + this.bassPower * 5.6 + this.bassPunch * 6.0 + this.smoothOverdrive * 1.4) * odBoost * bdCalm * (reducedEffects ? 0.45 : 1));

    const speedBoost =
      (1 + this.smoothBass * 0.55 + this.smoothMid * 0.3) *
      (1 + this.smoothOverdrive * 0.45 - this.smoothBreakdown * 0.4);
    this.time += dt * Math.max(0.28, speedBoost);
    this.dropBloom = Math.max(0, this.dropBloom - dt * 0.91); // ~1.1s cinematic fade
    this.glitchTimer = Math.max(0, this.glitchTimer - dt);

    if (!reducedEffects) {
      this.grainTickTimer += dt;
      if (this.grainTickTimer >= 0.055) {
        this.grainTickTimer = 0;
        this.grainOffsetX = Math.floor(Math.random() * 256);
        this.grainOffsetY = Math.floor(Math.random() * 256);
      }
    }

    for (let i = this.blooms.length - 1; i >= 0; i--) {
      const b = this.blooms[i];
      b.life += dt;
      if (b.life >= b.maxLife) {
        this.blooms.splice(i, 1);
      }
    }

    const driftMult = reducedEffects
      ? 0.3
      : 1 + this.bassPower * 0.95 + this.smoothOverdrive * 0.45 - this.smoothBreakdown * 0.35;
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

    if (this.smoothOverdrive > 0.05 && !reducedEffects) {
      const wScale = 0.8 + this.smoothOverdrive * 1.25;
      for (const ws of this.wisps) {
        ws.xNorm += dt * ws.speed * 0.14 * wScale;
        if (ws.xNorm > 0.56) {
          ws.xNorm = 0.22 + Math.random() * 0.08;
          ws.yNorm = 0.25 + Math.random() * 0.68;
        }
      }
    }

    // 32-band logarithmic radial horizon equalizer calibrated for true dynamic range (no 100% wall!)
    const decayRate = reducedEffects
      ? 7.0
      : Math.max(3.0, 4.6 + this.smoothOverdrive * 1.4 - this.smoothBreakdown * 1.2);
    const decayMul = Math.exp(-dt * decayRate);
    for (let k = 0; k < this.eqSegGlow.length; k++) {
      const g = this.eqSegGlow[k] * decayMul;
      this.eqSegGlow[k] = g < 0.01 ? 0 : g;
    }

    if (specLen > 4) {
      const maxBinCap = Math.min(specLen - 1, 220);
      for (let i = 0; i < EQ_HALF_BANDS; i++) {
        const bandNorm = i / Math.max(1, EQ_HALF_BANDS - 1);
        const f0 = Math.pow(i / EQ_HALF_BANDS, 1.52);
        const f1 = Math.pow((i + 1) / EQ_HALF_BANDS, 1.52);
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
        const raw = (0.45 * maxVal + 0.55 * avgVal) / 255;
        // Gentle high-frequency tilt without over-amplifying quiet sections into a flat wall
        const tilted = raw * (0.78 + 0.42 * Math.pow(bandNorm, 0.75));
        const gated = clamp01((tilted - 0.12) / 0.84);
        const target = Math.pow(gated, 1.55);
        const prev = this.eqLevels[i];
        const rate = target > prev ? 28 : 15;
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
    const waveCenterY = horizonY + Math.max(52, (h - horizonY) * 0.17);
    const th = this.theme;

    // Color-graded palette (boldly transforms mood when cover art is loaded!)
    const skyTop: RgbColor = th ? lerpRgb([3, 6, 10], th.bgTint, 0.90) : [3, 6, 10];
    const skyMid: RgbColor = th ? lerpRgb([3, 8, 13], th.bgTint, 0.94) : [3, 8, 13];
    const skyRight: RgbColor = th ? lerpRgb(th.bgTint, th.primary, 0.14) : [5, 17, 24];
    const warmCol: RgbColor = th ? th.warmShadow : [46, 25, 11];
    const leftWaveCol: RgbColor = th ? th.secondary : [128, 30, 100];
    const rightWaveCol: RgbColor = th ? th.primary : [20, 126, 144];
    const dropCol: RgbColor = th ? th.dropAccent : [212, 82, 182];

    // 1. Deep moody sky gradient (sustained brightness lift during drop OVERDRIVE)
    const sky = ctx.createLinearGradient(0, 0, w, h);
    sky.addColorStop(0, rgba(lerpRgb(skyTop, dropCol, od * 0.10), 1));
    sky.addColorStop(0.45, rgba(lerpRgb(skyMid, rightWaveCol, od * 0.08), 1));
    sky.addColorStop(0.85, rgba(lerpRgb(skyRight, rightWaveCol, od * 0.12), 1));
    sky.addColorStop(1, '#020407');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);

    // 2. Bottom-left warm ambient glow (stronger when cover-art themed)
    const warmR = Math.max(w, h) * 0.60;
    const warmGrad = ctx.createRadialGradient(w * 0.16, h * 0.96, 10, w * 0.16, h * 0.96, warmR);
    warmGrad.addColorStop(0, rgba(warmCol, (th ? 0.78 : 0.56) * (1 - bd * 0.35)));
    warmGrad.addColorStop(0.48, rgba(lerpRgb(warmCol, [4, 4, 6], 0.50), (th ? 0.34 : 0.24) * (1 - bd * 0.35)));
    warmGrad.addColorStop(1, rgba(skyTop, 0));
    ctx.fillStyle = warmGrad;
    ctx.fillRect(0, 0, w, h);

    // Subtle upper-right ambient sheen
    const topRightR = Math.max(w, h) * 0.50;
    const trGrad = ctx.createRadialGradient(w * 0.88, h * 0.18, 10, w * 0.88, h * 0.18, topRightR);
    trGrad.addColorStop(0, rgba(lerpRgb([8, 28, 36], rightWaveCol, th ? 0.42 : 0), th ? 0.38 : 0.30));
    trGrad.addColorStop(1, rgba(skyTop, 0));
    ctx.fillStyle = trGrad;
    ctx.fillRect(0, 0, w, h);

    // Far-left ambient wave entry glow
    const plumR = Math.max(w * 0.34, 250);
    const plumAlpha = (th ? 0.50 : 0.36) + od * 0.22 + dBreath * 0.22;
    const plumGrad = ctx.createRadialGradient(0, waveCenterY, 4, 0, waveCenterY, plumR);
    plumGrad.addColorStop(0, rgba(leftWaveCol, plumAlpha * (1 - bd * 0.35)));
    plumGrad.addColorStop(0.5, rgba(lerpRgb(leftWaveCol, [12, 10, 18], 0.42), plumAlpha * 0.38 * (1 - bd * 0.35)));
    plumGrad.addColorStop(1, rgba(skyTop, 0));
    ctx.fillStyle = plumGrad;
    ctx.fillRect(0, Math.max(0, waveCenterY - plumR), plumR, plumR * 2);

    // Mid-right ambient wave caustic glow
    const tealR = Math.max(w * 0.38, 300);
    const tealAlpha = (th ? 0.44 : 0.28) + od * 0.20 + dBreath * 0.22;
    const tealGrad = ctx.createRadialGradient(
      w * 0.74,
      waveCenterY + 10,
      8,
      w * 0.74,
      waveCenterY + 10,
      tealR,
    );
    tealGrad.addColorStop(0, rgba(rightWaveCol, tealAlpha * (1 - bd * 0.35)));
    tealGrad.addColorStop(0.52, rgba(lerpRgb(rightWaveCol, [6, 16, 22], 0.42), tealAlpha * 0.36 * (1 - bd * 0.35)));
    tealGrad.addColorStop(1, rgba(skyTop, 0));
    ctx.fillStyle = tealGrad;
    ctx.fillRect(
      Math.max(0, w * 0.74 - tealR),
      Math.max(0, waveCenterY + 10 - tealR),
      tealR * 2,
      tealR * 2,
    );

    // 3. Dedicated Low-Frequency Bass-Visualizer Rotating 3D Silk Waves + Edge-Weighted White Pulse
    this.renderSmokySilkWave(
      ctx,
      w,
      h,
      waveCenterY,
      reducedEffects,
      od,
      bd,
      bu,
      dBreath,
      leftWaveCol,
      rightWaveCol,
    );

    // 4. Realistic Micro-Dust Motes (sharp tiny specks + soft out-of-focus dots, ZERO rings!)
    this.renderMicroDust(ctx, w, h, reducedEffects, bd, leftWaveCol, rightWaveCol);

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
      if (!reducedEffects && od > 0.05) {
        const cx = w * 0.5;
        ctx.save();
        ctx.lineWidth = 1;
        for (const ws of this.wisps) {
          const x0 = cx + ws.side * ws.xNorm * w;
          const x1 = x0 + ws.side * ws.len;
          const y = ws.yNorm * h;
          const col = ws.tint === 0 ? lerpRgb([148, 206, 218], rightWaveCol, th ? 0.55 : 0) : lerpRgb([176, 98, 152], dropCol, th ? 0.55 : 0);
          ctx.strokeStyle = rgba(col, od * 0.22);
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
          Math.min(w, h) * 0.24,
          w * 0.5,
          h * 0.5,
          Math.max(w, h) * 0.74,
        );
        vig.addColorStop(0, 'rgba(0, 0, 0, 0)');
        vig.addColorStop(1, `rgba(2, 3, 6, ${(bu * 0.52).toFixed(3)})`);
        ctx.fillStyle = vig;
        ctx.fillRect(0, 0, w, h);

        const beamHalf = w * 0.49 * bu;
        ctx.fillStyle = `rgba(242, 196, 96, ${(0.28 + bu * 0.48).toFixed(3)})`;
        ctx.fillRect(w * 0.5 - beamHalf, horizonY - 2, beamHalf * 2, 3);
      }
    }

    // 7. Tileable Analog Film Grain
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

    // 8. Cinematic Horizontal Anamorphic Horizon Lens Flare + subtle exposure lift on Drop!
    if (dBreath > 0.01) {
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      if (!reducedEffects) {
        ctx.fillStyle = rgba(lerpRgb(dropCol, [235, 246, 255], 0.55), dBreath * 0.15);
        ctx.fillRect(0, 0, w, h);
      }
      const flareH = Math.max(32, 95 * dBreath);
      const vFlare = ctx.createLinearGradient(0, horizonY - flareH, 0, horizonY + flareH);
      vFlare.addColorStop(0, rgba(dropCol, 0));
      vFlare.addColorStop(0.36, rgba(lerpRgb(dropCol, [225, 245, 255], 0.38), dBreath * 0.34));
      vFlare.addColorStop(0.5, rgba([250, 252, 255], dBreath * 0.68));
      vFlare.addColorStop(0.64, rgba(lerpRgb(rightWaveCol, [225, 245, 255], 0.32), dBreath * 0.34));
      vFlare.addColorStop(1, rgba(rightWaveCol, 0));
      ctx.fillStyle = vFlare;
      ctx.fillRect(0, horizonY - flareH, w, flareH * 2);

      // Radiant 4px white-hot core flash line across the full horizon
      const coreGrad = ctx.createLinearGradient(0, 0, w, 0);
      coreGrad.addColorStop(0, rgba(dropCol, dBreath * 0.68));
      coreGrad.addColorStop(0.26, rgba([240, 248, 255], dBreath * 0.92));
      coreGrad.addColorStop(0.5, rgba([255, 255, 255], Math.min(1, dBreath * 1.05)));
      coreGrad.addColorStop(0.74, rgba([240, 248, 255], dBreath * 0.92));
      coreGrad.addColorStop(1, rgba(rightWaveCol, dBreath * 0.68));
      ctx.fillStyle = coreGrad;
      ctx.fillRect(0, Math.floor(horizonY - 2), w, 4);
      ctx.restore();
    }

    // 9. Edge-to-edge center-symmetrical pixelated horizon equalizer + neon divider bar
    this.renderHorizonEqualizer(ctx, w, horizonY, reducedEffects, od, bd, bu, dBreath);

    // 10. Realistic subtle CRT horizontal sync-flicker tear lines on miss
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
    leftWaveCol: RgbColor,
    rightWaveCol: RgbColor,
  ): void {
    const layerCount = reducedEffects ? 5 : 8;
    const step = Math.max(12, Math.floor(w / 72));
    const bp = this.bassPower;
    const odWaveBoost = 1 + od * 0.35 + dBreath * 0.25;
    const waveAlphaScale = (0.86 + bp * 0.34 + od * 0.22 + dBreath * 0.28) * (1 - bd * 0.28);

    // Dedicated bass-reactive vertical spread & amplitude:
    // calm tight single band in dips/decays -> wide rotating 3D folds on Reese bass & kicks!
    const layerSpread = lerpVal(10, 128, bp) * (1 + od * 0.24);
    const baseAmp = lerpVal(4, 56, bp) * odWaveBoost;

    // Edge-weighted white bass light pulse (strongest at screen edges, fading smoothly to center)
    const whitePulse =
      clamp01(Math.pow(this.bassDrive, 1.6) * 0.72 + this.bassPunch * 1.45 + dBreath * 0.80) *
      (reducedEffects ? 0.45 : 1.0);
    const edgeWhiteGrad = ctx.createLinearGradient(0, 0, w, 0);
    edgeWhiteGrad.addColorStop(0.0, `rgba(255, 255, 255, ${(whitePulse * 0.68).toFixed(3)})`);
    edgeWhiteGrad.addColorStop(0.18, `rgba(242, 248, 255, ${(whitePulse * 0.36).toFixed(3)})`);
    edgeWhiteGrad.addColorStop(0.36, `rgba(232, 242, 252, ${(whitePulse * 0.08).toFixed(3)})`);
    edgeWhiteGrad.addColorStop(0.50, `rgba(232, 242, 252, ${(whitePulse * 0.015).toFixed(3)})`);
    edgeWhiteGrad.addColorStop(0.64, `rgba(232, 242, 252, ${(whitePulse * 0.08).toFixed(3)})`);
    edgeWhiteGrad.addColorStop(0.82, `rgba(242, 248, 255, ${(whitePulse * 0.36).toFixed(3)})`);
    edgeWhiteGrad.addColorStop(1.0, `rgba(255, 255, 255, ${(whitePulse * 0.68).toFixed(3)})`);

    // Full-wave horizontal tint gradient (bold cover-art grading when theme active!)
    const tintGrad = ctx.createLinearGradient(0, 0, w, 0);
    if (this.theme) {
      const midBlend = lerpRgb(leftWaveCol, rightWaveCol, 0.5);
      tintGrad.addColorStop(0, rgba(leftWaveCol, 0.96));
      tintGrad.addColorStop(0.28, rgba(lerpRgb(leftWaveCol, midBlend, 0.65), 0.92));
      tintGrad.addColorStop(0.55, rgba(midBlend, 0.92));
      tintGrad.addColorStop(0.80, rgba(rightWaveCol, 0.95));
      tintGrad.addColorStop(1, rgba(this.theme.eqHigh, 0.92));
    } else {
      tintGrad.addColorStop(0, rgba(lerpRgb(leftWaveCol, [215, 195, 220], 0.2), 0.88));
      tintGrad.addColorStop(0.20, rgba([136, 148, 166], 0.78));
      tintGrad.addColorStop(0.48, rgba([168, 188, 204], 0.86));
      tintGrad.addColorStop(0.72, rgba(lerpRgb(rightWaveCol, [180, 228, 238], 0.22), 0.92));
      tintGrad.addColorStop(1, rgba(lerpRgb(rightWaveCol, [160, 210, 228], 0.15), 0.84));
    }

    ctx.save();
    ctx.globalCompositeOperation = 'screen';

    for (let layer = 0; layer < layerCount; layer++) {
      const frac = layer / Math.max(1, layerCount - 1);
      const yBase = waveCenterY + (frac - 0.5) * layerSpread;
      const baseFreq = 0.0021 + layer * 0.00038;
      const dir = layer % 2 === 0 ? 1 : -1;
      const driftSpeed = this.waveDriftPhase * (0.72 + layer * 0.12);
      const phase = layer * 1.18 + this.smoothBrightness * 0.55;
      const amp = baseAmp * (0.58 + frac * 0.55);

      const xs = this.waveXs;
      const topYs = this.waveTopYs;
      const botYs = this.waveBotYs;
      xs.length = 0;
      topYs.length = 0;
      botYs.length = 0;

      for (let x = -24; x <= w + 24 + step; x += step) {
        // 4-octave organic wave displacement driven directly by bass drift phase
        const o1 = Math.sin(x * baseFreq + driftSpeed + phase);
        const o2 = 0.45 * Math.sin(x * (baseFreq * 1.83) - driftSpeed * 0.72 + phase * 1.4);
        const o3 = 0.22 * Math.sin(x * (baseFreq * 3.17) + driftSpeed * 0.95 + layer * 2.1);
        const o4 = 0.10 * Math.sin(x * (baseFreq * 5.10) - driftSpeed * 1.18 + layer * 0.9);
        const disp = (o1 + o2 + o3 + o4) * amp;

        // Counter-rotating 3D silk twist swells dramatically when heavy bass hits!
        const twistArg = x * (baseFreq * 1.55) + dir * this.waveTwistPhase + layer * 1.7;
        const twist = 0.52 + 0.48 * Math.sin(twistArg) + 0.16 * Math.cos(twistArg * 1.7);
        const baseThick = lerpVal(13 + frac * 14, 28 + frac * 54, bp) + this.bassPunch * 18;
        const thick = baseThick * Math.max(0.28, twist);

        xs.push(x);
        topYs.push(yBase + disp - thick * 0.38);
        botYs.push(yBase + disp + thick * 0.62);
      }

      const vGrad = ctx.createLinearGradient(0, yBase - amp - 30, 0, yBase + amp + 76);
      const peakA = (0.11 + (1 - Math.abs(frac - 0.35)) * 0.07) * waveAlphaScale;
      const bodyA = (0.05 + (1 - frac) * 0.04) * waveAlphaScale;

      const sheetTint: RgbColor = this.theme
        ? lerpRgb(leftWaveCol, rightWaveCol, frac)
        : frac < 0.25
          ? lerpRgb([184, 206, 222], leftWaveCol, 0.16 + od * 0.14)
          : frac > 0.68
            ? lerpRgb([118, 162, 178], rightWaveCol, 0.18 + od * 0.12)
            : [152, 176, 194];
      const warmLift = bu > 0.1 ? lerpRgb(sheetTint, [218, 190, 152], bu * 0.18) : sheetTint;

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

      // Edge-weighted white bass light pulse illuminating outer wings of every twisting wave sheet
      if (whitePulse > 0.025) {
        ctx.globalAlpha = 0.28 + (layer === 1 || layer === 3 ? 0.28 : 0.12);
        ctx.fillStyle = edgeWhiteGrad;
        ctx.fill();
        ctx.globalAlpha = 1;
      }

      // Delicate feathered mist ridge + edge-weighted white crest highlight on primary folds
      if (layer === 1 || layer === 3) {
        ctx.beginPath();
        ctx.moveTo(xs[0], topYs[0] + 5);
        for (let i = 1; i < xs.length; i++) {
          ctx.lineTo(xs[i], topYs[i] + 5);
        }
        ctx.strokeStyle = tintGrad;
        ctx.globalAlpha = 0.055 * waveAlphaScale;
        ctx.lineWidth = 3.5;
        ctx.stroke();

        ctx.globalAlpha = 0.12 * waveAlphaScale;
        ctx.lineWidth = 1.2;
        ctx.stroke();

        if (whitePulse > 0.03) {
          ctx.strokeStyle = edgeWhiteGrad;
          ctx.globalAlpha = Math.min(0.92, 0.55 + whitePulse * 0.45);
          ctx.lineWidth = 1.8 + this.bassPunch * 2.0;
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }
    }

    // Soft drifting caustic pools nestled inside the wave folds
    const pools = [
      { cx: w * (0.46 + 0.03 * Math.sin(this.waveDriftPhase * 0.35)), cy: waveCenterY - 8, r: 95 + bp * 32, c: rightWaveCol, a: 0.11 },
      { cx: w * (0.76 + 0.035 * Math.cos(this.waveDriftPhase * 0.28)), cy: waveCenterY + 6, r: 120 + bp * 40, c: rightWaveCol, a: 0.14 },
      { cx: w * (0.08 + 0.025 * Math.sin(this.waveDriftPhase * 0.4)), cy: waveCenterY + 2, r: 105 + bp * 36, c: leftWaveCol, a: 0.13 },
    ];
    for (const pool of pools) {
      const pg = ctx.createRadialGradient(pool.cx, pool.cy, 0, pool.cx, pool.cy, pool.r);
      const pa = pool.a * waveAlphaScale;
      pg.addColorStop(0, rgba(pool.c, pa));
      pg.addColorStop(1, rgba(pool.c, 0));
      ctx.fillStyle = pg;
      ctx.fillRect(pool.cx - pool.r, pool.cy - pool.r, pool.r * 2, pool.r * 2);
    }

    // Seamless feathered horizontal color-grade wash over the wave band
    const bandHalf = 86 + layerSpread * 0.42;
    const bandTop = Math.max(0, waveCenterY - bandHalf);
    const bandBot = Math.min(h, waveCenterY + bandHalf + 18);
    const bandH = bandBot - bandTop;
    if (bandH > 10) {
      const sliceSteps = 12;
      const sliceH = bandH / sliceSteps;
      for (let k = 0; k < sliceSteps; k++) {
        const vNorm = (k + 0.5) / sliceSteps;
        const env = Math.sin(vNorm * Math.PI);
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
    leftWaveCol: RgbColor,
    rightWaveCol: RgbColor,
  ): void {
    const count = reducedEffects ? 40 : this.dust.length;
    const alphaScale = 1 - bd * 0.25;
    const leftTint = lerpRgb([226, 188, 214], leftWaveCol, this.theme ? 0.35 : 0);
    const rightTint = lerpRgb([178, 224, 236], rightWaveCol, this.theme ? 0.35 : 0);

    ctx.save();
    for (let i = 0; i < count; i++) {
      const p = this.dust[i];
      const px = p.x * w;
      const py = p.y * h;
      const twinkle = 0.78 + 0.22 * Math.sin(this.time * 1.4 + p.phase);
      const a = p.alpha * twinkle * alphaScale;
      const col: RgbColor = p.tint === 1 ? leftTint : p.tint === 2 ? rightTint : [220, 231, 239];

      if (p.soft) {
        const rg = ctx.createRadialGradient(px, py, 0, px, py, p.radius);
        rg.addColorStop(0, rgba(col, a));
        rg.addColorStop(0.55, rgba(col, a * 0.35));
        rg.addColorStop(1, rgba(col, 0));
        ctx.fillStyle = rg;
        ctx.fillRect(px - p.radius, py - p.radius, p.radius * 2, p.radius * 2);
      } else {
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
    dBreath: number,
  ): void {
    const isNarrow = w < 640;
    // Edge-to-edge odd column count starting strictly at x = 0 and ending strictly at x = w
    const colCount = isNarrow
      ? Math.max(25, Math.min(35, Math.floor(w / 13) | 1))
      : Math.max(55, Math.min(89, Math.floor(w / 22) | 1));
    const colGap = isNarrow ? 2 : 3;
    const stepX = (w + colGap) / colCount;
    const colW = Math.max(3, Math.ceil(stepX - colGap));
    const center = (colCount - 1) * 0.5;

    const baseY = Math.floor(horizonY - 4);
    const availH = Math.max(96, baseY - 10);
    const segPitch = Math.max(7, Math.min(12, Math.floor(availH / EQ_SLOTS)));
    const segGap = segPitch >= 9 ? 3 : 2;
    const segH = Math.max(5, segPitch - segGap);
    const hlH = segH >= 6 ? 2 : 1;
    const hlInset = colW >= 8 ? 2 : 1;

    const th = this.theme;
    const normalLow: RgbColor = th ? th.eqLow : [14, 62, 114];
    const normalMid: RgbColor = th ? th.eqMid : [32, 154, 240];
    const normalHigh: RgbColor = th ? th.eqHigh : [82, 228, 255];
    const normalPeak: RgbColor = [220, 252, 255];

    const odLow: RgbColor = th ? lerpRgb(th.eqLow, th.secondary, 0.35) : [34, 48, 92];
    const odMid: RgbColor = th ? th.dropAccent : [148, 62, 146];
    const odHigh: RgbColor = th ? lerpRgb(th.dropAccent, [255, 220, 245], 0.32) : [198, 92, 186];
    const odPeak: RgbColor = [238, 248, 255];

    const trailBase: RgbColor = lerpRgb(
      th ? lerpRgb(th.eqLow, [24, 52, 66], 0.4) : [18, 86, 102],
      odMid,
      od * 0.45,
    );
    const alphaScale = (reducedEffects ? 0.78 : 1.0) * (1 - bd * 0.42);

    ctx.save();

    for (let i = 0; i < colCount; i++) {
      const distNorm = Math.abs(i - center) / Math.max(1, center);
      const bandIdx = Math.min(EQ_HALF_BANDS - 1, Math.round(distNorm * (EQ_HALF_BANDS - 1)));
      const level = this.eqLevels[bandIdx];
      const activeSlots = Math.round(level * EQ_SLOTS);
      const rowOff = bandIdx * EQ_SLOTS;
      const bx = Math.floor(i * stepX);
      const drawW = i === colCount - 1 ? Math.max(colW, w - bx) : colW;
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
            ctx.fillRect(bx, sy, drawW, segH);
          }
          continue;
        }

        const cLow = lerpRgb(normalLow, odLow, od);
        const cMid = lerpRgb(normalMid, isAltOdCol ? odMid : normalMid, od);
        const cHigh = lerpRgb(normalHigh, isAltOdCol ? odHigh : normalHigh, od);
        const cPeak = lerpRgb(normalPeak, odPeak, od);

        let segCol: RgbColor;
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
        ctx.fillRect(bx, sy, drawW, segH);

        const hlW = Math.max(1, drawW - hlInset * 2);
        ctx.fillStyle = `rgba(255, 255, 255, ${((0.19 + hFrac * 0.24) * alphaScale).toFixed(3)})`;
        ctx.fillRect(bx + hlInset, sy, hlW, hlH);

        const glintW = Math.min(2, drawW);
        ctx.fillStyle = `rgba(255, 255, 255, ${((0.32 + hFrac * 0.26) * alphaScale).toFixed(3)})`;
        ctx.fillRect(bx, sy, glintW, 1);

        ctx.fillStyle = `rgba(2, 6, 14, ${(0.46 * alphaScale).toFixed(3)})`;
        ctx.fillRect(bx, sy + segH - 1, drawW, 1);
      }

      const reflAlphas = [0.07, 0.03];
      const reflCount = Math.min(2, activeSlots);
      const reflCol = lerpRgb(normalLow, odMid, od * 0.45);
      for (let s = 0; s < reflCount; s++) {
        const sy = Math.floor(horizonY + 4 + s * segPitch);
        ctx.fillStyle = rgba(reflCol, reflAlphas[s] * alphaScale);
        ctx.fillRect(bx, sy, drawW, Math.max(3, segH - 1));
      }
    }

    // Full-width neon horizon divider bar anchoring the equalizer base to the top of the road
    const barY = Math.floor(horizonY);
    const barBase: RgbColor = th ? th.railAccent : [48, 224, 255];
    const barDrop: RgbColor = th ? th.dropAccent : [212, 82, 182];
    const barCol: RgbColor = lerpRgb(
      lerpRgb(barBase, [235, 184, 82], bu * 0.8),
      barDrop,
      od * 0.88,
    );
    const barFinal: RgbColor = lerpRgb(barCol, [88, 138, 178], bd * 0.55);

    ctx.fillStyle = 'rgba(3, 6, 14, 0.94)';
    ctx.fillRect(0, barY - 4, w, 6);

    ctx.fillStyle = rgba(barFinal, (0.24 + od * 0.16 + bu * 0.10 + dBreath * 0.22) * (1 - bd * 0.35));
    ctx.fillRect(0, barY - 6, w, 12);

    // Noticeable CRT RGB convergence split on drop impact
    if (!reducedEffects && dBreath > 0.04) {
      const split = Math.round(3.5 * dBreath);
      if (split >= 1) {
        ctx.fillStyle = `rgba(255, 68, 108, ${(dBreath * 0.68).toFixed(3)})`;
        ctx.fillRect(0, barY - 2 - split, w, 2);
        ctx.fillStyle = `rgba(72, 228, 255, ${(dBreath * 0.68).toFixed(3)})`;
        ctx.fillRect(0, barY - 2 + split, w, 2);
      }
    }

    ctx.fillStyle = rgba(barFinal, 0.92 - bd * 0.25);
    ctx.fillRect(0, barY - 2, w, 2);

    ctx.fillStyle = `rgba(235, 252, 255, ${(0.84 - bd * 0.35).toFixed(3)})`;
    ctx.fillRect(0, barY - 2, w, 1);

    ctx.fillStyle = rgba(barFinal, 0.34 - bd * 0.15);
    for (let tx = 4; tx < w; tx += 16) {
      ctx.fillRect(tx, barY + 1, 4, 1);
    }

    ctx.restore();
  }
}
