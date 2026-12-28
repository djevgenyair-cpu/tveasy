/// Данные виджета «Часы и погода»: настройки из манифеста и прогноз.
class WeatherWidgetInfo {
  const WeatherWidgetInfo({required this.clock, required this.date, required this.weather, this.cityId, this.cityName = ''});

  factory WeatherWidgetInfo.fromJson(Map<String, dynamic> j) {
    final city = j['city'] as Map<String, dynamic>?;
    return WeatherWidgetInfo(
      clock: j['clock'] == true,
      date: j['date'] == true,
      weather: j['weather'] == true,
      cityId: city?['id'] as String?,
      cityName: city?['name'] as String? ?? '',
    );
  }

  final bool clock;
  final bool date;
  final bool weather;
  final String? cityId;
  final String cityName;
}

enum Sky {
  clear('Ясно'),
  partly('Переменная облачность'),
  cloudy('Облачно'),
  fog('Туман'),
  rain('Дождь'),
  sleet('Дождь со снегом'),
  snow('Снег'),
  thunder('Гроза');

  const Sky(this.label);
  final String label;

  static Sky parse(Object? name) => values.asNameMap()[name] ?? cloudy;
}

typedef HourForecast = ({int at, double temp, Sky sky, bool night});
typedef DayForecast = ({String date, double min, double max, Sky sky});

class Forecast {
  const Forecast({required this.offset, this.hours = const [], this.days = const []});

  factory Forecast.fromJson(Map<String, dynamic> j) => Forecast(
        offset: (j['offset'] as num).toInt(),
        hours: [
          for (final h in (j['hours'] as List).cast<Map<String, dynamic>>())
            (at: (h['at'] as num).toInt(), temp: (h['temp'] as num).toDouble(), sky: Sky.parse(h['kind']), night: h['night'] == true),
        ],
        days: [
          for (final d in (j['days'] as List).cast<Map<String, dynamic>>())
            (date: d['date'] as String, min: (d['min'] as num).toDouble(), max: (d['max'] as num).toDouble(), sky: Sky.parse(d['kind'])),
        ],
      );

  /// Сдвиг времени города от UTC в минутах.
  final int offset;
  final List<HourForecast> hours;
  final List<DayForecast> days;
}

const _days = ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье'];
const _months = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const _hour = Duration.millisecondsPerHour;

String _two(int n) => n.toString().padLeft(2, '0');
String _iso(DateTime d) => d.toIso8601String().substring(0, 10);
String degrees(double v) {
  final n = v.round();
  return '${n < 0 ? '−' : n > 0 ? '+' : ''}${n.abs()}°';
}

/// Ячейка прогноза. low — ночная температура, только у дней.
typedef ForecastCell = ({String head, Sky sky, bool night, String temp, String? low});

/// Что написано на экране в эту минуту. Прогноз, который кончился без связи с сервером, не показывается.
class WeatherFrame {
  factory WeatherFrame(WeatherWidgetInfo info, Forecast? forecast, DateTime clock) {
    final now = clock.millisecondsSinceEpoch;
    final offset = forecast?.offset ?? clock.timeZoneOffset.inMinutes;
    DateTime wall(int ms) => DateTime.fromMillisecondsSinceEpoch(ms + offset * 60000, isUtc: true);
    final w = wall(now);
    final hours = info.weather && forecast != null ? forecast.hours.where((h) => h.at > now - _hour).toList() : const <HourForecast>[];
    final cur = hours.isNotEmpty && hours.first.at <= now ? hours.first : null;
    final today = _iso(w);
    final tomorrow = _iso(wall(now + 24 * _hour));
    return WeatherFrame._(
      time: info.clock ? '${_two(w.hour)}:${_two(w.minute)}' : null,
      date: info.date ? '${_days[w.weekday - 1]}, ${w.day} ${_months[w.month - 1]}' : null,
      city: info.cityName,
      sky: cur?.sky ?? Sky.clear,
      night: cur?.night ?? (w.hour < 7 || w.hour >= 20),
      temp: cur == null ? null : degrees(cur.temp),
      hours: [
        if (cur != null)
          for (final i in const [3, 6, 9])
            for (final h in hours.where((h) => h.at == cur.at + i * _hour))
              (head: '${_two(wall(h.at).hour)}:00', sky: h.sky, night: h.night, temp: degrees(h.temp), low: null),
      ],
      days: [
        if (cur != null)
          for (final d in forecast!.days.where((d) => d.date.compareTo(today) > 0).take(3))
            (
              head: d.date == tomorrow ? 'Завтра' : _days[DateTime.parse(d.date).weekday - 1],
              sky: d.sky,
              night: false,
              temp: degrees(d.max),
              low: degrees(d.min),
            ),
      ],
    );
  }

  WeatherFrame._({
    required this.time,
    required this.date,
    required this.city,
    required this.sky,
    required this.night,
    required this.temp,
    required this.hours,
    required this.days,
  });

  final String? time;
  final String? date;
  final String city;
  final Sky sky;
  final bool night;

  /// null — погоды нет: показываем только часы и дату.
  final String? temp;
  final List<ForecastCell> hours;
  final List<ForecastCell> days;

  late final String _key = [time, date, city, sky, night, temp, hours, days].toString();

  @override
  bool operator ==(Object other) => other is WeatherFrame && other._key == _key;

  @override
  int get hashCode => _key.hashCode;
}
