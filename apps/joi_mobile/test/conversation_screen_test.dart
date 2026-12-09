import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:joi_mobile/home_screen.dart';
import 'package:joi_mobile/i18n.dart';
import 'package:joi_mobile/remote_controller.dart';
import 'package:joi_mobile/conversation_screen.dart';
import 'package:joi_mobile/conversation_output.dart';
import 'package:joi_mobile/user_question_card.dart';
import 'user_question_card_test.dart' show questionJson;
import 'package:joi_mobile/goal_detail.dart';
import 'dart:io';
import 'dart:ui' as ui;
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';

void traceBackedToolRegression() {
  testWidgets(
    'a persisted tool receipt settles a call independently of UNKNOWN Work',
    (tester) async {
      final call = <String, dynamic>{
        'entryId': 'call',
        'kind': 'TOOL_CALL',
        'toolCallId': 'id',
        'toolName': 'bash',
        'toolState': 'started',
      };
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: ConversationOutputRow(
              entries: [
                call,
                {...call, 'entryId': 'saved', 'toolState': 'completed'},
              ],
              status: 'UNKNOWN',
            ),
          ),
        ),
      );
      expect(find.text(tr(Msg.chatToolCompleted)), findsOneWidget);
      expect(find.text(tr(Msg.chatToolResultMissing)), findsNothing);
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: ConversationOutputRow(entries: [call], status: 'UNKNOWN'),
          ),
        ),
      );
      expect(find.text(tr(Msg.chatToolResultMissing)), findsOneWidget);
    },
  );
}

class ChatPeer extends ChangeNotifier implements ConversationRemoteController {
  @override
  bool get supportsConversations => true;
  @override
  bool supportsConversationForks = false;
  bool refuseSend = false;
  bool refuseFork = false;
  final forks = <Map<String, Object?>>[];
  final inputs = <Map<String, dynamic>>[];
  Map<String, dynamic>? chat;
  Map<String, dynamic> historyPage = {'items': <Object>[], 'nextCursor': null};
  final config = <String, dynamic>{
    'partnerId': 'joi-chat',
    'partnerName': 'joi',
    'networkId': 'network',
    'networkName': '网络',
    'modelName': 'Model',
    'skills': <String>[],
    'attachmentIds': <String>[],
  };

  void progress(String text, String status) {
    final turns = List<Map<String, dynamic>>.from(chat!['turns'] as List);
    chat = {
      ...chat!,
      'turns': [
        {
          ...turns.first,
          'status': status,
          'entries': [
            {
              'entryId': 'reply',
              'kind': 'MARKDOWN',
              'role': 'AGENT',
              'text': text,
            },
          ],
        },
        for (final turn in turns.skip(1))
          if (status == 'STOPPED' && turn['status'] == 'QUEUED')
            {...turn, 'status': 'STOPPED'}
          else
            turn,
      ],
    };
  }

  @override
  Future<Map<String, dynamic>> conversation(
    String operation, {
    Map<String, Object?> parameters = const {},
  }) async {
    switch (operation) {
      case 'catalog':
        return {
          'workbenches': [
            {
              'workbenchId': 'wb',
              'name': '项目',
              'bindingPath': '/team/project/repo',
              'scopeSummary': 'Long scope description',
            },
          ],
          'networks': [
            {'sourceId': 'network', 'displayName': '网络', 'status': 'READY'},
          ],
          'partners': [],
        };
      case 'skills':
        return {'items': []};
      case 'list':
        return {
          'items': [
            if (chat != null)
              {
                'conversationId': chat!['conversationId'],
                'workbenchId': 'wb',
                'title': chat!['title'],
                'canArchive': false,
                'canDelete': false,
              },
          ],
        };
      case 'send':
        final input = Map<String, dynamic>.from(parameters['input']! as Map);
        inputs.add(input);
        if (refuseSend) {
          refuseSend = false;
          throw StateError('receipt_lost');
        }
        if (chat?['conversationId'] == input['conversationId'] &&
            (chat!['turns'] as List).any(
              (turn) => turn['status'] == 'RUNNING',
            )) {
          chat = {
            ...chat!,
            'turns': [
              ...(chat!['turns'] as List),
              {
                'turnId': input['requestId'],
                'text': input['text'],
                'status': 'QUEUED',
                'config': config,
                'entries': <Object>[],
              },
            ],
          };
          return chat!;
        }
        chat = {
          'conversationId': input['conversationId'],
          'workbenchId': 'wb',
          'title': '手机对话',
          'turns': [
            {
              'turnId': 'turn',
              'text': input['text'],
              'status': 'RUNNING',
              'config': config,
              'entries': <Object>[],
            },
          ],
        };
        progress('初始片段', 'RUNNING');
        return chat!;
      case 'get':
        return chat!;
      case 'fork':
        forks.add(parameters);
        if (refuseFork) {
          refuseFork = false;
          throw StateError('receipt_lost');
        }
        chat = {
          'conversationId': parameters['targetId'],
          'workbenchId': 'wb',
          'title': 'Branch reply',
          'initialConfig': {...config, 'networkId': 'fork-network'},
          'turns': <Object>[],
        };
        return chat!;
      case 'history':
        return historyPage;
      case 'stop':
        progress('停止前的内容', 'STOPPED');
        return {'stopped': true};
      default:
        throw StateError('unexpected_operation');
    }
  }
}

class QuestionPeer extends ChatPeer implements QuestionRemoteController {
  @override
  bool get supportsQuestions => true;
  final answers = <Map<String, Object?>>[];
  @override
  Future<Map<String, dynamic>> answerQuestion(
    String scopeKind,
    String scopeId,
    String questionId,
    Map<String, Object?> input,
  ) async {
    answers.add(input);
    return {};
  }

  @override
  Future<Map<String, dynamic>> conversation(
    String operation, {
    Map<String, Object?> parameters = const {},
  }) async {
    if (operation == 'answerQuestion') {
      answers.add(parameters);
      return {};
    }
    return super.conversation(operation, parameters: parameters);
  }
}

class PartnerHistoryPeer extends PlaceholderRemoteController {
  @override
  Future<Map<String, dynamic>> read(
    String kind, {
    String? goalId,
    String? resultId,
    String? agentId,
    String? cursor,
  }) async {
    if (kind != 'agent.conversation') throw StateError('unexpected_operation');
    final firstPage = cursor == null;
    return {
      if (firstPage) 'nextCursor': 'next',
      'agent': {'status': 'COMPLETED'},
      'items': [
        if (firstPage)
          {
            'entryId': 'call',
            'kind': 'TOOL_CALL',
            'toolCallId': 'opaque',
            'toolName': 'read',
            'text': 'fixture.txt',
          }
        else ...[
          {
            'entryId': 'result',
            'kind': 'TOOL_RESULT',
            'toolCallId': 'opaque',
            'toolName': 'read',
            'text': 'PRIVATE_TOOL_BODY',
          },
          {
            'entryId': 'answer',
            'kind': 'MARKDOWN',
            'role': 'AGENT',
            'text': '## 合成记录已读',
          },
        ],
      ],
    };
  }
}

void main() {
  testWidgets(
    'conversation workbench choice shows name and binding path only',
    (tester) async {
      final peer = ChatPeer();
      addTearDown(peer.dispose);
      await tester.pumpWidget(
        MaterialApp(home: ConversationScreen(controller: peer)),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byTooltip(tr(Msg.chatWorkbench)));
      await tester.pumpAndSettle();
      expect(find.text('/team/project/repo'), findsOneWidget);
      expect(find.text('Long scope description'), findsNothing);
      await tester.pumpWidget(const SizedBox());
    },
  );
  testWidgets(
    'saved explicit safety-net opt-out remains off when reopening a conversation',
    (tester) async {
      final peer = ChatPeer();
      addTearDown(peer.dispose);
      peer.chat = {
        'conversationId': 'saved',
        'workbenchId': 'wb',
        'title': 'Saved choice',
        'turns': [
          {
            'turnId': 'turn',
            'text': 'Earlier',
            'status': 'COMPLETED',
            'config': {...peer.config, 'piExtensions': <String>[]},
            'entries': <Object>[],
          },
        ],
      };
      await tester.pumpWidget(
        MaterialApp(home: ConversationScreen(controller: peer)),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byIcon(Icons.menu));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Saved choice'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField).last, 'Follow up');
      await tester.pump();
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
      expect(peer.inputs.single['piExtensions'], isEmpty);
      await tester.pumpWidget(const SizedBox());
    },
  );
  testWidgets('new phone conversation sends default safety net', (
    tester,
  ) async {
    final peer = ChatPeer();
    addTearDown(peer.dispose);
    await tester.pumpWidget(
      MaterialApp(home: ConversationScreen(controller: peer)),
    );
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).last, 'New request');
    await tester.pump();
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(peer.inputs.single['piExtensions'], ['cc-safety-net']);
    await tester.pumpWidget(const SizedBox());
  });

  traceBackedToolRegression();
  testWidgets('delivered steering appears once inside the parent timeline', (
    tester,
  ) async {
    final peer = ChatPeer();
    addTearDown(peer.dispose);
    peer.chat = {
      'conversationId': 'steered',
      'workbenchId': 'wb',
      'title': 'Steering timeline',
      'turns': [
        {
          'turnId': 'parent',
          'text': 'Original',
          'status': 'COMPLETED',
          'config': peer.config,
          'entries': [
            {
              'entryId': 'before',
              'kind': 'MARKDOWN',
              'role': 'AGENT',
              'text': 'Before guidance',
            },
            {
              'entryId': 'steering:supplement',
              'kind': 'MARKDOWN',
              'role': 'USER',
              'steeringTurnId': 'supplement',
              'text': 'Update direction',
            },
            {
              'entryId': 'after',
              'kind': 'MARKDOWN',
              'role': 'AGENT',
              'text': 'After guidance',
            },
          ],
        },
        {
          'turnId': 'supplement',
          'text': 'Update direction',
          'status': 'COMPLETED',
          'steeringParentTurnId': 'parent',
          'config': peer.config,
          'entries': <Object>[],
        },
      ],
    };
    await tester.pumpWidget(
      MaterialApp(home: ConversationScreen(controller: peer)),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.byIcon(Icons.menu));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Steering timeline'));
    await tester.pumpAndSettle();
    final before = find.text('Before guidance', findRichText: true);
    final guidance = find.text('Update direction', findRichText: true);
    final after = find.text('After guidance', findRichText: true);
    expect(guidance, findsOneWidget);
    expect(
      tester.getTopLeft(before).dy,
      lessThan(tester.getTopLeft(guidance).dy),
    );
    expect(
      tester.getTopLeft(guidance).dy,
      lessThan(tester.getTopLeft(after).dy),
    );
    expect(find.text(tr(Msg.chatSteered)), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'completed reply forks with a stable retry identity and selected configuration',
    (tester) async {
      final peer = ChatPeer();
      addTearDown(peer.dispose);
      peer.chat = {
        'conversationId': 'source',
        'workbenchId': 'wb',
        'title': 'Source reply',
        'turns': [
          {
            'turnId': 'selected',
            'text': 'Initial request',
            'status': 'COMPLETED',
            'config': peer.config,
            'entries': <Object>[],
          },
        ],
      };
      await tester.pumpWidget(
        MaterialApp(home: ConversationScreen(controller: peer)),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byIcon(Icons.menu));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Source reply'));
      await tester.pumpAndSettle();
      final fork = find.byTooltip(tr(Msg.chatForkConversation));
      expect(fork, findsNothing);
      peer.supportsConversationForks = true;
      peer.refuseFork = true;
      peer.notifyListeners();
      await tester.pumpAndSettle();
      expect(fork, findsOneWidget);
      await tester.tap(fork);
      await tester.pumpAndSettle();
      expect(find.text('Source reply'), findsOneWidget);
      await tester.tap(fork);
      await tester.pumpAndSettle();
      expect(peer.forks, hasLength(2));
      expect(peer.forks.first, peer.forks.last);
      expect(peer.forks.first, containsPair('turnId', 'selected'));
      expect(find.text('Branch reply'), findsOneWidget);
      expect(find.text('Initial request'), findsNothing);
      expect(peer.inputs, isEmpty);
      await tester.enterText(find.byType(TextField).last, 'Follow-up');
      await tester.pump();
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
      expect(peer.inputs.single['networkId'], 'fork-network');
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'conversation timeline retains active queued and answered questions and sends the active version',
    (tester) async {
      final peer = QuestionPeer();
      addTearDown(peer.dispose);
      peer.chat = {
        'conversationId': 'phone-questions',
        'workbenchId': 'wb',
        'title': 'Question timeline',
        'turns': [
          {
            'turnId': 'turn',
            'text': 'Task',
            'status': 'RUNNING',
            'waitingForUser': true,
            'config': peer.config,
            'entries': <Object>[],
            'questions': [
              questionJson(),
              {
                ...questionJson(status: 'QUEUED'),
                'questionId': 'queued',
                'question': 'Next question',
              },
              {
                ...questionJson(status: 'ANSWERED'),
                'questionId': 'answered',
                'question': 'Previous question',
                'answer': {
                  'text': 'Recorded reply',
                  'source': 'USER',
                  'answeredAt': '2026-11-19T00:00:00Z',
                },
              },
            ],
          },
        ],
      };
      await tester.pumpWidget(
        MaterialApp(home: ConversationScreen(controller: peer)),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byIcon(Icons.menu));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Question timeline'));
      await tester.pumpAndSettle();
      expect(find.byType(UserQuestionCard), findsNWidgets(3));
      expect(find.text('Next question'), findsOneWidget);
      expect(find.text('Recorded reply'), findsOneWidget);
      expect(find.text(tr(Msg.chatQuestionAnswerUser)), findsNothing);
      final answeredTile = find.widgetWithText(
        ExpansionTile,
        'Previous question',
      );
      await Scrollable.ensureVisible(
        tester.element(answeredTile),
        alignment: .5,
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('Previous question'));
      await tester.pumpAndSettle();
      expect(find.text(tr(Msg.chatQuestionAnswerUser)), findsOneWidget);
      final button = find.text(tr(Msg.chatQuestionUseDefault));
      await Scrollable.ensureVisible(tester.element(button), alignment: .5);
      await tester.pump();
      await Scrollable.ensureVisible(tester.element(button), alignment: .5);
      await tester.pump();
      await tester.tap(button);
      await tester.pump();
      expect(peer.answers.single, {
        'conversationId': 'phone-questions',
        'questionId': 'q1',
        'input': {'version': 1, 'useDefault': true},
      });
      await tester.pumpWidget(const SizedBox());
    },
  );
  setUpAll(() async {
    await (FontLoader(
      'TestNoto',
    )..addFont(rootBundle.load('assets/fonts/NotoSansSC.ttf'))).load();
    await (FontLoader(
      'MaterialIcons',
    )..addFont(rootBundle.load('fonts/MaterialIcons-Regular.otf'))).load();
  });
  testWidgets(
    'partner history keeps the tool disclosure open across a page boundary',
    (tester) async {
      final peer = PartnerHistoryPeer();
      addTearDown(peer.dispose);
      await tester.pumpWidget(
        MaterialApp(
          home: AgentRecordPage(
            controller: peer,
            goalId: 'fixture-goal',
            agent: const {'agentId': 'fixture-agent', 'status': 'COMPLETED'},
          ),
        ),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('read'));
      await tester.pumpAndSettle();
      expect(find.text('fixture.txt'), findsNWidgets(2));
      await tester.tap(find.text(tr(Msg.mobileLoadMoreRecords)));
      await tester.pumpAndSettle();
      expect(find.byType(ExpansionTile), findsOneWidget);
      expect(find.text('fixture.txt'), findsNWidgets(2));
      expect(find.text('合成记录已读'), findsOneWidget);
      expect(find.text('PRIVATE_TOOL_BODY'), findsNothing);
      await tester.pumpWidget(const SizedBox());
    },
  );
  testWidgets(
    'phone conversation groups mixed tool calls and scrolls wide tables',
    (tester) async {
      tester.view.physicalSize = const Size(320, 680);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final peer = ChatPeer();
      addTearDown(peer.dispose);
      peer.chat = {
        'conversationId': 'phone-tools',
        'workbenchId': 'wb',
        'title': '工具记录',
        'turns': [
          {
            'turnId': 'tools-turn',
            'text': '检查表格',
            'status': 'COMPLETED',
            'config': peer.config,
            'entries': [
              {
                'entryId': 'call-1',
                'kind': 'TOOL_CALL',
                'toolName': 'read',
                'toolCallId': '1',
                'text': 'fixture.txt',
              },
              {
                'entryId': 'result-1',
                'kind': 'TOOL_RESULT',
                'toolName': 'read',
                'toolCallId': '1',
                'toolState': 'completed',
              },
              {
                'entryId': 'call-2',
                'kind': 'TOOL_CALL',
                'toolName': 'bash',
                'toolCallId': '2',
                'text': 'echo fixture',
              },
              {
                'entryId': 'result-2',
                'kind': 'TOOL_RESULT',
                'toolName': 'bash',
                'toolCallId': '2',
                'toolState': 'failed',
                'text': 'PRIVATE_TOOL_BODY',
              },
              {
                'entryId': 'answer',
                'kind': 'MARKDOWN',
                'role': 'AGENT',
                'text':
                    '| A | B | C | D |\n| -- | -- | -- | -- |\n| One | Two | Three | Four |',
              },
            ],
          },
        ],
      };
      await tester.pumpWidget(
        MaterialApp(home: ConversationScreen(controller: peer)),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byIcon(Icons.menu));
      await tester.pumpAndSettle();
      await tester.tap(find.text('工具记录'));
      await tester.pumpAndSettle();
      final group = find.byType(ExpansionTile);
      expect(group, findsOneWidget);
      expect(find.text(tr(Msg.chatToolCount, {'count': 2})), findsOneWidget);
      expect(
        find.byWidgetPredicate(
          (w) =>
              w is SingleChildScrollView &&
              w.scrollDirection == Axis.horizontal,
        ),
        findsWidgets,
      );
      await tester.tap(find.text('bash'));
      await tester.pumpAndSettle();
      expect(find.text('fixture.txt'), findsOneWidget);
      expect(find.text('PRIVATE_TOOL_BODY'), findsNothing);
      expect(tester.takeException(), isNull);
    },
  );
  testWidgets(
    'loading all older turns stays complete during later live refreshes',
    (tester) async {
      final peer = ChatPeer();
      addTearDown(peer.dispose);
      final recent = {
        'turnId': 'recent',
        'text': '新问题',
        'status': 'RUNNING',
        'config': peer.config,
        'entries': <Object>[],
      };
      peer.chat = {
        'conversationId': 'long-chat',
        'workbenchId': 'wb',
        'title': '长对话',
        'historyCursor': 'older',
        'turns': [recent],
      };
      peer.historyPage = {
        'items': [
          {
            ...recent,
            'turnId': 'older-turn',
            'text': '早期问题',
            'status': 'COMPLETED',
          },
        ],
        'nextCursor': null,
      };
      await tester.pumpWidget(
        MaterialApp(home: ConversationScreen(controller: peer)),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byIcon(Icons.menu));
      await tester.pumpAndSettle();
      await tester.tap(find.text('长对话'));
      await tester.pumpAndSettle();
      await tester.tap(find.text(tr(Msg.chatLoadEarlier)));
      await tester.pump();
      expect(find.text('早期问题'), findsOneWidget);
      expect(find.text(tr(Msg.chatLoadEarlier)), findsNothing);
      await tester.pump(const Duration(milliseconds: 600));
      await tester.pump();
      expect(find.text('早期问题'), findsOneWidget);
      expect(find.text(tr(Msg.chatLoadEarlier)), findsNothing);
      await tester.pumpWidget(const SizedBox());
    },
  );
  testWidgets(
    'phone conversation retains a failed draft and request identity, displays prefixes and stops',
    (tester) async {
      tester.view.physicalSize = const Size(360, 740);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final peer = ChatPeer()..refuseSend = true;
      final screenshot = GlobalKey();
      addTearDown(peer.dispose);
      await tester.pumpWidget(
        RepaintBoundary(
          key: screenshot,
          child: MaterialApp(
            debugShowCheckedModeBanner: false,
            theme: ThemeData(
              brightness: Brightness.dark,
              fontFamily: 'TestNoto',
              colorScheme: ColorScheme.fromSeed(
                brightness: Brightness.dark,
                seedColor: const Color(0xff79c99e),
                surface: const Color(0xff111a15),
              ),
            ),
            home: ConversationScreen(controller: peer),
          ),
        ),
      );
      await tester.pumpAndSettle();
      final composer = find.byType(TextField).last;
      await tester.enterText(composer, '手机上的问题');
      await tester.pump();
      final controller = tester.widget<TextField>(composer).controller!;
      controller.value = controller.value.copyWith(
        composing: const TextRange(start: 0, end: 2),
      );
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      expect(peer.inputs, isEmpty);
      controller.clearComposing();
      await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
      expect(peer.inputs, isEmpty);
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
      expect(find.text('手机上的问题'), findsOneWidget);
      expect(peer.inputs, hasLength(1));
      await tester.showKeyboard(composer);
      await tester.testTextInput.receiveAction(TextInputAction.send);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));
      expect(peer.inputs, hasLength(2));
      expect(peer.inputs[0]['requestId'], peer.inputs[1]['requestId']);
      expect(find.text('初始片段'), findsOneWidget);
      peer.progress('持续增加的片段', 'RUNNING');
      await tester.pump(const Duration(milliseconds: 600));
      await tester.pump();
      expect(find.text('持续增加的片段'), findsOneWidget);
      await tester.enterText(composer, '手机补充提示');
      await tester.pump();
      await tester.tap(find.byTooltip(tr(Msg.chatSend)));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));
      expect(peer.inputs, hasLength(3));
      expect(peer.inputs.last['text'], '手机补充提示');
      expect(find.text('手机补充提示'), findsOneWidget);
      await tester.tap(find.byTooltip(tr(Msg.chatStop)));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));
      expect(find.text('停止前的内容'), findsOneWidget);
      expect(find.byTooltip(tr(Msg.chatStop)), findsNothing);
      tester.view.viewInsets = const FakeViewPadding(bottom: 280);
      addTearDown(tester.view.resetViewInsets);
      await tester.pump();
      expect(
        tester.getBottomLeft(find.byTooltip(tr(Msg.chatSend))).dy,
        lessThanOrEqualTo(460),
      );
      tester.view.resetViewInsets();
      await tester.pump();
      expect(tester.takeException(), isNull);
      await tester.pumpAndSettle();
      await tester.runAsync(() async {
        final boundary =
            screenshot.currentContext!.findRenderObject()!
                as RenderRepaintBoundary;
        final image = await boundary.toImage();
        final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
        final file = File('../../test-results/android-conversation-phone.png');
        await file.parent.create(recursive: true);
        await file.writeAsBytes(bytes!.buffer.asUint8List());
        image.dispose();
      });
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('the phone home offers the normal conversation entry', (
    tester,
  ) async {
    final controller = PlaceholderRemoteController();
    addTearDown(controller.dispose);
    await tester.pumpWidget(
      MaterialApp(
        home: HomeScreen(
          controller: controller,
          state: const RemoteViewState(
            connection: RemoteConnectionState.connected,
            supportsHome: true,
          ),
        ),
      ),
    );
    expect(find.byTooltip(tr(Msg.chatTitle)), findsOneWidget);
  });
}
