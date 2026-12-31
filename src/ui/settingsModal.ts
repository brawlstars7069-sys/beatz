import { checkProxyHealth } from '../audio/audioLoader';
import { LANE_COLORS, LANE_COUNT } from '../config/constants';
import { formatKeyLabel, getDefaultSettings, LOCAL_PROXY_URL } from '../storage/settingsStore';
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
  private proxyInput: HTMLInputElement;
  private proxyStatus: HTMLElement;
  private proxyCheckBtn: HTMLButtonElement;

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

        <div class="setting-group">
          <label for="beatz-proxy" class="setting-label">Аудио-прокси (YouTube / SoundCloud)</label>
          <input
            id="beatz-proxy"
            type="url"
            class="pixel-input proxy-input"
            placeholder="${LOCAL_PROXY_URL}"
            autocomplete="off"
            spellcheck="false"
          />
          <div class="proxy-actions">
            <button type="button" class="pixel-btn chip-btn proxy-local-btn">Локальный</button>
            <button type="button" class="pixel-btn chip-btn proxy-check-btn">Проверить</button>
          </div>
          <div class="proxy-status hidden" aria-live="polite"></div>
          <div class="kb-hint">Запуск на ПК: <code>npm run setup:yt</code> → <code>npm run proxy</code> (или <code>npm run dev:yt</code>).</div>
        </div>

        <label class="setting-toggle">
          <input type="checkbox" class="reduced-checkbox" />
          <span>Снизить тряску, вспышки, glitch и CRT</span>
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
    this.proxyInput = this.el.querySelector('.proxy-input')!;
    this.proxyStatus = this.el.querySelector('.proxy-status')!;
    this.proxyCheckBtn = this.el.querySelector('.proxy-check-btn')!;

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

    this.proxyInput.addEventListener('input', () => {
      this.settings.proxyUrl = this.proxyInput.value.trim().replace(/\/+$/, '');
      this.proxyStatus.classList.add('hidden');
      this.callbacks.onChange(this.cloneSettings());
    });

    this.el.querySelector('.proxy-local-btn')!.addEventListener('click', () => {
      this.settings.proxyUrl = LOCAL_PROXY_URL;
      this.syncUi();
      this.callbacks.onChange(this.cloneSettings());
      void this.runProxyCheck();
    });

    this.proxyCheckBtn.addEventListener('click', () => {
      void this.runProxyCheck();
    });

    this.el.querySelector('.reset-btn')!.addEventListener('click', () => {
      this.cancelCapture();
      this.settings = getDefaultSettings();
      this.proxyStatus.classList.add('hidden');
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

  private async runProxyCheck(): Promise<void> {
    this.proxyCheckBtn.disabled = true;
    this.proxyStatus.classList.remove('hidden', 'is-ok', 'is-err');
    this.proxyStatus.textContent = 'Проверка подключения...';

    const res = await checkProxyHealth(this.settings.proxyUrl);
    this.proxyCheckBtn.disabled = false;

    if (res.ok && res.ytdlpAvailable) {
      this.proxyStatus.classList.add('is-ok');
      this.proxyStatus.textContent = `✓ Прокси онлайн (yt-dlp v${res.version ?? '?'})`;
    } else if (res.ok) {
      this.proxyStatus.classList.add('is-err');
      this.proxyStatus.textContent = 'Прокси работает, но yt-dlp не найден — запустите npm run setup:yt.';
    } else {
      this.proxyStatus.classList.add('is-err');
      this.proxyStatus.textContent = res.error ?? 'Прокси недоступен.';
    }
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
    if (document.activeElement !== this.proxyInput) {
      this.proxyInput.value = this.settings.proxyUrl;
    }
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
    this.proxyStatus.classList.add('hidden');
    this.el.classList.remove('hidden');
  }

  public close(): void {
    this.cancelCapture();
    this.el.classList.add('hidden');
  }
}
