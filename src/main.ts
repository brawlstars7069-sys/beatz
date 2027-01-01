import './styles.css';
import { AudioEngine } from './audio/audioEngine';
import { AudioLoadError, loadAudioFromFile, loadAudioFromUrl, type LoadedAudio } from './audio/audioLoader';
import { generateDemoTrack } from './audio/demoTrack';
import { isVocalModelCached, separateVocalsInBrowser } from './audio/vocalSeparator';
import { DIFFICULTY_ORDER, LANE_COLORS } from './config/constants';
import { HitJudge } from './gameplay/hitJudge';
import { InputManager } from './gameplay/inputManager';
import { computeRoadGeometry, getRoadSpanAt, type RoadGeometry } from './gameplay/perspective';
import { generateChartAsync } from './generator/chartWorkerClient';
import { getSectionAtTime } from './generator/sectionAnalyzer';
import { NoVocalsError } from './generator/vocalChartGenerator';
import { HighwayRenderer } from './render/highwayRenderer';
import { MenuBackground } from './render/menuBackground';
import { SonyReactiveBackground } from './render/sonyBackground';
import { loadSettings, saveSettings } from './storage/settingsStore';
import type { Chart, Difficulty, DynamicVisualState, ScreenState, Settings } from './types/game';
import { HudOverlay } from './ui/hudOverlay';
import { LoadingOverlay } from './ui/loadingOverlay';
import { MenuOverlay } from './ui/menuOverlay';
import { ResultsOverlay } from './ui/resultsOverlay';
import { SettingsModal } from './ui/settingsModal';

class BeatZApp {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private uiRoot: HTMLElement;

  private screen: ScreenState = 'menu';
  private settings: Settings = loadSettings();
  private difficulty: Difficulty = 'easy';
  private loadedAudio: LoadedAudio | null = null;
  private activeChart: Chart | null = null;
  private judge: HitJudge | null = null;
  private appEl: HTMLElement;
  private paused = false;
  private endedHandled = false;
  private lastTriggeredTransitionIdx = -1;
  private analysisAbort: AbortController | null = null;

  private audioEngine = new AudioEngine();
  private menuBg: MenuBackground;
  private sonyBg = new SonyReactiveBackground();
  private highway = new HighwayRenderer();
  private inputManager: InputManager;

  private menuOverlay: MenuOverlay;
  private loadingOverlay: LoadingOverlay;
  private settingsModal: SettingsModal;
  private hudOverlay: HudOverlay;
  private resultsOverlay: ResultsOverlay;

  private viewportW = 1280;
  private viewportH = 720;
  private geom: RoadGeometry;
  private lastFrameTime = performance.now();
  private rafId = 0;

  constructor() {
    this.canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
    this.ctx = this.canvas.getContext('2d')!;
    this.uiRoot = document.getElementById('ui-root')!;
    this.appEl = document.getElementById('app')!;
    this.appEl.classList.toggle('reduced-effects', this.settings.reducedEffects);

    this.audioEngine.setVolume(this.settings.volume);
    this.geom = computeRoadGeometry(this.viewportW, this.viewportH);

    this.menuBg = new MenuBackground(() => {
      this.audioEngine.playTileBreakSfx();
    });

    this.inputManager = new InputManager(
      this.canvas,
      this.settings.keybinds,
      () => this.geom,
      {
        onLaneDown: (lane) => this.handleLaneDown(lane),
        onLaneUp: (lane) => this.handleLaneUp(lane),
        onEscape: () => this.togglePause(),
      },
    );

    this.menuOverlay = new MenuOverlay({
      onUrlSubmit: (url) => void this.handleLoadUrl(url),
      onFileSelected: (file) => void this.handleLoadFile(file),
      onDemoSelect: () => void this.handleLoadDemo(),
      onCycleDifficulty: () => this.cycleDifficulty(),
      onToggleChartMode: () => this.toggleChartMode(),
      onOpenSettings: () => this.openSettings(),
      onPlay: () => void this.startGame(),
      onHamburgerClick: () => this.audioEngine.playUiClickSfx(),
    });
    this.menuOverlay.setDifficulty(this.difficulty);
    this.menuOverlay.setChartMode(this.settings.chartMode, false);
    this.menuOverlay.setAudioReady(null);
    void this.refreshVocalModelCacheHint();

    this.loadingOverlay = new LoadingOverlay({
      onCancel: () => this.cancelAnalysis(),
    });
    this.settingsModal = new SettingsModal(this.settings, {
      onChange: (next) => this.applySettings(next),
      onClose: () => this.closeSettings(),
    });
    this.hudOverlay = new HudOverlay({
      onExit: () => this.returnToMenu(),
      onTogglePause: () => this.togglePause(),
    });
    this.resultsOverlay = new ResultsOverlay({
      onReplay: () => this.replayChart(),
      onMenu: () => this.returnToMenu(),
    });

    this.uiRoot.append(
      this.menuOverlay.el,
      this.loadingOverlay.el,
      this.hudOverlay.el,
      this.resultsOverlay.el,
      this.settingsModal.el,
    );

    this.handleResize();
    window.addEventListener('resize', () => this.handleResize());

    // Clicking falling tiles in the main menu background shatters them!
    this.canvas.addEventListener('pointerdown', (e) => {
      if (this.screen !== 'menu') return;
      const rect = this.canvas.getBoundingClientRect();
      this.menuBg.handlePointerDown(e.clientX - rect.left, e.clientY - rect.top);
    });

    this.menuBg.init(this.viewportW, this.viewportH);
    this.lastFrameTime = performance.now();
    this.rafId = requestAnimationFrame((t) => this.loop(t));
  }

  private handleResize(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.viewportW = Math.max(320, window.innerWidth);
    this.viewportH = Math.max(320, window.innerHeight);

    this.canvas.width = Math.floor(this.viewportW * dpr);
    this.canvas.height = Math.floor(this.viewportH * dpr);
    this.canvas.style.width = `${this.viewportW}px`;
    this.canvas.style.height = `${this.viewportH}px`;

    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.geom = computeRoadGeometry(this.viewportW, this.viewportH);
    this.menuBg.resize(this.viewportW, this.viewportH);
  }

  private applySettings(next: Settings): void {
    this.settings = next;
    saveSettings(next);
    this.audioEngine.setVolume(next.volume);
    this.inputManager.setKeybinds(next.keybinds);
    this.appEl.classList.toggle('reduced-effects', next.reducedEffects);
  }

  private openSettings(): void {
    this.audioEngine.playUiClickSfx();
    this.settingsModal.open(this.settings);
  }

  private closeSettings(): void {
    this.audioEngine.playUiClickSfx();
    this.settingsModal.close();
  }

  private cycleDifficulty(): void {
    this.audioEngine.playUiClickSfx();
    const idx = DIFFICULTY_ORDER.indexOf(this.difficulty);
    this.difficulty = DIFFICULTY_ORDER[(idx + 1) % DIFFICULTY_ORDER.length];
    this.menuOverlay.setDifficulty(this.difficulty);
  }

  private toggleChartMode(): void {
    this.audioEngine.playUiClickSfx();
    const nextMode = this.settings.chartMode === 'vocal' ? 'full' : 'vocal';
    this.settings = { ...this.settings, chartMode: nextMode };
    saveSettings(this.settings);
    this.menuOverlay.setChartMode(nextMode, false);
    if (nextMode === 'vocal') {
      void this.refreshVocalModelCacheHint();
    }
  }

  private async refreshVocalModelCacheHint(): Promise<void> {
    if (this.settings.chartMode !== 'vocal') return;
    const cached = await isVocalModelCached();
    if (this.settings.chartMode === 'vocal') {
      this.menuOverlay.setChartMode('vocal', cached);
    }
  }

  private cancelAnalysis(): void {
    if (this.analysisAbort) {
      this.analysisAbort.abort();
      this.analysisAbort = null;
    }
    this.audioEngine.playUiClickSfx();
    this.setScreen('menu');
  }

  private async handleLoadUrl(url: string): Promise<void> {
    this.audioEngine.playUiClickSfx();
    this.menuOverlay.clearError();
    this.menuOverlay.setBusy(true, 'Загрузка и декодирование аудио по ссылке...');
    this.loadedAudio = null;
    this.menuOverlay.setAudioReady(null);

    try {
      const ctx = this.audioEngine.ensureContext();
      const loaded = await loadAudioFromUrl(url, ctx, { proxyUrl: this.settings.proxyUrl });
      this.loadedAudio = loaded;
      this.menuOverlay.setAudioReady(loaded.info);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Не удалось загрузить аудио по ссылке.';
      const showProxyBtn =
        err instanceof AudioLoadError &&
        (err.reason === 'proxy-required' || err.reason === 'cors' || err.reason === 'proxy-error');
      this.menuOverlay.setAudioReady(null);
      this.menuOverlay.showError(msg, showProxyBtn);
    } finally {
      this.menuOverlay.setBusy(false);
    }
  }

  private async handleLoadFile(file: File): Promise<void> {
    this.audioEngine.playUiClickSfx();
    this.menuOverlay.clearError();
    this.menuOverlay.setBusy(true, `Декодирование файла "${file.name}"...`);

    try {
      const ctx = this.audioEngine.ensureContext();
      const loaded = await loadAudioFromFile(file, ctx);
      this.loadedAudio = loaded;
      this.menuOverlay.setAudioReady(loaded.info);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Ошибка чтения аудиофайла.';
      this.menuOverlay.setAudioReady(null);
      this.menuOverlay.showError(msg);
    } finally {
      this.menuOverlay.setBusy(false);
    }
  }

  private async handleLoadDemo(): Promise<void> {
    this.audioEngine.playUiClickSfx();
    this.menuOverlay.clearError();
    this.menuOverlay.setBusy(true, 'Синтез встроенного 8-битного демо-трека...');

    try {
      this.audioEngine.ensureContext();
      const demo = await generateDemoTrack();
      this.loadedAudio = demo;
      this.menuOverlay.setAudioReady(demo.info);
    } catch {
      this.menuOverlay.setAudioReady(null);
      this.menuOverlay.showError('Не удалось создать встроенный демо-трек в этом браузере.');
    } finally {
      this.menuOverlay.setBusy(false);
    }
  }

  private setScreen(screen: ScreenState): void {
    this.screen = screen;
    this.menuOverlay.setVisible(screen === 'menu');
    this.loadingOverlay.setVisible(screen === 'loading');
    this.hudOverlay.setVisible(screen === 'playing');
    this.resultsOverlay.setVisible(screen === 'results');
    this.inputManager.setEnabled(screen === 'playing' && !this.paused);
  }

  private async startGame(): Promise<void> {
    if (!this.loadedAudio) return;
    this.audioEngine.playUiClickSfx();
    this.audioEngine.ensureContext();

    const mode = this.settings.chartMode;
    this.analysisAbort?.abort();
    const abortCtrl = new AbortController();
    this.analysisAbort = abortCtrl;

    this.setScreen('loading');
    this.loadingOverlay.start(
      this.loadedAudio.info.title,
      this.difficulty,
      mode,
      mode === 'vocal',
    );

    try {
      let chart: Chart;
      if (mode === 'vocal') {
        const stem = await separateVocalsInBrowser(
          this.loadedAudio.buffer,
          this.loadedAudio.info.trackId,
          (progress) => {
            if (!abortCtrl.signal.aborted) {
              this.loadingOverlay.update(progress);
            }
          },
          abortCtrl.signal,
        );
        if (abortCtrl.signal.aborted) return;

        void this.refreshVocalModelCacheHint();
        chart = await generateChartAsync(
          this.loadedAudio.buffer,
          this.loadedAudio.info,
          this.difficulty,
          (progress) => {
            if (!abortCtrl.signal.aborted) {
              this.loadingOverlay.update(progress);
            }
          },
          {
            mode: 'vocal',
            vocalMono: stem.vocalMono,
            vocalSampleRate: stem.sampleRate,
            vocalBackend: stem.backend,
          },
        );
      } else {
        chart = await generateChartAsync(
          this.loadedAudio.buffer,
          this.loadedAudio.info,
          this.difficulty,
          (progress) => {
            if (!abortCtrl.signal.aborted) {
              this.loadingOverlay.update(progress);
            }
          },
        );
      }

      if (abortCtrl.signal.aborted) return;
      this.analysisAbort = null;

      // Brief smooth beat so player can see 100% completion state
      await new Promise((r) => window.setTimeout(r, 180));
      if (this.screen !== 'loading') return;
      this.activeChart = chart;
      this.beginPlayback(chart, this.loadedAudio.buffer);
    } catch (err) {
      if (abortCtrl.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        return;
      }
      this.analysisAbort = null;
      this.setScreen('menu');
      const msg =
        err instanceof NoVocalsError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Не удалось проанализировать трек.';
      this.menuOverlay.showError(msg);
    }
  }

  private beginPlayback(chart: Chart, buffer: AudioBuffer): void {
    this.judge = new HitJudge(chart);
    this.highway.reset();
    this.sonyBg.reset();
    const coverTheme = this.loadedAudio?.info.coverTheme ?? null;
    this.sonyBg.setTheme(coverTheme);
    if (coverTheme) {
      this.appEl.style.setProperty('--hud-accent-1', `rgb(${coverTheme.railAccent.join(',')})`);
      this.appEl.style.setProperty('--hud-accent-2', `rgb(${coverTheme.dropAccent.join(',')})`);
    } else {
      this.appEl.style.removeProperty('--hud-accent-1');
      this.appEl.style.removeProperty('--hud-accent-2');
    }
    this.paused = false;
    this.endedHandled = false;
    this.lastTriggeredTransitionIdx = -1;
    this.hudOverlay.setPaused(false);
    this.hudOverlay.update(this.judge.stats, 0, chart.duration);
    this.setScreen('playing');

    this.audioEngine.play(buffer, () => {
      if (this.screen === 'playing' && !this.endedHandled) {
        this.finishTrack();
      }
    });
  }

  private replayChart(): void {
    if (!this.activeChart || !this.loadedAudio) return;
    this.audioEngine.playUiClickSfx();
    this.beginPlayback(this.activeChart, this.loadedAudio.buffer);
  }

  private togglePause(): void {
    if (this.screen !== 'playing') return;
    this.paused = !this.paused;
    if (this.paused) {
      this.audioEngine.pause();
    } else {
      this.audioEngine.resume();
    }
    this.hudOverlay.setPaused(this.paused);
    this.inputManager.setEnabled(!this.paused);
  }

  private returnToMenu(): void {
    this.audioEngine.stop();
    this.audioEngine.playUiClickSfx();
    this.appEl.style.removeProperty('--hud-accent-1');
    this.appEl.style.removeProperty('--hud-accent-2');
    this.paused = false;
    this.endedHandled = true;
    this.setScreen('menu');
  }

  private finishTrack(): void {
    if (this.endedHandled || !this.judge) return;
    this.endedHandled = true;
    this.audioEngine.stop();
    this.inputManager.setEnabled(false);
    this.resultsOverlay.show(this.judge.stats);
    this.setScreen('results');
  }

  private getJudgedTime(): number {
    return this.audioEngine.getCurrentTime() - this.settings.audioOffsetMs / 1000;
  }

  private handleLaneDown(lane: number): void {
    if (this.screen !== 'playing' || this.paused || !this.judge) return;
    this.judge.onLaneDown(lane, this.getJudgedTime());
    this.consumeJudgeFeedback();
  }

  private handleLaneUp(lane: number): void {
    if (this.screen !== 'playing' || this.paused || !this.judge) return;
    this.judge.onLaneUp(lane, this.getJudgedTime());
    this.consumeJudgeFeedback();
  }

  private consumeJudgeFeedback(): void {
    if (!this.judge) return;
    const fbs = this.judge.drainFeedback();
    if (fbs.length === 0) return;
    const spanHit = getRoadSpanAt(this.geom, 1);
    const roadLeft = this.geom.centerX - spanHit.halfWidth;
    const laneW = (spanHit.halfWidth * 2) / 4;

    for (const fb of fbs) {
      this.highway.addLaneFeedback(fb, this.geom, this.settings.reducedEffects);
      const lane = fb.lanes[0] ?? 0;
      const rx = roadLeft + (lane + 0.5) * laneW;
      if (fb.kind === 'miss') {
        this.audioEngine.playMissSfx();
        this.sonyBg.triggerGlitch(0.18);
      } else if (fb.kind === 'combo') {
        this.audioEngine.playComboTapSfx(1);
        this.sonyBg.addRipple(rx, this.geom.hitLineY, '#ffae42', fb.intensity);
      } else if (fb.kind === 'perfect' || fb.kind === 'good' || fb.kind === 'hold') {
        this.audioEngine.playHitSfx(fb.kind === 'perfect');
        this.sonyBg.addRipple(rx, this.geom.hitLineY, LANE_COLORS[lane], fb.intensity);
      }
    }
  }

  private loop(now: number): void {
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastFrameTime) / 1000));
    this.lastFrameTime = now;

    if (this.screen === 'menu' || this.screen === 'loading') {
      this.menuBg.update(dt);
      this.menuBg.render(this.ctx);
    } else if ((this.screen === 'playing' || this.screen === 'results') && this.activeChart && this.judge) {
      const bands = this.audioEngine.getRealtimeBands();
      const rawTime = this.audioEngine.getCurrentTime();
      const judgedTime = this.getJudgedTime();

      if (this.screen === 'playing' && !this.paused) {
        this.judge.update(judgedTime);
        this.consumeJudgeFeedback();
        this.hudOverlay.update(this.judge.stats, rawTime, this.activeChart.duration);

        if (rawTime >= this.activeChart.duration + 0.15 && !this.audioEngine.getPlaying()) {
          this.finishTrack();
        }
      }

      const dyn = this.computeDynamicVisualState(this.activeChart, judgedTime);

      this.sonyBg.update(dt, bands, this.settings.reducedEffects, dyn);
      this.highway.update(dt);

      const shake = this.highway.getShakeOffset(this.settings.reducedEffects);
      const dropZoom = this.highway.getDropZoom(this.settings.reducedEffects);
      this.ctx.save();
      if (dropZoom > 1.0005) {
        this.ctx.translate(this.geom.centerX, this.geom.horizonY);
        this.ctx.scale(dropZoom, dropZoom);
        this.ctx.translate(-this.geom.centerX, -this.geom.horizonY);
      }
      this.ctx.translate(shake.x, shake.y);

      this.sonyBg.render(
        this.ctx,
        this.viewportW,
        this.viewportH,
        this.geom.horizonY,
        bands,
        this.settings.reducedEffects,
        dyn,
      );

      const held = [0, 1, 2, 3].map((l) => this.inputManager.isLaneHeld(l));
      let beatEnergy = 0;
      const beats = this.activeChart.beats;
      if (beats && beats.length > 0) {
        // Binary search last beat <= judgedTime for exact beat pulse
        let lo = 0;
        let hi = beats.length - 1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (beats[mid] <= judgedTime) lo = mid + 1;
          else hi = mid - 1;
        }
        const prevBeat = hi >= 0 ? beats[hi] : beats[0];
        const nextBeat = lo < beats.length ? beats[lo] : prevBeat + 60 / Math.max(60, this.activeChart.bpm);
        const phase = Math.max(0, (judgedTime - prevBeat) / Math.max(0.1, nextBeat - prevBeat));
        beatEnergy = Math.exp(-phase * 4.5);
      } else {
        const beatPeriod = 60 / Math.max(60, this.activeChart.bpm);
        const beatPhase = ((rawTime - this.activeChart.beatOffset) % beatPeriod + beatPeriod) % beatPeriod;
        beatEnergy = Math.exp(-(beatPhase / beatPeriod) * 4.5);
      }

      this.highway.render(
        this.ctx,
        this.geom,
        this.activeChart,
        this.judge,
        judgedTime,
        held,
        this.settings.keybinds,
        beatEnergy,
        dyn,
        this.loadedAudio?.info.coverTheme,
        this.settings.reducedEffects,
        this.settings.laneIcons,
      );
      this.ctx.restore();
    }

    this.rafId = requestAnimationFrame((t) => this.loop(t));
  }

  private computeDynamicVisualState(
    chart: Chart,
    judgedTime: number,
  ): DynamicVisualState | undefined {
    if (!chart.sections || chart.sections.length === 0) {
      return undefined;
    }

    const sec = getSectionAtTime(chart.sections, judgedTime);
    const transitions = chart.transitions ?? [];

    let buildupProgress = 0;
    let upcomingKind: 'drop' | 'surge' | null = null;

    for (let i = 0; i < transitions.length; i++) {
      const tr = transitions[i];
      if (tr.kind === 'drop' || tr.kind === 'surge') {
        if (judgedTime >= tr.buildupStart && judgedTime < tr.time) {
          const span = Math.max(0.1, tr.time - tr.buildupStart);
          buildupProgress = Math.max(0, Math.min(1, (judgedTime - tr.buildupStart) / span));
          upcomingKind = tr.kind;
        }
        if (judgedTime >= tr.time && i > this.lastTriggeredTransitionIdx) {
          this.lastTriggeredTransitionIdx = i;
          // Fire drop shockwave + camera punch on drop or strong surge when crossing live
          if (
            this.screen === 'playing' &&
            !this.paused &&
            judgedTime - tr.time < 0.35 &&
            (tr.kind === 'drop' || tr.strength >= 0.65)
          ) {
            const impactStrength = tr.kind === 'drop' ? Math.max(0.65, tr.strength) : tr.strength * 0.65;
            this.highway.triggerDropImpact(impactStrength, this.settings.reducedEffects);
            this.sonyBg.triggerDropShockwave(
              this.viewportW * 0.5,
              this.geom.horizonY,
              impactStrength,
            );
          }
        }
      }
    }

    // Compute gap to next note for subtle visual breakdown return indicator
    let prevNoteEnd = 0;
    let nextNoteTime = chart.duration;
    const evs = chart.events;
    for (let i = 0; i < evs.length; i++) {
      const ev = evs[i];
      if (ev.time <= judgedTime) {
        const end = ev.time + ev.duration;
        if (end > prevNoteEnd) prevNoteEnd = end;
      } else {
        nextNoteTime = ev.time;
        break;
      }
    }

    return {
      active: true,
      sectionKind: upcomingKind ? 'buildup' : (sec?.kind ?? 'groove'),
      intensity: sec?.intensity ?? 0.5,
      tempoFeel: sec?.tempoFeel ?? 1,
      brightness: sec?.brightness ?? 0.5,
      buildupProgress,
      upcomingKind,
      timeToNextNote: Math.max(0, nextNoteTime - judgedTime),
      nextNoteGapSec: Math.max(0, nextNoteTime - prevNoteEnd),
    };
  }

  public destroy(): void {
    cancelAnimationFrame(this.rafId);
    this.inputManager.destroy();
    this.audioEngine.stop();
  }
}

new BeatZApp();
