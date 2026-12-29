import 'dart:io';
import 'dart:ui';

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
    final lite = (await LocalPages.start()).uriFor(page, lite: true);
    expect(lite.toString(), '$uri?lite');
    expect((await http.get(lite)).statusCode, 200);
    await dir.delete(recursive: true);
  });

  test('на слабой приставке страница рисуется не крупнее 720p', () {
    expect(liteScale(const Size(1920, 1080)), closeTo(2 / 3, 1e-9));
    expect(liteScale(const Size(2160, 3840)), closeTo(1 / 3, 1e-9));
    expect(liteScale(const Size(1280, 720)), 1);
    expect(liteScale(Size.zero), 1);
  });
}
