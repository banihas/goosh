import JSZip from 'jszip';
import type { StaticSite } from './types';
import { slugifySegment } from './html';
import { isSafeExportPath } from './paths';

/** Stable ZIP entry timestamp so identical exports produce identical bytes. */
const ZIP_DATE = new Date(Date.UTC(2000, 0, 1, 0, 0, 0));

export function staticSiteZipFileName(site: StaticSite): string {
  const slug = slugifySegment(site.manifest.title, 48) || 'goosh-site';
  return `${slug}.zip`;
}

/**
 * Packs a built site into a ZIP with `index.html` at the root. Entry order is
 * the deterministic file-map order and all timestamps are fixed.
 */
export async function exportStaticZip(site: StaticSite): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [path, bytes] of site.files) {
    if (!isSafeExportPath(path)) {
      throw new Error(`Refusing to package unsafe export path: ${path}`);
    }
    zip.file(path, bytes, {
      binary: true,
      date: ZIP_DATE,
      createFolders: false,
    });
  }
  return zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
    platform: 'UNIX',
  });
}

/** Browser download helper for an in-memory byte array. */
export function downloadBytes(
  bytes: Uint8Array,
  fileName: string,
  mimeType = 'application/zip',
): void {
  if (typeof document === 'undefined') return;
  const blob = new Blob([bytes as BlobPart], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Builds the ZIP and triggers a browser download; returns the file name. */
export async function downloadStaticSiteZip(site: StaticSite): Promise<string> {
  const bytes = await exportStaticZip(site);
  const fileName = staticSiteZipFileName(site);
  downloadBytes(bytes, fileName, 'application/zip');
  return fileName;
}
