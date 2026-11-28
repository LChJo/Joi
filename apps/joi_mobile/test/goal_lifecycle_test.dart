import 'package:flutter_test/flutter_test.dart';
import 'package:joi_mobile/home_screen.dart';
import 'package:joi_mobile/i18n.dart';
import 'package:joi_mobile/remote_controller.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(() async => uiLocale.setPreference('en'));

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
      expect(goalRecoveryHint(goal), contains('Will check again at'));
    },
  );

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
}
