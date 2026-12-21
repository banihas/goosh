import 'dart:convert';

import 'package:flutter/foundation.dart';

import '../../data/book_repository.dart';

/// Device-local library sort order.
enum LibrarySort {
  lastRead('Last read'),
  added('Recently added'),
  title('Title A-Z'),
  author('Author A-Z'),
  unfinished('Unfinished first');

  const LibrarySort(this.label);
  final String label;
}

/// Device-local reading-status filter.
enum LibraryFilter {
  all('All'),
  reading('Reading'),
  finished('Completed');

  const LibraryFilter(this.label);
  final String label;
}

/// Persisted device-local library browsing preferences (sort + status filter).
/// Never uploaded to Supabase.
@immutable
class LibraryPrefs {
  const LibraryPrefs({
    this.sort = LibrarySort.lastRead,
    this.filter = LibraryFilter.all,
    this.collectionId,
  });

  static const defaults = LibraryPrefs();
  static const Object _unset = Object();

  final LibrarySort sort;
  final LibraryFilter filter;

  /// Selected device-local collection filter, or null for all books.
  final String? collectionId;

  LibraryPrefs copyWith({
    LibrarySort? sort,
    LibraryFilter? filter,
    Object? collectionId = _unset,
  }) {
    return LibraryPrefs(
      sort: sort ?? this.sort,
      filter: filter ?? this.filter,
      collectionId: collectionId == _unset
          ? this.collectionId
          : collectionId as String?,
    );
  }

  Map<String, dynamic> toJson() => {
    'sort': sort.name,
    'filter': filter.name,
    if (collectionId != null) 'collectionId': collectionId,
  };

  /// Persisted string omits defaults so legacy/empty rows decode cleanly.
  String encode() {
    if (sort == defaults.sort &&
        filter == defaults.filter &&
        collectionId == null) {
      return '{}';
    }
    return jsonEncode(toJson());
  }

  factory LibraryPrefs.fromJson(Map<String, dynamic> json) {
    final collection = json['collectionId'];
    return LibraryPrefs(
      sort: LibrarySort.values.firstWhere(
        (value) => value.name == json['sort'],
        orElse: () => defaults.sort,
      ),
      filter: LibraryFilter.values.firstWhere(
        (value) => value.name == json['filter'],
        orElse: () => defaults.filter,
      ),
      collectionId: collection is String && collection.isNotEmpty
          ? collection
          : null,
    );
  }

  static LibraryPrefs decode(String? jsonString) {
    if (jsonString == null || jsonString.trim().isEmpty) return defaults;
    try {
      final decoded = jsonDecode(jsonString);
      if (decoded is Map<String, dynamic>) {
        return LibraryPrefs.fromJson(decoded);
      }
    } catch (_) {
      // Fall back to defaults for malformed input.
    }
    return defaults;
  }

  @override
  bool operator ==(Object other) =>
      other is LibraryPrefs &&
      other.sort == sort &&
      other.filter == filter &&
      other.collectionId == collectionId;

  @override
  int get hashCode => Object.hash(sort, filter, collectionId);
}

/// Applies case-insensitive title/author search, status filter, and sort.
/// Results preserve responsive grid/shelf rendering; the input list is not
/// mutated.
List<LibraryBook> filterAndSortLibrary(
  List<LibraryBook> entries, {
  required LibraryPrefs prefs,
  String query = '',
  Set<String>? collectionBookIds,
}) {
  final needle = query.trim().toLowerCase();
  final activeCollection = prefs.collectionId != null &&
          collectionBookIds != null
      ? collectionBookIds
      : null;
  final filtered = entries.where((entry) {
    if (activeCollection != null &&
        !activeCollection.contains(entry.book.id)) {
      return false;
    }
    final finished = entry.finished;
    switch (prefs.filter) {
      case LibraryFilter.all:
        break;
      case LibraryFilter.reading:
        if (finished || entry.position == null) return false;
      case LibraryFilter.finished:
        if (!finished) return false;
    }
    if (needle.isEmpty) return true;
    final title = entry.book.title.toLowerCase();
    final author = entry.book.author.toLowerCase();
    return title.contains(needle) || author.contains(needle);
  }).toList();

  int titleCompare(LibraryBook a, LibraryBook b) {
    final result = a.book.title.toLowerCase().compareTo(
      b.book.title.toLowerCase(),
    );
    if (result != 0) return result;
    return a.book.addedAt.compareTo(b.book.addedAt);
  }

  switch (prefs.sort) {
    case LibrarySort.lastRead:
      filtered.sort((a, b) {
        final aDate = a.book.lastOpenedAt ?? a.book.addedAt;
        final bDate = b.book.lastOpenedAt ?? b.book.addedAt;
        return bDate.compareTo(aDate);
      });
    case LibrarySort.added:
      filtered.sort((a, b) => b.book.addedAt.compareTo(a.book.addedAt));
    case LibrarySort.title:
      filtered.sort(titleCompare);
    case LibrarySort.author:
      filtered.sort((a, b) {
        final byAuthor = a.book.author.toLowerCase().compareTo(
          b.book.author.toLowerCase(),
        );
        if (byAuthor != 0) return byAuthor;
        return titleCompare(a, b);
      });
    case LibrarySort.unfinished:
      filtered.sort((a, b) {
        if (a.finished != b.finished) return a.finished ? 1 : -1;
        final aDate = a.book.lastOpenedAt ?? a.book.addedAt;
        final bDate = b.book.lastOpenedAt ?? b.book.addedAt;
        return bDate.compareTo(aDate);
      });
  }
  return filtered;
}
