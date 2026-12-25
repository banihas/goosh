import { describe, expect, it } from 'vitest';
import {
  CLIP_PAYLOAD_VERSION,
  ClipPayloadError,
  MAX_CLIP_MARKDOWN_CHARS,
  buildClipFragment,
  compressionSupported,
  decodeClipFragment,
  decodeClipPayload,
  encodeClipPayload,
  formatClipTags,
  hasClipFragment,
  normalizeClipPayload,
  normalizeClipTags,
  parseClipFragment,
  renderClipMarkdown,
  safeHttpUrl,
  serializeClipFrontmatter,
  splitClipTags,
  type ClipPayloadV1,
} from '@goosh/clip-format';

const basePayload: ClipPayloadV1 = {
  v: 1,
  title: 'Quiet Pages — a test',
  markdown: '# Heading\n\nHello **world** with café and 日本語.\n',
  url: 'https://example.com/articles/quiet-pages?x=1#frag',
  source: 'example.com',
  siteName: 'Example',
  author: 'Ada Lovelace',
  publishedAt: '2024-05-01T10:00:00.000Z',
  tags: ['Reading', '  #reading  ', 'café', '', 'a'.repeat(200)],
  clippedAt: '2026-12-25T08:00:00.000Z',
  selection: true,
};

async function expectClipError(
  promise: Promise<unknown>,
  code: string,
): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ClipPayloadError);
  expect((caught as ClipPayloadError).code).toBe(code);
}

describe('clip payload encode/decode', () => {
  it('round-trips unicode content with gzip when available and normalizes metadata', async () => {
    expect(compressionSupported()).toBe(true);
    const encoded = await encodeClipPayload(basePayload);
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    const payload = await decodeClipPayload(encoded);
    expect(payload).toEqual({
      v: 1,
      title: 'Quiet Pages — a test',
      markdown: basePayload.markdown,
      url: 'https://example.com/articles/quiet-pages?x=1#frag',
      source: 'example.com',
      siteName: 'Example',
      author: 'Ada Lovelace',
      publishedAt: '2024-05-01T10:00:00.000Z',
      tags: ['Reading', 'café', 'a'.repeat(64)],
      clippedAt: '2026-12-25T08:00:00.000Z',
      selection: true,
    });
    const fragment = `#clip=${encoded}`;
    expect(parseClipFragment(fragment)).toEqual({ encoded, compressed: true });
    expect(hasClipFragment(fragment)).toBe(true);
    await expect(decodeClipFragment(fragment)).resolves.toEqual(payload);
  });

  it('round-trips uncompressed z=0 fragments and preserves article mode defaults', async () => {
    const payload: ClipPayloadV1 = {
      v: 1,
      title: 'Plain',
      markdown: 'Line one.\n\nLine two.',
      clippedAt: '2026-12-25T08:00:00.000Z',
    };
    const built = await buildClipFragment(payload, { compress: false });
    expect(built.compressed).toBe(false);
    expect(built.fragment).toBe(`#clip=${built.encoded}&z=0`);
    expect(parseClipFragment(built.fragment)).toEqual({
      encoded: built.encoded,
      compressed: false,
    });
    const decoded = await decodeClipPayload(built.encoded, { compressed: false });
    expect(decoded).toEqual(payload);
    expect('selection' in decoded).toBe(false);
    expect(decoded.tags).toBeUndefined();
  });

  it('encodes large unicode Markdown compressed within caps', async () => {
    const payload: ClipPayloadV1 = {
      ...basePayload,
      markdown: `${'Knowledge graph notes. '.repeat(4000)}\n\n${'日本語のテキスト。'.repeat(2000)}`,
    };
    const encoded = await encodeClipPayload(payload);
    expect(encoded.length).toBeLessThan(1_000_000);
    const decoded = await decodeClipPayload(encoded);
    expect(decoded.markdown).toBe(payload.markdown);
  });

  it('rejects empty Markdown, wrong versions, wrong types, and oversized Markdown', async () => {
    await expectClipError(
      encodeClipPayload({ ...basePayload, markdown: '   \n\t ' }),
      'empty',
    );
    await expectClipError(
      encodeClipPayload({
        ...basePayload,
        v: 2 as unknown as 1,
      }),
      'unsupported-version',
    );
    await expectClipError(
      encodeClipPayload({
        ...basePayload,
        title: 5 as unknown as string,
      }),
      'invalid-field',
    );
    await expectClipError(
      encodeClipPayload({
        ...basePayload,
        tags: ['ok', 4 as unknown as string],
      }),
      'invalid-field',
    );
    await expectClipError(
      encodeClipPayload({
        ...basePayload,
        markdown: 'a'.repeat(MAX_CLIP_MARKDOWN_CHARS + 1),
      }),
      'too-large',
    );
    await expectClipError(
      encodeClipPayload({ ...basePayload, clippedAt: 'not-a-date' }),
      'invalid-field',
    );
  });

  it('rejects payloads whose encoded base64url exceeds the link cap', async () => {
    const markdown = '😀'.repeat(MAX_CLIP_MARKDOWN_CHARS / 2);
    expect(markdown.length).toBe(MAX_CLIP_MARKDOWN_CHARS);
    await expectClipError(
      encodeClipPayload({ ...basePayload, markdown }, { compress: false }),
      'too-large',
    );
  });

  it('rejects malformed base64, invalid gzip, bad JSON, and oversized fragment input', async () => {
    await expectClipError(decodeClipPayload(''), 'empty');
    await expectClipError(decodeClipPayload('not base64!'), 'invalid-encoding');
    await expectClipError(decodeClipPayload('A'), 'invalid-encoding');
    await expectClipError(decodeClipPayload('AAAA'), 'decompression');
    await expectClipError(
      decodeClipPayload(
        Buffer.from('{"v":1,"markdown":"x"}').toString('base64url'),
        { compressed: false },
      ),
      'invalid-field',
    );
    const invalidJson = Buffer.from('{broken').toString('base64url');
    await expectClipError(
      decodeClipPayload(invalidJson, { compressed: false }),
      'invalid-json',
    );
    const emptyPayload = Buffer.from(
      JSON.stringify({ v: 1, title: 'T', markdown: ' ', clippedAt: basePayload.clippedAt }),
    ).toString('base64url');
    await expectClipError(
      decodeClipPayload(emptyPayload, { compressed: false }),
      'empty',
    );
    expect(() => parseClipFragment(`#clip=${'A'.repeat(1_000_001)}`)).toThrow(
      ClipPayloadError,
    );
  });

  it('bounds decompression so gzip bombs cannot expand past the limit', async () => {
    const zeros = new Uint8Array(5_000_000);
    const compressed = new CompressionStream('gzip');
    const writer = compressed.writable.getWriter();
    const readPromise = new Response(compressed.readable).arrayBuffer();
    await writer.write(zeros);
    await writer.close();
    const gz = new Uint8Array(await readPromise);
    expect(gz.byteLength).toBeLessThan(50_000);
    const encoded = Buffer.from(gz).toString('base64url');
    await expectClipError(decodeClipPayload(encoded), 'too-large');
  });

  it('strips control characters and drops unsafe URLs on decode/normalize', () => {
    const payload = normalizeClipPayload({
      v: CLIP_PAYLOAD_VERSION,
      title: '  A\u0000\u001f  title  ',
      markdown: 'Hello\u0000 world\r\n\r\n<script>x</script>\u0007',
      url: 'javascript:alert(1)',
      source: 'data:text/html,<b>x</b>',
      siteName: ' Site\u0001 name ',
      clipsAt: 'ignored unknown field',
      clippedAt: '2026-12-25T08:00:00Z',
      selection: false,
    });
    expect(payload.title).toBe('A title');
    expect(payload.markdown).toBe('Hello world\n\n<script>x</script>');
    expect(payload.url).toBeUndefined();
    expect(payload.source).toBeUndefined();
    expect(payload.siteName).toBe('Site name');
    expect(payload.clippedAt).toBe('2026-12-25T08:00:00.000Z');
    expect(payload.selection).toBeUndefined();
    expect('clipsAt' in payload).toBe(false);
    expect(safeHttpUrl('http://user:pass@example.com/x')).toBeNull();
    expect(safeHttpUrl('ftp://example.com/x')).toBeNull();
    expect(safeHttpUrl('https://example.com/a b')).toBe('https://example.com/a%20b');
  });

  it('normalizes and splits tags with dedupe and caps', () => {
    expect(normalizeClipTags(['#One', ' one ', 'Two', '', 4, 'x'.repeat(80)])).toEqual([
      'One',
      'Two',
      'x'.repeat(64),
    ]);
    expect(splitClipTags('alpha, #beta,gamma, alpha')).toEqual(['alpha', 'beta', 'gamma']);
    expect(formatClipTags(['a', '#b', 'A'])).toBe('a, b');
    expect(parseClipFragment('#other=1')).toBeNull();
    expect(() => parseClipFragment('#clip=abc&z=2')).toThrow(ClipPayloadError);
  });
});

describe('clip Markdown frontmatter', () => {
  it('serializes deterministic safe frontmatter and rejects unsafe source URLs', () => {
    const markdown = renderClipMarkdown({
      title: 'A "quote" and\nnewline',
      markdown: '\n\nBody **text**.\n\n',
      clippedAt: '2026-12-25T08:00:00.000Z',
      url: 'https://example.com/page',
      tags: ['clip', 'reading', 'clip'],
      author: 'Ada',
      publishedAt: '2024-05-01T10:00:00.000Z',
    });
    expect(markdown).toBe(
      [
        '---',
        'title: "A \\"quote\\" and newline"',
        'source: "https://example.com/page"',
        'clipped: "2026-12-25T08:00:00.000Z"',
        'tags:',
        '  - "clip"',
        '  - "reading"',
        'author: "Ada"',
        'publishedAt: "2024-05-01T10:00:00.000Z"',
        '---',
        '',
        'Body **text**.',
        '',
      ].join('\n'),
    );
  });

  it('omits unsafe sources and writes empty tags arrays safely', () => {
    const frontmatter = serializeClipFrontmatter({
      title: 'No source',
      markdown: 'Body',
      clippedAt: '2026-12-25T08:00:00.000Z',
      url: 'javascript:alert(1)',
      source: 'data:text/html,x',
      tags: [],
    });
    expect(frontmatter).toBe(
      [
        '---',
        'title: "No source"',
        'clipped: "2026-12-25T08:00:00.000Z"',
        'tags: []',
        '---',
        '',
      ].join('\n'),
    );
    expect(frontmatter).not.toContain('javascript:');
  });
});
