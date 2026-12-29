import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:tveasy_player/src/cache.dart';
import 'package:tveasy_player/src/models.dart';
import 'package:tveasy_player/src/playlist_player.dart';

/// Картинка сплошного цвета в кэше плеера.
Future<Map<String, dynamic>> _picture(MediaCache cache, int id, Color color) async {
  final recorder = ui.PictureRecorder();
  Canvas(recorder).drawColor(color, BlendMode.src);
  final image = await recorder.endRecording().toImage(80, 60);
  final bytes = (await image.toByteData(format: ui.ImageByteFormat.png))!.buffer.asUint8List();
  final json = {'id': id, 'type': 'image', 'size': bytes.length, 'sha256': '$id' * 64, 'ext': '.png'};
  cache.fileFor(MediaInfo.fromJson(json)).writeAsBytesSync(bytes);
  return json;
}

Map<String, dynamic> _broken(MediaCache cache, int id) {
  final json = {'id': id, 'type': 'image', 'size': 3, 'sha256': '$id' * 64, 'ext': '.png'};
  cache.fileFor(MediaInfo.fromJson(json)).writeAsBytesSync([1, 2, 3]);
  return json;
}

Manifest _manifest(String version, List<Map<String, dynamic>> media, {bool lite = false}) => Manifest.fromJson({
      'version': version,
      'lite': lite,
      'displayName': 'Экран',
      'media': media,
      'playlists': [
        {
          'id': 1,
          'name': 'Витрина',
          'items': [
            for (final m in media) {'mediaId': m['id'], 'duration': 5},
          ],
        },
      ],
      'schedule': <Object>[],
    });

void main() {
  final screen = GlobalKey();
  Widget app(Manifest m, MediaCache cache) => MaterialApp(
        home: RepaintBoundary(key: screen, child: PlaylistPlayer(playlist: m.playlists.first, manifest: m, cache: cache)),
      );

  /// Цвет середины экрана.
  Future<Color> color(WidgetTester tester) async => (await tester.runAsync(() async {
        final image = await (screen.currentContext!.findRenderObject()! as RenderRepaintBoundary).toImage();
        final data = (await image.toByteData())!;
        final i = (image.height ~/ 2 * image.width + image.width ~/ 2) * 4;
        return Color.fromARGB(255, data.getUint8(i), data.getUint8(i + 1), data.getUint8(i + 2));
      }))!;

  /// Проматывает показ и возвращает цвета, которые были на экране.
  Future<List<Color>> play(WidgetTester tester, Duration time) async {
    final seen = <Color>[];
    const step = Duration(milliseconds: 100);
    for (var t = Duration.zero; t < time; t += step) {
      await tester.pump(step);
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 10))); // чтение файлов
      seen.add(await color(tester));
    }
    return seen;
  }

  bool dark(Color c) => c.r + c.g + c.b < 0.9;
  const red = Color(0xFFFF0000);
  const green = Color(0xFF00FF00);
  const blue = Color(0xFF0000FF);

  late MediaCache cache;
  setUp(() async => cache = await MediaCache.at(await Directory.systemTemp.createTemp('tveasy_seamless')));
  tearDown(() => cache.root.delete(recursive: true));

  testWidgets('картинки сменяются без чёрных кадров, битая пропускается', (tester) async {
    final media = (await tester.runAsync(() async => [await _picture(cache, 1, red), _broken(cache, 2), await _picture(cache, 3, green)]))!;
    await tester.pumpWidget(app(_manifest('1', media), cache));
    await play(tester, const Duration(seconds: 1));
    expect(await color(tester), red);

    final seen = await play(tester, const Duration(seconds: 12));
    expect(seen.where(dark), isEmpty);
    expect(seen, contains(green));
    expect(seen.last, red); // круг замкнулся
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('новый плейлист сменяет прежний файл без чёрных кадров', (tester) async {
    final media = (await tester.runAsync(() async => [await _picture(cache, 1, red), await _picture(cache, 2, green), await _picture(cache, 3, blue)]))!;
    await tester.pumpWidget(app(_manifest('1', media.take(2).toList()), cache));
    await play(tester, const Duration(seconds: 1));
    await tester.pumpWidget(app(_manifest('2', [media[2]]), cache));
    final seen = await play(tester, const Duration(seconds: 2));
    expect(seen.where(dark), isEmpty);
    expect(seen.last, blue);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('на слабой приставке файлы сменяются сразу, без растворения и чёрных кадров', (tester) async {
    final media = (await tester.runAsync(() async => [await _picture(cache, 1, red), await _picture(cache, 2, green)]))!;
    await tester.pumpWidget(app(_manifest('1', media, lite: true), cache));
    await play(tester, const Duration(seconds: 1));
    final seen = await play(tester, const Duration(seconds: 12));
    expect(seen.toSet(), {red, green});

    // Переключение отметки не перезапускает показ.
    final now = await color(tester);
    await tester.pumpWidget(app(_manifest('1', media), cache));
    await tester.pump();
    expect(await color(tester), now);
    await tester.pumpWidget(const SizedBox());
  });
}
