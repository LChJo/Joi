import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'remote_controller.dart';
import 'i18n.dart';

typedef Data = Map<String, dynamic>;

extension Fields on Data {
  String s(String key, [String fallback = '']) =>
      this[key] is String ? this[key] as String : fallback;
  int number(String key, [int fallback = 0]) =>
      this[key] is int ? this[key] as int : fallback;
  bool yes(String key) => this[key] == true;
  Data obj(String key) => this[key] is Data ? this[key] as Data : const {};
  List<Data> rows(String key) =>
      (this[key] as List?)?.whereType<Data>().toList() ?? [];
  List<String> strings(String key) =>
      (this[key] as List?)?.whereType<String>().toList() ?? [];
}

String freshId() {
  final random = Random.secure();
  return 'mobile-${base64Url.encode(List.generate(18, (_) => random.nextInt(256)))}';
}

const mailFileLimit = 8 * 1024 * 1024;

class Attachment {
  Attachment(this.name, this.mime, this.bytes) : size = bytes!.length;
  Attachment.saved(Data data)
    : name = data.s('filename'),
      size = data.number('size'),
      bytes = null,
      mime = '',
      _id = data.s('attachmentId');
  final String name, mime;
  late final String localId = freshId();
  final int size;
  final Uint8List? bytes;
  String? _id;
  int? _generation;
  String? _purpose;

  static const _channel = MethodChannel('joi/mobile-attachments');
  static Future<List<Attachment>> choose({
    bool paste = false,
    int? remaining,
  }) async {
    final data = await _channel.invokeListMethod<Object?>(
      paste ? 'paste' : 'pick',
      {'remaining': ?remaining},
    );
    return [
      for (final raw in data ?? const [])
        if (raw is Map && raw['bytes'] is Uint8List)
          Attachment(
            raw['name'] as String,
            raw['mime'] as String,
            raw['bytes'] as Uint8List,
          ),
    ];
  }

  Future<String> upload(
    MobileRemoteController remote, {
    required String purpose,
  }) async {
    final content = bytes;
    final gen = remote.mobileGeneration;
    if (content == null ||
        (_generation == gen && _id != null && _purpose == purpose)) {
      return _id!;
    }
    final uploadId = freshId();
    for (int offset = 0; ;) {
      if (gen != remote.mobileGeneration) {
        throw StateError('joi_remote_disconnected');
      }
      // Leave room in the native frame for base64 and the encrypted envelope.
      final end = min(offset + 96 * 1024, content.length);
      final result = await remote.mobile('upload', {
        'uploadId': uploadId,
        'purpose': purpose,
        'filename': name,
        'mimeType': mime,
        'total': content.length,
        'offset': offset,
        'data': base64Encode(Uint8List.sublistView(content, offset, end)),
      });
      if (result['offset'] != end) {
        throw StateError('remote_attachment_invalid');
      }
      if (end == content.length) {
        if (result.s('attachmentId').isEmpty) {
          throw StateError('remote_attachment_invalid');
        }
        _generation = gen;
        _purpose = purpose;
        return _id = result.s('attachmentId');
      }
      offset = end;
    }
  }
}

class MobileDraft {
  String text = '',
      to = '',
      partner = '',
      mailTo = '',
      scene = '',
      workId = '',
      runId = '';
  String? _signature;
  String _key = '';
  String? unconfirmed;
  final files = <Attachment>[];
  int get total => files.fold(0, (sum, f) => sum + f.size);
  void clearAddress() {
    partner = '';
    mailTo = '';
    workId = '';
    runId = '';
  }

  void address(String id, {Data? assignment}) {
    clearAddress();
    partner = id;
    if (assignment?.s('status') == 'RUNNING') {
      workId = assignment!.s('workId');
      runId = assignment.s('runId');
    }
  }

  bool append(List<Attachment> additions, {required bool mail}) {
    if (mail &&
        additions.fold<int>(total, (sum, f) => sum + f.size) > mailFileLimit) {
      return false;
    }
    files.addAll(additions);
    return true;
  }

  String stableId(Data input) {
    // Uploaded file IDs are connection-local. Keep the request ID stable when the same files are re-uploaded.
    final signature = jsonEncode({
      ...input,
      if (files.isNotEmpty)
        'attachmentIds': files.map((f) => f.localId).toList(),
    });
    if (_signature != signature) {
      _key = freshId();
      _signature = signature;
    }
    return _key;
  }

  Future<List<String>> upload(
    MobileRemoteController remote, {
    required bool mail,
  }) async {
    if (mail && total > mailFileLimit) {
      throw const RemoteActionFailure('mail_attachments_too_large');
    }
    final ids = <String>[];
    for (final file in files) {
      ids.add(await file.upload(remote, purpose: mail ? 'mail' : 'chat'));
    }
    return ids;
  }
}

class MobileLetter {
  MobileLetter(this.from, {Data? saved, Data? reply})
    : id = saved?.s('id') ?? freshId(),
      replyTo = saved?.s('replyTo') ?? reply?.s('id') ?? '',
      persisted = saved != null,
      subject =
          saved?.s('subject') ??
          (reply == null
              ? ''
              : '${tr(Msg.mailReply)} · ${reply.s('subject')}') {
    draft.to = saved?.s('to') ?? reply?.s('from') ?? '';
    draft.text = saved?.s('body') ?? '';
    draft.files.addAll(
      (saved?.rows('attachments') ?? <Data>[]).map(Attachment.saved),
    );
  }
  final String from, id, replyTo;
  final bool persisted;
  final MobileDraft draft = MobileDraft();
  String subject;
  bool dirty = false, uncertain = false;
  bool get hasData =>
      draft.to.isNotEmpty ||
      draft.files.isNotEmpty ||
      subject.isNotEmpty ||
      draft.text.isNotEmpty;
  Data get summary => {
    'from': from,
    'owner': from,
    'id': id,
    'draft': true,
    'local': true,
    'subject': subject,
    'preview': draft.text,
    'to': draft.to,
    'attachmentCount': draft.files.length,
  };
}

class MobileWorkspace extends ChangeNotifier {
  MobileWorkspace(this.remote) : identity = remote.mobileIdentity {
    remote.addListener(_sync);
    _sync();
  }
  final MobileRemoteController remote;
  final String identity;
  DateTime? _clockSample;
  final _elapsed = Stopwatch();
  DateTime get hostNow => _clockSample?.add(_elapsed.elapsed) ?? DateTime.now();
  RemoteViewState get state => remote.state;
  bool get online =>
      state.connection == RemoteConnectionState.connected &&
      remote.mobileIdentity == identity;
  bool has(String feature) =>
      remote.mobileCapabilities.contains('mobile.$feature.v1');
  bool _closed = false;
  bool foreground = true;
  bool get live =>
      !_closed &&
      identity == remote.mobileIdentity &&
      state.connection != RemoteConnectionState.unpaired;
  final Map<String, Data> _cache = {};
  final Map<String, Future<void>> _reads = {};
  final Map<String, int> _versions = {};
  final Map<String, Object> errors = {};
  final Map<String, int> windows = {};
  final Map<String, String> chosen = {};
  final Set<String> newTask = {};
  final Map<String, MobileDraft> drafts = {};
  final Set<String> busy = {};
  final Map<String, String> pending = {};
  final Map<String, Object> failures = {};
  final Map<String, (String, Data)> files = {};
  final Map<String, double> offsets = {};
  final Map<String, Data> localMessages = {};
  final Map<String, String> _locks = {};
  final Map<String, MobileLetter> letterDrafts = {};
  // A confirmed move is one-way. Older task and history snapshots can arrive after it.
  final _temporary = <(String, int)>{};
  final moving = <(String, int)>{};
  final moveFailed = <(String, int)>{};
  bool temporary(String goal, Data entry) =>
      entry.s('placement') == 'EXECUTION' ||
      _temporary.contains((goal, entry.number('sequence')));

  Future<void> makeTemporary(String goal, int sequence) async {
    final key = (goal, sequence);
    if (_temporary.contains(key) || !moving.add(key)) return;
    moveFailed.remove(key);
    changed();
    try {
      final receipt = await perform('requirements.move', {
        'goalId': goal,
        'sequence': sequence,
      }, refreshAfter: false);
      if (receipt.s('placement') != 'EXECUTION') {
        throw StateError('remote_invalid_response');
      }
      _temporary.add(key);
      unawaited(reload());
    } catch (_) {
      moveFailed.add(key);
    } finally {
      moving.remove(key);
      changed();
    }
  }

  String selectedGoal = '';
  bool _wasOnline = false;
  List<RemoteGoalCard>? _lastGoals;
  Data get overview => _cache['overview'] ?? const {};
  Data task(String goal) => _cache['task:$goal'] ?? const {};
  List<Data> get groups =>
      overview.rows('groups').where((g) => !g.yes('archived')).toList();
  List<Data> get partners => overview.rows('partners');
  Data? group(String id) =>
      overview.rows('groups').where((g) => g['workbenchId'] == id).firstOrNull;
  Data? partner(String id) =>
      partners.where((p) => p['partnerId'] == id).firstOrNull;
  Data? topic(String id) =>
      overview.rows('goals').where((g) => g['goalId'] == id).firstOrNull;
  RemoteGoalCard? card(String id) => [
    ...state.goals,
    ...state.archivedGoals,
  ].where((g) => g.goalId == id).firstOrNull;
  String owner(String id) => id == 'joi'
      ? 'Joi'
      : id == 'external'
      ? tr(Msg.lettersSource)
      : group(id)?.s('name') ?? tr(Msg.mailUnknown);
  String member(String id) =>
      partner(id)?.s('displayName') ?? tr(Msg.deskAgentTab);
  List<Data> topics(String id, {bool archived = false}) {
    final list = overview
        .rows('goals')
        .where((g) => g.s('workbenchId') == id && g.yes('archived') == archived)
        .toList()
        .reversed
        .toList();
    list.sort((a, b) => b.s('createdAt').compareTo(a.s('createdAt')));
    return list;
  }

  String baseTitle(Data g) {
    final title = g.s('title').trim();
    if (title.isNotEmpty) return title;
    final routine = g.obj('routine').s('name');
    if (g['routine'] != null) {
      return routine.isEmpty ? tr(Msg.deskScheduledTask) : routine;
    }
    return tr(Msg.deskNewTask);
  }

  // Tabs and schedule targets share numbers in creation order, regardless of their display order.
  final _titles = <String, String>{};
  (Data, String)? _titleSource;
  String titleOf(Data g) {
    final source = (overview, uiLocale.code);
    if (_titleSource != source) {
      final goals = overview.rows('goals')
        ..sort((a, b) {
          final time = a.s('createdAt').compareTo(b.s('createdAt'));
          return time != 0 ? time : a.s('goalId').compareTo(b.s('goalId'));
        });
      final counts = <(String, String), int>{};
      _titles.clear();
      for (final goal in goals) {
        final title = baseTitle(goal);
        final key = (goal.s('workbenchId'), title);
        final n = counts.update(key, (n) => n + 1, ifAbsent: () => 1);
        _titles[goal.s('goalId')] = n == 1
            ? title
            : '$title · ${formatUiNumber(n)}';
      }
      _titleSource = source;
    }
    return _titles[g.s('goalId')] ?? baseTitle(g);
  }

  String title(String id) {
    final g = topic(id);
    return g == null ? card(id)?.title ?? tr(Msg.deskNewTask) : titleOf(g);
  }

  String signal([String? id]) {
    final signals = overview.obj('signals');
    if (id != null) return signals.s(id);
    return [
          'pending',
          'running',
          'done',
        ].where(signals.containsValue).firstOrNull ??
        '';
  }

  List<Data> get asks => overview
      .rows(overview.containsKey('questions') ? 'questions' : 'messages')
      .where(
        (item) =>
            !item.yes('answered') &&
            const ['ask', 'choose'].contains(item['kind']),
      )
      .toList();
  List<RemoteGoalCard> get needs => state.goals
      .where((goal) => goal.questions.any((q) => q.active) || goal.awaitingUser)
      .toList();
  int get pendingCount =>
      asks.length +
      needs.fold(
        0,
        (n, g) => n + max(1, g.questions.where((q) => q.active).length),
      );
  String current(String id) {
    final list = topics(id);
    final selected = chosen[id];
    return list.any((g) => g['goalId'] == selected)
        ? selected!
        : list.firstOrNull?.s('goalId') ?? '';
  }

  MobileDraft draft(String key) => drafts.putIfAbsent(key, MobileDraft.new);
  void changed() {
    if (live) notifyListeners();
  }

  void _sync() {
    if (!live) return;
    final connected = online;
    final reload =
        connected && (!_wasOnline || !identical(_lastGoals, state.goals));
    _wasOnline = connected;
    _lastGoals = state.goals;
    changed();
    if (reload && foreground) unawaited(refresh());
  }

  void setForeground(bool active) {
    foreground = active;
    remote.setForeground(active);
    if (active) unawaited(refresh());
  }

  Future<void> refresh({bool force = false}) async {
    if (!online || !foreground || !live || !has('chat')) return;
    await Future.wait([
      load('overview', force: force),
      if (selectedGoal.isNotEmpty) loadTask(selectedGoal, force: force),
    ]);
  }

  Future<void> reload() async {
    if (!online) return;
    await Future.wait([
      remote.refresh().catchError((_) {}),
      refresh(force: true),
    ]);
  }

  Future<void> loadTask(String id, {bool force = false}) =>
      load('task:$id', force: force);
  Future<void> earlier(String key) {
    windows[key] = (windows[key] ?? 100) + 100;
    return load(key, force: true);
  }

  Future<void> load(String key, {bool force = false}) {
    if (!online || !live || !foreground) return Future.value();
    final prior = _reads[key];
    if (!force && prior != null) return prior;
    final call = (_versions[key] ?? 0) + 1;
    _versions[key] = call;
    final generation = remote.mobileGeneration;
    final taskKey = key.startsWith('task:');
    final request = remote
        .mobile(taskKey ? 'task' : 'overview', {
          if (taskKey) 'goalId': key.substring(5),
          'cards': windows[key] ?? 100,
          if (!force && _cache[key]?['revision'] != null)
            'revision': _cache[key]!['revision'],
        })
        .then<void>((data) {
          if (!live ||
              _versions[key] != call ||
              generation != remote.mobileGeneration) {
            return;
          }
          final sample = data['hostTimeMs'];
          if (!taskKey && sample is int) {
            _clockSample = DateTime.fromMillisecondsSinceEpoch(
              sample,
              isUtc: true,
            );
            _elapsed
              ..reset()
              ..start();
          }
          final priorError = errors.remove(key);
          if (data.yes('unchanged') && priorError == null) return;
          if (!data.yes('unchanged')) _cache[key] = data;
          if (!taskKey) {
            for (final msg in data.rows('messages')) {
              localMessages.remove(msg['requestId']);
            }
            if (!data.yes('unchanged')) {
              _cache.removeWhere(
                (key, _) =>
                    key.startsWith('task:') && topic(key.substring(5)) == null,
              );
            }
          }
          changed();
        })
        .catchError((Object error) {
          if (!live ||
              _versions[key] != call ||
              generation != remote.mobileGeneration) {
            return;
          }
          errors[key] = error;
          changed();
        })
        .whenComplete(() {
          if (_versions[key] == call) _reads.remove(key);
        });
    _reads[key] = request;
    return request;
  }

  Future<Data> perform(
    String op,
    Data input, {
    bool refreshAfter = true,
  }) async {
    if (!online || !live) throw StateError('joi_remote_not_ready');
    final result = await remote.mobile(op, input);
    if (!live) throw StateError('joi_remote_disconnected');
    if (refreshAfter) await reload();
    return result;
  }

  Future<Data> mail(Data command, {bool refreshAfter = true}) =>
      perform('mail.write', {'command': command}, refreshAfter: refreshAfter);
  Future<Data> manage(Data change) => perform('manage', {'change': change});

  Future<Data?> _checkMail(String owner, String id) async {
    try {
      final found = await remote.mobile('mail.get', {'owner': owner, 'id': id});
      final letter = found.obj('letter');
      if (letter['from'] != owner || letter['id'] != id) {
        throw StateError('remote_delivery_not_confirmed');
      }
      return {
        'id': id,
        if (found['originGoalId'] != null) 'goalId': found['originGoalId'],
      };
    } on RemoteActionFailure catch (e) {
      if (e.code != 'mail_unavailable') rethrow;
      return null;
    }
  }

  Future<Data> send(
    String key, {
    String groupId = '',
    String goalId = '',
  }) async {
    final draft = this.draft(key);
    final text = draft.text.trim();
    if (text.isEmpty || !online || busy.contains(key) || !live) return {};
    final mention = draft.partner, to = draft.mailTo;
    final isMail = to.isNotEmpty;
    final target = card(goalId);
    pending[key] = text;
    busy.add(key);
    failures.remove(key);
    changed();
    try {
      if (goalId.isNotEmpty && target == null) {
        throw const RemoteActionFailure('remote_goal_unavailable');
      }
      final letter = {
        'action': 'send',
        'from': groupId,
        'to': to,
        'body': text,
        'subject': String.fromCharCodes(text.split('\n').first.runes.take(32)),
        'origin': {if (goalId.isNotEmpty) 'goalId': goalId},
      };
      final mailId = isMail ? draft.stableId(letter) : null;
      final check = mailId != null && draft.unconfirmed == mailId
          ? await _checkMail(groupId, mailId)
          : null;
      final attachments = check != null
          ? <String>[]
          : await draft.upload(remote, mail: isMail);
      final files = <String, dynamic>{
        if (attachments.isNotEmpty) 'attachmentIds': attachments,
      };
      final body = mention.isEmpty ? text : '@${member(mention)} $text';
      if (!live) throw StateError('joi_remote_disconnected');
      late final Data receipt;
      if (check != null) {
        receipt = check;
        draft.unconfirmed = null;
      } else if (mailId != null) {
        draft.unconfirmed = mailId;
        try {
          receipt = await mail({
            ...letter,
            ...files,
            'id': mailId,
          }, refreshAfter: false);
          draft.unconfirmed = null;
        } on RemoteActionFailure catch (e) {
          if (e.code != 'remote_command_failed') draft.unconfirmed = null;
          rethrow;
        }
      } else if (target != null) {
        final supplement =
            target.canInterject == true ||
            target.inProgress && !goalId.startsWith('mail-source:');
        final mode = target.paused
            ? 'paused'
            : supplement
            ? 'interject'
            : 'retry';
        if (target.awaitingUser && !supplement) {
          throw const RemoteActionFailure('question_pending');
        }
        final input = {
          'goalId': goalId,
          'text': body,
          'mode': mode,
          if (mention.isNotEmpty)
            'target': {
              'partnerId': mention,
              if (draft.workId.isNotEmpty) 'workId': draft.workId,
              if (draft.runId.isNotEmpty) 'runId': draft.runId,
            },
          ...files,
        };
        receipt = await perform('continue', {
          ...input,
          'idempotencyKey': draft.stableId(input),
        }, refreshAfter: false);
      } else {
        final room = groupId.isEmpty ? draft.to : groupId;
        final command = {
          'intent': room.isEmpty ? 'AUTO' : 'TASK',
          'text': text,
          if (room.isNotEmpty) 'workbenchId': room,
          if (groupId.isNotEmpty) 'fromGroup': groupId,
          if (mention.isNotEmpty) 'partnerIds': [mention],
          if (draft.scene.isNotEmpty) 'scene': draft.scene,
          ...files,
        };
        final req = draft.stableId(command);
        receipt = await perform('send', {
          'command': {...command, 'requestId': req},
        }, refreshAfter: false);
        if (groupId.isEmpty) {
          localMessages[req] = {
            'createdAt': DateTime.now().toUtc().toIso8601String(),
            'requestId': req,
            'input': text,
            ...receipt,
          };
        }
      }
      if (live) {
        if (identical(drafts[key], draft) && draft.text.trim() == text) {
          drafts.remove(key);
        }
        pending.remove(key);
        changed();
        await reload();
      }
      return receipt;
    } catch (e) {
      if (live) failures[key] = e;
      return {};
    } finally {
      pending.remove(key);
      busy.remove(key);
      changed();
    }
  }

  Future<Data> create(Data command) async {
    final signature = jsonEncode(command);
    final id = _locks.putIfAbsent(signature, freshId);
    final result = await perform('send', {
      'command': {...command, 'requestId': id},
    });
    _locks.remove(signature);
    return result;
  }

  @override
  void dispose() {
    _closed = true;
    remote.removeListener(_sync);
    _cache.clear();
    drafts.clear();
    letterDrafts.clear();
    files.clear();
    super.dispose();
  }
}
