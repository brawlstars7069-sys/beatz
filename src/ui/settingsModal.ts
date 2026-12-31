import { LANE_COLORS, LANE_COUNT } from '../config/constants';
import { formatKeyLabel, getDefaultSettings } from '../storage/settingsStore';
import type { Settings } from '../types/game';

export interface SettingsCallbacks {
  onChange: (settings: Settings) => void;
  onClose: () => void;
}

export class SettingsModal {
  public readonly el: HTMLElement;
  private settings: Settings;
  private callbacks: SettingsCallbacks;
  private keyBtns: HTMLButtonElement[] = [];
  private capturingLane: number | null = null;
  private volumeSlider: HTMLInputElement;
  private volumeVal: HTMLElement;
  private offsetSlider: HTMLInputElement;
  private offsetVal: HTMLElement;
  private reducedCheckbox: HTMLInputElement;

  constructor(initial: Settings, callbacks: SettingsCallbacks) {
    this.settings = {
      ...initial,
      keybinds: [...initial.keybinds] as [string, string, string, string],
    };
    this.callbacks = callbacks;

    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop hidden';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-label', 'Настройки');

    this.el.innerHTML = `
      <div class="pixel-panel settings-panel">
        <h2 class="panel-title">Настройки</h2>

        <div class="setting-group">
          <div class="setting-label">Клавиши дорожек (слева направо)</div>
          <div class="keybind-grid">
            ${[0, 1, 2, 3]
              .map(
                (i) => `
                <button type="button" class="pixel-btn keybind-btn" data-lane="${i}" style="--lane-color: ${LANE_COLORS[i]}">
                  <span class="kb-lane">Полоса ${i + 1}</span>
                  <span class="kb-key">?</span>
                </button>
              `,
              )
              .join('')}
          </div>
          <div class="kb-hint">Нажмите на кнопку полосы, затем нужную клавишу (Esc — отмена).</div>
        </div>

        <div class="setting-group">
          <div class="setting-row-head">
            <label for="beatz-volume" class="setting-label">Громкость</label>
            <span class="setting-val volume-val">75%</span>
          </div>
          <input id="beatz-volume" type="range" min="0" max="100" step="1" class="pixel-slider volume-slider" />
        </div>

        <div class="setting-group">
          <div class="setting-row-head">
            <label for="beatz-offset" class="setting-label">Калибровка задержки</label>
            <span class="setting-val offset-val">0 мс</span>
          </div>
          <input id="beatz-offset" type="range" min="-200" max="200" step="5" class="pixel-slider offset-slider" />
        </div>

        <label class="setting-toggle">
          <input type="checkbox" class="reduced-checkbox" />
          <span>Снизить тряску, вспышки и glitch</span>
        </label>

        <div class="modal-actions">
          <button type="button" class="pixel-btn chip-btn reset-btn">Сбросить</button>
          <button type="button" class="pixel-btn back-btn">Назад</button>
        </div>
      </div>
    `;

    this.keyBtns = Array.from(this.el.querySelectorAll('.keybind-btn'));
    this.volumeSlider = this.el.querySelector('.volume-slider')!;
    this.volumeVal = this.el.querySelector('.volume-val')!;
    this.offsetSlider = this.el.querySelector('.offset-slider')!;
    this.offsetVal = this.el.querySelector('.offset-val')!;
    this.reducedCheckbox = this.el.querySelector('.reduced-checkbox')!;

    this.keyBtns.forEach((btn, idx) => {
      btn.addEventListener('click', () => this.beginCapture(idx));
    });

    this.volumeSlider.addEventListener('input', () => {
      this.settings.volume = Number(this.volumeSlider.value) / 100;
      this.syncUi();
      this.callbacks.onChange(this.cloneSettings());
    });

    this.offsetSlider.addEventListener('input', () => {
      this.settings.audioOffsetMs = Number(this.offsetSlider.value);
      this.syncUi();
      this.callbacks.onChange(this.cloneSettings());
    });

    this.reducedCheckbox.addEventListener('change', () => {
      this.settings.reducedEffects = this.reducedCheckbox.checked;
      this.callbacks.onChange(this.cloneSettings());
    });

    this.el.querySelector('.reset-btn')!.addEventListener('click', () => {
      this.cancelCapture();
      this.settings = getDefaultSettings();
      this.syncUi();
      this.callbacks.onChange(this.cloneSettings());
    });

    this.el.querySelector('.back-btn')!.addEventListener('click', () => {
      this.cancelCapture();
      this.callbacks.onClose();
    });

    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) {
        this.cancelCapture();
        this.callbacks.onClose();
      }
    });

    this.syncUi();
  }

  private cloneSettings(): Settings {
    return {
      ...this.settings,
      keybinds: [...this.settings.keybinds] as [string, string, string, string],
    };
  }

  private syncUi(): void {
    this.keyBtns.forEach((btn, idx) => {
      const keySpan = btn.querySelector('.kb-key')!;
      if (this.capturingLane === idx) {
        keySpan.textContent = '...';
        btn.classList.add('is-capturing');
      } else {
        keySpan.textContent = formatKeyLabel(this.settings.keybinds[idx]);
        btn.classList.remove('is-capturing');
      }
    });
    this.volumeSlider.value = String(Math.round(this.settings.volume * 100));
    this.volumeVal.textContent = `${Math.round(this.settings.volume * 100)}%`;
    this.offsetSlider.value = String(this.settings.audioOffsetMs);
    this.offsetVal.textContent = `${this.settings.audioOffsetMs > 0 ? '+' : ''}${this.settings.audioOffsetMs} мс`;
    this.reducedCheckbox.checked = this.settings.reducedEffects;
  }

  private beginCapture(lane: number): void {
    this.capturingLane = lane;
    this.syncUi();
    window.removeEventListener('keydown', this.handleCaptureKey, true);
    window.addEventListener('keydown', this.handleCaptureKey, true);
  }

  private cancelCapture(): void {
    this.capturingLane = null;
    window.removeEventListener('keydown', this.handleCaptureKey, true);
    this.syncUi();
  }

  private handleCaptureKey = (e: KeyboardEvent): void => {
    if (this.capturingLane === null) return;
    e.preventDefault();
    e.stopPropagation();

    if (e.code === 'Escape') {
      this.cancelCapture();
      return;
    }

    const lane = this.capturingLane;
    const prevKey = this.settings.keybinds[lane];
    const existingIdx = this.settings.keybinds.indexOf(e.code);
    if (existingIdx !== -1 && existingIdx !== lane) {
      // Swap cleanly so no duplicate binds occur
      this.settings.keybinds[existingIdx] = prevKey;
    }
    if (lane >= 0 && lane < LANE_COUNT) {
      this.settings.keybinds[lane] = e.code;
    }
    this.cancelCapture();
    this.callbacks.onChange(this.cloneSettings());
  };

  public open(current: Settings): void {
    this.settings = {
      ...current,
      keybinds: [...current.keybinds] as [string, string, string, string],
    };
    this.cancelCapture();
    this.el.classList.remove('hidden');
  }

  public close(): void {
    this.cancelCapture();
    this.el.classList.add('hidden');
  }
}
