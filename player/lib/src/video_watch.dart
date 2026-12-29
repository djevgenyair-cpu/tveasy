/// Решает, что делать с видео, которое играет «до конца».
///
/// Конец видео сообщает сам проигрыватель. По часам его определять нельзя: слабая приставка играет
/// медленнее, а длина в файле бывает неверной или неизвестной. Но и «повесить» экран видео не должно,
/// поэтому смотрим, идёт ли оно: если позиция долго стоит на месте, конца уже не будет.
class VideoWatch {
  /// Сколько ждём первый кадр и сколько терпим остановку посреди видео.
  static const stallLimit = Duration(seconds: 15);

  /// То же, если проигрыватель сообщил об ошибке или видео уже дошло до конца.
  static const shortLimit = Duration(seconds: 5);

  Duration? _position;
  Duration _still = Duration.zero;
  bool _failed = false;

  /// Проигрыватель сообщил об ошибке. Часто это один битый кадр, и видео идёт дальше.
  void onError() => _failed = true;

  /// Вызывается каждые [step]. Возвращает true, если видео остановилось и пора показать следующий файл.
  bool tick(Duration step, Duration position, Duration length) {
    if (position != _position) {
      if (_position != null) _failed = false; // видео идёт, ошибка не помешала
      _position = position;
      _still = Duration.zero;
      return false;
    }
    _still += step;
    final atEnd = length > Duration.zero && position >= length - const Duration(seconds: 1);
    return _still >= (_failed || atEnd ? shortLimit : stallLimit);
  }
}
