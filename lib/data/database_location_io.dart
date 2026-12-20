import 'package:path_provider/path_provider.dart';

Future<String> databaseDirectoryPath() async {
  final dir = await getApplicationSupportDirectory();
  return dir.path;
}
