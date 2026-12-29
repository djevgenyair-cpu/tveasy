import 'package:flutter_test/flutter_test.dart';
import 'package:tveasy_player/src/video_watch.dart';

void main() {
  const step = Duration(milliseconds: 500);
  const length = Duration(seconds: 60);

  /// Сколько видео стоит на месте, прежде чем его сменят.
  Duration still(VideoWatch w, Duration position, [Duration length = length]) {
    for (var t = step; t < const Duration(minutes: 1); t += step) {
      if (w.tick(step, position, length)) return t;
    }
    fail('видео повесило экран');
  }

  test('медленное видео не обрывается', () {
    final w = VideoWatch();
    // Вчетверо медленнее: 60 секунд видео идут 4 минуты.
    for (var ms = 0; ms <= 60000; ms += 125) {
      expect(w.tick(step, Duration(milliseconds: ms), length), isFalse);
    }
  });

  test('неверная или неизвестная длина не обрывает видео', () {
    for (final wrong in [Duration.zero, const Duration(seconds: 5)]) {
      final w = VideoWatch();
      for (var ms = 0; ms <= 60000; ms += 500) {
        expect(w.tick(step, Duration(milliseconds: ms), wrong), isFalse);
      }
    }
  });

  test('после ошибки видео играет дальше, если идёт', () {
    final w = VideoWatch()..tick(step, const Duration(seconds: 1), length);
    w.onError();
    expect(w.tick(step, const Duration(seconds: 2), length), isFalse);
    expect(still(w, const Duration(seconds: 2)), VideoWatch.stallLimit);
  });

  test('остановившееся видео не вешает экран', () {
    expect(still(VideoWatch()..tick(step, Duration.zero, length), Duration.zero), VideoWatch.stallLimit);
    expect(still(VideoWatch()..tick(step, length, length), length), VideoWatch.shortLimit);
    final failed = VideoWatch()..tick(step, Duration.zero, length);
    failed.onError();
    expect(still(failed, Duration.zero), VideoWatch.shortLimit);
  });
}
