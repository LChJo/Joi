import 'dart:async';
import 'package:flutter/material.dart';
import 'package:joi_mobile/mobile_workspace.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:joi_mobile/app.dart';
import 'package:joi_mobile/remote_controller.dart';
import 'mobile_fixture.dart';
import 'widget_test.dart' show FakeRemoteController;

class _HistoryPeer extends MobilePeer {
  _HistoryPeer() {
    mobileCapabilities.addAll({'mobile.requirements.v1', 'mobile.profile.v1'});
    detail['assignments'] = [];
    detail['continuations'] = [
      {'id': '2', 'text': '', 'at': stamp},
      {
        'id': '3',
        'text': '本次核对',
        'at': stamp,
        'files': ['输入.txt'],
        'requirements': entries,
      },
    ];
  }
  final entries = [
    {
      'kind': 'ADDITION',
      'sequence': 3,
      'text': '核对来源',
      'placement': 'REQUIREMENT',
    },
    {
      'kind': 'REVISION',
      'sequence': 7,
      'text': '改成三页',
      'placement': 'REQUIREMENT',
    },
    {'kind': 'LESSON', 'sequence': 8, 'text': '优先初稿', 'placement': 'EXECUTION'},
  ];
  bool failMove = true;
  @override
  Future<RowData> mobile(String operation, [RowData input = const {}]) async {
    if (operation == 'requirements.list') {
      calls.add({'op': operation, ...input});
      return {'goalId': input['goalId'], 'items': entries};
    }
    if (operation == 'requirements.move') {
      calls.add({'op': operation, ...input});
      if (failMove) {
        failMove = false;
        throw StateError('offline');
      }
      return {'placement': 'EXECUTION'};
    }
    return super.mobile(operation, input);
  }
}

class _RoutinePeer extends MobilePeer {
  @override
  Future<RowData> mobile(String operation, [RowData input = const {}]) async {
    if (operation == 'routine.list') {
      return {
        'items': [
          {
            'name': '晨报',
            'workbenchId': 'g',
            'routineId': 'early',
            'enabled': true,
            'target': {'kind': 'NEW_GOAL'},
            'frequency': {
              'kind': 'calendar',
              'unit': 'week',
              'daysOfWeek': [0, 3],
              'daySchedule': {
                'kind': 'times',
                'times': ['07:30'],
              },
            },
          },
        ],
      };
    }
    if (operation == 'routine.prompt') return {'prompt': '汇总阅读数据'};
    return super.mobile(operation, input);
  }
}

class _LostReceiptPeer extends MobilePeer {
  Map<String, dynamic>? sent;
  bool connected = false;
  @override
  Future<RowData> mobile(String operation, [RowData input = const {}]) async {
    if (operation == 'mail.write') {
      calls.add({'op': operation, ...input});
      sent = input['command'];
      throw TimeoutException('response lost');
    }
    if (operation == 'mail.get') {
      calls.add({'op': operation, ...input});
      if (!connected) throw StateError('offline');
      expect(input['owner'], sent!['from']);
      expect(input['id'], sent!['id']);
      return {
        'letter': {...sent!, 'phase': 'pending'},
      };
    }
    return super.mobile(operation, input);
  }
}

void main() {
  testWidgets('M01 M03 uses the desktop expressions and character portraits', (
    tester,
  ) async {
    for (final name in [
      'joi',
      'joi-ready',
      'joi-rest',
      'lime',
      'rose',
      'violet',
      'blue',
      'slides',
      'sheet',
    ]) {
      expect(
        (await rootBundle.load('assets/faces/$name.png')).lengthInBytes,
        greaterThan(0),
      );
    }
  });
  Future<MobilePeer> show(
    WidgetTester tester, {
    MobilePeer? fixture,
    Size size = const Size(390, 844),
  }) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = size;
    addTearDown(tester.view.reset);
    final peer = fixture ?? MobilePeer();
    await tester.pumpWidget(JoiMobileApp(controller: peer));
    await pump(tester);
    return peer;
  }

  test(
    'M04 duplicate task labels use creation order per group, including schedule targets',
    () async {
      final peer = MobilePeer();
      peer.overview['goals'] = [
        {...sampleTask, 'goalId': 'b', 'title': '同名'},
        {
          ...sampleTask,
          'goalId': 'z',
          'title': '同名',
          'createdAt': '2020-01-01T00:00:00Z',
        },
        {...sampleTask, 'goalId': 'a', 'title': '同名'},
        {...sampleTask, 'goalId': 'other', 'workbenchId': 'r', 'title': '同名'},
        {
          ...sampleTask,
          'goalId': 'auto',
          'title': '',
          'routine': {'name': '同名'},
        },
      ];
      final w = MobileWorkspace(peer);
      addTearDown(w.dispose);
      await w.refresh();
      expect(w.title('z'), '同名');
      expect(w.title('other'), '同名');
      expect(w.title('a'), '同名 · 2');
      expect(w.title('auto'), '同名 · 3');
      expect(w.title('b'), '同名 · 4');
    },
  );

  testWidgets(
    'M04 marks routine requests and automatic answers without inventing a user reply',
    (tester) async {
      final peer = MobilePeer();
      (peer.overview['goals'] as List)[0] = {
        ...sampleTask,
        'routine': {'name': '例行整理'},
      };
      peer.detail['original'] = '例行整理：汇总本周内容';
      peer.detail['assignments'] = [];
      peer.detail['answers'] = [
        {
          'id': 'auto',
          'text': '选第一个',
          'prompt': '如何整理',
          'automatic': true,
          'at': stamp,
        },
        {'id': 'empty', 'text': '\u200b', 'at': stamp},
      ];
      await show(tester, fixture: peer);
      await tap(tester, '群聊');
      await tap(tester, '灵感周刊');
      expect(find.text('汇总本周内容'), findsOneWidget);
      expect(find.text('定时任务 · 例行整理'), findsOneWidget);
      expect(find.text('已采用默认选项'), findsOneWidget);
      expect(find.text('选第一个'), findsOneWidget);
      expect(find.byKey(const ValueKey('answer:empty')), findsNothing);
    },
  );

  testWidgets(
    'M04 shows linked changes and keeps the selected temporary placement over stale reads',
    (tester) async {
      final peer = _HistoryPeer();
      await show(tester, fixture: peer);
      await tap(tester, '群聊');
      await tap(tester, '灵感周刊');
      expect(find.text('本次核对'), findsOneWidget);
      expect(find.text('输入.txt'), findsOneWidget);
      expect(find.byKey(const ValueKey('turn:2')), findsNothing);
      expect(find.text('补充 3'), findsOneWidget);
      expect(find.text('修订 7'), findsOneWidget);
      expect(find.text('转为临时需求'), findsNWidgets(2));
      expect(peer.calls.where((c) => c['op'] == 'requirements.list'), isEmpty);
      await tap(tester, '转为临时需求');
      expect(find.text('未能移动这条记录，请重试。'), findsOneWidget);
      await tap(tester, '转为临时需求');
      expect(peer.calls.lastWhere((c) => c['op'] == 'requirements.move'), {
        'op': 'requirements.move',
        'goalId': 't',
        'sequence': 3,
      });
      expect(find.text('转为临时需求'), findsOneWidget);
      expect(find.text('临时需求'), findsNWidgets(2));
      await tester.tap(find.byTooltip('群工具'));
      await pump(tester);
      await tap(tester, '需求');
      expect(find.text('总任务'), findsOneWidget);
      Finder inPanel(String text) => find.descendant(
        of: find.byType(BottomSheet).last,
        matching: find.text(text),
      );
      expect(inPanel('核对来源'), findsOneWidget);
      expect(inPanel('转为临时需求'), findsOneWidget);
      expect(
        peer.calls.lastWhere((c) => c['op'] == 'requirements.list')['goalId'],
        't',
      );
      await tester.tap(inPanel('转为临时需求'));
      await pump(tester);
      expect(
        peer.calls.lastWhere((c) => c['op'] == 'requirements.move')['sequence'],
        7,
      );
      expect(find.text('暂无需求变更'), findsOneWidget);
    },
  );
  testWidgets(
    'M04 an open requirements panel follows desktop edits only for the displayed task',
    (tester) async {
      final peer = _HistoryPeer();
      await show(tester, fixture: peer);
      await tap(tester, '群聊');
      await tap(tester, '灵感周刊');
      await tester.tap(find.byTooltip('群工具'));
      await pump(tester);
      await tap(tester, '需求');
      int reads() =>
          peer.calls.where((c) => c['op'] == 'requirements.list').length;
      expect(reads(), 1);
      void update(String goal) {
        peer.updateView(
          sampleView.copyWith(
            goals: [
              for (final card in sampleView.goals)
                if (card.goalId != goal)
                  card
                else
                  RemoteGoalCard.fromJson({
                    'goalId': goal,
                    'title': card.title,
                    'status': 'RUNNING',
                    'requirementHistory': ['补充 9'],
                  }),
            ],
          ),
        );
      }

      update('u');
      await pump(tester);
      expect(reads(), 1);
      peer.entries.add({
        'kind': 'ADDITION',
        'sequence': 9,
        'text': '桌面端新增',
        'placement': 'REQUIREMENT',
      });
      update('t');
      await pump(tester);
      expect(reads(), 2);
      expect(
        find.descendant(
          of: find.byType(BottomSheet).last,
          matching: find.text('桌面端新增'),
        ),
        findsOneWidget,
      );
    },
  );
  testWidgets(
    'M03 edits group scope and removes only the selected managed file',
    (tester) async {
      final peer = _HistoryPeer();
      peer.overview['groups'] = [
        {
          ...sampleGroup,
          'scopeSummary': '编辑约定',
          'profileAttachments': [
            {'attachmentId': 'first', 'filename': '短稿.md', 'size': 12},
            {'attachmentId': 'second', 'filename': '规则.txt', 'size': 23},
          ],
        },
      ];
      await show(tester, fixture: peer);
      await tap(tester, '群聊');
      await tap(tester, '灵感周刊');
      await tester.tap(find.byTooltip('群工具'));
      await pump(tester);
      await tap(tester, '群资料');
      expect(find.text('规则.txt'), findsOneWidget);
      await tap(tester, '编辑群资料');
      await tester.enterText(find.byKey(const Key('group-scope')), '新约定');
      await tester.tap(find.byTooltip('删除 短稿.md'));
      await pump(tester);
      await tap(tester, '保存');
      expect(peer.calls.lastWhere((c) => c['op'] == 'profile.save'), {
        'op': 'profile.save',
        'workbenchId': 'g',
        'name': '灵感周刊',
        'scopeSummary': '新约定',
        'profileAttachmentIds': ['second'],
      });
    },
  );

  testWidgets(
    'M03 replacing a rejected profile file keeps the draft and saves the new upload',
    (tester) async {
      final peer = _HistoryPeer();
      await show(tester, fixture: peer, size: const Size(340, 700));
      await tap(tester, '群聊');
      await tap(tester, '灵感周刊');
      await tester.tap(find.byTooltip('群工具'));
      await pump(tester);
      await tap(tester, '群资料');
      await tap(tester, '编辑群资料');
      await tester.enterText(find.byKey(const Key('group-scope')), '保留填写的资料');
      const channel = MethodChannel('joi/mobile-attachments');
      int count = 0;
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(channel, (
        call,
      ) async {
        expect(call.method, 'pick');
        return [
          {
            'name': 'draft-${++count}.txt',
            'bytes': Uint8List.fromList([65]),
            'mime': 'text/plain',
          },
        ];
      });
      addTearDown(
        () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
          channel,
          null,
        ),
      );
      await tap(tester, '添加文件…');
      peer.failure = const RemoteActionFailure('group_attachment_invalid');
      await tap(tester, '保存');
      expect(find.text('请选择 UTF-8 编码的文本文件。'), findsOneWidget);
      expect(find.text('保留填写的资料'), findsOneWidget);
      expect(peer.calls.where((c) => c['op'] == 'profile.save'), isEmpty);
      peer.failure = null;
      await tester.tap(find.byTooltip('更新 draft-1.txt'));
      await pump(tester);
      await tap(tester, '保存');
      final upload = peer.calls.lastWhere((c) => c['op'] == 'upload');
      expect(upload['purpose'], 'profile');
      expect(upload['filename'], 'draft-2.txt');
      expect(
        peer.calls.singleWhere(
          (c) => c['op'] == 'profile.save',
        )['profileAttachmentIds'],
        ['uploaded'],
      );
    },
  );
  testWidgets(
    'M05 shows the next retry against the host clock and ignores stale deadlines',
    (tester) async {
      final peer = MobilePeer();
      void waiting(String observed) {
        peer.updateView(
          sampleView.copyWith(
            goals: [
              RemoteGoalCard.fromJson({
                'goalId': 't',
                'title': '检查任务',
                'status': 'RUNNING',
                'updatedAt': '2024-01-01T09:00:00Z',
                'lifecycle': {
                  'version': 1,
                  'executionState': 'SCHEDULED',
                  'policyClass': 'RECOVERING',
                  'detailedState': 'RECOVERING',
                  'nextActionAt': '2024-01-01T10:00:00Z',
                  'observedAt': observed,
                },
              }),
            ],
          ),
        );
      }

      waiting('2024-01-01T09:59:00Z');
      peer.detail['assignments'] = [];
      await show(tester, fixture: peer);
      await tap(tester, '群聊');
      await tap(tester, '灵感周刊');
      expect(find.textContaining('等待重试'), findsOneWidget);
      expect(find.textContaining('下次尝试'), findsOneWidget);
      waiting('2024-01-01T10:00:00Z');
      await pump(tester);
      expect(find.textContaining('下次尝试'), findsNothing);
      expect(find.text('等待恢复执行'), findsOneWidget);
    },
  );

  testWidgets(
    'M05 states the actual resource wait in the group and keeps older hosts read only',
    (tester) async {
      final peer = MobilePeer();
      peer.view = sampleView.copyWith(
        goals: [
          RemoteGoalCard.fromJson({
            'goalId': 't',
            'title': '等待任务',
            'status': 'RUNNING',
            'workbenchId': 'g',
            'work': {
              'resourceWaiting': 1,
              'waitingReasons': ['WORKSPACE_WRITE'],
            },
            'requirementHistory': ['补充1：引用来源'],
          }),
        ],
      );
      peer.detail['assignments'] = [];
      await show(tester, fixture: peer);
      await tap(tester, '群聊');
      await tap(tester, '灵感周刊');
      expect(find.text('等待写入'), findsOneWidget);
      await tester.tap(find.byTooltip('群工具'));
      await pump(tester);
      await tap(tester, '需求');
      expect(find.text('补充1：引用来源'), findsOneWidget);
      expect(find.text('转为临时需求'), findsNothing);
      expect(
        peer.calls.where((c) => c['op'].toString().startsWith('requirements.')),
        isEmpty,
      );
    },
  );

  testWidgets(
    'M04 schedules bind only to short titles in the selected group and default in empty groups',
    (tester) async {
      final peer = _RoutinePeer();
      (peer.overview['groups'] as List).add({
        'name': '新小组',
        'workbenchId': 'empty',
        'partnerIds': ['p'],
      });
      await show(tester, fixture: peer);
      await tester.tap(find.byTooltip('更多'));
      await pump(tester);
      await tap(tester, '定时任务');
      await tap(tester, '晨报');
      expect(find.text('汇总阅读数据'), findsOneWidget);
      expect(find.textContaining('07:30'), findsOneWidget);
      await tap(tester, '选择任务');
      expect(find.text('读者选题投票'), findsNothing);
      expect(find.text('新建任务'), findsNothing);
      expect(find.text('第 07 期 · AI 协作'), findsOneWidget);
      await tap(tester, '订阅页文案');
      await tap(tester, '灵感周刊');
      await tap(tester, '读者研究');
      expect(find.text('订阅页文案'), findsNothing);
      await tap(tester, '选择任务');
      await tap(tester, '读者选题投票');
      await tap(tester, '保存');
      final saved = peer.calls.lastWhere((c) => c['op'] == 'routine.save');
      expect(saved['routineId'], 'early');
      expect(saved['plan']['workbenchId'], 'r');
      expect(saved['plan']['target'], {
        'kind': 'GOAL_CONTINUATION',
        'goalId': 'vote',
      });
      expect(saved['plan']['frequency'], isNull);
      await tester.tap(find.byTooltip('新建定时任务'));
      await pump(tester);
      expect(find.text('选择任务'), findsNothing);
      await tap(tester, '选择群聊');
      await tap(tester, '新小组');
      expect(find.text('默认'), findsOneWidget);
      await tester.enterText(find.byKey(const Key('routine-name')), '早班');
      await tester.enterText(find.byKey(const Key('routine-prompt')), '列待办');
      await pump(tester);
      await tap(tester, '保存');
      final created = peer.calls.lastWhere((c) => c['op'] == 'routine.save');
      expect(created['routineId'], isNull);
      expect(created['plan']['target'], {'kind': 'DEFAULT_CONTINUATION'});
      expect(created['plan']['workbenchId'], 'empty');
      expect(created['plan']['frequency']['kind'], 'calendar');
    },
  );

  testWidgets(
    'M01 manual pairing can close while the keyboard retreats and reopen with no retained code',
    (tester) async {
      final controller = FakeRemoteController(const RemoteViewState());
      await tester.pumpWidget(JoiMobileApp(controller: controller));
      await tap(tester, '输入连接码');
      final field = find.byType(TextField);
      expect(tester.widget<TextField>(field).obscureText, isTrue);
      await tester.enterText(field, 'x' * 640);
      tester.view.viewInsets = const FakeViewPadding(bottom: 200);
      addTearDown(tester.view.reset);
      await tester.pump();
      await tester.tap(find.byType(FilledButton).last);
      await tester.pump();
      tester.view.resetViewInsets();
      await pump(tester);
      await tap(tester, '输入连接码');
      expect(
        tester.widget<EditableText>(find.byType(EditableText)).controller.text,
        isEmpty,
      );
      await tap(tester, '取消');
      expect(field, findsNothing);
    },
  );

  testWidgets('M10 send stays at the end of the composer on both screens', (
    tester,
  ) async {
    await show(tester);
    final send = find.byKey(const Key('chat-send'));
    expect(tester.getCenter(send).dx, greaterThan(320));
    await tap(tester, '群聊');
    await tap(tester, '灵感周刊');
    expect(tester.getCenter(send).dx, greaterThan(320));
  });
  testWidgets(
    'M03 selecting the last preset scrolls back to the form even when it is offscreen',
    (tester) async {
      final peer = MobilePeer();
      peer.overview['scenes'] = [
        for (int i = 0; i < 12; i++)
          {
            'title': '预设$i',
            'example': '示例$i',
            'partnerIds': ['p'],
            'id': 'group$i',
          },
      ];
      await show(tester, fixture: peer, size: const Size(320, 568));
      await tap(tester, '群聊');
      await tap(tester, '新建群聊');
      await tester.fling(
        find.byType(ListView).last,
        const Offset(0, -1450),
        2700,
      );
      await pump(tester);
      await tester.pump(const Duration(seconds: 2));
      await tap(tester, '预设11');
      expect(tester.takeException(), isNull);
      expect(find.text('示例11'), findsOneWidget);
    },
  );
  testWidgets('AC-57 exports the complete long Joi reply without a goal', (
    tester,
  ) async {
    final peer = MobilePeer();
    peer.overview['reports'] = [];
    const reply = '## 标题\n\n**第一项**\n\n末尾  \n';
    peer.overview['messages'] = [
      for (final text in ['短回答', reply])
        {
          'kind': 'reply',
          'requestId': text == reply ? 'long' : 'short',
          'createdAt': stamp,
          'reply': text,
        },
    ];
    await show(tester, fixture: peer);
    await tap(tester, '查看全文');
    expect(find.text('Joi · 回答'), findsOneWidget);
    await tester.tap(find.byTooltip('导出全文'));
    await pump(tester);
    for (final action in ['复制全文', '导出 MD', '导出 PDF', '导出 PNG']) {
      expect(find.text(action), findsOneWidget);
    }
    String? copied;
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (call) async {
        if (call.method == 'Clipboard.setData') {
          copied = (call.arguments as Map)['text'] as String;
        }
        return null;
      },
    );
    await tap(tester, '复制全文');
    expect(copied, reply);
    expect(peer.calls.where((call) => call['op'] == 'goal.get'), isEmpty);
  });
  testWidgets(
    'M04 earlier messages are available when input and reply pairs exceed one window',
    (tester) async {
      final peer = MobilePeer();
      peer.overview['reports'] = [];
      peer.overview['messages'] = [
        for (int i = 0; i < 58; i++)
          {
            'requestId': 'r$i',
            'createdAt': stamp,
            'input': '提问 $i',
            'reply': '答复 $i',
            'kind': 'reply',
          },
      ];
      await show(tester, fixture: peer);
      final finder = find
          .descendant(
            of: find.byType(ListView).first,
            matching: find.byType(Scrollable),
          )
          .first;
      final state = tester.state<ScrollableState>(finder);
      for (int i = 0; i < 5; i++) {
        state.position.jumpTo(state.position.maxScrollExtent);
        await pump(tester);
      }
      expect(find.text('提问 0'), findsNothing);
      await tap(tester, '加载更早的消息');
      expect(peer.calls.lastWhere((e) => e['op'] == 'overview')['cards'], 200);
    },
  );
  testWidgets('M01 legacy host retains device and connection controls', (
    tester,
  ) async {
    await show(tester, fixture: MobilePeer()..mobileCapabilities.clear());
    await tester.tap(find.byTooltip('设备连接'));
    await pump(tester);
    expect(find.text('设备连接'), findsOneWidget);
  });
  testWidgets(
    'M02 active questions survive the first history window and keep the original scope',
    (tester) async {
      final peer = MobilePeer();
      peer.overview['questions'] = [
        {
          'requestId': 'q-old',
          'version': 3,
          'kind': 'ask',
          'reply': '请选择发布时间',
          'options': ['周五上午'],
          'workbenchId': 'g',
          'fromGroup': 'g',
          'fromGoal': 't',
        },
      ];
      await show(tester, fixture: peer);
      await tap(tester, '动态');
      await tap(tester, '周五上午');
      await tap(tester, '确认');
      final answer = peer.calls.singleWhere(
        (c) => c['op'] == 'send',
      )['command'];
      expect(answer, containsPair('intent', 'ANSWER'));
      expect(answer, containsPair('version', 3));
      expect(answer, containsPair('questionId', 'q-old'));
      expect(answer, containsPair('fromGroup', 'g'));
      expect(answer, containsPair('fromGoal', 't'));
      expect(answer, containsPair('text', '周五上午'));
    },
  );
  testWidgets(
    'M10 landscape keyboard leaves the composer and delivery controls reachable',
    (tester) async {
      await show(tester, size: const Size(740, 320));
      await tester.enterText(
        find.byKey(const Key('chat-field')),
        'first line\nsecond line',
      );
      tester.view.viewInsets = const FakeViewPadding(bottom: 165);
      await pump(tester);
      expect(tester.takeException(), isNull);
      expect(find.byKey(const Key('chat-send')).hitTestable(), findsOneWidget);
      tester.view.resetViewInsets();
      await pump(tester);
      await tap(tester, '群聊');
      await tap(tester, '灵感周刊');
      await tester.enterText(find.byKey(const Key('chat-field')), '补充这件事');
      tester.view.viewInsets = const FakeViewPadding(bottom: 165);
      await pump(tester);
      expect(tester.takeException(), isNull);
      expect(find.byKey(const Key('chat-send')).hitTestable(), findsOneWidget);
    },
  );

  test(
    'M07 verifies an uncertain @group delivery before retry even after reconnect with files',
    () async {
      final remote = _LostReceiptPeer();
      final w = MobileWorkspace(remote);
      addTearDown(w.dispose);
      final draft = w.draft('goal:t')
        ..mailTo = 'r'
        ..text = '请发最新选题';
      draft.files.add(Attachment('notes.txt', 'text/plain', Uint8List(2)));
      await w.send('goal:t', groupId: 'g', goalId: 't');
      expect(w.draft('goal:t').text, '请发最新选题');
      remote.mobileGeneration++;
      remote.connected = true;
      await w.send('goal:t', groupId: 'g', goalId: 't');
      expect(remote.calls.where((e) => e['op'] == 'mail.write'), hasLength(1));
      expect(remote.calls.where((e) => e['op'] == 'upload'), hasLength(1));
      expect(remote.sent!['origin'], {'goalId': 't'});
      expect(w.draft('goal:t').text, isEmpty);
    },
  );
  testWidgets(
    'M07 mentions from chat target the open task, not the latest tab',
    (tester) async {
      final remote = await show(tester);
      await tap(tester, '群聊');
      await tap(tester, '灵感周刊');
      await tap(tester, '订阅页文案');
      await tester.tap(find.byIcon(Icons.alternate_email).last);
      await pump(tester);
      await tap(tester, '读者研究');
      await tester.enterText(find.byKey(const Key('chat-field')), '请发结果');
      await pump(tester);
      await tester.tap(find.byKey(const Key('chat-send')));
      await pump(tester);
      final command = remote.calls.singleWhere(
        (r) => r['op'] == 'mail.write',
      )['command'];
      expect(command['from'], 'g');
      expect(command['to'], 'r');
      expect(command['origin'], {'goalId': 'u'});
      expect(command['body'], '请发结果');
    },
  );
  testWidgets(
    'M08 starts the five minute countdown on desktop time even when the phone clock is ahead',
    (tester) async {
      final peer = MobilePeer();
      final host = DateTime.utc(2025, 4, 19, 12, 30);
      peer.overview['hostTimeMs'] = host.millisecondsSinceEpoch;
      (peer.overview['goals'] as List)[0] = {
        ...sampleTask,
        'mail': {
          'goalId': 't',
          'sourceIds': ['l'],
          'owner': 'g',
          'from': 'r',
          'replyId': 'reply',
          'hideAt': host.add(const Duration(minutes: 5)).toIso8601String(),
        },
      };
      await show(tester, fixture: peer);
      await tap(tester, '群聊');
      await tap(tester, '灵感周刊');
      expect(find.textContaining(RegExp(r'0(5:00|4:59) ')), findsOneWidget);
      expect(find.textContaining('00:00 '), findsNothing);
    },
  );

  testWidgets(
    'M08 mail task shows its subject once and cancelling the timer keeps this source',
    (tester) async {
      final peer = MobilePeer();
      const subject = '确认发布时间';
      const body = '活动安排在周五。';
      final mail = {
        'goalId': 't',
        'sourceIds': ['l'],
        'owner': 'g',
        'from': 'r',
        'replyId': 'reply',
        'hideAt': DateTime.now()
            .toUtc()
            .add(const Duration(minutes: 4))
            .toIso8601String(),
      };
      (peer.overview['goals'] as List)[0] = {...sampleTask, 'mail': mail};
      peer.detail.addAll({
        'original': '$subject\n$body',
        'mailSubject': subject,
        'assignments': [],
      });
      await show(tester, fixture: peer);
      await tap(tester, '群聊');
      await tap(tester, '灵感周刊');
      expect(find.textContaining(subject, findRichText: true), findsOneWidget);
      expect(find.textContaining(body, findRichText: true), findsOneWidget);
      await tester.tap(find.byKey(const Key('mail-keep')));
      await pump(tester);
      expect(peer.calls.lastWhere((c) => c['op'] == 'mail.write')['command'], {
        'action': 'keep',
        'id': 'l',
        'owner': 'g',
      });
    },
  );
  testWidgets(
    'M10 composing text cannot send until the IME commits the same text',
    (tester) async {
      await show(tester);
      await tester.showKeyboard(find.byKey(const Key('chat-field')));
      tester.testTextInput.updateEditingValue(
        const TextEditingValue(
          text: '今天',
          composing: TextRange(start: 0, end: 2),
        ),
      );
      await pump(tester);
      final button = find.byKey(const Key('chat-send'));
      expect(tester.widget<IconButton>(button).onPressed, isNull);
      tester.testTextInput.updateEditingValue(
        const TextEditingValue(text: '今天'),
      );
      await pump(tester);
      expect(tester.widget<IconButton>(button).onPressed, isNotNull);
    },
  );

  testWidgets(
    'M05 keeps prepared work in the plan, gives the active batch one card and confirms stops',
    (tester) async {
      final peer = MobilePeer();
      peer.detail['assignments'] = <RowData>[
        ...peer.detail.rows('assignments'),
        {
          ...peer.detail.rows('assignments').first,
          'workId': 'ws',
          'status': 'READY',
          'name': '小播',
          'partnerId': 's',
          'title': '发布排期',
          'layer': 2,
          'dependencies': ['wp'],
        },
      ];
      await show(tester, fixture: peer);
      await tap(tester, '群聊');
      await tap(tester, '灵感周刊');
      expect(find.text('发布排期'), findsNothing);
      expect(find.text('查看分工'), findsOneWidget);
      await tester.tap(find.byIcon(Icons.layers_outlined).first);
      await pump(tester);
      expect(find.text('发布排期'), findsOneWidget);
      final stop = find.text('停止这项任务');
      await tester.ensureVisible(stop);
      await tap(tester, '停止这项任务');
      expect(find.byType(AlertDialog), findsOneWidget);
      await tester.binding.handlePopRoute();
      await pump(tester);
      expect(find.text('发布排期'), findsOneWidget);
    },
  );
  testWidgets(
    'M05 partner composer names its recipient and retains a targeted draft on return',
    (tester) async {
      await show(tester);
      await tap(tester, '群聊');
      await tap(tester, '灵感周刊');
      await tap(tester, '撰写协作故事');
      expect(find.text('发给小墨…'), findsOneWidget);
      await tester.enterText(find.byKey(const Key('partner-input')), '引用第二份资料');
      await tester.binding.handlePopRoute();
      await pump(tester);
      await tap(tester, '撰写协作故事');
      expect(find.text('引用第二份资料'), findsOneWidget);
    },
  );

  testWidgets(
    'M02 uses counts from the host and keeps the complete report action on a small screen',
    (tester) async {
      final peer = MobilePeer();
      peer.overview['reports'] = [
        {
          ...peer.overview.rows('reports').first,
          'summary': '选择合适的主题',
          'breakdown': {
            'metric': '票数',
            'title': '本周选题',
            'rows': [
              {'label': '专题 A', 'value': 61},
              {'label': '专题 B', 'value': 39},
            ],
          },
        },
      ];
      await show(tester, fixture: peer, size: const Size(320, 620));
      expect(find.text('专题 A'), findsOneWidget);
      expect(find.text('61'), findsOneWidget);
      expect(find.text('本周选题'), findsOneWidget);
      expect(find.text('查看报告'), findsOneWidget);
    },
  );

  testWidgets(
    'M04 new cards cannot move the reading point in a full window, even after changing tabs',
    (tester) async {
      final peer = MobilePeer();
      peer.overview['reports'] = [];
      final rows = <RowData>[
        for (int i = 0; i < 62; i++)
          {
            'requestId': 'r$i',
            'createdAt': stamp,
            'input': '问题 $i',
            'reply': '回信 $i',
            'kind': 'reply',
          },
      ];
      peer.overview['messages'] = rows;
      await show(tester, fixture: peer);
      final scroll = find
          .descendant(
            of: find.byType(ListView).first,
            matching: find.byType(Scrollable),
          )
          .first;
      final position = tester.state<ScrollableState>(scroll).position;
      position.jumpTo(1100);
      await pump(tester);
      final label = [
        for (var i = 0; i < 62; i++) '问题 $i',
      ].firstWhere((s) => find.text(s).hitTestable().evaluate().isNotEmpty);
      final before = tester.getTopLeft(find.text(label)).dy;
      rows.add({
        'requestId': 'r-new',
        'createdAt': stamp,
        'input': '最新一条',
        'reply': '新消息',
        'kind': 'reply',
      });
      peer.signal(RemoteConnectionState.reconnecting);
      peer.signal(RemoteConnectionState.connected);
      await pump(tester);
      expect(tester.getTopLeft(find.text(label)).dy, closeTo(before, 1));
      await tap(tester, '群聊');
      await tap(tester, 'Joi');
      expect(tester.getTopLeft(find.text(label)).dy, closeTo(before, 1));
      await tester.tap(find.byIcon(Icons.arrow_downward));
      await pump(tester);
      await tester.pump(const Duration(milliseconds: 300));
      expect(find.text('最新一条').hitTestable(), findsOneWidget);
    },
  );
  testWidgets(
    'M01/M02 starts in Joi, keeps input through reconnect and clears private routes on revocation',
    (tester) async {
      final peer = await show(tester);
      expect(find.text('群聊'), findsOneWidget);
      expect(find.text('邮件'), findsOneWidget);
      expect(find.text('查看报告'), findsOneWidget);
      await tester.enterText(
        find.byKey(const Key('chat-field')),
        'pending draft',
      );
      peer.signal(RemoteConnectionState.reconnecting);
      await pump(tester);
      expect(find.text('pending draft'), findsOneWidget);
      peer.signal(RemoteConnectionState.connected);
      await pump(tester);
      expect(peer.calls.where((m) => m['op'] == 'send'), isEmpty);
      await tap(tester, '群聊');
      await tap(tester, '灵感周刊');
      peer.signal(RemoteConnectionState.unpaired);
      await pump(tester);
      expect(find.text('灵感周刊'), findsNothing);
      expect(find.text('扫描二维码绑定 Joi'), findsOneWidget);
    },
  );
  testWidgets(
    'M03–05 groups are searchable, newest tabs and drafts isolated, addressed supplements preserve their run',
    (tester) async {
      final peer = await show(tester);
      await tap(tester, '群聊');
      await tester.enterText(find.byKey(const Key('group-search')), '小墨');
      await pump(tester);
      expect(find.text('读者研究'), findsNothing);
      await tap(tester, '灵感周刊');
      expect(find.text('邮件'), findsNothing);
      expect(
        tester.getTopLeft(find.text('第 07 期 · AI 协作').first).dx,
        lessThan(tester.getTopLeft(find.text('订阅页文案').first).dx),
      );
      await tester.enterText(
        find.byKey(const Key('chat-field')),
        'first draft',
      );
      await tap(tester, '订阅页文案');
      expect(find.text('first draft'), findsNothing);
      await tap(tester, '第 07 期 · AI 协作');
      expect(find.text('first draft'), findsOneWidget);
      await tap(tester, '@小墨');
      await tester.tap(find.byKey(const Key('chat-send')));
      await pump(tester);
      final request = peer.calls.singleWhere((m) => m['op'] == 'continue');
      expect(request['goalId'], 't');
      expect(request['mode'], 'interject');
      expect(request['target'], {
        'partnerId': 'p',
        'workId': 'wp',
        'runId': 'runp',
      });
    },
  );
  testWidgets('M02 exact report, version and source task return', (
    tester,
  ) async {
    final peer = await show(tester);
    await tap(tester, '查看报告');
    expect(
      peer.calls.firstWhere((r) => r['op'] == 'goal.result')['resultId'],
      'r3',
    );
    await tap(tester, 'v2');
    expect(
      peer.calls.lastWhere((r) => r['op'] == 'goal.result')['resultId'],
      'r2',
    );
    await tap(tester, '读者研究');
    expect(find.text('读者选题投票'), findsWidgets);
    await tester.tap(find.byType(BackButton).first);
    await pump(tester);
    expect(find.text('v2'), findsOneWidget);
    expect(peer.calls.where((r) => r['op'] == 'goal.result').length, 2);
  });
  testWidgets(
    'M06 paste, save to sender, keep an oversized addition out of the existing draft',
    (tester) async {
      final peer = await show(tester);
      await tap(tester, '邮件');
      await tap(tester, '写信');
      await tester.enterText(find.byKey(const Key('mail-subject')), '用途');
      await tester.enterText(find.byKey(const Key('mail-body')), '内容');
      const channel = MethodChannel('joi/mobile-attachments');
      var n = 0;
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(channel, (
        call,
      ) async {
        expect(call.method, 'paste');
        n++;
        return [
          {
            'bytes': Uint8List(n == 1 ? 1 : 8 * 1024 * 1024),
            'name': 'proof-$n.png',
            'mime': 'image/png',
          },
        ];
      });
      addTearDown(
        () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
          channel,
          null,
        ),
      );
      for (int i = 0; i < 2; i++) {
        await tester.tap(find.byKey(const Key('mail-attach')));
        await pump(tester);
        await tap(tester, '粘贴附件');
      }
      expect(find.text('proof-1.png'), findsOneWidget);
      expect(find.text('proof-2.png'), findsNothing);
      await tester.binding.handlePopRoute();
      await pump(tester);
      await tap(tester, '保存草稿');
      final saved = peer.calls.lastWhere(
        (row) => row['op'] == 'mail.write',
      )['command'];
      expect(saved['action'], 'draft');
      expect(saved['from'], 'joi');
      expect(saved['body'], '内容');
      expect(saved['attachmentIds'], ['uploaded']);
    },
  );
  testWidgets(
    'M06 AC-57 copies the open letter body without its subject or preview',
    (tester) async {
      final peer = await show(tester);
      await tap(tester, '邮件');
      await tap(tester, '活动角标');
      String? copied;
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        (call) async {
          if (call.method == 'Clipboard.setData') {
            copied = (call.arguments as Map)['text'] as String;
          }
          return null;
        },
      );
      await tester.tap(find.byTooltip('导出全文'));
      await pump(tester);
      for (final action in ['复制全文', '导出 MD', '导出 PDF', '导出 PNG']) {
        expect(find.text(action), findsOneWidget);
      }
      await tap(tester, '复制全文');
      expect(copied, sampleLetter['body']);
      expect(find.text('已复制全文'), findsOneWidget);
      expect(peer.calls.where((row) => row['op'] == 'mail.write'), isEmpty);
      await tester.binding.handlePopRoute();
      await pump(tester);
      expect(find.text('归档'), findsOneWidget);
    },
  );
  testWidgets(
    'M06–09 mail owner, reading and archiving stay separate from execution',
    (tester) async {
      final peer = await show(tester);
      await tap(tester, '邮件');
      await tap(tester, '活动角标');
      expect(find.text('邮件'), findsNothing);
      expect(peer.calls.where((m) => m['op'] == 'mail.write'), isEmpty);
      await tap(tester, '归档');
      expect(peer.calls.where((m) => m['op'] == 'mail.write').last['command'], {
        'action': 'archive',
        'id': 'l',
        'owner': 'g',
        'archived': true,
      });
    },
  );
  testWidgets(
    'M01 older host shows upgrade guidance without a simulated empty mailbox',
    (tester) async {
      final peer = await show(
        tester,
        fixture: MobilePeer()..mobileCapabilities.remove('mobile.mail.v1'),
      );
      await tap(tester, '邮件');
      expect(find.textContaining('升级电脑端'), findsWidgets);
      expect(
        peer.calls.any((c) => (c['op'] as String).startsWith('mail.')),
        isFalse,
      );
    },
  );
  testWidgets(
    'M10 narrow and landscape layouts can open mail and groups without overflow',
    (tester) async {
      await show(tester, size: const Size(320, 568));
      tester.platformDispatcher.textScaleFactorTestValue = 1.4;
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      await tap(tester, '群聊');
      await tap(tester, '邮件');
      await tap(tester, '写信');
      tester.view.physicalSize = const Size(740, 320);
      await pump(tester);
      expect(tester.takeException(), isNull);
    },
  );
}

Future<void> pump(WidgetTester tester) async {
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 400));
  await tester.pump(const Duration(milliseconds: 200));
}

Future<void> tap(WidgetTester tester, String label) async {
  await tester.tap(find.text(label).first);
  await pump(tester);
}
