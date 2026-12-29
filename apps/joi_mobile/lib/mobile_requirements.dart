part of 'mobile_shell.dart';

void _requirements(BuildContext context, MobileWorkspace w, String goal) {
  panel<void>(
    context,
    w,
    tr(Msg.deskRequirements),
    (ctx) => [
      if (goal.isEmpty)
        EmptyView(tr(Msg.deskNoTaskRequirements))
      else
        _History(w, goal),
    ],
  );
}

class _History extends StatefulWidget {
  _History(this.w, this.goal)
    : card = w.card(goal),
      connected = w.online && w.has('requirements');
  final MobileWorkspace w;
  final String goal;
  final RemoteGoalCard? card;
  final bool connected;
  @override
  State<_History> createState() => _HistoryState();
}

class _HistoryState extends State<_History> {
  late Future<List<Data>>? request = load();

  @override
  void didUpdateWidget(_History oldWidget) {
    super.didUpdateWidget(oldWidget);
    final old = oldWidget.card, current = widget.card;
    if (widget.connected &&
        (!oldWidget.connected ||
            !listEquals(old?.requirementHistory, current?.requirementHistory) ||
            !listEquals(old?.executionHistory, current?.executionHistory))) {
      request = load();
    }
  }

  Future<List<Data>>? load() {
    final w = widget.w, goal = widget.goal;
    if (!w.has('requirements')) return null;
    return w
        .perform('requirements.list', {'goalId': goal}, refreshAfter: false)
        .then((reply) {
          if (reply.s('goalId') != goal || reply['items'] is! List) {
            throw StateError('remote_invalid_response');
          }
          return reply.rows('items');
        });
  }

  void refresh() => setState(() => request = load());

  @override
  Widget build(BuildContext context) {
    final w = widget.w, goal = widget.goal;
    final card = widget.card;
    final original = _requestText(
      w.topic(goal),
      w.task(goal).s('original', card?.prompt ?? ''),
    );
    return FutureBuilder<List<Data>>(
      future: request,
      builder: (ctx, result) {
        final changes = result.data
            ?.where((e) => !w.temporary(goal, e))
            .toList();
        final temporary = result.data
            ?.where((e) => w.temporary(goal, e))
            .toList();
        final legacy = card?.requirementHistory ?? const <String>[];
        final oldTemporary = card?.executionHistory ?? const <String>[];
        final busy = result.connectionState == ConnectionState.waiting;
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Expanded(child: _section(ctx, tr(Msg.deskOverallTask))),
                if (w.has('requirements'))
                  IconButton(
                    tooltip: tr(Msg.homeReload),
                    onPressed: busy ? null : refresh,
                    icon: const Icon(Icons.refresh),
                  ),
              ],
            ),
            SelectionArea(
              child: Text(
                _visibleText.hasMatch(original) ? original : w.title(goal),
              ),
            ),
            _section(ctx, tr(Msg.chatGoalRequirementHistory)),
            if (busy) const LinearProgressIndicator(),
            if (result.hasError)
              _Entry(
                tr(Msg.homeGoalDetailLoadFailed),
                refresh,
                icon: Icons.refresh,
              ),
            if (changes != null)
              for (final entry in changes) _Requirement(w, goal, entry)
            else
              for (final text in legacy) SelectionArea(child: Text(text)),
            if (!busy &&
                !result.hasError &&
                (changes?.isEmpty ?? legacy.isEmpty))
              Text(tr(Msg.deskNoRequirementChanges), style: ctx.sub),
            if (temporary?.isNotEmpty ?? oldTemporary.isNotEmpty) ...[
              _section(ctx, tr(Msg.deskTemporaryRequirements)),
              // J07 displays the most recent 30 temporary entries in chronological order.
              if (temporary != null)
                for (final entry in temporary.skip(
                  math.max(0, temporary.length - 30),
                ))
                  _Requirement(w, goal, entry)
              else
                for (final text in oldTemporary.skip(
                  math.max(0, oldTemporary.length - 30),
                ))
                  SelectionArea(child: Text(text)),
            ],
          ],
        );
      },
    );
  }
}

class _Requirement extends StatelessWidget {
  const _Requirement(this.w, this.goal, this.entry, {this.inline = false});
  final MobileWorkspace w;
  final String goal;
  final Data entry;
  final bool inline;
  @override
  Widget build(BuildContext context) {
    final sequence = entry.number('sequence');
    final label = switch (entry.s('kind')) {
      'ADDITION' => Msg.chatGoalAddition,
      'REVISION' => Msg.chatGoalRevision,
      'LESSON' => Msg.chatGoalLesson,
      _ => Msg.deskRequirements,
    };
    final key = (goal, sequence);
    final moved = w.temporary(goal, entry);
    final saving = w.moving.contains(key);
    return Container(
      constraints: inline
          ? BoxConstraints(
              maxWidth: math.min(580, MediaQuery.sizeOf(context).width * .82),
            )
          : null,
      margin: const EdgeInsets.only(top: 6, bottom: 4),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
      decoration: BoxDecoration(
        border: Border.all(color: context.line),
        borderRadius: BorderRadius.circular(14),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text('${tr(label)} $sequence', style: context.sub),
              ),
              if (moved && inline)
                Flexible(
                  child: Text(
                    tr(Msg.deskTemporaryRequirements),
                    style: context.sub,
                  ),
                )
              else if (!moved &&
                  entry.s('placement') == 'REQUIREMENT' &&
                  w.has('requirements'))
                Flexible(
                  child: TextButton(
                    onPressed: saving
                        ? null
                        : () => w.makeTemporary(goal, sequence),
                    child: Text(
                      tr(saving ? Msg.deskBusy : Msg.deskMakeTemporary),
                    ),
                  ),
                ),
            ],
          ),
          SelectionArea(child: Text(entry.s('text'))),
          if (!moved && w.moveFailed.contains(key))
            Semantics(
              liveRegion: true,
              child: Text(
                tr(Msg.chatHistoryMoveFailed),
                style: TextStyle(color: context.colors.error),
              ),
            ),
        ],
      ),
    );
  }
}
