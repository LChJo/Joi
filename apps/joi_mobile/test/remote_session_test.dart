import 'dart:async';
import 'dart:convert';
import 'package:cryptography/cryptography.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter/material.dart';
import 'package:joi_mobile/app.dart';
import 'package:joi_mobile/connection_diagnostics_view.dart';
import 'widget_test.dart' show FakeRemoteController;
import 'package:joi_mobile/iroh_ffi_transport.dart';
import 'package:joi_mobile/native_remote_controller.dart';
import 'package:joi_mobile/remote_controller.dart';
import 'package:joi_mobile/connection_diagnostics.dart';

const credential = PairingCredential(
  deviceId: 'device',
  hostId: 'host',
  secret: 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc',
  ticket: {
    'endpointId': 'ep',
    'directAddresses': <String>[],
    'relayUrls': <String>[],
    'version': 1,
  },
);

class MemoryCredentials implements RemoteCredentialStore {
  String? written;
  @override
  Future<String?> read() async => credential.toStoredJson();
  @override
  Future<void> write(String value) async {
    written = value;
  }
}

class Peer implements NativeTransport {
  final hellos = <Map<String, dynamic>>[];
  bool failFirstConnect = false;
  bool losePairReady = false;
  bool registered = false;
  bool enforcePairing = false;
  bool losePairHello = false;
  bool silent = false;
  bool silentHandshake = false;
  final bus = StreamController<NativeTransportEvent>.broadcast();
  final commands = <Map<String, dynamic>>[];
  final sequences = <int>[];
  bool modern = true;
  bool mobile = false;
  bool history = true;
  bool goalTurns = true;
  bool conversations = true;
  bool questions = true;
  bool continuationInstructions = false;
  Object? conversationResult;
  bool failSend = false;
  bool failFeed = false;
  String? feedError;
  Object? feedResult;
  bool holdFeed = false;

  /// Set to make every command come back refused, the way the host answers an operation it will
  /// not perform: an error envelope on the same session, never a dropped connection.
  String? refuseWith;
  SecretKey? key;
  int sequence = 0;
  String tail = '';
  @override
  Stream<NativeTransportEvent> get events => bus.stream;
  @override
  Future<void> close() async {}
  @override
  Future<void> connect({
    required String connectionId,
    required Map<String, Object?> ticket,
  }) async {
    sequence = 0;
    if (silent) return;
    if (failFirstConnect) {
      failFirstConnect = false;
      bus.add(const NativeTransportEvent(type: 'disconnected'));
      return;
    }
    bus.add(const NativeTransportEvent(type: 'connected', path: 'direct'));
  }

  @override
  Future<void> send(Object value) async {
    final frame = Map<String, dynamic>.from(value as Map);
    if (frame['kind'] == 'handshake.hello') {
      hellos.add(frame);
      if (silentHandshake) return;
      final clientBody =
          'joi-remote-v1\n${frame['mode']}\nhost\ndevice\n${frame['mode'] == 'pair' ? frame['pairingId'] : ''}\n${frame['clientNonce']}';
      final clientProof = await Hmac.sha256().calculateMac(
        utf8.encode(clientBody),
        secretKey: SecretKey(
          base64Url.decode(base64Url.normalize(credential.secret)),
        ),
      );
      expect(
        frame['proof'],
        base64Url.encode(clientProof.bytes).replaceAll('=', ''),
      );
      if (losePairHello && frame['mode'] == 'pair') {
        losePairHello = false;
        bus.add(const NativeTransportEvent(type: 'disconnected'));
        return;
      }
      if (enforcePairing &&
          ((frame['mode'] == 'resume' && !registered) ||
              (frame['mode'] == 'pair' && registered))) {
        bus.add(const NativeTransportEvent(type: 'disconnected'));
        return;
      }
      if (frame['mode'] == 'pair') registered = true;
      if (losePairReady && frame['mode'] == 'pair') {
        losePairReady = false;
        bus.add(const NativeTransportEvent(type: 'disconnected'));
        return;
      }
      final nonce = base64Url.encode(List.filled(24, 4)).replaceAll('=', '');
      final proofBody =
          'joi-remote-v1\n${frame['mode']}\nhost\ndevice\n${frame['pairingId'] ?? ''}\n${frame['clientNonce']}\n$nonce\nready';
      final proof = await Hmac.sha256().calculateMac(
        utf8.encode(proofBody),
        secretKey: SecretKey(
          base64Url.decode(base64Url.normalize(credential.secret)),
        ),
      );
      key = await RemoteSessionCrypto.deriveKey(
        credential,
        frame['clientNonce'] as String,
        nonce,
      );
      bus.add(
        NativeTransportEvent(
          type: 'frame',
          frame: <String, dynamic>{
            'kind': 'handshake.ready',
            'version': 1,
            'hostNonce': nonce,
            'proof': base64Url.encode(proof.bytes).replaceAll('=', ''),
            if (modern)
              'capabilities': [
                'home.v2',
                if (mobile) ...['mobile.chat.v1', 'mobile.mail.v1'],
                'workbench.create',
                'workbench.choice.v1',
                if (history) 'goal.results.v1',
                if (goalTurns) 'goal.turns.v1',
                if (conversations) 'conversations.v1',
                if (questions) 'questions.v1',
                if (continuationInstructions)
                  'goal.continuation.instructions.v1',
              ],
          },
        ),
      );
      return;
    }
    sequences.add(frame['seq'] as int);
    final command =
        await RemoteSessionCrypto.decrypt(key!, frame, credential.deviceId)
            as Map<String, dynamic>;
    commands.add(command);
    if (command['kind'] == 'feed.get' && holdFeed) return;
    if (command['kind'] == 'message.send' && failSend) {
      failSend = false;
      throw StateError('receipt lost');
    }
    Object result = {'goals': [], 'thinking': [], 'unassignedActions': []};
    if ((command['kind'] as String).startsWith('conversation.') &&
        conversationResult != null) {
      result = conversationResult!;
    }
    if (command['kind'] == 'mobile.overview') {
      result = {
        'encoding': 'json',
        'chunk': '{"groups":[',
        'nextCursor': 'page',
      };
      tail = '{"name":"Editorial"}]}';
    }
    if (command['kind'] == 'feed.get' && feedResult != null) {
      result = feedResult!;
    }
    if (command['kind'] == 'catalog.get') {
      result = {
        'workbenches': [
          {
            'workbenchId': 'b',
            'name': 'Research',
            'bindingPath': '/team/project/repo',
          },
        ],
        'partners': [],
      };
    }
    if (command['kind'] == 'message.send') {
      result = {'inputId': 'goal', 'status': 'PENDING'};
    }
    if (command['kind'] == 'workbench.create') {
      result = {
        'workbenchId': 'workbench-new',
        'name': command['name'],
        'scopeSummary': command['scopeSummary'],
        'updatedAt': '2026-09-30T00:00:00.000Z',
      };
    }
    if (command['kind'] == 'goal.get') {
      final text = jsonEncode({'text': '中文😀' * 10000});
      tail = text.substring(10000);
      result = {
        'encoding': 'json',
        'chunk': text.substring(0, 10000),
        'nextCursor': 'next',
      };
    }
    if (command['kind'] == 'goal.turns') {
      result = {
        'items': [
          {'turnId': 'turn'},
        ],
        'nextCursor': 'more-turns',
      };
    }
    if (command['kind'] == 'goal.results') {
      result = {
        'items': [
          {
            'resultId': 'result-previous',
            'completedAt': '2026-11-02T13:00:00.000Z',
            'status': 'COMPLETED',
          },
        ],
        'nextCursor': 'more-results',
      };
    }
    if (command['kind'] == 'goal.result') {
      final text = jsonEncode({
        'goalId': command['goalId'],
        'resultId': command['resultId'],
        'body': '中文😀' * 10000,
      });
      tail = text.substring(10000);
      result = {
        'encoding': 'json',
        'chunk': text.substring(0, 10000),
        'nextCursor': 'next',
      };
    }
    if (command['kind'] == 'read.next') {
      result = {'encoding': 'json', 'chunk': tail};
    }
    final refusal =
        refuseWith ??
        (command['kind'] == 'feed.get'
            ? feedError ?? (failFeed ? 'failed' : null)
            : null);
    final response = {
      'requestId': command['requestId'],
      'kind': 'response',
      if (refusal != null) 'error': {'code': refusal} else 'result': result,
    };
    final encrypted = await RemoteSessionCrypto.encrypt(
      key!,
      ++sequence,
      response,
      credential.deviceId,
    );
    bus.add(
      NativeTransportEvent(
        type: 'frame',
        frame: Map<String, dynamic>.from(encrypted),
      ),
    );
  }
}

Future<void> settleUntil(bool Function() ready) async {
  for (var attempt = 0; attempt < 100 && !ready(); attempt++) {
    await Future<void>.delayed(const Duration(milliseconds: 5));
  }
  expect(ready(), isTrue);
}

void main() {
  test(
    'negotiates question answers and sends scope, version and defaults through encryption',
    () async {
      final peer = Peer();
      final controller = NativeRemoteController(
        credentials: MemoryCredentials(),
        transport: peer,
      );
      addTearDown(controller.dispose);
      await controller.initialize();
      await settleUntil(
        () => controller.state.connection == RemoteConnectionState.connected,
      );
      expect(controller.supportsQuestions, isTrue);
      await controller.answerQuestion('GOAL', 'goal', 'q1', {
        'version': 2,
        'useDefault': true,
      });
      expect(peer.commands.last, containsPair('kind', 'question.answer'));
      expect(peer.commands.last, containsPair('scopeKind', 'GOAL'));
      expect(peer.commands.last, containsPair('scopeId', 'goal'));
      expect(peer.commands.last['input'], {'version': 2, 'useDefault': true});
      await controller.conversation(
        'answerQuestion',
        parameters: {
          'conversationId': 'chat',
          'questionId': 'q2',
          'input': {'version': 1, 'text': 'Answer'},
        },
      );
      expect(peer.commands.last['kind'], 'conversation.answerQuestion');
      await controller.conversation(
        'resumeQuestion',
        parameters: {'conversationId': 'chat', 'questionId': 'q2'},
      );
      expect(peer.commands.last['kind'], 'conversation.resumeQuestion');
      expect(peer.commands.last.containsKey('input'), isFalse);
      peer.questions = false;
      peer.bus.add(const NativeTransportEvent(type: 'disconnected'));
      await settleUntil(
        () => controller.state.connection != RemoteConnectionState.connected,
      );
      expect(controller.supportsQuestions, isFalse);
    },
  );

  test(
    'old hosts explicitly refuse questions without sending answer commands',
    () async {
      final peer = Peer()..questions = false;
      final controller = NativeRemoteController(
        credentials: MemoryCredentials(),
        transport: peer,
      );
      addTearDown(controller.dispose);
      await controller.initialize();
      await settleUntil(
        () => controller.state.connection == RemoteConnectionState.connected,
      );
      expect(controller.supportsQuestions, isFalse);
      final refusal = throwsA(
        isA<RemoteActionFailure>().having(
          (e) => e.code,
          'code',
          'remote_upgrade_required',
        ),
      );
      await expectLater(
        controller.answerQuestion('GOAL', 'g', 'q', {'version': 1}),
        refusal,
      );
      await expectLater(controller.conversation('answerQuestion'), refusal);
      await expectLater(controller.conversation('resumeQuestion'), refusal);
      expect(
        peer.commands.any(
          (c) =>
              c['kind'] == 'question.answer' ||
              c['kind'] == 'conversation.answerQuestion',
        ),
        isFalse,
      );
    },
  );

  test(
    'normal conversation commands use the encrypted session and reassemble history',
    () async {
      final peer = Peer();
      final controller = NativeRemoteController(
        credentials: MemoryCredentials(),
        transport: peer,
      );
      addTearDown(controller.dispose);
      await controller.initialize();
      await settleUntil(
        () => controller.state.connection == RemoteConnectionState.connected,
      );
      expect(controller.supportsConversations, isTrue);
      final body = jsonEncode({
        'conversationId': 'chat',
        'text': '中文😀' * 10000,
      });
      peer.conversationResult = {
        'encoding': 'json',
        'chunk': body.substring(0, 10000),
        'nextCursor': 'next',
      };
      peer.tail = body.substring(10000);
      final result = await controller.conversation(
        'get',
        parameters: {'conversationId': 'chat'},
      );
      expect(result['text'], '中文😀' * 10000);
      expect(
        peer.commands
            .where((c) => c['kind'] == 'conversation.get')
            .single['conversationId'],
        'chat',
      );
      expect(peer.commands.any((c) => c['kind'] == 'read.next'), isTrue);
      peer.refuseWith = 'conversation_busy';
      await expectLater(
        controller.conversation(
          'archive',
          parameters: {'conversationId': 'chat'},
        ),
        throwsA(
          isA<RemoteActionFailure>().having(
            (e) => e.code,
            'code',
            'conversation_busy',
          ),
        ),
      );
    },
  );

  test(
    'normal conversations refuse an unsupported host without sending a command',
    () async {
      final peer = Peer()..conversations = false;
      final controller = NativeRemoteController(
        credentials: MemoryCredentials(),
        transport: peer,
      );
      addTearDown(controller.dispose);
      await controller.initialize();
      await settleUntil(
        () => controller.state.connection == RemoteConnectionState.connected,
      );
      expect(controller.supportsConversations, isFalse);
      await expectLater(controller.conversation('list'), throwsStateError);
      expect(
        peer.commands.any(
          (c) => (c['kind'] as String).startsWith('conversation.'),
        ),
        isFalse,
      );
    },
  );

  test(
    'history reads preserve result identity and reassemble long snapshots',
    () async {
      final peer = Peer();
      final controller = NativeRemoteController(
        credentials: MemoryCredentials(),
        transport: peer,
      );
      try {
        await controller.initialize();
        await settleUntil(() => controller.state.supportsResultHistory);
        final page = await controller.read(
          'goal.results',
          goalId: 'goal',
          cursor: 'page-before',
        );
        expect((page['items'] as List).single['resultId'], 'result-previous');
        expect(page['nextCursor'], 'more-results');
        final result = await controller.read(
          'goal.result',
          goalId: 'goal',
          resultId: 'result-previous',
        );
        expect(result['body'], '中文😀' * 10000);
        expect(result['goalId'], 'goal');
        expect(result['resultId'], 'result-previous');
        expect(
          peer.commands.firstWhere(
            (command) => command['kind'] == 'goal.result',
          )['resultId'],
          'result-previous',
        );
        expect(
          peer.commands.firstWhere(
            (command) => command['kind'] == 'goal.results',
          )['cursor'],
          'page-before',
        );
        expect(
          peer.commands.any((command) => command['kind'] == 'read.next'),
          isTrue,
        );
        peer.bus.add(const NativeTransportEvent(type: 'disconnected'));
        await settleUntil(
          () =>
              controller.state.connection == RemoteConnectionState.reconnecting,
        );
        expect(controller.state.supportsResultHistory, isTrue);
        peer.history = false;
        await Future<void>.delayed(const Duration(milliseconds: 2100));
        await settleUntil(() => peer.hellos.length == 2);
        await settleUntil(
          () => controller.state.connection == RemoteConnectionState.connected,
        );
        expect(controller.state.supportsResultHistory, isFalse);
      } finally {
        controller.dispose();
        await peer.bus.close();
      }
    },
  );

  test('negotiated goal turn history forwards the goal and cursor', () async {
    final peer = Peer();
    final controller = NativeRemoteController(
      credentials: MemoryCredentials(),
      transport: peer,
    );
    try {
      await controller.initialize();
      await settleUntil(
        () => controller.state.connection == RemoteConnectionState.connected,
      );
      expect(controller.state.supportsGoalTurns, isTrue);
      final page = await controller.read(
        'goal.turns',
        goalId: 'goal',
        cursor: 'previous',
      );
      expect(page['nextCursor'], 'more-turns');
      expect(peer.commands.last, containsPair('goalId', 'goal'));
      expect(peer.commands.last, containsPair('cursor', 'previous'));
    } finally {
      controller.dispose();
      await peer.bus.close();
    }
  });
  test(
    'a host without history capability refuses unsupported reads locally',
    () async {
      final peer = Peer()
        ..history = false
        ..goalTurns = false;
      final controller = NativeRemoteController(
        credentials: MemoryCredentials(),
        transport: peer,
      );
      try {
        await controller.initialize();
        await settleUntil(
          () => controller.state.connection == RemoteConnectionState.connected,
        );
        expect(controller.state.supportsHome, isTrue);
        expect(controller.state.supportsResultHistory, isFalse);
        expect(controller.state.supportsGoalTurns, isFalse);
        for (final kind in ['goal.results', 'goal.result', 'goal.turns']) {
          await expectLater(
            controller.read(
              kind,
              goalId: 'goal',
              resultId: kind == 'goal.result' ? 'result' : null,
            ),
            throwsA(
              isA<StateError>().having(
                (error) => error.message,
                'reason',
                'remote_upgrade_required',
              ),
            ),
          );
        }
        expect(
          peer.commands.where(
            (command) => [
              'goal.results',
              'goal.result',
              'goal.turns',
            ].contains(command['kind']),
          ),
          isEmpty,
        );
      } finally {
        controller.dispose();
        await peer.bus.close();
      }
    },
  );

  testWidgets(
    'the authenticated session stays amber until the first feed arrives',
    (tester) async {
      final controller = FakeRemoteController(
        const RemoteViewState(
          connection: RemoteConnectionState.connected,
          diagnostics: ConnectionDiagnostics(stage: ConnectionStage.feedLoad),
        ),
      );
      try {
        await tester.pumpWidget(JoiMobileApp(controller: controller));
        await tester.pump();
        expect(controller.state.connection, RemoteConnectionState.connected);
        expect(find.byType(ConnectionProgress), findsOneWidget);
        expect(tester.widget<Text>(find.text('i')).style?.color, Colors.amber);
      } finally {
        controller.dispose();
        await tester.pumpWidget(const SizedBox());
        await tester.pump();
      }
    },
  );

  test(
    'M01 negotiates mobile reads and never attempts unavailable operations',
    () async {
      final peer = Peer()..mobile = true;
      final controller = NativeRemoteController(
        credentials: MemoryCredentials(),
        transport: peer,
      );
      try {
        await controller.initialize();
        await settleUntil(
          () => peer.commands.any((c) => c['kind'] == 'feed.get'),
        );
        expect(controller.mobileCapabilities, contains('mobile.mail.v1'));
        final page = await controller.mobile('overview', {'cards': 100});
        expect(page['groups'].single['name'], 'Editorial');
        expect(
          peer.commands.firstWhere(
            (c) => c['kind'] == 'mobile.overview',
          )['cards'],
          100,
        );
        await expectLater(
          controller.mobile('routine.list'),
          throwsA(isA<StateError>()),
        );
        expect(
          peer.commands.any((c) => c['kind'] == 'mobile.routine.list'),
          isFalse,
        );
      } finally {
        controller.dispose();
        await peer.bus.close();
      }
    },
  );

  test('M01 authenticated revocation clears the device and its feed', () async {
    final peer = Peer()..mobile = true;
    final controller = NativeRemoteController(
      credentials: MemoryCredentials(),
      transport: peer,
    );
    try {
      await controller.initialize();
      await settleUntil(
        () => peer.commands.any((c) => c['kind'] == 'catalog.get'),
      );
      final frame = await RemoteSessionCrypto.encrypt(
        peer.key!,
        ++peer.sequence,
        {'kind': 'session.revoked'},
        credential.deviceId,
      );
      peer.bus.add(
        NativeTransportEvent(
          type: 'frame',
          frame: Map<String, dynamic>.from(frame),
        ),
      );
      await settleUntil(
        () => controller.state.connection == RemoteConnectionState.unpaired,
      );
      expect(controller.state.goals, isEmpty);
      expect(controller.mobileCapabilities, isEmpty);
    } finally {
      controller.dispose();
      await peer.bus.close();
    }
  });

  test('modern feeds request bounded previews', () async {
    final peer = Peer();
    final controller = NativeRemoteController(
      credentials: MemoryCredentials(),
      transport: peer,
    );
    try {
      await controller.initialize();
      await settleUntil(
        () => peer.commands.any((c) => c['kind'] == 'feed.get'),
      );
      final command = peer.commands.firstWhere((c) => c['kind'] == 'feed.get');
      expect(command['paged'], isTrue);
      expect(command['preview'], isTrue);
    } finally {
      controller.dispose();
      await peer.bus.close();
    }
  });

  test(
    'feed ignores settled thinking and uses lifecycle as card authority',
    () async {
      final peer = Peer()
        ..feedResult = {
          'goals': [
            {
              'goalId': 'done',
              'title': 'No new changes',
              'status': 'COMPLETED',
              'lifecycle': {
                'version': 1,
                'policyClass': 'FINISHED',
                'detailedState': 'COMPLETED',
                'executionState': 'NONE',
              },
            },
            {'goalId': 'legacy', 'title': 'Active', 'status': 'RUNNING'},
            {'goalId': 'settled', 'title': 'Settled hint', 'status': 'RUNNING'},
          ],
          'thinking': [
            {'goalId': 'done', 'phase': 'progressing', 'stage': 'PLANNING'},
            {'goalId': 'legacy', 'phase': 'progressing', 'stage': 'RUNNING'},
            {'goalId': 'settled', 'phase': 'settled', 'stage': 'PLANNING'},
            {'goalId': 'internal', 'phase': 'queued', 'stage': 'PLANNING'},
          ],
        };
      final controller = NativeRemoteController(
        credentials: MemoryCredentials(),
        transport: peer,
      );
      try {
        await controller.initialize();
        await settleUntil(() => controller.state.goals.length == 3);
        final cards = {
          for (final card in controller.state.goals) card.goalId: card,
        };
        expect(cards['done']?.stage, isNull);
        expect(cards['legacy']?.stage, 'RUNNING');
        expect(cards['settled']?.stage, isNull);
        expect(cards.containsKey('internal'), isFalse);
      } finally {
        controller.dispose();
        await peer.bus.close();
      }
    },
  );

  for (final entry in {
    'remote_cursor_expired': 'feedCursorExpired',
    'remote_read_busy': 'feedBusy',
    'remote_read_too_large': 'feedTooLarge',
    'runtime_worker_closed': 'feedHostUnavailable',
    'remote_command_failed': 'feedHostFailed',
    'secret=private /home/private': 'feedRejected',
  }.entries) {
    test(
      'feed refusals classify ${entry.value} without leaking payloads',
      () async {
        final peer = Peer()..feedError = entry.key;
        final controller = NativeRemoteController(
          credentials: MemoryCredentials(),
          transport: peer,
        );
        try {
          await controller.initialize();
          await settleUntil(
            () => controller.state.diagnostics.lastFailure != null,
          );
          expect(
            controller.state.diagnostics.lastFailure,
            contains(entry.value),
          );
          expect(
            controller.state.diagnostics.summary,
            isNot(contains('private')),
          );
          expect(controller.state.connection, RemoteConnectionState.connected);
          expect(controller.state.diagnostics.stage, ConnectionStage.feedLoad);
        } finally {
          controller.dispose();
          await peer.bus.close();
        }
      },
    );
  }

  test(
    'invalid feed structures fail instead of erasing the last snapshot',
    () async {
      final peer = Peer()
        ..feedResult = {
          'goals': [
            {'goalId': 'cached', 'title': 'Cached goal', 'status': 'COMPLETED'},
          ],
        };
      final controller = NativeRemoteController(
        credentials: MemoryCredentials(),
        transport: peer,
      );
      try {
        await controller.initialize();
        await settleUntil(() => controller.state.goals.isNotEmpty);
        peer.feedResult = {'goals': 'invalid'};
        await expectLater(controller.refresh(), throwsFormatException);
        expect(controller.state.goals.single.title, 'Cached goal');
        expect(
          controller.state.diagnostics.lastFailure,
          contains('feedInvalid'),
        );
        expect(controller.state.diagnostics.stage, ConnectionStage.feedLoad);
      } finally {
        controller.dispose();
        await peer.bus.close();
      }
    },
  );

  test(
    'feed failures back off and manual refresh bypasses the delay',
    () async {
      final peer = Peer()..feedError = 'remote_read_busy';
      final controller = NativeRemoteController(
        credentials: MemoryCredentials(),
        transport: peer,
      );
      int feeds() => peer.commands.where((c) => c['kind'] == 'feed.get').length;
      try {
        await controller.initialize();
        await settleUntil(
          () => controller.state.diagnostics.lastFailure != null,
        );
        expect(feeds(), 1);
        await Future<void>.delayed(const Duration(milliseconds: 2100));
        await settleUntil(() => feeds() == 2);
        await Future<void>.delayed(const Duration(milliseconds: 2100));
        expect(feeds(), 2);
        peer.feedError = null;
        await controller.refresh();
        expect(feeds(), 3);
        expect(controller.state.diagnostics.stage, ConnectionStage.ready);
        controller.setForeground(true);
        await Future<void>.delayed(const Duration(milliseconds: 30));
        expect(feeds(), 3);
        controller.setForeground(false);
        await Future<void>.delayed(const Duration(milliseconds: 2100));
        expect(feeds(), 3);
      } finally {
        controller.dispose();
        await peer.bus.close();
      }
    },
  );

  test(
    'native failures retain stage, unknown errors never reach diagnostics',
    () async {
      final peer = Peer()..silent = true;
      final controller = NativeRemoteController(
        credentials: MemoryCredentials(),
        transport: peer,
      );
      try {
        await controller.initialize();
        peer.bus.add(
          const NativeTransportEvent(type: 'diagnostic', stage: 'endpointDial'),
        );
        peer.bus.add(
          const NativeTransportEvent(type: 'error', code: 'secret=private'),
        );
        await settleUntil(
          () =>
              controller.state.connection == RemoteConnectionState.reconnecting,
        );
        expect(controller.state.diagnostics.summary, contains('endpointDial'));
        expect(
          controller.state.diagnostics.summary,
          contains('unknownFailure'),
        );
        expect(
          controller.state.diagnostics.summary,
          isNot(contains('private')),
        );
        expect(controller.state.notice, contains('unknownFailure'));
      } finally {
        controller.dispose();
        await peer.bus.close();
      }
    },
  );
  testWidgets('silent native connection retains a useful timeout diagnostic', (
    tester,
  ) async {
    final peer = Peer()..silent = true;
    final controller = NativeRemoteController(
      credentials: MemoryCredentials(),
      transport: peer,
    );
    await controller.initialize();
    await tester.pump(const Duration(seconds: 15));
    expect(
      controller.state.notice ?? '',
      isNot(contains('nativeConnectTimeout')),
    );
    await tester.pump(const Duration(seconds: 30));
    expect(controller.state.notice, contains('nativeConnectTimeout'));
    await tester.pump(const Duration(seconds: 2));
    expect(controller.state.notice, contains('nativeConnectTimeout'));
    controller.dispose();
    await peer.bus.close();
  });

  test(
    'a silent feed times out with a safe cause and can be retried immediately',
    () async {
      final peer = Peer()..holdFeed = true;
      final controller = NativeRemoteController(
        credentials: MemoryCredentials(),
        transport: peer,
      );
      try {
        await controller.initialize();
        await settleUntil(
          () => peer.commands.any((c) => c['kind'] == 'feed.get'),
        );
        await Future<void>.delayed(const Duration(seconds: 21));
        expect(
          controller.state.diagnostics.lastFailure,
          contains('feedTimeout'),
        );
        expect(controller.state.connection, RemoteConnectionState.connected);
        peer.holdFeed = false;
        await controller.refresh();
        expect(controller.state.diagnostics.stage, ConnectionStage.ready);
        expect(controller.state.localizedNotice, isNull);
      } finally {
        controller.dispose();
        await peer.bus.close();
      }
    },
  );
  testWidgets('late native success gets a separate handshake budget', (
    tester,
  ) async {
    final peer = Peer()
      ..silent = true
      ..silentHandshake = true;
    final controller = NativeRemoteController(
      credentials: MemoryCredentials(),
      transport: peer,
    );
    await controller.initialize();
    await tester.pump(const Duration(seconds: 40));
    peer.bus.add(const NativeTransportEvent(type: 'connected', path: 'relay'));
    await tester.pump();
    await tester.pump(const Duration(seconds: 10));
    expect(controller.state.notice ?? '', isNot(contains('Timeout')));
    await tester.pump(const Duration(seconds: 5));
    expect(controller.state.notice, contains('handshakeTimeout'));
    controller.dispose();
    await peer.bus.close();
  });
  String pairingUri() => Uri(
    scheme: 'joi',
    host: 'pair',
    queryParameters: {
      'v': '1',
      'host': 'host',
      'device': 'device',
      'pairing': 'offer',
      'secret': credential.secret,
      'ticket': base64Url.encode(utf8.encode(jsonEncode(credential.ticket))),
    },
  ).toString();

  test(
    'first network failure retries pairing before attempting resume',
    () async {
      final peer = Peer()
        ..enforcePairing = true
        ..failFirstConnect = true;
      final controller = NativeRemoteController(
        credentials: MemoryCredentials(),
        transport: peer,
      );
      try {
        await controller.connectFromQr(pairingUri());
        await Future<void>.delayed(const Duration(milliseconds: 2200));
        await settleUntil(() => peer.hellos.isNotEmpty);
        expect(peer.hellos.first['mode'], 'pair');
        await settleUntil(
          () => controller.state.connection == RemoteConnectionState.connected,
        );
      } finally {
        controller.dispose();
        await peer.bus.close();
      }
    },
  );

  test(
    'lost pair receipt resumes without reusing the pairing context',
    () async {
      final peer = Peer()
        ..enforcePairing = true
        ..losePairReady = true;
      final store = MemoryCredentials();
      final controller = NativeRemoteController(
        credentials: store,
        transport: peer,
      );
      try {
        await controller.connectFromQr(pairingUri());
        await Future<void>.delayed(const Duration(milliseconds: 2200));
        await settleUntil(() => peer.hellos.length >= 2);
        expect(peer.hellos[1]['mode'], 'resume');
        expect(peer.hellos[1].containsKey('pairingId'), isFalse);
        await settleUntil(
          () => controller.state.connection == RemoteConnectionState.connected,
        );
        expect(store.written, isNotNull);
        expect(jsonDecode(store.written!).containsKey('pairingId'), isFalse);
      } finally {
        controller.dispose();
        await peer.bus.close();
      }
    },
  );
  test(
    'lost pair hello falls back to pairing after resume is rejected',
    () async {
      final peer = Peer()
        ..enforcePairing = true
        ..losePairHello = true;
      final controller = NativeRemoteController(
        credentials: MemoryCredentials(),
        transport: peer,
      );
      try {
        await controller.connectFromQr(pairingUri());
        await Future<void>.delayed(const Duration(milliseconds: 4400));
        await settleUntil(
          () => controller.state.connection == RemoteConnectionState.connected,
        );
        expect(peer.hellos.map((h) => h['mode']), ['pair', 'resume', 'pair']);
      } finally {
        controller.dispose();
        await peer.bus.close();
      }
    },
  );

  testWidgets(
    'unreachable first pairing returns to scanner after two minutes',
    (tester) async {
      final peer = Peer()..silent = true;
      final controller = NativeRemoteController(
        credentials: MemoryCredentials(),
        transport: peer,
      );
      await controller.connectFromQr(pairingUri());
      await tester.pump(const Duration(minutes: 2));
      expect(controller.state.connection, RemoteConnectionState.unpaired);
      expect(controller.state.notice, isNotNull);
      controller.dispose();
      await peer.bus.close();
    },
  );
  test(
    'negotiates sending instructions with a versioned goal continuation',
    () async {
      for (final supported in [false, true]) {
        final peer = Peer()..continuationInstructions = supported;
        final controller = NativeRemoteController(
          credentials: MemoryCredentials(),
          transport: peer,
        );
        try {
          await controller.initialize();
          await settleUntil(() => controller.state.workbenches.isNotEmpty);
          expect(
            controller.state.workbenches.first.bindingPath,
            '/team/project/repo',
          );
          final action = controller.act(
            'goal',
            'clarify',
            text: '  只补本轮漏项  ',
            actionChoice: 'CONTINUE',
            questionId: 'q-2',
            questionVersion: 2,
          );
          final commands = peer.commands.where(
            (command) => command['kind'] == 'message.clarify',
          );
          if (supported) {
            await action;
            expect(commands.single, containsPair('text', '只补本轮漏项'));
            expect(commands.single, containsPair('inputId', 'goal'));
            expect(commands.single, containsPair('actionChoice', 'CONTINUE'));
            expect(commands.single, containsPair('questionId', 'q-2'));
            expect(commands.single, containsPair('questionVersion', 2));
          } else {
            await expectLater(
              action,
              throwsA(
                isA<StateError>().having(
                  (error) => error.message,
                  'message',
                  'remote_upgrade_required',
                ),
              ),
            );
            expect(commands, isEmpty);
          }
        } finally {
          controller.dispose();
          await peer.bus.close();
        }
      }
    },
  );
  test(
    'a refused action carries the host reason instead of looking like it worked',
    () async {
      final peer = Peer();
      final controller = NativeRemoteController(
        credentials: MemoryCredentials(),
        transport: peer,
      );
      try {
        await controller.initialize();
        await settleUntil(() => controller.state.workbenches.isNotEmpty);
        // The host answers a refused operation with an error envelope on the same session. A client
        // that reads only `result` takes that for success: the draft clears, the form collapses,
        // and the card never moves — the same shape for every cause.
        peer.refuseWith = 'joi_clarification_unavailable';
        await expectLater(
          controller.act('goal', 'clarify', actionChoice: 'CONTINUE'),
          throwsA(
            isA<RemoteActionFailure>().having(
              (failure) => failure.code,
              'code',
              'joi_clarification_unavailable',
            ),
          ),
        );
        // A refusal is not a disconnect: the session stays up for the next attempt.
        expect(controller.state.connection, RemoteConnectionState.connected);
      } finally {
        controller.dispose();
        await peer.bus.close();
      }
    },
  );

  test(
    'creates a workbench through the encrypted allowlisted command',
    () async {
      final peer = Peer();
      final controller = NativeRemoteController(
        credentials: MemoryCredentials(),
        transport: peer,
      );
      try {
        await controller.initialize();
        await settleUntil(() => controller.state.supportsWorkbenchCreation);
        final created = await controller.createWorkbench(
          inputId: 'goal',
          questionId: 'q1',
          questionVersion: 2,
          idempotencyKey: 'stable-creation',
          name: '移动端工作台',
          personaSummary: '保持移动端创建的上下文连续。',
          projectLabel: '移动端',
          scopeSummary: '移动端发起的工作。',
        );
        expect(created.id, 'workbench-new');
        expect(controller.state.supportsWorkbenchChoice, isTrue);
        final command = peer.commands.lastWhere(
          (command) => command['kind'] == 'workbench.create',
        );
        expect(command, containsPair('questionId', 'q1'));
        expect(command, containsPair('questionVersion', 2));
        expect(command, containsPair('idempotencyKey', 'stable-creation'));
        expect(command, containsPair('bindInputId', 'goal'));
        expect(
          controller.state.workbenches.map((item) => item.id),
          contains('workbench-new'),
        );
        expect(
          peer.commands.lastWhere(
            (command) => command['kind'] == 'workbench.create',
          ),
          containsPair('projectLabel', '移动端'),
        );
      } finally {
        controller.dispose();
        await peer.bus.close();
      }
    },
  );

  test(
    'encrypted retries keep the original key; successful send is independent of refresh',
    () async {
      final peer = Peer();
      final controller = NativeRemoteController(
        credentials: MemoryCredentials(),
        transport: peer,
      );
      try {
        await controller.initialize();
        await settleUntil(() => controller.state.workbenches.isNotEmpty);
        peer.failSend = true;
        await expectLater(
          controller.sendMessage('hello', workbenchId: 'b'),
          throwsStateError,
        );
        peer.failFeed = true;
        await controller.sendMessage('hello', workbenchId: 'b');
        await settleUntil(() => controller.state.notice != null);
        final sends = peer.commands
            .where((c) => c['kind'] == 'message.send')
            .toList();
        expect(sends, hasLength(2));
        expect(sends[0]['idempotencyKey'], sends[1]['idempotencyKey']);
        expect(sends[1]['workbenchId'], 'b');
        expect(controller.state.sending, isFalse);
        expect(controller.state.connection, RemoteConnectionState.connected);
        await controller.sendMessage('new message');
        expect(
          peer.commands.lastWhere(
            (c) => c['kind'] == 'message.send',
          )['idempotencyKey'],
          isNot(sends[0]['idempotencyKey']),
        );
      } finally {
        controller.dispose();
        await peer.bus.close();
      }
    },
  );

  test(
    'reads complete paged text and serializes concurrent encrypted requests',
    () async {
      final peer = Peer();
      final controller = NativeRemoteController(
        credentials: MemoryCredentials(),
        transport: peer,
      );
      try {
        await controller.initialize();
        await settleUntil(() => controller.state.supportsHome);
        final results = await Future.wait([
          controller.read('goal.get', goalId: 'g'),
          controller.read('catalog.get'),
        ]);
        expect(results.first['text'], '中文😀' * 10000);
        expect(
          peer.sequences,
          List.generate(peer.sequences.length, (index) => index + 1),
        );
        controller.setForeground(false);
        final count = peer.commands.length;
        await controller.refresh();
        expect(peer.commands.length, count);
      } finally {
        controller.dispose();
        await peer.bus.close();
      }
    },
  );

  test(
    'older hosts retain feed and plain sending without unsupported commands',
    () async {
      final peer = Peer()..modern = false;
      final controller = NativeRemoteController(
        credentials: MemoryCredentials(),
        transport: peer,
      );
      try {
        await controller.initialize();
        await settleUntil(
          () => controller.state.connection == RemoteConnectionState.connected,
        );
        await controller.sendMessage('hello');
        expect(controller.state.supportsHome, isFalse);
        final feed = peer.commands.firstWhere((c) => c['kind'] == 'feed.get');
        expect(feed.containsKey('preview'), isFalse);
        expect(feed.containsKey('paged'), isFalse);
        expect(peer.commands.any((c) => c['kind'] == 'catalog.get'), isFalse);
        await expectLater(
          controller.sendMessage('hello', workbenchId: 'b'),
          throwsStateError,
        );
        await expectLater(
          controller.read('goal.get', goalId: 'g'),
          throwsStateError,
        );
      } finally {
        controller.dispose();
        await peer.bus.close();
      }
    },
  );
}
