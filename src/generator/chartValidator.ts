import { GRACE_PERIOD_SEC, HOLD_SAFETY_GAP_SEC, LANE_COUNT } from '../config/constants';
import type { Chart, ChartEvent, Difficulty } from '../types/game';

const SAME_TIME_EPSILON = 0.015;
const DOUBLE_HOLD_DUR_EPSILON = 0.06;
const HANDOFF_EPSILON = 0.025;
const TRACK_END_MARGIN_SEC = 0.1;

function handOf(lane: number): 'L' | 'R' {
  return lane < 2 ? 'L' : 'R';
}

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

interface ActiveLong {
  type: 'hold' | 'combo';
  lane: number;
  start: number;
  end: number; // time + duration
  busyUntil: number; // same-lane safety end
}

/**
 * Sanitizes a raw list of chart events so all musical, physical, and difficulty
 * invariants are guaranteed before gameplay or unit-test inspection.
 *
 * Supports all 3 playable hold patterns on non-Easy difficulties:
 * 1. Hold on one hand + single taps strictly on the opposite hand.
 * 2. Synchronized Double Hold (exactly 2 holds, 1 L + 1 R, matching start & duration).
 * 3. Alternating Hold Chains (release-to-press handoff across different lanes).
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
        const maxCps = difficulty === 'beatz_plus' ? 9.5 : 8.5;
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

  const activeLongs: ActiveLong[] = [];

  const pruneLongs = (now: number) => {
    for (let k = activeLongs.length - 1; k >= 0; k--) {
      if (now >= activeLongs[k].busyUntil) {
        activeLongs.splice(k, 1);
      }
    }
  };

  let i = 0;
  while (i < sorted.length) {
    const groupStart = sorted[i].time;
    const group: ChartEvent[] = [];
    while (i < sorted.length && Math.abs(sorted[i].time - groupStart) < SAME_TIME_EPSILON) {
      group.push(sorted[i]);
      i++;
    }

    pruneLongs(groupStart);

    // Determine currently overlapping holds/combos at groupStart
    const comboActive = activeLongs.some((a) => a.type === 'combo' && groupStart < a.end + HOLD_SAFETY_GAP_SEC);
    if (comboActive) continue;

    const overlappingHolds = activeLongs.filter(
      (a) => a.type === 'hold' && groupStart < a.end - HANDOFF_EPSILON,
    );
    const sameLaneBusy = new Set<number>(
      activeLongs.filter((a) => groupStart < a.busyUntil).map((a) => a.lane),
    );
    const easyBusy =
      difficulty === 'easy' &&
      activeLongs.some((a) => groupStart < a.end + (a.type === 'hold' ? 0.08 : HOLD_SAFETY_GAP_SEC));

    // Double Hold currently occupying both hands -> no new notes permitted
    if (overlappingHolds.length >= 2) continue;
    if (easyBusy) continue;

    // Prioritize combo > multi > hold > single inside the same timestamp group
    const priority = (e: ChartEvent) =>
      e.type === 'combo' ? 4 : e.type === 'multi' ? 3 : e.type === 'hold' ? 2 : 1;
    group.sort((a, b) => priority(b) - priority(a) || a.lanes[0] - b.lanes[0]);

    const acceptedAtTime: ChartEvent[] = [];
    const occupiedLanesAtTime = new Set<number>();
    const acceptedHoldsAtTime: ChartEvent[] = [];
    let hasComboOrMulti = false;

    for (const ev of group) {
      if (ev.type === 'combo') {
        if (hasComboOrMulti || acceptedAtTime.length > 0 || overlappingHolds.length > 0) continue;
        const lane = ev.lanes[0];
        if (sameLaneBusy.has(lane)) continue;
        acceptedAtTime.push(ev);
        occupiedLanesAtTime.add(lane);
        hasComboOrMulti = true;
        activeLongs.push({
          type: 'combo',
          lane,
          start: ev.time,
          end: ev.time + ev.duration,
          busyUntil: ev.time + ev.duration + HOLD_SAFETY_GAP_SEC,
        });
        continue;
      }

      if (ev.type === 'multi') {
        // Multi chords never overlap an active hold
        if (hasComboOrMulti || acceptedAtTime.length > 0 || overlappingHolds.length > 0) continue;
        const freeLanes = ev.lanes.filter(
          (l) => !occupiedLanesAtTime.has(l) && !sameLaneBusy.has(l),
        );
        if (freeLanes.length < 2) {
          if (freeLanes.length === 1) {
            acceptedAtTime.push({ ...ev, type: 'single', lanes: [freeLanes[0]] });
            occupiedLanesAtTime.add(freeLanes[0]);
          }
          continue;
        }
        acceptedAtTime.push({ ...ev, lanes: freeLanes });
        for (const l of freeLanes) occupiedLanesAtTime.add(l);
        hasComboOrMulti = true;
        continue;
      }

      if (ev.type === 'hold') {
        const lane = ev.lanes[0];
        if (hasComboOrMulti || occupiedLanesAtTime.has(lane) || sameLaneBusy.has(lane)) continue;
        // Staggered overlapping holds forbidden
        if (overlappingHolds.length > 0) continue;
        // Cannot mix a hold with a single at the same timestamp
        if (acceptedAtTime.some((a) => a.type === 'single')) continue;

        if (acceptedHoldsAtTime.length === 0) {
          acceptedHoldsAtTime.push(ev);
          acceptedAtTime.push(ev);
          occupiedLanesAtTime.add(lane);
          activeLongs.push({
            type: 'hold',
            lane,
            start: ev.time,
            end: ev.time + ev.duration,
            busyUntil: ev.time + ev.duration + HOLD_SAFETY_GAP_SEC,
          });
        } else if (
          difficulty !== 'easy' &&
          acceptedHoldsAtTime.length === 1
        ) {
          // Pattern 2: Synchronized Double Hold (1 L + 1 R, matching duration)
          const first = acceptedHoldsAtTime[0];
          const diffHand = handOf(lane) !== handOf(first.lanes[0]);
          const durMatch = Math.abs(ev.duration - first.duration) < DOUBLE_HOLD_DUR_EPSILON;
          if (diffHand && durMatch) {
            const alignedEv: ChartEvent = { ...ev, duration: first.duration };
            acceptedHoldsAtTime.push(alignedEv);
            acceptedAtTime.push(alignedEv);
            occupiedLanesAtTime.add(lane);
            activeLongs.push({
              type: 'hold',
              lane,
              start: alignedEv.time,
              end: alignedEv.time + alignedEv.duration,
              busyUntil: alignedEv.time + alignedEv.duration + HOLD_SAFETY_GAP_SEC,
            });
          }
        }
        continue;
      }

      // Single event
      if (hasComboOrMulti || acceptedHoldsAtTime.length > 0) continue;
      if (difficulty === 'easy' && acceptedAtTime.length > 0) continue;

      let chosenLane = ev.lanes[0];

      // Pattern 1: if 1 hold is active, single tap MUST be on the opposite hand!
      const holdHandLocked: 'L' | 'R' | null =
        overlappingHolds.length === 1 ? handOf(overlappingHolds[0].lane) : null;
      const isAllowedLane = (l: number): boolean => {
        if (occupiedLanesAtTime.has(l) || sameLaneBusy.has(l)) return false;
        if (holdHandLocked && handOf(l) === holdHandLocked) return false;
        return true;
      };

      if (!isAllowedLane(chosenLane)) {
        // Relocate to opposite hand if hold is active
        if (holdHandLocked) {
          const opp = holdHandLocked === 'L' ? [2, 3] : [0, 1];
          const alt = opp.find((l) => isAllowedLane(l));
          if (alt === undefined) continue;
          chosenLane = alt;
        } else {
          continue;
        }
      }

      // Enforce rule: single tiles at the same timestamp cannot occupy adjacent lanes!
      const singleLanes = acceptedAtTime
        .filter((a) => a.type === 'single')
        .map((a) => a.lanes[0]);
      if (singleLanes.some((l) => Math.abs(l - chosenLane) < 2)) {
        let relocated = -1;
        for (let cand = 0; cand < LANE_COUNT; cand++) {
          if (!isAllowedLane(cand)) continue;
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
 * Verifies every invariant of a finalized Chart including all 3 valid hold patterns.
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
      errors.push(
        `Event #${ev.id} exceeds track duration (${(ev.time + ev.duration).toFixed(3)}s > ${maxEnd.toFixed(3)}s)`,
      );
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

  // Group hold/combo events to validate Double Hold, Alternating Chain, and same-lane safety
  const longs = events.filter((e) => e.type === 'hold' || e.type === 'combo');

  // Track active holds to detect Double Holds and forbid staggered/3+ holds
  const holdEvents = longs.filter((e) => e.type === 'hold');
  for (let i = 0; i < holdEvents.length; i++) {
    const a = holdEvents[i];
    let simultaneousCount = 1;
    for (let j = 0; j < holdEvents.length; j++) {
      if (i === j) continue;
      const b = holdEvents[j];
      const sameStart = Math.abs(b.time - a.time) < SAME_TIME_EPSILON;
      if (sameStart) {
        simultaneousCount++;
        if (b.lanes[0] === a.lanes[0]) {
          errors.push(`Duplicate simultaneous hold on lane ${a.lanes[0]} (#${a.id} & #${b.id})`);
        } else if (handOf(b.lanes[0]) === handOf(a.lanes[0])) {
          errors.push(`Double hold must use opposite hands (#${a.id} & #${b.id})`);
        } else if (Math.abs(b.duration - a.duration) >= DOUBLE_HOLD_DUR_EPSILON) {
          errors.push(`Double hold duration mismatch (#${a.id} & #${b.id})`);
        }
        continue;
      }
      // Check staggered overlap (only flagged for b starting after a)
      if (b.time > a.time) {
        if (b.lanes[0] === a.lanes[0]) {
          if (b.time < a.time + a.duration + HOLD_SAFETY_GAP_SEC - 0.01) {
            errors.push(`Same-lane hold overlap between #${a.id} and #${b.id}`);
          }
        } else {
          // Cross-lane staggered overlap (allow crisp alternating handoff within HANDOFF_EPSILON)
          if (b.time < a.time + a.duration - HANDOFF_EPSILON - 0.005) {
            errors.push(`Staggered hold overlap between #${a.id} and #${b.id}`);
          }
        }
      }
    }
    if (simultaneousCount > 2) {
      errors.push(`More than 2 simultaneous holds at ${a.time.toFixed(3)}s (#${a.id})`);
    }
    if (chart.difficulty === 'easy' && simultaneousCount > 1) {
      errors.push(`Easy chart cannot contain double hold (#${a.id})`);
    }
  }

  // Combo events must never overlap any other hold/combo/single/multi
  for (const c of longs.filter((e) => e.type === 'combo')) {
    const cEnd = c.time + c.duration;
    for (const ev of events) {
      if (ev.id === c.id) continue;
      if (ev.time >= c.time - 0.005 && ev.time < cEnd + HOLD_SAFETY_GAP_SEC - 0.01) {
        errors.push(`Combo #${c.id} overlaps event #${ev.id}`);
      }
    }
  }

  // Verify notes during active holds obey Pattern 1 (opposite hand single only; none during double hold)
  for (const ev of events) {
    if (ev.type === 'hold' || ev.type === 'combo') continue;
    const activeHolds = holdEvents.filter(
      (h) => ev.time >= h.time - 0.005 && ev.time < h.time + h.duration - HANDOFF_EPSILON - 0.005,
    );
    if (activeHolds.length >= 2) {
      errors.push(`Event #${ev.id} occurs during a double hold`);
    } else if (activeHolds.length === 1) {
      const h = activeHolds[0];
      if (ev.type !== 'single') {
        errors.push(`Non-single event #${ev.id} (${ev.type}) overlaps active hold #${h.id}`);
      } else if (handOf(ev.lanes[0]) === handOf(h.lanes[0])) {
        errors.push(`Same-hand single #${ev.id} overlaps active hold #${h.id}`);
      }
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
