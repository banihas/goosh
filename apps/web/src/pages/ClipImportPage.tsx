import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  ClipPayloadError,
  decodeClipFragment,
  formatClipTags,
  hasClipFragment,
  normalizeClipTags,
  safeHttpUrl,
  splitClipTags,
  type ClipPayloadV1,
} from '../lib/clip/payload';
import { useAppStore } from '../state/store';
import { MarkdownPreview } from '../components/MarkdownPreview';
import { Icon } from '../components/Icons';
import { parseMarkdownBlocks } from '../lib/markdown';
import {
  parseMarkdownFrontmatter,
  type ParsedMarkdownFrontmatter,
} from '../lib/import/markdownImport';
import { countNoteWords, deriveNoteTitle } from '../lib/notes';
import { ImportPage } from './ImportPage';

type Phase = 'loading' | 'review' | 'manual' | 'success';

interface ImportedNote {
  id: string;
  title: string;
}

const PRIVACY_COPY =
  'This note stays in your personal library; nothing is sent anywhere.';

export function uniqueCopyTitle(title: string, existingTitles: string[]): string {
  const base = title.trim() || 'Untitled clip';
  const taken = new Set(
    existingTitles.map((entry) => entry.trim().toLowerCase()).filter(Boolean),
  );
  if (!taken.has(base.toLowerCase())) return base;
  for (let index = 2; index < 10_000; index += 1) {
    const suffix = ` (${index})`;
    const stem = base.slice(0, Math.max(1, 200 - suffix.length)).trimEnd();
    const candidate = `${stem}${suffix}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${base.slice(0, 190)} (copy)`;
}

function describeClipError(error: unknown): string {
  if (error instanceof ClipPayloadError) {
    if (error.code === 'too-large') {
      return `This clip is too large to open safely. ${error.message}`;
    }
    if (error.code === 'empty') {
      return 'No clip data was found in this link.';
    }
    return `This clip link couldn't be read: ${error.message}`;
  }
  return "This clip link couldn't be read.";
}

function sourceHost(url: string | null): string {
  if (!url) return '';
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

function publishedLabel(raw: string): string {
  if (!raw) return '';
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms) || ms <= 0) return raw;
  return new Date(ms).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function SourceLabel({ url }: { url: string | null }) {
  const host = sourceHost(url);
  if (!url || !host) return null;
  return (
    <p className="clip-import-source">
      <span className="muted small">Source:</span>{' '}
      <a href={url} target="_blank" rel="noopener noreferrer">
        {host}
      </a>
    </p>
  );
}

/**
 * Route wrapper: existing `/import` stays the multi-format import surface
 * unless the URL carries a clip fragment (`#clip=...`), in which case the clip
 * review page takes over for the lifetime of this route. Once the fragment is
 * decoded and cleared from the address bar, the latch keeps the review view
 * mounted.
 */
export function ImportRoute() {
  const location = useLocation();
  const [clipMode, setClipMode] = useState(() => hasClipFragment(location.hash));
  useEffect(() => {
    if (hasClipFragment(location.hash)) setClipMode(true);
  }, [location.hash]);
  return clipMode ? <ClipImportPage /> : <ImportPage />;
}

export function ClipImportPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const documents = useAppStore((s) => s.documents);
  const createNote = useAppStore((s) => s.createNote);

  const initialHashRef = useRef(location.hash);
  const initialHasClip = hasClipFragment(initialHashRef.current);

  const [phase, setPhase] = useState<Phase>(initialHasClip ? 'loading' : 'manual');
  const [loadError, setLoadError] = useState<string | null>(
    initialHasClip ? null : 'No clip data was found in this link.',
  );
  const [payload, setPayload] = useState<ClipPayloadV1 | null>(null);
  const [suggestedTags, setSuggestedTags] = useState<string[]>([]);
  const [title, setTitle] = useState('');
  const [tagsInput, setTagsInput] = useState('');
  const [body, setBody] = useState('');
  const [sourceUrl, setSourceUrl] = useState<string | null>(null);
  const [author, setAuthor] = useState('');
  const [publishedAt, setPublishedAt] = useState('');
  const [selectionClip, setSelectionClip] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [imported, setImported] = useState<ImportedNote | null>(null);

  const [manualTitle, setManualTitle] = useState('');
  const [manualTags, setManualTags] = useState('');
  const [manualMarkdown, setManualMarkdown] = useState('');
  const [manualError, setManualError] = useState<string | null>(null);
  const importingRef = useRef(false);

  useEffect(() => {
    const previousTitle = document.title;
    document.title = 'Import clip — Goosh';
    return () => {
      document.title = previousTitle;
    };
  }, []);

  useEffect(() => {
    const hash = initialHashRef.current;
    let cancelled = false;
    const clearHash = () => {
      if (typeof window !== 'undefined' && window.location.hash) {
        window.history.replaceState(
          window.history.state,
          '',
          `${window.location.pathname}${window.location.search}`,
        );
      }
      navigate(
        { pathname: location.pathname, search: location.search, hash: '' },
        { replace: true },
      );
    };
    if (!hasClipFragment(hash)) {
      return () => {
        cancelled = true;
      };
    }
    void decodeClipFragment(hash)
      .then((decoded) => {
        if (cancelled) return;
        setPayload(decoded);
        setSuggestedTags(decoded.tags ?? []);
        setTitle(decoded.title);
        setTagsInput(formatClipTags(decoded.tags ?? []));
        setBody(decoded.markdown);
        setSourceUrl(decoded.url ?? safeHttpUrl(decoded.source));
        setAuthor(decoded.author ?? '');
        setPublishedAt(decoded.publishedAt ?? '');
        setSelectionClip(decoded.selection === true);
        setLoadError(null);
        setImportError(null);
        setManualError(null);
        setPhase('review');
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoadError(describeClipError(error));
        setPhase('manual');
      })
      .finally(() => {
        if (!cancelled) clearHash();
      });
    return () => {
      cancelled = true;
    };
    // The initial fragment is captured once; clearing it must not re-decode.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const liveNoteTitles = useMemo(
    () =>
      documents
        .filter(
          (document) =>
            document.format === 'markdown' && (document.deletedAt ?? null) === null,
        )
        .map((document) => document.title),
    [documents],
  );

  const cleanTitle = title.trim() || 'Untitled clip';
  const duplicate = liveNoteTitles.some(
    (existing) => existing.trim().toLowerCase() === cleanTitle.toLowerCase(),
  );
  const copyTitle = uniqueCopyTitle(cleanTitle, liveNoteTitles);
  const activeTagKeys = new Set(
    splitClipTags(tagsInput).map((tag) => tag.toLowerCase()),
  );
  const blockCount = useMemo(() => parseMarkdownBlocks(body).length, [body]);
  const wordCount = useMemo(() => countNoteWords(body), [body]);

  const toggleSuggestedTag = (tag: string) => {
    const current = splitClipTags(tagsInput);
    const exists = current.some(
      (entry) => entry.toLowerCase() === tag.toLowerCase(),
    );
    const next = exists
      ? current.filter((entry) => entry.toLowerCase() !== tag.toLowerCase())
      : [...current, tag];
    setTagsInput(formatClipTags(next));
  };

  const resetForAnother = () => {
    setPayload(null);
    setSuggestedTags([]);
    setTitle('');
    setTagsInput('');
    setBody('');
    setSourceUrl(null);
    setAuthor('');
    setPublishedAt('');
    setSelectionClip(false);
    setLoadError(null);
    setImportError(null);
    setImported(null);
    setManualTitle('');
    setManualTags('');
    setManualMarkdown('');
    setManualError(null);
    setPhase('manual');
  };

  const submitManual = (event: FormEvent) => {
    event.preventDefault();
    setManualError(null);
    if (!manualMarkdown.trim()) {
      setManualError('Paste some Markdown first.');
      return;
    }
    let parsed: ParsedMarkdownFrontmatter;
    try {
      parsed = parseMarkdownFrontmatter(manualMarkdown);
    } catch (error) {
      setManualError(
        error instanceof Error && error.message.trim()
          ? error.message
          : "Couldn't read that Markdown.",
      );
      return;
    }
    const cleanBody = parsed.body.replace(/\r\n?/g, '\n').trim();
    if (!cleanBody) {
      setManualError('The pasted Markdown has no body text.');
      return;
    }
    const mergedTags = normalizeClipTags([
      ...splitClipTags(manualTags),
      ...parsed.frontmatter.tags,
    ]);
    const nextTitle =
      manualTitle.trim() ||
      parsed.frontmatter.title ||
      deriveNoteTitle(cleanBody) ||
      'Untitled clip';
    const synthesized: ClipPayloadV1 = {
      v: 1,
      title: nextTitle,
      markdown: cleanBody,
      clippedAt: new Date().toISOString(),
      ...(mergedTags.length > 0 ? { tags: mergedTags } : {}),
      ...(parsed.frontmatter.author ? { author: parsed.frontmatter.author } : {}),
    };
    setPayload(synthesized);
    setSuggestedTags(mergedTags);
    setTitle(nextTitle);
    setTagsInput(formatClipTags(mergedTags));
    setBody(cleanBody);
    setSourceUrl(null);
    setAuthor(parsed.frontmatter.author ?? '');
    setPublishedAt('');
    setSelectionClip(false);
    setImportError(null);
    setLoadError(null);
    setPhase('review');
  };

  const submitImport = async () => {
    if (importingRef.current) return;
    setImportError(null);
    if (!body.trim()) {
      setImportError('This clip has no Markdown body to import.');
      return;
    }
    importingRef.current = true;
    setImporting(true);
    const finalTitle = duplicate ? copyTitle : cleanTitle;
    try {
      const id = await createNote({
        title: finalTitle,
        content: body,
        tags: splitClipTags(tagsInput),
        ...(sourceUrl ? { sourceUrl } : {}),
        ...(author ? { author } : {}),
      });
      setImported({ id, title: finalTitle });
      setPhase('success');
    } catch (error) {
      setImportError(
        error instanceof Error && error.message.trim()
          ? `Couldn't import this clip: ${error.message}`
          : "Couldn't import this clip. Try again.",
      );
    } finally {
      importingRef.current = false;
      setImporting(false);
    }
  };

  const header = (
    <div className="page-head">
      <div>
        <span className="eyebrow">Web clipping</span>
        <h1 className="page-title">Import clip</h1>
        <p className="page-subtitle">
          Review a clip sent from the Goosh Web Clipper extension, or paste
          Markdown to import it as a personal note. Everything stays on this
          device.
        </p>
      </div>
      {phase === 'review' ? (
        <span className="format-badge">
          {selectionClip ? 'Selection clip' : 'Article clip'}
        </span>
      ) : null}
    </div>
  );

  if (phase === 'loading') {
    return (
      <div className="page clip-import-page">
        {header}
        <section className="clip-import-card clip-import-loading" role="status" aria-live="polite">
          <span className="clip-import-spinner" aria-hidden="true" />
          <p>Decoding clip…</p>
        </section>
      </div>
    );
  }

  if (phase === 'success' && imported) {
    return (
      <div className="page clip-import-page">
        <div className="page-head">
          <div>
            <span className="eyebrow">Web clipping</span>
            <h1 className="page-title">Clip imported</h1>
          </div>
        </div>
        <section className="clip-import-card clip-import-success" role="status">
          <div className="clip-import-success-icon" aria-hidden="true">
            <Icon name="note" size={28} />
          </div>
          <h2>Saved to your personal library</h2>
          <p>
            “{imported.title}” is now a Markdown note in your library — included
            in search, tags, links, the knowledge graph and backups.
          </p>
          <p className="clip-import-privacy">{PRIVACY_COPY}</p>
          <div className="capture-actions">
            <Link
              to={`/note/${encodeURIComponent(imported.id)}`}
              className="btn btn-primary"
            >
              Open note
            </Link>
            <button type="button" className="btn btn-tonal" onClick={resetForAnother}>
              Import another
            </button>
          </div>
        </section>
      </div>
    );
  }

  if (phase === 'manual') {
    return (
      <div className="page clip-import-page">
        {header}
        {loadError ? (
          <section className="clip-import-error" role="alert">
            <h2>Couldn&apos;t open this clip</h2>
            <p>{loadError}</p>
            <p>
              Open a clip from the Goosh extension, or paste Markdown below to
              import it manually.
            </p>
          </section>
        ) : null}
        <section className="clip-import-card" aria-labelledby="clip-manual-title">
          <div className="clip-import-card-head">
            <h2 id="clip-manual-title">Paste Markdown manually</h2>
            <span className="format-badge">Works on web + desktop</span>
          </div>
          <p className="muted small">
            Paste copied Markdown or the contents of a downloaded <code>.md</code>{' '}
            clip. Simple YAML frontmatter (title, tags, author) is read if
            present, then you can review before importing. Remote images are
            never fetched.
          </p>
          <form className="capture-form" onSubmit={submitManual}>
            <div className="clip-import-meta">
              <label className="capture-field" htmlFor="manual-clip-title">
                <span>Title (optional)</span>
                <input
                  id="manual-clip-title"
                  name="manual-clip-title"
                  type="text"
                  value={manualTitle}
                  maxLength={300}
                  placeholder="Defaults to frontmatter, first heading, or date"
                  onChange={(event) => setManualTitle(event.target.value)}
                />
              </label>
              <label className="capture-field" htmlFor="manual-clip-tags">
                <span>Tags <em>comma-separated, optional</em></span>
                <input
                  id="manual-clip-tags"
                  name="manual-clip-tags"
                  type="text"
                  value={manualTags}
                  maxLength={400}
                  placeholder="clipping, reading"
                  onChange={(event) => setManualTags(event.target.value)}
                />
              </label>
            </div>
            <label className="capture-field" htmlFor="manual-clip-markdown">
              <span>Markdown</span>
              <textarea
                id="manual-clip-markdown"
                name="manual-clip-markdown"
                rows={12}
                value={manualMarkdown}
                placeholder={'# Heading\n\nPaste Markdown or a copied clip here…'}
                onChange={(event) => setManualMarkdown(event.target.value)}
              />
            </label>
            {manualError ? (
              <p className="clip-import-inline-error" role="alert">
                {manualError}
              </p>
            ) : null}
            <div className="capture-actions">
              <button type="submit" className="btn btn-primary">
                <Icon name="note" size={16} />
                Review pasted Markdown
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setManualTitle('');
                  setManualTags('');
                  setManualMarkdown('');
                  setManualError(null);
                }}
              >
                Clear
              </button>
            </div>
          </form>
          <p className="clip-import-privacy">{PRIVACY_COPY}</p>
        </section>
      </div>
    );
  }

  return (
    <div className="page clip-import-page">
      {header}
      <div className="clip-import-layout">
        <section
          className="clip-import-card clip-import-fields"
          aria-labelledby="clip-fields-title"
        >
          <h2 id="clip-fields-title">Clip details</h2>
          <form
            className="capture-form"
            onSubmit={(event) => {
              event.preventDefault();
              void submitImport();
            }}
          >
            <label className="capture-field" htmlFor="clip-import-title">
              <span>Title</span>
              <input
                id="clip-import-title"
                name="clip-import-title"
                type="text"
                value={title}
                maxLength={300}
                onChange={(event) => {
                  setTitle(event.target.value);
                  setImportError(null);
                }}
              />
            </label>
            <label className="capture-field" htmlFor="clip-import-tags">
              <span>Tags <em>comma-separated</em></span>
              <input
                id="clip-import-tags"
                name="clip-import-tags"
                type="text"
                value={tagsInput}
                maxLength={400}
                placeholder="clipping, reading"
                onChange={(event) => {
                  setTagsInput(event.target.value);
                  setImportError(null);
                }}
              />
            </label>
            <SourceLabel url={sourceUrl} />
            {author || publishedAt ? (
              <p className="muted small clip-import-byline">
                {[author, publishedLabel(publishedAt)].filter(Boolean).join(' · ')}
              </p>
            ) : null}
            {suggestedTags.length > 0 ? (
              <div className="clip-import-suggested" aria-label="Suggested tags">
                <span className="muted small">Suggested tags:</span>
                <div className="clip-import-chip-row">
                  {suggestedTags.map((tag) => {
                    const active = activeTagKeys.has(tag.toLowerCase());
                    return (
                      <button
                        key={tag}
                        type="button"
                        className="chip chip-sm"
                        aria-pressed={active}
                        aria-label={`${active ? 'Remove' : 'Add'} tag ${tag}`}
                        onClick={() => toggleSuggestedTag(tag)}
                      >
                        #{tag}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
            {duplicate ? (
              <p className="clip-import-duplicate" role="status">
                A personal note titled “{cleanTitle}” already exists. Importing
                will save a copy as “{copyTitle}” instead of overwriting it.
              </p>
            ) : null}
            {importError ? (
              <p className="clip-import-inline-error" role="alert">
                {importError}
              </p>
            ) : null}
            <div className="capture-actions">
              <button
                type="submit"
                className="btn btn-primary"
                disabled={importing || !body.trim()}
              >
                <Icon name="note" size={16} />
                {importing
                  ? 'Importing…'
                  : duplicate
                    ? 'Import as copy'
                    : 'Import note'}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={importing}
                onClick={() => {
                  setManualMarkdown(body);
                  setManualTitle(title);
                  setManualTags(tagsInput);
                  setManualError(null);
                  setPhase('manual');
                }}
              >
                Start over
              </button>
            </div>
          </form>
          <p className="clip-import-privacy">{PRIVACY_COPY}</p>
        </section>

        <section
          className="clip-import-card clip-import-preview-card"
          aria-labelledby="clip-preview-title"
        >
          <div className="clip-import-preview-head">
            <h2 id="clip-preview-title">Markdown preview</h2>
            <span className="muted small">
              {body.length.toLocaleString('en-US')} character
              {body.length === 1 ? '' : 's'} · {blockCount} block
              {blockCount === 1 ? '' : 's'} · {wordCount} word
              {wordCount === 1 ? '' : 's'}
            </span>
          </div>
          <div className="clip-import-preview">
            <MarkdownPreview markdown={body} documents={documents} disableImages />
          </div>
          <p className="muted small clip-import-preview-note">
            Preview is rendered safely: scripts, iframes and raw HTML stay inert,
            unsafe links are shown as text, and remote images are not fetched.
          </p>
        </section>
      </div>
      <p className="sr-only" aria-live="polite">
        {payload ? `Clip ready to import: ${payload.title}` : ''}
      </p>
    </div>
  );
}
