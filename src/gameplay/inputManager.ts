import { LANE_COUNT } from '../config/constants';
import { getLaneFromClientX, type RoadGeometry } from './perspective';

export interface InputCallbacks {
  onLaneDown: (lane: number) => void;
  onLaneUp: (lane: number) => void;
  onEscape?: () => void;
}

/**
 * Unified keyboard (configurable keybinds, default C/V/N/M) and multi-touch pointer
 * input manager supporting chords (multi), hold, and rapid combo taps.
 */
export class InputManager {
  private keybinds: [string, string, string, string];
  private callbacks: InputCallbacks;
  private getGeometry: () => RoadGeometry;
  private targetEl: HTMLElement;

  private activeKeys = new Set<string>();
  private activePointers = new Map<number, number>(); // pointerId -> lane
  private laneRefCount = [0, 0, 0, 0];
  private enabled = false;

  constructor(
    targetEl: HTMLElement,
    keybinds: [string, string, string, string],
    getGeometry: () => RoadGeometry,
    callbacks: InputCallbacks,
  ) {
    this.targetEl = targetEl;
    this.keybinds = [...keybinds] as [string, string, string, string];
    this.getGeometry = getGeometry;
    this.callbacks = callbacks;
  }

  public setKeybinds(keybinds: [string, string, string, string]): void {
    this.keybinds = [...keybinds] as [string, string, string, string];
  }

  public setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    if (enabled) {
      window.addEventListener('keydown', this.handleKeyDown, { passive: false });
      window.addEventListener('keyup', this.handleKeyUp);
      window.addEventListener('blur', this.releaseAll);
      this.targetEl.addEventListener('pointerdown', this.handlePointerDown, { passive: false });
      window.addEventListener('pointerup', this.handlePointerUp);
      window.addEventListener('pointercancel', this.handlePointerUp);
    } else {
      window.removeEventListener('keydown', this.handleKeyDown);
      window.removeEventListener('keyup', this.handleKeyUp);
      window.removeEventListener('blur', this.releaseAll);
      this.targetEl.removeEventListener('pointerdown', this.handlePointerDown);
      window.removeEventListener('pointerup', this.handlePointerUp);
      window.removeEventListener('pointercancel', this.handlePointerUp);
      this.releaseAll();
    }
  }

  public isLaneHeld(lane: number): boolean {
    return this.laneRefCount[lane] > 0;
  }

  private pressLane(lane: number): void {
    if (lane < 0 || lane >= LANE_COUNT) return;
    this.laneRefCount[lane]++;
    this.callbacks.onLaneDown(lane);
  }

  private releaseLane(lane: number): void {
    if (lane < 0 || lane >= LANE_COUNT) return;
    if (this.laneRefCount[lane] > 0) {
      this.laneRefCount[lane]--;
      if (this.laneRefCount[lane] === 0) {
        this.callbacks.onLaneUp(lane);
      }
    }
  }

  private releaseAll = (): void => {
    this.activeKeys.clear();
    this.activePointers.clear();
    for (let l = 0; l < LANE_COUNT; l++) {
      if (this.laneRefCount[l] > 0) {
        this.laneRefCount[l] = 0;
        this.callbacks.onLaneUp(l);
      }
    }
  };

  private handleKeyDown = (e: KeyboardEvent): void => {
    if (!this.enabled) return;
    if (e.code === 'Escape') {
      e.preventDefault();
      this.callbacks.onEscape?.();
      return;
    }
    if (e.repeat) return;

    const lane = this.keybinds.indexOf(e.code);
    if (lane === -1) return;
    e.preventDefault();
    if (!this.activeKeys.has(e.code)) {
      this.activeKeys.add(e.code);
      this.pressLane(lane);
    }
  };

  private handleKeyUp = (e: KeyboardEvent): void => {
    if (!this.activeKeys.has(e.code)) return;
    this.activeKeys.delete(e.code);
    const lane = this.keybinds.indexOf(e.code);
    if (lane !== -1) {
      this.releaseLane(lane);
    }
  };

  private handlePointerDown = (e: PointerEvent): void => {
    if (!this.enabled) return;
    // Only handle primary mouse button or any touch/pen contact
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    const geom = this.getGeometry();
    const lane = getLaneFromClientX(e.clientX, geom);
    this.activePointers.set(e.pointerId, lane);
    this.pressLane(lane);
  };

  private handlePointerUp = (e: PointerEvent): void => {
    const lane = this.activePointers.get(e.pointerId);
    if (lane === undefined) return;
    this.activePointers.delete(e.pointerId);
    this.releaseLane(lane);
  };

  public destroy(): void {
    this.setEnabled(false);
  }
}
