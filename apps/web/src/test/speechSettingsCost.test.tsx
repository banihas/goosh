// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_TTS_SETTINGS,
  type TtsModel,
} from '../types';
import { useAppStore } from '../state/store';
import { SpeechSettings } from '../components/SpeechSettings';
import { ELEVENLABS_LIST_PRICE_AS_OF } from '../lib/tts/pricing';

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

function setSpeechState(options: {
  providerId: 'openrouter' | 'elevenlabs';
  hasKey: boolean;
  models: TtsModel[];
  voices: Array<{ id: string; name: string }>;
}) {
  const current = useAppStore.getState();
  const tts = {
    ...DEFAULT_TTS_SETTINGS,
    providerId: options.providerId,
    modelId: String(options.models[0]?.id ?? ''),
    voiceId: options.voices[0]?.id ?? '',
  };
  useAppStore.setState({
    settings: {
      ...current.settings,
      ...DEFAULT_APP_SETTINGS,
      tts,
    },
    speech: {
      ...current.speech,
      loading: false,
      hasKey: options.hasKey,
      testing: false,
      loadingVoices: false,
      models: options.models,
      voices: options.voices,
      systemVoices: [],
      error: null,
      message: null,
      systemSpeechAvailable: false,
    },
  });
}

describe('SpeechSettings cloud preview and model costs', () => {
  const initial = useAppStore.getState();
  let container: HTMLDivElement;
  let root: Root | null = null;

  const renderSettings = () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    const mounted = createRoot(container);
    root = mounted;
    act(() => {
      mounted.render(createElement(SpeechSettings));
    });
    return container;
  };

  beforeEach(() => {
    useAppStore.setState(initial, true);
  });

  afterEach(() => {
    if (root) {
      const mounted = root;
      root = null;
      act(() => mounted.unmount());
    }
    container?.remove();
    useAppStore.setState(initial, true);
  });

  it('shows model cost labels and an enabled primary preview for OpenRouter', () => {
    setSpeechState({
      providerId: 'openrouter',
      hasKey: true,
      models: [
        {
          id: 'elevenlabs/eleven-v4',
          name: 'ElevenLabs: Eleven v4',
          supportedVoices: [{ id: 'nova', name: 'Nova' }],
          supportedFormats: ['mp3'],
          pricing: {
            kind: 'per-character',
            usdPer1000Characters: 0.08,
            source: 'catalog',
            provider: 'openrouter',
          },
        },
      ],
      voices: [{ id: 'nova', name: 'Nova' }],
    });

    const view = renderSettings();
    const modelSelect = view.querySelector('#speech-model-dropdown');
    const options = Array.from(view.querySelectorAll('#speech-model-dropdown option'));
    expect(options.map((option) => option.textContent)).toContain(
      'ElevenLabs: Eleven v4 — ≈ $0.08 / 1K chars',
    );
    expect(modelSelect?.getAttribute('aria-describedby')).toBe(
      'speech-model-cost-help',
    );
    expect(view.querySelector('#speech-model-cost-help')?.textContent).toContain(
      'OpenRouter catalog pricing',
    );
    expect(view.querySelector('#speech-model-cost-help')?.textContent).toContain(
      'Actual billing',
    );
    expect(view.querySelector('#speech-model-cost-help')?.textContent).toContain(
      'may differ',
    );
    const previewButton = view.querySelector(
      '#speech-cloud-voice ~ .voice-preview-btn, .voice-select-row .voice-preview-btn',
    ) as HTMLButtonElement | null;
    expect(previewButton).not.toBeNull();
    expect(previewButton?.getAttribute('aria-label')).toBe('Preview Nova');
    expect(previewButton?.disabled).toBe(false);
    expect(view.querySelector('#speech-primary-preview-help')).toBeNull();
  });

  it('disables the primary preview with missing-key guidance', () => {
    setSpeechState({
      providerId: 'openrouter',
      hasKey: false,
      models: [
        {
          id: 'test/model',
          name: 'Test Model',
          supportedVoices: [{ id: 'voice-1', name: 'Voice One' }],
          supportedFormats: ['mp3'],
          pricing: {
            kind: 'per-character',
            usdPer1000Characters: 0.02,
            source: 'catalog',
            provider: 'openrouter',
          },
        },
      ],
      voices: [{ id: 'voice-1', name: 'Voice One' }],
    });

    const view = renderSettings();
    const help = view.querySelector('#speech-primary-preview-help');
    expect(help?.textContent).toBe(
      'Add your OpenRouter API key to preview this voice.',
    );
    const previewButton = view.querySelector(
      '.voice-select-row .voice-preview-btn',
    ) as HTMLButtonElement | null;
    expect(previewButton?.disabled).toBe(true);
    expect(previewButton?.getAttribute('aria-label')).toBe(
      'Preview Voice One',
    );
    expect(previewButton?.getAttribute('aria-describedby')).toBe(
      'speech-primary-preview-help',
    );
  });

  it('shows dated ElevenLabs list prices and credit differences', () => {
    setSpeechState({
      providerId: 'elevenlabs',
      hasKey: true,
      models: [
        {
          id: 'eleven_flash_v2_5',
          name: 'Eleven Flash v2.5',
          supportedVoices: [],
          supportedFormats: ['mp3'],
        },
      ],
      voices: [{ id: 'v1', name: 'One' }],
    });

    const view = renderSettings();
    const options = Array.from(view.querySelectorAll('#speech-model-dropdown option'));
    expect(options.map((option) => option.textContent)).toContain(
      'Eleven Flash v2.5 — ≈ $0.04 / 1K chars',
    );
    const help = view.querySelector('#speech-model-cost-help')?.textContent ?? '';
    expect(help).toContain('ElevenLabs published API list price');
    expect(help).toContain(ELEVENLABS_LIST_PRICE_AS_OF);
    expect(help).toContain('0.5 credits per character');
    const previewButton = view.querySelector(
      '.voice-select-row .voice-preview-btn',
    );
    expect(previewButton?.getAttribute('aria-label')).toBe('Preview One');
  });
});
