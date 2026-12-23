import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:joi_mobile/goal_detail.dart';
import 'package:joi_mobile/home_screen.dart';
import 'package:joi_mobile/i18n.dart';
import 'package:joi_mobile/remote_controller.dart';

class GoalPeer extends PlaceholderRemoteController {
  bool changed = false;
  bool supportsMap = false;
  bool supportsTurns = false;
  bool rejectMapCursor = false;
  final reads = <(String, String?)>[];
  final goal = <String, dynamic>{
    'goalId': 'goal',
    'status': 'FINALIZING',
    'title': 'Long-running task',
    'recovery': {'phase': 'QUEUED', 'attempts': 1},
    'harness': {'currentLayer': 33},
  };

  @override
  RemoteViewState get state => RemoteViewState(
    connection: RemoteConnectionState.connected,
    supportsHome: true,
    supportsGoalMap: supportsMap,
    supportsGoalTurns: supportsTurns,
  );

  @override
  Future<Map<String, dynamic>> read(
    String kind, {
    String? goalId,
    String? resultId,
    String? agentId,
    String? cursor,
  }) async {
    reads.add((kind, cursor));
    if (kind == 'goal.map' && cursor != null && rejectMapCursor) {
      throw const RemoteActionFailure('remote_cursor_expired');
    }
    return switch (kind) {
      'goal.get' => {
        'text': 'Task',
        'goal': goal,
        'detail': goal['detailFixture'],
      },
      'goal.turns' => {
        'items': [
          {
            'turnId': cursor ?? 'latest-turn',
            'stage': 'REVIEWING',
            'status': 'COMPLETED',
            'summary': {
              'workTitles': [cursor == null ? 'Latest turn' : 'Older turn'],
            },
          },
        ],
        if (cursor == null) 'nextCursor': 'older-turn',
      },
      'goal.agents' => {
        'items': [
          if (!changed || cursor == null)
            {
              'agentId': cursor ?? 'current',
              'partnerName': cursor == null ? 'Current partner' : 'Old partner',
            },
        ],
        if (cursor == null && !changed) 'nextCursor': 'previous',
      },
      'goal.map' => {
        'harness': {
          'currentLayer': 33,
          'pathCount': 2,
          'paths': [
            {
              'pathId': cursor ?? 'latest',
              'layer': cursor == null ? 33 : 32,
              'title': cursor == null ? 'Latest path' : 'Earlier path',
              'status': 'OPEN',
            },
          ],
        },
        if (cursor == null) 'nextCursor': 'earlier',
      },
      _ => {},
    };
  }
}

class SupervisedAgentPeer extends GoalPeer {
  bool stopped = false;
  int conversationReads = 0;

  @override
  Future<Map<String, dynamic>> read(
    String kind, {
    String? goalId,
    String? resultId,
    String? agentId,
    String? cursor,
  }) async {
    if (kind != 'agent.conversation') {
      return super.read(
        kind,
        goalId: goalId,
        resultId: resultId,
        agentId: agentId,
        cursor: cursor,
      );
    }
    conversationReads++;
    return {
      'agent': {
        'status': 'UNKNOWN',
        if (!stopped)
          'supervision': {
            'state': 'STOP_UNCONFIRMED',
            'lastActivityAt': '2026-11-27T00:00:00Z',
            'lastProgressAt': '2026-11-27T00:00:00Z',
            'outputBytes': 20,
          },
      },
      'items': [],
    };
  }
}

void main() {
  test('goal progress uses the localized partner count', () {
    final goal = RemoteGoalCard.fromJson({
      'goalId': 'count',
      'title': 'Task',
      'status': 'RUNNING',
      'agentCount': 2,
    });
    expect(
      goalProgressLabel(goal),
      startsWith(tr(Msg.deskGroupCount, {'n': 2})),
    );
  });

  testWidgets('goal detail displays safe model and latest turn facts', (
    tester,
  ) async {
    final peer = GoalPeer();
    addTearDown(peer.dispose);
    peer.goal['detailFixture'] = {
      'leaderModel': {'name': 'Main source', 'model': 'Main model'},
      'progress': {
        'workspaceWaits': [
          {
            'reason': 'WORKSPACE_WRITE',
            'waitingSince': '2026-12-08T00:00:00Z',
            'queuePosition': 2,
            'blockerCount': 1,
            'blockers': [
              {'title': 'Current writer', 'kind': 'QUARANTINE'},
            ],
          },
        ],
        'recentTurns': [
          {
            'turnId': 't',
            'stage': 'PLANNING',
            'status': 'COMPLETED',
            'summary': {
              'plannedWork': 2,
              'workTitles': ['Planned successor'],
            },
          },
        ],
      },
    };
    await tester.pumpWidget(
      MaterialApp(
        home: GoalDetailPage(
          controller: peer,
          initial: RemoteGoalCard.fromJson(peer.goal),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.textContaining('Main model'), findsOneWidget);
    await tester.scrollUntilVisible(
      find.text(tr(Msg.homeJoiProgressPlanning)),
      200,
      scrollable: find.byType(Scrollable).first,
    );
    expect(find.textContaining('Current writer'), findsOneWidget);
    await tester.tap(find.text(tr(Msg.homeJoiProgressPlanning)));
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(
      find.text('Planned successor'),
      150,
      scrollable: find.byType(Scrollable).first,
    );
    expect(find.text('Planned successor'), findsOneWidget);
    expect(find.text(tr(Msg.homeJoiProgressAllTurns)), findsNothing);
    peer.supportsTurns = true;
    await tester.tap(find.byTooltip(tr(Msg.mobileRefresh)));
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(
      find.text(tr(Msg.homeJoiProgressAllTurns)),
      150,
      scrollable: find.byType(Scrollable).first,
    );
    await tester.tap(find.text(tr(Msg.homeJoiProgressAllTurns)));
    await tester.pumpAndSettle();
    expect(peer.reads.last, ('goal.turns', null));
    await tester.tap(find.text(tr(Msg.homeJoiProgressLoadMoreTurns)));
    await tester.pumpAndSettle();
    expect(peer.reads.last, ('goal.turns', 'older-turn'));
    expect(find.text(tr(Msg.homeJoiProgressReviewing)), findsNWidgets(2));
    await tester.pumpWidget(const SizedBox());
  });
  testWidgets(
    'UNKNOWN partner with unsettled stop continues polling until supervision settles',
    (tester) async {
      final peer = SupervisedAgentPeer();
      addTearDown(peer.dispose);
      await tester.pumpWidget(
        MaterialApp(
          home: AgentRecordPage(
            controller: peer,
            goalId: 'goal',
            agent: {'agentId': 'agent', 'status': 'UNKNOWN'},
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text(tr(Msg.homeSupervisionUnconfirmed)), findsOneWidget);
      final reads = peer.conversationReads;
      peer.stopped = true;
      await tester.pump(const Duration(seconds: 1));
      await tester.pumpAndSettle();
      expect(peer.conversationReads, reads + 1);
      expect(find.text(statusLabel('UNKNOWN')), findsOneWidget);
      await tester.pump(const Duration(seconds: 2));
      expect(peer.conversationReads, reads + 1);
      await tester.pumpWidget(const SizedBox());
    },
  );
  testWidgets(
    'goal card shows synthesis recovery and old cards retain the ordinary state',
    (tester) async {
      final peer = GoalPeer();
      addTearDown(peer.dispose);
      final goal = RemoteGoalCard.fromJson(peer.goal);
      final oldGoal = RemoteGoalCard.fromJson(
        {...peer.goal}..remove('recovery'),
      );
      expect(goalStatusLabel(oldGoal), tr(Msg.homeSummarizing));
      expect(goalStatusLabel(goal), tr(Msg.homeSynthesisQueued));
      final waiting = RemoteGoalCard.fromJson({
        ...peer.goal,
        'recovery': {
          'phase': 'WAITING_RETRY',
          'attempts': 2,
          'retryAt': '2026-11-22T12:00:00Z',
        },
      });
      expect(goalStatusLabel(waiting), tr(Msg.homeSynthesisRetryWaiting));
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: GoalCardBody(
              goal: goal,
              supportsHome: true,
              onOpen: () {},
              onOpenResult: () {},
            ),
          ),
        ),
      );
      expect(find.text(tr(Msg.homeSynthesisQueuedHint)), findsOneWidget);
    },
  );

  testWidgets('refresh removes stale partner rows after paging', (
    tester,
  ) async {
    final peer = GoalPeer();
    addTearDown(peer.dispose);
    await tester.pumpWidget(
      MaterialApp(
        home: GoalDetailPage(
          controller: peer,
          initial: RemoteGoalCard.fromJson(peer.goal),
        ),
      ),
    );
    await tester.pumpAndSettle();
    final more = find.text(tr(Msg.mobileMorePartners));
    await tester.ensureVisible(more);
    await tester.tap(more);
    await tester.pumpAndSettle();
    expect(find.text('Old partner'), findsOneWidget);
    peer.changed = true;
    await tester.tap(find.byTooltip(tr(Msg.mobileRefresh)));
    await tester.pumpAndSettle();
    expect(find.text('Current partner'), findsOneWidget);
    expect(find.text('Old partner'), findsNothing);
    expect(more, findsNothing);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('route map negotiates access and recovers expired pages', (
    tester,
  ) async {
    final peer = GoalPeer();
    addTearDown(peer.dispose);
    await tester.pumpWidget(
      MaterialApp(
        home: GoalDetailPage(
          controller: peer,
          initial: RemoteGoalCard.fromJson(peer.goal),
        ),
      ),
    );
    await tester.pumpAndSettle();
    final entry = find.text(tr(Msg.homeGoalRouteMap));
    expect(entry, findsNothing);
    expect(peer.reads.where((read) => read.$1 == 'goal.map'), isEmpty);
    peer.supportsMap = true;
    peer.notifyListeners();
    await tester.pump();
    await tester.ensureVisible(entry);
    await tester.tap(entry);
    await tester.pumpAndSettle();
    expect(
      find.text(tr(Msg.homeRouteCurrentLayer, {'layer': '33'})),
      findsOneWidget,
    );
    expect(find.text('Latest path'), findsOneWidget);
    final next = find.text(tr(Msg.commonNextPage));
    peer.rejectMapCursor = true;
    await tester.tap(next);
    await tester.pumpAndSettle();
    expect(find.text('Latest path'), findsOneWidget);
    await tester.tap(find.text(tr(Msg.commonRetry)));
    await tester.pumpAndSettle();
    expect(peer.reads.last, ('goal.map', null));
    peer.rejectMapCursor = false;
    await tester.tap(next);
    await tester.pumpAndSettle();
    expect(find.text('Latest path'), findsNothing);
    expect(find.text('Earlier path'), findsNothing);
    await tester.tap(find.text(tr(Msg.homeRouteLayer, {'layer': '32'})));
    await tester.pumpAndSettle();
    expect(find.text('Earlier path'), findsOneWidget);
    await tester.tap(find.text(tr(Msg.commonPreviousPage)));
    await tester.pumpAndSettle();
    expect(find.text('Latest path'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });
}
