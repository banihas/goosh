import type { StaticSiteAsset, StaticSiteWarning } from './types';
import { sha256Hex } from './sha256';

export const MAX_ASSET_BYTES = 5 * 1024 * 1024;
export const MAX_TOTAL_ASSET_BYTES = 24 * 1024 * 1024;
export const MAX_ASSETS_PER_DOCUMENT = 60;
export const MAX_ASSETS = 300;

const IMAGE_MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

const EXT_TO_MEDIA_TYPE: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  json: 'application/json; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
};

export function mediaTypeForPath(path: string): string {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  return EXT_TO_MEDIA_TYPE[ext] ?? 'application/octet-stream';
}

export interface DecodedDataUrl {
  mimeType: string;
  bytes: Uint8Array;
}

/** Decodes a base64 data URL. Returns null for anything malformed. */
export function decodeDataUrl(dataUrl: string): DecodedDataUrl | null {
  const match =
    /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+)(?:;[a-z0-9-]+=[^;,]*)*;base64,([A-Za-z0-9+/=\s]+)$/i.exec(
      dataUrl.trim(),
    );
  if (!match) return null;
  const mimeType = match[1].toLowerCase();
  const base64 = match[2].replace(/\s+/g, '');
  if (!base64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || base64.length % 4 !== 0) {
    return null;
  }
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return { mimeType, bytes };
  } catch {
    return null;
  }
}

export interface AssetLimits {
  maxAssetBytes: number;
  maxTotalAssetBytes: number;
  maxAssetsPerDocument: number;
  maxAssets: number;
}

export const DEFAULT_ASSET_LIMITS: AssetLimits = {
  maxAssetBytes: MAX_ASSET_BYTES,
  maxTotalAssetBytes: MAX_TOTAL_ASSET_BYTES,
  maxAssetsPerDocument: MAX_ASSETS_PER_DOCUMENT,
  maxAssets: MAX_ASSETS,
};

export interface AssetRequestMeta {
  /** Internal key used only for per-document limits. */
  documentKey: string;
  documentTitle: string;
  pagePath: string;
  label?: string;
}

/**
 * Validates, caps, dedupes and content-addresses referenced images. Only safe
 * raster image data URLs (PNG/JPEG/GIF/WebP) are accepted; filenames are
 * derived solely from the content hash and MIME type.
 */
export class AssetRegistry {
  private readonly recordsByPath = new Map<string, StaticSiteAsset>();
  private readonly recordsByHash = new Map<string, StaticSiteAsset>();
  private readonly filesByPath = new Map<string, Uint8Array>();
  private readonly perDocument = new Map<string, number>();
  private totalBytes = 0;
  private readonly warnings: StaticSiteWarning[];
  private readonly warningKeys = new Set<string>();
  private readonly limits: AssetLimits;

  constructor(warnings: StaticSiteWarning[], limits: Partial<AssetLimits> = {}) {
    this.warnings = warnings;
    this.limits = { ...DEFAULT_ASSET_LIMITS, ...limits };
  }

  get totalBytesUsed(): number {
    return this.totalBytes;
  }

  get assetCount(): number {
    return this.recordsByPath.size;
  }

  files(): Map<string, Uint8Array> {
    return this.filesByPath;
  }

  records(): StaticSiteAsset[] {
    return [...this.recordsByPath.values()].sort((a, b) =>
      a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
    );
  }

  addDataUrl(dataUrl: string, meta: AssetRequestMeta): StaticSiteAsset | null {
    const label = meta.label?.trim();
    const warn = (
      code: StaticSiteWarning['code'],
      message: string,
    ): void => {
      const key = `${code}|${meta.pagePath}|${label ?? meta.documentTitle}|${message}`;
      if (this.warningKeys.has(key)) return;
      this.warningKeys.add(key);
      this.warnings.push({
        code,
        message,
        pagePath: meta.pagePath,
        itemTitle: meta.documentTitle,
      });
    };

    const decoded = decodeDataUrl(dataUrl);
    if (!decoded) {
      warn(
        'asset-invalid',
        `Skipped an embedded image${label ? ` “${label}”` : ''} that is not a supported local image.`,
      );
      return null;
    }
    const extension = IMAGE_MIME_TO_EXT[decoded.mimeType];
    if (!extension) {
      warn(
        'asset-invalid',
        `Skipped an embedded image${label ? ` “${label}”` : ''} with an unsupported image type.`,
      );
      return null;
    }

    const usedForDocument = this.perDocument.get(meta.documentKey) ?? 0;
    if (usedForDocument >= this.limits.maxAssetsPerDocument) {
      warn(
        'asset-limit',
        `Skipped an image beyond the ${this.limits.maxAssetsPerDocument}-image limit for this document.`,
      );
      return null;
    }

    if (decoded.bytes.length === 0) {
      warn('asset-invalid', 'Skipped an empty embedded image.');
      return null;
    }
    if (decoded.bytes.length > this.limits.maxAssetBytes) {
      warn(
        'asset-too-large',
        `Skipped an image${label ? ` “${label}”` : ''} larger than ${Math.round(this.limits.maxAssetBytes / (1024 * 1024))} MB.`,
      );
      return null;
    }

    const digest = sha256Hex(decoded.bytes);
    const existing = this.recordsByHash.get(digest);
    if (existing) {
      existing.references += 1;
      this.perDocument.set(meta.documentKey, usedForDocument + 1);
      return existing;
    }

    if (this.recordsByPath.size >= this.limits.maxAssets) {
      warn(
        'asset-limit',
        `Skipped an image beyond the ${this.limits.maxAssets}-asset limit for this export.`,
      );
      return null;
    }
    if (this.totalBytes + decoded.bytes.length > this.limits.maxTotalAssetBytes) {
      warn(
        'asset-limit',
        `Skipped an image that would exceed the ${Math.round(this.limits.maxTotalAssetBytes / (1024 * 1024))} MB media limit for this export.`,
      );
      return null;
    }

    const path = `assets/media/${digest.slice(0, 20)}.${extension}`;
    const record: StaticSiteAsset = {
      path,
      mediaType: mediaTypeForPath(path),
      bytes: decoded.bytes.length,
      sha256: digest,
      references: 1,
    };
    this.recordsByPath.set(path, record);
    this.recordsByHash.set(digest, record);
    this.filesByPath.set(path, decoded.bytes);
    this.totalBytes += decoded.bytes.length;
    this.perDocument.set(meta.documentKey, usedForDocument + 1);
    return record;
  }
}

/** Encodes bytes as standard base64 (for the desktop folder command). */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function utf8ToBase64(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text));
}
