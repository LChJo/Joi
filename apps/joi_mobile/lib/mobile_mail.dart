part of 'mobile_shell.dart';

String _folder(String folder) => switch (folder) {
  'sent' => tr(Msg.mailSent),
  'drafts' => tr(Msg.mailDrafts),
  'archived' => tr(Msg.mailArchived),
  _ => tr(Msg.mailInbox),
};
String _why(Data item) => switch (item.s('reason')) {
  'dependency' => tr(Msg.mobileShellWaitingForARelatedTask),
  'conflict' => tr(Msg.mobileShellWaitingForOtherWorkToFinish),
  'model' => tr(Msg.mobileShellConnectAModelOnYourComputer),
  'archived' => tr(Msg.mobileShellRestoreTheReceivingGroupFirst),
  'members' => tr(Msg.mobileShellAddPartnersToTheReceivingGroup),
  'missing' => tr(Msg.mobileShellRecipientUnavailable),
  'planning' => tr(Msg.mobileShellPlanningAReply),
  'dispatch' => tr(Msg.mobileShellDispatchUnavailable),
  'delivery' => tr(Msg.mobileShellReplyNotDelivered),
  _ => item.yes('failed') ? tr(Msg.mobileShellDeliveryFailed) : '',
};
String _address(MobileWorkspace w, Data row, String key) {
  final id = row.s(key);
  if (id == 'external') {
    if (row['channel'] == 'feishu') return tr(Msg.mobileShellFeishu);
    if (row['channel'] == 'web') return tr(Msg.mobileShellWebMail);
    return row.s('external', tr(Msg.mobileShellExternalMail));
  }
  return id.isEmpty ? tr(Msg.mailNoRecipient) : w.owner(id);
}

Widget _mailAvatar(MobileWorkspace w, String id, {double size = 38}) =>
    id == 'external' || id.isEmpty
    ? Builder(
        builder: (c) => Container(
          width: size,
          height: size,
          decoration: BoxDecoration(
            color: c.colors.primaryContainer,
            borderRadius: BorderRadius.circular(14),
          ),
          child: Icon(
            id.isEmpty ? Icons.drafts_outlined : Icons.send_outlined,
            size: 20,
            color: c.action,
          ),
        ),
      )
    : RoomAvatar(w, id, size: size);

Future<String?> _chooseOwner(
  BuildContext context,
  MobileWorkspace w, {
  String exclude = '',
  String selected = '',
  bool all = false,
  bool signals = false,
  String? label,
}) {
  var query = '';
  return panel<String>(
    context,
    w,
    label ?? tr(Msg.deskChoose),
    (c) => [
      StatefulBuilder(
        builder: (ctx, set) {
          Widget option(String id) {
            final name = id.isEmpty
                ? tr(Msg.mobileShellAllInboxes)
                : w.owner(id);
            final signal = w.signal(id.isEmpty ? null : id);
            return _Entry(
              name,
              () => Navigator.pop(c, id),
              leading: id.isEmpty
                  ? const Icon(Icons.all_inbox_outlined)
                  : RoomAvatar(w, id, size: 36),
              hint: signals ? signalLabel(signal) : '',
              trailing: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (signals && signal.isNotEmpty)
                    DotIcon(Icons.mail_outline, signal),
                  if (selected == id)
                    Icon(Icons.check_rounded, color: c.action),
                ],
              ),
            );
          }

          return Column(
            children: [
              if (w.groups.length > 4)
                _search(
                  ctx,
                  tr(Msg.lettersSearch),
                  (s) => set(() => query = s.toLowerCase().trim()),
                ),
              if (all && query.isEmpty) option(''),
              if (exclude != 'joi' && 'joi'.contains(query)) option('joi'),
              for (final g in w.groups.where(
                (g) =>
                    g.s('workbenchId') != exclude &&
                    g.s('name').toLowerCase().contains(query),
              ))
                option(g.s('workbenchId')),
              if (w.groups.isEmpty && exclude == 'joi')
                EmptyView(tr(Msg.mobileShellNoGroupsYet)),
            ],
          );
        },
      ),
    ],
  );
}

void _groupMail(BuildContext context, MobileWorkspace w, String id) {
  openPage(
    context,
    w,
    (_) => Scaffold(
      body: CanvasFrame(
        child: w.has('mail') ? _Mailbox(w, owner: id) : _upgrade(),
      ),
    ),
  );
}

typedef _MailTarget = ({String owner, String folder});

class _Mailbox extends StatefulWidget {
  const _Mailbox(this.w, {this.owner = '', this.active = true});
  final MobileWorkspace w;
  final String owner;
  final bool active;
  @override
  State<_Mailbox> createState() => _MailboxState();
}

class _MailboxState extends State<_Mailbox> {
  MobileWorkspace get w => widget.w;
  final query = TextEditingController();
  late String owner = widget.owner;
  String folder = 'inbox';
  String get key => '$owner:$folder:${query.text.trim()}';
  final list = ScrollController();
  final items = <Data>[];
  final cache =
      <
        String,
        ({List<Data> rows, String? cursor, String? revision, double offset})
      >{};
  String? cursor, revision;
  int version = 0;
  bool loading = false;
  Object? error;
  Object? last;
  bool connected = false;
  bool get scoped => widget.owner.isNotEmpty;
  @override
  void initState() {
    super.initState();
    last = w.overview['mailRevision'];
    connected = w.online;
    unawaited(load());
  }

  @override
  void dispose() {
    query.dispose();
    list.dispose();
    super.dispose();
  }

  @override
  void didUpdateWidget(_Mailbox old) {
    super.didUpdateWidget(old);
    if (!w.online) connected = false;
    if (widget.active &&
        w.online &&
        w.foreground &&
        (!connected || last != w.overview['mailRevision'])) {
      connected = true;
      last = w.overview['mailRevision'];
      unawaited(load());
    }
  }

  Future<void> load({bool more = false}) async {
    if (!w.online || !w.foreground || more && (cursor == null || loading)) {
      return;
    }
    final stamp = ++version, scope = key;
    setState(() {
      loading = true;
      error = null;
    });
    try {
      final response = await w.remote.mobile('mail.list', {
        'folder': folder,
        if (owner.isNotEmpty) 'owner': owner,
        if (query.text.trim().isNotEmpty) 'query': query.text.trim(),
        if (more) 'cursor': cursor,
        if (!more && revision != null) 'revision': revision,
      });
      if (!mounted || stamp != version || scope != key || !w.live) return;
      if (!response.yes('unchanged')) {
        final fetched = response.rows('items');
        if (!more) {
          revision = response['revision'] as String?;
          items.clear();
        }
        final keys = items.map((e) => '${e['owner']}|${e['id']}').toSet();
        items.addAll(
          fetched.where((e) => keys.add('${e['owner']}|${e['id']}')),
        );
        cursor = response['nextCursor'] as String?;
      }
    } catch (e) {
      if (mounted && stamp == version) error = e;
    }
    if (mounted && stamp == version) setState(() => loading = false);
  }

  void change({
    String? identity,
    String? view,
    String? prior,
    bool reset = false,
  }) {
    final old = prior ?? key;
    if (!old.endsWith(':') || old == '') {
      cache.remove(old);
    } else {
      cache[old] = (
        rows: [...items],
        cursor: cursor,
        revision: revision,
        offset: list.hasClients ? list.offset : 0.0,
      );
    }
    ++version;
    setState(() {
      owner = identity ?? owner;
      folder = view ?? folder;
      if (reset) query.clear();
      final saved = cache[key];
      items
        ..clear()
        ..addAll(saved?.rows ?? []);
      cursor = saved?.cursor;
      revision = saved?.revision;
      loading = false;
      error = null;
    });
    final at = cache[key]?.offset ?? 0.0;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && list.hasClients) {
        list.jumpTo(math.min(at, list.position.maxScrollExtent));
      }
    });
    unawaited(load());
  }

  Future<void> selectOwner() async {
    final choice = await _chooseOwner(
      context,
      w,
      all: true,
      signals: true,
      selected: owner,
      label: tr(Msg.mobileShellChooseAMailbox),
    );
    if (mounted && choice != null && choice != owner) {
      change(identity: choice, reset: true);
    }
  }

  Future<void> compose([Data? row]) async {
    Data? draft;
    final local = w.letterDrafts[row?['id']];
    if (row != null && local == null) {
      try {
        draft = (await w.remote.mobile('mail.get', {
          'id': row['id'],
          'owner': row['owner'],
          'draft': true,
        })).obj('letter');
      } catch (e) {
        if (mounted) toast(context, problem(e));
        return;
      }
    }
    if (!mounted) return;
    final result = await _compose(
      context,
      w,
      owner.isEmpty ? 'joi' : owner,
      draft: draft,
      local: local,
    );
    if (mounted && result != null) {
      change(identity: result.owner, view: result.folder, reset: true);
    }
  }

  Future<void> open(Data row) async {
    if (row.yes('draft')) return compose(row);
    final target = await _letter(context, w, row.s('owner'), row.s('id'));
    if (!mounted) return;
    if (target != null) {
      change(identity: target.owner, view: target.folder, reset: true);
    } else {
      await load();
    }
  }

  @override
  Widget build(BuildContext context) {
    final title = owner.isEmpty
        ? tr(Msg.mobileShellAllInboxes)
        : w.owner(owner);
    final visible = folder != 'drafts'
        ? items
        : [
            for (final m in w.letterDrafts.values)
              if ((owner.isEmpty || m.from == owner) &&
                  ('${m.subject} ${m.draft.text} ${w.owner(m.from)}')
                      .toLowerCase()
                      .contains(query.text.toLowerCase().trim()))
                m.summary,
            for (final row in items)
              if (!w.letterDrafts.containsKey(row['id'])) row,
          ];
    String displayedKey = key;
    final small = context.narrow;
    return Column(
      children: [
        Padding(
          padding: EdgeInsets.fromLTRB(scoped ? 3 : 17, 6, 9, 6),
          child: Row(
            children: [
              if (scoped) const BackButton(),
              if (!scoped || !small)
                Text(
                  tr(Msg.lettersMail),
                  style: context.heading.copyWith(fontSize: small ? 20 : 24),
                ),
              Expanded(
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: TextButton(
                    onPressed: selectOwner,
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Flexible(
                          child: Text(
                            title,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(fontSize: 13),
                          ),
                        ),
                        const Icon(Icons.keyboard_arrow_down, size: 17),
                      ],
                    ),
                  ),
                ),
              ),
              TextButton.icon(
                onPressed: () => compose(),
                icon: const Icon(Icons.edit_square, size: 17),
                label: Text(tr(Msg.lettersTitle)),
              ),
            ],
          ),
        ),
        if (!context.short || query.text.isNotEmpty)
          _search(
            context,
            tr(Msg.mobileShellSearchMail),
            (s) {
              change(prior: displayedKey);
              displayedKey = key;
            },
            controller: query,
            key: const Key('mail-search'),
          ),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              for (final view in ['inbox', 'sent', 'drafts', 'archived'])
                Flexible(
                  child: Semantics(
                    selected: view == folder,
                    button: true,
                    child: InkWell(
                      onTap: () {
                        if (view != folder) change(view: view);
                      },
                      child: Container(
                        constraints: const BoxConstraints(
                          minHeight: 46,
                          minWidth: 48,
                        ),
                        padding: const EdgeInsets.symmetric(horizontal: 5),
                        alignment: null,
                        decoration: BoxDecoration(
                          border: Border(
                            bottom: BorderSide(
                              width: 2.5,
                              color: folder == view
                                  ? context.action
                                  : Colors.transparent,
                            ),
                          ),
                        ),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          mainAxisAlignment: MainAxisAlignment.center,
                          children: [
                            Flexible(
                              child: Text(
                                _folder(view),
                                style: TextStyle(
                                  color: folder == view
                                      ? context.ink
                                      : context.quiet,
                                  fontWeight: folder == view
                                      ? FontWeight.w700
                                      : FontWeight.w400,
                                  fontSize: small ? 12 : 14,
                                ),
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                              ),
                            ),
                            if (!small && folder == view && visible.isNotEmpty)
                              Text(
                                ' ${visible.length}${cursor == null ? '' : '+'}',
                                style: context.sub,
                              ),
                          ],
                        ),
                      ),
                    ),
                  ),
                ),
            ],
          ),
        ),
        const Divider(),
        if (error != null)
          TextButton.icon(
            onPressed: () => load(),
            icon: const Icon(Icons.refresh),
            label: Text(tr(Msg.mobileShellCouldNotLoad)),
          ),
        if (!w.online && scoped) _Offline(w),
        Expanded(
          child: visible.isEmpty
              ? loading
                    ? const Center(child: CircularProgressIndicator.adaptive())
                    : error != null || !w.online
                    ? const SizedBox.shrink()
                    : EmptyView(
                        query.text.isNotEmpty
                            ? tr(Msg.mobileShellNoMatches)
                            : tr(Msg.mobileShellNoMailHereYet),
                        hint: query.text.isNotEmpty
                            ? ''
                            : tr(Msg.mobileShellWriteToJoiOrAnotherGroup),
                      )
              : RefreshIndicator(
                  onRefresh: () => load(),
                  child: ListView.builder(
                    controller: list,
                    physics: const AlwaysScrollableScrollPhysics(),
                    padding: const EdgeInsets.symmetric(horizontal: 17),
                    itemCount: visible.length + (cursor == null ? 0 : 1),
                    itemBuilder: (c, i) {
                      if (i == visible.length) {
                        return TextButton(
                          onPressed: loading ? null : () => load(more: true),
                          child: Text(tr(Msg.homeLoadMoreResults)),
                        );
                      }
                      final item = visible[i];
                      return _MailRow(w, item, () => open(item));
                    },
                  ),
                ),
        ),
      ],
    );
  }
}

class _MailRow extends StatelessWidget {
  const _MailRow(this.w, this.item, this.onTap);
  final MobileWorkspace w;
  final Data item;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) {
    final incoming = item['owner'] == item['to'];
    final icon = item.s(incoming ? 'from' : 'to');
    final phase = item.s('phase');
    final text = item.yes('local')
        ? tr(Msg.mobileShellNotSynced)
        : item.yes('failed')
        ? tr(Msg.mobileShellDeliveryFailed)
        : incoming
        ? signalLabel(phase)
        : phase == 'done' || phase == 'read'
        ? tr(Msg.lettersReplied)
        : signalLabel(phase);
    final color = signalColor(context, item.yes('failed') ? 'pending' : phase);
    return InkWell(
      onTap: onTap,
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 18),
            child: _mailAvatar(w, icon),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Container(
              padding: const EdgeInsets.symmetric(vertical: 14),
              decoration: BoxDecoration(
                border: Border(
                  bottom: BorderSide(color: context.line, width: .8),
                ),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          '${_address(w, item, 'from')}  →  ${_address(w, item, 'to')}',
                          style: context.sub,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                      Text(
                        timeOf(item.s('at')),
                        style: context.sub.copyWith(fontSize: 11),
                      ),
                    ],
                  ),
                  const SizedBox(height: 5),
                  Text(
                    item.s('subject').trim().isEmpty
                        ? tr(Msg.mailUntitled)
                        : item.s('subject'),
                    style: context.heading.copyWith(
                      fontSize: 15.5,
                      fontWeight: phase == 'read'
                          ? FontWeight.w500
                          : FontWeight.w700,
                    ),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                  const SizedBox(height: 5),
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          _preview(item.s('preview')),
                          style: context.sub,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                      if (item.number('attachmentCount') > 0)
                        Icon(Icons.attach_file, color: context.quiet, size: 16),
                      if (text.isNotEmpty) ...[
                        const SizedBox(width: 7),
                        if (phase != 'read')
                          Container(
                            width: 7,
                            height: 7,
                            decoration: BoxDecoration(
                              color: color,
                              shape: BoxShape.circle,
                            ),
                          ),
                        const SizedBox(width: 4),
                        ConstrainedBox(
                          constraints: const BoxConstraints(maxWidth: 124),
                          child: Text(
                            text,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: context.sub.copyWith(
                              color: color,
                              fontSize: 11.5,
                            ),
                          ),
                        ),
                      ],
                    ],
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

Future<_MailTarget?> _letter(
  BuildContext context,
  MobileWorkspace w,
  String owner,
  String id,
) => openPage<_MailTarget>(context, w, (_) => _Letter(w, owner, id));

class _Letter extends StatefulWidget {
  const _Letter(this.w, this.owner, this.id);
  final MobileWorkspace w;
  final String owner, id;
  @override
  State<_Letter> createState() => _LetterState();
}

class _LetterState extends State<_Letter> {
  MobileWorkspace get w => widget.w;
  Data? detail;
  Object? failure, revision;
  bool loading = false, busy = false, again = false, connected = false;
  final viewed = <String>{};
  Data get item => detail?.obj('letter') ?? {};
  String get owner => widget.owner;
  @override
  void initState() {
    super.initState();
    unawaited(read());
  }

  @override
  void didUpdateWidget(_Letter old) {
    super.didUpdateWidget(old);
    if (!w.online) connected = false;
    if (w.online &&
        w.foreground &&
        (!connected || revision != w.overview['mailRevision'])) {
      if (loading) {
        again = true;
      } else {
        unawaited(read());
      }
    }
  }

  Future<void> read() async {
    if (loading || !w.online) return;
    revision = w.overview['mailRevision'];
    connected = true;
    setState(() {
      loading = true;
      failure = null;
    });
    try {
      final result = await w.remote.mobile('mail.get', {
        'owner': owner,
        'id': widget.id,
      });
      if (!mounted || !w.live) return;
      setState(() => detail = result);
      final visible = [item, ...result.rows('replies')];
      if (ModalRoute.of(context)?.isCurrent == true) {
        var changed = false;
        for (final row in visible) {
          if (row.s('to') != owner ||
              row['phase'] != 'done' ||
              viewed.contains(row['id'])) {
            continue;
          }
          await w.mail({
            'action': 'read',
            'id': row['id'],
            'owner': owner,
          }, refreshAfter: false);
          viewed.add(row.s('id'));
          changed = true;
        }
        if (changed && mounted) await w.reload();
      }
    } catch (e) {
      failure = e;
    }
    if (mounted) {
      setState(() => loading = false);
      if (again) {
        again = false;
        unawaited(read());
      }
    }
  }

  Future<void> archive() async {
    setState(() => busy = true);
    final success = await _tryAction(
      context,
      () => w.mail({
        'action': 'archive',
        'id': widget.id,
        'owner': owner,
        'archived': !item.yes('archived'),
      }),
    );
    if (!mounted) return;
    setState(() => busy = false);
    if (success) Navigator.pop(context);
  }

  Future<void> compose(bool reply) async {
    final target = await _compose(
      context,
      w,
      owner,
      reply: reply ? item : null,
    );
    if (mounted && target != null) Navigator.pop(context, target);
  }

  @override
  Widget build(BuildContext context) {
    final response = detail;
    final rows = [
      ...?response?.rows('sources'),
      item,
      ...?response?.rows('replies'),
    ];
    final phase = viewed.contains(item.s('id')) ? 'read' : item.s('phase');
    final task = rows
        .map((l) => l.obj('task'))
        .where((t) => t.isNotEmpty)
        .firstOrNull;
    final reason = _why(item);
    final reply =
        item['to'] == owner &&
        item['from'] != 'external' &&
        (item['from'] == 'joi' || w.group(item.s('from')) != null);
    return Scaffold(
      appBar: AppBar(
        title: Text(
          tr(Msg.mobileShellMessage),
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
        ),
        actions: [
          if (response != null)
            TextButton.icon(
              onPressed: w.online && !busy ? archive : null,
              icon: Icon(
                item.yes('archived')
                    ? Icons.unarchive_outlined
                    : Icons.archive_outlined,
                size: 19,
              ),
              label: Text(
                item.yes('archived')
                    ? tr(Msg.mailMoveBack)
                    : tr(Msg.mailArchive),
              ),
            ),
        ],
      ),
      body: CanvasFrame(
        child: Column(
          children: [
            const Divider(),
            if (!w.online) _Offline(w),
            if (loading && response == null) const LinearProgressIndicator(),
            if (failure != null)
              TextButton.icon(
                onPressed: read,
                icon: const Icon(Icons.refresh),
                label: Text(tr(Msg.mobileShellCouldNotLoad)),
              ),
            if (response != null) ...[
              Expanded(
                child: RefreshIndicator(
                  onRefresh: read,
                  child: ListView(
                    physics: const AlwaysScrollableScrollPhysics(),
                    padding: const EdgeInsets.fromLTRB(18, 14, 18, 20),
                    children: [
                      Wrap(
                        spacing: 9,
                        children: [
                          Text(
                            item['from'] == owner &&
                                    (phase == 'done' || phase == 'read')
                                ? tr(Msg.lettersReplied)
                                : signalLabel(phase),
                            style: context.sub.copyWith(
                              color: signalColor(context, phase),
                            ),
                          ),
                          if (item['channel'] == 'feishu')
                            Text(tr(Msg.lettersDeskFeishu), style: context.sub),
                          if (item['channel'] == 'web')
                            Text(
                              tr(Msg.mobileShellFromTheWeb),
                              style: context.sub,
                            ),
                          if (item.s('external').isNotEmpty)
                            Text(item.s('external'), style: context.sub),
                        ],
                      ),
                      const SizedBox(height: 9),
                      Text(
                        item.s('subject'),
                        style: context.heading.copyWith(fontSize: 21),
                      ),
                      if (reason.isNotEmpty)
                        Text(
                          reason,
                          style: context.sub.copyWith(color: context.amber),
                        ),
                      for (final (i, row) in rows.indexed) ...[
                        if (i > 0) const Divider(),
                        _MailBody(w, row),
                      ],
                      if (task != null)
                        _TaskLink(
                          w,
                          task,
                          read,
                          item['to'] == owner &&
                                  task.strings('sourceIds').contains(widget.id)
                              ? widget.id
                              : null,
                        ),
                    ],
                  ),
                ),
              ),
              if (!context.short ||
                  MediaQuery.viewInsetsOf(context).bottom == 0)
                Padding(
                  padding: const EdgeInsets.fromLTRB(18, 8, 18, 10),
                  child: Row(
                    children: [
                      if (reply) ...[
                        Expanded(
                          child: OutlinedButton(
                            onPressed: () => compose(false),
                            child: Text(tr(Msg.mobileShellNewMessage)),
                          ),
                        ),
                        const SizedBox(width: 9),
                      ],
                      Expanded(
                        child: FilledButton.icon(
                          onPressed: () => compose(reply),
                          icon: Icon(
                            reply ? Icons.reply_rounded : Icons.edit_square,
                            size: 18,
                          ),
                          label: Text(
                            reply
                                ? tr(Msg.mailReply)
                                : tr(Msg.mobileShellNewMessage),
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
            ] else
              const Spacer(),
          ],
        ),
      ),
    );
  }
}

class _MailBody extends StatelessWidget {
  const _MailBody(this.w, this.row);
  final MobileWorkspace w;
  final Data row;
  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 17),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              _mailAvatar(w, row.s('from'), size: 36),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      _address(w, row, 'from'),
                      style: context.heading.copyWith(fontSize: 14),
                    ),
                    Text(
                      '${tr(Msg.mobileShellTo)} ${_address(w, row, 'to')}',
                      style: context.sub,
                    ),
                  ],
                ),
              ),
              Text(timeOf(row.s('at')), style: context.sub),
              if (row.s('body').trim().isNotEmpty)
                IconButton(
                  tooltip: tr(Msg.exportExportFullText),
                  icon: const Icon(Icons.download_outlined, size: 20),
                  onPressed: () => showMailExport(
                    context,
                    subject: row.s('subject'),
                    body: row.s('body'),
                  ),
                ),
            ],
          ),
          const SizedBox(height: 14),
          MessageBody(row.s('body'), scrollTables: true),
          for (final attachment in row.rows('attachments'))
            _Entry(
              attachment.s('filename'),
              null,
              icon: Icons.attach_file,
              hint: fileSize(attachment.number('size')),
            ),
        ],
      ),
    );
  }
}

class _TaskLink extends StatefulWidget {
  const _TaskLink(this.w, this.mail, this.refresh, this.source);
  final MobileWorkspace w;
  final Data mail;
  final Future<void> Function() refresh;
  final String? source;
  @override
  State<_TaskLink> createState() => _TaskLinkState();
}

class _TaskLinkState extends State<_TaskLink> {
  bool busy = false;
  Future<void> open() async {
    final mail = widget.mail, w = widget.w;
    final id = widget.source ?? mail.strings('sourceIds').firstOrNull;
    if (id == null) return;
    setState(() => busy = true);
    final ok = await _tryAction(
      context,
      () => w.mail({
        'action': mail.yes('deliveryFailed') ? 'retry' : 'open',
        'owner': mail['owner'],
        'id': id,
      }),
    );
    if (!mounted) return;
    setState(() => busy = false);
    if (ok && !mail.yes('deliveryFailed')) {
      if (w.topic(mail.s('goalId')) == null) {
        toast(context, tr(Msg.mobileShellRefreshTasksFirst));
        return;
      }
      await _openGroup(
        context,
        w,
        mail.s('workbenchId'),
        task: mail.s('goalId'),
      );
    }
    if (mounted && ok) await widget.refresh();
  }

  @override
  Widget build(BuildContext context) {
    final mail = widget.mail, w = widget.w;
    final id = mail.s('goalId');
    final phase = mail.yes('unavailable')
        ? tr(Msg.mobileShellTaskUnavailable)
        : mail.yes('deliveryFailed')
        ? tr(Msg.mobileShellReplyNotDelivered)
        : mail['replyId'] != null
        ? tr(Msg.lettersReplied)
        : phaseText(goalPhase(w.card(id)));
    return _box(
      context,
      Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const SizedBox(height: 5),
          Text(
            '✉  ${w.owner(mail.s('workbenchId'))} · ${tr(Msg.mailTask)}',
            style: context.sub.copyWith(
              color: context.action,
              fontWeight: FontWeight.w600,
            ),
          ),
          const SizedBox(height: 7),
          Text(mail.s('title'), style: context.heading.copyWith(fontSize: 16)),
          Wrap(
            alignment: WrapAlignment.spaceBetween,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              Text(phase, style: context.sub.copyWith(color: context.action)),
              if (!mail.yes('unavailable'))
                TextButton(
                  onPressed: busy || !w.online ? null : open,
                  child: Text(
                    mail.yes('deliveryFailed')
                        ? tr(Msg.mailRetry)
                        : tr(Msg.mailOpenTask),
                  ),
                ),
            ],
          ),
          if (!mail.yes('hidden') &&
              mail.s('replyId').isNotEmpty &&
              !mail.yes('unavailable'))
            _MailTaskStrip(w, mail, onChange: widget.refresh),
        ],
      ),
      outline: true,
    );
  }
}

class _MailTaskStrip extends StatefulWidget {
  const _MailTaskStrip(this.w, this.mail, {this.onChange});
  final MobileWorkspace w;
  final Data mail;
  final Future<void> Function()? onChange;
  @override
  State<_MailTaskStrip> createState() => _MailTaskStripState();
}

class _MailTaskStripState extends State<_MailTaskStrip> {
  Timer? timer;
  bool busy = false;
  DateTime? get until => DateTime.tryParse(widget.mail.s('hideAt'));
  int get remaining => math.max(
    0,
    ((until?.difference(widget.w.hostNow).inMilliseconds ?? 0) / 1000).ceil(),
  );
  @override
  void initState() {
    super.initState();
    reset();
  }

  @override
  void didUpdateWidget(_MailTaskStrip old) {
    super.didUpdateWidget(old);
    if (old.mail['hideAt'] != widget.mail['hideAt'] ||
        old.mail['kept'] != widget.mail['kept']) {
      reset();
    }
  }

  void reset() {
    timer?.cancel();
    if (until == null || widget.mail.yes('kept') || widget.mail.yes('hidden')) {
      return;
    }
    timer = Timer.periodic(const Duration(seconds: 1), (t) {
      if (!mounted || !widget.w.live) {
        t.cancel();
        return;
      }
      if (!widget.w.foreground) return;
      if (remaining == 0) {
        t.cancel();
        if (widget.w.online) {
          unawaited(
            widget.w.refresh(force: true).then((_) {
              if (mounted) return widget.onChange?.call();
            }),
          );
        }
      }
      setState(() {});
    });
  }

  @override
  void dispose() {
    timer?.cancel();
    super.dispose();
  }

  Future<void> action(String kind) async {
    final mail = widget.mail,
        id = mail.strings('sourceIds').firstOrNull,
        w = widget.w;
    if (id == null || busy) return;
    if (kind == 'letter') {
      final ids = mail.strings('sourceIds');
      final selected = ids.length == 1
          ? id
          : await panel<String>(
              context,
              w,
              tr(Msg.mobileShellCombinedMail),
              (c) => [
                for (final (i, value) in ids.indexed)
                  _Entry(
                    '${tr(Msg.mobileShellOriginalMessage)} ${i + 1}',
                    () => Navigator.pop(c, value),
                    icon: Icons.mail_outline,
                  ),
              ],
            );
      if (mounted && selected != null) {
        await _letter(context, w, mail.s('owner'), selected);
      }
      return;
    }
    setState(() => busy = true);
    final ok = await _tryAction(
      context,
      () => w.mail({'action': kind, 'id': id, 'owner': mail.s('owner')}),
    );
    if (mounted) setState(() => busy = false);
    if (ok && mounted) await widget.onChange?.call();
  }

  @override
  Widget build(BuildContext context) {
    final mail = widget.mail;
    final enabled = widget.w.online && !busy;
    final value = remaining;
    final clock =
        '${(value ~/ 60).toString().padLeft(2, '0')}:${(value % 60).toString().padLeft(2, '0')}';
    final inLetter = widget.onChange != null;
    return Wrap(
      alignment: inLetter ? WrapAlignment.spaceBetween : WrapAlignment.center,
      crossAxisAlignment: WrapCrossAlignment.center,
      spacing: 2,
      children: [
        if (!inLetter)
          TextButton.icon(
            onPressed: () => action('letter'),
            icon: const Icon(Icons.mail_outline, size: 16),
            label: Text(
              tr(Msg.mailReturn),
              style: const TextStyle(fontSize: 12),
            ),
          ),
        if (mail.yes('kept'))
          Text(tr(Msg.mailKept), style: context.sub)
        else if (until != null && !mail.yes('hidden'))
          Tooltip(
            message: tr(Msg.mobileShellCancelAutoHide),
            child: TextButton(
              key: const Key('mail-keep'),
              onPressed: enabled ? () => action('keep') : null,
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                decoration: BoxDecoration(
                  color: context.fill,
                  borderRadius: BorderRadius.circular(18),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Flexible(
                      child: Text(
                        '$clock ${tr(Msg.mobileShellUntilHidden)}',
                        style: context.sub.copyWith(fontSize: 11.5),
                      ),
                    ),
                    const SizedBox(width: 4),
                    Icon(Icons.close, size: 14, color: context.quiet),
                  ],
                ),
              ),
            ),
          ),
        if (mail.s('replyId').isNotEmpty && !mail.yes('hidden'))
          TextButton(
            onPressed: enabled ? () => action('hide') : null,
            child: Text(tr(Msg.mailHide), style: const TextStyle(fontSize: 12)),
          ),
      ],
    );
  }
}

Widget _sourceCard(
  BuildContext context,
  MobileWorkspace w,
  Data mail,
  String input,
  String at,
) {
  final from = _address(w, mail, 'from');
  final title = w.task(mail.s('goalId')).s('mailSubject');
  final body = title.isNotEmpty && input.startsWith('$title\n')
      ? input.substring(title.length + 1)
      : input;
  return InkWell(
    onTap: () {
      if (mail.strings('sourceIds').isNotEmpty) {
        _letter(context, w, mail.s('owner'), mail.strings('sourceIds').first);
      }
    },
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Icon(Icons.mail_outline, color: context.action, size: 17),
            const SizedBox(width: 7),
            Expanded(
              child: Text(
                '${tr(Msg.mobileShellFrom)} $from${mail['owner'] == 'joi' ? ' · ${tr(Msg.mobileShellViaJoi)}' : ''}',
                style: context.sub.copyWith(color: context.action),
              ),
            ),
            Icon(Icons.chevron_right, size: 17, color: context.quiet),
          ],
        ),
        const SizedBox(height: 8),
        if (title.isNotEmpty && title != input)
          Text(title, style: context.heading.copyWith(fontSize: 15)),
        _content(context, body, at),
      ],
    ),
  );
}

Widget _miniMail(BuildContext context, MobileWorkspace w, Data mail) {
  final replies = mail.rows('replies');
  final phase = mail.s('phase');
  return InkWell(
    onTap: () => _letter(context, w, mail.s('from'), mail.s('id')),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Icon(Icons.mail_outline, color: context.action, size: 17),
            const SizedBox(width: 7),
            Expanded(
              child: Text(
                '${tr(Msg.mailInChat)} · ${_address(w, mail, 'to')}',
                style: context.sub.copyWith(
                  color: context.action,
                  fontWeight: FontWeight.w700,
                ),
              ),
            ),
            const Icon(Icons.chevron_right, size: 16),
          ],
        ),
        const SizedBox(height: 7),
        Text(
          _preview(mail.s('preview')),
          maxLines: 4,
          overflow: TextOverflow.ellipsis,
        ),
        for (final reply in replies) ...[
          const SizedBox(height: 7),
          const Divider(),
          const SizedBox(height: 7),
          Text(
            _preview(reply.s('preview')),
            maxLines: 4,
            overflow: TextOverflow.ellipsis,
          ),
        ],
        const SizedBox(height: 8),
        _foot(
          context,
          mail.s('at'),
          child: Text(
            replies.isEmpty ? signalLabel(phase) : tr(Msg.mailContext),
            style: context.sub.copyWith(color: context.action),
          ),
        ),
      ],
    ),
  );
}
