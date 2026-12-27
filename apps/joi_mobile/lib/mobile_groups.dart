part of 'mobile_shell.dart';

String _count(List<String> ids) => tr(Msg.deskGroupCount, {'n': ids.length});
String _members(MobileWorkspace w, List<String> ids) =>
    ids.map(w.member).join(uiLocale.code == 'zh-CN' ? '、' : ', ');
String _role(Data? p) => switch (p?.s('starter')) {
  'lime' => tr(Msg.startersLimeDuty),
  'tangerine' => tr(Msg.startersTangerineDuty),
  'rose' => tr(Msg.startersRoseDuty),
  'violet' => tr(Msg.startersVioletDuty),
  'blue' => tr(Msg.startersBlueDuty),
  'mint' => tr(Msg.startersMintDuty),
  'note' => tr(Msg.startersNoteDuty),
  'action' => tr(Msg.startersActionDuty),
  'route' => tr(Msg.startersRouteDuty),
  'budget' => tr(Msg.startersBudgetDuty),
  'slides' => tr(Msg.startersSlidesDuty),
  'sheet' => tr(Msg.startersSheetDuty),
  'ledger' => tr(Msg.startersLedgerDuty),
  'value' => tr(Msg.startersValueDuty),
  'balance' => tr(Msg.startersBalanceDuty),
  'review' => tr(Msg.startersReviewDuty),
  'test' => tr(Msg.startersTestDuty),
  'source' => tr(Msg.startersSourceDuty),
  _ => '',
};

Future<void> _openGroup(
  BuildContext context,
  MobileWorkspace w,
  String id, {
  String? task,
}) async {
  if (w.group(id) == null) {
    toast(context, tr(Msg.mobileShellRefreshGroupsFirst));
    return;
  }
  final previous = w.selectedGoal;
  if (task != null) {
    w.chosen[id] = task;
    w.newTask.remove(id);
  }
  w.selectedGoal = w.current(id);
  if (w.selectedGoal.isNotEmpty) w.chosen[id] = w.selectedGoal;
  if (w.selectedGoal.isNotEmpty) unawaited(w.loadTask(w.selectedGoal));
  await openPage(context, w, (_) => _GroupPage(w, id));
  if (w.live) {
    w.selectedGoal = previous;
    w.changed();
  }
}

Future<void> _openTask(
  BuildContext context,
  MobileWorkspace w,
  String id,
) async {
  final group = w.topic(id)?.s('workbenchId') ?? '';
  if (group.isNotEmpty && w.group(group) != null) {
    await _openGroup(context, w, group, task: id);
  } else if (w.card(id) != null) {
    await _goalDetails(context, w, id);
  }
}

class _Groups extends StatefulWidget {
  const _Groups(this.w);
  final MobileWorkspace w;
  @override
  State<_Groups> createState() => _GroupsState();
}

class _GroupsState extends State<_Groups> {
  final _searchText = TextEditingController();
  int filter = 0;
  @override
  void dispose() {
    _searchText.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final w = widget.w;
    final query = _searchText.text.trim().toLowerCase();
    final indexed = <String, List<RemoteGoalCard>>{};
    for (final card in w.state.goals) {
      (indexed[card.workbenchId] ??= []).add(card);
    }
    final rows =
        w.groups
            .map((g) {
              final id = g.s('workbenchId');
              final tasks = indexed[id] ?? [];
              final waiting = tasks
                  .where(
                    (t) => t.awaitingUser || t.questions.any((q) => q.active),
                  )
                  .toList();
              final active = tasks.where((t) => t.inProgress).toList();
              final first =
                  waiting.firstOrNull ??
                  active.firstOrNull ??
                  tasks.firstOrNull;
              final updated = [
                g.s('updatedAt'),
                ...tasks.map((t) => t.updatedAt ?? ''),
              ].reduce((a, b) => a.compareTo(b) > 0 ? a : b);
              final summary = first == null
                  ? _members(w, g.strings('partnerIds'))
                  : first.terminal && first.summary?.isNotEmpty == true
                  ? first.summary!
                  : w.title(first.goalId);
              return (
                group: g,
                id: id,
                at: updated,
                active: active.length,
                waiting: waiting.isNotEmpty,
                summary: summary,
              );
            })
            .where(
              (row) =>
                  (filter == 0 ||
                      filter == 1 && row.active > 0 ||
                      filter == 2 && row.waiting) &&
                  [
                    row.group.s('name'),
                    row.group.s('fullName'),
                    _members(w, row.group.strings('partnerIds')),
                  ].any((s) => s.toLowerCase().contains(query)),
            )
            .toList()
          ..sort((a, b) => b.at.compareTo(a.at));
    return Column(
      children: [
        _bar(context, tr(Msg.lettersGroups), [
          TextButton.icon(
            onPressed: () => _createGroup(context, w),
            icon: const Icon(Icons.add, size: 19),
            label: Text(tr(Msg.deskNewGroup)),
            style: TextButton.styleFrom(iconAlignment: IconAlignment.start),
          ),
        ]),
        _search(
          context,
          tr(Msg.mobileShellSearchGroupsOrPartners),
          (_) => setState(() {}),
          key: const Key('group-search'),
          controller: _searchText,
        ),
        if (!context.short)
          Padding(
            padding: const EdgeInsets.fromLTRB(14, 2, 12, 2),
            child: Row(
              children: [
                for (final (i, label) in [
                  tr(Msg.mobileShellAll),
                  tr(Msg.statusInProgress),
                  tr(Msg.mobileShellNeedsMyReply),
                ].indexed)
                  Flexible(
                    fit: FlexFit.loose,
                    child: TextButton(
                      onPressed: () => setState(() => filter = i),
                      child: Container(
                        padding: const EdgeInsets.symmetric(
                          vertical: 7,
                          horizontal: 10,
                        ),
                        decoration: BoxDecoration(
                          borderRadius: BorderRadius.circular(21),
                          color: i == filter
                              ? context.colors.primaryContainer
                              : Colors.transparent,
                        ),
                        child: Text(
                          label,
                          style: TextStyle(
                            fontSize: 13,
                            fontWeight: i == filter
                                ? FontWeight.w700
                                : FontWeight.w500,
                            color: i == filter ? context.action : context.quiet,
                          ),
                        ),
                      ),
                    ),
                  ),
              ],
            ),
          ),
        Expanded(
          child: rows.isEmpty
              ? EmptyView(
                  query.isNotEmpty || filter != 0
                      ? tr(Msg.mobileShellNoMatchingGroups)
                      : tr(Msg.mobileShellNoGroupsYet),
                  hint: query.isNotEmpty || filter != 0
                      ? ''
                      : tr(Msg.mobileShellTellJoiWhatYouWouldLikeToWorkOn),
                  icon: Icons.groups_outlined,
                  action: query.isNotEmpty || filter != 0
                      ? null
                      : ChipButton(
                          tr(Msg.deskNewGroup),
                          () => _createGroup(context, w),
                          primary: true,
                        ),
                )
              : RefreshIndicator(
                  onRefresh: w.reload,
                  child: ListView.separated(
                    physics: const AlwaysScrollableScrollPhysics(),
                    itemCount: rows.length,
                    keyboardDismissBehavior:
                        ScrollViewKeyboardDismissBehavior.onDrag,
                    separatorBuilder: (_, _) =>
                        const Divider(indent: 79, endIndent: 17),
                    itemBuilder: (context, index) {
                      final row = rows[index], id = row.id;
                      final signal = w.signal(id);
                      return InkWell(
                        onTap: () => _openGroup(context, w, id),
                        onLongPress: () => _roomInfo(context, w, id),
                        child: Padding(
                          padding: const EdgeInsets.fromLTRB(17, 12, 10, 12),
                          child: Row(
                            children: [
                              RoomAvatar(
                                w,
                                id,
                                size: 49,
                                moving: row.active > 0,
                              ),
                              const SizedBox(width: 13),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      row.group.s('name'),
                                      style: context.heading,
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                    ),
                                    const SizedBox(height: 5),
                                    Text.rich(
                                      TextSpan(
                                        children: [
                                          if (row.waiting || row.active > 0)
                                            TextSpan(
                                              text:
                                                  '${row.waiting ? tr(Msg.deskWait) : tr(Msg.deskProgress, {'n': row.active})} · ',
                                              style: TextStyle(
                                                color: row.waiting
                                                    ? context.amber
                                                    : context.action,
                                                fontWeight: FontWeight.w500,
                                              ),
                                            ),
                                          TextSpan(
                                            text: row.summary.replaceAll(
                                              '\n',
                                              ' ',
                                            ),
                                          ),
                                        ],
                                      ),
                                      style: context.sub.copyWith(
                                        fontSize: 13.5,
                                      ),
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                    ),
                                  ],
                                ),
                              ),
                              const SizedBox(width: 6),
                              SizedBox(
                                width: 54,
                                child: Stack(
                                  alignment: Alignment.topRight,
                                  children: [
                                    Padding(
                                      padding: const EdgeInsets.only(
                                        top: 3,
                                        right: 7,
                                      ),
                                      child: Text(
                                        timeOf(row.at),
                                        style: context.sub.copyWith(
                                          fontSize: 11,
                                        ),
                                        maxLines: 1,
                                      ),
                                    ),
                                    if (signal.isNotEmpty && w.has('mail'))
                                      Padding(
                                        padding: const EdgeInsets.only(top: 10),
                                        child: IconButton(
                                          tooltip: tr(Msg.mailInbox),
                                          onPressed: () =>
                                              _groupMail(context, w, id),
                                          icon: Icon(
                                            Icons.mail_outline,
                                            size: 17,
                                            color: context.action,
                                          ),
                                        ),
                                      ),
                                    const SizedBox(height: 51),
                                  ],
                                ),
                              ),
                            ],
                          ),
                        ),
                      );
                    },
                  ),
                ),
        ),
      ],
    );
  }
}

Future<List<String>?> _pickMembers(
  BuildContext context,
  MobileWorkspace w,
  List<String> initial,
) {
  final selected = initial.toSet();
  return panel<List<String>>(
    context,
    w,
    tr(Msg.mobileShellChoosePartners),
    (ctx) => [
      StatefulBuilder(
        builder: (c, set) => Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            for (final p in w.partners)
              CheckboxListTile(
                contentPadding: EdgeInsets.zero,
                secondary: Portrait(p.s('portrait')),
                title: Text(p.s('displayName')),
                subtitle: Text(_role(p)),
                value: selected.contains(p['partnerId']),
                onChanged: (v) => set(() {
                  if (v == true) {
                    selected.add(p.s('partnerId'));
                  } else {
                    selected.remove(p['partnerId']);
                  }
                }),
              ),
            FilledButton(
              onPressed: () => Navigator.pop(c, selected.toList()),
              child: Text(tr(Msg.statisticsCompleted)),
            ),
          ],
        ),
      ),
    ],
  );
}

Future<void> _createGroup(BuildContext context, MobileWorkspace w) async {
  final result = await openPage<String>(context, w, (_) => _CreateGroup(w));
  if (context.mounted && result != null) await _openGroup(context, w, result);
}

class _CreateGroup extends StatefulWidget {
  const _CreateGroup(this.w);
  final MobileWorkspace w;
  @override
  State<_CreateGroup> createState() => _CreateGroupState();
}

class _CreateGroupState extends State<_CreateGroup> {
  final input = TextEditingController();
  final form = ScrollController();
  List<String> selected = [];
  String scene = '';
  bool sending = false;
  @override
  void dispose() {
    form.dispose();
    input.dispose();
    super.dispose();
  }

  Future<void> submit() async {
    if (sending || input.text.trim().isEmpty) return;
    setState(() => sending = true);
    try {
      final result = await widget.w.create({
        'intent': 'CREATE',
        'text': input.text.trim(),
        if (selected.isNotEmpty) 'partnerIds': selected,
        if (scene.isNotEmpty) 'scene': scene,
      });
      if (!mounted) return;
      if (result.s('workbenchId').isNotEmpty) {
        Navigator.pop(context, result.s('workbenchId'));
      } else {
        toast(
          context,
          result.s('reply', tr(Msg.mobileShellAddALittleMoreDetail)),
        );
      }
    } catch (e) {
      if (mounted) toast(context, problem(e));
    } finally {
      if (mounted) setState(() => sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final w = widget.w;
    return Scaffold(
      appBar: AppBar(title: Text(tr(Msg.deskNewGroup))),
      body: CanvasFrame(
        child: ListView(
          controller: form,
          padding: const EdgeInsets.all(17),
          keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
          children: [
            Row(
              children: [
                const Portrait('joi', size: 43),
                const SizedBox(width: 12),
                Expanded(
                  child: Text(
                    tr(Msg.mobileShellWhatWillThisGroupWorkOn),
                    style: context.heading,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 16),
            TextField(
              key: const Key('group-description'),
              controller: input,
              maxLines: 5,
              minLines: 3,
              decoration: InputDecoration(
                hintText: tr(
                  Msg.mobileShellForExampleSummarizeEachWeeklyMeetingAndTrack,
                ),
              ),
              onChanged: (_) => setState(() {}),
            ),
            const SizedBox(height: 8),
            TextButton.icon(
              onPressed: () async {
                final members = await _pickMembers(context, w, selected);
                if (mounted && members != null) {
                  setState(() {
                    selected = members;
                    scene = '';
                  });
                }
              },
              icon: const Icon(Icons.group_add_outlined),
              label: Text(
                selected.isEmpty
                    ? tr(Msg.deskChooseMembers)
                    : _members(w, selected),
              ),
            ),
            const SizedBox(height: 10),
            FilledButton(
              onPressed: !sending && input.text.trim().isNotEmpty && w.online
                  ? submit
                  : null,
              child: Text(
                sending ? tr(Msg.mobileShellCreating) : tr(Msg.deskCreate),
              ),
            ),
            const SizedBox(height: 22),
            Text(tr(Msg.mobileShellStartWithAPreset), style: context.heading),
            const SizedBox(height: 4),
            for (final item in w.overview.rows('scenes'))
              _Entry(
                item.s('title'),
                () {
                  setState(() {
                    selected = item.strings('partnerIds');
                    scene = item.s('id');
                    input.text = item.s('example');
                  });
                  if (context.still) {
                    form.jumpTo(0);
                  } else {
                    unawaited(
                      form.animateTo(
                        0,
                        duration: const Duration(milliseconds: 210),
                        curve: Curves.easeOutCubic,
                      ),
                    );
                  }
                },
                leading: SizedBox(
                  width: 55,
                  height: 43,
                  child: Stack(
                    alignment: Alignment.centerLeft,
                    children: [
                      for (final (index, p)
                          in item.strings('partnerIds').take(3).indexed)
                        Positioned(
                          left: index * 14,
                          child: Portrait(
                            w.partner(p)?.s('portrait') ?? 'lime',
                            size: 27,
                          ),
                        ),
                    ],
                  ),
                ),
                hint: item.s('hint'),
                trailing: scene == item['id']
                    ? Icon(Icons.check_circle, color: context.action)
                    : null,
              ),
          ],
        ),
      ),
    );
  }
}

class _GroupPage extends StatefulWidget {
  const _GroupPage(this.w, this.id);
  final MobileWorkspace w;
  final String id;
  @override
  State<_GroupPage> createState() => _GroupPageState();
}

class _GroupPageState extends State<_GroupPage> {
  final keys = <String, GlobalKey>{};
  final scroll = ScrollController();
  String? last;
  @override
  void dispose() {
    scroll.dispose();
    super.dispose();
  }

  void select(String id) {
    final w = widget.w;
    w.chosen[widget.id] = id;
    w.newTask.remove(widget.id);
    w.selectedGoal = id;
    w.changed();
    unawaited(w.loadTask(id));
  }

  @override
  Widget build(BuildContext context) {
    final w = widget.w, id = widget.id;
    final g = w.group(id);
    if (g == null) {
      return Scaffold(
        appBar: AppBar(),
        body: EmptyView(tr(Msg.mobileShellGroupUnavailable)),
      );
    }
    final list = w.topics(id);
    final current = w.current(id);
    if (current != last) {
      last = current;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted) return;
        if (w.selectedGoal != current &&
            ModalRoute.of(context)?.isCurrent == true) {
          w.selectedGoal = current;
          if (current.isNotEmpty) unawaited(w.loadTask(current));
        }
        final ctx = keys[current]?.currentContext;
        if (ctx != null) {
          Scrollable.ensureVisible(
            ctx,
            alignment: .25,
            duration: Duration(milliseconds: context.still ? 0 : 160),
          );
        }
      });
    }
    return Scaffold(
      body: CanvasFrame(
        child: Column(
          children: [
            if (!w.online) _Offline(w),
            Padding(
              padding: const EdgeInsets.fromLTRB(2, 5, 6, 5),
              child: Row(
                children: [
                  const BackButton(),
                  const SizedBox(width: 4),
                  Expanded(
                    child: InkWell(
                      onTap: () => _roomInfo(context, w, id),
                      child: Row(
                        children: [
                          RoomAvatar(w, id, size: 36),
                          const SizedBox(width: 10),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  g.s('name'),
                                  style: context.heading,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                ),
                                Row(
                                  children: [
                                    Flexible(
                                      child: Text(
                                        _count(g.strings('partnerIds')),
                                        style: context.sub,
                                        maxLines: 1,
                                        overflow: TextOverflow.ellipsis,
                                      ),
                                    ),
                                    Icon(
                                      Icons.expand_more,
                                      size: 15,
                                      color: context.quiet,
                                    ),
                                  ],
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                  if (w.has('mail'))
                    IconButton(
                      onPressed: () => _groupMail(context, w, id),
                      tooltip: tr(Msg.mailInbox),
                      icon: DotIcon(Icons.mail_outline, w.signal(id)),
                    ),
                  IconButton(
                    onPressed: () =>
                        _groupTools(context, w, id, current, select),
                    tooltip: tr(Msg.deskGroupTools),
                    icon: const Icon(Icons.grid_view_outlined),
                  ),
                ],
              ),
            ),
            if (list.isNotEmpty && !context.short)
              Row(
                children: [
                  Expanded(
                    child: SingleChildScrollView(
                      controller: scroll,
                      scrollDirection: Axis.horizontal,
                      padding: const EdgeInsets.only(left: 13),
                      child: Row(
                        children: [
                          for (final t in list)
                            InkWell(
                              key: keys.putIfAbsent(
                                t.s('goalId'),
                                GlobalKey.new,
                              ),
                              onTap: () => select(t.s('goalId')),
                              onLongPress: () => _taskTools(context, w, t),
                              child: Container(
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 8,
                                  vertical: 10,
                                ),
                                constraints: const BoxConstraints(
                                  minHeight: 44,
                                  maxWidth: 200,
                                ),
                                decoration: BoxDecoration(
                                  border: Border(
                                    bottom: BorderSide(
                                      color: current == t['goalId']
                                          ? context.action
                                          : Colors.transparent,
                                      width: 2,
                                    ),
                                  ),
                                ),
                                child: Row(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    StatusMark(
                                      goalPhase(w.card(t.s('goalId'))),
                                      dotOnly: true,
                                    ),
                                    const SizedBox(width: 6),
                                    if (t['mail'] != null)
                                      Padding(
                                        padding: const EdgeInsets.only(
                                          right: 5,
                                        ),
                                        child: Icon(
                                          Icons.mail_outline,
                                          size: 15,
                                          color: context.quiet,
                                        ),
                                      ),
                                    Flexible(
                                      child: Text(
                                        w.titleOf(t),
                                        maxLines: 1,
                                        overflow: TextOverflow.ellipsis,
                                        style: TextStyle(
                                          fontSize: 14,
                                          fontWeight: current == t['goalId']
                                              ? FontWeight.w700
                                              : FontWeight.w400,
                                          color: current == t['goalId']
                                              ? context.ink
                                              : context.quiet,
                                        ),
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            ),
                        ],
                      ),
                    ),
                  ),
                  IconButton(
                    onPressed: () => _topics(context, w, id, select),
                    tooltip: tr(Msg.deskGoals),
                    icon: const Icon(Icons.expand_more),
                  ),
                ],
              ),
            const Divider(),
            Expanded(
              child: _Chat(w, group: id, goal: current, onSelect: select),
            ),
          ],
        ),
      ),
    );
  }
}
