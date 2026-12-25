import {
  MAX_CLIP_MARKDOWN_CHARS,
  MAX_CLIP_PAYLOAD_CHARS,
  ClipPayloadError,
  normalizeClipTags,
  renderClipMarkdown,
  splitClipTags,
  type ClipPayloadV1,
} from '@goosh/clip-format';
import type { ExtractedClip } from './extract';
import { sanitizeDownloadFileName } from './settings';

export interface ClipDraftInput {
  extraction: ExtractedClip;
  title: string;
  tags: string[] | string;
  clippedAt: string;
}

export function mergeClipTags(extractedTags: string[], defaultTags: string[]): string[] {
  return normalizeClipTags([...extractedTags, ...defaultTags]);
}

export function buildClipPayload(input: ClipDraftInput): ClipPayloadV1 {
  const { extraction } = input;
  const title = input.title.trim() || extraction.title.trim() || 'Untitled clip';
  const tags =
    typeof input.tags === 'string'
      ? splitClipTags(input.tags)
      : normalizeClipTags(input.tags);
  return {
    v: 1,
    title,
    markdown: extraction.markdown,
    clippedAt: input.clippedAt,
    ...(extraction.url ? { url: extraction.url } : {}),
    ...(extraction.siteName ? { source: extraction.siteName, siteName: extraction.siteName } : {}),
    ...(extraction.author ? { author: extraction.author } : {}),
    ...(extraction.publishedAt ? { publishedAt: extraction.publishedAt } : {}),
    ...(tags.length > 0 ? { tags } : {}),
    ...(extraction.selection ? { selection: true } : {}),
  };
}

/** The downloadable/copyable Markdown file, including safe frontmatter. */
export function composeClipFile(input: ClipDraftInput): string {
  const payload = buildClipPayload(input);
  return renderClipMarkdown({
    title: payload.title,
    markdown: payload.markdown,
    clippedAt: payload.clippedAt,
    url: payload.url,
    tags: payload.tags,
    author: payload.author,
    publishedAt: payload.publishedAt,
  });
}

export function previewMetaLabel(payload: ClipPayloadV1): string {
  const tags = payload.tags?.length ?? 0;
  return [
    `${payload.markdown.length.toLocaleString('en-US')} / ${MAX_CLIP_MARKDOWN_CHARS.toLocaleString('en-US')} characters`,
    ...(tags > 0 ? [`${tags} tag${tags === 1 ? '' : 's'}`] : []),
  ].join(' · ');
}

export function clipDownloadFileName(title: string): string {
  return sanitizeDownloadFileName(title || 'goosh-clip', 'md');
}

export function noticeText(extraction: ExtractedClip): string {
  const notices: string[] = [];
  if (extraction.notice) notices.push(extraction.notice);
  if (extraction.truncated) {
    notices.push('This clip was truncated at the size limit.');
  }
  return notices.join(' ');
}

/** Maps popup errors to actionable text; suggests offline fallbacks on size errors. */
export function popupErrorMessage(error: unknown, action: 'clip' | 'save'): string {
  if (error instanceof ClipPayloadError) {
    if (error.code === 'too-large') {
      return `This clip is too large to send in a link (limit ${MAX_CLIP_PAYLOAD_CHARS.toLocaleString('en-US')} characters). Use Download .md or Copy Markdown instead.`;
    }
    if (error.code === 'empty') {
      return 'This clip has no Markdown content. Select page text or try another page.';
    }
    return `${error.message}${action === 'save' ? ' Use Download .md or Copy Markdown instead.' : ''}`;
  }
  if (error instanceof Error) {
    const message = error.message.replace(/^(?:Error:\s*)+/i, '').trim();
    if (!message) return 'Something went wrong while clipping this page.';
    return message;
  }
  return 'Something went wrong while clipping this page.';
}

export function pageAccessErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  if (
    /cannot access|chrome:\/\/|edge:\/\/|extensions gallery|missing host permission|permission|about:|view-source:|cannot be scripted|not allowed/i.test(
      raw,
    )
  ) {
    return "Goosh can't read this page. Open a normal http(s) page and click the extension again. Browser settings, extension pages and the Web Store are off-limits.";
  }
  if (/no tab|active tab/i.test(raw)) {
    return 'No active tab found. Open a web page, then click the extension again.';
  }
  return popupErrorMessage(error, 'clip');
}
