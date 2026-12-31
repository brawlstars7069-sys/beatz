import { LANE_COUNT } from '../config/constants';

export interface RoadGeometry {
  width: number;
  height: number;
  isPortrait: boolean;
  centerX: number;
  horizonY: number;
  hitLineY: number;
  bottomY: number;
  topHalfWidth: number;
  hitHalfWidth: number;
  bottomHalfWidth: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface Quad2D {
  tl: Point2D;
  tr: Point2D;
  br: Point2D;
  bl: Point2D;
}

export function computeRoadGeometry(width: number, height: number): RoadGeometry {
  const isPortrait = height > width * 1.05;
  const centerX = width * 0.5;
  const horizonY = height * (isPortrait ? 0.21 : 0.23);
  const hitLineY = height * (isPortrait ? 0.77 : 0.82);
  const bottomY = height + 4;

  // Responsive road width: fills mobile nicely while keeping strong perspective on desktop
  const hitHalfWidth = isPortrait
    ? Math.min(width * 0.47, 290)
    : Math.min(width * 0.34, 410);
  const topHalfWidth = hitHalfWidth * (isPortrait ? 0.20 : 0.16);

  const depthSpan = hitLineY - horizonY;
  const hitProgress = 1;
  const extraT = (bottomY - horizonY) / Math.max(1, depthSpan);
  const bottomHalfWidth = topHalfWidth + (hitHalfWidth - topHalfWidth) * extraT;
  void hitProgress;

  return {
    width,
    height,
    isPortrait,
    centerX,
    horizonY,
    hitLineY,
    bottomY,
    topHalfWidth,
    hitHalfWidth,
    bottomHalfWidth,
  };
}

/**
 * Perspective projection factor for a tile at linear time progress:
 * progress = 0 -> horizon, progress = 1 -> exact hit line, progress > 1 -> past hit line.
 * Uses smooth projective easing so speed accelerates realistically toward the player.
 */
export function projectDepth(progress: number): number {
  const clamped = Math.max(0, progress);
  if (clamped <= 1) {
    // Projective foreshortening curve: z = d / (1 + k*(1 - p)) normalized so f(0)=0, f(1)=1
    const k = 3.2;
    return clamped / (1 + k * (1 - clamped));
  }
  // Linear extrapolation past the hit line (slightly accelerated slope matching derivative at p=1)
  const k = 3.2;
  const slopeAt1 = 1 + k;
  return 1 + (clamped - 1) * slopeAt1 * 0.6;
}

export function getRoadSpanAt(geom: RoadGeometry, depthFactor: number): { y: number; halfWidth: number } {
  const y = geom.horizonY + (geom.hitLineY - geom.horizonY) * depthFactor;
  const halfWidth = geom.topHalfWidth + (geom.hitHalfWidth - geom.topHalfWidth) * depthFactor;
  return { y, halfWidth };
}

export function getLaneQuad(
  geom: RoadGeometry,
  lane: number,
  frontDepth: number,
  backDepth: number,
  paddingRatio = 0.06,
): Quad2D {
  const front = getRoadSpanAt(geom, frontDepth);
  const back = getRoadSpanAt(geom, backDepth);

  const l0 = (lane + paddingRatio) / LANE_COUNT;
  const l1 = (lane + 1 - paddingRatio) / LANE_COUNT;

  const xFromNorm = (spanHalf: number, norm: number) =>
    geom.centerX - spanHalf + spanHalf * 2 * norm;

  return {
    tl: { x: xFromNorm(back.halfWidth, l0), y: back.y },
    tr: { x: xFromNorm(back.halfWidth, l1), y: back.y },
    br: { x: xFromNorm(front.halfWidth, l1), y: front.y },
    bl: { x: xFromNorm(front.halfWidth, l0), y: front.y },
  };
}

/**
 * Maps a screen X coordinate to a lane [0..3] for mobile touch / pointer zones.
 */
export function getLaneFromClientX(clientX: number, geom: RoadGeometry): number {
  const roadLeft = geom.centerX - geom.hitHalfWidth;
  const roadWidth = geom.hitHalfWidth * 2;
  // On mobile, allow touching edge-to-edge smoothly by falling back to full screen width
  if (geom.isPortrait) {
    const norm = Math.max(0, Math.min(0.9999, clientX / Math.max(1, geom.width)));
    return Math.floor(norm * LANE_COUNT);
  }
  const norm = Math.max(0, Math.min(0.9999, (clientX - roadLeft) / Math.max(1, roadWidth)));
  return Math.floor(norm * LANE_COUNT);
}
