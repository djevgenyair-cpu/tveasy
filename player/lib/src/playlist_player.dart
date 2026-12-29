import 'dart:async';
import 'dart:io';

import 'package:material_ui/material_ui.dart';
import 'package:media_kit/media_kit.dart' hide Playlist;
import 'package:media_kit_video/media_kit_video.dart';

import 'cache.dart';
import 'html_view.dart';
import 'models.dart';
import 'video_watch.dart';
import 'weather_view.dart';

/// Видеопроигрыватель. Их не больше двух на всё время показа: пока один доигрывает видео, второй
/// открывает следующее. Новый на каждый файл копил бы память, а экран работает неделями.
class _Deck {
  _Deck() {
    video = VideoController(player);
  }

  final Player player = Player();
  late final VideoController video;
  final subs = <StreamSubscription<Object?>>[];

  /// Прежние значения настроек, изменённых для слабой приставки; пусто — обычный показ.
  final _saved = <String, String>{};
  Future<void> _tuning = Future.value();

  /// Меньше работы видеокарте (простое масштабирование без доводки цвета) и процессору, если
  /// аппаратного декодера для файла нет. Настройки декодера действуют со следующего видео.
  static const _light = {
    'scale': 'bilinear',
    'cscale': 'bilinear',
    'dscale': 'bilinear',
    'dither-depth': 'no',
    'correct-downscaling': 'no',
    'linear-downscaling': 'no',
    'sigmoid-upscaling': 'no',
    'hdr-compute-peak': 'no',
    'vd-lavc-fast': 'yes',
    'vd-lavc-skiploopfilter': 'nonref',
  };

  Future<void> tune({required bool lite}) => _tuning = _tuning.then((_) async {
        final p = player.platform;
        if (p is! NativePlayer || lite == _saved.isNotEmpty) return;
        for (final MapEntry(:key, :value) in (lite ? _light : Map.of(_saved)).entries) {
          try {
            if (lite) _saved[key] = await p.getProperty(key);
            await p.setProperty(key, value);
          } catch (e) {
            debugPrint('Настройка видео $key: $e');
          }
        }
        if (!lite) _saved.clear();
      });

  void dispose() {
    for (final s in subs) {
      s.cancel();
    }
    player.dispose();
  }
}

/// Элемент плейлиста на экране или под ним.
class _Layer {
  _Layer(this.media, this.file, this.custom);

  final MediaInfo media;
  final File file;

  /// Секунды из плейлиста, если заданы.
  int? custom;
  final key = UniqueKey();
  _Deck? deck;
  bool ready = false;
}

/// Проигрывает плейлист по кругу без чёрного экрана между файлами: следующий элемент заранее
/// готовится под текущим, и текущий уходит, только когда следующему есть что показать.
class PlaylistPlayer extends StatefulWidget {
  const PlaylistPlayer({super.key, required this.playlist, required this.manifest, required this.cache});

  final Playlist playlist;
  final Manifest manifest;
  final MediaCache cache;

  @override
  State<PlaylistPlayer> createState() => _PlaylistPlayerState();
}

class _PlaylistPlayerState extends State<PlaylistPlayer> with SingleTickerProviderStateMixin {
  static const _defaultImageSeconds = 10;

  /// За сколько до смены готовим следующий элемент.
  static const _lead = Duration(seconds: 4);

  /// Если элемент не подготовился за это время — пропускаем его.
  static const _prepareTimeout = Duration(seconds: 15);

  /// Страницу показываем и недогруженной: она может ждать медленный сайт.
  static const _htmlTimeout = Duration(seconds: 8);
  static const _watchStep = Duration(milliseconds: 500);

  /// Запас от «файл открыт» до первого кадра на экране.
  static const _settle = Duration(milliseconds: 400);
  static const _retry = Duration(seconds: 5);

  /// Крупнее Full HD картинки на слабой приставке не раскодируем.
  static const _liteShortSide = 1080.0;

  late final _fade = AnimationController(vsync: this, duration: const Duration(milliseconds: 500))
    ..addStatusListener((s) {
      if (s == AnimationStatus.completed) _dropOutgoing();
    });
  final _decks = <_Deck>[];

  _Layer? _current;
  _Layer? _next;
  _Layer? _outgoing;
  int _index = -1;

  /// Время текущего элемента вышло, ждём готовности следующего.
  bool _due = false;

  /// Готовить следующий было пора, но ещё не закончился прошлый переход.
  bool _prepareLater = false;

  /// Сколько элементов подряд не удалось подготовить.
  int _failures = 0;

  Timer? _endTimer; // пора сменить текущий
  Timer? _prepareTimer; // пора готовить следующий
  Timer? _watchTimer; // следит за видео, которое играет до конца
  VideoWatch? _watch;
  Timer? _nextTimer; // следующий не подготовился
  Timer? _settleTimer;

  /// Устройство не умеет аппаратно декодировать два видео сразу (бывает на дешёвых приставках).
  bool _singleDecoder = false;

  bool get _lite => widget.manifest.lite;
  final _decoderChecked = <int>{};

  /// Когда HTML не показался: такие элементы пропускаем и пробуем снова через [_htmlRetry].
  DateTime? _htmlFailedAt;
  static const _htmlRetry = Duration(minutes: 5);

  @override
  void initState() {
    super.initState();
    // Размер экрана известен только после initState.
    WidgetsBinding.instance.addPostFrameCallback((_) => _advance());
  }

  @override
  void didUpdateWidget(PlaylistPlayer old) {
    super.didUpdateWidget(old);
    if (old.manifest.muted != widget.manifest.muted) {
      for (final d in _decks) {
        _applyVolume(d);
      }
    }
    if (old.manifest.lite != widget.manifest.lite) {
      for (final d in _decks) {
        unawaited(d.tune(lite: _lite));
      }
    }
    if (old.manifest.version != widget.manifest.version || old.playlist.id != widget.playlist.id) {
      // Новый плейлист начинаем сначала, а прежний файл остаётся на экране, пока первый не готов.
      _discardNext();
      _index = -1;
      _failures = 0;
      WidgetsBinding.instance.addPostFrameCallback((_) => _advance());
    }
  }

  void _applyVolume(_Deck d) => d.player.setVolume(widget.manifest.muted ? 0 : 100);

  /// Проигрыватель, который сейчас ничего не показывает.
  _Deck _freeDeck() {
    for (final d in _decks) {
      if (!identical(d, _current?.deck)) return d;
    }
    final d = _Deck();
    d.subs
      ..add(d.player.stream.completed.listen((done) {
        if (done && identical(_current?.deck, d)) _advance();
      }))
      ..add(d.player.stream.duration.listen((length) {
        final next = _next;
        if (next != null && identical(next.deck, d) && !next.ready && length > Duration.zero) {
          // Файл открылся: ошибка до этого (например, нет звука) показу не мешает.
          _nextTimer?.cancel();
          _nextTimer = Timer(_prepareTimeout, () => _onFailed(next));
        }
      }))
      ..add(d.player.stream.videoParams.listen((p) {
        final next = _next;
        if (next != null && identical(next.deck, d) && (p.dw ?? 0) > 0) _settled(next);
      }))
      ..add(d.player.stream.error.listen((e) {
        debugPrint('Ошибка воспроизведения: $e');
        final next = _next;
        if (identical(_current?.deck, d)) {
          _watch?.onError();
        } else if (next != null && identical(next.deck, d) && !next.ready) {
          _nextTimer?.cancel();
          _nextTimer = Timer(const Duration(seconds: 2), () => _onFailed(next));
        }
      }));
    _applyVolume(d);
    if (_lite) unawaited(d.tune(lite: true));
    _decks.add(d);
    return d;
  }

  /// Элементы, файлы которых уже есть в кэше и срок действия не истёк.
  List<PlaylistItem> _playable() {
    final now = DateTime.now();
    final failed = _htmlFailedAt;
    final skipHtml = failed != null && now.difference(failed).abs() < _htmlRetry;
    return widget.playlist.items.where((i) {
      final m = widget.manifest.mediaById[i.mediaId];
      return m != null && !(m.isHtml && skipHtml) && !m.isExpired(now) && widget.cache.has(m);
    }).toList();
  }

  void _scheduleEnd(Duration d) {
    _endTimer?.cancel();
    _endTimer = Timer(d, _advance);
  }

  /// Назначает смену текущего элемента и подготовку следующего.
  void _planEnd() {
    final current = _current;
    _endTimer?.cancel();
    _prepareTimer?.cancel();
    _stopWatch();
    if (current == null || _due) return;
    if (current.media.isVideo && current.custom == null) {
      _watchVideo(current.deck!.player);
      return;
    }
    final end = Duration(seconds: current.custom ?? _defaultImageSeconds);
    _scheduleEnd(end);
    final wait = end - _lead;
    _prepareTimer = Timer(wait.isNegative ? Duration.zero : wait, _prepare);
  }

  /// Видео до конца: сменится, когда проигрыватель сообщит о завершении. Следующий элемент готовим
  /// по позиции в видео, а не по часам.
  void _watchVideo(Player player) {
    final watch = _watch = VideoWatch();
    var prepared = false;
    _watchTimer = Timer.periodic(_watchStep, (_) {
      final PlayerState(:position, :duration) = player.state;
      if (watch.tick(_watchStep, position, duration)) {
        debugPrint('Видео остановилось на $position из $duration');
        _advance();
      } else if (!prepared && position > Duration.zero && duration > Duration.zero && duration - position <= _lead) {
        prepared = true;
        _prepare();
      }
    });
  }

  void _stopWatch() {
    _watchTimer?.cancel();
    _watch = null;
  }

  /// Время текущего элемента вышло.
  void _advance() {
    if (!mounted) return;
    _due = true;
    _endTimer?.cancel();
    _stopWatch();
    if (_next == null) {
      _prepare();
    } else if (_next!.ready) {
      _commit();
    }
  }

  /// Выбирает следующий элемент и готовит его под текущим.
  void _prepare() {
    _prepareTimer?.cancel();
    if (!mounted || _next != null) return;
    if (_outgoing != null) {
      _prepareLater = true;
      return;
    }
    final items = _playable();
    if (items.isEmpty) {
      if (!_due) return;
      _current?.deck?.player.stop();
      setState(() => _current = null);
      _scheduleEnd(_retry);
      return;
    }

    final index = (_index + 1) % items.length;
    final item = items[index];
    final media = widget.manifest.mediaById[item.mediaId]!;
    final custom = (item.duration != null && item.duration! > 0) ? item.duration : null;
    final layer = _Layer(media, widget.cache.fileFor(media), custom);
    final current = _current;
    final same = current != null && !media.isVideo && current.media.id == media.id && current.file.path == layer.file.path;
    // Два видео сразу слабая приставка не потянет: следующее открываем на месте предыдущего.
    final reopen = media.isVideo && (current?.media.isVideo ?? false) && (_singleDecoder || _lite);

    // Заранее готовим только картинки и видео. Код страницы не должен выполняться, пока её не видно,
    // а виджет погоды готов сразу и зря нагружал бы графику.
    if (!_due && (same || media.isHtml || media.weather != null || reopen)) return;
    _index = index;

    if (same) {
      current.custom = custom; // уже на экране, продлеваем показ
      _started();
      return;
    }

    if (media.isHtml && (current?.media.isHtml ?? false)) {
      // Встроенный браузер один, вторая страница открывается на месте первой.
      setState(() => _current = layer);
      _started();
      return;
    }

    if (reopen) {
      layer.deck = current!.deck;
      setState(() => _current = layer);
      _open(layer, play: true);
      _started();
      return;
    }

    if (media.isVideo) {
      layer.deck = _freeDeck();
      _open(layer, play: false);
    }
    setState(() => _next = layer);
    _nextTimer = media.isHtml ? Timer(_htmlTimeout, () => _onReady(layer)) : Timer(_prepareTimeout, () => _onFailed(layer));
    if (media.weather != null) WidgetsBinding.instance.addPostFrameCallback((_) => _onReady(layer));
  }

  Future<void> _open(_Layer layer, {required bool play}) async {
    try {
      await layer.deck!.player.open(Media(layer.file.path), play: play);
    } catch (e) {
      debugPrint('Видео не открылось: $e');
      _onFailed(layer);
    }
  }

  void _settled(_Layer layer) {
    if (layer.ready) return;
    _settleTimer?.cancel();
    _settleTimer = Timer(_settle, () => _onReady(layer));
  }

  void _onReady(_Layer layer) {
    if (!mounted || !identical(_next, layer) || layer.ready) return;
    layer.ready = true;
    _nextTimer?.cancel();
    if (_due) _commit();
  }

  void _onFailed(_Layer layer) {
    if (!mounted || !identical(_next, layer) || layer.ready) return;
    debugPrint('Файл ${layer.media.id} не показан, пропускаем');
    setState(_discardNext);
    _failures++;
    // Не открылся ни один файл подряд: не крутим плейлист вхолостую.
    final wait = _failures >= widget.playlist.items.length ? _retry : Duration.zero;
    _prepareTimer?.cancel();
    _prepareTimer = Timer(wait, _prepare);
  }

  void _discardNext() {
    _nextTimer?.cancel();
    _settleTimer?.cancel();
    _next?.deck?.player.stop();
    _next = null;
  }

  /// Показывает подготовленный элемент: текущий плавно растворяется над ним.
  void _commit() {
    final next = _next!;
    if (next.media.isExpired(DateTime.now())) {
      setState(_discardNext);
      _prepare();
      return;
    }
    final old = _current;
    _settleTimer?.cancel();
    setState(() {
      _outgoing = old;
      _current = next;
      _next = null;
    });
    old?.deck?.player.pause();
    next.deck?.player.play();
    _started();
    if (old == null || old.media.isHtml || (_lite && !next.media.isHtml)) {
      _dropOutgoing(); // встроенный браузер растворять умеют не все системы, а слабой приставке это тяжело
    } else {
      _fade.forward(from: 0);
    }
  }

  void _started() {
    _due = false;
    _failures = 0;
    _planEnd();
  }

  void _dropOutgoing() {
    final old = _outgoing;
    setState(() => _outgoing = null);
    final deck = old?.deck;
    if (deck != null) unawaited(_release(deck));
    if (_prepareLater) {
      _prepareLater = false;
      _prepare();
    }
  }

  Future<void> _release(_Deck deck) async {
    await deck.player.stop();
    final current = _current;
    if (Platform.isAndroid && mounted && current?.deck != null) await _checkDecoder(current!);
  }

  /// Видео открывалось, пока аппаратный декодер был занят предыдущим, и могло достаться процессору.
  /// Теперь декодер свободен: возвращаем видео на него и впредь не открываем два сразу.
  Future<void> _checkDecoder(_Layer layer) async {
    final p = layer.deck!.player.platform;
    if (p is! NativePlayer || !_decoderChecked.add(layer.media.id)) return;
    try {
      final mode = await p.getProperty('hwdec');
      if (mode == 'no' || await p.getProperty('hwdec-current') != 'no') return;
      await p.setProperty('hwdec', 'no');
      await p.setProperty('hwdec', mode);
      await Future<void>.delayed(const Duration(seconds: 1));
      if (!mounted || !identical(_current, layer)) return;
      final now = await p.getProperty('hwdec-current');
      if (now.isNotEmpty && now != 'no') _singleDecoder = true;
    } catch (e) {
      debugPrint('Не удалось проверить декодер: $e');
    }
  }

  void _onHtmlFailed(Object error) {
    debugPrint('HTML не показан: $error');
    _htmlFailedAt = DateTime.now();
    final next = _next;
    if (next != null && next.media.isHtml) {
      _onFailed(next);
    } else if (_current?.media.isHtml ?? false) {
      _advance();
    }
  }

  @override
  void dispose() {
    for (final t in [_endTimer, _prepareTimer, _watchTimer, _nextTimer, _settleTimer]) {
      t?.cancel();
    }
    _fade.dispose();
    for (final d in _decks) {
      d.dispose();
    }
    super.dispose();
  }

  Widget _image(_Layer layer) {
    // Декодируем сразу в размер экрана: фото с камеры иначе занимает сотни мегабайт.
    var screen = View.of(context).physicalSize;
    if (_lite && screen.shortestSide > _liteShortSide) screen *= _liteShortSide / screen.shortestSide;
    ImageProvider image = FileImage(layer.file);
    if (!screen.isEmpty) {
      image = ResizeImage(image, width: screen.width.ceil(), height: screen.height.ceil(), policy: ResizeImagePolicy.fit);
    }
    return Image(
      image: image,
      fit: BoxFit.contain,
      filterQuality: _lite ? FilterQuality.low : FilterQuality.medium,
      width: double.infinity,
      height: double.infinity,
      gaplessPlayback: true,
      frameBuilder: (_, child, frame, __) {
        if (frame != null && !layer.ready) WidgetsBinding.instance.addPostFrameCallback((_) => _onReady(layer));
        return child;
      },
      errorBuilder: (_, __, ___) {
        WidgetsBinding.instance.addPostFrameCallback((_) => _onFailed(layer));
        return const SizedBox.shrink();
      },
    );
  }

  Widget _content(_Layer layer) {
    final weather = layer.media.weather;
    if (weather != null) return WeatherView(info: weather, forecast: widget.manifest.forecasts[weather.cityId], still: _lite);
    final deck = layer.deck;
    if (deck != null) {
      // Сон экрана выключает main.dart; остановка одного из видео не должна его вернуть.
      return Video(controller: deck.video, controls: NoVideoControls, fill: Colors.black, wakelock: false);
    }
    return _image(layer);
  }

  @override
  Widget build(BuildContext context) {
    // Снизу вверх: следующий, текущий, уходящий.
    final layers = [_next, _current, _outgoing].nonNulls.toList();
    final html = layers.where((l) => l.media.isHtml).firstOrNull;
    final htmlView = HtmlView(
      key: const ValueKey('html'),
      file: html?.file,
      shown: html != null && !identical(html, _next),
      lite: _lite,
      onLoaded: () {
        final next = _next;
        if (next != null && next.media.isHtml) _settled(next);
      },
      onFailed: _onHtmlFailed,
    );
    return ColoredBox(
      color: Colors.black,
      child: Stack(
        fit: StackFit.expand,
        children: [
          if (html == null) htmlView,
          for (final l in layers)
            if (identical(l, html))
              htmlView
            else
              FadeTransition(
                key: l.key,
                // На слабой приставке прежний файл просто закрывает собой страницу, пока браузер её не нарисует.
                opacity: identical(l, _outgoing) && !_lite ? ReverseAnimation(_fade) : kAlwaysCompleteAnimation,
                child: ColoredBox(color: Colors.black, child: _content(l)),
              ),
        ],
      ),
    );
  }
}
