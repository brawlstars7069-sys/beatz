import type { GameStats } from '../types/game';

export interface HudCallbacks {
  onExit: () => void;
  onTogglePause: () => void;
}

export class HudOverlay {
  public readonly el: HTMLElement;
  private scoreEl: HTMLElement;
  private comboEl: HTMLElement;
  private accEl: HTMLElement;
  private progressFill: HTMLElement;
  private pauseBtn: HTMLButtonElement;
  private pauseOverlay: HTMLElement;

  constructor(callbacks: HudCallbacks) {
    this.el = document.createElement('div');
    this.el.className = 'hud-layer hidden';
    this.el.innerHTML = `
      <div class="hud-progress-track">
        <div class="hud-progress-fill"></div>
      </div>
      <div class="hud-bar">
        <div class="hud-block">
          <span class="hud-label">СЧЁТ</span>
          <span class="hud-val hud-score">0</span>
        </div>
        <div class="hud-block hud-center">
          <span class="hud-label">КОМБО</span>
          <span class="hud-val hud-combo">0x</span>
        </div>
        <div class="hud-block hud-right">
          <span class="hud-label">ТОЧНОСТЬ</span>
          <span class="hud-val hud-acc">100.0%</span>
        </div>
        <div class="hud-controls">
          <button type="button" class="pixel-btn hud-mini-btn pause-btn" title="Пауза">II</button>
          <button type="button" class="pixel-btn hud-mini-btn exit-btn" title="В меню">✕</button>
        </div>
      </div>
      <div class="pause-banner hidden">
        <div class="pixel-panel pause-panel">
          <div class="panel-title">Пауза</div>
          <div class="modal-actions">
            <button type="button" class="pixel-btn resume-btn">Продолжить</button>
            <button type="button" class="pixel-btn chip-btn pause-exit-btn">В меню</button>
          </div>
        </div>
      </div>
    `;

    this.scoreEl = this.el.querySelector('.hud-score')!;
    this.comboEl = this.el.querySelector('.hud-combo')!;
    this.accEl = this.el.querySelector('.hud-acc')!;
    this.progressFill = this.el.querySelector('.hud-progress-fill')!;
    this.pauseBtn = this.el.querySelector('.pause-btn')!;
    this.pauseOverlay = this.el.querySelector('.pause-banner')!;

    this.pauseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      callbacks.onTogglePause();
    });
    this.el.querySelector('.resume-btn')!.addEventListener('click', (e) => {
      e.stopPropagation();
      callbacks.onTogglePause();
    });
    this.el.querySelector('.exit-btn')!.addEventListener('click', (e) => {
      e.stopPropagation();
      callbacks.onExit();
    });
    this.el.querySelector('.pause-exit-btn')!.addEventListener('click', (e) => {
      e.stopPropagation();
      callbacks.onExit();
    });
  }

  public update(stats: GameStats, currentTime: number, duration: number): void {
    this.scoreEl.textContent = stats.score.toLocaleString('ru-RU');
    this.comboEl.textContent = `${stats.combo}x`;
    this.comboEl.classList.toggle('is-hot', stats.combo >= 10);
    this.accEl.textContent = `${stats.accuracy.toFixed(1)}%`;
    const pct = duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;
    this.progressFill.style.width = `${pct.toFixed(2)}%`;
  }

  public setPaused(paused: boolean): void {
    this.pauseOverlay.classList.toggle('hidden', !paused);
    this.pauseBtn.textContent = paused ? '▶' : 'II';
  }

  public setVisible(visible: boolean): void {
    this.el.classList.toggle('hidden', !visible);
    if (!visible) this.setPaused(false);
  }
}
