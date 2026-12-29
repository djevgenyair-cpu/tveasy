import 'dart:async';
import 'dart:io';
import 'dart:math' as math;

import 'package:flutter/widgets.dart';
import 'package:webview_all/webview_all.dart';

/// Отдаёт страницы из кэша встроенному браузеру по адресу http://127.0.0.1. С обычным адресом, а не
/// file://, одинаково на всех системах работают видео с YouTube, запросы к сайтам и память страницы.
class LocalPages {
  LocalPages._(this._server);

  /// Постоянный порт: от него зависит память страницы (localStorage). Занят — берём любой свободный.
  static const _port = 47813;
  static Future<LocalPages>? _instance;

  final HttpServer _server;
  final _files = <String, File>{};

  static Future<LocalPages> start() => _instance ??= _open().onError((Object e, StackTrace s) {
        _instance = null; // следующий показ попробует ещё раз
        return Future.error(e, s);
      });

  static Future<LocalPages> _open() async {
    HttpServer server;
    try {
      server = await HttpServer.bind(InternetAddress.loopbackIPv4, _port);
    } on SocketException {
      server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    }
    final pages = LocalPages._(server);
    server.listen(pages._serve);
    return pages;
  }

  /// Адрес страницы. Доступны только файлы, которые показывались на экране.
  /// [lite] — страница сама облегчит анимацию, см. html-widget.js на сервере.
  Uri uriFor(File file, {bool lite = false}) {
    final name = file.uri.pathSegments.last;
    _files[name] = file;
    return Uri(scheme: 'http', host: '127.0.0.1', port: _server.port, path: name, query: lite ? 'lite' : null);
  }

  Future<void> _serve(HttpRequest req) async {
    final res = req.response;
    try {
      final file = _files[req.uri.pathSegments.lastOrNull];
      if (file == null || !await file.exists()) {
        res.statusCode = HttpStatus.notFound;
      } else {
        res.headers
          ..contentType = ContentType.html
          ..set(HttpHeaders.cacheControlHeader, 'no-store');
        await res.addStream(file.openRead());
      }
    } catch (e) {
      debugPrint('Страница ${req.uri.path}: $e');
    }
    await res.close().catchError((_) {});
  }
}

/// HTML-код на весь экран, пока [file] не null. Касания и пульт странице не достаются: ими управляют плеером.
///
/// Встроенный браузер один на всё время показа: новый на каждый круг плейлиста копил бы память, а экран
/// работает неделями. Между показами в нём пустая страница, чтобы код не выполнялся за другими файлами.
class HtmlView extends StatefulWidget {
  const HtmlView({super.key, required this.file, required this.shown, this.lite = false, required this.onLoaded, required this.onFailed});

  final File? file;

  /// Страница уже на экране. Пока нет, она загружается под предыдущим файлом.
  final bool shown;

  /// Слабая приставка: страница рисуется мельче и растягивается на экран.
  final bool lite;

  /// Страница загрузилась, её можно показывать.
  final VoidCallback onLoaded;

  /// Встроенного браузера на устройстве нет или он не запустился.
  final void Function(Object error) onFailed;

  @override
  State<HtmlView> createState() => _HtmlViewState();
}

/// Во сколько раз уменьшить страницу на слабой приставке, чтобы короткая сторона была не больше 720 точек.
@visibleForTesting
double liteScale(Size pixels) => pixels.isEmpty ? 1 : math.min(1, 720 / pixels.shortestSide);

class _HtmlViewState extends State<HtmlView> {
  WebViewController? _controller;

  /// Загрузки идут строго по очереди: иначе пустая страница могла бы прийти позже нужной.
  Future<void> _queue = Future.value();

  @override
  void initState() {
    super.initState();
    if (widget.file != null) _open();
  }

  @override
  void didUpdateWidget(HtmlView old) {
    super.didUpdateWidget(old);
    if (old.file?.path != widget.file?.path || (widget.file != null && old.lite != widget.lite)) _open();
  }

  @override
  void dispose() {
    final c = _controller;
    if (c != null) unawaited(_queue.then((_) => c.loadRequest(_blank)).catchError((_) {}));
    super.dispose();
  }

  static final _blank = Uri.parse('about:blank');

  void _open() {
    final file = widget.file;
    _queue = _queue.then((_) async {
      if (!mounted || widget.file?.path != file?.path) return; // пока ждали очереди, элемент сменился
      try {
        if (file == null) {
          await _controller?.loadRequest(_blank);
          return;
        }
        final pages = await LocalPages.start();
        final c = _controller ?? await _create();
        await c.loadRequest(pages.uriFor(file, lite: widget.lite));
        if (mounted && _controller == null) setState(() => _controller = c);
      } catch (e) {
        if (mounted && file != null) widget.onFailed(e);
      }
    });
  }

  Future<WebViewController> _create() async {
    final c = WebViewController();
    await c.setJavaScriptMode(JavaScriptMode.unrestricted);
    try {
      await c.setBackgroundColor(const Color(0xFF000000));
    } catch (_) {
      // Умеют не все системы: до загрузки мелькнёт белый фон.
    }
    try {
      await c.setNavigationDelegate(NavigationDelegate(onPageFinished: (url) {
        final file = widget.file;
        if (mounted && file != null && Uri.tryParse(url)?.pathSegments.lastOrNull == file.uri.pathSegments.last) widget.onLoaded();
      }));
    } catch (e) {
      debugPrint('Окончание загрузки страницы не отслеживается: $e');
    }
    return c;
  }

  @override
  Widget build(BuildContext context) {
    final c = _controller;
    if (c == null || widget.file == null) return const SizedBox.shrink();
    // На Linux браузер всегда поверх окна: раньше времени он закрыл бы предыдущий файл.
    if (Platform.isLinux && !widget.shown) return const SizedBox.shrink();
    final view = WebViewWidget(controller: c);
    return ExcludeFocus(
      child: IgnorePointer(
        child: SizedBox.expand(
          // Растягивать страницу умеет только Android: на других системах браузер — отдельное окно или слой.
          child: !Platform.isAndroid
              ? view
              : LayoutBuilder(builder: (context, box) {
                  final k = widget.lite ? liteScale(box.biggest * MediaQuery.devicePixelRatioOf(context)) : 1.0;
                  return FittedBox(fit: BoxFit.fill, child: SizedBox(width: box.maxWidth * k, height: box.maxHeight * k, child: view));
                }),
        ),
      ),
    );
  }
}
