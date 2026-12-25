/**
 * Relative output path validation shared by ZIP packaging and the desktop
 * folder writer's JS-side guard. The Rust writer validates independently.
 */
export function isSafeExportPath(path: string): boolean {
  if (!path || path.length > 240) return false;
  if (path.startsWith('/') || path.includes('\\')) return false;
  if (/[\u0000-\u001f\u007f]/.test(path)) return false;
  const segments = path.split('/');
  if (segments.length === 0 || segments.length > 8) return false;
  for (const segment of segments) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(segment)) return false;
    if (segment === '.' || segment === '..') return false;
  }
  return true;
}
