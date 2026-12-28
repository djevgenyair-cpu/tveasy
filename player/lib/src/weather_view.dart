import 'dart:async';
import 'dart:math';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/scheduler.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';

import 'weather.dart';

/// Виджет «Часы и погода»: живое небо, поверх него часы, дата и прогноз.
///
/// Такой же вид рисует админка для просмотра (server/public/widget.js): числа и порядок слоёв у них одинаковые,
/// поэтому менять их нужно в обоих местах. Всё движение считается от времени, без накопленного состояния.
class WeatherView extends StatefulWidget {
  const WeatherView({super.key, required this.info, this.forecast, this.clock = DateTime.now, this.animate = true});

  final WeatherWidgetInfo info;
  final Forecast? forecast;
  final DateTime Function() clock;

  /// false — застывшее небо (для тестов).
  final bool animate;

  @override
  State<WeatherView> createState() => _WeatherViewState();
}

class _WeatherViewState extends State<WeatherView> with SingleTickerProviderStateMixin {
  /// Плавно для снега и облаков и вдвое легче 60 кадров для слабых приставок.
  static const _frame = Duration(milliseconds: 32);

  late final Ticker _ticker = createTicker(_tick);
  final _time = ValueNotifier<double>(3);
  Duration _last = Duration.zero;
  Timer? _clockTimer;
  late WeatherFrame _content = _build();
  List<ui.Image> _clouds = const [];
  String? _cloudsKey;
  _Sprites? _sprites;

  WeatherFrame _build() => WeatherFrame(widget.info, widget.forecast, widget.clock());

  @override
  void initState() {
    super.initState();
    _loadClouds();
    _loadSprites();
    if (!widget.animate) return;
    _ticker.start();
    _clockTimer = Timer.periodic(const Duration(seconds: 1), (_) => _update());
  }

  @override
  void didUpdateWidget(WeatherView old) {
    super.didUpdateWidget(old);
    _content = _build();
    _loadClouds();
  }

  void _tick(Duration elapsed) {
    if (elapsed - _last < _frame) return;
    _last = elapsed;
    _time.value = 3 + elapsed.inMicroseconds / 1e6;
  }

  void _update() {
    final next = _build();
    if (next == _content) return;
    setState(() => _content = next);
    _loadClouds();
  }

  Future<void> _loadClouds() async {
    final key = '${_content.sky}/${_content.night}';
    if (key == _cloudsKey) return;
    _cloudsKey = key;
    final next = await _cloudImages(_content.sky, _content.night);
    if (!mounted || _cloudsKey != key) {
      for (final i in next) {
        i.dispose();
      }
      return;
    }
    final old = _clouds;
    setState(() => _clouds = next);
    // Прежние картинки ещё может рисовать текущий кадр.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      for (final i in old) {
        i.dispose();
      }
    });
  }

  Future<void> _loadSprites() async {
    final sprites = await _Sprites.load();
    if (mounted) setState(() => _sprites = sprites);
  }

  @override
  void dispose() {
    _clockTimer?.cancel();
    _ticker.dispose();
    _time.dispose();
    for (final i in _clouds) {
      i.dispose();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Stack(
        alignment: Alignment.topLeft,
        fit: StackFit.expand,
        children: [
          RepaintBoundary(child: CustomPaint(painter: _SkyPainter(_time, _content.sky, _content.night, _clouds), size: Size.infinite)),
          // Без картинок крупных цифр не показать, а грузятся они один раз и за доли секунды.
          if (_sprites case final sprites?)
            RepaintBoundary(child: CustomPaint(painter: _TextPainter(_content, sprites), size: Size.infinite)),
        ],
      );
}

/// Готовые картинки крупных цифр, месяца и молнии (assets/weather_*.png, их делает tool/weather_sprites.py).
///
/// Текст крупнее 250 точек Flutter рисует контуром, как и любую сложную фигуру. На некоторых приставках Android
/// после первого такого контура пропадает и он сам, и всё, что рисуется за ним: от виджета оставались небо и город.
/// Поэтому здесь только то, что рисуется без контуров: мелкий текст, картинки, круги, линии и прямоугольники.
class _Sprites {
  const _Sprites(this.bold, this.regular, this.icons);

  final ui.Image bold;
  final ui.Image regular;
  final ui.Image icons;

  // Размеры те же, что в tool/weather_sprites.py.
  static const _em = 400.0;
  static const _w = 300.0;
  static const _h = 340.0;
  static const _left = 16.0;
  static const _base = 310.0;
  static const _boldChars = '0123456789:';
  static const _regularChars = '0123456789+−°';

  static final _smoothly = Paint()..filterQuality = FilterQuality.medium;

  static Future<_Sprites>? _loading;

  /// Одни на все виджеты: загружаются при первом показе и остаются в памяти.
  static Future<_Sprites> load() => _loading ??= () async {
        final [bold, regular, icons] = await Future.wait([for (final n in const ['bold', 'regular', 'icons']) _image('assets/weather_$n.png')]);
        return _Sprites(bold, regular, icons);
      }();

  static Future<ui.Image> _image(String asset) async {
    final codec = await ui.instantiateImageCodecFromBuffer(await rootBundle.loadBuffer(asset));
    final image = (await codec.getNextFrame()).image;
    codec.dispose();
    return image;
  }

  /// Символ [char] размером [fontSize]: [x] — начало символа, [y] — базовая линия.
  void glyph(Canvas canvas, String char, bool isBold, double x, double y, double fontSize) {
    final i = (isBold ? _boldChars : _regularChars).indexOf(char);
    assert(i >= 0, 'Нет картинки для «$char»');
    if (i < 0) return;
    final k = fontSize / _em;
    canvas.drawImageRect(
      isBold ? bold : regular,
      Rect.fromLTWH(i % 7 * _w, i ~/ 7 * _h, _w, _h),
      Rect.fromLTWH(x - _left * k, y - _base * k, _w * k, _h * k),
      _smoothly,
    );
  }

  /// Месяц (0) или молния (1) в квадрате [to].
  void icon(Canvas canvas, int i, Rect to) {
    final side = icons.height.toDouble();
    canvas.drawImageRect(icons, Rect.fromLTWH(i * side, 0, side, side), to, _smoothly);
  }
}

/// Одинаковая последовательность «случайных» чисел здесь и в админке.
double Function() _random(int seed) {
  var s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

double _smooth(double a, double b, double x) {
  final k = ((x - a) / (b - a)).clamp(0.0, 1.0);
  return k * k * (3 - 2 * k);
}

Color _white(double a) => Color.fromRGBO(255, 255, 255, a);

// Небо сверху вниз: днём и ночью. Все цвета достаточно тёмные, чтобы белый текст читался издалека.
const _skies = <Sky, (List<int>, List<int>)>{
  Sky.clear: ([0xFF1558A6, 0xFF3F86CB, 0xFF78B0DC], [0xFF050B20, 0xFF101D42, 0xFF2B3A68]),
  Sky.partly: ([0xFF2464A8, 0xFF4B88C0, 0xFF7BA9CD], [0xFF070D21, 0xFF152142, 0xFF303D62]),
  Sky.cloudy: ([0xFF4A6078, 0xFF64798E, 0xFF8495A5], [0xFF0D131F, 0xFF1C2534, 0xFF343E4F]),
  Sky.fog: ([0xFF626F7A, 0xFF7B868F, 0xFF949DA4], [0xFF12171E, 0xFF232A33, 0xFF3B434C]),
  Sky.rain: ([0xFF2C3E51, 0xFF42576B, 0xFF5F7486], [0xFF080D16, 0xFF142030, 0xFF293848]),
  Sky.sleet: ([0xFF3A4C60, 0xFF536779, 0xFF73869A], [0xFF0A101B, 0xFF192434, 0xFF303D4F]),
  Sky.snow: ([0xFF46607C, 0xFF657F99, 0xFF8EA2B5], [0xFF0A1224, 0xFF1B2942, 0xFF3A4A66]),
  Sky.thunder: ([0xFF1B2433, 0xFF2F3B4E, 0xFF4B586A], [0xFF060911, 0xFF121926, 0xFF272F40]),
};

// Облака: непрозрачность, доля неба, цвет днём и ночью.
const _cloudLook = <Sky, (double, double, int, int)>{
  Sky.partly: (0.62, 0.42, 0xF4F8FC, 0x5D6B8C),
  Sky.cloudy: (0.85, 0.7, 0xC3CED8, 0x46526A),
  Sky.fog: (0.5, 0.85, 0xD5DADD, 0x5A636E),
  Sky.rain: (0.85, 0.75, 0x8B9CAC, 0x2E3B4E),
  Sky.sleet: (0.8, 0.75, 0xA3B2C0, 0x37445A),
  Sky.snow: (0.7, 0.7, 0xCBD6E0, 0x46557A),
  Sky.thunder: (0.95, 0.8, 0x5D6A7E, 0x232C3E),
};

const _cw = 512;
const _ch = 256;

/// Шум для облаков: по горизонтали повторяется без шва.
Float64List _noise(int seed) {
  final out = Float64List(_cw * _ch);
  final rnd = _random(seed);
  var amp = 0.5;
  for (var cells = 4; cells <= 128; cells *= 2) {
    final grid = Float64List(cells * (cells + 1));
    for (var i = 0; i < grid.length; i++) {
      grid[i] = rnd();
    }
    for (var y = 0; y < _ch; y++) {
      final gy = y / _ch * cells;
      final y0 = gy.floor();
      final fy = _smooth(0, 1, gy - y0);
      for (var x = 0; x < _cw; x++) {
        final gx = x / _cw * cells;
        final x0 = gx.floor();
        final fx = _smooth(0, 1, gx - x0);
        final x1 = (x0 + 1) % cells;
        final a = grid[y0 * cells + x0] * (1 - fx) + grid[y0 * cells + x1] * fx;
        final b = grid[(y0 + 1) * cells + x0] * (1 - fx) + grid[(y0 + 1) * cells + x1] * fx;
        out[y * _cw + x] += amp * (a * (1 - fy) + b * fy);
      }
    }
    amp /= 2;
  }
  return out;
}

Future<List<ui.Image>> _cloudImages(Sky sky, bool night) async {
  final look = _cloudLook[sky];
  if (look == null) return const [];
  final (_, cover, day, dark) = look;
  final color = night ? dark : day;
  final edge = 0.72 - cover * 0.42;
  final images = <ui.Image>[];
  for (final seed in const [104729, 7919]) {
    final n = _noise(seed);
    final px = Uint8List(_cw * _ch * 4);
    for (var y = 0; y < _ch; y++) {
      final fade = _smooth(0, 0.12, y / _ch) * (1 - _smooth(0.4, 0.95, y / _ch));
      for (var x = 0; x < _cw; x++) {
        final v = n[y * _cw + x];
        final above = n[max(0, y - 10) * _cw + x];
        final light = 0.86 + ((v - above) * 1.5).clamp(-0.22, 0.14); // верх облака светлее низа
        final alpha = _smooth(edge, edge + 0.2, v) * fade;
        final i = (y * _cw + x) * 4;
        for (var k = 0; k < 3; k++) {
          px[i + k] = (min(255, ((color >> (16 - 8 * k)) & 255) * light) * alpha).round(); // цвет, умноженный на прозрачность
        }
        px[i + 3] = (255 * alpha).round();
      }
    }
    final done = Completer<ui.Image>();
    ui.decodeImageFromPixels(px, _cw, _ch, ui.PixelFormat.rgba8888, done.complete);
    images.add(await done.future);
  }
  return images;
}

class _SkyPainter extends CustomPainter {
  _SkyPainter(this.time, this.sky, this.night, this.clouds) : super(repaint: time);

  final ValueNotifier<double> time;
  final Sky sky;
  final bool night;
  final List<ui.Image> clouds;

  @override
  bool shouldRepaint(_SkyPainter old) => old.sky != sky || old.night != night || old.clouds != clouds;

  @override
  void paint(Canvas canvas, Size size) {
    final (w, h, t) = (size.width, size.height, time.value);
    canvas.clipRect(Offset.zero & size);
    final (day, dark) = _skies[sky]!;
    canvas.drawRect(
      Offset.zero & size,
      Paint()..shader = ui.Gradient.linear(Offset.zero, Offset(0, h), [for (final c in night ? dark : day) Color(c)], const [0, 0.5, 1]),
    );
    if (sky == Sky.clear || sky == Sky.partly) night ? _stars(canvas, w, h, t) : _sun(canvas, w, h, t);
    _drawClouds(canvas, w, h, t);
    if (sky == Sky.thunder) _lightning(canvas, w, h, t);
    if (sky == Sky.rain) _rain(canvas, w, h, t, 240);
    if (sky == Sky.thunder) _rain(canvas, w, h, t, 320);
    if (sky == Sky.sleet) {
      _rain(canvas, w, h, t, 110);
      _snow(canvas, w, h, t, 90);
    }
    if (sky == Sky.snow) _snow(canvas, w, h, t, 210);
  }

  void _glow(Canvas canvas, double x, double y, double r, List<(double, Color)> stops) {
    canvas.drawCircle(
      Offset(x, y),
      r,
      Paint()..shader = ui.Gradient.radial(Offset(x, y), r, [for (final s in stops) s.$2], [for (final s in stops) s.$1]),
    );
  }

  void _drawClouds(Canvas canvas, double w, double h, double t) {
    if (clouds.isEmpty) return;
    final alpha = _cloudLook[sky]!.$1;
    final u = max(w, h);
    const layers = [(1.7, 0.62, -0.06, 0.006, 0.6), (1.25, 0.6, -0.02, 0.012, 1.0)];
    for (var i = 0; i < layers.length; i++) {
      final (lw, lh, y, speed, a) = layers[i];
      final sw = u * lw;
      final top = h * y + (sky == Sky.fog ? h * 0.42 : 0);
      // Повторяющаяся заливка: отдельные картинки встык дали бы заметную полосу.
      final at = Float64List(16)
        ..[0] = sw / _cw
        ..[5] = u * lh / _ch
        ..[10] = 1
        ..[12] = -((-t * speed * u - i * 0.4 * sw) % sw)
        ..[13] = top
        ..[15] = 1;
      canvas.drawRect(
        Rect.fromLTWH(0, top, w, u * lh),
        Paint()
          ..color = _white(alpha * a)
          ..shader = ui.ImageShader(clouds[i], TileMode.repeated, TileMode.clamp, at, filterQuality: FilterQuality.low),
      );
    }
  }

  void _sun(Canvas canvas, double w, double h, double t) {
    final u = max(w, h);
    final (x, y) = (w * 0.8, h * 0.1);
    _glow(canvas, x, y, u * 0.62 * (1 + 0.04 * sin(t * 0.5)), [
      (0, Color.fromRGBO(255, 236, 190, sky == Sky.partly ? 0.5 : 0.7)),
      (0.25, const Color.fromRGBO(255, 226, 170, 0.26)),
      (1, const Color.fromRGBO(255, 226, 170, 0)),
    ]);
    canvas.save();
    canvas.translate(x, y);
    canvas.rotate(t * 0.02);
    for (var i = 0; i < 12; i++) {
      final len = u * (0.42 + 0.12 * sin(t * 0.35 + i * 2.1));
      final wide = 0.05 + 0.02 * sin(i * 1.7);
      canvas.drawPath(
        Path()
          ..lineTo(cos(-wide) * len, sin(-wide) * len)
          ..lineTo(cos(wide) * len, sin(wide) * len)
          ..close(),
        Paint()..shader = ui.Gradient.radial(Offset.zero, len, const [Color.fromRGBO(255, 244, 214, 0.11), Color.fromRGBO(255, 244, 214, 0)]),
      );
      canvas.rotate(pi * 2 / 12);
    }
    canvas.restore();
    _glow(canvas, x, y, u * 0.075, const [
      (0, Color(0xFFFFFDF4)),
      (0.62, Color(0xFFFFF6D8)),
      (0.72, Color.fromRGBO(255, 240, 196, 0.55)),
      (1, Color.fromRGBO(255, 236, 186, 0)),
    ]);
  }

  void _stars(Canvas canvas, double w, double h, double t) {
    final rnd = _random(4242);
    final u = max(w, h);
    final count = sky == Sky.partly ? 60 : 150;
    for (var i = 0; i < count; i++) {
      final x = rnd() * w;
      final y = pow(rnd(), 1.4) * h * 0.85;
      final r = (0.5 + rnd() * 1.5) * (u / 1920);
      final a = 0.35 + 0.5 * sin(t * (0.25 + rnd() * 0.6) + rnd() * 6.3).abs();
      canvas.drawCircle(Offset(x, y), r, Paint()..color = _white(a));
    }
    final (x, y, r) = (w * 0.86, h * 0.14, u * 0.036);
    _glow(canvas, x, y, u * 0.24, const [(0, Color.fromRGBO(206, 220, 255, 0.34)), (1, Color.fromRGBO(206, 220, 255, 0))]);
    canvas.drawCircle(Offset(x, y), r, Paint()..color = const Color(0xFFF3F1E4));
    for (final (dx, dy, k) in const [(-0.35, -0.2, 0.26), (0.25, 0.3, 0.2), (0.3, -0.38, 0.14), (-0.2, 0.45, 0.13)]) {
      canvas.drawCircle(Offset(x + dx * r, y + dy * r), k * r, Paint()..color = const Color.fromRGBO(150, 156, 170, 0.32));
    }
  }

  void _rain(Canvas canvas, double w, double h, double t, int count) {
    final rnd = _random(1777);
    final u = max(w, h) / 1920;
    final paint = Paint()..strokeCap = StrokeCap.round;
    for (var i = 0; i < count; i++) {
      final near = rnd();
      final len = (34 + 70 * near) * u;
      final speed = (1000 + 1000 * near) * u;
      final y = (rnd() * (h + len) + t * speed) % (h + len) - len;
      final x = (rnd() * (w + h * 0.12) - (y + len) * 0.12) % (w + h * 0.12);
      paint
        ..color = Color.fromRGBO(220, 235, 248, 0.14 + 0.3 * near)
        ..strokeWidth = (1.2 + 1.6 * near) * u;
      canvas.drawLine(Offset(x, y), Offset(x - len * 0.12, y + len), paint);
    }
  }

  void _snow(Canvas canvas, double w, double h, double t, int count) {
    final rnd = _random(2718);
    final u = max(w, h) / 1920;
    final paint = Paint();
    for (var i = 0; i < count; i++) {
      final near = pow(rnd(), 2).toDouble();
      final r = (1.8 + 7 * near) * u;
      final speed = (38 + 110 * near) * u;
      final y = (rnd() * (h + 40) + t * speed) % (h + 40) - 20;
      final x = (rnd() * (w + 80) + sin(t * (0.3 + rnd() * 0.5) + i) * (18 + 34 * near) * u - t * 12 * u) % (w + 80) - 40;
      canvas.drawCircle(Offset(x, y), r * 1.7, paint..color = _white(0.18 * (0.6 + near)));
      canvas.drawCircle(Offset(x, y), r, paint..color = _white(0.55 + 0.35 * near));
    }
  }

  /// Молния раз в семь секунд: две короткие вспышки, без резкого мигания на весь экран.
  void _lightning(Canvas canvas, double w, double h, double t) {
    final at = t % 7 - 1.2;
    if (at < 0 || at > 0.9) return;
    final power = max(1 - at / 0.25, at > 0.3 ? 0.8 * (1 - (at - 0.3) / 0.6) : 0.0);
    if (power <= 0) return;
    final rnd = _random(31 + (t / 7).floor() * 97);
    var x = w * (0.42 + rnd() * 0.4);
    var y = 0.0;
    final u = max(w, h);
    _glow(canvas, x, h * 0.12, u * 0.55, [(0, Color.fromRGBO(196, 208, 255, 0.42 * power)), (1, const Color.fromRGBO(196, 208, 255, 0))]);
    final bolt = [Offset(x, y)];
    while (y < h * 0.52) {
      x += (rnd() - 0.5) * w * 0.05;
      y += h * (0.03 + rnd() * 0.04);
      bolt.add(Offset(x, y));
    }
    // Отрезками, а не одним контуром: почему — в комментарии к _Sprites.
    final glow = Paint()
      ..color = Color.fromRGBO(200, 212, 255, 0.3 * power)
      ..strokeWidth = u * 0.008;
    final core = Paint()
      ..color = _white(power)
      ..strokeWidth = u * 0.002
      ..strokeCap = StrokeCap.round;
    for (final paint in [glow, core]) {
      for (var i = 1; i < bolt.length; i++) {
        canvas.drawLine(bolt[i - 1], bolt[i], paint);
      }
    }
  }
}

const _yellow = Color(0xFFFFD04A);
const _drop = Color(0xFF8FD0FF);
const _solid = Color(0xFFFFFFFF);

/// Значок погоды в квадрате со стороной s.
void _icon(Canvas canvas, _Sprites sprites, Sky sky, bool night, double x, double y, double s) {
  canvas.save();
  canvas.translate(x, y);
  canvas.scale(s / 100);
  void dot(double cx, double cy, double r, Color c) => canvas.drawCircle(Offset(cx, cy), r, Paint()..color = c);
  void line(double x1, double y1, double x2, double y2, Color c, double w) => canvas.drawLine(
      Offset(x1, y1),
      Offset(x2, y2),
      Paint()
        ..color = c
        ..strokeWidth = w
        ..strokeCap = StrokeCap.round);
  void light(double cx, double cy, double r) {
    if (night) {
      sprites.icon(canvas, 0, Rect.fromCircle(center: Offset(cx, cy), radius: r * 50 / 32));
      return;
    }
    dot(cx, cy, r, _yellow);
    for (var i = 0; i < 8; i++) {
      final a = i * pi / 4;
      line(cx + cos(a) * r * 1.4, cy + sin(a) * r * 1.4, cx + cos(a) * r * 1.75, cy + sin(a) * r * 1.75, _yellow, r * 0.24);
    }
  }

  void cloud(double dy) {
    dot(30, 58 + dy, 17, _solid);
    dot(50, 45 + dy, 23, _solid);
    dot(73, 57 + dy, 18, _solid);
    canvas.drawRect(Rect.fromLTWH(30, 55 + dy, 43, 20), Paint()..color = _solid);
  }

  switch (sky) {
    case Sky.clear:
      light(50, 50, 24);
    case Sky.partly:
      light(66, 34, 17);
      cloud(9);
    case Sky.cloudy:
      cloud(2);
    case Sky.fog:
      cloud(-14);
      line(20, 74, 80, 74, _solid, 6);
      line(30, 88, 70, 88, _solid, 6);
    case Sky.rain:
      cloud(-14);
      for (final v in const [30.0, 50.0, 70.0]) {
        line(v + 3, 72, v - 3, 90, _drop, 6);
      }
    case Sky.snow:
      cloud(-14);
      dot(30, 76, 5.5, _solid);
      dot(50, 86, 5.5, _solid);
      dot(70, 76, 5.5, _solid);
    case Sky.sleet:
      cloud(-14);
      line(33, 72, 28, 88, _drop, 6);
      dot(52, 84, 5.5, _solid);
      line(75, 72, 70, 88, _drop, 6);
    case Sky.thunder:
      cloud(-14);
      sprites.icon(canvas, 1, const Rect.fromLTWH(0, 0, 100, 100));
  }
  canvas.restore();
}

/// Текст и плашки прогноза: перерисовываются, только когда меняется содержимое.
class _TextPainter extends CustomPainter {
  _TextPainter(this.f, this.sprites);

  final WeatherFrame f;
  final _Sprites sprites;

  @override
  bool shouldRepaint(_TextPainter old) => old.f != f || old.sprites != sprites;

  @override
  void paint(Canvas canvas, Size size) {
    final (w, h) = (size.width, size.height);
    if (w <= 0 || h <= 0) return;
    final portrait = h > w;
    final u = min(w, h) / 1080;

    // x — левый край, середина или правый край строки, y — её базовая линия.
    // sprite — рисовать готовыми картинками: для часов и температуры, у них размер контурный (см. _Sprites).
    void text(String s, double x, double y, double fontSize, {bool bold = false, TextAlign align = TextAlign.left, double alpha = 1, double maxWidth = 0, bool sprite = false}) {
      TextPainter layout(double n) => TextPainter(
            text: TextSpan(
              text: s,
              style: TextStyle(fontFamily: 'Golos Text', fontWeight: bold ? FontWeight.w700 : FontWeight.w400, fontSize: n * u, color: _white(alpha)),
            ),
            textDirection: TextDirection.ltr,
            maxLines: 1,
          )..layout();
      var p = layout(fontSize);
      if (maxWidth > 0 && p.width > maxWidth) {
        final smaller = layout(fontSize * maxWidth / p.width);
        p.dispose();
        p = smaller;
      }
      final left = switch (align) { TextAlign.center => x - p.width / 2, TextAlign.right => x - p.width, _ => x };
      if (sprite) {
        for (var i = 0; i < s.length; i++) {
          sprites.glyph(canvas, s[i], bold, left + p.getOffsetForCaret(TextPosition(offset: i), Rect.zero).dx, y, fontSize * u);
        }
      } else {
        p.paint(canvas, Offset(left, y - p.computeDistanceToActualBaseline(TextBaseline.alphabetic)));
      }
      p.dispose();
    }

    const center = TextAlign.center;
    final pad = 96 * u;
    final (time, date, temp) = (f.time, f.date, f.temp);

    if (temp == null) {
      final c = h / 2;
      if (time != null) text(time, w / 2, c + (date != null ? 90 : 160) * u, portrait ? 360 : 460, bold: true, align: center, sprite: true);
      if (date != null) text(date, w / 2, c + (time != null ? 230 : 30) * u, time != null ? 76 : 120, align: center, maxWidth: w - 2 * pad);
      return;
    }

    void strip(List<ForecastCell> cells, double x, double y, double width, double height) {
      if (cells.isEmpty) return;
      canvas.drawRRect(
        RRect.fromRectAndRadius(Rect.fromLTWH(x, y, width, height), Radius.circular(36 * u)),
        Paint()..color = const Color.fromRGBO(10, 22, 40, 0.3),
      );
      final cell = width / cells.length;
      for (var i = 0; i < cells.length; i++) {
        final c = cells[i];
        final cx = x + cell * (i + 0.5);
        final base = y + height - 32 * u;
        text(c.head, cx, y + 58 * u, 36, align: center, alpha: 0.9, maxWidth: cell - 16 * u);
        _icon(canvas, sprites, c.sky, c.night, cx - 48 * u, y + 76 * u, 96 * u);
        final low = c.low;
        if (low == null) {
          text(c.temp, cx, base, 50, bold: true, align: center);
        } else {
          text(c.temp, cx - 8 * u, base, 50, bold: true, align: TextAlign.right);
          text(low, cx + 12 * u, base, 42, alpha: 0.8);
        }
      }
    }

    final gap = 32 * u;
    final box = 250 * u;
    final bottom = h - 92 * u;
    if (portrait) {
      var y = h * 0.095;
      text(f.city, w / 2, y, 64, align: center, maxWidth: w - 2 * pad);
      if (time != null) text(time, w / 2, y += 320 * u, 340, bold: true, align: center, sprite: true);
      if (date != null) text(date, w / 2, y += 105 * u, 62, align: center, maxWidth: w - 2 * pad);
      final ty = max(y + 330 * u, h * 0.52);
      text(temp, w / 2, ty, 250, align: center, sprite: true);
      text(f.sky.label, w / 2, ty + 95 * u, 60, align: center, maxWidth: w - 2 * pad);
      strip(f.hours, pad, bottom - 2 * box - gap, w - 2 * pad, box);
      strip(f.days, pad, bottom - box, w - 2 * pad, box);
    } else {
      final base = h * 0.56;
      final left = time != null || date != null;
      text(f.city, pad, 140 * u, 60, maxWidth: w * 0.55);
      if (time != null) text(time, pad - 14 * u, base, 380, bold: true, sprite: true);
      if (date != null) text(date, pad, time != null ? base + 104 * u : base, time != null ? 64 : 88, maxWidth: w * 0.52);
      final x = left ? w - pad : pad;
      final align = left ? TextAlign.right : TextAlign.left;
      text(temp, x, base, left ? 260 : 380, align: align, sprite: true);
      text(f.sky.label, x, base + 104 * u, 56, align: align, maxWidth: w * 0.36);
      final half = (w - 2 * pad - gap) / 2;
      strip(f.hours, pad, bottom - box, half, box);
      strip(f.days, pad + half + gap, bottom - box, half, box);
    }
    text('Прогноз: MET Norway, CC BY 4.0', w - pad, h - 36 * u, 22, align: TextAlign.right, alpha: 0.7);
  }
}
