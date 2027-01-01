import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AudioLoadError,
  classifyPlatform,
  detectStreamingPlatform,
  loadAudioFromUrl,
} from '../audio/audioLoader';
import {
  extractCoverThemeFromPixels,
  extractEmbeddedCoverFromBuffer,
} from '../audio/coverPalette';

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

  it('handles X-Track-Thumbnail header safely when thumbnail fetch fails', async () => {
    const fakeBytes = new Uint8Array(256).buffer;
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(fakeBytes, {
          status: 200,
          headers: {
            'Content-Type': 'audio/mp4',
            'X-Track-Title': encodeURIComponent('Track With Cover'),
            'X-Track-Thumbnail': encodeURIComponent('https://img.example.com/cover.jpg'),
          },
        }),
      )
      .mockResolvedValueOnce(new Response('Not found', { status: 404 }));

    const ctx = createMockAudioCtx(42, 44100);
    const loaded = await loadAudioFromUrl('https://soundcloud.com/artist/track', ctx, {
      proxyUrl: 'http://127.0.0.1:8787',
    });
    expect(loaded.info.title).toBe('Track With Cover');
    expect(loaded.info.coverTheme).toBeUndefined();
  });
});

function relLuminance([r, g, b]: [number, number, number]): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function makeSolidPixels(r: number, g: number, b: number, count = 64): Uint8ClampedArray {
  const arr = new Uint8ClampedArray(count * 4);
  for (let i = 0; i < count; i++) {
    arr[i * 4] = r;
    arr[i * 4 + 1] = g;
    arr[i * 4 + 2] = b;
    arr[i * 4 + 3] = 255;
  }
  return arr;
}

describe('coverPalette extraction & color-grading', () => {
  it('extracts hue-faithful themes with strictly dark bgTint luminance', () => {
    // 1. Vibrant red/orange cover
    const warm = extractCoverThemeFromPixels(makeSolidPixels(235, 78, 30), 8, 8);
    expect(warm.primary[0]).toBeGreaterThan(warm.primary[2]); // R > B
    expect(relLuminance(warm.bgTint)).toBeLessThanOrEqual(0.14);

    // 2. Emerald / cyan cover
    const cool = extractCoverThemeFromPixels(makeSolidPixels(24, 210, 170), 8, 8);
    expect(cool.primary[1]).toBeGreaterThan(cool.primary[0]); // G > R
    expect(relLuminance(cool.bgTint)).toBeLessThanOrEqual(0.14);

    // 3. Pure monochrome grayscale cover -> safe silver-teal fallback
    const mono = extractCoverThemeFromPixels(makeSolidPixels(140, 140, 140), 8, 8);
    expect(mono.primary).toEqual([76, 168, 192]);
    expect(relLuminance(mono.bgTint)).toBeLessThanOrEqual(0.14);
  });

  it('extracts embedded JPEG cover from synthetic ID3v2.3 APIC frame', async () => {
    const mime = new TextEncoder().encode('image/jpeg');
    const desc = new Uint8Array([0]); // empty ISO-8859-1 description null-terminated
    // Synthetic JPEG payload >= 32 bytes starting with 0xFF 0xD8
    const fakeJpeg = new Uint8Array(64);
    fakeJpeg[0] = 0xff;
    fakeJpeg[1] = 0xd8;
    fakeJpeg[2] = 0xff;
    fakeJpeg[3] = 0xe0;
    fakeJpeg[62] = 0xff;
    fakeJpeg[63] = 0xd9;

    const framePayloadLen = 1 + mime.length + 1 + 1 + desc.length + fakeJpeg.length;
    const tagSize = 10 + framePayloadLen;
    const buf = new Uint8Array(10 + tagSize);

    // ID3v2.3 header
    buf[0] = 0x49; // 'I'
    buf[1] = 0x44; // 'D'
    buf[2] = 0x33; // '3'
    buf[3] = 3; // version 2.3
    buf[4] = 0;
    buf[5] = 0;
    // Synchsafe tagSize
    buf[6] = (tagSize >> 21) & 0x7f;
    buf[7] = (tagSize >> 14) & 0x7f;
    buf[8] = (tagSize >> 7) & 0x7f;
    buf[9] = tagSize & 0x7f;

    // APIC frame header
    buf[10] = 0x41; // 'A'
    buf[11] = 0x50; // 'P'
    buf[12] = 0x49; // 'I'
    buf[13] = 0x43; // 'C'
    buf[14] = (framePayloadLen >>> 24) & 0xff;
    buf[15] = (framePayloadLen >>> 16) & 0xff;
    buf[16] = (framePayloadLen >>> 8) & 0xff;
    buf[17] = framePayloadLen & 0xff;

    let off = 20;
    buf[off++] = 0; // encoding ISO-8859-1
    buf.set(mime, off);
    off += mime.length;
    buf[off++] = 0; // mime terminator
    buf[off++] = 3; // picture type: front cover
    buf.set(desc, off);
    off += desc.length;
    buf.set(fakeJpeg, off);

    const blob = extractEmbeddedCoverFromBuffer(buf.buffer);
    expect(blob).not.toBeNull();
    expect(blob!.type).toBe('image/jpeg');
    const outBytes = new Uint8Array(await blob!.arrayBuffer());
    expect(outBytes[0]).toBe(0xff);
    expect(outBytes[1]).toBe(0xd8);
    expect(outBytes.length).toBe(fakeJpeg.length);
  });
});
