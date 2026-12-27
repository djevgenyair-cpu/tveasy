import 'dart:async';
import 'dart:io';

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
  Uri uriFor(File file) {
    final name = file.uri.pathSegments.last;
    _files[name] = file;
    return Uri(scheme: 'http', host: '127.0.0.1', port: _server.port, path: name);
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

/// HTML-код на весь экран. Касания и пульт странице не достаются: ими управляют плеером.
class HtmlView extends StatefulWidget {
  const HtmlView({super.key, required this.file, required this.onFailed});

  final File file;

  /// Встроенного браузера на устройстве нет или он не запустился.
  final void Function(Object error) onFailed;

  @override
  State<HtmlView> createState() => _HtmlViewState();
}

class _HtmlViewState extends State<HtmlView> {
  WebViewController? _controller;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final pages = await LocalPages.start();
      final c = WebViewController();
      await c.setJavaScriptMode(JavaScriptMode.unrestricted);
      try {
        await c.setBackgroundColor(const Color(0xFF000000));
      } catch (_) {
        // macOS не везде умеет: до загрузки мелькнёт белый фон.
      }
      await c.loadRequest(pages.uriFor(widget.file));
      if (mounted) setState(() => _controller = c);
    } catch (e) {
      if (mounted) widget.onFailed(e);
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = _controller;
    if (c == null) return const SizedBox.expand();
    return ExcludeFocus(child: IgnorePointer(child: SizedBox.expand(child: WebViewWidget(controller: c))));
  }
}
