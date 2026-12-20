import 'book_store.dart';
import 'book_store_web.dart';

Future<BookStore> createBookStore() async {
  final store = WebBookStore();
  await store.ensureBaseDirectories();
  return store;
}
