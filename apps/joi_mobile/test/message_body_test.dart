import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart' show RenderParagraph;
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:joi_mobile/message_body.dart';

void main() {
  String? copied;
  setUp(() {
    copied = null;
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(SystemChannels.platform, (call) async {
          if (call.method == 'Clipboard.setData') {
            copied = (call.arguments as Map)['text'] as String;
          }
          return null;
        });
  });

  Future<void> show(WidgetTester tester) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(
          body: SingleChildScrollView(
            padding: EdgeInsets.fromLTRB(40, 120, 40, 0),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                MessageBody(
                  'First paragraph\n\nSecond **bold** line\n\nLast paragraph',
                  scrollTables: true,
                ),
                MessageBody('Other message'),
              ],
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  testWidgets(
    'M10 long press and copy includes all paragraphs in one message only',
    (tester) async {
      await show(tester);
      await tester.longPress(find.text('First paragraph', findRichText: true));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Select all'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Copy'));
      await tester.pumpAndSettle();
      expect(copied, 'First paragraph\nSecond bold line\nLast paragraph');
    },
  );

  testWidgets(
    'M10 dragging across two Markdown paragraphs copies only the selected range',
    (tester) async {
      await show(tester);
      final start = tester.getRect(
        find.text('First paragraph', findRichText: true),
      );
      final end = tester.getRect(
        find.text('Last paragraph', findRichText: true),
      );
      final drag = await tester.startGesture(
        start.centerLeft + Offset(start.width * .4, 0),
        kind: PointerDeviceKind.mouse,
      );
      await drag.moveTo(end.centerLeft + Offset(end.width * 4 / 14, 0));
      await drag.up();
      await tester.pumpAndSettle();
      await tester.sendKeyDownEvent(LogicalKeyboardKey.controlLeft);
      await tester.sendKeyEvent(LogicalKeyboardKey.keyC);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.controlLeft);
      await tester.pumpAndSettle();
      expect(copied, 'paragraph\nSecond bold line\nLast');
    },
  );

  testWidgets(
    'M10 dragging the Android end handle past a formatted paragraph extends the selection',
    (tester) async {
      await show(tester);
      final first = tester.renderObject<RenderParagraph>(
        find.text('First paragraph', findRichText: true),
      );
      final last = tester.renderObject<RenderParagraph>(
        find.text('Last paragraph', findRichText: true),
      );
      await tester.longPressAt(
        first.localToGlobal(Offset(2, first.size.height / 2)),
      );
      await tester.pumpAndSettle();
      final from = first
          .getBoxesForSelection(first.selections.single)
          .single
          .toRect()
          .bottomRight;
      final to = last
          .getBoxesForSelection(
            const TextSelection(baseOffset: 0, extentOffset: 4),
          )
          .single
          .toRect()
          .bottomRight;
      const grip = Offset(5, 6);
      final touch = await tester.startGesture(first.localToGlobal(from) + grip);
      await touch.moveBy(const Offset(0, 21));
      await tester.pump();
      await touch.moveTo(last.localToGlobal(to) + grip);
      await tester.pump();
      await touch.up();
      await tester.pumpAndSettle();
      await tester.tap(find.text('Copy'));
      await tester.pumpAndSettle();
      expect(copied, 'First paragraph\nSecond bold line\nLast');
    },
  );
}
