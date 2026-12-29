import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:joi_mobile/remote_controller.dart';
import 'package:joi_mobile/result_reader.dart';
import 'package:joi_mobile/result_export.dart';
import 'package:joi_mobile/i18n.dart' show UiNotice;
import 'widget_test.dart' show FakeRemoteController;

class ReaderController extends FakeRemoteController {
  ReaderController()
    : super(const RemoteViewState(connection: RemoteConnectionState.connected));
  final result = Completer<Map<String, dynamic>>();
  bool offline = false;
  int reads = 0;
  final readKinds = <String>[];
  @override
  RemoteViewState get state => RemoteViewState(
    connection: offline
        ? RemoteConnectionState.offline
        : RemoteConnectionState.connected,
  );
  @override
  Future<Map<String, dynamic>> read(
    String kind, {
    String? goalId,
    String? resultId,
    String? agentId,
    String? cursor,
  }) {
    reads++;
    readKinds.add(kind);
    return result.future;
  }
}

const goal = RemoteGoalCard(
  activeWork: 0,
  completedWork: 1,
  status: 'COMPLETED',
  title: '标题不复制',
  totalWork: 1,
  goalId: 'goal',
  summary: '截断预览',
);

void main() {
  testWidgets('goal result shows only summarized requirement changes when expanded', (
    tester,
  ) async {
    final controller = ReaderController();
    addTearDown(controller.dispose);
    final goalWithAnswer = RemoteGoalCard.fromJson({
      'goalId': 'goal',
      'status': 'COMPLETED',
      'requirementHistory': ['修订1：保留原始文件'],
      'executionHistory': ['2 · 核对指定批次'],
      'questions': [
        {
          'questionId': 'depth',
          'question': '搭档『示例搭档』在执行工作『示例工作』时暂停并提问：\n请选择评估深度\n\nbash example.sh',
          'sourceName': '示例搭档',
          'status': 'ANSWERED',
          'delivery': 'DELIVERED',
          'options': [
            {'id': 'depth', 'label': '已保存的评估要求'},
          ],
          'answer': {
            'text': '已保存的评估要求',
            'source': 'USER_DEFAULT',
            'selectedOptionIds': ['depth'],
            'answeredAt': '2026-11-19T10:00:00Z',
          },
        },
        {'questionId': 'canceled', 'question': '未回答的问题', 'status': 'CANCELED'},
      ],
    });
    await tester.pumpWidget(
      MaterialApp(
        home: ResultReaderPage(controller: controller, goal: goalWithAnswer),
      ),
    );
    controller.result.complete({
      'goal': {'completionSummary': '评估结果'},
    });
    await tester.pumpAndSettle();
    expect(find.text('执行记录'), findsNothing);
    expect(find.text('2 · 核对指定批次'), findsNothing);
    final history = find.text('需求变更');
    expect(history, findsOneWidget);
    expect(find.text('已保存的评估要求'), findsNothing);
    await tester.tap(history);
    await tester.pumpAndSettle();
    expect(find.text('请选择评估深度'), findsNothing);
    expect(find.text('修订1：保留原始文件'), findsOneWidget);
    expect(find.text('已保存的评估要求'), findsNothing);
    expect(find.text('已回答'), findsNothing);
    expect(find.text('来自 示例搭档'), findsNothing);
    expect(find.text('你采用了推荐回答'), findsNothing);
    expect(find.text('回答已交付。'), findsNothing);
    expect(find.textContaining('bash example.sh'), findsNothing);
    expect(find.text('未回答的问题'), findsNothing);
    await tester.tap(history);
    await tester.pumpAndSettle();
    expect(find.text('已保存的评估要求'), findsNothing);
  });

  testWidgets(
    'reads the identified completed snapshot instead of the mutable goal',
    (tester) async {
      final controller = ReaderController();
      final identified = RemoteGoalCard.fromJson({
        'goalId': 'goal',
        'title': '任务',
        'status': 'COMPLETED',
        'resultId': 'result-previous',
        'completionSummary': '截断预览',
      });
      await tester.pumpWidget(
        MaterialApp(
          home: ResultReaderPage(controller: controller, goal: identified),
        ),
      );
      controller.result.complete({
        'goalId': 'goal',
        'resultId': 'result-previous',
        'body': '# 指定结果正文',
      });
      await tester.pumpAndSettle();
      expect(controller.readKinds, ['goal.result']);
      expect(find.text('指定结果正文'), findsOneWidget);
      expect(find.text('截断预览'), findsNothing);
    },
  );

  for (final stage in ResultExportStage.values) {
    testWidgets('shows safe ${stage.name} export failure and allows retry', (
      tester,
    ) async {
      final controller = ReaderController();
      final service = ReaderExportService(stage);
      await tester.pumpWidget(
        MaterialApp(
          home: ResultReaderPage(
            controller: controller,
            goal: goal,
            service: service,
          ),
        ),
      );
      controller.result.complete({
        'goal': {'completionSummary': '# 正文'},
      });
      await tester.pumpAndSettle();
      for (var attempt = 0; attempt < 2; attempt++) {
        await tester.tap(find.byTooltip('导出全文'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('导出 PNG'));
        await tester.pumpAndSettle();
        expect(find.text(ResultExportException(stage).message), findsOneWidget);
        expect(find.text('打开'), findsNothing);
      }
      expect(service.calls, 2);
    });
  }
  testWidgets(
    'loads complete snapshot, copies offline exactly, and back closes menu first',
    (tester) async {
      final controller = ReaderController();
      String? clipboard;
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        (call) async {
          if (call.method == 'Clipboard.setData') {
            clipboard = (call.arguments as Map)['text'] as String;
          }
          return null;
        },
      );
      await tester.pumpWidget(
        MaterialApp(
          home: ResultReaderPage(controller: controller, goal: goal),
        ),
      );
      expect(
        tester
            .widget<IconButton>(
              find.ancestor(
                of: find.byTooltip('导出全文'),
                matching: find.byType(IconButton),
              ),
            )
            .onPressed,
        isNull,
      );
      final body = '# 最终正文\n\n${'跨分片内容' * 5000}\n\n末尾';
      controller.result.complete({
        'text': '原始提问',
        'goal': {'completionSummary': body},
      });
      await tester.pumpAndSettle();
      controller.offline = true;
      controller.notifyListeners();
      await tester.tap(find.byTooltip('导出全文'));
      await tester.pumpAndSettle();
      expect(find.text('导出 MD'), findsOneWidget);
      await tester.binding.handlePopRoute();
      await tester.pumpAndSettle();
      expect(find.text('复制全文'), findsNothing);
      expect(find.text('查看全文'), findsOneWidget);
      await tester.tap(find.byTooltip('导出全文'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('复制全文'));
      await tester.pumpAndSettle();
      expect(clipboard, body);
      expect(controller.reads, 1);
      expect(find.text('已复制全文'), findsOneWidget);
    },
  );
  testWidgets('failed load never exports the truncated preview', (
    tester,
  ) async {
    final controller = ReaderController();
    await tester.pumpWidget(
      MaterialApp(
        home: ResultReaderPage(controller: controller, goal: goal),
      ),
    );
    controller.result.completeError(StateError('offline'));
    await tester.pumpAndSettle();
    expect(
      tester
          .widget<IconButton>(
            find.ancestor(
              of: find.byTooltip('导出全文'),
              matching: find.byType(IconButton),
            ),
          )
          .onPressed,
      isNull,
    );
    expect(find.text('截断预览'), findsNothing);
    expect(find.textContaining('未能读取完整结果'), findsOneWidget);
  });
}

class ReaderExportService extends ResultExportService {
  ReaderExportService(this.failure);
  final ResultExportStage failure;
  int calls = 0;
  @override
  Future<SavedResult> export(
    String title,
    String body,
    String format,
    void Function(String) progress, {
    void Function(UiNotice)? localizedProgress,
  }) async {
    calls++;
    throw ResultExportException(failure);
  }
}
