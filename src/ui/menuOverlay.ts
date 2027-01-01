import { DIFFICULTY_COLORS, DIFFICULTY_LABELS } from '../config/constants';
import type { AudioSourceInfo, ChartMode, Difficulty } from '../types/game';

export interface MenuCallbacks {
  onUrlSubmit: (url: string) => void;
  onFileSelected: (file: File) => void;
  onDemoSelect: () => void;
  onCycleDifficulty: () => void;
  onToggleChartMode: () => void;
  onOpenSettings: () => void;
  onPlay: () => void;
  onHamburgerClick: () => void;
}

export class MenuOverlay {
  public readonly el: HTMLElement;
  private urlInput: HTMLInputElement;
  private loadUrlBtn: HTMLButtonElement;
  private diffBtn: HTMLButtonElement;
  private modeBtn: HTMLButtonElement;
  private modeHintEl: HTMLElement;
  private playBtn: HTMLButtonElement;
  private demoBtn: HTMLButtonElement;
  private fileInput: HTMLInputElement;
  private statusEl: HTMLElement;
  private errorBox: HTMLElement;
  private errorText: HTMLElement;
  private errProxyBtn: HTMLButtonElement;
  private soonToast: HTMLElement;
  private soonTimer: number | null = null;

  constructor(callbacks: MenuCallbacks) {
    this.el = document.createElement('div');
    this.el.className = 'screen menu-screen';

    this.el.innerHTML = `
      <header class="menu-header">
        <h1 class="beatz-logo" aria-label="BeatZ">BeatZ</h1>
        <p class="menu-tagline">8-BIT RHYTHM ROAD</p>
      </header>

      <main class="menu-center">
        <div class="input-diff-row">
          <div class="url-field-wrap">
            <input
              type="url"
              class="pixel-input url-input"
              placeholder="Ссылка на трек (YouTube с прокси или .mp3/.ogg/.wav)..."
              autocomplete="off"
              spellcheck="false"
              aria-label="Ссылка на трек"
            />
            <button type="button" class="pixel-btn url-go-btn" title="Загрузить ссылку" aria-label="Загрузить трек по ссылке">↵</button>
          </div>
          <button type="button" class="pixel-btn diff-btn" aria-label="Переключить сложность">
            Лёгкий
          </button>
        </div>

        <div class="main-actions-row">
          <button type="button" class="pixel-btn action-side-btn settings-btn">Настройки</button>
          <button type="button" class="pixel-btn action-play-btn play-btn" disabled>Играть</button>
          <button type="button" class="pixel-btn action-side-btn hamburger-btn" aria-label="Меню (скоро)">
            <span class="hamburger-icon" aria-hidden="true">
              <span></span><span></span><span></span>
            </span>
          </button>
        </div>

        <div class="soon-toast hidden" role="status" aria-live="polite">Скоро</div>

        <div class="mode-bar">
          <button
            type="button"
            class="pixel-btn chip-btn mode-toggle-btn"
            aria-pressed="false"
            title="Переключить режим генерации: вся песня или только голос музыканта (ИИ в браузере)"
          >
            🎵 Вся песня
          </button>
          <span class="vocal-mode-hint hidden"></span>
        </div>

        <div class="source-helper-row">
          <button type="button" class="pixel-btn chip-btn demo-btn">♪ Демо-трек</button>
          <label class="pixel-btn chip-btn file-label">
            ↑ Загрузить MP3/OGG/WAV
            <input type="file" class="file-input" accept="audio/*,.mp3,.ogg,.wav,.m4a,.flac" />
          </label>
        </div>

        <div class="track-status" aria-live="polite">
          Аудио не выбрано — загрузите файл, прямую ссылку или демо-трек
        </div>

        <div class="error-card hidden" role="alert">
          <div class="error-card-text"></div>
          <div class="error-card-actions">
            <button type="button" class="pixel-btn chip-btn err-proxy-btn hidden">Настройки прокси</button>
            <button type="button" class="pixel-btn chip-btn err-demo-btn">Включить демо-трек</button>
            <button type="button" class="pixel-btn chip-btn err-file-btn">Выбрать MP3/OGG/WAV</button>
          </div>
        </div>
      </main>

      <footer class="menu-hint">
        <span>Кликните по падающим плиткам на фоне • Клавиши: C / V / N / M</span>
      </footer>
    `;

    this.urlInput = this.el.querySelector('.url-input')!;
    this.loadUrlBtn = this.el.querySelector('.url-go-btn')!;
    this.diffBtn = this.el.querySelector('.diff-btn')!;
    this.modeBtn = this.el.querySelector('.mode-toggle-btn')!;
    this.modeHintEl = this.el.querySelector('.vocal-mode-hint')!;
    this.playBtn = this.el.querySelector('.play-btn')!;
    this.demoBtn = this.el.querySelector('.demo-btn')!;
    this.fileInput = this.el.querySelector('.file-input')!;
    this.statusEl = this.el.querySelector('.track-status')!;
    this.errorBox = this.el.querySelector('.error-card')!;
    this.errorText = this.el.querySelector('.error-card-text')!;
    this.errProxyBtn = this.el.querySelector('.err-proxy-btn')!;
    this.soonToast = this.el.querySelector('.soon-toast')!;

    const settingsBtn = this.el.querySelector('.settings-btn')!;
    const hamburgerBtn = this.el.querySelector('.hamburger-btn')!;
    const errDemoBtn = this.el.querySelector('.err-demo-btn')!;
    const errFileBtn = this.el.querySelector('.err-file-btn')!;

    const submitUrl = () => callbacks.onUrlSubmit(this.urlInput.value);
    this.loadUrlBtn.addEventListener('click', submitUrl);
    this.urlInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitUrl();
      }
    });

    this.diffBtn.addEventListener('click', () => callbacks.onCycleDifficulty());
    this.modeBtn.addEventListener('click', () => callbacks.onToggleChartMode());
    settingsBtn.addEventListener('click', () => callbacks.onOpenSettings());
    this.playBtn.addEventListener('click', () => {
      if (!this.playBtn.disabled) callbacks.onPlay();
    });
    hamburgerBtn.addEventListener('click', () => {
      this.showSoon();
      callbacks.onHamburgerClick();
    });

    this.demoBtn.addEventListener('click', () => callbacks.onDemoSelect());
    this.errProxyBtn.addEventListener('click', () => callbacks.onOpenSettings());
    errDemoBtn.addEventListener('click', () => callbacks.onDemoSelect());
    errFileBtn.addEventListener('click', () => this.fileInput.click());

    this.fileInput.addEventListener('change', () => {
      const file = this.fileInput.files?.[0];
      if (file) {
        callbacks.onFileSelected(file);
        this.fileInput.value = '';
      }
    });
  }

  public setDifficulty(difficulty: Difficulty): void {
    this.diffBtn.textContent = DIFFICULTY_LABELS[difficulty];
    this.diffBtn.dataset.diff = difficulty;
    this.diffBtn.style.setProperty('--diff-accent', DIFFICULTY_COLORS[difficulty]);
  }

  public setChartMode(mode: ChartMode, modelCached = false): void {
    const isVocal = mode === 'vocal';
    this.modeBtn.classList.toggle('is-vocal', isVocal);
    this.modeBtn.setAttribute('aria-pressed', String(isVocal));
    this.modeBtn.textContent = isVocal ? '🎤 Только вокал (AI)' : '🎵 Вся песня';

    if (isVocal) {
      this.modeHintEl.textContent = modelCached
        ? '✓ ИИ-модель вокала в кэше'
        : 'ИИ UVR-MDX-Net • ~64 МБ (скачается 1 раз)';
      this.modeHintEl.classList.toggle('is-cached', modelCached);
      this.modeHintEl.classList.remove('hidden');
    } else {
      this.modeHintEl.classList.add('hidden');
    }
  }

  public setAudioReady(info: AudioSourceInfo | null): void {
    if (info) {
      this.playBtn.disabled = false;
      this.playBtn.classList.add('is-ready');
      const mins = Math.floor(info.duration / 60);
      const secs = Math.floor(info.duration % 60).toString().padStart(2, '0');
      const badge = info.sourceType === 'demo' ? 'ДЕМО' : info.sourceType === 'file' ? 'ФАЙЛ' : 'URL';
      this.statusEl.replaceChildren();
      if (info.coverTheme) {
        if (info.coverTheme.previewUrl) {
          const img = document.createElement('img');
          img.src = info.coverTheme.previewUrl;
          img.alt = '';
          img.className = 'cover-thumb';
          this.statusEl.appendChild(img);
        }
        const swatches = document.createElement('span');
        swatches.className = 'cover-swatches';
        swatches.setAttribute('aria-hidden', 'true');
        const sw1 = document.createElement('span');
        sw1.className = 'cover-swatch';
        sw1.style.background = `rgb(${info.coverTheme.primary.join(',')})`;
        const sw2 = document.createElement('span');
        sw2.className = 'cover-swatch';
        sw2.style.background = `rgb(${info.coverTheme.secondary.join(',')})`;
        swatches.append(sw1, sw2);
        this.statusEl.appendChild(swatches);
      }
      const label = document.createElement('span');
      label.textContent = info.coverTheme
        ? `🎨 [${badge}] ${info.title} • ${mins}:${secs}`
        : `[${badge}] ${info.title} • ${mins}:${secs}`;
      this.statusEl.appendChild(label);
      this.statusEl.classList.add('is-ready');
    } else {
      this.playBtn.disabled = true;
      this.playBtn.classList.remove('is-ready');
      this.statusEl.textContent = 'Аудио не выбрано — загрузите файл, прямую ссылку или демо-трек';
      this.statusEl.classList.remove('is-ready');
    }
  }

  public setBusy(busy: boolean, message?: string): void {
    this.loadUrlBtn.disabled = busy;
    this.demoBtn.disabled = busy;
    this.urlInput.disabled = busy;
    if (busy && message) {
      this.statusEl.textContent = message;
      this.statusEl.classList.remove('is-ready');
      this.errorBox.classList.add('hidden');
    }
  }

  public showError(message: string, showProxyButton = false): void {
    this.errorText.textContent = message;
    this.errProxyBtn.classList.toggle('hidden', !showProxyButton);
    this.errorBox.classList.remove('hidden');
  }

  public clearError(): void {
    this.errorBox.classList.add('hidden');
  }

  public showSoon(): void {
    this.soonToast.classList.remove('hidden');
    if (this.soonTimer !== null) {
      window.clearTimeout(this.soonTimer);
    }
    this.soonTimer = window.setTimeout(() => {
      this.soonToast.classList.add('hidden');
      this.soonTimer = null;
    }, 1800);
  }

  public setVisible(visible: boolean): void {
    this.el.classList.toggle('hidden', !visible);
  }
}
