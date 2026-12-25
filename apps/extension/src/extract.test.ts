// @vitest-environment jsdom
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { ClipExtractionError, extractClip } from './extract';

function load(
  html: string,
  url = 'https://example.com/articles/sample',
): { dom: JSDOM; doc: Document; selection: Selection } {
  const dom = new JSDOM(`<!doctype html><html><head><meta charset="utf-8"></head><body>${html}</body></html>`, {
    url,
  });
  const doc = dom.window.document as unknown as Document;
  const selection = dom.window.getSelection() as unknown as Selection;
  return { dom, doc, selection };
}

function selectElement(selection: Selection, element: Element): void {
  const range = element.ownerDocument.createRange();
  range.selectNodeContents(element);
  selection.removeAllRanges();
  selection.addRange(range);
}

describe('selection clipping', () => {
  it('converts a selected fragment into conservative Markdown', () => {
    const { doc, selection } = load(`
      <meta property="og:title" content="Page Title">
      <link rel="canonical" href="https://example.com/articles/sample">
      <meta property="og:site_name" content="Example">
      <meta name="author" content="Ada Lovelace">
      <article>
        <h1>Page Heading</h1>
        <div id="pick">
          <h2>Picked section</h2>
          <p>Hello <strong>bold</strong> and <em>italic</em> and <code>inline()</code> with
            <a href="/docs/page">a link</a>, <a href="javascript:alert(1)">bad link</a>, and
            <a href="data:text/html,<b>x</b>">data link</a>.</p>
          <ul><li>one</li><li>two<ul><li>nested</li></ul></li></ul>
          <ol start="3"><li>three</li><li>four</li></ol>
          <blockquote><p>Quoted <em>text</em>.</p></blockquote>
          <pre><code class="language-ts">const x = 1;
console.log(x);</code></pre>
          <p><img src="/img/pic.png" alt="Pic">
            <img src="data:image/png;base64,AAA" alt="Data">
            <img src="javascript:alert(1)" alt="Bad">
            <img src="data:text/html,<b>x</b>" alt="HtmlData"></p>
        </div>
        <p>Outside the selection should not be clipped.</p>
      </article>
    `);
    selectElement(selection, doc.querySelector('#pick')!);
    const clip = extractClip(doc, selection, 'selection');
    expect(clip.selection).toBe(true);
    expect(clip.hasSelection).toBe(true);
    expect(clip.notice).toBeNull();
    expect(clip.title).toBe('Page Title');
    expect(clip.url).toBe('https://example.com/articles/sample');
    expect(clip.siteName).toBe('Example');
    expect(clip.author).toBe('Ada Lovelace');
    expect(clip.markdown).toContain('## Picked section');
    expect(clip.markdown).toContain('Hello **bold** and *italic* and `inline()`');
    expect(clip.markdown).toContain('[a link](https://example.com/docs/page)');
    expect(clip.markdown).toContain('bad link');
    expect(clip.markdown).toContain('data link');
    expect(clip.markdown).toContain('- one');
    expect(clip.markdown).toContain('- two');
    expect(clip.markdown).toContain('  - nested');
    expect(clip.markdown).toContain('3. three');
    expect(clip.markdown).toContain('4. four');
    expect(clip.markdown).toContain('> Quoted *text*.');
    expect(clip.markdown).toContain('```ts\nconst x = 1;\nconsole.log(x);\n```');
    expect(clip.markdown).toContain('![Pic](https://example.com/img/pic.png)');
    expect(clip.markdown).toContain('Data');
    expect(clip.markdown).toContain('Bad');
    expect(clip.markdown).not.toContain('Outside the selection');
    expect(clip.markdown).not.toContain('javascript:');
    expect(clip.markdown).not.toContain('data:image');
    expect(clip.markdown).not.toContain('data:text/html');
    expect(clip.markdown).not.toContain('<img');
  });

  it('falls back to article mode with a notice when no text is selected', () => {
    const { doc, selection } = load(`
      <article>
        <h1>Fallback Article</h1>
        <p>This paragraph is the article body when nothing is selected on the page.</p>
      </article>
    `);
    const clip = extractClip(doc, selection, 'selection');
    expect(clip.selection).toBe(false);
    expect(clip.hasSelection).toBe(false);
    expect(clip.notice).toBe('No text selected — clipped the article instead.');
    expect(clip.markdown).toContain('Fallback Article');
    expect(clip.markdown).toContain('article body when nothing is selected');
  });

  it('falls back to article mode when the selected fragment has no readable text', () => {
    const { doc, selection } = load(`
      <div id="hidden-pick" hidden>secret selection text</div>
      <article><h1>Readable Article</h1><p>Readable article paragraph.</p></article>
    `);
    // Select a hidden element directly; the fallback should kick in.
    selectElement(selection, doc.querySelector('#hidden-pick')!);
    const clip = extractClip(doc, selection, 'selection');
    expect(clip.selection).toBe(false);
    expect(clip.hasSelection).toBe(true);
    expect(clip.notice).toContain('no readable text');
    expect(clip.markdown).not.toContain('secret selection text');
    expect(clip.markdown).toContain('Readable Article');
  });
});

describe('article clipping', () => {
  it('prefers article over main and strips page chrome and sensitive elements', () => {
    const { doc, selection } = load(`
      <meta property="og:title" content="OG Article Title">
      <meta property="og:site_name" content="Example Site">
      <meta property="article:published_time" content="2024-05-01T10:00:00Z">
      <meta name="author" content="Ada">
      <meta name="description" content="A short description.">
      <link rel="canonical" href="/canonical/page">
      <nav>Navigation text</nav>
      <header>Site header text</header>
      <main><p>Main wrapper text that should not win over article.</p></main>
      <article>
        <h1>Article Heading</h1>
        <header>Article header chrome</header>
        <p>First article paragraph with enough text to extract cleanly.</p>
        <p>Second paragraph with <a href="https://example.com/x">link</a>.</p>
        <aside>Aside text</aside>
        <div class="share-buttons">Share this post</div>
        <div id="comments">Comments here should vanish</div>
        <div class="advertisement">Buy something</div>
        <form>
          <input type="password" value="hunter2">
          <input type="hidden" value="csrf-token-secret">
          <textarea>form text secret</textarea>
          <button>Submit button</button>
        </form>
        <div contenteditable="true">secret editable</div>
        <div hidden>hidden secret</div>
        <div aria-hidden="true">aria secret</div>
        <div style="display: none">style secret</div>
        <script>alert('script secret')</script>
        <style>.x { color: red }</style>
        <noscript>noscript secret</noscript>
        <iframe src="https://evil.example/embed">iframe secret</iframe>
        <svg><script>alert('svg secret')</script><text>svg secret</text></svg>
        <img src="/i.png" alt="I" onerror="alert('xss')">
        <p>Last visible paragraph.</p>
        <table>
          <thead><tr><th>Name</th><th>Value</th></tr></thead>
          <tbody><tr><td>A</td><td>1</td></tr><tr><td>B | C</td><td>2</td></tr></tbody>
        </table>
      </article>
      <footer>Footer text</footer>
    `);
    const clip = extractClip(doc, selection, 'article');
    expect(clip.title).toBe('OG Article Title');
    expect(clip.siteName).toBe('Example Site');
    expect(clip.author).toBe('Ada');
    expect(clip.publishedAt).toBe('2024-05-01T10:00:00.000Z');
    expect(clip.description).toBe('A short description.');
    expect(clip.url).toBe('https://example.com/canonical/page');
    expect(clip.markdown).toContain('# Article Heading');
    expect(clip.markdown).toContain('First article paragraph');
    expect(clip.markdown).toContain('[link](https://example.com/x)');
    expect(clip.markdown).toContain('Last visible paragraph.');
    expect(clip.markdown).toContain('![I](https://example.com/i.png)');
    expect(clip.markdown).toContain('| Name | Value |');
    expect(clip.markdown).toContain('| --- | --- |');
    expect(clip.markdown).toContain('B \\| C');
    for (const forbidden of [
      'Navigation text',
      'Site header text',
      'Main wrapper text',
      'Article header chrome',
      'Aside text',
      'Share this post',
      'Comments here',
      'Buy something',
      'hunter2',
      'csrf-token-secret',
      'form text secret',
      'Submit button',
      'secret editable',
      'hidden secret',
      'aria secret',
      'style secret',
      'script secret',
      'noscript secret',
      'iframe secret',
      'svg secret',
      'onerror',
      'Footer text',
      'evil.example',
    ]) {
      expect(clip.markdown).not.toContain(forbidden);
    }
    expect(clip.markdown).not.toMatch(/<(?:script|style|iframe|svg|img|form|input|button|textarea)\b/i);
  });

  it('scores candidate blocks when there is no article or main', () => {
    const { doc, selection } = load(`
      <div class="sidebar"><a href="/a">Sidebar link one</a><a href="/b">Sidebar link two</a></div>
      <div class="post-content">
        <h1>Post Title</h1>
        <p>First substantive paragraph with several words of real article text.</p>
        <p>Second substantive paragraph continuing the analysis with more detail.</p>
        <p>Third substantive paragraph wrapping up the post for readers.</p>
      </div>
      <div class="comments"><p>A reader comment that should not be clipped with the post.</p></div>
    `);
    const clip = extractClip(doc, selection, 'article');
    expect(clip.markdown).toContain('Post Title');
    expect(clip.markdown).toContain('First substantive paragraph');
    expect(clip.markdown).toContain('Third substantive paragraph');
    expect(clip.markdown).not.toContain('Sidebar link');
    expect(clip.markdown).not.toContain('reader comment');
  });

  it('falls back through metadata sources and document location', () => {
    const { doc, selection } = load(
      `
        <title>Document Title</title>
        <article>
          <h1>Heading One</h1>
          <time datetime="2023-01-02T03:04:05Z">January 2, 2023</time>
          <p>Article body with enough text to be picked as the main content.</p>
        </article>
      `,
      'https://www.example.org/posts/hello?utm=1',
    );
    const titled = extractClip(doc, selection, 'article');
    expect(titled.title).toBe('Document Title');
    expect(titled.url).toBe('https://www.example.org/posts/hello?utm=1');
    expect(titled.siteName).toBe('example.org');
    expect(titled.publishedAt).toBe('2023-01-02T03:04:05.000Z');

    const twitterDoc = load(`
      <title>Fallback doc title</title>
      <meta name="twitter:title" content="Twitter Title">
      <link rel="canonical" href="https://example.com/canon">
      <article><p>Body text for the twitter metadata fixture.</p></article>
    `);
    const twitter = extractClip(twitterDoc.doc, twitterDoc.selection, 'article');
    expect(twitter.title).toBe('Twitter Title');
    expect(twitter.url).toBe('https://example.com/canon');

    const h1Doc = load(`
      <title></title>
      <article><h1>Heading Fallback</h1><p>Body text for the heading fallback fixture.</p></article>
    `);
    const h1 = extractClip(h1Doc.doc, h1Doc.selection, 'article');
    expect(h1.title).toBe('Heading Fallback');
  });

  it('strips hostile markup and keeps only http(s) links and images', () => {
    const { doc, selection } = load(`
      <article>
        <h1>Hostile fixture</h1>
        <p>Safe text with
          <a href="/relative/page">relative link</a>,
          <a href="http://example.com/http">http link</a>,
          <a href="javascript:alert(1)">js link</a>,
          <a href="data:text/html,<script>alert(1)</script>">data link</a>,
          <a href="vbscript:msgbox(1)">vb link</a>,
          <a href="file:///etc/passwd">file link</a>,
          <a href="mailto:test@example.com">mail link</a>.
        </p>
        <p>
          <img src="../relative.png" alt="Rel">
          <img src="https://cdn.example.com/a.png" alt="Abs" onerror="alert(1)">
          <img src="data:image/svg+xml,<svg onload=alert(1)>" alt="DataImg">
          <img src="vbscript:foo" alt="VbImg">
        </p>
        <script>alert('script')</script>
        <iframe src="https://evil.example"></iframe>
        <form><input type="password" value="pw"><input name="hidden" value="hv"></form>
        <div contenteditable="true">editable secret</div>
        <!-- comment secret -->
      </article>
    `);
    const clip = extractClip(doc, selection, 'article');
    expect(clip.markdown).toContain('[relative link](https://example.com/relative/page)');
    expect(clip.markdown).toContain('[http link](http://example.com/http)');
    expect(clip.markdown).toContain('js link');
    expect(clip.markdown).toContain('data link');
    expect(clip.markdown).toContain('vb link');
    expect(clip.markdown).toContain('file link');
    expect(clip.markdown).toContain('mail link');
    expect(clip.markdown).toContain('![Rel](https://example.com/relative.png)');
    expect(clip.markdown).toContain('![Abs](https://cdn.example.com/a.png)');
    expect(clip.markdown).toContain('DataImg');
    expect(clip.markdown).toContain('VbImg');
    for (const forbidden of [
      'javascript:',
      'data:text/html',
      'vbscript:',
      'file:///',
      'mailto:',
      'data:image',
      'script',
      'iframe',
      'password',
      'hidden',
      'editable secret',
      'comment secret',
      'onerror',
      'evil.example',
    ]) {
      expect(clip.markdown).not.toContain(forbidden);
    }
  });

  it('escapes Markdown control syntax and literal HTML in text', () => {
    const { doc, selection } = load(`
      <article>
        <p>1. not a list</p>
        <p>- not a bullet</p>
        <p># not a heading</p>
        <p>Ampersand &amp; literal &lt;script&gt;alert(1)&lt;/script&gt; with *stars* and [brackets].</p>
      </article>
    `);
    const clip = extractClip(doc, selection, 'article');
    expect(clip.markdown).toContain('1\\. not a list');
    expect(clip.markdown).toContain('\\- not a bullet');
    expect(clip.markdown).toContain('\\# not a heading');
    expect(clip.markdown).toContain('Ampersand &amp; literal &lt;script&gt;');
    expect(clip.markdown).toContain('\\*stars\\*');
    expect(clip.markdown).toContain('\\[brackets\\]');
    expect(clip.markdown).not.toContain('<script');
  });

  it('truncates at character and block limits with a notice flag', () => {
    const paragraphs = Array.from(
      { length: 8 },
      (_, index) =>
        `<p>Paragraph ${index + 1} with a reasonable amount of article text for cap tests.</p>`,
    ).join('');
    const charFixture = load(`<article>${paragraphs}</article>`);
    const charClip = extractClip(charFixture.doc, charFixture.selection, 'article', {
      maxChars: 140,
    });
    expect(charClip.truncated).toBe(true);
    expect(charClip.charCount).toBeLessThanOrEqual(140);
    expect(charClip.markdown).toContain('truncated');
    expect(charClip.markdown.length).toBe(charClip.charCount);

    const blockFixture = load(`<article>${paragraphs}</article>`);
    const blockClip = extractClip(blockFixture.doc, blockFixture.selection, 'article', {
      maxBlocks: 2,
    });
    expect(blockClip.truncated).toBe(true);
    expect(blockClip.markdown).toContain('Paragraph 2');
    expect(blockClip.markdown).not.toContain('Paragraph 4');
    expect(blockClip.markdown).toContain('block limit');
  });

  it('throws a clear error for an empty page', () => {
    const { doc, selection } = load('<div></div><script>alert(1)</script>');
    expect(() => extractClip(doc, selection, 'article')).toThrow(ClipExtractionError);
    expect(() => extractClip(doc, selection, 'article')).toThrow(/No readable article text/i);
  });
});
