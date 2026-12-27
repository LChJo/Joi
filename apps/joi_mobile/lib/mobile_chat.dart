part of 'mobile_shell.dart';

class _Chat extends StatefulWidget {
  const _Chat(this.w, {this.group = '', this.goal = '', this.onSelect});
  final MobileWorkspace w;
  final String group, goal;
  final ValueChanged<String>? onSelect;
  @override
  State<_Chat> createState() => _ChatState();
}

class _ChatState extends State<_Chat> {
  MobileWorkspace get w => widget.w;
  String get group => widget.group;
  String get task => widget.goal;
  bool get home => group.isEmpty;
  bool get fresh => !home && (task.isEmpty || w.newTask.contains(group));
  String get draftKey => home
      ? 'home'
      : fresh
      ? 'new:$group'
      : 'goal:$task';
  final focus = FocusNode();
  @override
  void dispose() {
    focus.dispose();
    super.dispose();
  }

  void mention(Data item) {
    w.newTask.remove(group);
    final draft = w.draft(draftKey);
    draft.address(item.s('partnerId'), assignment: item);
    w.changed();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) focus.requestFocus();
    });
  }

  Future<void> send() async {
    final from = draftKey, room = group, before = task;
    final receipt = await w.send(
      from,
      groupId: room,
      goalId: fresh ? '' : task,
    );
    if (!mounted || !w.live || before != task || from != draftKey) return;
    final next = receipt.s('goalId');
    if (!home && next.isNotEmpty && w.topic(next) != null) {
      widget.onSelect?.call(next);
    }
  }

  @override
  Widget build(BuildContext context) {
    final detail = w.task(task),
        mail = w.topic(task)?.obj('mail') ?? const <String, dynamic>{};
    final data = home || task.isEmpty ? w.overview : detail;
    final view = home || task.isEmpty ? 'overview' : 'task:$task';
    final failed = w.errors[view];
    final (timeline, more) = _streamItems(context, w, group, task, mention);
    for (final key in <String>{draftKey, if (task.isNotEmpty) 'goal:$task'}) {
      final sending = w.pending[key];
      if (sending != null) {
        timeline.add(_mine(sending, ''));
        timeline.add(_preparing(context, !home));
      } else if (w.failures[key] case final Object error) {
        timeline.add(
          _errorBubble(
            context,
            !home,
            problem(error),
            error is RemoteActionFailure ? error.code : '',
            () {
              if (key != draftKey) w.newTask.remove(group);
              w.failures.remove(key);
              w.changed();
              focus.requestFocus();
            },
          ),
        );
      }
    }
    final draft = w.draft(draftKey);
    final composer = _Composer(
      key: ValueKey((draftKey, draft)),
      w: w,
      draft: draft,
      focus: focus,
      busy: w.busy.contains(draftKey),
      group: group,
      goal: task,
      fresh: fresh,
      submit: send,
      onMode: (next) {
        if (next) {
          w.newTask.add(group);
        } else {
          w.newTask.remove(group);
        }
        w.changed();
      },
    );
    return LayoutBuilder(
      builder: (context, box) {
        final maxComposer = math.max(
          0.0,
          math.min(box.maxHeight, math.max(116.0, box.maxHeight * .58)),
        );
        return Column(
          children: [
            Expanded(
              child: data.isEmpty && timeline.isEmpty
                  ? failed != null
                        ? EmptyView(
                            tr(Msg.mobileShellCouldNotLoad),
                            action: ChipButton(tr(Msg.mailRetry), w.reload),
                          )
                        : const Center(
                            child: CircularProgressIndicator.adaptive(),
                          )
                  : timeline.isEmpty
                  ? _starter(context)
                  : _Timeline(
                      key: ValueKey(view),
                      w: w,
                      scope: view,
                      items: timeline,
                      earlier:
                          (more || data.yes('hasEarlier')) &&
                          (home || task.isNotEmpty),
                    ),
            ),
            if (mail.isNotEmpty && !context.short) _MailTaskStrip(w, mail),
            ConstrainedBox(
              constraints: BoxConstraints(maxHeight: maxComposer),
              child: SingleChildScrollView(reverse: true, child: composer),
            ),
          ],
        );
      },
    );
  }

  Widget _starter(BuildContext context) => Center(
    child: SingleChildScrollView(
      padding: const EdgeInsets.all(24),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (home)
            const Portrait('joi-ready', size: 76)
          else
            RoomAvatar(w, group, size: 68),
          const SizedBox(height: 20),
          Text(
            home ? tr(Msg.mobileShellWhatShallWeWorkOnToday) : w.owner(group),
            style: context.heading.copyWith(fontSize: 21),
            textAlign: TextAlign.center,
          ),
          const SizedBox(height: 9),
          Text(
            home
                ? tr(Msg.mobileShellShareAnIdeaOrAskMeToTakeCareOfATask)
                : tr(Msg.mobileShellSendARequestToStartYourFirstTask),
            style: context.sub.copyWith(fontSize: 14),
            textAlign: TextAlign.center,
          ),
          if (home) ...[
            const SizedBox(height: 20),
            Wrap(
              alignment: WrapAlignment.center,
              spacing: 9,
              runSpacing: 4,
              children: [
                for (final scene in w.overview.rows('scenes').take(3))
                  ChipButton(scene.s('title'), () {
                    final draft = MobileDraft()
                      ..text = scene.s('example')
                      ..scene = scene.s('id');
                    w.drafts[draftKey] = draft;
                    w.changed();
                    focus.requestFocus();
                  }),
              ],
            ),
          ],
        ],
      ),
    ),
  );
}

class _Timeline extends StatefulWidget {
  const _Timeline({
    super.key,
    required this.w,
    required this.scope,
    required this.items,
    required this.earlier,
  });
  final MobileWorkspace w;
  final String scope;
  final List<Widget> items;
  final bool earlier;
  @override
  State<_Timeline> createState() => _TimelineState();
}

class _TimelineState extends State<_Timeline> {
  late final scroll = ScrollController(
    initialScrollOffset: widget.w.offsets[widget.scope] ?? 0,
    keepScrollOffset: false,
  );
  late bool away = (widget.w.offsets[widget.scope] ?? 0) > 95;
  bool loading = false;
  final nodes = <Key, GlobalKey>{};
  double? _top(GlobalKey key, RenderBox frame) {
    final box = key.currentContext?.findRenderObject();
    if (box is! RenderBox || !box.attached || !box.hasSize) return null;
    return box.localToGlobal(Offset.zero, ancestor: frame).dy;
  }

  @override
  void initState() {
    super.initState();
    scroll.addListener(() {
      if (!scroll.hasClients) return;
      widget.w.offsets[widget.scope] = scroll.offset;
      final flag = scroll.offset > 95;
      if (flag != away && mounted) setState(() => away = flag);
    });
  }

  @override
  void didUpdateWidget(_Timeline old) {
    super.didUpdateWidget(old);
    if (!scroll.hasClients ||
        !away ||
        scroll.position.isScrollingNotifier.value) {
      return;
    }
    final frame = context.findRenderObject();
    if (frame is! RenderBox || !frame.hasSize || !frame.attached) return;
    // A constant-size history window can receive a new card and lose an older one in the same update.
    final anchors = <(GlobalKey, double)>[];
    for (final node in nodes.values) {
      final top = _top(node, frame);
      if (top != null && top >= 0 && top < frame.size.height) {
        anchors.add((node, top));
      }
    }
    if (anchors.isEmpty) return;
    final position = scroll.offset;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted ||
          !frame.attached ||
          !scroll.hasClients ||
          scroll.offset != position ||
          scroll.position.isScrollingNotifier.value) {
        return;
      }
      for (final (node, before) in anchors) {
        final now = _top(node, frame);
        if (now == null) continue;
        final target = (position + before - now).clamp(
          0.0,
          scroll.position.maxScrollExtent,
        );
        if ((target - position).abs() > .5) scroll.jumpTo(target);
        break;
      }
    });
  }

  @override
  void dispose() {
    scroll.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final indexes = <Key, int>{
      for (final (i, item) in widget.items.indexed)
        if (item.key != null) item.key!: widget.items.length - 1 - i,
    };
    nodes.removeWhere((key, _) => !indexes.containsKey(key));
    return Stack(
      children: [
        RefreshIndicator(
          onRefresh: widget.w.reload,
          child: ListView.builder(
            controller: scroll,
            physics: const AlwaysScrollableScrollPhysics(),
            reverse: true,
            keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
            padding: const EdgeInsets.fromLTRB(17, 14, 17, 8),
            itemCount: widget.items.length + (widget.earlier ? 1 : 0),
            findChildIndexCallback: (key) => indexes[key],
            itemBuilder: (context, i) {
              final index = widget.items.length - 1 - i;
              if (index < 0) {
                return Center(
                  child: TextButton(
                    onPressed: loading
                        ? null
                        : () async {
                            setState(() => loading = true);
                            await widget.w.earlier(widget.scope);
                            if (mounted) setState(() => loading = false);
                          },
                    child: Text(
                      loading
                          ? tr(Msg.lettersLoading)
                          : tr(Msg.mobileShellLoadEarlierMessages),
                    ),
                  ),
                );
              }
              final item = widget.items[index];
              return Padding(
                key: item.key,
                padding: const EdgeInsets.only(bottom: 13),
                child: item.key == null
                    ? item
                    : KeyedSubtree(
                        key: nodes.putIfAbsent(item.key!, GlobalKey.new),
                        child: item,
                      ),
              );
            },
          ),
        ),
        if (away)
          Positioned(
            right: 15,
            bottom: 10,
            child: Material(
              color: context.paper,
              elevation: 2,
              shape: const CircleBorder(),
              child: IconButton(
                tooltip: tr(Msg.mobileShellJumpToLatest),
                onPressed: () => scroll.animateTo(
                  0,
                  duration: Duration(milliseconds: context.still ? 1 : 250),
                  curve: Curves.easeOut,
                ),
                icon: const Icon(Icons.arrow_downward),
              ),
            ),
          ),
      ],
    );
  }
}

class _Composer extends StatefulWidget {
  const _Composer({
    super.key,
    required this.w,
    required this.draft,
    required this.focus,
    required this.busy,
    required this.group,
    required this.goal,
    required this.fresh,
    required this.submit,
    required this.onMode,
  });
  final MobileWorkspace w;
  final MobileDraft draft;
  final FocusNode focus;
  final String group, goal;
  final bool fresh, busy;
  final VoidCallback submit;
  final ValueChanged<bool> onMode;
  @override
  State<_Composer> createState() => _ComposerState();
}

class _ComposerState extends State<_Composer> {
  MobileWorkspace get w => widget.w;
  MobileDraft get draft => widget.draft;
  bool get home => widget.group.isEmpty;
  late final controller = TextEditingController(text: draft.text)
    ..addListener(_composition);
  bool composing = false;
  void _composition() {
    final next = !controller.value.composing.isCollapsed;
    if (next != composing && mounted) setState(() => composing = next);
  }

  @override
  void dispose() {
    controller.dispose();
    super.dispose();
  }

  Future<void> _recipient() async {
    final groups = w.groups.where((g) => g['workbenchId'] != widget.group);
    final ids = w.group(widget.group)?.strings('partnerIds') ?? [];
    final result = await panel<(String, String)>(
      context,
      w,
      home ? tr(Msg.mobileShellSendTo) : tr(Msg.deskMention),
      (ctx) => [
        if (home)
          _Entry(
            tr(Msg.deskAuto),
            () => Navigator.pop(ctx, ('auto', '')),
            leading: const Portrait('joi'),
          ),
        if (!home) ...[
          for (final p in ids)
            _Entry(
              w.member(p),
              () => Navigator.pop(ctx, ('person', p)),
              leading: Portrait(w.partner(p)?.s('portrait') ?? 'lime'),
              hint: _role(w.partner(p)),
            ),
          const Divider(),
          const SizedBox(height: 14),
          Text(tr(Msg.mobileShellOtherGroupsSendMail), style: ctx.sub),
        ],
        if (home || w.has('mail'))
          for (final g in groups)
            _Entry(
              g.s('name'),
              () => Navigator.pop(ctx, ('room', g.s('workbenchId'))),
              leading: RoomAvatar(w, g.s('workbenchId'), size: 37),
              hint: _count(g.strings('partnerIds')),
            ),
        if (!home && w.has('manage'))
          _Entry(tr(Msg.deskInvite), () {
            Navigator.pop(ctx);
            _roomInfo(context, w, widget.group);
          }, icon: Icons.group_add_outlined),
      ],
    );
    if (!mounted || result == null) return;
    if (result.$1 == 'room' && !home && draft.total > mailFileLimit) {
      toast(context, tr(Msg.mobileShellAttachmentsMustTotal8MBOrLess));
      return;
    }
    setState(() {
      draft.clearAddress();
      if (home) {
        draft.to = result.$2;
      } else if (result.$1 == 'room') {
        draft.mailTo = result.$2;
      } else {
        final item = widget.fresh
            ? null
            : w
                  .task(widget.goal)
                  .rows('assignments')
                  .where(
                    (a) =>
                        a.s('partnerId') == result.$2 &&
                        a['status'] == 'RUNNING',
                  )
                  .lastOrNull;
        draft.address(result.$2, assignment: item);
      }
    });
    widget.focus.requestFocus();
  }

  @override
  Widget build(BuildContext context) {
    final addressed = draft.mailTo.isNotEmpty || draft.partner.isNotEmpty;
    final action =
        draft.text.trim().isNotEmpty && w.online && !widget.busy && !composing;
    final compact = context.short;
    final textField = TextField(
      key: const Key('chat-field'),
      controller: controller,
      focusNode: widget.focus,
      readOnly: widget.busy,
      minLines: 1,
      maxLines: compact ? 2 : 5,
      keyboardType: TextInputType.multiline,
      textInputAction: TextInputAction.newline,
      style: TextStyle(color: context.ink, fontSize: 15.5, height: 1.4),
      decoration: InputDecoration(
        hintText: home
            ? tr(Msg.mobileShellChatWithJoi)
            : widget.fresh
            ? tr(Msg.mobileShellDescribeANewTask)
            : tr(Msg.mobileShellContinueOrAddDetails),
        filled: false,
        border: InputBorder.none,
        contentPadding: const EdgeInsets.symmetric(vertical: 7, horizontal: 9),
        isDense: true,
      ),
      onChanged: (text) {
        setState(() {
          draft.text = text;
          draft.scene = '';
        });
        if (!home && text == '@' && !addressed) {
          controller.clear();
          draft.text = '';
          _recipient();
        }
      },
    );
    final send = IconButton.filled(
      key: const Key('chat-send'),
      tooltip: tr(Msg.remoteSend),
      onPressed: action ? widget.submit : null,
      style: IconButton.styleFrom(
        minimumSize: const Size(44, 44),
        backgroundColor: action ? context.ink : context.fill,
        disabledBackgroundColor: context.fill,
        foregroundColor: context.paper,
        disabledForegroundColor: context.quiet,
      ),
      icon: widget.busy
          ? const SizedBox.square(
              dimension: 18,
              child: CircularProgressIndicator(strokeWidth: 2),
            )
          : const Icon(Icons.arrow_upward_rounded, size: 22),
    );
    return Container(
      margin: EdgeInsets.fromLTRB(12, 5, 12, compact ? 4 : 9),
      padding: const EdgeInsets.fromLTRB(6, 4, 6, 5),
      decoration: BoxDecoration(
        color: context.paper,
        border: Border.all(color: context.colors.outline),
        borderRadius: BorderRadius.circular(22),
        boxShadow: context.dark
            ? null
            : const [
                BoxShadow(
                  blurRadius: 13,
                  color: Color(0x1008301d),
                  offset: Offset(0, 2),
                ),
              ],
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (addressed)
            Row(
              children: [
                Padding(
                  padding: const EdgeInsets.only(left: 8, right: 8),
                  child: Icon(
                    draft.mailTo.isEmpty
                        ? Icons.alternate_email
                        : Icons.mail_outline,
                    color: context.action,
                    size: 17,
                  ),
                ),
                Expanded(
                  child: Text(
                    draft.mailTo.isEmpty
                        ? w.member(draft.partner)
                        : '${w.owner(draft.mailTo)} · ${widget.fresh ? tr(Msg.mobileShellGroupMailReplyToTheNewTask) : tr(Msg.mailMention)}',
                    style: context.sub.copyWith(color: context.action),
                  ),
                ),
                IconButton(
                  onPressed: widget.busy
                      ? null
                      : () => setState(draft.clearAddress),
                  icon: const Icon(Icons.close, size: 18),
                ),
              ],
            ),
          if (draft.files.isNotEmpty)
            _SelectedFiles(draft, widget.busy ? null : () => setState(() {})),
          if (compact)
            Row(
              children: [
                Expanded(child: textField),
                send,
              ],
            )
          else
            textField,
          Row(
            children: [
              Expanded(
                child: Row(
                  children: [
                    if (!home)
                      IconButton(
                        tooltip: tr(Msg.deskGoal),
                        icon: const Icon(Icons.layers_outlined),
                        onPressed: widget.goal.isEmpty
                            ? null
                            : () => _goalPanel(context, w, widget.goal),
                      ),
                    if (w.has('upload'))
                      IconButton(
                        tooltip: tr(Msg.mailAddFiles),
                        icon: Icon(
                          home ? Icons.add : Icons.attach_file,
                          size: home ? 23 : 19,
                        ),
                        onPressed: widget.busy
                            ? null
                            : () async {
                                await _attach(
                                  context,
                                  w,
                                  draft,
                                  mail: draft.mailTo.isNotEmpty,
                                );
                                if (mounted) setState(() {});
                              },
                      ),
                    if (home)
                      Flexible(
                        child: TextButton(
                          onPressed: widget.busy ? null : _recipient,
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              const Icon(Icons.auto_awesome_outlined, size: 17),
                              const SizedBox(width: 6),
                              Flexible(
                                child: Text(
                                  draft.to.isEmpty
                                      ? tr(Msg.mobileShellAuto)
                                      : w.owner(draft.to),
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: const TextStyle(fontSize: 13),
                                ),
                              ),
                              const Icon(Icons.expand_more, size: 17),
                            ],
                          ),
                        ),
                      )
                    else ...[
                      IconButton(
                        tooltip: tr(Msg.mobileShellMention),
                        icon: const Icon(Icons.alternate_email, size: 20),
                        onPressed: widget.busy ? null : _recipient,
                      ),
                      if (widget.goal.isNotEmpty)
                        Flexible(
                          child: DecoratedBox(
                            decoration: BoxDecoration(
                              color: context.fill,
                              borderRadius: BorderRadius.circular(24),
                            ),
                            child: Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                for (final (fresh, label) in [
                                  (false, tr(Msg.deskContinue)),
                                  (true, tr(Msg.deskNewTask)),
                                ])
                                  Flexible(
                                    flex: fresh ? 4 : 3,
                                    child: InkWell(
                                      onTap: () => widget.onMode(fresh),
                                      borderRadius: BorderRadius.circular(22),
                                      child: Semantics(
                                        selected: fresh == widget.fresh,
                                        button: true,
                                        child: Container(
                                          constraints: const BoxConstraints(
                                            minHeight: 44,
                                          ),
                                          padding: const EdgeInsets.all(4),
                                          child: Center(
                                            widthFactor: 1,
                                            child: Container(
                                              padding:
                                                  const EdgeInsets.symmetric(
                                                    horizontal: 8,
                                                    vertical: 7,
                                                  ),
                                              decoration: BoxDecoration(
                                                color: widget.fresh == fresh
                                                    ? context.paper
                                                    : Colors.transparent,
                                                borderRadius:
                                                    BorderRadius.circular(20),
                                              ),
                                              child: Text(
                                                fresh && !context.narrow
                                                    ? '+ $label'
                                                    : label,
                                                maxLines: 1,
                                                overflow: TextOverflow.ellipsis,
                                                style: TextStyle(
                                                  color: widget.fresh == fresh
                                                      ? context.ink
                                                      : context.quiet,
                                                  fontSize: 12,
                                                  fontWeight:
                                                      widget.fresh == fresh
                                                      ? FontWeight.bold
                                                      : FontWeight.normal,
                                                ),
                                              ),
                                            ),
                                          ),
                                        ),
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
              if (!compact) ...[const SizedBox(width: 2), send],
            ],
          ),
        ],
      ),
    );
  }
}
