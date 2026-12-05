import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:joi_mobile/home_screen.dart';
import 'package:joi_mobile/i18n.dart';
import 'package:joi_mobile/remote_controller.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(() async => uiLocale.setPreference('en'));

  test(
    'goal lifecycle labels use the desktop state vocabulary and queue suffix',
    () async {
      await uiLocale.setPreference('zh-CN');
      final rows = <(String, String, String, Msg)>[
        ('DISPATCHING', 'ARRANGING', 'EXECUTING', Msg.homePlanning),
        ('WAITING_PARTNERS', 'ARRANGED', 'QUEUED', Msg.homeQueued),
        ('WAITING_PARTNERS', 'RUNNING', 'EXECUTING', Msg.homeExecuting),
        ('ORGANIZING', 'FINALIZING', 'EXECUTING', Msg.homeSummarizing),
        ('ORGANIZING', 'REVIEWING', 'QUEUED', Msg.homeReviewing),
        ('ORGANIZING', 'SETTLING', 'QUEUED', Msg.homeLifecycleSettling),
        (
          'WAITING_PARTNERS',
          'EXTENDING',
          'QUEUED',
          Msg.homeExtendingAfterReview,
        ),
        (
          'WAITING_PARTNERS',
          'INSPECTING_PARTNERS',
          'EXECUTING',
          Msg.homeLifecycleInspecting,
        ),
        (
          'RECOVERING',
          'RECOVERING',
          'EXECUTING',
          Msg.homeJoiProgressRecovering,
        ),
        ('RECOVERING', 'STOPPING', 'STOPPING', Msg.homeSupervisionStopping),
        (
          'RECOVERING',
          'STOP_UNCONFIRMED',
          'STOP_UNCONFIRMED',
          Msg.homeSupervisionUnconfirmed,
        ),
        ('EXPLORING', 'RECONCILING', 'SCHEDULED', Msg.homeLifecycleExploring),
        ('WAITING_USER', 'NEEDS_ATTENTION', 'NONE', Msg.homeJoiProgressUser),
        (
          'WAITING_USER',
          'NEEDS_SUPPLEMENT',
          'NONE',
          Msg.homeLifecycleNeedsSupplement,
        ),
        ('PAUSED', 'USER_PAUSED', 'NONE', Msg.homeLifecycleUserPaused),
        ('PAUSED', 'FAILED', 'NONE', Msg.homeLifecyclePaused),
        ('FINISHED', 'COMPLETED', 'NONE', Msg.statusCompleted),
        ('FINISHED', 'COMPLETED_WITH_GAPS', 'NONE', Msg.homeCompletedWithGaps),
        ('FINISHED', 'FAILED', 'NONE', Msg.homeFailed763284),
        ('FINISHED', 'CANCELED', 'NONE', Msg.statusCanceled),
        (
          'WAITING_PARTNERS',
          'FUTURE_DETAIL',
          'QUEUED',
          Msg.homeJoiProgressPartners,
        ),
        ('DISPATCHING', 'FUTURE_DETAIL', 'SCHEDULED', Msg.homePlanning),
        ('ORGANIZING', 'FUTURE_DETAIL', 'EXECUTING', Msg.homeSummarizing),
      ];
      for (final (policy, detail, execution, message) in rows) {
        final goal = RemoteGoalCard.fromJson({
          'status': 'RUNNING',
          'lifecycle': {
            'version': 1,
            'policyClass': policy,
            'detailedState': detail,
            'executionState': execution,
          },
        });
        final label = tr(message);
        final queued = tr(Msg.homeJoiProgressQueued);
        expect(
          goalStatusLabel(goal),
          execution == 'QUEUED' && label != queued ? '$label · $queued' : label,
          reason: '$policy/$detail/$execution',
        );
        if (execution == 'QUEUED') {
          expect(
            goalRecoveryHint(goal),
            isNull,
            reason: 'Queue label belongs with status',
          );
        }
      }
    },
  );

  test(
    'preserves a scheduled goal inspection through parsing and archiving',
    () {
      final goal = RemoteGoalCard.fromJson({
        'goalId': 'goal',
        'status': 'ARRANGING',
        'title': 'Synthetic',
        'lifecycle': {
          'version': 1,
          'policyClass': 'EXPLORING',
          'detailedState': 'RECONCILING',
          'executionState': 'SCHEDULED',
          'observedAt': '2026-11-27T00:00:00Z',
          'nextCheckAt': '2026-11-27T00:03:00Z',
          'idleSince': '2026-11-27T00:00:00Z',
          'lastBusinessProgressAt': '2026-11-26T23:59:00Z',
          'noProgressCount': 1,
          'noProgressLimit': 3,
        },
      });
      expect(goal.lifecycle?.policyClass, 'EXPLORING');
      expect(
        goal.withArchivedAt('2026-11-27').lifecycle?.executionState,
        'SCHEDULED',
      );
      expect(goalStatusLabel(goal), 'Checking goal state');
      expect(goalRecoveryHint(goal), isNull);
      expect(goal.lifecycle?.idleSince, DateTime.utc(2026, 11, 27));
      expect(
        goal.lifecycle?.lastBusinessProgressAt,
        DateTime.utc(2026, 11, 26, 23, 59),
      );
      final deadline = goalInspectionDeadline(goal)!;
      expect(
        goalInspectionRemaining(
          deadline,
          deadline.subtract(const Duration(seconds: 143)),
        ),
        '02:23',
      );
      expect(
        goalInspectionRemaining(
          deadline,
          deadline.add(const Duration(seconds: 1)),
        ),
        '00:00',
      );
    },
  );

  test('a running main Joi does not show a legacy inspection deadline', () {
    final goal = RemoteGoalCard.fromJson({
      'status': 'RUNNING',
      'lifecycle': {
        'version': 1,
        'policyClass': 'WAITING_PARTNERS',
        'detailedState': 'RUNNING',
        'executionState': 'EXECUTING',
        'ownerTurnId': 'main-turn',
        'nextCheckAt': '2026-11-27T00:03:00Z',
      },
    });
    expect(goalRecoveryHint(goal), isNull);
    expect(goalInspectionDeadline(goal), isNull);
    expect(goal.lifecycle?.ownerTurnId, 'main-turn');
  });

  testWidgets('puts the inspection countdown in the same progress text', (
    tester,
  ) async {
    final goal = RemoteGoalCard.fromJson({
      'goalId': 'idle',
      'title': 'Synthetic',
      'status': 'RUNNING',
      'lifecycle': {
        'version': 1,
        'policyClass': 'WAITING_PARTNERS',
        'detailedState': 'RUNNING',
        'executionState': 'EXECUTING',
        'nextCheckAt': '2026-11-27T00:03:00Z',
      },
    });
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
    expect(
      find.text('${goalProgressLabel(goal)} · 00:00 joi check'),
      findsOneWidget,
    );
    expect(find.textContaining('while idle'), findsNothing);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  test(
    'distinguishes an automatic pause and keeps legacy responses readable',
    () {
      final goal = RemoteGoalCard.fromJson({
        'status': 'FAILED',
        'lifecycle': {
          'version': 1,
          'policyClass': 'PAUSED',
          'detailedState': 'FAILED',
          'executionState': 'NONE',
          'reasonCode': 'goal_no_progress',
        },
      });
      expect(goalStatusLabel(goal), 'Automatic progress paused');
      expect(goalRecoveryHint(goal), contains('Repeated checks'));
      expect(RemoteGoalCard.fromJson({'status': 'RUNNING'}).lifecycle, isNull);
    },
  );

  test('explains unknown effects without promising that continuing will fix them', () {
    final goal = RemoteGoalCard.fromJson({
      'status': 'FAILED',
      'lifecycle': {
        'version': 1,
        'policyClass': 'PAUSED',
        'detailedState': 'FAILED',
        'executionState': 'NONE',
        'reasonCode': 'goal_unknown_effects_unresolved',
      },
    });
    expect(goalRecoveryHint(goal), contains('historical execution outcomes are unknown'));
    expect(goalRecoveryHint(goal), contains('Select Continue to let Joi check the current state'));
  });

  test('lifecycle owns grouping, actions and legacy stage hints', () {
    RemoteGoalCard card(String policy, String state, String status) =>
        RemoteGoalCard.fromJson({
          'goalId': 'goal',
          'status': status,
          'title': 'Check for changes; zero new items',
          'work': {
            'total': 10,
            'completed': 7,
            'failed': 3,
            'failedResolved': 2,
          },
          'lifecycle': {
            'version': 1,
            'policyClass': policy,
            'detailedState': state,
            'executionState': 'NONE',
          },
        }, stage: 'PLANNING');
    final finished = card('FINISHED', 'COMPLETED', 'RUNNING');
    expect(finished.terminal, isTrue);
    expect(finished.inProgress, isFalse);
    expect(finished.canCancel, isFalse);
    expect(finished.stage, isNull);
    expect(goalStatusLabel(finished), tr(Msg.statusCompleted));
    expect(finished.workProgress, 1.0);
    final zero = RemoteGoalCard.fromJson({
      'status': 'COMPLETED',
      'work': {'total': 0, 'completed': 0},
    });
    expect(zero.workProgress, 1.0);
    expect(
      goalProgressLabel(finished),
      contains(tr(Msg.homeValueFailedValueResolved, {'p0': '3', 'p1': '2'})),
    );
    final paused = card('PAUSED', 'FAILED', 'RUNNING');
    expect(paused.paused, isTrue);
    expect(paused.terminal, isFalse);
    expect(paused.inProgress, isFalse);
    expect(paused.canContinue, isTrue);
    expect(paused.canCancel, isFalse);
    expect(paused.withArchivedAt('2026-11-28').failedResolvedWork, 2);
    final user = card('WAITING_USER', 'NEEDS_ATTENTION', 'RUNNING');
    expect(user.awaitingUser, isTrue);
    expect(user.inProgress, isFalse);
    expect(user.stage, isNull);
    final supplement = card('WAITING_USER', 'NEEDS_SUPPLEMENT', 'RUNNING');
    expect(supplement.awaitingUser, isTrue);
    expect(supplement.terminal, isFalse);
    expect(goalStatusLabel(supplement), 'Incomplete (supplement needed)');
    final active = card('DISPATCHING', 'ARRANGING', 'COMPLETED');
    expect(active.inProgress, isTrue);
    expect(active.terminal, isFalse);
    expect(active.canCancel, isTrue);
    final legacy = RemoteGoalCard.fromJson({
      'status': 'COMPLETED',
    }, stage: 'PLANNING');
    expect(legacy.terminal, isTrue);
    expect(legacy.stage, isNull);
  });
}
