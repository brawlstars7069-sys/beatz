import { DIFFICULTY_COLORS, DIFFICULTY_LABELS } from '../config/constants';
import type { GameStats } from '../types/game';

export interface ResultsCallbacks {
  onReplay: () => void;
  onMenu: () => void;
}

function calcGrade(accuracy: number): { letter: string; color: string } {
  if (accuracy >= 95) return { letter: 'S', color: '#00f5ff' };
  if (accuracy >= 88) return { letter: 'A', color: '#39ff88' };
  if (accuracy >= 75) return { letter: 'B', color: '#ffe14d' };
  if (accuracy >= 60) return { letter: 'C', color: '#ff944d' };
  return { letter: 'D', color: '#ff3366' };
}

export class ResultsOverlay {
  public readonly el: HTMLElement;
  private gradeEl: HTMLElement;
  private trackEl: HTMLElement;
  private diffEl: HTMLElement;
  private scoreEl: HTMLElement;
  private comboEl: HTMLElement;
  private accEl: HTMLElement;
  private breakdownEl: HTMLElement;

  constructor(callbacks: ResultsCallbacks) {
    this.el = document.createElement('div');
    this.el.className = 'screen results-screen hidden';
    this.el.innerHTML = `
      <div class="pixel-panel results-panel">
        <div class="results-kicker">ТРЕК ЗАВЕРШЁН</div>
        <h2 class="results-track">—</h2>
        <div class="results-diff">—</div>

        <div class="results-grade-wrap">
          <div class="results-grade">S</div>
        </div>

        <div class="results-stats-grid">
          <div class="stat-box">
            <span class="stat-label">СЧЁТ</span>
            <span class="stat-val res-score">0</span>
          </div>
          <div class="stat-box">
            <span class="stat-label">МАКС. КОМБО</span>
            <span class="stat-val res-combo">0x</span>
          </div>
          <div class="stat-box">
            <span class="stat-label">ТОЧНОСТЬ</span>
            <span class="stat-val res-acc">100%</span>
          </div>
        </div>

        <div class="results-breakdown">—</div>

        <div class="modal-actions">
          <button type="button" class="pixel-btn action-play-btn is-ready replay-btn">Играть снова</button>
          <button type="button" class="pixel-btn menu-btn">В меню</button>
        </div>
      </div>
    `;

    this.gradeEl = this.el.querySelector('.results-grade')!;
    this.trackEl = this.el.querySelector('.results-track')!;
    this.diffEl = this.el.querySelector('.results-diff')!;
    this.scoreEl = this.el.querySelector('.res-score')!;
    this.comboEl = this.el.querySelector('.res-combo')!;
    this.accEl = this.el.querySelector('.res-acc')!;
    this.breakdownEl = this.el.querySelector('.results-breakdown')!;

    this.el.querySelector('.replay-btn')!.addEventListener('click', () => callbacks.onReplay());
    this.el.querySelector('.menu-btn')!.addEventListener('click', () => callbacks.onMenu());
  }

  public show(stats: GameStats): void {
    const grade = calcGrade(stats.accuracy);
    this.gradeEl.textContent = grade.letter;
    this.gradeEl.style.color = grade.color;
    this.gradeEl.style.textShadow = `0 0 22px ${grade.color}`;

    this.trackEl.textContent = stats.trackTitle;
    const vocalBadge =
      stats.chartMode === 'vocal'
        ? stats.vocalBackend === 'dsp-fallback'
          ? ' • 🎤 ВОКАЛ (DSP)'
          : ' • 🎤 ВОКАЛ AI'
        : '';
    this.diffEl.textContent = `${DIFFICULTY_LABELS[stats.difficulty]}${vocalBadge} • ${stats.bpm} BPM`;
    this.diffEl.style.color = DIFFICULTY_COLORS[stats.difficulty];

    this.scoreEl.textContent = stats.score.toLocaleString('ru-RU');
    this.comboEl.textContent = `${stats.maxCombo}x`;
    this.accEl.textContent = `${stats.accuracy.toFixed(1)}%`;
    this.breakdownEl.textContent = `PERFECT: ${stats.perfect}  •  GOOD: ${stats.good}  •  MISS: ${stats.miss}`;

    this.el.classList.remove('hidden');
  }

  public setVisible(visible: boolean): void {
    this.el.classList.toggle('hidden', !visible);
  }
}
