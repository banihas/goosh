import { extractClip, type ClipMode } from './extract';

/**
 * Injected on demand via chrome.scripting.executeScript({ files: [...] }) in
 * the isolated world of the active tab. Exposes one synchronous function that
 * extracts the current selection or article and returns a plain object.
 */
Object.defineProperty(globalThis, '__gooshExtractClip', {
  configurable: true,
  writable: true,
  value: (mode: ClipMode) =>
    extractClip(
      document,
      window.getSelection(),
      mode === 'article' ? 'article' : 'selection',
    ),
});

export const GOOSH_CLIP_EXTRACTOR = true;
