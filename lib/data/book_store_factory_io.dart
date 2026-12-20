import 'package:path_provider/path_provider.dart';

import 'book_store.dart';
import 'book_store_io.dart';

Future<BookStore> createBookStore() async {
  final dir = await getApplicationSupportDirectory();
  final store = IoBookStore(dir.path);
  await store.ensureBaseDirectories();
  return store;
}
