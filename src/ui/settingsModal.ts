import { checkProxyHealth } from '../audio/audioLoader';
import { LANE_COLORS, LANE_COUNT } from '../config/constants';
import {
  getPixelIconDataUrl,
  getPixelIconMeta,
  LANE_ICON_PRESETS,
  PIXEL_ICON_CATEGORIES,
  PIXEL_ICON_LIST,
} from '../render/pixelIcons';
import {
  formatKeyLabel,
  getDefaultSettings,
  LOCAL_PROXY_URL,
} from '../storage/settingsStore';
import type { LaneIconId, Settings } from '../types/game';

export interface SettingsCallbacks {
  onChange: (settings: Settings) => void;
  onClose: () => void;
}

export class SettingsModal {
  public readonly el: HTMLElement;
  private settings: Settings;
  private callbacks: SettingsCallbacks;
  private keyBtns: HTMLButtonElement[] = [];
  private iconBtns: HTMLButtonElement[] = [];
  private presetBtns: HTMLButtonElement[] = [];
  private pickerDrawer: HTMLElement;
  private pickerTitle: HTMLElement;
  private choiceBtns: HTMLButtonElement[] = [];
  private capturingLane: number | null = null;
  private editingIconLane: number | null = null;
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
      laneIcons: [...initial.laneIcons] as [LaneIconId, LaneIconId, LaneIconId, LaneIconId],
    };
    this.callbacks = callbacks;

    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop hidden';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-label', 'Настройки');

    const pickerSectionsHtml = PIXEL_ICON_CATEGORIES.map((cat) => {
      const items = PIXEL_ICON_LIST.filter((item) => item.category === cat.id);
      if (items.length === 0) return '';
      const cardsHtml = items
        .map((meta) => {
          const url = getPixelIconDataUrl(meta.id);
          const mediaHtml = url
            ? `<img class="icon-choice-img" src="${url}" alt="${meta.label}" width="32" height="32" />`
            : `<span class="icon-choice-letter">Aa</span>`;
          return `
            <button type="button" class="pixel-btn icon-choice-btn" data-icon="${meta.id}" title="${meta.label}">
              ${mediaHtml}
              <span class="icon-choice-label">${meta.shortLabel}</span>
            </button>
          `;
        })
        .join('');
      return `
        <div class="icon-picker-category">
          <div class="icon-picker-cat-title">${cat.label}</div>
          <div class="icon-picker-grid">${cardsHtml}</div>
        </div>
      `;
    }).join('');

    this.el.innerHTML = `
      <div class="pixel-panel settings-panel">
        <h2 class="panel-title">Настройки</h2>

        <div class="setting-group">
          <div class="setting-label">Клавиши и смайлики дорожек</div>
          <div class="keybind-grid">
            ${[0, 1, 2, 3]
              .map(
                (i) => `
                <div class="lane-config-card" style="--lane-color: ${LANE_COLORS[i]}">
                  <span class="kb-lane">Полоса ${i + 1}</span>
                  <button type="button" class="pixel-btn keybind-btn" data-lane="${i}" title="Назначить клавишу для полосы ${i + 1}">
                    <span class="kb-key">?</span>
                  </button>
                  <button type="button" class="pixel-btn lane-icon-btn" data-lane="${i}" title="Выбрать пиксельный смайлик для полосы ${i + 1}">
                    <span class="lane-icon-slot"></span>
                    <span class="lane-icon-name">Буква</span>
                  </button>
                </div>
              `,
              )
              .join('')}
          </div>

          <div class="icon-presets-row" aria-label="Быстрые пресеты смайликов для TikTok">
            ${LANE_ICON_PRESETS.map(
              (preset) => `
                <button type="button" class="pixel-btn chip-btn preset-chip-btn" data-preset="${preset.id}">
                  ${preset.label}
                </button>
              `,
            ).join('')}
          </div>

          <div class="icon-picker-drawer hidden" role="region" aria-label="Выбор пиксельного смайлика">
            <div class="icon-picker-head">
              <span class="icon-picker-title">Смайлик: Полоса 1</span>
              <button type="button" class="pixel-btn chip-btn icon-picker-close" aria-label="Закрыть выбор смайлика">✕</button>
            </div>
            <div class="icon-picker-sections">
              ${pickerSectionsHtml}
            </div>
          </div>

          <div class="kb-hint">Нажмите верхнюю кнопку для клавиши (Esc — отмена) или нижнюю — чтобы заменить букву в игре на пиксельный смайлик (части тела для TikTok-челленджей!).</div>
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
    this.iconBtns = Array.from(this.el.querySelectorAll('.lane-icon-btn'));
    this.presetBtns = Array.from(this.el.querySelectorAll('.preset-chip-btn'));
    this.pickerDrawer = this.el.querySelector('.icon-picker-drawer')!;
    this.pickerTitle = this.el.querySelector('.icon-picker-title')!;
    this.choiceBtns = Array.from(this.el.querySelectorAll('.icon-choice-btn'));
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

    this.iconBtns.forEach((btn, idx) => {
      btn.addEventListener('click', () => this.toggleIconPicker(idx));
    });

    this.presetBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const presetId = btn.dataset.preset;
        const preset = LANE_ICON_PRESETS.find((p) => p.id === presetId);
        if (!preset) return;
        this.settings.laneIcons = [...preset.icons] as [
          LaneIconId,
          LaneIconId,
          LaneIconId,
          LaneIconId,
        ];
        this.syncUi();
        this.callbacks.onChange(this.cloneSettings());
      });
    });

    this.el.querySelector('.icon-picker-close')!.addEventListener('click', () => {
      this.editingIconLane = null;
      this.syncUi();
    });

    this.choiceBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.editingIconLane === null) return;
        const iconId = btn.dataset.icon as LaneIconId | undefined;
        if (!iconId) return;
        this.settings.laneIcons[this.editingIconLane] = iconId;
        this.editingIconLane = null;
        this.syncUi();
        this.callbacks.onChange(this.cloneSettings());
      });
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
      this.editingIconLane = null;
      this.settings = getDefaultSettings();
      this.proxyStatus.classList.add('hidden');
      this.syncUi();
      this.callbacks.onChange(this.cloneSettings());
    });

    this.el.querySelector('.back-btn')!.addEventListener('click', () => {
      this.cancelCapture();
      this.editingIconLane = null;
      this.callbacks.onClose();
    });

    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) {
        this.cancelCapture();
        this.editingIconLane = null;
        this.callbacks.onClose();
      }
    });

    this.syncUi();
  }

  private toggleIconPicker(lane: number): void {
    this.cancelCapture();
    this.editingIconLane = this.editingIconLane === lane ? null : lane;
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
      laneIcons: [...this.settings.laneIcons] as [LaneIconId, LaneIconId, LaneIconId, LaneIconId],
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

    this.iconBtns.forEach((btn, idx) => {
      const iconId = this.settings.laneIcons[idx] ?? 'key';
      const meta = getPixelIconMeta(iconId);
      const slot = btn.querySelector('.lane-icon-slot')!;
      const name = btn.querySelector('.lane-icon-name')!;
      const url = getPixelIconDataUrl(iconId);
      if (url) {
        slot.innerHTML = `<img class="lane-icon-preview" src="${url}" alt="${meta.label}" width="28" height="28" />`;
      } else {
        slot.innerHTML = `<span class="lane-icon-letter">Aa</span>`;
      }
      name.textContent = meta.shortLabel;
      btn.classList.toggle('is-open', this.editingIconLane === idx);
    });

    this.presetBtns.forEach((btn) => {
      const preset = LANE_ICON_PRESETS.find((p) => p.id === btn.dataset.preset);
      const isMatch = Boolean(
        preset && preset.icons.every((id, idx) => this.settings.laneIcons[idx] === id),
      );
      btn.classList.toggle('is-active', isMatch);
    });

    if (this.editingIconLane !== null) {
      const currentIcon = this.settings.laneIcons[this.editingIconLane] ?? 'key';
      this.pickerDrawer.classList.remove('hidden');
      this.pickerDrawer.style.setProperty('--lane-color', LANE_COLORS[this.editingIconLane]);
      this.pickerTitle.textContent = `Смайлик: Полоса ${this.editingIconLane + 1}`;
      this.choiceBtns.forEach((btn) => {
        btn.classList.toggle('is-selected', btn.dataset.icon === currentIcon);
      });
    } else {
      this.pickerDrawer.classList.add('hidden');
    }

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
    this.editingIconLane = null;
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
      laneIcons: [...current.laneIcons] as [LaneIconId, LaneIconId, LaneIconId, LaneIconId],
    };
    this.cancelCapture();
    this.editingIconLane = null;
    this.proxyStatus.classList.add('hidden');
    this.syncUi();
    this.el.classList.remove('hidden');
  }

  public close(): void {
    this.cancelCapture();
    this.editingIconLane = null;
    this.el.classList.add('hidden');
  }
}
