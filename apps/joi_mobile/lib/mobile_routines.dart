part of 'mobile_shell.dart';

void _routines(BuildContext context, MobileWorkspace w) {
  openPage(context, w, (_) => _Plans(w));
}

Future<bool?> _routineEdit(
  BuildContext context,
  MobileWorkspace w, {
  String? group,
  String? goal,
  Data? item,
}) {
  return openPage(context, w, (_) => _EditPlan(w, group, goal, item));
}

String _frequency(Data f) {
  final kind = f.s('kind');
  if (kind == 'once') return timeOf(f.s('at'), date: true);
  if (kind == 'interval') {
    return '${tr(Msg.automationInterval)} ${f['hours']} ${tr(Msg.statisticsHour)}';
  }
  if (kind == 'rrule') return f.s('rule');
  final unit = f.s('unit'), day = f.obj('daySchedule');
  final times = kind == 'cycle'
      ? f.s('localTime')
      : day['kind'] == 'window'
      ? '${day['start']} – ${day['end']} · ${day['everyMinutes']} min'
      : day.strings('times').join(' · ');
  final days = unit == 'week'
      ? (f['daysOfWeek'] as List)
            .whereType<int>()
            .map((v) => _weekday(v))
            .join(' ')
      : unit == 'month'
      ? (f['daysOfMonth'] as List).join(', ')
      : '';
  return [
    if (kind.isNotEmpty) _unit(unit),
    if (days.isNotEmpty) days,
    times,
  ].join('  ');
}

String _unit(String unit) => switch (unit) {
  'week' => tr(Msg.automationWeekly),
  'month' => tr(Msg.automationMonthly),
  'once' => tr(Msg.mobileShellOnce),
  'interval' => tr(Msg.mobileShellInterval),
  _ => tr(Msg.automationDaily),
};
String _weekday(int day) => [
  tr(Msg.commonWeekdayMonday),
  tr(Msg.commonWeekdayTuesday),
  tr(Msg.commonWeekdayWednesday),
  tr(Msg.commonWeekdayThursday),
  tr(Msg.commonWeekdayFriday),
  tr(Msg.commonWeekdaySaturday),
  tr(Msg.commonWeekdaySunday),
][day];

class _Plans extends StatefulWidget {
  const _Plans(this.w);
  final MobileWorkspace w;
  @override
  State<_Plans> createState() => _PlansState();
}

class _PlansState extends State<_Plans> {
  MobileWorkspace get w => widget.w;
  List<Data> plans = [];
  Object? error;
  bool loading = false;
  final writing = <String>{};
  @override
  void initState() {
    super.initState();
    unawaited(load());
  }

  Future<void> load() async {
    if (loading) return;
    setState(() {
      loading = true;
      error = null;
    });
    try {
      plans = (await w.remote.mobile('routine.list')).rows('items');
    } catch (e) {
      error = e;
    }
    if (mounted) setState(() => loading = false);
  }

  Future<void> edit([Data? row]) async {
    if (await _routineEdit(context, w, item: row) == true && mounted) {
      await load();
    }
  }

  Future<void> toggle(Data plan, bool on) async {
    final id = plan.s('routineId');
    setState(() => writing.add(id));
    final ok = await _tryAction(
      context,
      () => w.perform('routine.toggle', {
        'routineId': id,
        'enabled': on,
        'idempotencyKey': freshId(),
      }, refreshAfter: false),
    );
    if (mounted && ok) await load();
    if (mounted) setState(() => writing.remove(id));
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: Text(tr(Msg.deskScheduledTask)),
      actions: [
        IconButton(
          tooltip: tr(Msg.automationNewScheduledTask),
          onPressed: () => edit(),
          icon: const Icon(Icons.add),
        ),
      ],
    ),
    body: CanvasFrame(
      child: RefreshIndicator(
        onRefresh: load,
        child: ListView(
          padding: const EdgeInsets.all(17),
          physics: const AlwaysScrollableScrollPhysics(),
          children: [
            if (loading) const LinearProgressIndicator(),
            if (error != null)
              TextButton(onPressed: load, child: Text(tr(Msg.mailRetry)))
            else if (!loading && plans.isEmpty)
              EmptyView(
                tr(Msg.mobileShellNoSchedulesYet),
                icon: Icons.alarm_add,
                action: ChipButton(
                  tr(Msg.automationNewScheduledTask),
                  () => edit(),
                ),
              ),
            for (final plan in plans) ...[
              _Entry(
                plan.s('name'),
                () => edit(plan),
                hint: [
                  [
                    w.owner(plan.s('workbenchId')),
                    if (plan.obj('target')['goalId'] != null)
                      w.title(plan.obj('target').s('goalId')),
                  ].join(' · '),
                  _frequency(plan.obj('frequency')),
                  if (plan['nextRunAt'] != null)
                    '${tr(Msg.mobileShellNextRun)} ${timeOf(plan.s('nextRunAt'), date: true)}',
                ].join('\n'),
                trailing: Switch(
                  value: plan.yes('enabled'),
                  onChanged: !w.online || writing.contains(plan['routineId'])
                      ? null
                      : (v) => toggle(plan, v),
                ),
              ),
              const Divider(),
            ],
          ],
        ),
      ),
    ),
  );
}

class _EditPlan extends StatefulWidget {
  const _EditPlan(this.w, this.group, this.goal, this.item);
  final MobileWorkspace w;
  final String? group, goal;
  final Data? item;
  @override
  State<_EditPlan> createState() => _EditPlanState();
}

class _EditPlanState extends State<_EditPlan> {
  MobileWorkspace get w => widget.w;
  Data get item => widget.item ?? {};
  late String group = widget.group ?? item.s('workbenchId'),
      goal = widget.goal ?? item.obj('target').s('goalId');
  late final name = TextEditingController(text: item.s('name'));
  final prompt = TextEditingController();
  final change = MobileDraft();
  bool loading = false, busy = false;
  Object? error;
  Data? frequency;
  String get target => group.isEmpty
      ? ''
      : w.topics(group).isEmpty
      ? 'default'
      : w.topics(group).any((t) => t['goalId'] == goal)
      ? goal
      : '';
  bool get valid =>
      !busy &&
      !loading &&
      error == null &&
      w.online &&
      w.group(group)?.yes('archived') == false &&
      target.isNotEmpty &&
      name.text.trim().isNotEmpty &&
      prompt.text.trim().isNotEmpty;
  @override
  void initState() {
    super.initState();
    if (widget.item != null) {
      unawaited(load());
    } else {
      frequency = {
        'kind': 'calendar',
        'unit': 'day',
        'daySchedule': {
          'kind': 'times',
          'times': ['09:00'],
        },
      };
    }
  }

  @override
  void dispose() {
    name.dispose();
    prompt.dispose();
    super.dispose();
  }

  Future<void> load() async {
    setState(() {
      loading = true;
      error = null;
    });
    try {
      final body = await w.remote.mobile('routine.prompt', {
        'routineId': item['routineId'],
      });
      if (mounted) prompt.text = body.s('prompt');
    } catch (e) {
      error = e;
    }
    if (mounted) setState(() => loading = false);
  }

  Future<void> selectGroup() async {
    final picked = await _chooseOwner(
      context,
      w,
      exclude: 'joi',
      selected: group,
    );
    if (!mounted || picked == null || picked == group) return;
    setState(() {
      group = picked;
      goal = '';
    });
  }

  Future<void> selectGoal() async {
    final picked = await panel<String>(
      context,
      w,
      tr(Msg.mobileShellChooseATask),
      (c) => [
        for (final g in w.topics(group))
          _Entry(
            w.titleOf(g),
            () => Navigator.pop(c, g['goalId']),
            leading: StatusMark(
              goalPhase(w.card(g.s('goalId'))),
              dotOnly: true,
            ),
          ),
      ],
    );
    if (mounted && picked != null) setState(() => goal = picked);
  }

  Future<void> schedule() async {
    final next = await panel<Data>(
      context,
      w,
      tr(Msg.mobileShellRunTime),
      (c) => [_PlanTime(frequency ?? item.obj('frequency'))],
    );
    if (mounted && next != null) setState(() => frequency = next);
  }

  Future<void> save() async {
    if (!valid) return;
    final plan = {
      'workbenchId': group,
      'name': name.text.trim(),
      'prompt': prompt.text,
      'target': target == 'default'
          ? {'kind': 'DEFAULT_CONTINUATION'}
          : {'kind': 'GOAL_CONTINUATION', 'goalId': goal},
      if (frequency != null) 'frequency': frequency,
    };
    setState(() => busy = true);
    final ok = await _tryAction(
      context,
      () => w.perform('routine.save', {
        if (widget.item != null) 'routineId': item['routineId'],
        'plan': plan,
        'idempotencyKey': change.stableId(plan),
      }, refreshAfter: false),
    );
    if (!mounted) return;
    if (ok) {
      Navigator.pop(context, true);
    } else {
      setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: Text(
        widget.item == null
            ? tr(Msg.automationNewScheduledTask)
            : tr(Msg.mobileShellEditSchedule),
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
      ),
      actions: [
        TextButton(
          onPressed: valid ? save : null,
          child: Text(tr(Msg.lettersSave)),
        ),
      ],
    ),
    body: CanvasFrame(
      child: ListView(
        padding: const EdgeInsets.all(17),
        children: [
          if (loading || busy) const LinearProgressIndicator(),
          if (error != null)
            TextButton(onPressed: load, child: Text(tr(Msg.mailRetry))),
          _Entry(
            group.isEmpty ? tr(Msg.deskChoose) : w.owner(group),
            selectGroup,
            icon: Icons.group_outlined,
            hint: tr(Msg.lettersGroups),
          ),
          const Divider(),
          if (group.isNotEmpty)
            _Entry(
              target.isEmpty
                  ? tr(Msg.mobileShellChooseATask)
                  : target == 'default'
                  ? tr(Msg.automationDefaultTask)
                  : w.title(goal),
              target == 'default' ? null : selectGoal,
              icon: Icons.layers_outlined,
              hint: target == 'default'
                  ? tr(
                      Msg.mobileShellCreateATaskOnTheFirstRunAndContinueItLater,
                    )
                  : tr(Msg.deskContinue),
            ),
          _section(context, tr(Msg.lettersName)),
          TextField(
            key: const Key('routine-name'),
            controller: name,
            onChanged: (_) => setState(() {}),
          ),
          _section(context, tr(Msg.automationPrompt)),
          TextField(
            key: const Key('routine-prompt'),
            controller: prompt,
            readOnly: loading || error != null,
            minLines: 4,
            maxLines: 12,
            keyboardType: TextInputType.multiline,
            onChanged: (_) => setState(() {}),
          ),
          const SizedBox(height: 13),
          _Entry(
            _frequency(frequency ?? item.obj('frequency')),
            schedule,
            icon: Icons.alarm,
            hint: tr(Msg.mobileShellRunsInTheComputerSTimeZone),
          ),
        ],
      ),
    ),
  );
}

class _PlanTime extends StatefulWidget {
  const _PlanTime(this.initial);
  final Data initial;
  @override
  State<_PlanTime> createState() => _PlanTimeState();
}

class _PlanTimeState extends State<_PlanTime> {
  late String unit;
  late DateTime date;
  late final Set<int> week, month;
  late final Set<String> times;
  late final TextEditingController hours;
  @override
  void initState() {
    super.initState();
    final f = widget.initial;
    unit = switch (f['kind']) {
      'calendar' || 'cycle' => f.s('unit', 'day'),
      'once' => 'once',
      'interval' => 'interval',
      _ => 'day',
    };
    week = {(DateTime.now().weekday - 1)};
    month = {DateTime.now().day};
    if (f['daysOfWeek'] is List) {
      week
        ..clear()
        ..addAll((f['daysOfWeek'] as List).whereType<int>());
    }
    if (f['daysOfMonth'] is List) {
      month
        ..clear()
        ..addAll((f['daysOfMonth'] as List).whereType<int>());
    }
    date =
        DateTime.tryParse(f.s('at'))?.toLocal() ??
        DateTime.now().add(const Duration(days: 1));
    hours = TextEditingController(text: f.number('hours', 1).toString());
    times = f.obj('daySchedule').strings('times').toSet();
    if (times.isEmpty) times.add(f.s('localTime', '09:00'));
  }

  @override
  void dispose() {
    hours.dispose();
    super.dispose();
  }

  String format(int v) => v.toString().padLeft(2, '0');
  Future<void> time([String? value]) async {
    final parts = value?.split(':');
    final result = await showTimePicker(
      context: context,
      initialTime: parts == null
          ? TimeOfDay.fromDateTime(date)
          : TimeOfDay(
              hour: int.parse(parts.first),
              minute: int.parse(parts.last),
            ),
    );
    if (mounted && result != null) {
      setState(() {
        if (unit == 'once') {
          date = DateTime(
            date.year,
            date.month,
            date.day,
            result.hour,
            result.minute,
          );
          return;
        }
        times.remove(value);
        times.add('${format(result.hour)}:${format(result.minute)}');
      });
    }
  }

  Future<void> day() async {
    final now = DateTime.now();
    final value = await showDatePicker(
      context: context,
      initialDate: date.isBefore(now) ? now : date,
      firstDate: now,
      lastDate: DateTime(9999, 12, 31),
    );
    if (mounted && value != null) {
      setState(
        () => date = DateTime(
          value.year,
          value.month,
          value.day,
          date.hour,
          date.minute,
        ),
      );
    }
  }

  Data get plan => switch (unit) {
    'once' => {'kind': 'once', 'at': date.toUtc().toIso8601String()},
    'interval' => {'kind': 'interval', 'hours': int.tryParse(hours.text)},
    _ => {
      'kind': 'calendar',
      'unit': unit,
      'daySchedule': {'kind': 'times', 'times': times.toList()..sort()},
      if (unit == 'week') 'daysOfWeek': week.toList()..sort(),
      if (unit == 'month') 'daysOfMonth': month.toList()..sort(),
    },
  };
  @override
  Widget build(BuildContext context) {
    final chosen = unit == 'week' ? week : month;
    final valid = switch (unit) {
      'once' => date.isAfter(DateTime.now()),
      'interval' => (int.tryParse(hours.text) ?? 0) > 0,
      'week' || 'month' => chosen.isNotEmpty,
      _ => true,
    };
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Wrap(
          spacing: 6,
          children: [
            for (final type in ['day', 'week', 'month', 'once', 'interval'])
              ChipButton(
                _unit(type),
                () => setState(() => unit = type),
                active: unit == type,
              ),
          ],
        ),
        if (unit == 'week' || unit == 'month') ...[
          const Divider(),
          const SizedBox(height: 8),
          Wrap(
            spacing: 4,
            children: [
              for (
                int n = unit == 'week' ? 0 : 1;
                n <= (unit == 'week' ? 6 : 31);
                n++
              )
                ChipButton(
                  unit == 'week' ? _weekday(n) : n.toString(),
                  () => setState(() {
                    if (!chosen.add(n)) chosen.remove(n);
                  }),
                  active: chosen.contains(n),
                ),
            ],
          ),
        ],
        const SizedBox(height: 10),
        if (unit == 'once') ...[
          _Entry(
            '${date.year}-${format(date.month)}-${format(date.day)}',
            day,
            icon: Icons.calendar_month_outlined,
          ),
          _Entry(
            '${format(date.hour)}:${format(date.minute)}',
            () => time(),
            icon: Icons.schedule,
          ),
        ] else if (unit == 'interval')
          TextField(
            controller: hours,
            keyboardType: TextInputType.number,
            onChanged: (_) => setState(() {}),
            decoration: InputDecoration(labelText: tr(Msg.statisticsHour)),
          )
        else ...[
          for (final t in (times.toList()..sort()))
            _Entry(
              t,
              () => time(t),
              icon: Icons.schedule,
              trailing: times.length > 1
                  ? IconButton(
                      onPressed: () => setState(() => times.remove(t)),
                      tooltip: tr(Msg.homeRemove2f752c),
                      icon: const Icon(Icons.close),
                    )
                  : null,
            ),
          TextButton(
            onPressed: () => time(),
            child: Text(tr(Msg.automationAddTime)),
          ),
        ],
        const SizedBox(height: 10),
        FilledButton(
          onPressed: valid ? () => Navigator.pop(context, plan) : null,
          child: Text(tr(Msg.mobileShellDone)),
        ),
      ],
    );
  }
}
