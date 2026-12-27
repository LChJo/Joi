import 'dart:io';
import 'dart:ui' as ui;
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:joi_mobile/app.dart';
import 'package:joi_mobile/i18n.dart';
import 'package:joi_mobile/remote_controller.dart';
import 'mobile_fixture.dart';
import 'mobile_shell_test.dart' show pump, tap;

String _at(int minutes) {
  final now = DateTime.now();
  return DateTime(
    now.year,
    now.month,
    now.day,
    9,
    minutes,
  ).toUtc().toIso8601String();
}

class ReviewPeer extends MobilePeer {
  ReviewPeer() {
    for (final key in ['groups', 'partners', 'goals']) {
      overview[key] = [
        for (final row in overview[key] as List)
          <String, dynamic>{...row as RowData},
      ];
    }
    (overview['groups'] as List).addAll(<RowData>[
      for (final (id, label, n, people) in [
        ('site', '官网改版', 38, ['code', 'q']),
        ('sync', '项目例会', 31, ['note', 'action']),
        ('data', '增长分析', 29, ['blue', 's']),
        ('trip', '周末出行', 20, ['trip', 'budget']),
        ('club', '读书会', 12, ['v', 'blue', 'p']),
      ])
        {
          'workbenchId': id,
          'name': label,
          'partnerIds': people,
          'updatedAt': _at(n),
        },
    ]);
    (overview['partners'] as List).addAll(<RowData>[
      for (final (id, name, k) in [
        ('blue', '小数', 'blue'),
        ('code', '小码', 'mint'),
        ('note', '小记', 'note'),
        ('action', '小办', 'action'),
        ('trip', '小路', 'route'),
        ('budget', '小算', 'budget'),
      ])
        {'partnerId': id, 'displayName': name, 'portrait': k, 'starter': k},
    ]);
    (overview['goals'] as List).addAll(<RowData>[
      for (final (id, title) in [
        ('site', '检查移动端订阅页'),
        ('sync', '本周待办已整理，摄制周五前完成。'),
        ('data', '上周订阅增长'),
        ('trip', '周六沿着海骑车，往返约 16 公里'),
        ('club', '下次共读书目'),
      ])
        {
          'workbenchId': id,
          'goalId': id,
          'title': title,
          'createdAt': _at(12),
          'partnerIds': <String>[],
        },
    ]);
    for (final g in overview['groups'] as List) {
      if (g['workbenchId'] == 'g') g['updatedAt'] = _at(41);
      if (g['workbenchId'] == 'r') g['updatedAt'] = _at(32);
    }
    for (final g in overview['goals'] as List) {
      if (g['goalId'] == 't') g['createdAt'] = _at(37);
      if (g['goalId'] == 'u') g['createdAt'] = _at(36);
      if (g['goalId'] == 'vote') g['createdAt'] = _at(32);
    }
    view = RemoteViewState(
      connection: RemoteConnectionState.connected,
      supportsHome: true,
      supportsResultHistory: true,
      goals: [
        for (final goal in overview['goals'] as List)
          RemoteGoalCard.fromJson({
            'goalId': goal['goalId'],
            'workbench': {
              'workbenchId': goal['workbenchId'],
              'name': goal['workbenchId'],
            },
            'title': goal['title'],
            'status': ['t', 'u', 'data'].contains(goal['goalId'])
                ? 'RUNNING'
                : goal['goalId'] == 'site'
                ? 'NEEDS_ATTENTION'
                : 'COMPLETED',
            'activeWork': 1,
            'updatedAt': goal['createdAt'],
            'totalWork': 2,
            'completedWork': 0,
            'completionSummary': goal['title'],
          }),
      ],
    );
    overview['reports'] = [
      {
        ...((overview['reports'] as List).first as RowData),
        'completedAt': _at(32),
        'summary': '近六成读者想看 AI 协作',
        'breakdown': {
          'title': '近六成读者想看 AI 协作',
          'metric': '票数',
          'rows': [
            {'label': 'AI 协作', 'value': 76},
            {'label': '创作工具', 'value': 33},
            {'label': '其他', 'value': 19},
          ],
        },
      },
    ];
    overview['messages'] = [
      {
        'createdAt': _at(31),
        'input': '上次投票，大家最想看什么？',
        'kind': 'reply',
        'requestId': 'q',
      },
      {
        ...((overview['messages'] as List).single as RowData),
        'createdAt': _at(37),
        'input': '就写这个，周五发。',
        'reply': '交给灵感周刊了。小墨写稿，小绘做封面，小播负责排期。',
      },
    ];
    detail['original'] = '就写 AI 协作吧，周五发。';
    final jobs = <RowData>[
      for (final row in detail['assignments'] as List) {...row as RowData},
    ];
    detail['assignments'] = jobs;
    jobs[0]['latest'] = ['三份访谈里，有两位编辑都提到了改稿。', '我想从他们交接初稿的那一刻写起。'];
    jobs[1]['status'] = 'COMPLETED';
    jobs[1]['workResultId'] = 'res';
    jobs[1]['result'] = '横版封面已经准备好，主题是「一起写作」。';
    jobs.add({
      ...jobs[0],
      'workId': 'ws',
      'runId': 'rs',
      'partnerId': 's',
      'name': '小播',
      'status': 'READY',
      'title': '安排周五发布',
      'layer': 2,
      'latest': <String>[],
    });
    for (final row in jobs) {
      row['createdAt'] = _at(38);
      row['updatedAt'] = _at(39);
    }
    letters
      ..clear()
      ..addAll([
        for (final (id, from, to, title, text, phase, n) in [
          ('a', 'data', 'g', '活动角标', '等横版封面定稿后，帮我加一个活动角标。', 'pending', 41),
          ('b', 'site', 'g', '封面署名', '请在横版封面的右下角保留插画署名。', 'pending', 40),
          ('c', 'data', 'g', '订阅页横版封面', '能给本期做张横版封面吗？', 'pending', 39),
          ('d', 'sync', 'joi', '上周的订阅增长', '今天开例会时要用上周的数据。', 'running', 37),
          (
            'e',
            'external',
            'joi',
            '周刊几点发？',
            '第 07 期周刊具体几点能看到？我想把链接转给同事。',
            'done',
            28,
          ),
          ('f', 'r', 'g', '回复：核对投票留言', '分工交接是这次提及最多的一个话题。', 'done', 23),
        ])
          {
            ...sampleLetter,
            'id': id,
            'owner': to,
            'from': from,
            'to': to,
            'subject': title,
            'body': text,
            'preview': text,
            'phase': phase,
            'at': _at(n),
            if (from == 'external') ...{
              'channel': 'feishu',
              'task': {
                'owner': 'joi',
                'from': 'external',
                'goalId': 't',
                'workbenchId': 'g',
                'title': '确认周五的发布时间',
                'sourceIds': ['e'],
                'replyId': 're',
                'hideAt': DateTime.now()
                    .add(const Duration(minutes: 5))
                    .toUtc()
                    .toIso8601String(),
              },
            },
          },
      ]);
  }
  @override
  Future<RowData> mobile(String operation, [RowData input = const {}]) async {
    final page = await super.mobile(operation, input);
    if (operation == 'mail.get' && input['id'] == 'e') {
      page['replies'] = [
        {
          'from': 'joi',
          'to': 'external',
          'id': 're',
          'at': _at(30),
          'body':
              '第 07 期周刊将在 **周五 10:00** 发布。\n\n### 这期聊什么\n一篇关于协作的故事，从两位编辑如何交接初稿讲起。',
          'channel': 'feishu',
        },
      ];
    }
    if (operation == 'partner') {
      page['items'] = [
        {
          'role': 'TOOL',
          'toolState': 'completed',
          'toolName': 'read',
          'kind': 'TOOL_CALL',
          'entryId': 'a',
          'sequence': 1,
          'createdAt': _at(38),
        },
        {
          'role': 'AGENT',
          'text': '三份访谈里，有两位编辑都提到了改稿。我想从他们交接初稿的那一刻写起。',
          'kind': 'MARKDOWN',
          'entryId': 'b',
          'sequence': 2,
          'createdAt': _at(39),
        },
      ];
    }
    return page;
  }
}

void main() {
  testWidgets(
    'M01–10 compare the interactive Android surfaces with the approved review boards',
    (tester) async {
      final font = FontLoader('Roboto')
        ..addFont(rootBundle.load('assets/fonts/NotoSansSC.ttf'));
      await font.load();
      await (FontLoader(
        'MaterialIcons',
      )..addFont(rootBundle.load('fonts/MaterialIcons-Regular.otf'))).load();
      uiLocale.setForTest('zh-CN');
      final peer = ReviewPeer();
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(390, 844);
      addTearDown(tester.view.reset);
      addTearDown(tester.platformDispatcher.clearPlatformBrightnessTestValue);
      final boundary = GlobalKey();
      await tester.pumpWidget(
        RepaintBoundary(
          key: boundary,
          child: JoiMobileApp(controller: peer),
        ),
      );
      await pump(tester);
      final c = tester.element(find.byType(Scaffold).first);
      await tester.runAsync(() async {
        await Future.wait([
          for (final name in [
            'joi',
            'joi-ready',
            'lime',
            'tangerine',
            'rose',
            'blue',
            'violet',
            'mint',
            'note',
            'action',
            'route',
            'budget',
          ])
            precacheImage(AssetImage('assets/faces/$name.png'), c),
          precacheImage(const AssetImage('assets/joi-wordmark.png'), c),
        ]);
      });
      Future<void> capture(String name) async {
        await pump(tester);
        expect(tester.takeException(), isNull, reason: name);
        if (!const bool.fromEnvironment('MOBILE_REVIEW')) return;
        await tester.runAsync(() async {
          final image =
              await (boundary.currentContext!.findRenderObject()
                      as RenderRepaintBoundary)
                  .toImage();
          final bytes = (await image.toByteData(
            format: ui.ImageByteFormat.png,
          ))!;
          final output = File('../../tmp/mobile-check/$name.png');
          await output.parent.create(recursive: true);
          await output.writeAsBytes(bytes.buffer.asUint8List());
          image.dispose();
        });
      }

      Future<void> back() async {
        await tester.binding.handlePopRoute();
        await pump(tester);
      }

      await capture('home');
      await tap(tester, '群聊');
      await capture('groups');
      await tap(tester, '灵感周刊');
      await capture('group');
      await tester.tap(find.byIcon(Icons.layers_outlined).first);
      await capture('goal');
      await back();
      await tester.tap(find.text('撰写协作故事').first);
      await capture('person');
      await back();
      await back();
      await tap(tester, '邮件');
      await capture('mail');
      await tap(tester, '写信');
      await capture('compose');
      await back();
      await tap(tester, '周刊几点发？');
      await capture('letter');
      await back();
      tester.platformDispatcher.platformBrightnessTestValue = Brightness.dark;
      await capture('mail-dark');
      await tap(tester, 'Joi');
      await capture('home-dark');
      tester.view.physicalSize = const Size(320, 568);
      await capture('narrow');
    },
  );
}
