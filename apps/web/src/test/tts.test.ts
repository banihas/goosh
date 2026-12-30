import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_TEXT_FILTER,
  DEFAULT_TTS_SETTINGS,
  type StoredChapter,
  type TextFilterSettings,
} from '../types';
import { NarrationEngine } from '../lib/tts/engine';
import {
  splitSpeechUtterances,
  splitTextOffsets,
  sentenceSpans,
  wordBoundsAt,
} from '../lib/tts/sentence';
import { buildTtsSegments, ttsCacheKey } from '../lib/tts/chunking';
import {
  pronounceText,
  originalSpanForSpoken,
  originalStartForSpoken,
  spokenIndexForOriginalLocal,
} from '../lib/tts/pronunciation';
import {
  TtsInvalidKeyError,
  TtsProviderError,
  elevenLabsSynthesize,
  elevenLabsVoices,
  openRouterModels,
  openRouterSynthesize,
  throwTtsHttpError,
  timingFromAlignment,
} from '../lib/tts/providers';
import { resetGooshDb, getCachedAudio } from '../lib/storage';
import { synthesizeAndStore } from '../lib/tts/audioCache';

function chapter(text: string): StoredChapter {
  return {
    id: 'c1',
    documentId: 'b1',
    title: 'Chapter One',
    orderIndex: 0,
    startPage: 1,
    paragraphs: [
      {
        id: 'p1',
        documentId: 'b1',
        chapterId: 'c1',
        orderIndex: 0,
        kind: 'body',
        text,
        sourcePage: 1,
      },
    ],
  };
}

describe('narration target loading', () => {
  it('starts a resumed load at the target paragraph sentence or character offset', () => {
    const text = 'First sentence. Second sentence. Third sentence.';
    const chapters: StoredChapter[] = [
      {
        id: 'c1',
        documentId: 'b1',
        title: 'Chapter One',
        orderIndex: 0,
        startPage: 1,
        paragraphs: [
          {
            id: 'p1',
            documentId: 'b1',
            chapterId: 'c1',
            orderIndex: 0,
            kind: 'body',
            text,
            sourcePage: 1,
          },
        ],
      },
    ];
    const engine = new NarrationEngine({ onChange: () => undefined });
    engine.setSettings(DEFAULT_TTS_SETTINGS);
    const loadAt = (target: {
      sentenceIndex?: number;
      characterOffset?: number;
    }) => {
      engine.load({
        documentId: 'b1',
        bookTitle: 'Book',
        chapters,
        textFilter: DEFAULT_TEXT_FILTER,
        settings: DEFAULT_TTS_SETTINGS,
        resume: { chapterId: 'c1', paragraphId: 'p1', ...target },
      });
      return engine.state();
    };
    expect(
      loadAt({ characterOffset: text.indexOf('Second') }).sentenceText,
    ).toBe('Second sentence.');
    expect(loadAt({ characterOffset: text.indexOf('Third') }).activeRange).toMatchObject({
      paragraphId: 'p1',
      start: text.indexOf('Third'),
    });
    expect(loadAt({ sentenceIndex: 2 }).sentenceText).toBe('Third sentence.');
    expect(loadAt({ sentenceIndex: 99 }).sentenceText).toBe('Third sentence.');
  });
});

describe('sentence and chunk boundaries', () => {
  it('splits sentences with closing punctuation and trailing whitespace', () => {
    const spans = sentenceSpans('  Hello, world! "Next?"  Last');
    expect(spans.map((span) => '  Hello, world! "Next?"  Last'.slice(span.start, span.end))).toEqual([
      'Hello, world!',
      '"Next?"',
      'Last',
    ]);
  });

  it('chunks long text at sentence then word boundaries', () => {
    const text = `${'Sentence one. '.repeat(20)}${'word '.repeat(80)}`;
    const ranges = splitTextOffsets(text, 120);
    expect(ranges.length).toBeGreaterThan(1);
    for (const range of ranges) {
      expect(range.end - range.start).toBeLessThanOrEqual(120);
      expect(text.slice(range.start, range.end).trim().length).toBeGreaterThan(0);
    }
    expect(ranges.map((range) => text.slice(range.start, range.end)).join(' ').replace(/\s+/g, ' ').trim()).toBe(
      text.replace(/\s+/g, ' ').trim(),
    );
  });

  it('splits browser utterances at 180 chars without losing text', () => {
    const text = 'A sentence with some words. '.repeat(20);
    const chunks = splitSpeechUtterances(text, 80);
    expect(chunks.every((chunk) => chunk.end - chunk.start <= 80)).toBe(true);
    expect(chunks.map((chunk) => text.slice(chunk.start, chunk.end)).join(' ').replace(/\s+/g, ' ').trim()).toBe(
      text.trim(),
    );
  });

  it('finds whole word bounds with apostrophes and hyphens', () => {
    const text = "Don't stop—state-of-the-art work!";
    const bounds = wordBoundsAt(text, text.indexOf('state'));
    expect(text.slice(bounds!.start, bounds!.end)).toBe('state-of-the-art');
  });
});

describe('pronunciation rules', () => {
  it('replaces whole words case-insensitively and preserves punctuation', () => {
    const result = pronounceText('The quay, Quay! said the quays.', [
      { id: '1', source: 'quay', replacement: 'key', enabled: true },
    ]);
    expect(result.text).toBe('The key, key! said the quays.');
    expect(result.replacementCount).toBe(2);
    const spokenIndex = result.text.indexOf('key,');
    expect(originalStartForSpoken(result, spokenIndex)).toBe(4);
    expect(originalSpanForSpoken(result, spokenIndex, spokenIndex + 3)).toEqual({
      start: 4,
      end: 8,
    });
    expect(spokenIndexForOriginalLocal(result, 4)).toBe(4);
  });

  it('matches multi-word phrases only across whitespace and respects disabled entries', () => {
    const entries = [
      { id: '1', source: 'new york', replacement: 'Newark', enabled: true },
      { id: '2', source: 'goosh', replacement: 'gush', enabled: false },
    ];
    expect(pronounceText('New York, new-york, Goosh', entries).text).toBe(
      'Newark, new-york, Goosh',
    );
  });
});

describe('TTS segment building and cache keys', () => {
  it('chunks paragraphs up to 1200 chars and applies Text Filter output', () => {
    const long = `${'Alpha beta gamma delta. '.repeat(80)}`;
    const chapters = [chapter(long)];
    const segments = buildTtsSegments('b1', chapters, DEFAULT_TEXT_FILTER);
    expect(segments.length).toBeGreaterThan(1);
    for (const segment of segments) {
      expect(segment.text.length).toBeLessThanOrEqual(1200);
      expect(segment.paragraphId).toBe('p1');
    }
    const filter: TextFilterSettings = {
      ...DEFAULT_TEXT_FILTER,
      skipRoundBrackets: true,
    };
    const filtered = buildTtsSegments(
      'b1',
      [chapter('Keep this (skip this) text.')],
      filter,
    );
    expect(filtered.map((segment) => segment.text).join(' ')).toBe('Keep this text.');
  });

  it('builds a SHA-256 cache key that changes with provider, voice, speed, pitch and text', async () => {
    const base = {
      providerId: 'openrouter',
      modelId: 'model-a',
      voiceId: 'voice-a',
      speed: 1,
      pitch: 1,
      text: 'Hello world.',
    };
    const key = await ttsCacheKey(base);
    expect(key).toHaveLength(64);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(await ttsCacheKey(base)).toBe(key);
    expect(await ttsCacheKey({ ...base, voiceId: 'voice-b' })).not.toBe(key);
    expect(await ttsCacheKey({ ...base, providerId: 'elevenlabs' })).not.toBe(key);
    expect(await ttsCacheKey({ ...base, speed: 1.5 })).not.toBe(key);
    expect(await ttsCacheKey({ ...base, pitch: 1.2 })).not.toBe(key);
    expect(await ttsCacheKey({ ...base, text: 'Hello world!' })).not.toBe(key);
  });
});

describe('cloud provider HTTP contracts', () => {
  it('loads OpenRouter speech models and filters for MP3 support', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe('https://openrouter.ai/api/v1/audio/speech/models');
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer or-key');
      expect((init?.headers as Record<string, string>)['X-Title']).toBe('Goosh');
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'voice-model',
              name: 'Voice Model',
              output_modalities: [
                {
                  type: 'speech',
                  supported_parameters: {
                    response_format: { values: ['mp3', 'wav'] },
                    voice: { values: ['alloy', { id: 'echo', name: 'Echo' }] },
                    speed: { min: 0.5, max: 2 },
                  },
                },
              ],
            },
            {
              id: 'no-mp3',
              output_modalities: [
                { type: 'speech', supported_parameters: { response_format: { values: ['wav'] } } },
              ],
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;
    const models = await openRouterModels('or-key', fetchMock);
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({
      id: 'voice-model',
      name: 'Voice Model',
      minSpeed: 0.5,
      maxSpeed: 2,
    });
    expect(models[0].supportedVoices).toEqual([
      { id: 'alloy', name: 'alloy' },
      { id: 'echo', name: 'Echo' },
    ]);
  });

  it('synthesizes OpenRouter MP3 with exact body and rejects non-audio JSON', async () => {
    let captured: Record<string, unknown> | null = null;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      captured = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(new Uint8Array([0x49, 0x44, 0x33, 1, 2, 3]), {
        status: 200,
        headers: { 'content-type': 'audio/mpeg' },
      });
    }) as unknown as typeof fetch;
    const result = await openRouterSynthesize({
      apiKey: 'or-key',
      model: {
        id: 'voice-model',
        name: 'Voice Model',
        supportedVoices: [],
        supportedFormats: ['mp3'],
        minSpeed: 0.25,
        maxSpeed: 4,
      },
      voice: { id: 'alloy', name: 'Alloy' },
      text: 'Hello.',
      fetchImpl: fetchMock,
    });
    expect(captured).toEqual({
      model: 'voice-model',
      input: 'Hello.',
      response_format: 'mp3',
      voice: 'alloy',
      speed: 1,
    });
    expect(result.audioBytes.byteLength).toBe(6);
    expect(result.timing).toBeNull();

    const jsonFetch = vi.fn(async () =>
      new Response(JSON.stringify({ error: { message: 'bad voice' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ) as unknown as typeof fetch;
    await expect(
      openRouterSynthesize({
        apiKey: 'or-key',
        model: {
          id: 'm',
          name: 'M',
          supportedVoices: [],
          supportedFormats: ['mp3'],
        },
        voice: null,
        text: 'Hi',
        fetchImpl: jsonFetch,
      }),
    ).rejects.toThrow('OpenRouter did not return audio. bad voice');
  });

  it('synthesizes ElevenLabs with timestamps and paginates voices', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/v2/voices')) {
        expect((init?.headers as Record<string, string>)['xi-api-key']).toBe('xi-key');
        if (url.includes('page_token=two')) {
          return new Response(
            JSON.stringify({
              voices: [{ voice_id: 'v2', name: 'Two' }],
              has_more: false,
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            voices: [{ voice_id: 'v1', name: 'One' }],
            has_more: true,
            next_page_token: 'two',
          }),
          { status: 200 },
        );
      }
      expect(url).toBe(
        'https://api.elevenlabs.io/v1/text-to-speech/v1/with-timestamps?output_format=mp3_44100_128',
      );
      expect(JSON.parse(String(init?.body))).toEqual({
        text: 'Hello.',
        model_id: 'eleven_model',
      });
      return new Response(
        JSON.stringify({
          audio_base64: btoa('abc'),
          alignment: {
            characters: ['H', 'e'],
            character_start_times_seconds: [0, 0.1],
            character_end_times_seconds: [0.1, 0.2],
          },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const voices = await elevenLabsVoices('xi-key', fetchMock);
    expect(voices.map((voice) => voice.id)).toEqual(['v1', 'v2']);

    const result = await elevenLabsSynthesize({
      apiKey: 'xi-key',
      model: {
        id: 'eleven_model',
        name: 'Eleven',
        supportedVoices: [],
        supportedFormats: ['mp3'],
      },
      voice: { id: 'v1', name: 'One' },
      text: 'Hello.',
      fetchImpl: fetchMock,
    });
    expect(new Uint8Array(result.audioBytes)).toEqual(
      new Uint8Array([97, 98, 99]),
    );
    expect(result.timing).toEqual({
      characters: ['H', 'e'],
      startMs: [0, 100],
      endMs: [100, 200],
    });
  });

  it('maps HTTP errors with plain-language copy and redacts keys', () => {
    expect(() =>
      throwTtsHttpError('OpenRouter', 401, '', new Headers(), 'or-key'),
    ).toThrow(TtsInvalidKeyError);
    expect(() =>
      throwTtsHttpError('ElevenLabs', 429, '', new Headers({ 'retry-after': '7' }), 'xi-key'),
    ).toThrow('ElevenLabs rate limit reached. Try again in 7 seconds.');
    try {
      throwTtsHttpError(
        'OpenRouter',
        500,
        JSON.stringify({ error: { message: 'boom or-key' } }),
        new Headers(),
        'or-key',
      );
    } catch (error) {
      expect(error).toBeInstanceOf(TtsProviderError);
      expect((error as Error).message).toContain('boom [redacted]');
    }
    expect(timingFromAlignment({ characters: ['a'], character_start_times_seconds: [0] })).toBeNull();
  });

  it('caches synthesized clips in IndexedDB and reuses them without network', async () => {
    await resetGooshDb();
    const fetchMock = vi.fn(async () =>
      new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: { 'content-type': 'audio/mpeg' },
      }),
    ) as unknown as typeof fetch;
    const segments = buildTtsSegments('b1', [chapter('Hello there.')], DEFAULT_TEXT_FILTER);
    const request = {
      documentId: 'b1',
      providerId: 'openrouter' as const,
      apiKey: 'or-key',
      model: {
        id: 'm',
        name: 'M',
        supportedVoices: [],
        supportedFormats: ['mp3'],
      },
      voice: { id: 'v', name: 'V' },
      segment: segments[0],
      cacheKey: 'cache-test-key',
      spokenText: 'Hello there.',
      speed: 1,
      pitch: 1,
      fetchImpl: fetchMock,
    };
    const first = await synthesizeAndStore(request);
    expect(first.cached).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const stored = await getCachedAudio('cache-test-key');
    expect(stored?.bytes).toBe(4);
    const second = await synthesizeAndStore(request);
    expect(second.cached).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
