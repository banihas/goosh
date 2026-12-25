import type { StaticSite } from './types';
import { bytesToBase64, mediaTypeForPath } from './assets';
import { isSafeExportPath } from './paths';

export interface PublishFilePayload {
  path: string;
  encoding: 'utf8' | 'base64';
  data: string;
}

function isTextPath(path: string): boolean {
  const mediaType = mediaTypeForPath(path);
  return (
    mediaType.startsWith('text/') ||
    mediaType === 'application/json; charset=utf-8' ||
    mediaType === 'image/svg+xml'
  );
}

/**
 * Converts a built site into the payload sent to the desktop folder command.
 * Text files travel as UTF-8; raster images travel as base64.
 */
export function toPublishFilePayloads(site: StaticSite): PublishFilePayload[] {
  const payloads: PublishFilePayload[] = [];
  const decoder = new TextDecoder();
  for (const [path, bytes] of site.files) {
    if (!isSafeExportPath(path)) {
      throw new Error(`Refusing to export unsafe path: ${path}`);
    }
    if (isTextPath(path)) {
      payloads.push({
        path,
        encoding: 'utf8',
        data: decoder.decode(bytes),
      });
    } else {
      payloads.push({
        path,
        encoding: 'base64',
        data: bytesToBase64(bytes),
      });
    }
  }
  return payloads;
}
