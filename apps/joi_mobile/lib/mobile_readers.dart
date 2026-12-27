part of 'mobile_shell.dart';

Future<void> _openReport(
  BuildContext context,
  MobileWorkspace w,
  Data report,
) async {
  final id = report.s('goalId');
  final card =
      w.card(id) ??
      RemoteGoalCard.fromJson({
        'goalId': id,
        'title': w.title(id),
        'status': 'COMPLETED',
        'resultId': report['resultId'],
        'activeWork': 0,
        'completedWork': 0,
        'totalWork': 0,
      });
  await openPage(context, w, (_) => _ReportPage(w, card, report));
}

class _ReportPage extends StatefulWidget {
  const _ReportPage(this.w, this.card, this.initial);
  final MobileWorkspace w;
  final RemoteGoalCard card;
  final Data initial;
  @override
  State<_ReportPage> createState() => _ReportPageState();
}

class _ReportPageState extends State<_ReportPage> {
  String get id => widget.card.goalId;
  MobileWorkspace get w => widget.w;
  late String selected = widget.initial.s('resultId');
  late List<Data> versions = [widget.initial];
  bool failed = false;
  @override
  void initState() {
    super.initState();
    unawaited(load());
  }

  Future<void> load() async {
    final lookup = <String, Data>{};
    for (final row in [
      ...w.overview.rows('reports'),
      ...w.task(id).rows('reports'),
      widget.initial,
    ]) {
      if (row.s('goalId') == id) lookup[row.s('resultId')] = row;
    }
    if (w.state.supportsResultHistory && w.online) {
      try {
        final list = <Data>[];
        final seen = <String>{};
        String? cursor;
        do {
          final response = await w.remote.read(
            'goal.results',
            goalId: id,
            cursor: cursor,
          );
          if (!mounted || !w.live) return;
          list.addAll(
            response
                .rows('items')
                .where(
                  (row) =>
                      row.s('resultId').isNotEmpty &&
                      seen.add(row.s('resultId')),
                ),
          );
          cursor = response['nextCursor'] as String?;
        } while (cursor != null && list.length < 99);
        final anchor = list.indexWhere(
          (row) => lookup.containsKey(row['resultId']),
        );
        final newest = anchor < 0
            ? list.length
            : lookup[list[anchor]['resultId']]!.number('version', 1) + anchor;
        for (final (i, row) in list.indexed) {
          lookup.putIfAbsent(
            row.s('resultId'),
            () => {...row, 'version': newest - i},
          );
        }
      } catch (_) {
        failed = true;
      }
    }
    if (!mounted) return;
    final sorted = lookup.values.toList()
      ..sort((a, b) => b.number('version').compareTo(a.number('version')));
    setState(() => versions = sorted.take(99).toList());
  }

  @override
  Widget build(BuildContext context) {
    final group = w.topic(id)?.s('workbenchId') ?? widget.card.workbenchId;
    final current =
        versions.where((x) => x['resultId'] == selected).firstOrNull ??
        widget.initial;
    return CanvasFrame(
      child: ResultReaderPage(
        key: ValueKey(selected),
        controller: w.remote,
        goal: widget.card,
        resultId: selected,
        fromHistory: true,
        heading: tr(Msg.deskReportName),
        header: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (versions.length > 1)
              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(
                  children: [
                    for (final row in versions)
                      Padding(
                        padding: const EdgeInsets.only(right: 6),
                        child: ChipButton(
                          'v${row.number('version', 1)}',
                          () => setState(() => selected = row.s('resultId')),
                          active: row['resultId'] == selected,
                        ),
                      ),
                  ],
                ),
              ),
            if (failed)
              TextButton(
                onPressed: () {
                  setState(() => failed = false);
                  unawaited(load());
                },
                child: Text(tr(Msg.mobileShellReloadVersions)),
              ),
            if (w.group(group) != null)
              _Entry(
                w.owner(group),
                () => _openTask(context, w, id),
                leading: RoomAvatar(w, group, size: 32),
                hint: w.title(id),
                trailing: Icon(
                  Icons.north_east_rounded,
                  size: 18,
                  color: context.action,
                ),
              ),
            Text(
              '${tr(Msg.deskReportTitle, {'version': current.number('version', 1)})} · ${timeOf(current.s('completedAt'), date: true)}',
              style: context.sub,
            ),
            const SizedBox(height: 18),
          ],
        ),
      ),
    );
  }
}

void _artifacts(
  BuildContext context,
  MobileWorkspace w,
  String id, {
  String? group,
}) {
  openPage(context, w, (_) => _Files(w, id, group: group));
}

class _Files extends StatefulWidget {
  const _Files(this.w, this.id, {this.group});
  final MobileWorkspace w;
  final String id;
  final String? group;
  @override
  State<_Files> createState() => _FilesState();
}

class _FilesState extends State<_Files> {
  late String id = widget.id;
  MobileWorkspace get w => widget.w;
  Object? error;
  bool loading = false;
  String get tag =>
      '${w.topic(id)?['updatedAt']}|${w.card(id)?.updatedAt}|${w.card(id)?.resultId}';
  @override
  void initState() {
    super.initState();
    unawaited(load());
  }

  Future<void> load({bool force = false}) async {
    final key = id, version = tag;
    if (key.isEmpty || (!force && w.files[key]?.$1 == version)) return;
    setState(() {
      loading = true;
      error = null;
    });
    try {
      final page = await w.remote.read('goal.artifacts', goalId: key);
      if (w.live && mounted && key == id) w.files[key] = (version, page);
    } catch (e) {
      if (mounted && key == id) error = e;
    }
    if (mounted && id == key) setState(() => loading = false);
  }

  @override
  Widget build(BuildContext context) {
    final page = w.files[id]?.$2;
    final rows = page?.rows('items') ?? [];
    return Scaffold(
      appBar: AppBar(
        title: Text(tr(Msg.deskReportFiles)),
        actions: [
          IconButton(
            onPressed: loading || id.isEmpty ? null : () => load(force: true),
            tooltip: tr(Msg.mobileRefresh),
            icon: const Icon(Icons.refresh_rounded),
          ),
        ],
      ),
      body: CanvasFrame(
        child: ListView(
          padding: const EdgeInsets.symmetric(horizontal: 17),
          children: [
            if (widget.group case final group?)
              _Entry(
                id.isEmpty ? w.owner(group) : w.title(id),
                () => _topics(context, w, group, (value) {
                  setState(() {
                    id = value;
                    error = null;
                    loading = false;
                  });
                  unawaited(load());
                }),
                icon: Icons.layers_outlined,
                trailing: const Icon(Icons.expand_more),
              ),
            if (loading) const LinearProgressIndicator(),
            if (error != null)
              TextButton(
                onPressed: () => load(force: true),
                child: Text(tr(Msg.mailRetry)),
              ),
            if (rows.isNotEmpty)
              GoalArtifactList(
                key: ValueKey(page),
                controller: w.remote,
                goalId: id,
                initialItems: rows,
                nextCursor: page?['nextCursor'] as String?,
              )
            else if (!loading && error == null)
              EmptyView(
                tr(Msg.mobileShellNoDeliverablesYet),
                icon: Icons.folder_open_rounded,
              ),
            const SizedBox(height: 13),
            Text(
              tr(Msg.mobileShellFileDetailsAreAvailableHereOpenFilesOnYourCo),
              style: context.sub,
            ),
          ],
        ),
      ),
    );
  }
}

void _partner(
  BuildContext context,
  MobileWorkspace w,
  String goal,
  Data work, {
  bool conclusion = false,
}) {
  openPage(context, w, (_) => _PartnerReader(w, goal, work, conclusion));
}

class _PartnerReader extends StatefulWidget {
  const _PartnerReader(this.w, this.goal, this.work, this.conclusion);
  final MobileWorkspace w;
  final String goal;
  final Data work;
  final bool conclusion;
  @override
  State<_PartnerReader> createState() => _PartnerReaderState();
}

class _PartnerReaderState extends State<_PartnerReader> {
  MobileWorkspace get w => widget.w;
  String get goal => widget.goal;
  Data get job =>
      w
          .task(goal)
          .rows('assignments')
          .where(
            (row) =>
                row['workId'] == widget.work['workId'] &&
                row['runId'] == widget.work['runId'],
          )
          .firstOrNull ??
      widget.work;
  String get key => 'partner:$goal:${job.s('workId')}:${job.s('runId')}';
  late final input = TextEditingController(text: w.draft(key).text);
  final rows = <String, Data>{};
  String? cursor;
  bool loading = false;
  Object? error;
  String body = '';
  String last = '';
  String get identity =>
      '${job.s('updatedAt')}|${job.s('status')}|${job.strings('latest').join()}';
  @override
  void initState() {
    super.initState();
    last = identity;
    unawaited(load());
  }

  @override
  void dispose() {
    input.dispose();
    super.dispose();
  }

  @override
  void didUpdateWidget(_PartnerReader old) {
    super.didUpdateWidget(old);
    if (!widget.conclusion &&
        !loading &&
        w.online &&
        w.foreground &&
        last != identity) {
      last = identity;
      unawaited(load());
    }
  }

  Future<void> load({bool older = false}) async {
    if (loading) return;
    final work = job;
    setState(() {
      loading = true;
      error = null;
    });
    try {
      if (widget.conclusion) {
        final output = await w.remote.mobile('conclusion', {
          'goalId': goal,
          'workResultId': work['workResultId'],
        });
        if (output.s('body').isEmpty ||
            output['workResultId'] != null &&
                output['workResultId'] != work['workResultId'] ||
            output['goalId'] != null && output['goalId'] != goal) {
          throw StateError('remote_read_invalid');
        }
        body = output.s('body');
      } else if (work.s('agentId').isNotEmpty) {
        final output = await w.remote.mobile('partner', {
          'goalId': goal,
          'agentId': work['agentId'],
          if (work.s('runId').isNotEmpty) 'runId': work['runId'],
          if (older && cursor != null) 'cursor': cursor,
        });
        if (!mounted || !w.live) return;
        final items = output.rows('items');
        if (rows.isEmpty || older) cursor = output['nextCursor'] as String?;
        for (final item in items) {
          rows[item.s('entryId')] = item;
        }
      }
    } catch (e) {
      error = e;
    }
    if (mounted) setState(() => loading = false);
  }

  Future<void> submit() async {
    if (!canSend) return;
    final draft = w.draft(key);
    draft.address(job.s('partnerId'), assignment: job);
    await w.send(
      key,
      groupId: w.topic(goal)?.s('workbenchId') ?? '',
      goalId: goal,
    );
    if (!mounted) return;
    if (w.failures[key] != null) {
      toast(context, problem(w.failures[key]!));
      return;
    }
    if (!w.drafts.containsKey(key)) {
      input.clear();
      unawaited(load());
    }
  }

  bool get canSend =>
      w.online &&
      !w.busy.contains(key) &&
      input.text.trim().isNotEmpty &&
      input.value.composing.isCollapsed;
  @override
  Widget build(BuildContext context) {
    final p = w.partner(job.s('partnerId')),
        name = job.s('name', w.member(job.s('partnerId')));
    final entries = rows.values.toList()
      ..sort((a, b) => a.number('sequence').compareTo(b.number('sequence')));
    final sections = <List<Data>>[];
    for (final row in entries) {
      if (row['role'] == 'TOOL' || row.s('kind').startsWith('TOOL_')) {
        if (sections.isNotEmpty && _toolEntry(sections.last.first)) {
          sections.last.add(row);
          continue;
        }
      }
      sections.add([row]);
    }
    final profile = p?.s('portrait') ?? 'lime';
    final addressed =
        p != null &&
        w
                .group(w.topic(goal)?.s('workbenchId') ?? '')
                ?.strings('partnerIds')
                .contains(job['partnerId']) ==
            true;
    final parts = <Widget>[
      if (cursor != null)
        Center(
          child: TextButton(
            onPressed: loading ? null : () => load(older: true),
            child: Text(tr(Msg.mobileShellLoadEarlierMessages)),
          ),
        ),
      if (cursor == null && job.s('title').isNotEmpty) ...[
        Center(child: Text(tr(Msg.mobileShellAssignments), style: context.sub)),
        _Bubble(
          right: true,
          child: _content(context, job.s('title'), job.s('createdAt')),
        ),
      ],
      for (final batch in sections)
        if (_toolEntry(batch.first))
          _ToolBlock(batch)
        else if (batch.first.s('text').isNotEmpty)
          if (batch.first['role'] == 'USER')
            _mine(batch.first.s('text'), batch.first.s('createdAt'))
          else
            _Bubble(
              face: profile,
              child: _content(
                context,
                batch.first.s('text'),
                batch.first.s('createdAt'),
              ),
            )
        else if (batch.first['artifact'] != null)
          _Entry(
            batch.first.obj('artifact').s('name', tr(Msg.deskReportFiles)),
            () => _artifacts(context, w, goal),
            icon: Icons.description_outlined,
          ),
      if (entries.isEmpty && job.strings('latest').isNotEmpty)
        _Bubble(
          face: profile,
          child: _content(
            context,
            job.strings('latest').join('\n'),
            job.s('updatedAt'),
          ),
        ),
      if (!loading && job['workResultId'] != null)
        Align(
          alignment: Alignment.centerLeft,
          child: ChipButton(
            tr(Msg.deskViewResult),
            () => _partner(context, w, goal, job, conclusion: true),
          ),
        ),
    ];
    return Scaffold(
      appBar: AppBar(
        titleSpacing: 0,
        title: Row(
          children: [
            Portrait(profile, size: 34, moving: job['status'] == 'RUNNING'),
            const SizedBox(width: 9),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    name,
                    style: context.heading.copyWith(fontSize: 16),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                  if (!context.narrow)
                    Text(
                      widget.conclusion
                          ? tr(Msg.deskViewResult)
                          : job.s('title'),
                      style: context.sub,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                ],
              ),
            ),
            StatusMark(job.s('status'), dotOnly: context.narrow),
            const SizedBox(width: 14),
          ],
        ),
      ),
      body: CanvasFrame(
        child: Column(
          children: [
            const Divider(),
            if (loading) const LinearProgressIndicator(),
            if (error != null)
              TextButton.icon(
                onPressed: load,
                icon: const Icon(Icons.refresh),
                label: Text(tr(Msg.mobileShellCouldNotLoad)),
              ),
            if (widget.conclusion)
              Expanded(
                child: ListView(
                  padding: const EdgeInsets.all(18),
                  children: [
                    Text(
                      job.s('title'),
                      style: context.heading.copyWith(fontSize: 19),
                    ),
                    const SizedBox(height: 12),
                    if (body.isNotEmpty) MessageBody(body, scrollTables: true),
                    const SizedBox(height: 22),
                    Align(
                      alignment: Alignment.centerLeft,
                      child: ChipButton(
                        tr(Msg.homeAgentExecutionHistory),
                        () => _partner(context, w, goal, job),
                      ),
                    ),
                  ],
                ),
              )
            else ...[
              Expanded(
                child: Align(
                  alignment: Alignment.topCenter,
                  child: ListView.separated(
                    reverse: true,
                    shrinkWrap: true,
                    padding: const EdgeInsets.all(16),
                    itemCount: parts.length,
                    separatorBuilder: (_, _) => const SizedBox(height: 14),
                    itemBuilder: (_, i) => parts[parts.length - i - 1],
                  ),
                ),
              ),
              if (addressed)
                SafeArea(
                  top: false,
                  child: Container(
                    margin: const EdgeInsets.fromLTRB(12, 5, 12, 9),
                    padding: const EdgeInsets.fromLTRB(8, 4, 6, 5),
                    decoration: BoxDecoration(
                      color: context.paper,
                      borderRadius: BorderRadius.circular(22),
                      border: Border.all(color: context.colors.outline),
                    ),
                    child: Flex(
                      direction: context.short
                          ? Axis.horizontal
                          : Axis.vertical,
                      crossAxisAlignment: CrossAxisAlignment.end,
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Flexible(
                          child: TextField(
                            key: const Key('partner-input'),
                            controller: input,
                            minLines: 1,
                            maxLines: context.short ? 1 : 4,
                            readOnly: w.busy.contains(key),
                            keyboardType: TextInputType.multiline,
                            onChanged: (s) => w.draft(key).text = s,
                            decoration: InputDecoration(
                              border: InputBorder.none,
                              filled: false,
                              contentPadding: const EdgeInsets.symmetric(
                                horizontal: 8,
                                vertical: 9,
                              ),
                              hintText: tr(Msg.mobileShellMessagePartner, {
                                'name': name,
                              }),
                            ),
                          ),
                        ),
                        ValueListenableBuilder(
                          valueListenable: input,
                          builder: (context, _, _) => IconButton.filled(
                            tooltip: tr(Msg.remoteSend),
                            onPressed: canSend ? submit : null,
                            style: IconButton.styleFrom(
                              minimumSize: const Size.square(44),
                              backgroundColor: context.ink,
                              foregroundColor: context.paper,
                              disabledBackgroundColor: context.fill,
                              disabledForegroundColor: context.quiet,
                            ),
                            icon: const Icon(
                              Icons.arrow_upward_rounded,
                              size: 22,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
            ],
          ],
        ),
      ),
    );
  }
}

bool _toolEntry(Data row) =>
    row.s('kind').startsWith('TOOL_') || row['role'] == 'TOOL';

class _ToolBlock extends StatelessWidget {
  const _ToolBlock(this.rows);
  final List<Data> rows;
  @override
  Widget build(BuildContext context) {
    final tools = <String, Data>{};
    for (final row in rows) {
      final key = row.s('toolCallId', row.s('entryId'));
      tools[key] = {...?tools[key], ...row};
    }
    final hasFailure = tools.values.any((t) => t['toolState'] == 'failed');
    final running = tools.values.any((t) => t['toolState'] == 'started');
    final reads = tools.values.every(
      (t) => const [
        'read',
        'read_file',
        'readfile',
      ].contains(t.s('toolName').toLowerCase()),
    );
    final caption = hasFailure
        ? tr(Msg.mobileShellToolCallFailed)
        : running
        ? tr(Msg.chatToolsRunning)
        : tr(
            reads
                ? Msg.mobileShellMaterialsRead
                : Msg.mobileShellToolsCompleted,
            {'count': tools.length.toString()},
          );
    return Padding(
      padding: const EdgeInsets.only(left: 38),
      child: ExpansionTile(
        dense: true,
        shape: const Border(),
        tilePadding: const EdgeInsets.only(left: 4),
        childrenPadding: EdgeInsets.zero,
        leading: Icon(
          hasFailure
              ? Icons.error_outline
              : running
              ? Icons.build_circle_outlined
              : Icons.check_circle_outline,
          size: 17,
          color: hasFailure ? context.amber : context.quiet,
        ),
        title: Text(caption, style: context.sub),
        children: [
          for (final tool in tools.values)
            _Entry(
              tool.s('toolName', tr(Msg.homeTool)),
              null,
              hint: tool.s('text'),
              trailing: StatusMark(switch (tool.s('toolState')) {
                'failed' => 'FAILED',
                'started' => 'RUNNING',
                _ => 'COMPLETED',
              }, dotOnly: true),
            ),
        ],
      ),
    );
  }
}
