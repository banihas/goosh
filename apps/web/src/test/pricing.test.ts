import { describe, expect, it, vi } from 'vitest';
import type { TtsModel } from '../types';
import {
  ELEVENLABS_LIST_PRICE_AS_OF,
  describeModelCost,
  elevenLabsListPricing,
  formatModelCostShort,
  formatUsdAmount,
  modelPricingFor,
  parseCharacterCatalogPricing,
  parseElevenLabsCatalogPricing,
  parseOpenRouterSpeechPricing,
} from '../lib/tts/pricing';
import { loadModels } from '../lib/tts/providers';

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

describe('OpenRouter speech pricing parsing', () => {
  it('normalizes per-character catalog prices to USD per 1,000 characters', () => {
    const pricing = parseOpenRouterSpeechPricing({
      id: 'elevenlabs/eleven-v4',
      pricing: { prompt: '0.00008', completion: '0' },
    });
    expect(pricing).toEqual({
      kind: 'per-character',
      usdPer1000Characters: 0.08,
      source: 'catalog',
      provider: 'openrouter',
    });
  });

  it('parses per-second audio-generation pricing from completion', () => {
    const pricing = parseOpenRouterSpeechPricing({
      id: 'bytedance-seed/seed-audio-1-5',
      pricing: { prompt: '0', completion: '0.0025' },
    });
    expect(pricing).toEqual({
      kind: 'per-second',
      usdPerSecond: 0.0025,
      source: 'catalog',
      provider: 'openrouter',
    });
  });

  it('keeps token-priced models in per-million-token units', () => {
    const pricing = parseOpenRouterSpeechPricing({
      id: 'qwen/qwen-audio-3.1-tts-next',
      pricing: { prompt: '0.00000093', completion: '0.00000187' },
    });
    expect(pricing).toEqual({
      kind: 'per-token',
      usdPer1MInputTokens: 0.93,
      usdPer1MOutputTokens: 1.87,
      source: 'catalog',
      provider: 'openrouter',
    });
  });

  it('recognizes free models and returns null for missing or invalid pricing', () => {
    expect(
      parseOpenRouterSpeechPricing({
        id: 'fish-audio/s3-pro:free',
        pricing: { prompt: '0', completion: '0' },
      }),
    ).toEqual({
      kind: 'free',
      source: 'catalog',
      provider: 'openrouter',
    });
    expect(parseOpenRouterSpeechPricing({ id: 'm' })).toBeNull();
    expect(parseOpenRouterSpeechPricing({ id: 'm', pricing: null })).toBeNull();
    expect(
      parseOpenRouterSpeechPricing({
        pricing: { prompt: '-1', completion: '0' },
      }),
    ).toBeNull();
  });

  it('reads pricing from an endpoint record and display units', () => {
    expect(
      parseOpenRouterSpeechPricing({
        endpoints: [
          { pricing: { prompt: '0.00004', completion: '0' } },
        ],
      }),
    ).toMatchObject({
      kind: 'per-character',
      usdPer1000Characters: 0.04,
    });
    expect(
      parseOpenRouterSpeechPricing({
        display_pricing: [
          {
            sku_label: 'Characters',
            price: '0.00008',
            displayMultiplier: 1_000_000,
            unitLabel: '/M characters',
          },
        ],
      }),
    ).toMatchObject({
      kind: 'per-character',
      usdPer1000Characters: 0.08,
    });
    expect(
      parseOpenRouterSpeechPricing({
        display_pricing: [
          { sku_label: 'Characters', price: '80', unitLabel: '/M characters' },
        ],
      }),
    ).toMatchObject({
      kind: 'per-character',
      usdPer1000Characters: 0.08,
    });
  });
});

describe('character-rate catalog parsing', () => {
  it('handles per-character, per-1K and per-1M response shapes', () => {
    expect(
      parseCharacterCatalogPricing(
        { per_character: 0.00008 },
        'elevenlabs',
      ),
    ).toMatchObject({ usdPer1000Characters: 0.08 });
    expect(
      parseCharacterCatalogPricing(
        { price_per_1000_characters: 0.04 },
        'elevenlabs',
      ),
    ).toMatchObject({ usdPer1000Characters: 0.04 });
    expect(
      parseCharacterCatalogPricing(
        { pricing: { per_million_characters: 80 } },
        'elevenlabs',
      ),
    ).toMatchObject({ usdPer1000Characters: 0.08 });
    expect(parseElevenLabsCatalogPricing({ name: 'No pricing' })).toBeNull();
  });

  it('uses the dated ElevenLabs list price table for model ids and names', () => {
    const v4 = elevenLabsListPricing({ id: 'eleven_v4', name: 'Eleven v4' });
    expect(v4).toEqual({
      kind: 'per-character',
      usdPer1000Characters: 0.08,
      creditsPerCharacter: 1,
      source: 'list-price',
      provider: 'elevenlabs',
      asOf: ELEVENLABS_LIST_PRICE_AS_OF,
    });
    const flash = elevenLabsListPricing({
      id: 'eleven_flash_v2_5',
      name: 'Eleven Flash v2.5',
    });
    expect(flash).toMatchObject({
      usdPer1000Characters: 0.04,
      creditsPerCharacter: 0.5,
      source: 'list-price',
    });
    expect(
      elevenLabsListPricing({ id: 'unknown_model', name: 'Unknown' }),
    ).toBeNull();
  });

  it('prefers catalog pricing over the list table', () => {
    const model: TtsModel = {
      id: 'eleven_flash_v2_5',
      name: 'Eleven Flash v2.5',
      supportedVoices: [],
      supportedFormats: ['mp3'],
      pricing: {
        kind: 'per-character',
        usdPer1000Characters: 0.03,
        source: 'catalog',
        provider: 'elevenlabs',
      },
    };
    expect(modelPricingFor('elevenlabs', model)).toEqual(model.pricing);
    const fallback = modelPricingFor('elevenlabs', {
      ...model,
      pricing: undefined,
    });
    expect(fallback).toMatchObject({
      usdPer1000Characters: 0.04,
      source: 'list-price',
    });
  });
});

describe('model cost formatting and descriptions', () => {
  it('formats compact costs for every pricing kind', () => {
    expect(formatModelCostShort(null)).toBe('Price not listed');
    expect(
      formatModelCostShort({
        kind: 'free',
        source: 'catalog',
        provider: 'openrouter',
      }),
    ).toBe('Free');
    expect(
      formatModelCostShort({
        kind: 'per-character',
        usdPer1000Characters: 0.08,
        source: 'catalog',
        provider: 'openrouter',
      }),
    ).toBe('≈ $0.08 / 1K chars');
    expect(
      formatModelCostShort({
        kind: 'per-second',
        usdPerSecond: 0.0025,
        source: 'catalog',
        provider: 'openrouter',
      }),
    ).toBe('≈ $0.0025 / sec audio');
    expect(
      formatModelCostShort({
        kind: 'per-token',
        usdPer1MInputTokens: 0.93,
        usdPer1MOutputTokens: 1.87,
        source: 'catalog',
        provider: 'openrouter',
      }),
    ).toBe('≈ $0.93 / M input tokens + $1.87 / M audio tokens');
    expect(formatUsdAmount(0.00099)).toBe('$0.00099');
    expect(formatUsdAmount(10)).toBe('$10');
  });

  it('explains source, unit, credits and billing caveats accessibly', () => {
    const v4: TtsModel = {
      id: 'eleven_v4',
      name: 'Eleven v4',
      supportedVoices: [],
      supportedFormats: ['mp3'],
    };
    const elevenText = describeModelCost('elevenlabs', v4);
    expect(elevenText).toContain('$0.08 per 1,000 characters');
    expect(elevenText).toContain('ElevenLabs published API list price');
    expect(elevenText).toContain(ELEVENLABS_LIST_PRICE_AS_OF);
    expect(elevenText).toContain('1 credit per character');
    expect(elevenText).toContain('Actual billing');
    expect(elevenText).toContain('may differ');

    const tokenText = describeModelCost('openrouter', {
      id: 'qwen/qwen-audio-3.1-tts-next',
      name: 'Qwen TTS',
      pricing: {
        kind: 'per-token',
        usdPer1MInputTokens: 0.93,
        usdPer1MOutputTokens: 1.87,
        source: 'catalog',
        provider: 'openrouter',
      },
    });
    expect(tokenText).toContain('OpenRouter catalog pricing');
    expect(tokenText).toContain('per million input text tokens');
    expect(tokenText).toContain('per-character estimate is not shown');
    expect(tokenText).toContain('may differ');

    const unknownText = describeModelCost('openrouter', {
      id: 'unknown/model',
      name: 'Unknown model',
    });
    expect(unknownText).toContain('does not list a price');
    expect(unknownText).toContain('may differ');
  });
});

describe('loadModels pricing merge', () => {
  it('merges live OpenRouter speech catalog pricing by model id', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/audio/speech/models')) {
        return jsonResponse({
          data: [
            {
              id: 'elevenlabs/eleven-v4',
              name: 'ElevenLabs: Eleven v4',
              output_modalities: [
                {
                  type: 'speech',
                  supported_parameters: {
                    response_format: { values: ['mp3'] },
                    voice: { values: ['alloy'] },
                  },
                },
              ],
            },
          ],
        });
      }
      expect(url).toBe(
        'https://openrouter.ai/api/v1/models?output_modalities=speech',
      );
      return jsonResponse({
        data: [
          {
            id: 'elevenlabs/eleven-v4',
            pricing: { prompt: '0.00008', completion: '0' },
          },
        ],
      });
    }) as unknown as typeof fetch;

    const models = await loadModels('openrouter', 'or-key', fetchMock);
    expect(models).toHaveLength(1);
    expect(models[0].pricing).toEqual({
      kind: 'per-character',
      usdPer1000Characters: 0.08,
      source: 'catalog',
      provider: 'openrouter',
    });
  });

  it('keeps models usable when the OpenRouter pricing request fails', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/audio/speech/models')) {
        return jsonResponse({
          data: [
            {
              id: 'test/model',
              name: 'Test Model',
              output_modalities: [
                {
                  type: 'speech',
                  supported_parameters: {
                    response_format: { values: ['mp3'] },
                  },
                },
              ],
            },
          ],
        });
      }
      return new Response('nope', { status: 500 });
    }) as unknown as typeof fetch;

    const models = await loadModels('openrouter', 'or-key', fetchMock);
    expect(models.map((model) => model.id)).toEqual(['test/model']);
    expect(models[0].pricing).toBeUndefined();
  });

  it('adds the dated ElevenLabs list price to catalog models', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      expect(url).toBe('https://api.elevenlabs.io/v1/models');
      return jsonResponse([
        {
          model_id: 'eleven_flash_v2_5',
          name: 'Eleven Flash v2.5',
          can_do_text_to_speech: true,
        },
        {
          model_id: 'eleven_unknown',
          name: 'Eleven Unknown',
          can_do_text_to_speech: true,
        },
      ]);
    }) as unknown as typeof fetch;

    const models = await loadModels('elevenlabs', 'xi-key', fetchMock);
    expect(models[0].pricing).toMatchObject({
      kind: 'per-character',
      usdPer1000Characters: 0.04,
      source: 'list-price',
      asOf: ELEVENLABS_LIST_PRICE_AS_OF,
    });
    expect(models[1].pricing).toBeUndefined();
  });
});
