import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:tveasy_player/src/html_view.dart';

void main() {
  test('страница из кэша открывается по местному адресу, другие файлы — нет', () async {
    final dir = await Directory.systemTemp.createTemp('tveasy_html');
    final page = File('${dir.path}/7_abc.html')..writeAsStringSync('<b>Скидка</b>');
    File('${dir.path}/manifest.json').writeAsStringSync('{}');

    final uri = (await LocalPages.start()).uriFor(page);
    expect(uri.host, '127.0.0.1');
    final r = await http.get(uri);
    expect(r.statusCode, 200);
    expect(r.headers['content-type'], contains('text/html'));
    expect(r.body, contains('<b>'));
    expect((await http.get(uri.resolve('manifest.json'))).statusCode, 404);
    expect((await http.get(uri.resolve('/'))).statusCode, 404);
    await dir.delete(recursive: true);
  });
}
