part of 'mobile_shell.dart';

final _visibleText = RegExp(
  r'[^\s\p{Default_Ignorable_Code_Point}]',
  unicode: true,
);
String _requestText(Data? task, String original) {
  final name = task?.obj('routine').s('name') ?? '';
  return name.isNotEmpty && original.startsWith('$name：')
      ? original.substring(name.length + 1)
      : original;
}

class _Event {
  _Event(this.id, this.at, this.content, this.order);
  final String id, at;
  final Widget content;
  final int order;
}

(List<Widget>, bool) _streamItems(
  BuildContext context,
  MobileWorkspace w,
  String group,
  String goal,
  ValueChanged<Data> mention,
) {
  final home = group.isEmpty;
  final data = home ? w.overview : w.task(goal);
  final events = <_Event>[];
  void add(String id, String at, Widget content) =>
      events.add(_Event(id, at, content, events.length));
  final live = w.card(goal);
  final messages = [
    ...data.rows('messages'),
    if (home) ...w.localMessages.values,
    if (!home && goal.isEmpty)
      ...w.asks.where(
        (m) => m['fromGroup'] == group && m.s('fromGoal').isEmpty,
      ),
  ];
  final reports = data.rows('reports');
  final work = data.rows('assignments');
  final letters = data.rows('letters');
  final task = w.topic(goal);
  final mail = task?.obj('mail') ?? const <String, dynamic>{};
  if (home) {
    for (final m in messages) {
      final id = m.s('requestId'), at = m.s('createdAt');
      if (_visibleText.hasMatch(m.s('input')) ||
          m.strings('files').isNotEmpty) {
        add('in:$id', at, _mine(m.s('input'), at, files: m.strings('files')));
      }
      if (m.s('kind') == 'dispatched' || m.s('kind') == 'created') {
        final destinations = m.strings('goalIds');
        add(
          'out:$id',
          at,
          _Bubble(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (m.s('reply').isNotEmpty)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 8),
                    child: MessageBody(m.s('reply'), scrollTables: true),
                  ),
                for (final goalId
                    in destinations.isEmpty ? [m.s('goalId')] : destinations)
                  _Receipt(w, m, goalId),
                const SizedBox(height: 9),
                _foot(
                  context,
                  at,
                  child: m.s('goalId').isEmpty
                      ? null
                      : StatusMark(goalPhase(w.card(m.s('goalId')))),
                ),
              ],
            ),
          ),
        );
      } else if (!m.yes('answered') &&
          ['ask', 'choose'].contains(m.s('kind'))) {
        add('out:$id', at, _Bubble(child: _ChatQuestion(w, m)));
      } else if (m.s('reply').isNotEmpty) {
        final reply = m.s('reply');
        final fullText = m['kind'] == 'reply' && _longReply(reply);
        add(
          'out:$id',
          at,
          _Bubble(
            face: 'joi-ready',
            child: _content(
              context,
              reply,
              at,
              action: fullText
                  ? TextButton(
                      onPressed: () => openPage(
                        context,
                        w,
                        (_) => CanvasFrame(
                          child: ResultReaderPage.reply(
                            controller: w.remote,
                            body: reply,
                          ),
                        ),
                      ),
                      child: Text(tr(Msg.deskReadFullText)),
                    )
                  : null,
            ),
          ),
        );
      }
    }
    for (final c in w.state.goals.where((c) => w.topic(c.goalId) == null)) {
      if (c.awaitingUser || c.questions.any((q) => q.active)) {
        add(
          'unassigned:${c.goalId}',
          c.updatedAt ?? 'z',
          _Bubble(child: _questions(context, w, c, work)),
        );
      }
    }
  } else {
    final at = task?.s('createdAt') ?? '';
    final input = _requestText(task, data.s('original'));
    final routine = task?.obj('routine').s('name') ?? '';
    if (mail.isNotEmpty && input.isNotEmpty) {
      add(
        'from:$goal',
        at,
        _Bubble(
          right: true,
          outlined: true,
          child: _sourceCard(context, w, mail, input, at),
        ),
      );
    } else if (task?['routine'] != null && data.isNotEmpty) {
      final label = [
        tr(Msg.deskScheduledTask),
        if (routine.isNotEmpty) routine,
      ].join(' · ');
      final visible = _visibleText.hasMatch(input);
      add(
        'in:$goal',
        at,
        _mine(
          visible ? input : label,
          at,
          quote: visible ? label : '',
          files: data.strings('files'),
        ),
      );
    } else if ((_visibleText.hasMatch(input) ||
            data.strings('files').isNotEmpty) &&
        !goal.startsWith('mail-source:')) {
      add('in:$goal', at, _mine(input, at, files: data.strings('files')));
    }
    for (final m in messages.where(
      (m) => !m.yes('answered') && ['ask', 'choose'].contains(m['kind']),
    )) {
      add(
        'ask:${m['requestId']}',
        m.s('createdAt'),
        _Bubble(right: true, child: _ChatQuestion(w, m)),
      );
    }
    for (final turn in data.rows('continuations')) {
      if (!_visibleText.hasMatch(turn.s('text')) &&
          turn.strings('files').isEmpty) {
        continue;
      }
      add(
        'turn:${turn['id']}',
        turn.s('at'),
        _reply(w, goal, turn, turn.s('at')),
      );
    }
    for (final answer in data.rows('answers')) {
      final prompt = answer.s('prompt'), text = answer.s('text');
      if (!_visibleText.hasMatch(prompt) && !_visibleText.hasMatch(text)) {
        continue;
      }
      Widget joiTurn(Msg label, String value) => _Bubble(
        right: true,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(tr(label), style: context.sub),
            SelectionArea(child: Text(value)),
            _foot(context, answer.s('at')),
          ],
        ),
      );
      add(
        'answer:${answer['id']}',
        answer.s('at'),
        Column(
          children: [
            if (_visibleText.hasMatch(prompt))
              joiTurn(Msg.deskAnswered, prompt),
            if (_visibleText.hasMatch(text))
              if (answer.yes('automatic'))
                joiTurn(Msg.deskAutoAnswered, text)
              else
                _reply(w, goal, answer, answer.s('at')),
          ],
        ),
      );
    }
    for (final m in letters) {
      add(
        'mail:${m['id']}',
        m.s('at'),
        _Bubble(right: true, outlined: true, child: _miniMail(context, w, m)),
      );
    }
    final supplements = data.rows('supplements');
    final byWork = {for (final j in work) j.s('workId'): j};
    final threads = <String, List<Data>>{};
    for (final item in supplements) {
      if (!_visibleText.hasMatch(item.s('text')) &&
          item.strings('files').isEmpty) {
        continue;
      }
      final target = item.obj('target');
      final id = target.s('workId');
      if (_folded(item, byWork[id])) {
        (threads[id] ??= []).add(item);
      } else {
        add(
          'note:${item['interjectionId']}',
          item.s('acceptedAt'),
          _reply(
            w,
            goal,
            item,
            item.s('acceptedAt'),
            quote: target.isEmpty ? '' : w.member(target.s('partnerId')),
          ),
        );
      }
    }
    final batches = <String, List<Data>>{};
    for (final job in work) {
      if (!_started(job)) continue;
      final dependent = job.strings('dependencies').isNotEmpty;
      if (!dependent && job.s('name').isNotEmpty) {
        (batches[job.s('createdAt')] ??= []).add(job);
      } else if (dependent && job.s('startedAt').isNotEmpty) {
        (batches[job.s('startedAt')] ??= []).add(job);
      }
    }
    for (final MapEntry(key: at, value: batch) in batches.entries) {
      add(
        'batch:$at',
        at,
        _Bubble(
          right: true,
          outlined: true,
          child: _dispatch(context, w, goal, batch),
        ),
      );
    }
    for (final job in work.where(_started)) {
      add(
        'job:${job['workId']}',
        job.s('startedAt', job.s('createdAt')),
        _partnerCard(
          context,
          w,
          goal,
          job,
          mention,
          threads[job.s('workId')] ?? const [],
        ),
      );
    }
    if (live != null) {
      final wait = goalWaitHint(live);
      if (live.awaitingUser || live.questions.any((q) => q.active)) {
        final waiting = work
            .where((j) => j.obj('pendingQuestion').isNotEmpty)
            .lastOrNull;
        add(
          'answer:$goal:waiting',
          'z',
          _Bubble(
            right: waiting == null,
            face: waiting == null
                ? 'joi'
                : w.partner(waiting.s('partnerId'))?.s('portrait') ?? 'lime',
            child: _questions(context, w, live, work),
          ),
        );
      } else if (live.status == 'FAILED' || live.failureCode != null) {
        add(
          'failure:$goal',
          'z',
          _errorBubble(
            context,
            true,
            live.summary ?? tr(Msg.mobileShellICouldNotFinishThisRound),
            live.failureCode ?? '',
            () => _goalDetails(context, w, goal),
            saved: live.completedWork,
            inspect: true,
          ),
        );
      } else if (live.inProgress &&
          !goal.startsWith('mail-source:') &&
          (wait != null ||
              !work.any(
                (job) =>
                    _started(job) &&
                    const ['RUNNING', 'WAITING'].contains(job['status']),
              ))) {
        add(
          'wait:$goal',
          'z',
          _preparing(
            context,
            true,
            wait: wait,
            finishing:
                work.isNotEmpty &&
                work.every(_started) &&
                live.stage == 'FINALIZING',
          ),
        );
      }
    }
  }
  for (final report in reports) {
    final id = report.s('goalId');
    if (home &&
        (w.topic(id)?.yes('archived') == true ||
            w.group(w.topic(id)?.s('workbenchId') ?? '')?.yes('archived') ==
                true)) {
      continue;
    }
    add(
      'report:${report['resultId']}',
      report.s('completedAt'),
      _report(context, w, report, home),
    );
  }
  events.sort(
    (a, b) => a.at == b.at ? a.order.compareTo(b.order) : a.at.compareTo(b.at),
  );
  final window = w.windows[home ? 'overview' : 'task:$goal'] ?? 100;
  final visible = events.skip(math.max(0, events.length - window));
  final stream = <Widget>[];
  String date = '';
  for (final item in visible) {
    final key = item.at.split('T').first;
    if (key != date && DateTime.tryParse(item.at) != null) {
      date = key;
      stream.add(
        Center(
          child: Text(
            timeOf(item.at, date: true),
            style: context.sub.copyWith(fontSize: 11.5),
          ),
        ),
      );
    }
    stream.add(KeyedSubtree(key: ValueKey(item.id), child: item.content));
  }
  return (stream, events.length > window);
}

bool _started(Data work) =>
    !const ['PLANNED', 'READY'].contains(work['status']) &&
    (work.s('partnerId').isNotEmpty || work.s('agentId').isNotEmpty);

bool _folded(Data item, Data? job) {
  final target = item.obj('target');
  final at = DateTime.tryParse(item.s('receivedAt'));
  return at != null &&
      DateTime.now().difference(at).inSeconds >= 5 &&
      target.s('workId').isNotEmpty &&
      job != null &&
      _started(job) &&
      (target['runId'] == null || job['runId'] == target['runId']);
}

class _Bubble extends StatelessWidget {
  const _Bubble({
    required this.child,
    this.right = false,
    this.face = 'joi',
    this.outlined = false,
    this.moving = false,
    this.name = '',
    this.role = '',
  });
  final Widget child;
  final bool right, outlined, moving;
  final String face, name, role;
  @override
  Widget build(BuildContext context) {
    final icon = Portrait(face, size: name.isEmpty ? 29 : 32, moving: moving);
    return Semantics(
      container: true,
      label: name.isEmpty ? 'Joi' : name,
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (!right) ...[icon, const SizedBox(width: 9)],
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (name.isNotEmpty)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(2, 1, 0, 6),
                    child: Wrap(
                      spacing: 8,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        Text(
                          name,
                          style: context.heading.copyWith(fontSize: 14.5),
                        ),
                        if (role.isNotEmpty) Text(role, style: context.sub),
                      ],
                    ),
                  ),
                Container(
                  padding: const EdgeInsets.fromLTRB(14, 12, 14, 10),
                  decoration: BoxDecoration(
                    color: outlined ? context.paper : context.fill,
                    border: outlined ? Border.all(color: context.line) : null,
                    boxShadow: outlined && !right && !context.dark
                        ? const [
                            BoxShadow(
                              color: Color(0x100e372d),
                              blurRadius: 12,
                              offset: Offset(0, 3),
                            ),
                          ]
                        : null,
                    borderRadius: BorderRadius.only(
                      topLeft: Radius.circular(right ? 18 : 6),
                      topRight: Radius.circular(right ? 6 : 18),
                      bottomLeft: const Radius.circular(18),
                      bottomRight: const Radius.circular(18),
                    ),
                  ),
                  child: child,
                ),
              ],
            ),
          ),
          if (right) ...[const SizedBox(width: 9), icon],
        ],
      ),
    );
  }
}

Widget _foot(BuildContext context, String at, {Widget? child}) => Row(
  mainAxisAlignment: MainAxisAlignment.spaceBetween,
  children: [
    if (child != null) Flexible(child: child) else const Spacer(),
    const SizedBox(width: 4),
    Text(timeOf(at), style: context.sub.copyWith(fontSize: 11)),
  ],
);
bool _longReply(String text) {
  final trimmed = text.trim();
  return trimmed.runes.skip(60).isNotEmpty ||
      trimmed.split(RegExp(r'\r\n?|\n')).length > 2;
}

Widget _content(
  BuildContext context,
  String text,
  String at, {
  Widget? action,
}) => Column(
  crossAxisAlignment: CrossAxisAlignment.start,
  children: [
    MessageBody(text, scrollTables: true),
    const SizedBox(height: 7),
    _foot(context, at, child: action),
  ],
);
Widget _reply(
  MobileWorkspace w,
  String goal,
  Data item,
  String at, {
  String quote = '',
}) {
  return Column(
    crossAxisAlignment: CrossAxisAlignment.end,
    children: [
      _mine(item.s('text'), at, files: item.strings('files'), quote: quote),
      for (final entry in item.rows('requirements'))
        _Requirement(w, goal, entry, inline: true),
    ],
  );
}

Widget _mine(
  String text,
  String at, {
  List<String> files = const [],
  String quote = '',
}) => Builder(
  builder: (context) {
    return Semantics(
      container: true,
      label: tr(Msg.deskMyName),
      child: Align(
        alignment: Alignment.centerRight,
        child: Container(
          constraints: BoxConstraints(
            maxWidth: math.min(580, MediaQuery.sizeOf(context).width * .82),
          ),
          decoration: BoxDecoration(
            color: context.ink,
            borderRadius: const BorderRadius.only(
              topLeft: Radius.circular(20),
              topRight: Radius.circular(20),
              bottomLeft: Radius.circular(20),
              bottomRight: Radius.circular(6),
            ),
          ),
          padding: const EdgeInsets.fromLTRB(15, 11, 14, 11),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (quote.isNotEmpty)
                Text(
                  quote,
                  style: context.sub.copyWith(
                    color: context.paper.withValues(alpha: .78),
                  ),
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                ),
              Wrap(
                spacing: 13,
                runSpacing: 5,
                crossAxisAlignment: WrapCrossAlignment.end,
                alignment: WrapAlignment.end,
                children: [
                  if (_visibleText.hasMatch(text))
                    SelectionArea(
                      child: Text(
                        text,
                        style: TextStyle(
                          color: context.paper,
                          fontSize: 15,
                          height: 1.53,
                        ),
                      ),
                    ),
                  if (at.isNotEmpty)
                    Text(
                      timeOf(at),
                      style: TextStyle(
                        fontSize: 11,
                        height: 1.7,
                        color: context.paper.withValues(alpha: .80),
                      ),
                    ),
                ],
              ),
              for (final file in files)
                Text(file, style: context.sub.copyWith(color: context.paper)),
            ],
          ),
        ),
      ),
    );
  },
);
Widget _preparing(
  BuildContext context,
  bool right, {
  bool finishing = false,
  String? wait,
}) => _Bubble(
  right: right,
  moving: true,
  face: 'joi',
  child: Row(
    children: [
      Expanded(
        child: Text(
          wait ??
              (finishing
                  ? tr(Msg.mobileShellIMPreparingTheReport)
                  : tr(Msg.deskJoiPreparing)),
        ),
      ),
      const SizedBox(width: 10),
      Motion(Icon(Icons.more_horiz, color: context.action), active: true),
    ],
  ),
);
Widget _errorBubble(
  BuildContext context,
  bool right,
  String text,
  String code,
  VoidCallback action, {
  int saved = 0,
  bool inspect = false,
}) => _Bubble(
  right: right,
  face: 'joi-rest',
  child: Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Row(
        children: [
          Icon(Icons.info_outline, color: context.amber, size: 17),
          const SizedBox(width: 7),
          Expanded(
            child: Text(
              tr(Msg.deskTurnIncomplete),
              style: context.sub.copyWith(color: context.amber),
            ),
          ),
        ],
      ),
      const SizedBox(height: 7),
      Text(text, maxLines: 4, overflow: TextOverflow.ellipsis),
      if (saved > 0)
        Text(tr(Msg.deskTurnWorkSaved, {'count': saved}), style: context.sub),
      Wrap(
        spacing: 8,
        children: [
          ChipButton(
            inspect
                ? tr(Msg.mobileShellViewTask)
                : tr(Msg.mobileShellReviewDraft),
            action,
            primary: true,
          ),
          if (code.isNotEmpty)
            TextButton(
              onPressed: () => showDialog<void>(
                context: context,
                builder: (context) => AlertDialog(
                  title: Text(tr(Msg.mobileShellDiagnosticCode)),
                  content: SelectableText(code),
                  actions: [
                    TextButton(
                      onPressed: () => Navigator.pop(context),
                      child: Text(tr(Msg.lettersClose)),
                    ),
                  ],
                ),
              ),
              child: Text(tr(Msg.deskUsageMore)),
            ),
        ],
      ),
    ],
  ),
);

class _Receipt extends StatelessWidget {
  const _Receipt(this.w, this.message, this.id);
  final MobileWorkspace w;
  final Data message;
  final String id;
  @override
  Widget build(BuildContext context) {
    final dest = w.topic(id)?.s('workbenchId') ?? message.s('workbenchId');
    final ids =
        w.topic(id)?.strings('partnerIds') ??
        w.group(dest)?.strings('partnerIds') ??
        [];
    return InkWell(
      onTap: dest.isEmpty
          ? null
          : () => _openGroup(context, w, dest, task: id.isEmpty ? null : id),
      child: Container(
        decoration: BoxDecoration(
          color: context.paper,
          borderRadius: BorderRadius.circular(13),
          border: Border.all(color: context.line),
        ),
        padding: const EdgeInsets.all(10),
        child: Row(
          children: [
            RoomAvatar(w, dest, size: 39),
            const SizedBox(width: 11),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    w.owner(dest),
                    style: context.heading.copyWith(fontSize: 15),
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                  ),
                  Text(
                    id.isEmpty ? _members(w, ids) : w.title(id),
                    style: context.sub,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                  ),
                  if (id.isNotEmpty && ids.isNotEmpty)
                    Text(
                      _members(w, ids),
                      style: context.sub,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                ],
              ),
            ),
            Icon(Icons.chevron_right, color: context.quiet, size: 19),
          ],
        ),
      ),
    );
  }
}

Widget _report(BuildContext context, MobileWorkspace w, Data r, bool home) {
  final id = r.s('goalId'), group = w.topic(id)?.s('workbenchId') ?? '';
  final heading = w.title(id), summary = r.s('summary');
  final breakdown = r.obj('breakdown');
  final bars = breakdown.rows('rows');
  final total = bars.fold<int>(0, (sum, row) => sum + row.number('value'));
  final chart = bars.length >= 2 && bars.length <= 5 && total > 0;
  void read() => _openReport(context, w, r);
  return _Bubble(
    face: 'joi-ready',
    right: !home,
    outlined: true,
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (home)
          InkWell(
            onTap: () => _openTask(context, w, id),
            child: ConstrainedBox(
              constraints: const BoxConstraints(minHeight: 44),
              child: Row(
                children: [
                  RoomAvatar(w, group, size: 30),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      w.owner(group),
                      style: context.heading.copyWith(fontSize: 14),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                  Icon(Icons.north_east, size: 17, color: context.quiet),
                ],
              ),
            ),
          )
        else
          Text(
            'Joi · ${tr(Msg.deskReportTitle, {'version': r.number('version', 1)})}',
            style: context.sub.copyWith(color: context.action),
          ),
        const SizedBox(height: 6),
        InkWell(
          onTap: read,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                chart && breakdown.s('title').isNotEmpty
                    ? breakdown.s('title')
                    : heading,
                style: context.heading.copyWith(fontSize: 16),
                maxLines: 3,
                overflow: TextOverflow.ellipsis,
              ),
              if (chart) ...[
                const SizedBox(height: 8),
                for (final (index, row) in bars.indexed)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 4),
                    child: Row(
                      children: [
                        SizedBox(
                          width: 70,
                          child: Text(
                            row.s('label'),
                            style: const TextStyle(fontSize: 13),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                        Expanded(
                          child: LinearProgressIndicator(
                            value: row.number('value') / total,
                            semanticsLabel: row.s('label'),
                            semanticsValue: row.number('value').toString(),
                            color: index == 0
                                ? context.action
                                : context.action.withValues(alpha: .33),
                            backgroundColor: context.fill,
                            minHeight: 7,
                            borderRadius: BorderRadius.circular(8),
                          ),
                        ),
                        const SizedBox(width: 10),
                        ConstrainedBox(
                          constraints: const BoxConstraints(maxWidth: 65),
                          child: Text(
                            row.number('value').toString(),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontSize: 13,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
              ] else if (summary.isNotEmpty && summary != heading)
                Padding(
                  padding: const EdgeInsets.only(top: 6),
                  child: Text(
                    _preview(summary),
                    maxLines: 5,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
            ],
          ),
        ),
        if (r.yes('hasFiles'))
          _Entry(
            tr(Msg.deskReportFiles),
            () => _artifacts(context, w, id),
            icon: Icons.folder_outlined,
          ),
        if (home) ...[const SizedBox(height: 10), const Divider()],
        Row(
          children: [
            Expanded(
              child: Text(
                [
                  if (chart) '${breakdown.s('metric')} $total',
                  timeOf(r.s('completedAt')),
                ].join('   '),
                style: context.sub,
              ),
            ),
            if (home)
              TextButton(
                onPressed: read,
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(tr(Msg.deskReport)),
                    const Icon(Icons.chevron_right, size: 16),
                  ],
                ),
              )
            else
              ChipButton(tr(Msg.deskReport), read, primary: true),
          ],
        ),
      ],
    ),
  );
}

String _preview(String text) => text
    .replaceAllMapped(RegExp(r'!?\[([^\]]*)\]\([^)]+\)'), (m) => m[1]!)
    .replaceAll(
      RegExp(r'\*\*|__|\x60|^#+\s*|^\s*\|?[-: |]+\|$', multiLine: true),
      '',
    )
    .replaceAll(RegExp(r'\s+'), ' ')
    .trim();

Widget _dispatch(
  BuildContext context,
  MobileWorkspace w,
  String goal,
  List<Data> batch,
) {
  final info = batch
      .map(
        (a) => '${a.s('name', w.member(a.s('partnerId')))} · ${a.s('title')}',
      )
      .join('\n');
  return Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Row(
        children: [
          Icon(Icons.account_tree_outlined, color: context.action, size: 15),
          const SizedBox(width: 6),
          Expanded(
            child: Text(
              'Joi · ${tr(Msg.mobileShellAssignments)}',
              style: context.sub.copyWith(
                color: context.action,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
        ],
      ),
      const SizedBox(height: 7),
      Text(info, maxLines: 4, overflow: TextOverflow.ellipsis),
      _foot(
        context,
        batch.first.strings('dependencies').isEmpty
            ? batch.first.s('createdAt')
            : batch.first.s('startedAt'),
        child: TextButton(
          onPressed: () => _goalPanel(context, w, goal, batch: batch),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(tr(Msg.mobileShellViewPlan)),
              const Icon(Icons.chevron_right, size: 17),
            ],
          ),
        ),
      ),
    ],
  );
}

Widget _partnerCard(
  BuildContext context,
  MobileWorkspace w,
  String goal,
  Data work,
  ValueChanged<Data> mention,
  List<Data> replies,
) {
  final id = work.s('partnerId'), person = w.partner(id);
  final label = work.s('name', w.member(id)),
      status = work.s('status'),
      text = work.s('result');
  final lines = work.strings('latest').reversed.take(2).toList().reversed;
  final canMention =
      person != null &&
      w
              .group(w.topic(goal)?.s('workbenchId') ?? '')
              ?.strings('partnerIds')
              .contains(id) ==
          true;
  final ready = work.s('workResultId').isNotEmpty;
  return _Bubble(
    name: label,
    role: _role(person),
    face: person?.s('portrait') ?? 'lime',
    moving: status == 'RUNNING',
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        InkWell(
          onTap: () => _partner(context, w, goal, work),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      work.s('title'),
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: context.heading.copyWith(fontSize: 15),
                    ),
                  ),
                  const SizedBox(width: 5),
                  ConstrainedBox(
                    constraints: BoxConstraints(
                      maxWidth: context.narrow ? 75 : 114,
                    ),
                    child: StatusMark(status),
                  ),
                  Icon(Icons.chevron_right, size: 17, color: context.quiet),
                ],
              ),
              if (text.isNotEmpty ||
                  lines.isNotEmpty ||
                  work.s('tool').isNotEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: 7, bottom: 4),
                  child: Text(
                    text.isNotEmpty
                        ? _preview(text)
                        : lines.isEmpty
                        ? work.s('tool')
                        : lines.map(_preview).join('\n'),
                    maxLines: 4,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 14,
                      height: 1.6,
                      color: context.quiet,
                    ),
                  ),
                ),
            ],
          ),
        ),
        if (replies.isNotEmpty)
          ExpansionTile(
            tilePadding: EdgeInsets.zero,
            childrenPadding: EdgeInsets.zero,
            dense: true,
            title: Text(tr(Msg.mobileShellReceivedNotes), style: context.sub),
            children: [
              for (final item in replies)
                _reply(w, goal, item, item.s('acceptedAt')),
            ],
          ),
        _foot(
          context,
          work.s('updatedAt'),
          child: Wrap(
            spacing: 7,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              if (ready)
                ChipButton(
                  tr(Msg.deskViewResult),
                  () => _partner(context, w, goal, work, conclusion: true),
                  primary: true,
                ),
              if (canMention) ChipButton('@$label', () => mention(work)),
            ],
          ),
        ),
      ],
    ),
  );
}

Widget _questions(
  BuildContext context,
  MobileWorkspace w,
  RemoteGoalCard goal,
  List<Data> jobs,
) {
  final controller = w.remote;
  final active = goal.questions.where((q) => q.active);
  return Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      if (active.isEmpty) ...[
        Text(
          goal.prompt ?? goal.title,
          style: context.heading.copyWith(fontSize: 15),
        ),
        GoalActions(
          controller: controller,
          goal: goal,
          onChanged: () => w.reload(),
        ),
      ] else
        for (final q in active)
          UserQuestionCard(
            key: ValueKey(q.identity),
            question: q,
            supported:
                w.online &&
                controller is QuestionRemoteController &&
                (controller as QuestionRemoteController).supportsQuestions,
            onAnswer: (input) async {
              await (controller as QuestionRemoteController).answerQuestion(
                'GOAL',
                goal.goalId,
                q.questionId,
                input,
              );
              if (w.live) await w.reload();
            },
          ),
    ],
  );
}

class _ChatQuestion extends StatefulWidget {
  const _ChatQuestion(this.w, this.message, {super.key});
  final MobileWorkspace w;
  final Data message;
  @override
  State<_ChatQuestion> createState() => _ChatQuestionState();
}

class _ChatQuestionState extends State<_ChatQuestion> {
  final input = TextEditingController();
  String selected = '';
  String? target;
  bool busy = false;
  @override
  void dispose() {
    input.dispose();
    super.dispose();
  }

  Future<void> answer({bool only = false}) async {
    final m = widget.message;
    final text = [
      selected,
      input.text.trim(),
    ].where((s) => s.isNotEmpty).join('\n');
    final id = target ?? m.s('workbenchId');
    if (!only && id.isEmpty) {
      final group = await _chooseOwner(context, widget.w, exclude: 'joi');
      if (!mounted || group == null) return;
      setState(() => target = group);
      return;
    }
    setState(() => busy = true);
    final ok = await _tryAction(
      context,
      () => widget.w.create({
        'intent': 'ANSWER',
        'text': text.isNotEmpty
            ? text
            : only
            ? tr(Msg.mobileShellChatOnly)
            : widget.w.owner(id),
        'questionId': m.s('requestId'),
        'version': m.number('version', 1),
        if (id.isNotEmpty && !only) 'workbenchId': id,
        if (only) 'onlyChat': true,
        if (m['fromGroup'] != null) 'fromGroup': m['fromGroup'],
        if (m['fromGoal'] != null) 'fromGoal': m['fromGoal'],
      }),
    );
    if (mounted) setState(() => busy = ok);
  }

  @override
  Widget build(BuildContext context) {
    final m = widget.message;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          m.s('reply', tr(Msg.mobileShellWhichGroupShouldHandleThis)),
          style: context.heading.copyWith(fontSize: 15),
        ),
        for (final option in m.strings('options'))
          Align(
            alignment: Alignment.centerLeft,
            child: ChipButton(
              option,
              () => setState(() => selected = option),
              active: selected == option,
            ),
          ),
        if (m['kind'] == 'ask')
          TextField(
            controller: input,
            maxLines: 3,
            minLines: 1,
            onChanged: (_) => setState(() {}),
            decoration: InputDecoration(
              hintText: tr(Msg.deskCompactCustom),
              fillColor: context.paper,
            ),
          ),
        if ((target ?? m.s('workbenchId')).isNotEmpty)
          _Entry(widget.w.owner(target ?? m.s('workbenchId')), () async {
            final group = await _chooseOwner(context, widget.w, exclude: 'joi');
            if (mounted && group != null) setState(() => target = group);
          }, icon: Icons.groups_outlined),
        Wrap(
          spacing: 8,
          children: [
            ChipButton(
              m['workbenchId'] == null && target == null
                  ? tr(Msg.deskChoose)
                  : tr(Msg.lettersConfirm),
              busy ||
                      !widget.w.online ||
                      m['kind'] == 'ask' &&
                          selected.isEmpty &&
                          input.text.trim().isEmpty
                  ? null
                  : () => answer(),
              primary: true,
            ),
            if (m['kind'] == 'choose')
              ChipButton(
                tr(Msg.mobileShellChatOnly),
                busy ? null : () => answer(only: true),
              ),
          ],
        ),
      ],
    );
  }
}
