import 'package:flutter_test/flutter_test.dart';
import 'package:joi_mobile/home_screen.dart';
import 'package:joi_mobile/i18n.dart';

void main() {
  test('retained unverified output has an insufficient label', () {
    expect(
      executionStatusLabel(status: 'FAILED', resultAssessment: 'INSUFFICIENT'),
      tr(Msg.homeInsufficient),
    );
    expect(executionStatusLabel(status: 'FAILED'), statusLabel('FAILED'));
  });

  test(
    'stop supervision and terminal status outrank stale execution phase',
    () {
      expect(
        executionStatusLabel(
          status: 'UNKNOWN',
          supervisionState: 'STOP_UNCONFIRMED',
          executionPhase: 'READ_RUNNING',
        ),
        tr(Msg.homeSupervisionUnconfirmed),
      );
      expect(
        executionStatusLabel(
          status: 'RUNNING',
          supervisionState: 'STOPPING',
          waitReason: 'CAPACITY',
        ),
        tr(Msg.homeSupervisionStopping),
      );
      expect(
        executionStatusLabel(status: 'UNKNOWN', executionPhase: 'READ_RUNNING'),
        statusLabel('UNKNOWN'),
      );
      expect(
        executionStatusLabel(status: 'RUNNING', executionPhase: 'READ_RUNNING'),
        tr(Msg.homeAnalyzing),
      );
    },
  );
}
