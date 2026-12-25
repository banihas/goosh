import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import manifest from '../public/manifest.json';

const root = fileURLToPath(new URL('..', import.meta.url));

describe('Goosh Web Clipper manifest and pages', () => {
  it('requests only least-privilege MV3 permissions with no host access or content scripts', () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.name).toBe('Goosh Web Clipper');
    expect(manifest.version).toBe('0.1.0');
    expect(manifest.permissions).toEqual(['activeTab', 'scripting', 'storage']);
    expect('host_permissions' in manifest).toBe(false);
    expect('optional_host_permissions' in manifest).toBe(false);
    expect('content_scripts' in manifest).toBe(false);
    expect('background' in manifest).toBe(false);
    expect('web_accessible_resources' in manifest).toBe(false);
    expect(manifest.action.default_popup).toBe('popup.html');
    expect(manifest.options_ui.page).toBe('options.html');
    expect(manifest.action.default_icon).toEqual({
      16: 'icons/icon-16.png',
      32: 'icons/icon-32.png',
      48: 'icons/icon-48.png',
      128: 'icons/icon-128.png',
    });
    for (const icon of Object.values(manifest.icons)) {
      expect(icon).toMatch(/^icons\/icon-\d+\.png$/);
    }
    expect(JSON.stringify(manifest)).not.toMatch(/https?:\/\//);
  });

  it('keeps extension pages free of inline scripts and remote assets', () => {
    for (const file of ['popup.html', 'options.html']) {
      const html = readFileSync(`${root}/${file}`, 'utf8');
      expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
      expect(html).not.toMatch(/\son[a-z]+\s*=/i);
      expect(html).not.toMatch(/(?:src|href)\s*=\s*["']https?:\/\//i);
      expect(html).not.toMatch(/<style\b/i);
      expect(html).not.toMatch(/\sstyle\s*=/i);
    }
  });

  it('does not contain eval or remote code references in source', () => {
    const files = [
      'src/popup.ts',
      'src/options.ts',
      'src/extract.ts',
      'src/extractor-global.ts',
      'src/settings.ts',
      'src/storage.ts',
      'src/popupLogic.ts',
    ];
    for (const file of files) {
      const source = readFileSync(`${root}/${file}`, 'utf8');
      expect(source, file).not.toMatch(/\beval\s*\(/);
      expect(source, file).not.toMatch(/\bnew\s+Function\s*\(/);
      expect(source, file).not.toMatch(/https?:\/\/[^'"`\s]+\.(?:js|css)/);
      expect(source, file).not.toMatch(/importScripts|XMLHttpRequest|sendBeacon/);
    }
  });
});
