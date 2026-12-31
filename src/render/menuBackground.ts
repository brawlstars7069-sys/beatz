import { LANE_COLORS } from '../config/constants';

interface FallingTile {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  angle: number;
  spin: number;
  color: string;
  accent: string;
  hp: number;
}

interface Shard {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  life: number;
  maxLife: number;
}

const TILE_PALETTE: Array<{ color: string; accent: string }> = [
  { color: '#00f5ff', accent: '#c9ffff' },
  { color: '#ff2bd6', accent: '#ffc2f4' },
  { color: '#ffe14d', accent: '#fff7bf' },
  { color: '#39ff88', accent: '#c7ffe0' },
  { color: '#8f5bff', accent: '#e0d1ff' },
  { color: '#ff5e3a', accent: '#ffd3c7' },
];

/**
 * Geometry Dash-inspired arcade menu background where colorful 8-bit tiles
 * fly in from the top and sides at varied speeds. Clicking a tile shatters it
 * into pixel shards; unclicked tiles keep drifting past.
 */
export class MenuBackground {
  private tiles: FallingTile[] = [];
  private shards: Shard[] = [];
  private spawnTimer = 0;
  private gridOffset = 0;
  private width = 1280;
  private height = 720;
  private onBreakCallback?: () => void;

  constructor(onBreak?: () => void) {
    this.onBreakCallback = onBreak;
  }

  public init(width: number, height: number): void {
    this.width = width;
    this.height = height;
    if (this.tiles.length === 0) {
      // Pre-populate so menu feels alive immediately on frame 1
      for (let i = 0; i < 16; i++) {
        this.spawnTile(true);
      }
    }
  }

  public resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
  }

  private spawnTile(randomPos = false): void {
    const palette = TILE_PALETTE[Math.floor(Math.random() * TILE_PALETTE.length)];
    const size = 28 + Math.floor(Math.random() * 4) * 12; // crisp 28, 40, 52, 64px squares
    const sideRoll = Math.random();

    let x = 0;
    let y = 0;
    let vx = 0;
    let vy = 0;

    if (randomPos) {
      x = Math.random() * this.width;
      y = Math.random() * this.height;
      const angle = Math.PI * (0.2 + Math.random() * 0.6);
      const speed = 70 + Math.random() * 140;
      vx = Math.cos(angle) * speed * (Math.random() < 0.5 ? 1 : -1) * 0.45;
      vy = Math.sin(angle) * speed;
    } else if (sideRoll < 0.55) {
      // From top
      x = Math.random() * this.width;
      y = -size - 16;
      vx = (Math.random() - 0.5) * 90;
      vy = 85 + Math.random() * 165;
    } else if (sideRoll < 0.775) {
      // From left
      x = -size - 16;
      y = Math.random() * this.height * 0.78;
      vx = 110 + Math.random() * 160;
      vy = 35 + Math.random() * 105;
    } else {
      // From right
      x = this.width + size + 16;
      y = Math.random() * this.height * 0.78;
      vx = -(110 + Math.random() * 160);
      vy = 35 + Math.random() * 105;
    }

    this.tiles.push({
      x,
      y,
      vx,
      vy,
      size,
      angle: Math.random() * Math.PI * 2,
      spin: (Math.random() - 0.5) * 2.2,
      color: palette.color,
      accent: palette.accent,
      hp: 1,
    });
  }

  /**
   * Attempts to shatter a flying tile at (x, y). Returns true if a tile was broken.
   */
  public handlePointerDown(x: number, y: number): boolean {
    for (let i = this.tiles.length - 1; i >= 0; i--) {
      const t = this.tiles[i];
      const hitRadius = t.size * 0.68; // generous click hitbox
      const dx = x - t.x;
      const dy = y - t.y;
      if (dx * dx + dy * dy <= hitRadius * hitRadius) {
        this.shatterTile(t);
        this.tiles.splice(i, 1);
        this.onBreakCallback?.();
        return true;
      }
    }
    return false;
  }

  private shatterTile(t: FallingTile): void {
    const count = 16;
    for (let i = 0; i < count; i++) {
      const ang = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4;
      const speed = 110 + Math.random() * 260;
      const s = 5 + Math.floor(Math.random() * 3) * 3;
      this.shards.push({
        x: t.x + (Math.random() - 0.5) * t.size * 0.5,
        y: t.y + (Math.random() - 0.5) * t.size * 0.5,
        vx: Math.cos(ang) * speed + t.vx * 0.25,
        vy: Math.sin(ang) * speed + t.vy * 0.25 - 60,
        size: s,
        color: i % 3 === 0 ? t.accent : t.color,
        life: 0,
        maxLife: 0.45 + Math.random() * 0.35,
      });
    }
  }

  public update(dt: number): void {
    this.gridOffset = (this.gridOffset + dt * 36) % 48;
    this.spawnTimer += dt;
    const spawnInterval = this.width < 640 ? 0.52 : 0.34;
    if (this.spawnTimer >= spawnInterval && this.tiles.length < 28) {
      this.spawnTimer = 0;
      this.spawnTile(false);
    }

    const margin = 120;
    for (let i = this.tiles.length - 1; i >= 0; i--) {
      const t = this.tiles[i];
      t.x += t.vx * dt;
      t.y += t.vy * dt;
      t.angle += t.spin * dt;
      if (
        t.y > this.height + margin ||
        t.x < -margin ||
        t.x > this.width + margin
      ) {
        this.tiles.splice(i, 1);
      }
    }

    for (let i = this.shards.length - 1; i >= 0; i--) {
      const s = this.shards[i];
      s.life += dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.vy += 420 * dt;
      if (s.life >= s.maxLife) {
        this.shards.splice(i, 1);
      }
    }
  }

  public render(ctx: CanvasRenderingContext2D): void {
    const { width: w, height: h } = this;

    // Deep synthwave/arcade pixel gradient
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#09041c');
    bg.addColorStop(0.55, '#160936');
    bg.addColorStop(1, '#260a47');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Subtle moving Geometry Dash grid
    ctx.save();
    ctx.strokeStyle = 'rgba(0, 245, 255, 0.08)';
    ctx.lineWidth = 1;
    const step = 48;
    for (let x = -step + (this.gridOffset % step); x < w + step; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let y = -step + (this.gridOffset % step); y < h + step; y += step) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    // Bottom pixel horizon strip accent
    const horizonY = h - 42;
    ctx.fillStyle = 'rgba(255, 43, 214, 0.14)';
    ctx.fillRect(0, horizonY, w, 42);
    ctx.fillStyle = LANE_COLORS[0];
    ctx.globalAlpha = 0.5;
    ctx.fillRect(0, horizonY, w, 3);
    ctx.globalAlpha = 1;
    ctx.restore();

    // Render falling clickable 8-bit tiles
    for (const t of this.tiles) {
      ctx.save();
      ctx.translate(t.x, t.y);
      ctx.rotate(t.angle);

      const half = t.size * 0.5;
      // Outer neon glow
      ctx.fillStyle = t.color;
      ctx.globalAlpha = 0.22;
      ctx.fillRect(-half - 5, -half - 5, t.size + 10, t.size + 10);

      // Solid dark-framed body
      ctx.globalAlpha = 0.92;
      ctx.fillStyle = '#0c0720';
      ctx.fillRect(-half, -half, t.size, t.size);

      // Colored inner beveled pixel square
      ctx.fillStyle = t.color;
      ctx.fillRect(-half + 3, -half + 3, t.size - 6, t.size - 6);

      // Dark pixel cutout face pattern (classic arcade tile feel)
      const inner = Math.max(8, t.size * 0.48);
      ctx.fillStyle = 'rgba(9, 4, 28, 0.45)';
      ctx.fillRect(-inner * 0.5, -inner * 0.5, inner, inner);

      // Bright top-left pixel highlight
      ctx.fillStyle = t.accent;
      ctx.fillRect(-half + 3, -half + 3, t.size - 6, 4);
      ctx.fillRect(-half + 3, -half + 3, 4, t.size - 6);

      // Crisp inner diamond core
      ctx.fillStyle = '#ffffff';
      ctx.globalAlpha = 0.85;
      ctx.fillRect(-4, -4, 8, 8);

      ctx.restore();
    }

    // Render pixel shatter shards
    for (const s of this.shards) {
      const alpha = Math.max(0, 1 - s.life / s.maxLife);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = s.color;
      ctx.fillRect(Math.round(s.x - s.size * 0.5), Math.round(s.y - s.size * 0.5), s.size, s.size);
    }
    ctx.globalAlpha = 1;
  }
}
