import {
  APPROACH_TIME_SEC,
  GRACE_PERIOD_SEC,
  LANE_COLORS,
  LANE_COUNT,
  LANE_DARK_COLORS,
  TILE_ACCENTS,
} from '../config/constants';
import type { HitJudge, RuntimeEvent } from '../gameplay/hitJudge';
import {
  getLaneQuad,
  getRoadSpanAt,
  projectDepth,
  type Quad2D,
  type RoadGeometry,
} from '../gameplay/perspective';
import { formatKeyLabel } from '../storage/settingsStore';
import type {
  Chart,
  DynamicVisualState,
  JudgeFeedback,
  LaneIconId,
  RgbColor,
  TrackColorTheme,
} from '../types/game';
import { drawPixelIcon } from './pixelIcons';

function rgbStr(c: RgbColor, a = 1): string {
  return a >= 0.999 ? `rgb(${c[0]}, ${c[1]}, ${c[2]})` : `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${Math.max(0, Math.min(1, a)).toFixed(3)})`;
}

interface HitParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  life: number;
  maxLife: number;
}

interface FloatingText {
  x: number;
  y: number;
  text: string;
  color: string;
  life: number;
  maxLife: number;
}

/**
 * Renders the infinite 4-lane perspective road, distinct 8-bit tiles
 * (single / hold / multi / combo), hit line, lane beams, particles, and HUD.
 */
export class HighwayRenderer {
  private laneFlash = [0, 0, 0, 0];
  private particles: HitParticle[] = [];
  private texts: FloatingText[] = [];
  private trauma = 0;
  private shakeTime = 0;
  private missTint = 0;
  private dropPulse = 0;

  public reset(): void {
    this.laneFlash = [0, 0, 0, 0];
    this.particles = [];
    this.texts = [];
    this.trauma = 0;
    this.missTint = 0;
    this.dropPulse = 0;
  }

  public triggerDropImpact(strength: number, reducedEffects: boolean): void {
    const s = Math.max(0.35, Math.min(1.15, strength));
    this.trauma = Math.min(1, this.trauma + (reducedEffects ? 0 : 0.44 * s));
    this.dropPulse = reducedEffects ? 0.22 : Math.min(1, Math.max(this.dropPulse, s));
  }

  public addLaneFeedback(fb: JudgeFeedback, geom: RoadGeometry, reducedEffects: boolean): void {
    const color =
      fb.kind === 'miss'
        ? '#ff3355'
        : fb.kind === 'combo'
          ? TILE_ACCENTS.comboGlow
          : fb.kind === 'perfect'
            ? '#ffffff'
            : LANE_COLORS[fb.lanes[0] ?? 0];

    // Spawn hit burst particles on the hit line
    const spanHit = getRoadSpanAt(geom, 1);
    const roadLeft = geom.centerX - spanHit.halfWidth;
    const laneW = (spanHit.halfWidth * 2) / LANE_COUNT;

    for (const lane of fb.lanes) {
      this.laneFlash[lane] = fb.kind === 'miss' ? 0.8 : 1.0;
      const cx = roadLeft + (lane + 0.5) * laneW;
      const count = fb.kind === 'miss' ? 6 : Math.round(10 + fb.intensity * 10);
      for (let i = 0; i < count; i++) {
        const ang = -Math.PI + Math.random() * Math.PI * 2;
        const speed = 90 + Math.random() * 240;
        const sz = 4 + Math.floor(Math.random() * 3) * 3;
        this.particles.push({
          x: cx + (Math.random() - 0.5) * laneW * 0.6,
          y: geom.hitLineY,
          vx: Math.cos(ang) * speed,
          vy: Math.sin(ang) * speed - 120,
          size: sz,
          color: i % 3 === 0 ? color : LANE_COLORS[lane],
          life: 0,
          maxLife: 0.28 + Math.random() * 0.25,
        });
      }
    }

    const avgLane = fb.lanes.reduce((a, b) => a + b, 0) / Math.max(1, fb.lanes.length);
    const textX = roadLeft + (avgLane + 0.5) * laneW;
    this.texts.push({
      x: textX,
      y: geom.hitLineY - 46,
      text: fb.text,
      color: fb.kind === 'miss' ? '#ff4466' : fb.kind === 'combo' ? '#ffbe55' : fb.kind === 'perfect' ? '#00ffff' : '#ffe14d',
      life: 0,
      maxLife: 0.58,
    });

    if (fb.kind === 'miss') {
      this.trauma = Math.min(1, this.trauma + (reducedEffects ? 0.14 : 0.45));
      this.missTint = reducedEffects ? 0.12 : 0.28;
    } else if (fb.kind === 'combo' || fb.kind === 'perfect') {
      this.trauma = Math.min(1, this.trauma + (reducedEffects ? 0 : 0.12 * fb.intensity));
    }
  }

  public update(dt: number): void {
    // Real-time trauma decay (summed sines shake pattern per game-feel best practice)
    this.trauma = Math.max(0, this.trauma - dt * 2.4);
    this.shakeTime += dt * 34;
    this.missTint = Math.max(0, this.missTint - dt * 1.4);
    this.dropPulse = Math.max(0, this.dropPulse - dt * 1.45);

    for (let l = 0; l < LANE_COUNT; l++) {
      this.laneFlash[l] = Math.max(0, this.laneFlash[l] - dt * 4.5);
    }

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life += dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 520 * dt;
      if (p.life >= p.maxLife) this.particles.splice(i, 1);
    }

    for (let i = this.texts.length - 1; i >= 0; i--) {
      const t = this.texts[i];
      t.life += dt;
      t.y -= dt * 78;
      if (t.life >= t.maxLife) this.texts.splice(i, 1);
    }
  }

  public getShakeOffset(reducedEffects: boolean): { x: number; y: number } {
    if (reducedEffects || this.trauma <= 0.001) return { x: 0, y: 0 };
    const amp = this.trauma * this.trauma * 14;
    return {
      x: Math.sin(this.shakeTime * 1.7) * amp,
      y: Math.sin(this.shakeTime * 2.3) * amp * 0.65,
    };
  }

  public getDropZoom(reducedEffects: boolean): number {
    if (reducedEffects || this.dropPulse <= 0.001) return 1;
    return 1 + this.dropPulse * this.dropPulse * 0.028;
  }

  private drawQuad(
    ctx: CanvasRenderingContext2D,
    q: Quad2D,
    fill: string | CanvasGradient,
    stroke?: string,
    lineWidth = 2,
  ): void {
    ctx.beginPath();
    ctx.moveTo(q.tl.x, q.tl.y);
    ctx.lineTo(q.tr.x, q.tr.y);
    ctx.lineTo(q.br.x, q.br.y);
    ctx.lineTo(q.bl.x, q.bl.y);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lineWidth;
      ctx.stroke();
    }
  }

  public render(
    ctx: CanvasRenderingContext2D,
    baseGeom: RoadGeometry,
    chart: Chart,
    judge: HitJudge,
    audioTime: number,
    heldLanes: boolean[],
    keybinds: [string, string, string, string],
    beatEnergy: number,
    dyn?: DynamicVisualState,
    theme?: TrackColorTheme | null,
    reducedEffects = false,
    laneIcons: [LaneIconId, LaneIconId, LaneIconId, LaneIconId] = ['key', 'key', 'key', 'key'],
  ): void {
    const approachSec = APPROACH_TIME_SEC[chart.difficulty];
    const dynActive = Boolean(dyn?.active);
    const secKind = dynActive ? dyn!.sectionKind : 'groove';

    // Road top stays flush against the full-width horizon divider bar (never detaches on drops)
    const geom = baseGeom;

    // 1. Road deck surface (semi-transparent dark glass over reactive background)
    const topSpan = getRoadSpanAt(geom, 0);
    const botY = geom.bottomY;
    const botFactor = (botY - geom.horizonY) / Math.max(1, geom.hitLineY - geom.horizonY);
    const botSpan = getRoadSpanAt(geom, botFactor);

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(geom.centerX - topSpan.halfWidth, topSpan.y);
    ctx.lineTo(geom.centerX + topSpan.halfWidth, topSpan.y);
    ctx.lineTo(geom.centerX + botSpan.halfWidth, botSpan.y);
    ctx.lineTo(geom.centerX - botSpan.halfWidth, botSpan.y);
    ctx.closePath();
    ctx.fillStyle = theme
      ? rgbStr(
          theme.bgTint,
          dynActive && secKind === 'breakdown' ? 0.90 : dynActive && secKind === 'drop' ? 0.80 : 0.84,
        )
      : dynActive && secKind === 'breakdown'
        ? 'rgba(5, 6, 16, 0.90)'
        : dynActive && secKind === 'drop'
          ? 'rgba(12, 4, 24, 0.84)'
          : 'rgba(6, 5, 18, 0.86)';
    ctx.fill();

    // Subtle colored lane press beams
    for (let l = 0; l < LANE_COUNT; l++) {
      const flash = Math.max(this.laneFlash[l], heldLanes[l] ? 0.55 : 0);
      if (flash > 0.02) {
        const q = getLaneQuad(geom, l, botFactor, 0, 0);
        const grad = ctx.createLinearGradient(0, geom.hitLineY, 0, geom.horizonY);
        grad.addColorStop(0, LANE_COLORS[l]);
        grad.addColorStop(0.55, LANE_COLORS[l] + '44');
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.globalAlpha = flash * 0.42;
        this.drawQuad(ctx, q, grad);
        ctx.globalAlpha = 1;
      }
    }

    // 2. Scrolling horizontal perspective beat bars aligned directly to tracked chart.beats
    const barAlphaBase =
      dynActive && secKind === 'breakdown'
        ? 0.11
        : dynActive && secKind === 'drop'
          ? 0.28 + beatEnergy * 0.30
          : 0.2 + beatEnergy * 0.24;
    ctx.strokeStyle =
      dynActive && secKind === 'drop'
        ? theme
          ? rgbStr(theme.dropAccent, barAlphaBase)
          : `rgba(255, 105, 225, ${barAlphaBase.toFixed(3)})`
        : theme
          ? rgbStr(theme.railAccent, barAlphaBase)
          : `rgba(148, 128, 255, ${barAlphaBase.toFixed(3)})`;
    const beats = chart.beats;
    const isHalfTime = dynActive && dyn!.tempoFeel === 0.5;
    const isDoubleTime = dynActive && (dyn!.tempoFeel === 2 || secKind === 'drop');

    if (beats && beats.length > 0) {
      for (let i = 0; i < beats.length; i++) {
        const bt = beats[i];
        if (bt < audioTime - 0.15) continue;
        if (bt > audioTime + approachSec) break;
        const prog = 1 - (bt - audioTime) / approachSec;
        if (prog >= 0.02 && prog <= 1.15) {
          if (!isHalfTime || i % 2 === 0) {
            const d = projectDepth(prog);
            const sp = getRoadSpanAt(geom, d);
            ctx.lineWidth = prog > 0.7 ? 2 : 1;
            ctx.beginPath();
            ctx.moveTo(geom.centerX - sp.halfWidth, sp.y);
            ctx.lineTo(geom.centerX + sp.halfWidth, sp.y);
            ctx.stroke();
          }
        }

        // Crisp translucent half-beat (8th-note) lines during double-time / drop
        if (isDoubleTime && i + 1 < beats.length) {
          const halfBt = (bt + beats[i + 1]) * 0.5;
          if (halfBt >= audioTime - 0.1 && halfBt <= audioTime + approachSec) {
            const hProg = 1 - (halfBt - audioTime) / approachSec;
            if (hProg >= 0.02 && hProg <= 1.12) {
              const hd = projectDepth(hProg);
              const hsp = getRoadSpanAt(geom, hd);
              ctx.save();
              ctx.strokeStyle =
                secKind === 'drop'
                  ? 'rgba(0, 245, 255, 0.24)'
                  : 'rgba(140, 210, 255, 0.18)';
              ctx.lineWidth = 1;
              ctx.beginPath();
              ctx.moveTo(geom.centerX - hsp.halfWidth, hsp.y);
              ctx.lineTo(geom.centerX + hsp.halfWidth, hsp.y);
              ctx.stroke();
              ctx.restore();
            }
          }
        }
      }
    } else {
      const beatPeriod = 60 / Math.max(60, chart.bpm);
      const firstBeat = Math.floor((audioTime - chart.beatOffset) / beatPeriod) * beatPeriod + chart.beatOffset;
      for (let bt = firstBeat; bt < audioTime + approachSec; bt += beatPeriod) {
        const prog = 1 - (bt - audioTime) / approachSec;
        if (prog < 0.02 || prog > 1.15) continue;
        const d = projectDepth(prog);
        const sp = getRoadSpanAt(geom, d);
        ctx.lineWidth = prog > 0.7 ? 2 : 1;
        ctx.beginPath();
        ctx.moveTo(geom.centerX - sp.halfWidth, sp.y);
        ctx.lineTo(geom.centerX + sp.halfWidth, sp.y);
        ctx.stroke();
      }
    }

    // 3. Lane dividers and dynamic glowing road rails (cover-art color-graded when available)
    const normalRailRgb: RgbColor = theme ? theme.railAccent : [0, 245, 255];
    const dropRailRgb: RgbColor = theme ? theme.dropAccent : [255, 43, 214];
    let outerRailColor = rgbStr(normalRailRgb);
    let outerRailGlow: string | null = theme ? rgbStr(normalRailRgb, 0.22) : null;
    if (dynActive) {
      if (secKind === 'breakdown') {
        outerRailColor = 'rgba(100, 165, 235, 0.55)';
        outerRailGlow = null;
      } else if (secKind === 'buildup') {
        outerRailColor = dyn!.buildupProgress > 0.55 ? '#ffae42' : '#ff55bb';
        outerRailGlow = 'rgba(255, 174, 66, 0.44)';
      } else if (secKind === 'surge') {
        outerRailColor = rgbStr(normalRailRgb);
        outerRailGlow = rgbStr(dropRailRgb, 0.42);
      } else if (secKind === 'drop') {
        outerRailColor = this.dropPulse > 0.30 ? '#ffe588' : rgbStr(dropRailRgb);
        outerRailGlow = rgbStr(dropRailRgb, 0.48 + this.dropPulse * 0.28);
      }
    }

    // Translucent inner side-edge energy bleed along dark road glass during OVERDRIVE
    if (dynActive && secKind === 'drop') {
      const bleedAlpha = (0.26 + beatEnergy * 0.16 + this.dropPulse * 0.28) * (reducedEffects ? 0.45 : 1);
      const qLeft = getLaneQuad(geom, 0, botFactor, 0, 0);
      const leftGrad = ctx.createLinearGradient(qLeft.bl.x, 0, qLeft.br.x, 0);
      leftGrad.addColorStop(0, rgbStr(dropRailRgb, bleedAlpha));
      leftGrad.addColorStop(1, 'rgba(0,0,0,0)');
      this.drawQuad(ctx, qLeft, leftGrad);

      const qRight = getLaneQuad(geom, LANE_COUNT - 1, botFactor, 0, 0);
      const rightGrad = ctx.createLinearGradient(qRight.br.x, 0, qRight.bl.x, 0);
      rightGrad.addColorStop(0, rgbStr(dropRailRgb, bleedAlpha));
      rightGrad.addColorStop(1, 'rgba(0,0,0,0)');
      this.drawQuad(ctx, qRight, rightGrad);
    }

    for (let l = 0; l <= LANE_COUNT; l++) {
      const norm = l / LANE_COUNT;
      const xTop = geom.centerX - topSpan.halfWidth + topSpan.halfWidth * 2 * norm;
      const xBot = geom.centerX - botSpan.halfWidth + botSpan.halfWidth * 2 * norm;
      const isOuter = l === 0 || l === LANE_COUNT;

      if (isOuter && outerRailGlow) {
        ctx.beginPath();
        ctx.moveTo(xTop, topSpan.y);
        ctx.lineTo(xBot, botSpan.y);
        ctx.strokeStyle = outerRailGlow;
        ctx.lineWidth = 10 + this.dropPulse * 9;
        ctx.stroke();
      }

      // Subtle horizontal RGB chromatic rail split right on BeatZ drop impact
      if (isOuter && dynActive && !reducedEffects && this.dropPulse > 0.08) {
        const split = 2.5 * this.dropPulse;
        ctx.beginPath();
        ctx.moveTo(xTop - split, topSpan.y);
        ctx.lineTo(xBot - split, botSpan.y);
        ctx.strokeStyle = `rgba(255, 68, 108, ${(0.45 * this.dropPulse).toFixed(3)})`;
        ctx.lineWidth = 2.5;
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(xTop + split, topSpan.y);
        ctx.lineTo(xBot + split, botSpan.y);
        ctx.strokeStyle = `rgba(72, 228, 255, ${(0.45 * this.dropPulse).toFixed(3)})`;
        ctx.lineWidth = 2.5;
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.moveTo(xTop, topSpan.y);
      ctx.lineTo(xBot, botSpan.y);
      ctx.strokeStyle = isOuter ? outerRailColor : 'rgba(255, 255, 255, 0.22)';
      ctx.lineWidth = isOuter ? 4 : 2;
      ctx.stroke();

      // Build-up charge pulse climbing up outer rails toward horizon
      if (isOuter && dynActive && secKind === 'buildup' && dyn!.buildupProgress > 0.04) {
        const bp = dyn!.buildupProgress;
        const px = xBot + (xTop - xBot) * bp;
        const py = botSpan.y + (topSpan.y - botSpan.y) * bp;
        ctx.beginPath();
        ctx.moveTo(xBot, botSpan.y);
        ctx.lineTo(px, py);
        ctx.strokeStyle = '#ffcf33';
        ctx.lineWidth = 5;
        ctx.stroke();
      }
    }

    // 4. Horizontal Hit Line spanning the entire road width
    const hitSpan = getRoadSpanAt(geom, 1);
    const hitLeft = geom.centerX - hitSpan.halfWidth;
    const hitRight = geom.centerX + hitSpan.halfWidth;
    const hitGlowH = 12 + beatEnergy * (dynActive && secKind === 'drop' ? 14 : 8) + (dynActive ? this.dropPulse * 14 : 0);

    ctx.fillStyle =
      dynActive && secKind === 'drop'
        ? rgbStr(dropRailRgb, 0.30 + beatEnergy * 0.14 + this.dropPulse * 0.26)
        : rgbStr(normalRailRgb, 0.24);
    ctx.fillRect(hitLeft - 6, geom.hitLineY - hitGlowH * 0.5, hitSpan.halfWidth * 2 + 12, hitGlowH);

    // Per-lane hit pads
    const padW = (hitSpan.halfWidth * 2) / LANE_COUNT;
    for (let l = 0; l < LANE_COUNT; l++) {
      const px = hitLeft + l * padW;
      const isActive = heldLanes[l] || this.laneFlash[l] > 0.25;
      ctx.fillStyle = isActive ? LANE_COLORS[l] : 'rgba(15, 10, 36, 0.85)';
      ctx.fillRect(px + 3, geom.hitLineY - 7, padW - 6, 14);
      ctx.strokeStyle = LANE_COLORS[l];
      ctx.lineWidth = isActive ? 3 : 2;
      ctx.strokeRect(px + 3, geom.hitLineY - 7, padW - 6, 14);
    }

    // Razor bright center strike bar
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(hitLeft - 2, geom.hitLineY - 2, hitRight - hitLeft + 4, 4);

    // 5. Render incoming tiles back-to-front (painter's algorithm)
    const visible: RuntimeEvent[] = [];
    for (const re of judge.runtimeEvents) {
      if (re.state === 'hit' && re.event.type !== 'hold') continue;
      if (re.state === 'hit' && re.event.type === 'hold' && audioTime > re.event.time + re.event.duration + 0.1) continue;
      const ev = re.event;
      const startDiff = ev.time - audioTime;
      const endDiff = ev.time + ev.duration - audioTime;
      if (startDiff > approachSec || endDiff < -0.35) continue;
      visible.push(re);
    }

    // Draw farthest first
    visible.sort((a, b) => b.event.time - a.event.time);

    // Draw horizontal neon connector bridge linking synchronized Double Holds
    const holdVisible = visible.filter(
      (re) => re.event.type === 'hold' && re.state === 'pending',
    );
    for (let i = 0; i < holdVisible.length; i++) {
      const a = holdVisible[i];
      for (let j = i + 1; j < holdVisible.length; j++) {
        const b = holdVisible[j];
        if (Math.abs(a.event.time - b.event.time) >= 0.015) continue;
        const prog = 1 - (a.event.time - audioTime) / approachSec;
        if (prog < 0.05 || prog > 1.08) continue;
        const d = projectDepth(prog);
        const sp = getRoadSpanAt(geom, d);
        const minL = Math.min(a.event.lanes[0], b.event.lanes[0]);
        const maxL = Math.max(a.event.lanes[0], b.event.lanes[0]);
        const x0 = geom.centerX - sp.halfWidth + sp.halfWidth * 2 * ((minL + 0.5) / LANE_COUNT);
        const x1 = geom.centerX - sp.halfWidth + sp.halfWidth * 2 * ((maxL + 0.5) / LANE_COUNT);
        ctx.fillStyle = TILE_ACCENTS.holdHighlight;
        ctx.globalAlpha = 0.72;
        ctx.fillRect(x0, sp.y - 3, x1 - x0, 6);
        ctx.globalAlpha = 1;
      }
    }

    for (const re of visible) {
      this.drawTile(ctx, geom, re, audioTime, approachSec);
    }

    // 6. Keycap labels / custom pixel-art emojis near bottom of road
    const hasAnyIcon = laneIcons.some((id) => id !== 'key');
    const labelY = Math.min(
      geom.height - (hasAnyIcon ? 36 : 26),
      geom.hitLineY + (geom.isPortrait ? 60 : 54),
    );
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const fontSize = geom.isPortrait ? 18 : 16;
    ctx.font = `700 ${fontSize}px "Press Start 2P", monospace`;

    for (let l = 0; l < LANE_COUNT; l++) {
      const lx = hitLeft + (l + 0.5) * padW;
      const active = heldLanes[l];
      const flash = this.laneFlash[l];
      const iconId = laneIcons[l] ?? 'key';

      if (iconId !== 'key') {
        const boxS = Math.min(64, Math.max(46, Math.floor(padW * 0.76)));
        const spriteSize = boxS >= 56 ? 48 : 32;
        const popY = active || flash > 0.25 ? -3 : 0;
        const bx = Math.round(lx - boxS * 0.5);
        const by = Math.round(labelY + popY - boxS * 0.5);

        ctx.fillStyle = active
          ? LANE_COLORS[l]
          : flash > 0.2
            ? LANE_COLORS[l] + '55'
            : 'rgba(10, 6, 26, 0.88)';
        ctx.fillRect(bx, by, boxS, boxS);

        // Subtle pixel bevel shadow + crisp lane outline
        ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
        ctx.fillRect(bx + 2, by + boxS - 4, boxS - 4, 2);

        ctx.strokeStyle = active ? '#ffffff' : LANE_COLORS[l];
        ctx.lineWidth = active ? 3 : 2;
        ctx.strokeRect(bx, by, boxS, boxS);

        drawPixelIcon(ctx, iconId, lx, labelY + popY, spriteSize);
      } else {
        const boxS = geom.isPortrait ? 44 : 40;
        ctx.fillStyle = active ? LANE_COLORS[l] : 'rgba(10, 6, 26, 0.85)';
        ctx.fillRect(lx - boxS * 0.5, labelY - boxS * 0.5, boxS, boxS);
        ctx.strokeStyle = LANE_COLORS[l];
        ctx.lineWidth = active ? 3 : 2;
        ctx.strokeRect(lx - boxS * 0.5, labelY - boxS * 0.5, boxS, boxS);

        ctx.fillStyle = active ? '#090418' : '#ffffff';
        ctx.fillText(formatKeyLabel(keybinds[l]), lx, labelY + 1);
      }
    }

    // 7. Non-intrusive BeatZ dynamic anticipation & status cues above road horizon
    if (dynActive && audioTime >= GRACE_PERIOD_SEC) {
      const cx = geom.centerX;
      if (secKind === 'buildup' && dyn!.buildupProgress > 0.08) {
        const bp = dyn!.buildupProgress;
        const barW = Math.min(260, topSpan.halfWidth * 2.2);
        const barY = geom.horizonY - 14;
        ctx.save();
        ctx.fillStyle = 'rgba(9, 4, 24, 0.72)';
        ctx.fillRect(cx - barW * 0.5, barY - 4, barW, 8);
        ctx.fillStyle = bp > 0.65 ? '#ffcf33' : '#ff2bd6';
        ctx.fillRect(cx - (barW * bp) * 0.5, barY - 3, barW * bp, 6);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
        ctx.lineWidth = 1;
        ctx.strokeRect(cx - barW * 0.5, barY - 4, barW, 8);

        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.font = `700 ${geom.isPortrait ? 9 : 10}px "Press Start 2P", monospace`;
        ctx.fillStyle = bp > 0.65 ? '#ffcf33' : '#ff9ee8';
        ctx.fillText(dyn!.upcomingKind === 'surge' ? 'РАЗГОН' : 'BUILD-UP', cx, barY - 7);
        ctx.restore();
      } else if (this.dropPulse > 0.05) {
        ctx.save();
        ctx.globalAlpha = Math.min(1, this.dropPulse * 1.4);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.font = `700 ${geom.isPortrait ? 13 : 16}px "Press Start 2P", monospace`;
        ctx.fillStyle = '#090418';
        ctx.fillText('OVERDRIVE', cx + 2, geom.horizonY - 18);
        ctx.fillStyle = this.dropPulse > 0.45 ? '#ffcf33' : '#ff2bd6';
        ctx.fillText('OVERDRIVE', cx, geom.horizonY - 20);
        ctx.restore();
      } else if (
        secKind === 'breakdown' &&
        dyn!.nextNoteGapSec >= 2.5 &&
        dyn!.timeToNextNote >= 0.25 &&
        dyn!.timeToNextNote <= 1.8
      ) {
        const prog = 1 - Math.min(1, Math.max(0, (dyn!.timeToNextNote - 0.25) / 1.55));
        const barW = Math.min(200, topSpan.halfWidth * 1.8);
        const barY = geom.horizonY + 26;
        ctx.save();
        ctx.fillStyle = 'rgba(5, 8, 22, 0.72)';
        ctx.fillRect(cx - barW * 0.5, barY - 4, barW, 8);
        ctx.fillStyle = '#5cf2ff';
        ctx.fillRect(cx - barW * 0.5, barY - 3, barW * prog, 6);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.font = `700 ${geom.isPortrait ? 8 : 9}px "Press Start 2P", monospace`;
        ctx.fillStyle = '#bfe8ff';
        ctx.fillText('ВОЗВРАТ РИТМА', cx, barY - 7);
        ctx.restore();
      }
    }

    // 8. Preparation countdown (first 3.0s)
    if (audioTime < GRACE_PERIOD_SEC) {
      const remain = Math.max(0, GRACE_PERIOD_SEC - audioTime);
      const countNum = Math.ceil(remain);
      const cx = geom.centerX;
      const cy = geom.horizonY + (geom.hitLineY - geom.horizonY) * 0.42;
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(9, 4, 24, 0.72)';
      ctx.fillRect(cx - 170, cy - 58, 340, 116);
      ctx.strokeStyle = '#00f5ff';
      ctx.lineWidth = 4;
      ctx.strokeRect(cx - 170, cy - 58, 340, 116);

      ctx.font = `700 ${geom.isPortrait ? 14 : 16}px "Press Start 2P", monospace`;
      ctx.fillStyle = '#ffe14d';
      ctx.fillText('ГОТОВЬСЯ!', cx, cy - 26);

      ctx.font = `700 ${geom.isPortrait ? 34 : 42}px "Press Start 2P", monospace`;
      ctx.fillStyle = '#ffffff';
      ctx.fillText(String(countNum), cx, cy + 20);
      ctx.restore();
    }

    // 8. Hit particles & floating pixel judgment text
    for (const p of this.particles) {
      ctx.globalAlpha = Math.max(0, 1 - p.life / p.maxLife);
      ctx.fillStyle = p.color;
      ctx.fillRect(Math.round(p.x - p.size * 0.5), Math.round(p.y - p.size * 0.5), p.size, p.size);
    }
    ctx.globalAlpha = 1;

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const t of this.texts) {
      const alpha = Math.max(0, 1 - t.life / t.maxLife);
      ctx.globalAlpha = alpha;
      ctx.font = `700 ${geom.isPortrait ? 14 : 16}px "Press Start 2P", monospace`;
      ctx.fillStyle = '#090418';
      ctx.fillText(t.text, t.x + 2, t.y + 2);
      ctx.fillStyle = t.color;
      ctx.fillText(t.text, t.x, t.y);
    }
    ctx.globalAlpha = 1;

    // Brief subtle miss red vignette
    if (this.missTint > 0.01) {
      ctx.fillStyle = `rgba(255, 25, 65, ${this.missTint * 0.35})`;
      ctx.fillRect(0, 0, geom.width, geom.height);
    }

    ctx.restore();
  }

  private drawTile(
    ctx: CanvasRenderingContext2D,
    geom: RoadGeometry,
    re: RuntimeEvent,
    audioTime: number,
    approachSec: number,
  ): void {
    const ev = re.event;
    const headProg = 1 - (ev.time - audioTime) / approachSec;
    const headDepth = projectDepth(headProg);
    const tileThick = Math.max(0.035, 0.068 * Math.min(1.1, headDepth + 0.15));
    const tailProg = 1 - (ev.time + ev.duration - audioTime) / approachSec;
    const isMissed = re.state === 'missed';

    if (ev.type === 'single') {
      const lane = ev.lanes[0];
      // Center the tile directly on headDepth so the white hit line bisects it at exact event time
      const frontD = headDepth + tileThick * 0.5;
      const backD = Math.max(0, headDepth - tileThick * 0.5);
      const q = getLaneQuad(geom, lane, frontD, backD, 0.06);
      this.drawQuad(
        ctx,
        q,
        isMissed ? '#552233' : LANE_COLORS[lane],
        isMissed ? '#ff3355' : '#ffffff',
        headProg > 0.5 ? 2 : 1,
      );
      // Bright pixel center stripe
      const bevel = getLaneQuad(
        geom,
        lane,
        headDepth + tileThick * 0.16,
        Math.max(0, headDepth - tileThick * 0.16),
        0.14,
      );
      this.drawQuad(ctx, bevel, isMissed ? '#773344' : '#ffffff');
      return;
    }

    if (ev.type === 'multi') {
      // Draw horizontal neon connector bar linking chord lanes directly through headDepth center
      const minL = ev.lanes[0];
      const maxL = ev.lanes[ev.lanes.length - 1];
      const frontD = headDepth + tileThick * 0.52;
      const backD = Math.max(0, headDepth - tileThick * 0.52);
      const centerSpan = getRoadSpanAt(geom, headDepth);
      const xStart = geom.centerX - centerSpan.halfWidth + centerSpan.halfWidth * 2 * ((minL + 0.5) / LANE_COUNT);
      const xEnd = geom.centerX - centerSpan.halfWidth + centerSpan.halfWidth * 2 * ((maxL + 0.5) / LANE_COUNT);
      const barY = centerSpan.y;
      ctx.fillStyle = isMissed ? '#ff3355' : TILE_ACCENTS.multiGlow;
      ctx.globalAlpha = isMissed ? 0.4 : 0.85;
      ctx.fillRect(xStart, barY - 4, xEnd - xStart, 8);
      ctx.globalAlpha = 1;

      for (const lane of ev.lanes) {
        const alreadyPressed = re.hitLanes.has(lane);
        const q = getLaneQuad(geom, lane, frontD, backD, 0.045);
        this.drawQuad(
          ctx,
          q,
          isMissed ? '#552233' : alreadyPressed ? '#ffffff' : LANE_COLORS[lane],
          '#ffffff',
          2.5,
        );
        const core = getLaneQuad(
          geom,
          lane,
          headDepth + tileThick * 0.2,
          Math.max(0, headDepth - tileThick * 0.2),
          0.22,
        );
        this.drawQuad(ctx, core, '#ffffff');
      }

      // Chord badge (×2 / ×3 / ×4)
      if (headProg > 0.25) {
        const cx = (xStart + xEnd) * 0.5;
        ctx.font = `700 ${Math.round(10 + headProg * 6)}px "Press Start 2P", monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#090418';
        ctx.fillText(`×${ev.lanes.length}`, cx + 1, barY + 1);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(`×${ev.lanes.length}`, cx, barY);
      }
      return;
    }

    if (ev.type === 'hold') {
      const lane = ev.lanes[0];
      const frontClampProg = re.state === 'active' ? 1.0 : headProg;
      const frontD = projectDepth(Math.max(0, frontClampProg));
      const backD = projectDepth(Math.max(0, tailProg));

      if (frontD > backD) {
        const bodyColor = isMissed
          ? '#4a1b2b'
          : re.state === 'active'
            ? LANE_COLORS[lane]
            : LANE_DARK_COLORS[lane];
        const bodyQuad = getLaneQuad(geom, lane, frontD, backD, 0.20);
        this.drawQuad(
          ctx,
          bodyQuad,
          bodyColor,
          isMissed ? '#ff3355' : LANE_COLORS[lane],
          2,
        );

        // Glowing inner energy spine
        const spine = getLaneQuad(geom, lane, frontD, backD, 0.38);
        this.drawQuad(
          ctx,
          spine,
          isMissed ? '#662238' : re.state === 'active' ? '#ffffff' : LANE_COLORS[lane],
        );
      }

      // Anchor head tile centered on frontD when pending, clamped to hit line when holding
      if (re.state !== 'hit') {
        const headQ = getLaneQuad(
          geom,
          lane,
          frontD + tileThick * 0.46,
          Math.max(0, frontD - tileThick * 0.46),
          0.06,
        );
        this.drawQuad(ctx, headQ, isMissed ? '#552233' : LANE_COLORS[lane], '#ffffff', 2.5);
        const cap = getLaneQuad(
          geom,
          lane,
          frontD + tileThick * 0.16,
          Math.max(0, frontD - tileThick * 0.16),
          0.16,
        );
        this.drawQuad(ctx, cap, TILE_ACCENTS.holdHighlight);
      }
      return;
    }

    if (ev.type === 'combo') {
      const lane = ev.lanes[0];
      const frontClampProg = re.state === 'active' ? 1.0 : headProg;
      const frontD = projectDepth(Math.max(0, frontClampProg));
      const backD = projectDepth(Math.max(0, tailProg));
      const pulse = 0.5 + 0.5 * Math.sin(audioTime * 22);

      if (frontD > backD) {
        const bodyQuad = getLaneQuad(geom, lane, frontD, backD, 0.08);
        this.drawQuad(
          ctx,
          bodyQuad,
          isMissed ? '#3a111a' : re.state === 'active' ? '#8c280f' : TILE_ACCENTS.comboBg,
          isMissed ? '#ff3355' : pulse > 0.5 ? TILE_ACCENTS.comboGlow : '#ff3b30',
          3,
        );

        // Fill meter indicating completed taps
        const ratio = Math.min(1, re.comboTaps / Math.max(1, ev.taps));
        if (ratio > 0) {
          const fillBackD = frontD - (frontD - backD) * ratio;
          const fillQ = getLaneQuad(geom, lane, frontD, fillBackD, 0.13);
          this.drawQuad(ctx, fillQ, TILE_ACCENTS.comboGlow);
        }
      }

      // Prominent tap-count indicator on front of combo bar
      const remaining = Math.max(0, ev.taps - re.comboTaps);
      if (headProg > 0.12 && remaining > 0) {
        const badgeDepth = Math.min(1.0, Math.max(backD + 0.02, frontD - 0.02));
        const sp = getRoadSpanAt(geom, badgeDepth);
        const cx = geom.centerX - sp.halfWidth + sp.halfWidth * 2 * ((lane + 0.5) / LANE_COUNT);
        const cy = sp.y - 14;
        const size = Math.round(13 + Math.min(1, headProg) * 10);
        const bounce = audioTime - re.lastTapAt < 0.09 ? 1.28 : 1;

        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(bounce, bounce);
        ctx.fillStyle = '#090418';
        ctx.fillRect(-size * 1.15, -size * 0.72, size * 2.3, size * 1.44);
        ctx.strokeStyle = TILE_ACCENTS.comboGlow;
        ctx.lineWidth = 2;
        ctx.strokeRect(-size * 1.15, -size * 0.72, size * 2.3, size * 1.44);

        ctx.font = `700 ${size}px "Press Start 2P", monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#ffffff';
        ctx.fillText(`${remaining}x`, 0, 1);
        ctx.restore();
      }
    }
  }
}
