/**
 * Geometry decision for the reader Contents view.
 *
 * Wide containers dock Contents beside the reading sheet; narrow containers
 * show a dedicated full-width Contents view instead of overlaying the page.
 * The original-PDF side-by-side view needs extra room before docking.
 */
export const CONTENTS_DOCK_MIN_WIDTH = 880;
export const CONTENTS_DOCK_MIN_WIDTH_ORIGINAL = 1160;

export type ContentsPresentation = 'docked' | 'full';

export function contentsPresentationFor(
  width: number,
  showOriginal: boolean,
): ContentsPresentation {
  const threshold = showOriginal
    ? CONTENTS_DOCK_MIN_WIDTH_ORIGINAL
    : CONTENTS_DOCK_MIN_WIDTH;
  return width >= threshold ? 'docked' : 'full';
}
