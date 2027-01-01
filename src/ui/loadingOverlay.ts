import { DIFFICULTY_LABELS } from '../config/constants';
import type { AnalysisProgress, ChartMode, Difficulty } from '../types/game';

export interface LoadingCallbacks {
  onCancel?: () => void;
}

export class LoadingOverlay {
  public readonly el: HTMLElement;
  private titleEl: HTMLElement;
  private diffEl: HTMLElement;
  private stageEl: HTMLElement;
  private barFill: HTMLElement;
  private pctEl: HTMLElement;
  private cancelBtn: HTMLButtonElement;

  constructor(callbacks?: LoadingCallbacks) {
    this.el = document.createElement('div');
    this.el.className = 'screen loading-screen hidden';
    this.el.innerHTML = `
      <div class="pixel-panel loading-panel">
        <div class="loading-kicker">АНАЛИЗ ТРЕКА</div>
        <h2 class="loading-title">—</h2>
        <div class="loading-diff">—</div>
        <div class="progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
          <div class="progress-fill"></div>
        </div>
        <div class="loading-meta">
          <span class="loading-stage">Подготовка...</span>
          <span class="loading-pct">0%</span>
        </div>
        <div class="loading-actions">
          <button type="button" class="pixel-btn chip-btn loading-cancel-btn hidden">Отмена</button>
        </div>
      </div>
    `;
    this.titleEl = this.el.querySelector('.loading-title')!;
    this.diffEl = this.el.querySelector('.loading-diff')!;
    this.stageEl = this.el.querySelector('.loading-stage')!;
    this.barFill = this.el.querySelector('.progress-fill')!;
    this.pctEl = this.el.querySelector('.loading-pct')!;
    this.cancelBtn = this.el.querySelector('.loading-cancel-btn')!;

    this.cancelBtn.addEventListener('click', () => {
      callbacks?.onCancel?.();
    });
  }

  public start(
    trackTitle: string,
    difficulty: Difficulty,
    chartMode: ChartMode = 'full',
    cancellable = false,
  ): void {
    this.titleEl.textContent = trackTitle;
    const modeLabel = chartMode === 'vocal' ? ' • 🎤 Только вокал (AI)' : '';
    this.diffEl.textContent = `Сложность: ${DIFFICULTY_LABELS[difficulty]}${modeLabel}`;
    this.cancelBtn.classList.toggle('hidden', !cancellable);
    this.update({ percent: 0, stage: 'Подготовка аудио...' });
  }

  public update(progress: AnalysisProgress): void {
    const p = Math.min(100, Math.max(0, Math.round(progress.percent)));
    this.barFill.style.width = `${p}%`;
    this.pctEl.textContent = `${p}%`;
    this.stageEl.textContent = progress.stage;
    const track = this.barFill.parentElement;
    if (track) track.setAttribute('aria-valuenow', String(p));
  }

  public setVisible(visible: boolean): void {
    this.el.classList.toggle('hidden', !visible);
  }
}
