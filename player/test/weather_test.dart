import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tveasy_player/src/models.dart';
import 'package:tveasy_player/src/weather.dart';
import 'package:tveasy_player/src/weather_view.dart';

/// 28 декабря 2026, 12:41 в Казани (UTC+3).
final now = DateTime.utc(2026, 12, 28, 9, 41);
final hour = DateTime.utc(2026, 12, 28, 9).millisecondsSinceEpoch;

Map<String, dynamic> manifest({String kind = 'snow', bool night = false}) => {
      'version': 'v1',
      'displayName': 'Зал',
      'playlists': [
        {'id': 1, 'name': 'Кафе', 'items': [{'mediaId': 5, 'duration': 15}]},
      ],
      'media': [
        {
          'id': 5, 'type': 'weather', 'size': 0, 'sha256': 'ab' * 32, 'ext': '', 'expiresAt': null,
          'widget': {'clock': true, 'date': true, 'weather': true, 'city': {'id': '16', 'name': 'Казань'}},
        },
      ],
      'schedule': <dynamic>[],
      'weather': {
        '16': {
          'offset': 180,
          'hours': [
            for (var i = 0; i < 12; i++) {'at': hour + i * 3600000, 'temp': -6 - i * 0.4, 'kind': i == 0 ? kind : 'cloudy', 'night': night},
          ],
          'days': [
            {'date': '2026-12-28', 'min': -9, 'max': -5, 'kind': 'snow'},
            {'date': '2026-12-29', 'min': -11.4, 'max': -4.6, 'kind': 'snow'},
            {'date': '2026-12-30', 'min': -14, 'max': 0.2, 'kind': 'partly'},
            {'date': '2026-12-31', 'min': 1, 'max': 3, 'kind': 'thunder'},
            {'date': '2027-01-01', 'min': 1, 'max': 3, 'kind': 'rain'},
          ],
        },
      },
    };

/// Запоминает и высоту строк: после рисования их уже не измерить.
class _TextHeights extends TestRecordingCanvas {
  final heights = <double>[];

  @override
  void noSuchMethod(Invocation invocation) {
    if (invocation.memberName == #drawParagraph) heights.add((invocation.positionalArguments.first as ui.Paragraph).height);
    super.noSuchMethod(invocation);
  }
}

void main() {
  test('манифест: настройки виджета и прогноз', () {
    final m = Manifest.fromJson(manifest());
    final info = m.mediaById[5]!.weather!;
    expect(info.cityName, 'Казань');
    final f = WeatherFrame(info, m.forecasts[info.cityId], now);
    expect((f.time, f.date, f.temp, f.sky), ('12:41', 'Понедельник, 28 декабря', '−6°', Sky.snow));
    expect(f.hours.map((h) => h.head), ['15:00', '18:00', '21:00']);
    expect(f.days.map((d) => (d.head, d.temp, d.low)), [('Завтра', '−5°', '−11°'), ('Среда', '0°', '−14°'), ('Четверг', '+3°', '+1°')]);
  });

  test('без связи прогноз кончается, остаются часы по времени города', () {
    final m = Manifest.fromJson(manifest());
    final info = m.mediaById[5]!.weather!;
    final f = WeatherFrame(info, m.forecasts['16'], now.add(const Duration(days: 2)));
    expect((f.temp, f.time, f.hours.length, f.days.length), (null, '12:41', 0, 0));
    expect(Manifest.fromJson({...manifest()}..remove('weather')).forecasts, isEmpty);
  });

  testWidgets('рисуется при любой погоде, днём и ночью, на обоих экранах', (tester) async {
    for (final weight in ['Regular', 'Bold']) {
      final bytes = File('fonts/GolosText-$weight.ttf').readAsBytesSync();
      await (FontLoader('Golos Text')..addFont(Future.value(ByteData.sublistView(bytes)))).load();
    }
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final shots = Platform.environment['WEATHER_SHOTS']; // папка для снимков, если их нужно посмотреть
    for (final (sky, night, size) in [
      for (final s in Sky.values) (s, false, const Size(1920, 1080)),
      (Sky.clear, true, const Size(1920, 1080)),
      (Sky.snow, true, const Size(1080, 1920)),
    ]) {
      tester.view.physicalSize = size;
      final m = Manifest.fromJson(manifest(kind: sky.name, night: night));
      final view = RepaintBoundary(
        child: WeatherView(key: UniqueKey(), info: m.media.single.weather!, forecast: m.forecasts['16'], clock: () => now, animate: false),
      );
      await tester.runAsync(() async {
        await tester.pumpWidget(view);
        await Future<void>.delayed(const Duration(milliseconds: 300)); // облака готовятся в фоне
      });
      await tester.pump();
      expect(tester.takeException(), isNull);
      if (shots != null) {
        final box = tester.renderObject<RenderRepaintBoundary>(find.byType(RepaintBoundary).first);
        await tester.runAsync(() async {
          final png = await (await box.toImage()).toByteData(format: ui.ImageByteFormat.png);
          File('$shots/${sky.name}${night ? '-night' : ''}.png').writeAsBytesSync(png!.buffer.asUint8List());
        });
      }
    }
  });

  // На некоторых приставках Android после первого контура пропадает всё, что рисуется за ним (см. _Sprites).
  testWidgets('часы и прогноз рисуются без контуров и огромного текста', (tester) async {
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    for (final (kind, night, size, at) in [
      for (final s in Sky.values) (s.name, false, const Size(1920, 1080), now),
      ('clear', true, const Size(1920, 1080), now),
      ('partly', true, const Size(1080, 1920), now),
      ('snow', false, const Size(1920, 1080), now.add(const Duration(days: 2))), // без прогноза — часы во весь экран
    ]) {
      tester.view.physicalSize = size;
      final m = Manifest.fromJson(manifest(kind: kind, night: night));
      await tester.runAsync(() async {
        await tester.pumpWidget(
          WeatherView(key: UniqueKey(), info: m.media.single.weather!, forecast: m.forecasts['16'], clock: () => at, animate: false),
        );
        await Future<void>.delayed(const Duration(milliseconds: 300));
      });
      await tester.pump();
      final canvas = _TextHeights();
      tester.widget<CustomPaint>(find.byType(CustomPaint).last).painter!.paint(canvas, size);
      final calls = [for (final c in canvas.invocations) c.invocation];
      expect(calls.where((c) => c.memberName == #drawPath), isEmpty, reason: '$kind, ночь: $night');
      expect(canvas.heights, isNotEmpty);
      expect(canvas.heights.every((h) => h < 200), isTrue, reason: '$kind: ${canvas.heights}');
      expect(calls.where((c) => c.memberName == #drawImageRect).length, greaterThanOrEqualTo(5), reason: 'крупные цифры — картинками');
    }
  });

  testWidgets('анимация идёт и останавливается вместе с виджетом', (tester) async {
    final m = Manifest.fromJson(manifest());
    await tester.pumpWidget(WeatherView(info: m.media.single.weather!, forecast: m.forecasts['16'], clock: () => now));
    await tester.pump(const Duration(seconds: 1));
    expect(tester.hasRunningAnimations, isTrue);
    await tester.pumpWidget(const SizedBox());
    expect(tester.takeException(), isNull);
  });
}
