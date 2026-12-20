import '../../data/database.dart';

/// Resolves the single most-specific active table-of-contents entry for the
/// current reading location.
///
/// Within [currentChapterId], entries whose target paragraph is at or before
/// the current anchor in global paragraph order are candidates. The entry with
/// the latest target order at or before the anchor wins; ties on a shared
/// target paragraph are broken by depth (deepest/most specific) and then by
/// later [TocEntry.orderIndex]. Entries whose target paragraph is missing are
/// ignored when any located entry exists, and fall back to the first chapter
/// entry when none can be located.
String? resolveActiveTocEntryId({
  required List<TocEntry> tocEntries,
  required String? currentChapterId,
  required Map<String, int> paragraphOrderById,
  required Map<String, String> paragraphChapterById,
  String? anchorParagraphId,
}) {
  if (tocEntries.isEmpty) return null;
  final chapterId =
      currentChapterId ?? paragraphChapterById[anchorParagraphId];
  if (chapterId == null) return null;

  int? fallbackChapterOrder;
  for (final entry in paragraphChapterById.entries) {
    if (entry.value != chapterId) continue;
    final order = paragraphOrderById[entry.key];
    if (order == null) continue;
    if (fallbackChapterOrder == null || order < fallbackChapterOrder) {
      fallbackChapterOrder = order;
    }
  }
  final anchorOrder =
      paragraphOrderById[anchorParagraphId] ?? fallbackChapterOrder ?? 0;

  final sorted = [...tocEntries]
    ..sort((a, b) => a.orderIndex.compareTo(b.orderIndex));

  final located = <({TocEntry entry, int targetOrder})>[];
  final unlocated = <TocEntry>[];
  for (final entry in sorted) {
    final paragraphChapter = paragraphChapterById[entry.targetParagraphId];
    final effectiveChapter = paragraphChapter ?? entry.targetChapterId;
    if (effectiveChapter != chapterId) continue;
    final targetOrder = paragraphOrderById[entry.targetParagraphId];
    if (targetOrder == null) {
      unlocated.add(entry);
    } else {
      located.add((entry: entry, targetOrder: targetOrder));
    }
  }

  if (located.isEmpty) {
    if (unlocated.isEmpty) return null;
    return unlocated.first.id;
  }

  final candidates = located
      .where((candidate) => candidate.targetOrder <= anchorOrder)
      .toList(growable: false);
  if (candidates.isEmpty) return null;

  var bestOrder = candidates.first.targetOrder;
  for (final candidate in candidates) {
    if (candidate.targetOrder > bestOrder) bestOrder = candidate.targetOrder;
  }
  final atLatestTarget = candidates
      .where((candidate) => candidate.targetOrder == bestOrder)
      .toList(growable: false);

  var best = atLatestTarget.first;
  for (final candidate in atLatestTarget.skip(1)) {
    if (candidate.entry.depth > best.entry.depth ||
        (candidate.entry.depth == best.entry.depth &&
            candidate.entry.orderIndex > best.entry.orderIndex)) {
      best = candidate;
    }
  }
  return best.entry.id;
}
