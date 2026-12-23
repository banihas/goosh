import type { TtsModel, TtsModelPricing, TtsProviderId } from '../../types';
import { ttsProviderLabel } from './settings';

/**
 * ElevenLabs does not expose per-character prices in /v1/models. These are
 * the published ElevenAPI text-to-speech list prices, checked on the date
 * below. ElevenLabs counts one credit per character for v4, v3 and
 * Multilingual v2, and 0.5 credits per character for Turbo, Flash and v3
 * Conversational; plan allowances and overages can change the effective
 * price. Update this table when ElevenLabs changes list pricing.
 */
export const ELEVENLABS_LIST_PRICE_AS_OF = '2026-12-23';

interface ElevenLabsListPrice {
  usdPer1000Characters: number;
  creditsPerCharacter: number;
}

const ELEVENLABS_LIST_PRICES: Record<string, ElevenLabsListPrice> = {
  elevenv4: { usdPer1000Characters: 0.08, creditsPerCharacter: 1 },
  v4: { usdPer1000Characters: 0.08, creditsPerCharacter: 1 },
  elevenv4turbo: { usdPer1000Characters: 0.04, creditsPerCharacter: 0.5 },
  v4turbo: { usdPer1000Characters: 0.04, creditsPerCharacter: 0.5 },
  elevenv3: { usdPer1000Characters: 0.08, creditsPerCharacter: 1 },
  v3: { usdPer1000Characters: 0.08, creditsPerCharacter: 1 },
  elevenv3conversational: { usdPer1000Characters: 0.04, creditsPerCharacter: 0.5 },
  v3conversational: { usdPer1000Characters: 0.04, creditsPerCharacter: 0.5 },
  v3conv: { usdPer1000Characters: 0.04, creditsPerCharacter: 0.5 },
  elevenmultilingualv2: { usdPer1000Characters: 0.08, creditsPerCharacter: 1 },
  multilingualv2: { usdPer1000Characters: 0.08, creditsPerCharacter: 1 },
  elevenflashv25: { usdPer1000Characters: 0.04, creditsPerCharacter: 0.5 },
  flashv25: { usdPer1000Characters: 0.04, creditsPerCharacter: 0.5 },
  eleventurbov25: { usdPer1000Characters: 0.04, creditsPerCharacter: 0.5 },
  turbov25: { usdPer1000Characters: 0.04, creditsPerCharacter: 0.5 },
  elevenflashv2: { usdPer1000Characters: 0.04, creditsPerCharacter: 0.5 },
  flashv2: { usdPer1000Characters: 0.04, creditsPerCharacter: 0.5 },
  eleventurbov2: { usdPer1000Characters: 0.04, creditsPerCharacter: 0.5 },
  turbov2: { usdPer1000Characters: 0.04, creditsPerCharacter: 0.5 },
};

const PER_CHARACTER_RATE_KEYS = [
  'per_character',
  'perCharacter',
  'price_per_character',
  'usd_per_character',
  'usdPerCharacter',
  'pricePerCharacter',
  'character_price',
];

const PER_1000_CHARACTER_RATE_KEYS = [
  'per_1000_characters',
  'per1000Characters',
  'price_per_1000_characters',
  'price_per_1k_characters',
  'usd_per_1000_characters',
  'usdPer1000Characters',
  'pricePer1000Characters',
];

const PER_1M_CHARACTER_RATE_KEYS = [
  'per_million_characters',
  'per_1m_characters',
  'per_1000000_characters',
  'perMillionCharacters',
  'per1MCharacters',
  'price_per_million_characters',
  'price_per_1m_characters',
  'usd_per_million_characters',
  'usdPer1MCharacters',
  'pricePerMillionCharacters',
];

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readNumber(
  record: Record<string, unknown>,
  keys: string[],
): number | undefined {
  for (const key of keys) {
    const raw = record[key];
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    if (typeof raw === 'string' && raw.trim()) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return undefined;
}

function roundRate(value: number): number {
  return Number(value.toPrecision(12));
}

function normalizeKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/** Published ElevenLabs list price for a model, or null when unknown. */
export function elevenLabsListPricing(
  model: Pick<TtsModel, 'id' | 'name'>,
): TtsModelPricing | null {
  for (const candidate of [model.id, model.name]) {
    if (!candidate) continue;
    const price = ELEVENLABS_LIST_PRICES[normalizeKey(candidate)];
    if (!price) continue;
    return {
      kind: 'per-character',
      usdPer1000Characters: price.usdPer1000Characters,
      creditsPerCharacter: price.creditsPerCharacter,
      source: 'list-price',
      provider: 'elevenlabs',
      asOf: ELEVENLABS_LIST_PRICE_AS_OF,
    };
  }
  return null;
}

function pricingFromPromptCompletion(
  prompt: number | undefined,
  completion: number | undefined,
  provider: TtsProviderId,
  source: 'catalog' | 'list-price',
  asOf?: string,
): TtsModelPricing | null {
  if (prompt === undefined && completion === undefined) return null;
  const p = prompt ?? 0;
  const c = completion ?? 0;
  if (p < 0 || c < 0) return null;
  if (p === 0 && c === 0) {
    return { kind: 'free', source, provider, ...(asOf ? { asOf } : {}) };
  }
  if (p > 0 && c === 0) {
    // OpenRouter reports character-priced speech models per character.
    return {
      kind: 'per-character',
      usdPer1000Characters: roundRate(p * 1000),
      source,
      provider,
      ...(asOf ? { asOf } : {}),
    };
  }
  if (p === 0 && c > 0) {
    // OpenRouter reports per-second audio generation models under completion.
    return {
      kind: 'per-second',
      usdPerSecond: c,
      source,
      provider,
      ...(asOf ? { asOf } : {}),
    };
  }
  // Both sides are priced: OpenRouter reports token rates, not per-character.
  return {
    kind: 'per-token',
    usdPer1MInputTokens: roundRate(p * 1_000_000),
    usdPer1MOutputTokens: roundRate(c * 1_000_000),
    source,
    provider,
    ...(asOf ? { asOf } : {}),
  };
}

function pricingFromDisplayUnits(
  item: Record<string, unknown>,
  provider: TtsProviderId,
): TtsModelPricing | null {
  const rawDisplay = item.display_pricing ?? item.displayPricing;
  if (!Array.isArray(rawDisplay)) return null;
  for (const entry of rawDisplay) {
    const record = asRecord(entry);
    if (!record) continue;
    const label = [record.sku_label, record.unitLabel, record.unit_label]
      .filter((value): value is string => typeof value === 'string')
      .join(' ');
    if (!/character/i.test(label)) continue;
    const price = readNumber(record, ['price', 'amount', 'value']);
    if (price === undefined) continue;
    if (price < 0) return null;
    const multiplier = readNumber(record, [
      'displayMultiplier',
      'display_multiplier',
      'multiplier',
    ]);
    let per1000: number;
    if (multiplier !== undefined && multiplier > 0) {
      // Catalog unit price * display multiplier gives the displayed unit,
      // which for speech models is per million characters.
      per1000 = (price * multiplier) / 1000;
    } else if (/\/\s*m(?:illion)?\b/i.test(label)) {
      per1000 = price / 1000;
    } else if (/\/\s*(?:1k|k)\b/i.test(label)) {
      per1000 = price;
    } else {
      per1000 = price * 1000;
    }
    per1000 = roundRate(per1000);
    if (per1000 === 0) {
      return { kind: 'free', source: 'catalog', provider };
    }
    return {
      kind: 'per-character',
      usdPer1000Characters: per1000,
      source: 'catalog',
      provider,
    };
  }
  return null;
}

/**
 * Parses OpenRouter speech pricing. Character-priced models report `prompt`
 * per character, per-second audio models report `completion` only, and
 * token-priced models report both fields per token. Missing pricing returns
 * null rather than a guess.
 */
export function parseOpenRouterSpeechPricing(
  raw: unknown,
  source: 'catalog' | 'list-price' = 'catalog',
): TtsModelPricing | null {
  const item = asRecord(raw);
  if (!item) return null;
  const candidates: Record<string, unknown>[] = [];
  const top = asRecord(item.pricing);
  if (top) candidates.push(top);
  if (Array.isArray(item.endpoints)) {
    for (const endpoint of item.endpoints) {
      const ep = asRecord(endpoint);
      const pricing = ep ? asRecord(ep.pricing) : null;
      if (pricing) candidates.push(pricing);
    }
  }
  let sawPricingFields = false;
  for (const candidate of candidates) {
    const prompt = readNumber(candidate, ['prompt']);
    const completion = readNumber(candidate, ['completion']);
    if (prompt !== undefined || completion !== undefined) {
      sawPricingFields = true;
      const parsed = pricingFromPromptCompletion(
        prompt,
        completion,
        'openrouter',
        source,
      );
      if (parsed) return parsed;
    }
  }
  if (sawPricingFields) return null;
  return pricingFromDisplayUnits(item, 'openrouter');
}

/**
 * Parses a provider catalog's explicit character-rate fields. Some catalogs
 * publish per-character rates, per-1K-character rates, or per-1M-character
 * rates; all are normalized to USD per 1,000 characters.
 */
export function parseCharacterCatalogPricing(
  raw: unknown,
  provider: TtsProviderId,
  source: 'catalog' | 'list-price' = 'catalog',
  asOf?: string,
): TtsModelPricing | null {
  const item = asRecord(raw);
  if (!item) return null;
  const candidates: Record<string, unknown>[] = [item];
  for (const nestedKey of ['pricing', 'price', 'cost']) {
    const nested = asRecord(item[nestedKey]);
    if (nested) candidates.push(nested);
  }
  for (const candidate of candidates) {
    const perCharacter = readNumber(candidate, PER_CHARACTER_RATE_KEYS);
    const per1000 = readNumber(candidate, PER_1000_CHARACTER_RATE_KEYS);
    const per1M = readNumber(candidate, PER_1M_CHARACTER_RATE_KEYS);
    let usdPer1000Characters: number | undefined;
    if (per1000 !== undefined) usdPer1000Characters = per1000;
    else if (per1M !== undefined) usdPer1000Characters = per1M / 1000;
    else if (perCharacter !== undefined) usdPer1000Characters = perCharacter * 1000;
    if (usdPer1000Characters === undefined) continue;
    if (usdPer1000Characters < 0) return null;
    usdPer1000Characters = roundRate(usdPer1000Characters);
    const dateFields = asOf ? { asOf } : {};
    if (usdPer1000Characters === 0) {
      return { kind: 'free', source, provider, ...dateFields };
    }
    return {
      kind: 'per-character',
      usdPer1000Characters,
      source,
      provider,
      ...dateFields,
    };
  }
  return null;
}

/** ElevenLabs catalog price when the API exposes one; the dated list table
 * otherwise belongs at the merge point (`loadModels`). */
export function parseElevenLabsCatalogPricing(
  raw: unknown,
): TtsModelPricing | null {
  return parseCharacterCatalogPricing(raw, 'elevenlabs');
}

export function modelPricingFor(
  provider: TtsProviderId,
  model: TtsModel,
): TtsModelPricing | null {
  if (model.pricing) return model.pricing;
  if (provider === 'elevenlabs') return elevenLabsListPricing(model);
  return null;
}

export function formatUsdAmount(amount: number): string {
  if (!Number.isFinite(amount)) return '—';
  if (amount === 0) return '$0';
  const abs = Math.abs(amount);
  let text: string;
  if (abs >= 1) text = amount.toFixed(2);
  else if (abs >= 0.01) text = amount.toFixed(3);
  else if (abs >= 0.0001) text = amount.toFixed(5);
  else text = amount.toPrecision(2);
  text = text.replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
  return `$${text}`;
}

/** Compact label used in the model picker and beside the selected model. */
export function formatModelCostShort(
  pricing: TtsModelPricing | null | undefined,
): string {
  if (!pricing) return 'Price not listed';
  if (pricing.kind === 'free') return 'Free';
  if (pricing.kind === 'per-character') {
    if (pricing.usdPer1000Characters === 0) return 'Free';
    return `≈ ${formatUsdAmount(pricing.usdPer1000Characters)} / 1K chars`;
  }
  if (pricing.kind === 'per-second') {
    if (pricing.usdPerSecond === 0) return 'Free';
    return `≈ ${formatUsdAmount(pricing.usdPerSecond)} / sec audio`;
  }
  if (
    pricing.usdPer1MInputTokens === 0 &&
    pricing.usdPer1MOutputTokens === 0
  ) {
    return 'Free';
  }
  return `≈ ${formatUsdAmount(pricing.usdPer1MInputTokens)} / M input tokens + ${formatUsdAmount(pricing.usdPer1MOutputTokens)} / M audio tokens`;
}

/** Full accessible explanation of the source, unit, and billing caveat. */
export function describeModelCost(
  provider: TtsProviderId,
  model: Pick<TtsModel, 'id' | 'name' | 'pricing'>,
): string {
  const providerLabel = ttsProviderLabel(provider);
  const pricing =
    model.pricing ??
    (provider === 'elevenlabs'
      ? elevenLabsListPricing({ id: model.id, name: model.name })
      : null);
  if (!pricing) {
    return `${providerLabel} does not list a price for ${model.name} in its catalog. Check ${providerLabel}'s pricing page before choosing this model; actual billing may differ.`;
  }
  const sourceLabel =
    pricing.source === 'catalog'
      ? `${providerLabel} catalog pricing`
      : `${providerLabel} published API list price${
          pricing.asOf ? ` checked ${pricing.asOf}` : ''
        }`;
  const billingNote =
    'Actual billing depends on your account, plan, discounts, and usage and may differ.';

  if (pricing.kind === 'free') {
    return `Listed as free by ${sourceLabel}. ${billingNote}`;
  }
  if (pricing.kind === 'per-character') {
    const credits =
      pricing.creditsPerCharacter !== undefined
        ? ` ElevenLabs counts ${pricing.creditsPerCharacter} credit${
            pricing.creditsPerCharacter === 1 ? '' : 's'
          } per character; included plan credits and overage rates determine your effective cost.`
        : '';
    return `Estimated at ${formatUsdAmount(pricing.usdPer1000Characters)} per 1,000 characters, from ${sourceLabel}.${credits} ${billingNote}`;
  }
  if (pricing.kind === 'per-second') {
    return `Estimated at ${formatUsdAmount(pricing.usdPerSecond)} per second of generated audio, from ${sourceLabel}. This model is priced by generated audio time, not by character, so a per-character estimate is not available. ${billingNote}`;
  }
  return `Token-priced at ${formatUsdAmount(pricing.usdPer1MInputTokens)} per million input text tokens and ${formatUsdAmount(pricing.usdPer1MOutputTokens)} per million output audio tokens, from ${sourceLabel}. A per-character estimate is not shown because it depends on tokenization and generated audio. ${billingNote}`;
}
