import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AudioLoadError,
  classifyPlatform,
  detectStreamingPlatform,
  loadAudioFromUrl,
} from '../audio/audioLoader';

function createMockAudioCtx(duration = 32, sampleRate = 44100): AudioContext {
  return {
    decodeAudioData: vi.fn(async () => ({
      duration,
      sampleRate,
      numberOfChannels: 2,
      length: Math.floor(duration * sampleRate),
      getChannelData: () => new Float32Array(Math.floor(duration * sampleRate)),
    })),
  } as unknown as AudioContext;
}

describe('audioLoader platform classification & proxy flow', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('classifies YouTube/SoundCloud as proxy-extractable and Spotify/Yandex/VK as DRM', () => {
    expect(classifyPlatform('https://www.youtube.com/watch?v=jNQXAC9IVRw')).toEqual({
      kind: 'proxy',
      name: 'YouTube',
    });
    expect(classifyPlatform('https://youtu.be/jNQXAC9IVRw')).toEqual({
      kind: 'proxy',
      name: 'YouTube',
    });
    expect(classifyPlatform('https://soundcloud.com/artist/track')).toEqual({
      kind: 'proxy',
      name: 'SoundCloud',
    });
    expect(classifyPlatform('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT')).toEqual({
      kind: 'drm',
      name: 'Spotify',
    });
    expect(classifyPlatform('https://music.yandex.ru/album/1/track/2')).toEqual({
      kind: 'drm',
      name: 'Яндекс Музыка',
    });
    expect(detectStreamingPlatform('https://example.com/song.mp3')).toBeNull();
  });

  it('throws proxy-required error for YouTube when proxyUrl is empty', async () => {
    const ctx = createMockAudioCtx();
    await expect(
      loadAudioFromUrl('https://www.youtube.com/watch?v=jNQXAC9IVRw', ctx, { proxyUrl: '' }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof AudioLoadError && err.reason === 'proxy-required',
    );
  });

  it('throws streaming-drm error for Spotify even if proxyUrl is set', async () => {
    const ctx = createMockAudioCtx();
    await expect(
      loadAudioFromUrl('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT', ctx, {
        proxyUrl: 'http://127.0.0.1:8787',
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof AudioLoadError && err.reason === 'streaming-drm',
    );
  });

  it('fetches YouTube audio via configured proxy and reads X-Track-Title header', async () => {
    const fakeBytes = new Uint8Array(256).buffer;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(fakeBytes, {
        status: 200,
        headers: {
          'Content-Type': 'audio/mp4',
          'X-Track-Title': encodeURIComponent('Me at the zoo'),
        },
      }),
    );

    const ctx = createMockAudioCtx(19, 44100);
    const loaded = await loadAudioFromUrl('https://www.youtube.com/watch?v=jNQXAC9IVRw', ctx, {
      proxyUrl: 'http://127.0.0.1:8787/',
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      'http://127.0.0.1:8787/api/audio?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DjNQXAC9IVRw',
      { method: 'GET' },
    );
    expect(loaded.info.title).toBe('Me at the zoo');
    expect(loaded.info.duration).toBe(19);
    expect(loaded.info.sourceType).toBe('url');
  });
});
