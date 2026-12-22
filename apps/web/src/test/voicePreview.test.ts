// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  previewCloudVoice,
  previewSystemVoice,
  stopVoicePreview,
  voicePreviewSample,
} from '../lib/tts/preview';

class FakeUtterance {
  text: string;
  rate = 1;
  pitch = 1;
  volume = 1;
  voice: SpeechSynthesisVoice | null = null;
  lang = '';
  onend: (() => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(text: string) {
    this.text = text;
  }
}

class FakeAudio {
  static instances: FakeAudio[] = [];
  src: string;
  currentTime = 0;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  play = vi.fn(async () => {});
  pause = vi.fn();

  constructor(src: string) {
    this.src = src;
    FakeAudio.instances.push(this);
  }
}

const rawVoices = [
  {
    name: 'Alice',
    lang: 'en-US',
    voiceURI: 'voice-a',
    localService: true,
    default: true,
  },
  {
    name: 'Bob',
    lang: 'en-GB',
    voiceURI: 'voice-b',
    localService: false,
    default: false,
  },
] as unknown as SpeechSynthesisVoice[];

const speak = vi.fn();
const cancel = vi.fn();
const fetchMock = vi.fn();
const createObjectURL = vi.fn(() => 'blob:voice-preview');
const revokeObjectURL = vi.fn();

function installMocks() {
  vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
  vi.stubGlobal('Audio', FakeAudio);
  Object.defineProperty(window, 'speechSynthesis', {
    configurable: true,
    value: {
      speak,
      cancel,
      getVoices: () => rawVoices,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    },
  });
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: createObjectURL,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: revokeObjectURL,
  });
}

beforeEach(() => {
  installMocks();
  FakeAudio.instances = [];
  speak.mockClear();
  cancel.mockClear();
  fetchMock.mockReset();
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  stopVoicePreview();
});

afterEach(() => {
  stopVoicePreview();
  vi.unstubAllGlobals();
});

describe('voice previews', () => {
  it('builds a short sample from the voice name', () => {
    expect(voicePreviewSample('Alice')).toBe('This is a sample of Alice.');
    expect(voicePreviewSample('  ')).toBe('This is a sample of this voice.');
  });

  it('speaks a device voice sample with the selected system voice', async () => {
    const started = previewSystemVoice({
      voiceId: 'voice-a',
      voiceName: 'Alice',
      speed: 1.25,
      pitch: 0.9,
    });

    expect(speak).toHaveBeenCalledTimes(1);
    const utterance = speak.mock.calls[0][0] as FakeUtterance;
    expect(utterance.text).toBe('This is a sample of Alice.');
    expect(utterance.voice).toBe(rawVoices[0]);
    expect(utterance.lang).toBe('en-US');
    expect(utterance.rate).toBe(1.25);
    expect(utterance.pitch).toBe(0.9);

    utterance.onend?.();
    await expect(started).resolves.toBeUndefined();
  });

  it('cancels the current device preview when another preview starts', async () => {
    const first = previewSystemVoice({
      voiceId: 'voice-a',
      voiceName: 'Alice',
    });
    const second = previewSystemVoice({
      voiceId: 'voice-b',
      voiceName: 'Bob',
    });

    expect(cancel).toHaveBeenCalledTimes(1);
    await expect(first).resolves.toBeUndefined();
    expect(speak).toHaveBeenCalledTimes(2);
    const secondUtterance = speak.mock.calls[1][0] as FakeUtterance;
    expect(secondUtterance.text).toBe('This is a sample of Bob.');
    expect(secondUtterance.voice).toBe(rawVoices[1]);
    expect(secondUtterance.lang).toBe('en-GB');

    secondUtterance.onend?.();
    await expect(second).resolves.toBeUndefined();
  });

  it('surfaces device speech errors', async () => {
    const started = previewSystemVoice({
      voiceId: 'voice-a',
      voiceName: 'Alice',
    });
    const utterance = speak.mock.calls[0][0] as FakeUtterance;
    const failure = Object.assign(new Event('error'), { error: 'not-allowed' });
    utterance.onerror?.(failure);
    await expect(started).rejects.toThrow('Browser speech was blocked');
  });

  it('synthesizes and plays a cloud voice sample with the selected model', async () => {
    fetchMock.mockImplementation(async () => ({
      ok: true,
      status: 200,
      headers: {
        get: (name: string) =>
          name.toLowerCase() === 'content-type' ? 'audio/mpeg' : null,
      },
      arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
    }));
    const fetchImpl = fetchMock as unknown as typeof fetch;
    const started = previewCloudVoice({
      providerId: 'openrouter',
      apiKey: 'or-key',
      model: {
        id: 'model-1',
        name: 'Model One',
        supportedVoices: [],
        supportedFormats: ['mp3'],
      },
      voice: { id: 'voice-1', name: 'Nova' },
      voiceName: 'Nova',
      fetchImpl,
    });

    await vi.waitFor(() => expect(FakeAudio.instances).toHaveLength(1));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://openrouter.ai/api/v1/audio/speech');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe(
      'Bearer or-key',
    );
    expect(JSON.parse(String(init.body))).toMatchObject({
      model: 'model-1',
      input: 'This is a sample of Nova.',
      voice: 'voice-1',
    });

    const audio = FakeAudio.instances[0];
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(audio.src).toBe('blob:voice-preview');
    expect(audio.play).toHaveBeenCalledTimes(1);

    audio.onended?.();
    await expect(started).resolves.toBeUndefined();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:voice-preview');
  });

  it('stops a playing cloud preview when a new preview starts', async () => {
    fetchMock.mockImplementation(async () => ({
      ok: true,
      status: 200,
      headers: {
        get: (name: string) =>
          name.toLowerCase() === 'content-type' ? 'audio/mpeg' : null,
      },
      arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
    }));
    const fetchImpl = fetchMock as unknown as typeof fetch;
    const model = {
      id: 'model-1',
      name: 'Model One',
      supportedVoices: [],
      supportedFormats: ['mp3'],
    };

    const first = previewCloudVoice({
      providerId: 'openrouter',
      apiKey: 'or-key',
      model,
      voice: { id: 'voice-1', name: 'Nova' },
      voiceName: 'Nova',
      fetchImpl,
    });
    await vi.waitFor(() => expect(FakeAudio.instances).toHaveLength(1));

    const second = previewCloudVoice({
      providerId: 'openrouter',
      apiKey: 'or-key',
      model,
      voice: { id: 'voice-2', name: 'Aria' },
      voiceName: 'Aria',
      fetchImpl,
    });
    await vi.waitFor(() => expect(FakeAudio.instances).toHaveLength(2));

    const firstAudio = FakeAudio.instances[0];
    const secondAudio = FakeAudio.instances[1];
    expect(firstAudio.pause).toHaveBeenCalledTimes(1);
    await expect(first).resolves.toBeUndefined();
    expect(secondAudio.play).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:voice-preview');

    secondAudio.onended?.();
    await expect(second).resolves.toBeUndefined();
  });

  it('reports provider errors for cloud previews', async () => {
    fetchMock.mockImplementation(async () => ({
      ok: false,
      status: 401,
      headers: {
        get: () => null,
      },
      text: async () => '',
      arrayBuffer: async () => new ArrayBuffer(0),
    }));
    const fetchImpl = fetchMock as unknown as typeof fetch;
    await expect(
      previewCloudVoice({
        providerId: 'openrouter',
        apiKey: 'bad-key',
        model: {
          id: 'model-1',
          name: 'Model One',
          supportedVoices: [],
          supportedFormats: ['mp3'],
        },
        voice: { id: 'voice-1', name: 'Nova' },
        voiceName: 'Nova',
        fetchImpl,
      }),
    ).rejects.toThrow(/Your OpenRouter API key is invalid or unauthorized/);
  });
});
