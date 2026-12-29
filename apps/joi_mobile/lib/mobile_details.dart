part of 'mobile_shell.dart';

Widget _section(BuildContext context, String label) => Padding(
  padding: const EdgeInsets.fromLTRB(3, 16, 0, 5),
  child: Text(label, style: context.sub.copyWith(fontWeight: FontWeight.w700)),
);

void _more(BuildContext context, MobileWorkspace w, VoidCallback devices) {
  final old = w.remote;
  panel<void>(context, w, tr(Msg.mobileShellMore), (ctx) {
    VoidCallback go(VoidCallback action) => () {
      Navigator.pop(ctx);
      action();
    };
    return [
      _Entry(
        tr(Msg.deskAgentDirectory),
        go(() => _directory(context, w)),
        icon: Icons.people_outline,
      ),
      if (w.has('routine'))
        _Entry(
          tr(Msg.deskScheduledTask),
          go(() => _routines(context, w)),
          icon: Icons.schedule_outlined,
        ),
      _Entry(
        tr(Msg.settingsDeviceConnections),
        go(devices),
        icon: Icons.devices_outlined,
        hint: connectionLabel(w.state.connection),
      ),
      _Entry(
        tr(Msg.mailArchive),
        go(() => _archive(context, w)),
        icon: Icons.inventory_2_outlined,
      ),
      if (old is ConversationRemoteController &&
          (old as ConversationRemoteController).supportsConversations)
        _Entry(
          tr(Msg.chatTitle),
          go(
            () => openPage(
              context,
              w,
              (_) => ConversationScreen(
                controller: old as ConversationRemoteController,
              ),
            ),
          ),
          icon: Icons.forum_outlined,
        ),
      if (w.state.goals.any((g) => w.group(g.workbenchId) == null))
        _Entry(
          tr(Msg.mobileShellUngroupedTasks),
          go(() => _ungrouped(context, w)),
          icon: Icons.notes_outlined,
        ),
      const Divider(),
      _Entry(
        tr(Msg.commonLanguage),
        null,
        icon: Icons.translate_outlined,
        trailing: const UiLanguageButton(),
      ),
      _section(ctx, tr(Msg.deskAppearance)),
      Wrap(
        spacing: 7,
        runSpacing: 5,
        children: [
          for (final (mode, label) in [
            (ThemeMode.system, tr(Msg.deskSystem)),
            (ThemeMode.light, tr(Msg.deskLight)),
            (ThemeMode.dark, tr(Msg.deskDark)),
          ])
            ChipButton(
              label,
              () => uiLocale.setThemeMode(mode),
              active: mode == uiLocale.themeMode,
            ),
        ],
      ),
    ];
  });
}

void _directory(BuildContext context, MobileWorkspace w) {
  var query = '';
  panel<void>(
    context,
    w,
    tr(Msg.deskAgentDirectory),
    (ctx) => [
      StatefulBuilder(
        builder: (c, set) => Column(
          children: [
            _search(
              c,
              tr(Msg.mobileShellFindAPartner),
              (s) => set(() => query = s.trim().toLowerCase()),
            ),
            for (final p in w.partners.where(
              (p) => '${p.s('displayName')} ${_role(p)}'.toLowerCase().contains(
                query,
              ),
            ))
              _Entry(
                p.s('displayName'),
                null,
                hint: _role(p),
                leading: Portrait(p.s('portrait'), size: 36),
              ),
          ],
        ),
      ),
    ],
  );
}

void _ungrouped(BuildContext context, MobileWorkspace w) {
  panel<void>(
    context,
    w,
    tr(Msg.mobileShellUngroupedTasks),
    (ctx) => [
      for (final g in w.state.goals.where(
        (g) => w.group(g.workbenchId) == null,
      ))
        _Entry(
          g.title,
          () => _goalDetails(ctx, w, g.goalId),
          hint: g.summary ?? g.prompt ?? '',
          leading: StatusMark(goalPhase(g), dotOnly: true),
        ),
    ],
  );
}

void _activity(BuildContext context, MobileWorkspace w) {
  panel<void>(context, w, tr(Msg.deskActivity), (ctx) {
    final active = w.state.goals.where(
      (g) => g.inProgress && !w.needs.contains(g),
    );
    final other = w.state.goals.where(
      (g) => !g.inProgress && !w.needs.contains(g),
    );
    Widget row(RemoteGoalCard card) => _Entry(
      w.title(card.goalId),
      () {
        Navigator.pop(ctx);
        _openTask(context, w, card.goalId);
      },
      leading: RoomAvatar(w, card.workbenchId, size: 38),
      hint: w.group(card.workbenchId) == null
          ? card.workbenchName
          : w.owner(card.workbenchId),
      trailing: StatusMark(goalPhase(card), dotOnly: ctx.narrow),
    );
    return [
      if (w.pendingCount > 0)
        _section(ctx, '${tr(Msg.deskWaitForYou)} · ${w.pendingCount}'),
      for (final msg in w.asks)
        _box(ctx, _ChatQuestion(w, msg, key: ValueKey(msg['requestId']))),
      for (final card in w.needs)
        _box(
          ctx,
          Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              row(card),
              _questions(ctx, w, card, w.task(card.goalId).rows('assignments')),
            ],
          ),
        ),
      if (active.isNotEmpty) _section(ctx, tr(Msg.statusInProgress)),
      for (final g in active) row(g),
      if (other.isNotEmpty) _section(ctx, tr(Msg.mobileShellRecentActivity)),
      for (final g in other) row(g),
      if (w.state.goals.isEmpty && w.asks.isEmpty)
        EmptyView(tr(Msg.deskEmptyActivity)),
    ];
  });
}

Widget _box(BuildContext c, Widget child, {bool outline = false}) => Container(
  padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 8),
  margin: const EdgeInsets.symmetric(vertical: 4),
  decoration: BoxDecoration(
    borderRadius: BorderRadius.circular(18),
    color: outline ? c.paper : c.fill,
    border: Border.all(color: c.line),
  ),
  child: child,
);

Future<void> _goalDetails(
  BuildContext context,
  MobileWorkspace w,
  String id,
) async {
  final goal = w.card(id);
  if (goal == null) {
    toast(context, tr(Msg.mobileShellRefreshTasksFirst));
    return;
  }
  await openPage(
    context,
    w,
    (_) => GoalDetailPage(controller: w.remote, initial: goal),
  );
  if (w.online) await w.reload();
}

void _topics(
  BuildContext context,
  MobileWorkspace w,
  String id,
  ValueChanged<String> select,
) {
  panel<void>(context, w, tr(Msg.deskGoals), (ctx) {
    final topics = w.topics(id);
    return [
      if (topics.isEmpty)
        EmptyView(
          tr(Msg.mobileShellNoTasksYet),
          hint: tr(Msg.mobileShellSendARequestToStartYourFirstTask),
        ),
      for (final topic in topics)
        _Entry(
          w.titleOf(topic),
          () {
            Navigator.pop(ctx);
            select(topic.s('goalId'));
          },
          hint: phaseText(goalPhase(w.card(topic.s('goalId')))),
          leading: topic.obj('mail').isEmpty
              ? StatusMark(goalPhase(w.card(topic.s('goalId'))), dotOnly: true)
              : Icon(Icons.mail_outline, color: ctx.action, size: 20),
          trailing: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (w.current(id) == topic.s('goalId'))
                Icon(Icons.done, size: 18, color: ctx.action),
              IconButton(
                tooltip: tr(Msg.mobileShellTaskOptions),
                onPressed: () => _taskTools(ctx, w, topic),
                icon: const Icon(Icons.more_horiz),
              ),
            ],
          ),
        ),
    ];
  });
}

void _groupTools(
  BuildContext context,
  MobileWorkspace w,
  String id,
  String current,
  ValueChanged<String> select,
) {
  panel<void>(context, w, tr(Msg.deskGroupTools), (ctx) {
    VoidCallback go(VoidCallback action) => () {
      Navigator.pop(ctx);
      action();
    };
    return [
      _Entry(
        tr(Msg.deskGoal),
        go(() => _goalPanel(context, w, current)),
        icon: Icons.view_sidebar_outlined,
      ),
      _Entry(
        tr(Msg.deskGoals),
        go(() => _topics(context, w, id, select)),
        icon: Icons.layers_outlined,
      ),
      _Entry(
        tr(Msg.homeWorkspace),
        go(() => _artifacts(context, w, current, group: id)),
        icon: Icons.folder_open_outlined,
      ),
      _Entry(
        tr(Msg.deskInfo),
        go(() => _roomInfo(context, w, id)),
        icon: Icons.people_outline,
      ),
      _Entry(
        tr(Msg.deskRequirements),
        go(() => _requirements(context, w, current)),
        icon: Icons.checklist_outlined,
      ),
      if (w.topic(current) case final t?) ...[
        const Divider(),
        _Entry(
          tr(Msg.mobileShellTaskOptions),
          go(() => _taskTools(context, w, t)),
          icon: Icons.more_horiz,
          hint: w.titleOf(t),
        ),
      ],
    ];
  });
}

void _roomInfo(BuildContext context, MobileWorkspace w, String group) {
  panel<void>(context, w, tr(Msg.deskInfo), (ctx) {
    final g = w.group(group);
    if (g == null) return [EmptyView(tr(Msg.mobileShellGroupUnavailable))];
    final ids = g.strings('partnerIds');
    return [
      _Entry(g.s('fullName', g.s('name')), null, leading: RoomAvatar(w, group)),
      if (g.s('scopeSummary').isNotEmpty)
        SelectionArea(child: Text(g.s('scopeSummary'))),
      for (final file in g.rows('profileAttachments'))
        _Entry(file.s('filename'), null, icon: Icons.description_outlined),
      if (w.has('profile') && !g.yes('archived'))
        _Entry(
          tr(Msg.deskEditGroup),
          () => _editProfile(ctx, w, g),
          icon: Icons.edit_outlined,
        ),
      _section(ctx, _count(ids)),
      for (final id in ids)
        _Entry(
          w.member(id),
          null,
          leading: Portrait(w.partner(id)?.s('portrait') ?? 'lime', size: 34),
          hint: _role(w.partner(id)),
        ),
      if (w.has('manage') && !g.yes('archived')) ...[
        _Entry(tr(Msg.mobileShellManagePartners), () async {
          final updated = await _pickMembers(ctx, w, ids);
          if (!ctx.mounted || updated == null) return;
          await _tryAction(
            ctx,
            () => w.manage({
              'action': 'members',
              'workbenchId': group,
              'partnerIds': updated,
            }),
          );
        }, icon: Icons.person_add_alt_1_outlined),
        const Divider(),
      ],
      ..._management(ctx, w, g),
    ];
  });
}

void _taskTools(BuildContext context, MobileWorkspace w, Data topic) {
  final id = topic.s('goalId');
  panel<void>(context, w, tr(Msg.mobileShellTaskOptions), (ctx) {
    final task = w.topic(id) ?? topic;
    return [
      _Entry(
        w.titleOf(task),
        () => _goalDetails(ctx, w, id),
        icon: Icons.route_outlined,
        hint: tr(Msg.mobileTaskDetails),
      ),
      if (!task.yes('archived') && w.has('routine'))
        _Entry(
          tr(Msg.deskScheduledTask),
          () => _routineEdit(ctx, w, group: task.s('workbenchId'), goal: id),
          icon: Icons.schedule,
        ),
      if (task.obj('mail').isNotEmpty) _MailTaskStrip(w, task.obj('mail')),
      ..._management(ctx, w, task),
    ];
  });
}

List<Widget> _management(BuildContext context, MobileWorkspace w, Data item) {
  if (!w.has('manage')) return [];
  final isTask = item.s('goalId').isNotEmpty, archived = item.yes('archived');
  final title = isTask ? w.baseTitle(item) : item.s('fullName', item.s('name'));
  final scope = {
    'workbenchId': item['workbenchId'],
    if (isTask) 'goalId': item['goalId'],
  };
  Future<void> save(String action, [String? name]) async {
    final success = await _tryAction(
      context,
      () => w.manage({...scope, 'action': action, 'name': ?name}),
    );
    if (success && context.mounted) Navigator.pop(context);
  }

  return [
    if (!archived && (isTask || !w.has('profile')))
      _Entry(tr(Msg.chatRename), () async {
        String value = title;
        final updated = await panel<String>(
          context,
          w,
          tr(Msg.chatRename),
          (c) => [
            TextFormField(
              initialValue: title,
              autofocus: true,
              onChanged: (s) => value = s.trim(),
              onFieldSubmitted: (s) {
                if (s.trim().isNotEmpty) Navigator.pop(c, s.trim());
              },
            ),
            const SizedBox(height: 12),
            FilledButton(
              onPressed: () {
                if (value.isNotEmpty) Navigator.pop(c, value);
              },
              child: Text(tr(Msg.lettersSave)),
            ),
          ],
        );
        if (updated != null && updated != title && context.mounted) {
          await save('rename', updated);
        }
      }, icon: Icons.edit_outlined),
    _Entry(
      archived
          ? tr(Msg.deskRestore)
          : isTask
          ? tr(Msg.mobileShellArchiveTask)
          : tr(Msg.mobileShellArchiveGroup),
      () async {
        if (archived) {
          await save('restore');
          return;
        }
        final ok = await panel<bool>(
          context,
          w,
          tr(Msg.mailArchive),
          (c) => [
            Text(title, style: c.heading),
            const SizedBox(height: 6),
            Text(tr(Msg.mobileShellRestoreFromMoreArchive), style: c.sub),
            const SizedBox(height: 14),
            FilledButton(
              onPressed: () => Navigator.pop(c, true),
              child: Text(tr(Msg.homeConfirmArchive)),
            ),
          ],
        );
        if (ok == true && context.mounted) await save('archive');
      },
      icon: archived ? Icons.unarchive_outlined : Icons.archive_outlined,
    ),
  ];
}

void _archive(BuildContext context, MobileWorkspace w) {
  panel<void>(context, w, tr(Msg.mailArchive), (c) {
    final rooms = w.overview.rows('groups').where((g) => g.yes('archived'));
    final tasks = w.overview
        .rows('goals')
        .where((g) => g.yes('archived') && !g.yes('hostArchived'));
    final legacy = w.state.archivedGoals.where(
      (g) => w.topic(g.goalId) == null,
    );
    return [
      if (rooms.isNotEmpty) _section(c, tr(Msg.lettersGroups)),
      for (final g in rooms)
        _Entry(
          g.s('name'),
          () => _roomInfo(c, w, g.s('workbenchId')),
          leading: RoomAvatar(w, g.s('workbenchId'), size: 36),
        ),
      if (tasks.isNotEmpty || legacy.isNotEmpty) _section(c, tr(Msg.homeTask)),
      for (final g in tasks)
        _Entry(
          w.titleOf(g),
          () => _taskTools(c, w, g),
          hint: w.owner(g.s('workbenchId')),
          icon: Icons.layers_outlined,
        ),
      for (final g in legacy)
        _Entry(
          g.title,
          () => _goalDetails(c, w, g.goalId),
          hint: g.workbenchName,
          icon: Icons.layers_outlined,
        ),
      if (rooms.isEmpty && tasks.isEmpty && legacy.isEmpty)
        EmptyView(tr(Msg.mobileShellNothingArchived)),
    ];
  });
}

void _goalPanel(
  BuildContext context,
  MobileWorkspace w,
  String goal, {
  List<Data>? batch,
}) {
  panel<void>(context, w, tr(Msg.deskCurrentGoal), (c) {
    if (goal.isEmpty) {
      return [
        EmptyView(
          tr(Msg.mobileShellNoTasksYet),
          hint: tr(Msg.mobileShellSendARequestToStartYourFirstTask),
        ),
      ];
    }
    final data = w.task(goal), card = w.card(goal);
    final turns = data.rows('continuations');
    final since = turns.lastOrNull?.s('at') ?? '';
    final jobs = data.rows('assignments');
    final ids = batch?.map((j) => j['workId']).toSet();
    final phases = <int, List<Data>>{};
    for (final work in jobs) {
      if (ids != null
          ? !ids.contains(work['workId'])
          : work.s('createdAt').compareTo(since) < 0) {
        continue;
      }
      (phases[work.number('layer')] ??= []).add(work);
    }
    final keys = phases.keys.toList()..sort();
    final current =
        turns
            .where((turn) => _visibleText.hasMatch(turn.s('text')))
            .lastOrNull
            ?.s('text') ??
        _requestText(w.topic(goal), data.s('original', card?.prompt ?? ''));
    final wait = card == null ? null : goalWaitHint(card);
    return [
      Align(
        alignment: Alignment.centerLeft,
        child: StatusMark(goalPhase(card)),
      ),
      const SizedBox(height: 7),
      Text(w.title(goal), style: c.heading.copyWith(fontSize: 20)),
      if (current.trim().isNotEmpty)
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 6),
          child: Text(
            _preview(current),
            maxLines: 4,
            overflow: TextOverflow.ellipsis,
            style: c.sub.copyWith(fontSize: 14),
          ),
        ),
      if (card != null &&
          (card.awaitingUser || card.questions.any((q) => q.active)))
        _questions(c, w, card, jobs),
      if (wait != null)
        _Entry(wait, null, leading: const Icon(Icons.schedule))
      else if (keys.isEmpty &&
          card?.inProgress == true &&
          !card!.questions.any((q) => q.active) &&
          data.rows('letters').isEmpty)
        _Entry(
          tr(Msg.deskJoiPreparing),
          null,
          leading: const Portrait('joi-ready', moving: true),
        ),
      for (final layer in keys) ...[
        if (layer != keys.first)
          Center(child: Container(width: 1, height: 17, color: c.line)),
        _box(
          c,
          Column(
            children: [
              for (final job in phases[layer]!) ...[
                if (job != phases[layer]!.first) const Divider(),
                _Entry(
                  job.s('name', w.member(job.s('partnerId'))),
                  () => _partner(c, w, goal, job),
                  leading: Portrait(
                    w.partner(job.s('partnerId'))?.s('portrait') ?? 'lime',
                    size: 34,
                  ),
                  hint: job.s('title'),
                  trailing: StatusMark(job.s('status'), dotOnly: c.narrow),
                ),
              ],
            ],
          ),
        ),
      ],
      if (data.rows('letters').isNotEmpty) ...[
        _section(c, tr(Msg.mailInChat)),
        for (final letter in data.rows('letters')) _miniMail(c, w, letter),
      ],
      if (card != null) ...[
        const SizedBox(height: 8),
        _Entry(
          tr(Msg.mobileTaskDetails),
          () => _goalDetails(c, w, goal),
          icon: Icons.route_outlined,
        ),
        if (!card.awaitingUser && card.questions.every((q) => !q.active))
          GoalActions(
            showStop: true,
            controller: w.remote,
            goal: card,
            onChanged: () => w.reload(),
          ),
      ],
    ];
  });
}
