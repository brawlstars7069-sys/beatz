import {
  PERFECT_WINDOW_MS,
  SCORE_COMBO_BONUS,
  SCORE_COMBO_TAP,
  SCORE_GOOD,
  SCORE_HOLD_TICK,
  SCORE_PERFECT,
  TIMING_WINDOW_MS,
} from '../config/constants';
import type { Chart, ChartEvent, GameStats, JudgeFeedback } from '../types/game';

export type RuntimeState = 'pending' | 'active' | 'hit' | 'missed';

export interface RuntimeEvent {
  event: ChartEvent;
  state: RuntimeState;
  /** For multi tiles: lanes pressed inside the timing window. */
  hitLanes: Set<number>;
  /** Best/worst timing error in seconds for multi tiles. */
  multiMaxErr: number;
  /** For hold tiles: timestamp when player began holding. */
  holdStartedAt: number;
  /** For hold tiles: accumulated tick count awarded. */
  holdTicks: number;
  /** For hold tiles: ratio [0..1] achieved when resolved. */
  holdRatio: number;
  /** For combo tiles: number of taps registered so far. */
  comboTaps: number;
  /** Visual pop/fade timer (seconds since resolved). */
  resolvedAt: number;
  /** Last hit pulse for combo tap animation. */
  lastTapAt: number;
}

const WINDOW_SEC = TIMING_WINDOW_MS / 1000;
const PERFECT_SEC = PERFECT_WINDOW_MS / 1000;

/**
 * Evaluates player timing against all 4 tile types: single, hold, multi, and combo.
 * Uses TIMING_WINDOW_MS (±80 ms) and tracks partial completion for hold/combo accuracy.
 */
export class HitJudge {
  public readonly runtimeEvents: RuntimeEvent[];
  public readonly stats: GameStats;
  private feedbacks: JudgeFeedback[] = [];
  /** Sum of weights of events resolved so far (drives live accuracy accurately!). */
  private resolvedWeight = 0;

  constructor(chart: Chart) {
    this.runtimeEvents = chart.events.map((event) => ({
      event,
      state: 'pending',
      hitLanes: new Set<number>(),
      multiMaxErr: 0,
      holdStartedAt: -1,
      holdTicks: 0,
      holdRatio: 0,
      comboTaps: 0,
      resolvedAt: -1,
      lastTapAt: -1,
    }));

    const totalWeight = chart.events.reduce((acc, ev) => {
      if (ev.type === 'multi') return acc + ev.lanes.length;
      if (ev.type === 'hold' || ev.type === 'combo') return acc + 1.5;
      return acc + 1;
    }, 0);

    this.stats = {
      score: 0,
      combo: 0,
      maxCombo: 0,
      perfect: 0,
      good: 0,
      miss: 0,
      totalWeight,
      achievedWeight: 0,
      accuracy: 100,
      difficulty: chart.difficulty,
      chartMode: chart.chartMode,
      vocalBackend: chart.vocalBackend,
      bpm: chart.bpm,
      trackTitle: chart.title,
    };
  }

  public drainFeedback(): JudgeFeedback[] {
    if (this.feedbacks.length === 0) return [];
    const copy = this.feedbacks;
    this.feedbacks = [];
    return copy;
  }

  private comboMultiplier(): number {
    return 1 + Math.min(2.0, Math.floor(this.stats.combo / 10) * 0.25);
  }

  private addCombo(delta = 1): void {
    this.stats.combo += delta;
    if (this.stats.combo > this.stats.maxCombo) {
      this.stats.maxCombo = this.stats.combo;
    }
  }

  private recalcAccuracy(): void {
    if (this.resolvedWeight <= 0) {
      this.stats.accuracy = 100;
      return;
    }
    const raw = (this.stats.achievedWeight / this.resolvedWeight) * 100;
    this.stats.accuracy = Math.round(Math.min(100, Math.max(0, raw)) * 10) / 10;
  }

  private resolveWeight(weight: number, achieved: number): void {
    this.resolvedWeight += weight;
    this.stats.achievedWeight += achieved;
    this.recalcAccuracy();
  }

  private pushFeedback(fb: JudgeFeedback): void {
    this.feedbacks.push(fb);
  }

  public onLaneDown(lane: number, time: number): void {
    // 1. Prioritize an already-active COMBO tile on this lane
    for (const re of this.runtimeEvents) {
      if (re.state !== 'active' || re.event.type !== 'combo') continue;
      if (re.event.lanes[0] !== lane) continue;
      if (time > re.event.time + re.event.duration + WINDOW_SEC) continue;

      re.comboTaps++;
      re.lastTapAt = time;
      const pts = Math.round(SCORE_COMBO_TAP * this.comboMultiplier());
      this.stats.score += pts;

      if (re.comboTaps >= re.event.taps) {
        re.state = 'hit';
        re.resolvedAt = time;
        const bonus = Math.round(SCORE_COMBO_BONUS * this.comboMultiplier());
        this.stats.score += bonus;
        this.stats.perfect++;
        this.addCombo(1);
        this.resolveWeight(1.5, 1.5);
        this.pushFeedback({
          kind: 'combo',
          lanes: [lane],
          text: 'COMBO CLEAR!',
          pointsDelta: pts + bonus,
          time,
          intensity: 1.0,
        });
      } else {
        this.pushFeedback({
          kind: 'combo',
          lanes: [lane],
          text: `${re.event.taps - re.comboTaps}!`,
          pointsDelta: pts,
          time,
          intensity: 0.55,
        });
      }
      return;
    }

    // 2. Find chronologically EARLIEST pending tile on this lane within ±TIMING_WINDOW_MS
    // (Prevents skipping an earlier tile during rapid hard / true muzic streams!)
    let best: RuntimeEvent | null = null;
    let bestAbsErr = Infinity;

    for (const re of this.runtimeEvents) {
      if (re.state !== 'pending') continue;
      const ev = re.event;
      if (!ev.lanes.includes(lane)) continue;
      if (re.hitLanes.has(lane)) continue;

      // Combo tiles can also accept first tap anywhere inside their active window
      if (ev.type === 'combo') {
        if (time >= ev.time - WINDOW_SEC && time <= ev.time + ev.duration + WINDOW_SEC) {
          if (!best || ev.time < best.event.time) {
            bestAbsErr = Math.abs(time - ev.time);
            best = re;
          }
        }
        continue;
      }

      const absErr = Math.abs(time - ev.time);
      if (absErr <= WINDOW_SEC) {
        if (!best || ev.time < best.event.time - 1e-4) {
          bestAbsErr = absErr;
          best = re;
        }
      }
    }

    if (!best) return;

    const ev = best.event;
    if (ev.type === 'single') {
      const isPerfect = bestAbsErr <= PERFECT_SEC;
      best.state = 'hit';
      best.resolvedAt = time;
      const pts = Math.round((isPerfect ? SCORE_PERFECT : SCORE_GOOD) * this.comboMultiplier());
      this.stats.score += pts;
      this.addCombo(1);
      if (isPerfect) {
        this.stats.perfect++;
        this.resolveWeight(1.0, 1.0);
      } else {
        this.stats.good++;
        this.resolveWeight(1.0, 0.65);
      }
      this.pushFeedback({
        kind: isPerfect ? 'perfect' : 'good',
        lanes: [lane],
        text: isPerfect ? 'PERFECT!' : 'GOOD',
        pointsDelta: pts,
        time,
        intensity: isPerfect ? 0.85 : 0.55,
      });
      return;
    }

    if (ev.type === 'multi') {
      best.hitLanes.add(lane);
      best.multiMaxErr = Math.max(best.multiMaxErr, bestAbsErr);

      if (best.hitLanes.size >= ev.lanes.length) {
        const isPerfect = best.multiMaxErr <= PERFECT_SEC;
        best.state = 'hit';
        best.resolvedAt = time;
        const count = ev.lanes.length;
        const pts = Math.round(
          (isPerfect ? SCORE_PERFECT : SCORE_GOOD) * count * this.comboMultiplier(),
        );
        this.stats.score += pts;
        this.addCombo(1);
        if (isPerfect) {
          this.stats.perfect++;
          this.resolveWeight(count, count);
        } else {
          this.stats.good++;
          this.resolveWeight(count, count * 0.65);
        }
        this.pushFeedback({
          kind: isPerfect ? 'perfect' : 'good',
          lanes: [...ev.lanes],
          text: `${isPerfect ? 'PERFECT' : 'GOOD'} ×${count}!`,
          pointsDelta: pts,
          time,
          intensity: 0.95,
        });
      } else {
        // Immediate tactile feedback for partial chord press
        this.pushFeedback({
          kind: 'good',
          lanes: [lane],
          text: `${best.hitLanes.size}/${ev.lanes.length}`,
          pointsDelta: 0,
          time,
          intensity: 0.4,
        });
      }
      return;
    }

    if (ev.type === 'hold') {
      best.state = 'active';
      best.holdStartedAt = time;
      best.holdRatio = 0.05;
      const isPerfect = bestAbsErr <= PERFECT_SEC;
      const pts = Math.round((isPerfect ? SCORE_GOOD : SCORE_GOOD * 0.7) * this.comboMultiplier());
      this.stats.score += pts;
      this.pushFeedback({
        kind: 'hold',
        lanes: [lane],
        text: 'HOLD!',
        pointsDelta: pts,
        time,
        intensity: 0.6,
      });
      return;
    }

    if (ev.type === 'combo') {
      best.state = 'active';
      best.comboTaps = 1;
      best.lastTapAt = time;
      const pts = Math.round(SCORE_COMBO_TAP * this.comboMultiplier());
      this.stats.score += pts;
      if (best.comboTaps >= ev.taps) {
        best.state = 'hit';
        best.resolvedAt = time;
        const bonus = Math.round(SCORE_COMBO_BONUS * this.comboMultiplier());
        this.stats.score += bonus;
        this.stats.perfect++;
        this.addCombo(1);
        this.resolveWeight(1.5, 1.5);
        this.pushFeedback({
          kind: 'combo',
          lanes: [lane],
          text: 'COMBO CLEAR!',
          pointsDelta: pts + bonus,
          time,
          intensity: 1.0,
        });
      } else {
        this.pushFeedback({
          kind: 'combo',
          lanes: [lane],
          text: `${ev.taps - best.comboTaps}!`,
          pointsDelta: pts,
          time,
          intensity: 0.55,
        });
      }
    }
  }

  public onLaneUp(lane: number, time: number): void {
    // Check active HOLD tiles on this lane
    for (const re of this.runtimeEvents) {
      if (re.state !== 'active' || re.event.type !== 'hold') continue;
      if (re.event.lanes[0] !== lane) continue;

      const endTime = re.event.time + re.event.duration;
      const heldDuration = Math.max(0, time - re.event.time);
      const ratio = Math.min(1, heldDuration / Math.max(0.05, re.event.duration));
      re.holdRatio = ratio;

      if (time >= endTime - WINDOW_SEC) {
        // Successfully held to completion!
        re.state = 'hit';
        re.resolvedAt = time;
        const pts = Math.round(SCORE_PERFECT * this.comboMultiplier());
        this.stats.score += pts;
        this.stats.perfect++;
        this.addCombo(1);
        this.resolveWeight(1.5, 1.5);
        this.pushFeedback({
          kind: 'perfect',
          lanes: [lane],
          text: 'HOLD CLEAR!',
          pointsDelta: pts,
          time,
          intensity: 0.85,
        });
      } else {
        // Early release = MISS (resets combo), while preserving partial completion in accuracy
        re.state = 'missed';
        re.resolvedAt = time;
        this.stats.miss++;
        this.stats.combo = 0;
        this.resolveWeight(1.5, 1.5 * ratio * 0.5);
        this.pushFeedback({
          kind: 'miss',
          lanes: [lane],
          text: ratio > 0.35 ? `EARLY ${Math.round(ratio * 100)}%` : 'MISS',
          pointsDelta: 0,
          time,
          intensity: 0.8,
          isPartial: ratio > 0.1,
        });
      }
    }
  }

  public update(time: number): void {
    for (const re of this.runtimeEvents) {
      const ev = re.event;

      if (re.state === 'pending') {
        if (ev.type === 'combo') {
          if (time > ev.time + ev.duration + WINDOW_SEC) {
            re.state = 'missed';
            re.resolvedAt = time;
            this.stats.miss++;
            this.stats.combo = 0;
            this.resolveWeight(1.5, 0);
            this.pushFeedback({
              kind: 'miss',
              lanes: [ev.lanes[0]],
              text: 'MISS',
              pointsDelta: 0,
              time,
              intensity: 0.9,
            });
          }
        } else if (time > ev.time + WINDOW_SEC) {
          re.state = 'missed';
          re.resolvedAt = time;
          // If a multi chord had partial hits, credit partial accuracy weight
          const evWeight = ev.type === 'multi' ? ev.lanes.length : ev.type === 'hold' ? 1.5 : 1.0;
          const partial = ev.type === 'multi' && re.hitLanes.size > 0 ? re.hitLanes.size * 0.25 : 0;
          this.stats.miss++;
          this.stats.combo = 0;
          this.resolveWeight(evWeight, partial);
          this.pushFeedback({
            kind: 'miss',
            lanes: [...ev.lanes],
            text: 'MISS',
            pointsDelta: 0,
            time,
            intensity: 0.85,
          });
        }
        continue;
      }

      if (re.state === 'active') {
        if (ev.type === 'hold') {
          const endTime = ev.time + ev.duration;
          const progress = Math.min(1, Math.max(0, (time - ev.time) / Math.max(0.05, ev.duration)));
          re.holdRatio = progress;

          const expectedTicks = Math.floor((Math.min(time, endTime) - ev.time) / 0.14);
          if (expectedTicks > re.holdTicks) {
            const gained = expectedTicks - re.holdTicks;
            re.holdTicks = expectedTicks;
            this.stats.score += Math.round(gained * SCORE_HOLD_TICK * this.comboMultiplier());
          }

          if (time >= endTime) {
            re.state = 'hit';
            re.holdRatio = 1;
            re.resolvedAt = time;
            const pts = Math.round(SCORE_PERFECT * this.comboMultiplier());
            this.stats.score += pts;
            this.stats.perfect++;
            this.addCombo(1);
            this.resolveWeight(1.5, 1.5);
            this.pushFeedback({
              kind: 'perfect',
              lanes: [ev.lanes[0]],
              text: 'HOLD CLEAR!',
              pointsDelta: pts,
              time,
              intensity: 0.88,
            });
          }
        } else if (ev.type === 'combo') {
          if (time > ev.time + ev.duration + WINDOW_SEC) {
            const ratio = Math.min(1, re.comboTaps / Math.max(1, ev.taps));
            re.state = 'missed';
            re.resolvedAt = time;
            this.stats.miss++;
            this.stats.combo = 0;
            this.resolveWeight(1.5, 1.5 * ratio * 0.6);
            this.pushFeedback({
              kind: 'miss',
              lanes: [ev.lanes[0]],
              text: `${re.comboTaps}/${ev.taps}`,
              pointsDelta: 0,
              time,
              intensity: 0.85,
              isPartial: re.comboTaps > 0,
            });
          }
        }
      }
    }
  }
}
