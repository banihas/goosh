import { describe, expect, it } from 'vitest';
import {
  ClipPayloadError,
  MAX_CLIP_MARKDOWN_CHARS,
  buildClipFragment,
  decodeClipFragment,
  decodeClipPayload,
  encodeClipPayload,
  parseClipFragment,
  renderClipMarkdown,
  type ClipPayloadV1,
} from '../lib/clip/payload';

const sample: ClipPayloadV1 = {
  v: 1,
  title: 'Harbor Notes — 日本語',
  markdown: '# Harbor Notes\n\nA clipped paragraph with **café** and emoji 🌊.',
  url: 'https://example.com/articles/harbor',
  source: 'Example',
  siteName: 'Example',
  author: 'Ada',
  publishedAt: '2024-05-01T10:00:00.000Z',
  tags: ['#reading', 'clip'],
  clippedAt: '2026-12-25T08:00:00.000Z',
  selection: true,
};

describe('Goosh web clip payload module', () => {
  it('round-trips compressed and uncompressed fragments', async () => {
    const built = await buildClipFragment(sample);
    expect(built.compressed).toBe(true);
    expect(parseClipFragment(built.fragment)).toEqual({
      encoded: built.encoded,
      compressed: true,
    });
    const decoded = await decodeClipFragment(built.fragment);
    expect(decoded.title).toBe(sample.title);
    expect(decoded.markdown).toBe(sample.markdown);
    expect(decoded.tags).toEqual(['reading', 'clip']);
    expect(decoded.selection).toBe(true);

    const plain = await buildClipFragment(sample, { compress: false });
    expect(plain.compressed).toBe(false);
    expect(plain.fragment.endsWith('&z=0')).toBe(true);
    await expect(decodeClipFragment(plain.fragment)).resolves.toMatchObject({
      title: sample.title,
      markdown: sample.markdown,
    });
    await expect(
      decodeClipPayload(plain.encoded, { compressed: false }),
    ).resolves.toMatchObject({ title: sample.title });
  });

  it('rejects empty, oversized, malformed, and bomb payloads', async () => {
    await expect(
      encodeClipPayload({ ...sample, markdown: '  ' }),
    ).rejects.toMatchObject({ code: 'empty' });
    await expect(
      encodeClipPayload({
        ...sample,
        markdown: 'x'.repeat(MAX_CLIP_MARKDOWN_CHARS + 1),
      }),
    ).rejects.toBeInstanceOf(ClipPayloadError);
    expect(() => parseClipFragment(`#clip=${'A'.repeat(1_000_001)}`)).toThrow(
      /too large/i,
    );
    await expect(
      decodeClipPayload('@@not-base64@@'),
    ).rejects.toMatchObject({ code: 'invalid-encoding' });
    await expect(decodeClipFragment('#other=1')).rejects.toMatchObject({
      code: 'empty',
    });
    await expect(decodeClipPayload('AAAA')).rejects.toMatchObject({
      code: 'decompression',
    });

    const zeros = new Uint8Array(5_000_000);
    const compressed = new CompressionStream('gzip');
    const writer = compressed.writable.getWriter();
    const gzPromise = new Response(compressed.readable).arrayBuffer();
    await writer.write(zeros);
    await writer.close();
    const gz = await gzPromise;
    const encoded = Buffer.from(gz).toString('base64url');
    await expect(decodeClipPayload(encoded)).rejects.toMatchObject({
      code: 'too-large',
    });
  });

  it('renders Obsidian-compatible frontmatter with safe quoting', () => {
    const markdown = renderClipMarkdown({
      title: 'A "quoted"\ntitle',
      markdown: '# Body\n\nText.',
      clippedAt: '2026-12-25T08:00:00.000Z',
      url: 'https://example.com/page',
      tags: ['clip', 'reading'],
      author: 'Ada',
      publishedAt: '2024-05-01T10:00:00.000Z',
    });
    expect(markdown.startsWith('---\n')).toBe(true);
    expect(markdown).toContain('title: "A \\"quoted\\" title"\n');
    expect(markdown).toContain('source: "https://example.com/page"\n');
    expect(markdown).toContain('clipped: "2026-12-25T08:00:00.000Z"\n');
    expect(markdown).toContain('tags:\n  - "clip"\n  - "reading"\n');
    expect(markdown).toContain('author: "Ada"\n');
    expect(markdown).toContain('publishedAt: "2024-05-01T10:00:00.000Z"\n');
    expect(markdown.endsWith('---\n\n# Body\n\nText.\n')).toBe(true);
    const unsafe = renderClipMarkdown({
      title: 'No source',
      markdown: 'Body',
      clippedAt: '2026-12-25T08:00:00.000Z',
      url: 'javascript:alert(1)',
      tags: [],
    });
    expect(unsafe).not.toContain('javascript:');
    expect(unsafe).toContain('tags: []');
  });
});
