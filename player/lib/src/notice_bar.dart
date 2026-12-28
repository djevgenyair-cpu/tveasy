import 'package:material_ui/material_ui.dart';

/// Показ и строка с предупреждением сервера внизу экрана. Показ под ней не прерывается:
/// он остаётся на том же месте в дереве, есть строка или нет.
class WithNotice extends StatelessWidget {
  const WithNotice({super.key, required this.child, this.notice, this.below = false});

  final Widget child;
  final String? notice;

  /// Строка под показом, а не поверх него. Нужно на Linux: там HTML-код рисует система поверх окна плеера
  /// и закрыл бы строку.
  final bool below;

  @override
  Widget build(BuildContext context) {
    final text = notice;
    // Размер от короткой стороны: строка одинаково читается на телевизоре, планшете и вертикальном экране.
    final unit = MediaQuery.sizeOf(context).shortestSide / 100;
    final bar = text == null || text.isEmpty
        ? null
        : ColoredBox(
            color: const Color(0xFFFFC62E),
            child: Padding(
              // Снизу запас: часть телевизоров обрезает края картинки.
              padding: EdgeInsets.fromLTRB(unit * 4, unit * 1.6, unit * 4, unit * 3),
              child: Text(
                text,
                textAlign: TextAlign.center,
                style: TextStyle(color: const Color(0xFF1D1838), fontSize: unit * 3.6, height: 1.25, fontWeight: FontWeight.w700),
              ),
            ),
          );
    if (below) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [Expanded(child: child), if (bar != null) bar],
      );
    }
    return Stack(
      fit: StackFit.expand,
      children: [
        child,
        if (bar != null) Positioned(left: 0, right: 0, bottom: 0, child: bar),
      ],
    );
  }
}
