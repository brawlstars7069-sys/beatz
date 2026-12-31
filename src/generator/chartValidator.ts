import { GRACE_PERIOD_SEC, HOLD_SAFETY_GAP_SEC, LANE_COUNT } from '../config/constants';
import type { Chart, ChartEvent, Difficulty } from '../types/game';

const SAME_TIME_EPSILON = 0.015;
const TRACK_END_MARGIN_SEC = 0.1;

function sortEvents(events: ChartEvent[]): ChartEvent[] {
  return [...events].sort((a, b) => {
    if (Math.abs(a.time - b.time) > 1e-4) return a.time - b.time;
    const la = a.lanes[0] ?? 0;
    const lb = b.lanes[0] ?? 0;
    return la - lb;
  });
}

function normalizeLanes(lanes: number[]): number[] {
  const unique = new Set<number>();
  for (const lane of lanes) {
    if (Number.isFinite(lane)) {
      const clamped = Math.round(lane);
      if (clamped >= 0 && clamped < LANE_COUNT) {
        unique.add(clamped);
      }
    }
  }
  return Array.from(unique).sort((a, b) => a - b);
}

/**
 * Sanitizes a raw list of chart events so all musical, physical, and difficulty
 * invariants are guaranteed before gameplay or unit-test inspection.
 */
export function sanitizeChartEvents(
  rawEvents: ChartEvent[],
  duration: number,
  difficulty: Difficulty,
): ChartEvent[] {
  const maxAllowedEnd = Math.max(GRACE_PERIOD_SEC, duration - TRACK_END_MARGIN_SEC);
  const candidates: ChartEvent[] = [];

  for (const ev of rawEvents) {
    if (!Number.isFinite(ev.time) || ev.time < GRACE_PERIOD_SEC) continue;
    if (ev.time >= maxAllowedEnd) continue;

    const lanes = normalizeLanes(ev.lanes);
    if (lanes.length === 0) continue;

    let type = ev.type;
    let durationSec = Math.max(0, Number.isFinite(ev.duration) ? ev.duration : 0);
    let taps = Math.max(0, Math.round(Number.isFinite(ev.taps) ? ev.taps : 0));

    // Easy difficulty restrictions: only single & short hold
    if (difficulty === 'easy') {
      if (type === 'combo') {
        type = 'single';
        durationSec = 0;
        taps = 0;
      } else if (type === 'multi') {
        type = 'single';
        lanes.splice(1);
        durationSec = 0;
        taps = 0;
      }
    }

    if (type === 'single') {
      candidates.push({
        id: 0,
        time: ev.time,
        lanes: [lanes[0]],
        type: 'single',
        duration: 0,
        taps: 0,
      });
    } else if (type === 'multi') {
      if (lanes.length < 2) {
        candidates.push({
          id: 0,
          time: ev.time,
          lanes: [lanes[0]],
          type: 'single',
          duration: 0,
          taps: 0,
        });
      } else {
        candidates.push({
          id: 0,
          time: ev.time,
          lanes: difficulty === 'normal' ? lanes.slice(0, 2) : lanes.slice(0, LANE_COUNT),
          type: 'multi',
          duration: 0,
          taps: 0,
        });
      }
    } else if (type === 'hold') {
      const clampedDur = Math.min(durationSec, maxAllowedEnd - ev.time);
      if (clampedDur < 0.25) {
        candidates.push({
          id: 0,
          time: ev.time,
          lanes: [lanes[0]],
          type: 'single',
          duration: 0,
          taps: 0,
        });
      } else {
        candidates.push({
          id: 0,
          time: ev.time,
          lanes: [lanes[0]],
          type: 'hold',
          duration: clampedDur,
          taps: 0,
        });
      }
    } else if (type === 'combo') {
      const clampedDur = Math.min(durationSec, maxAllowedEnd - ev.time);
      if (clampedDur < 0.5) {
        candidates.push({
          id: 0,
          time: ev.time,
          lanes: [lanes[0]],
          type: 'single',
          duration: 0,
          taps: 0,
        });
      } else {
        const maxCps = difficulty === 'true_muzic' ? 12.5 : 8.5;
        const maxPlayableTaps = Math.max(2, Math.floor(clampedDur * maxCps));
        const safeTaps = Math.max(2, Math.min(maxPlayableTaps, taps || 3));
        candidates.push({
          id: 0,
          time: ev.time,
          lanes: [lanes[0]],
          type: 'combo',
          duration: clampedDur,
          taps: safeTaps,
        });
      }
    }
  }

  const sorted = sortEvents(candidates);
  const result: ChartEvent[] = [];

  // Track occupied windows per lane for hold/combo overlap checks
  const laneBusyUntil: [number, number, number, number] = [0, 0, 0, 0];
  let anyBusyUntil = 0;

  // Group events falling on the same timestamp
  let i = 0;
  while (i < sorted.length) {
    const groupStart = sorted[i].time;
    const group: ChartEvent[] = [];
    while (i < sorted.length && Math.abs(sorted[i].time - groupStart) < SAME_TIME_EPSILON) {
      group.push(sorted[i]);
      i++;
    }

    // If easy mode and a hold is currently active on any lane, skip simultaneous notes
    if (difficulty === 'easy' && groupStart < anyBusyUntil) {
      continue;
    }

    // Prioritize higher-impact tile types if conflicts exist on the same beat
    const priority = (e: ChartEvent) =>
      e.type === 'combo' ? 4 : e.type === 'multi' ? 3 : e.type === 'hold' ? 2 : 1;
    group.sort((a, b) => priority(b) - priority(a) || a.lanes[0] - b.lanes[0]);

    const acceptedAtTime: ChartEvent[] = [];
    const occupiedLanesAtTime = new Set<number>();

    // Track if a combo or multi already claimed this timestamp
    let hasLongOrChordAtTime = false;

    for (const ev of group) {
      if (ev.type === 'combo') {
        if (hasLongOrChordAtTime || groupStart < anyBusyUntil) continue;
        const lane = ev.lanes[0];
        if (groupStart < laneBusyUntil[lane]) continue;

        acceptedAtTime.push(ev);
        occupiedLanesAtTime.add(lane);
        hasLongOrChordAtTime = true;
        const endBusy = ev.time + ev.duration + HOLD_SAFETY_GAP_SEC;
        laneBusyUntil[lane] = Math.max(laneBusyUntil[lane], endBusy);
        anyBusyUntil = Math.max(anyBusyUntil, endBusy);
        continue;
      }

      if (ev.type === 'multi') {
        if (hasLongOrChordAtTime || groupStart < anyBusyUntil) continue;
        const freeLanes = ev.lanes.filter(
          (l) => !occupiedLanesAtTime.has(l) && groupStart >= laneBusyUntil[l],
        );
        if (freeLanes.length < 2) {
          if (freeLanes.length === 1) {
            acceptedAtTime.push({
              ...ev,
              type: 'single',
              lanes: [freeLanes[0]],
            });
            occupiedLanesAtTime.add(freeLanes[0]);
          }
          continue;
        }
        acceptedAtTime.push({ ...ev, lanes: freeLanes });
        for (const l of freeLanes) occupiedLanesAtTime.add(l);
        hasLongOrChordAtTime = true;
        continue;
      }

      if (ev.type === 'hold') {
        const lane = ev.lanes[0];
        if (occupiedLanesAtTime.has(lane) || groupStart < laneBusyUntil[lane]) continue;
        if (difficulty === 'easy' && acceptedAtTime.length > 0) continue;
        // Avoid overlapping a combo with a simultaneous hold
        if (acceptedAtTime.some((a) => a.type === 'combo' || a.type === 'multi')) continue;

        // Avoid placing two overlapping holds on different lanes simultaneously
        if (groupStart < anyBusyUntil) continue;

        acceptedAtTime.push(ev);
        occupiedLanesAtTime.add(lane);
        const endBusy = ev.time + ev.duration + HOLD_SAFETY_GAP_SEC;
        laneBusyUntil[lane] = Math.max(laneBusyUntil[lane], endBusy);
        anyBusyUntil = Math.max(anyBusyUntil, endBusy);
        continue;
      }

      // Single event
      if (hasLongOrChordAtTime) continue;
      if (difficulty === 'easy' && acceptedAtTime.length > 0) continue;

      let chosenLane = ev.lanes[0];
      if (occupiedLanesAtTime.has(chosenLane) || groupStart < laneBusyUntil[chosenLane]) {
        continue;
      }

      // Enforce rule: single tiles at the same timestamp cannot occupy adjacent lanes!
      const singleLanes = acceptedAtTime
        .filter((a) => a.type === 'single')
        .map((a) => a.lanes[0]);

      const violatesAdjacent = singleLanes.some((l) => Math.abs(l - chosenLane) < 2);
      if (violatesAdjacent) {
        // Attempt to relocate to a valid non-adjacent lane (e.g. 0<->2, 0<->3, 1<->3)
        let relocated = -1;
        for (let cand = 0; cand < LANE_COUNT; cand++) {
          if (occupiedLanesAtTime.has(cand) || groupStart < laneBusyUntil[cand]) continue;
          if (singleLanes.every((l) => Math.abs(l - cand) >= 2)) {
            relocated = cand;
            break;
          }
        }
        if (relocated === -1) continue;
        chosenLane = relocated;
      }

      acceptedAtTime.push({ ...ev, lanes: [chosenLane] });
      occupiedLanesAtTime.add(chosenLane);
    }

    // Re-sort accepted events at this timestamp by lane ascending
    acceptedAtTime.sort((a, b) => a.lanes[0] - b.lanes[0]);
    for (const ev of acceptedAtTime) {
      result.push({
        ...ev,
        id: result.length + 1,
        time: Math.round(ev.time * 1000) / 1000,
        duration: Math.round(ev.duration * 1000) / 1000,
      });
    }
  }

  return sortEvents(result).map((e, idx) => ({ ...e, id: idx + 1 }));
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

/**
 * Verifies every invariant of a finalized Chart. Used by tests and runtime sanity checks.
 */
export function validateChart(chart: Chart): ValidationResult {
  const errors: string[] = [];
  const events = chart.events;
  const maxEnd = Math.max(GRACE_PERIOD_SEC, chart.duration);

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];

    if (ev.time < GRACE_PERIOD_SEC - 1e-6) {
      errors.push(`Event #${ev.id} starts before 3s grace period (${ev.time.toFixed(3)}s)`);
    }

    if (ev.time + ev.duration > maxEnd + 1e-6) {
      errors.push(`Event #${ev.id} exceeds track duration (${(ev.time + ev.duration).toFixed(3)}s > ${maxEnd.toFixed(3)}s)`);
    }

    if (i > 0) {
      const prev = events[i - 1];
      if (ev.time + 1e-6 < prev.time) {
        errors.push(`Events not sorted at index ${i}: ${prev.time} > ${ev.time}`);
      }
    }

    const seen = new Set<number>();
    for (const l of ev.lanes) {
      if (!Number.isInteger(l) || l < 0 || l >= LANE_COUNT) {
        errors.push(`Event #${ev.id} has invalid lane ${l}`);
      }
      if (seen.has(l)) {
        errors.push(`Event #${ev.id} has duplicate lane ${l}`);
      }
      seen.add(l);
    }

    if (ev.type === 'multi' && ev.lanes.length < 2) {
      errors.push(`Multi event #${ev.id} has fewer than 2 lanes`);
    }
    if (ev.type !== 'multi' && ev.lanes.length !== 1) {
      errors.push(`Event #${ev.id} (${ev.type}) must have exactly 1 lane`);
    }

    if (chart.difficulty === 'easy' && (ev.type === 'multi' || ev.type === 'combo')) {
      errors.push(`Easy chart contains disallowed tile type ${ev.type} (#${ev.id})`);
    }
  }

  // Check overlapping hold/combo events
  const longs = events.filter((e) => e.type === 'hold' || e.type === 'combo');
  for (let i = 1; i < longs.length; i++) {
    const prev = longs[i - 1];
    const cur = longs[i];
    if (cur.time < prev.time + prev.duration + HOLD_SAFETY_GAP_SEC - 0.01) {
      errors.push(`Hold/combo overlap between #${prev.id} and #${cur.id}`);
    }
  }

  // Check adjacent single tiles on the same timestamp
  for (let i = 0; i < events.length; i++) {
    const a = events[i];
    if (a.type !== 'single') continue;
    for (let j = i + 1; j < events.length; j++) {
      const b = events[j];
      if (Math.abs(b.time - a.time) >= SAME_TIME_EPSILON) break;
      if (b.type !== 'single') continue;
      if (Math.abs(a.lanes[0] - b.lanes[0]) < 2) {
        errors.push(`Adjacent single tiles at ${a.time.toFixed(3)}s on lanes ${a.lanes[0]} and ${b.lanes[0]}`);
      }
    }
  }

  return { valid: errors.length === 0, errors };
}
