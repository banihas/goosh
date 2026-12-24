import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  isSafeImageSrc,
  isSafeLinkHref,
  parseMarkdownBlocks,
  parseMarkdownInline,
} from '../lib/markdown';
import { MarkdownPreview } from '../components/MarkdownPreview';

describe('Markdown block parser', () => {
  it('covers headings, paragraphs, lists, quotes, code fences, tables, and rules', () => {
    const blocks = parseMarkdownBlocks(
      [
        '# Heading',
        '',
        'A paragraph with **bold** text.',
        '',
        '> quoted line',
        '',
        '- one',
        '- two',
        '',
        '1. first',
        '2. second',
        '',
        '- [x] done',
        '- [ ] todo',
        '',
        '```ts',
        'const value = 1;',
        '```',
        '',
        '| Name | Value |',
        '| --- | :---: |',
        '| A | 1 |',
        '',
        '---',
      ].join('\n'),
    );
    expect(blocks.map((block) => block.type)).toEqual([
      'heading',
      'paragraph',
      'blockquote',
      'list',
      'list',
      'list',
      'code',
      'table',
      'hr',
    ]);
    const code = blocks.find((block) => block.type === 'code');
    expect(code).toMatchObject({ language: 'ts', text: 'const value = 1;' });
    const table = blocks.find((block) => block.type === 'table');
    expect(table).toMatchObject({
      headers: ['Name', 'Value'],
      align: [null, 'center'],
      rows: [['A', '1']],
    });
    const tasks = blocks.filter((block) => block.type === 'list')[2];
    expect(tasks).toMatchObject({
      ordered: false,
      items: [
        { text: 'done', checked: true },
        { text: 'todo', checked: false },
      ],
    });
  });

  it('parses inline emphasis, code, links, images, and breaks', () => {
    const tokens = parseMarkdownInline(
      '**strong** *em* `code` ~~gone~~ [site](https://example.com) ![alt](https://example.com/a.png)  \nnext',
    );
    expect(tokens.map((token) => token.type)).toEqual([
      'strong',
      'text',
      'emphasis',
      'text',
      'code',
      'text',
      'strike',
      'text',
      'link',
      'text',
      'image',
      'text',
      'break',
      'text',
    ]);
  });
});

describe('Markdown preview safety', () => {
  it('renders common syntax as React elements with safe URLs', () => {
    const html = renderToStaticMarkup(
      createElement(MarkdownPreview, {
        markdown: [
          '# Title',
          '',
          '**bold** and *em* and `code` and ~~gone~~',
          '',
          '- [x] done',
          '- [ ] todo',
          '',
          '| A | B |',
          '| --- | --- |',
          '| 1 | 2 |',
          '',
          '[safe](https://example.com) [bad](javascript:alert(1))',
          '',
          '![ok](https://example.com/a.png) ![bad](javascript:alert(1))',
        ].join('\n'),
      }),
    );
    expect(html).toContain('<h1>Title</h1>');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<em>em</em>');
    expect(html).toContain('<code class="md-inline-code">code</code>');
    expect(html).toContain('<del>gone</del>');
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('<th>A</th>');
    expect(html).toContain('<td>1</td>');
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('src="https://example.com/a.png"');
    expect(html).not.toContain('javascript:');
  });

  it('escapes raw HTML and rejects unsafe link and image URLs', () => {
    const html = renderToStaticMarkup(
      createElement(MarkdownPreview, {
        markdown: [
          '<script>alert("xss")</script>',
          '',
          '<img src=x onerror="alert(1)">',
          '',
          '[click](javascript:alert(2))',
          '',
          '![pixel](data:image/svg+xml;base64,AAAA)',
        ].join('\n'),
      }),
    );
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&lt;img src=x onerror=');
    expect(html).not.toContain('onerror="alert');
    expect(html).toContain('md-link-blocked');
    expect(html).toContain('md-image-blocked');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('data:image/svg+xml');
  });

  it('validates safe URL helpers', () => {
    expect(isSafeLinkHref('https://example.com')).toBe(true);
    expect(isSafeLinkHref('mailto:ada@example.com')).toBe(true);
    expect(isSafeLinkHref('/reader/book-1')).toBe(true);
    expect(isSafeLinkHref('javascript:alert(1)')).toBe(false);
    expect(isSafeLinkHref('data:text/html,<script>')).toBe(false);
    expect(isSafeLinkHref('//evil.example')).toBe(false);
    expect(isSafeLinkHref('java\nscript:alert(1)')).toBe(false);
    expect(isSafeImageSrc('https://example.com/a.png')).toBe(true);
    expect(isSafeImageSrc('data:image/png;base64,AAAA')).toBe(true);
    expect(isSafeImageSrc('javascript:alert(1)')).toBe(false);
    expect(isSafeImageSrc('data:image/svg+xml;base64,AAAA')).toBe(false);
  });
});
