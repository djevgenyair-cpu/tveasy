import 'dart:convert';

import 'weather.dart';

class MediaInfo {
  MediaInfo({
    required this.id,
    required this.type,
    required this.size,
    required this.sha256,
    required this.ext,
    this.expiresAt,
    this.weather,
  });

  factory MediaInfo.fromJson(Map<String, dynamic> j) => MediaInfo(
        id: j['id'] as int,
        type: j['type'] as String,
        size: j['size'] as int,
        sha256: j['sha256'] as String,
        ext: (j['ext'] as String?) ?? '',
        expiresAt: j['expiresAt'] == null ? null : DateTime.parse(j['expiresAt'] as String),
        weather: j['type'] == 'weather' ? WeatherWidgetInfo.fromJson(j['widget'] as Map<String, dynamic>) : null,
      );

  final int id;
  final String type; // image | video | weather | html
  final int size;
  final String sha256;
  final String ext;

  /// Срок действия (UTC). После него файл не показывается, даже если сервер недоступен.
  final DateTime? expiresAt;

  /// Настройки виджета «Часы и погода»: у него нет файла, плеер рисует его сам.
  final WeatherWidgetInfo? weather;

  bool get isVideo => type == 'video';
  bool get isHtml => type == 'html';
  bool isExpired(DateTime now) => expiresAt != null && !now.isBefore(expiresAt!);
}

class PlaylistItem {
  PlaylistItem({required this.mediaId, this.duration});

  factory PlaylistItem.fromJson(Map<String, dynamic> j) =>
      PlaylistItem(mediaId: j['mediaId'] as int, duration: j['duration'] as int?);

  final int mediaId;

  /// Секунды. null — картинка 10 с, видео до конца.
  final int? duration;
}

class Playlist {
  Playlist({required this.id, required this.name, required this.items});

  factory Playlist.fromJson(Map<String, dynamic> j) => Playlist(
        id: j['id'] as int,
        name: j['name'] as String,
        items: (j['items'] as List).map((e) => PlaylistItem.fromJson(e as Map<String, dynamic>)).toList(),
      );

  final int id;
  final String name;
  final List<PlaylistItem> items;
}

int _minutes(String hhmm) {
  final parts = hhmm.split(':');
  return int.parse(parts[0]) * 60 + int.parse(parts[1]);
}

class ScheduleEntry {
  ScheduleEntry({required this.playlistId, required this.days, required this.start, required this.end, required this.priority});

  factory ScheduleEntry.fromJson(Map<String, dynamic> j) => ScheduleEntry(
        playlistId: j['playlistId'] as int,
        days: (j['days'] as List).cast<int>(),
        start: _minutes(j['start'] as String),
        end: _minutes(j['end'] as String),
        priority: j['priority'] as int,
      );

  final int playlistId;
  final List<int> days; // 1 = пн … 7 = вс, как DateTime.weekday
  final int start; // минуты от полуночи
  final int end; // минуты от полуночи, 1440 = 24:00
  final int priority;

  /// Интервал через полночь (22:00–06:00) относится ко дню, в который начался.
  bool isActive(DateTime now) {
    final m = now.hour * 60 + now.minute;
    if (start < end) return m >= start && m < end && days.contains(now.weekday);
    if (m >= start) return days.contains(now.weekday);
    if (m < end) return days.contains(now.weekday == 1 ? 7 : now.weekday - 1);
    return false;
  }
}

class Manifest {
  Manifest({required this.version, required this.displayName, required this.playlists, required this.media, required this.schedule, this.muted = false, this.lite = false, this.notice, this.weatherJson = '{}'});

  factory Manifest.fromJson(Map<String, dynamic> j) => Manifest(
        version: j['version'] as String,
        displayName: j['displayName'] as String?,
        playlists: (j['playlists'] as List).map((e) => Playlist.fromJson(e as Map<String, dynamic>)).toList(),
        media: (j['media'] as List).map((e) => MediaInfo.fromJson(e as Map<String, dynamic>)).toList(),
        schedule: (j['schedule'] as List).map((e) => ScheduleEntry.fromJson(e as Map<String, dynamic>)).toList(),
        muted: j['muted'] == true,
        lite: j['lite'] == true,
        notice: j['notice'] as String?,
        weatherJson: jsonEncode(j['weather'] ?? const <String, dynamic>{}),
      );

  final String version;
  final String? displayName;
  final List<Playlist> playlists;
  final List<MediaInfo> media;
  final List<ScheduleEntry> schedule;

  /// Видео без звука (переключается в админке, не входит в version).
  final bool muted;

  /// Слабая приставка: показываем всё в облегчённом виде (переключается в админке, не входит в version).
  final bool lite;

  /// Предупреждение сервера поверх показа, например о неоплаченной подписке (не входит в version).
  final String? notice;

  /// Прогнозы по городам виджетов, как их прислал сервер (не входит в version).
  final String weatherJson;
  late final Map<String, Forecast> forecasts = {
    for (final e in (jsonDecode(weatherJson) as Map<String, dynamic>).entries) e.key: Forecast.fromJson(e.value as Map<String, dynamic>),
  };

  late final Map<int, MediaInfo> mediaById = {for (final m in media) m.id: m};

  /// Плейлист, который должен играть сейчас: среди подходящих правил
  /// побеждает больший приоритет, при равенстве — добавленное позже.
  Playlist? activePlaylist(DateTime now) {
    ScheduleEntry? best;
    for (final s in schedule) {
      if (s.isActive(now) && (best == null || s.priority >= best.priority)) best = s;
    }
    if (best == null) return null;
    for (final p in playlists) {
      if (p.id == best.playlistId) return p;
    }
    return null;
  }
}
