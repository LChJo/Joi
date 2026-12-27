part of 'mobile_shell.dart';

class _SelectedFiles extends StatelessWidget {
  const _SelectedFiles(this.draft, this.onChange);
  final MobileDraft draft;
  final VoidCallback? onChange;
  @override
  Widget build(BuildContext context) => Column(
    children: [
      for (final file in draft.files)
        Row(
          children: [
            Icon(
              Icons.insert_drive_file_outlined,
              size: 18,
              color: context.action,
            ),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                file.name,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: context.sub.copyWith(color: context.ink),
              ),
            ),
            Text(fileSize(file.size), style: context.sub),
            IconButton(
              tooltip: tr(Msg.mobileShellRemoveAttachment),
              onPressed: onChange == null
                  ? null
                  : () {
                      draft.files.remove(file);
                      onChange!();
                    },
              icon: const Icon(Icons.clear_rounded, size: 17),
            ),
          ],
        ),
    ],
  );
}

Future<bool> _attach(
  BuildContext context,
  MobileWorkspace w,
  MobileDraft draft, {
  required bool mail,
}) async {
  final paste = await panel<bool>(
    context,
    w,
    tr(Msg.mailAddFiles),
    (c) => [
      _Entry(
        tr(Msg.mobileShellChooseFiles),
        () => Navigator.pop(c, false),
        icon: Icons.folder_open,
      ),
      _Entry(
        tr(Msg.mobileShellPasteAttachment),
        () => Navigator.pop(c, true),
        icon: Icons.content_paste_rounded,
      ),
      if (mail) Text(tr(Msg.mobileShellUpTo8MiBInTotal), style: c.sub),
    ],
  );
  if (paste == null || !context.mounted) return false;
  try {
    final files = await Attachment.choose(
      paste: paste,
      remaining: mail ? mailFileLimit - draft.total : null,
    );
    if (!context.mounted || !w.live) return false;
    if (files.isEmpty) {
      if (paste) {
        toast(context, tr(Msg.mobileShellNoAvailableAttachmentsOnTheClipboard));
      }
      return false;
    }
    if (!draft.append(files, mail: mail)) {
      throw const RemoteActionFailure('mail_attachments_too_large');
    }
    return true;
  } catch (e) {
    if (context.mounted) {
      final large =
          e is PlatformException && e.code == 'mail_attachments_too_large' ||
          e is RemoteActionFailure && e.code == 'mail_attachments_too_large';
      toast(
        context,
        large
            ? tr(Msg.mobileShellAttachmentsMustTotal8MBOrLess)
            : tr(Msg.mobileShellChooseTheAttachmentAgain),
      );
    }
    return false;
  }
}

Future<_MailTarget?> _compose(
  BuildContext context,
  MobileWorkspace w,
  String owner, {
  Data? draft,
  Data? reply,
  MobileLetter? local,
}) {
  final initial =
      local ??
      MobileLetter(draft?.s('from') ?? owner, saved: draft, reply: reply);
  return openPage<_MailTarget>(context, w, (_) => _Compose(w, initial));
}

class _Compose extends StatefulWidget {
  const _Compose(this.w, this.initial);
  final MobileWorkspace w;
  final MobileLetter initial;
  @override
  State<_Compose> createState() => _ComposeState();
}

class _ComposeState extends State<_Compose> {
  MobileWorkspace get w => widget.w;
  late MobileLetter value = widget.initial;
  MobileDraft get draft => value.draft;
  final subject = TextEditingController(), body = TextEditingController();
  final temporary = <String, MobileLetter>{};
  final scroll = ScrollController();
  bool busy = false, confirming = false;
  String notice = '';
  bool get frozen => busy || value.uncertain;
  bool get ready =>
      w.online &&
      !frozen &&
      draft.to.isNotEmpty &&
      draft.to != value.from &&
      value.subject.trim().isNotEmpty &&
      draft.text.trim().isNotEmpty &&
      body.value.composing.isCollapsed &&
      subject.value.composing.isCollapsed;
  @override
  void initState() {
    super.initState();
    temporary[value.from] = value;
    bind();
  }

  void bind() {
    subject.text = value.subject;
    body.text = draft.text;
    notice = value.uncertain
        ? tr(Msg.mobileShellCheckDeliveryBeforeTryingAgain)
        : '';
  }

  void edit() {
    setState(() {
      value.dirty = true;
      notice = '';
    });
  }

  @override
  void dispose() {
    scroll.dispose();
    subject.dispose();
    body.dispose();
    super.dispose();
  }

  void retain(MobileLetter message) {
    if (message.dirty || message.uncertain) {
      w.letterDrafts[message.id] = message;
    }
  }

  Future<void> choose(bool sender) async {
    final id = await _chooseOwner(
      context,
      w,
      selected: sender ? value.from : draft.to,
      exclude: sender ? '' : value.from,
      label: sender ? tr(Msg.mailFrom) : tr(Msg.mailRecipient),
    );
    if (!mounted || id == null || frozen) return;
    if (sender) {
      if (id == value.from) return;
      retain(value);
      setState(() {
        value = temporary.putIfAbsent(id, () => MobileLetter(id));
        bind();
      });
    } else if (id != draft.to) {
      draft.to = id;
      edit();
    }
  }

  void close([String? folder]) {
    if (!mounted) return;
    w.changed();
    Navigator.pop<_MailTarget>(
      context,
      folder == null ? null : (owner: value.from, folder: folder),
    );
  }

  void done(String folder) {
    w.letterDrafts.remove(value.id);
    close(folder);
  }

  Future<void> remove({bool confirmed = false}) async {
    if (!confirmed) {
      final ok = await panel<bool>(
        context,
        w,
        tr(Msg.mobileShellDiscardDraft),
        (c) => [
          Text(value.subject, style: c.sub),
          TextButton(
            onPressed: () => Navigator.pop(c, true),
            child: Text(
              tr(Msg.mailDiscard),
              style: TextStyle(color: c.colors.error),
            ),
          ),
        ],
      );
      if (ok != true || !mounted) return;
    }
    if (value.persisted) {
      setState(() => busy = true);
      final ok = await _tryAction(
        context,
        () =>
            w.mail({'action': 'discard', 'owner': value.from, 'id': value.id}),
      );
      if (!mounted) return;
      setState(() => busy = false);
      if (!ok) return;
    }
    done('drafts');
  }

  Future<void> back() async {
    if (busy || confirming) return;
    FocusScope.of(context).unfocus();
    if (value.uncertain) {
      retain(value);
      close('drafts');
      return;
    }
    if (!value.dirty) {
      close();
      return;
    }
    confirming = true;
    final choice = await panel<String>(
      context,
      w,
      tr(Msg.mobileShellKeepThisMessage),
      (c) => [
        _Entry(
          tr(Msg.mobileShellSaveDraft),
          () => Navigator.pop(c, 'save'),
          icon: Icons.drafts_outlined,
          hint: w.online
              ? w.owner(value.from)
              : tr(Msg.mobileShellKeptForThisSessionSendAfterReconnecting),
        ),
        _Entry(
          value.persisted
              ? tr(Msg.automationDiscardChanges)
              : tr(Msg.mailDiscard),
          () => Navigator.pop(c, 'discard'),
          icon: Icons.delete_outline,
          destructive: true,
        ),
        _Entry(
          tr(Msg.automationContinueEditing),
          () => Navigator.pop(c, 'cancel'),
          icon: Icons.edit_outlined,
        ),
      ],
    );
    confirming = false;
    if (!mounted) return;
    if (choice == 'save') await save(false);
    if (choice == 'discard') done('drafts');
  }

  Future<void> verify() async {
    if (!w.online || busy) return;
    setState(() => busy = true);
    try {
      final found = await w.remote.mobile('mail.get', {
        'owner': value.from,
        'id': value.id,
      });
      final letter = found.obj('letter');
      if (letter['from'] == value.from && letter['id'] == value.id) {
        if (!mounted) return;
        done('sent');
        unawaited(w.reload());
        return;
      }
      if (mounted) {
        setState(() => notice = tr(Msg.mobileShellCheckDeliveryAgain));
      }
    } catch (e) {
      if (!mounted) return;
      if (e is RemoteActionFailure && e.code == 'mail_unavailable') {
        setState(() {
          value.uncertain = false;
          notice = tr(Msg.mobileShellNotFoundInSentYouCanRetryNow);
        });
      } else {
        setState(() => notice = problem(e));
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> save(bool send) async {
    if (frozen || send && !ready) return;
    if (!w.online) {
      retain(value);
      close('drafts');
      return;
    }
    setState(() {
      busy = true;
      notice = '';
    });
    bool requested = false;
    try {
      final ids = await draft.upload(w.remote, mail: true);
      if (!mounted || !w.live) return;
      requested = true;
      await w.mail({
        'action': send ? 'send' : 'draft',
        'id': value.id,
        'from': value.from,
        'to': draft.to,
        'subject': value.subject,
        'body': draft.text,
        if (value.replyTo.isNotEmpty) 'replyTo': value.replyTo,
        if (ids.isNotEmpty) 'attachmentIds': ids,
      }, refreshAfter: false);
      if (!mounted || !w.live) return;
      done(send ? 'sent' : 'drafts');
      unawaited(w.reload());
    } catch (e) {
      if (!mounted) return;
      value.uncertain =
          send &&
          requested &&
          (e is! RemoteActionFailure || e.code == 'remote_command_failed');
      setState(() => notice = problem(e));
      if (value.uncertain) {
        setState(() => busy = false);
        await verify();
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Widget address(BuildContext c, bool sender) {
    final id = sender ? value.from : draft.to;
    final editable =
        !frozen && value.replyTo.isEmpty && (!sender || !value.persisted);
    return InkWell(
      key: Key(sender ? 'mail-from' : 'mail-to'),
      onTap: editable ? () => choose(sender) : null,
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 58),
        child: Row(
          children: [
            SizedBox(
              width: c.narrow ? 72 : 64,
              child: Text(
                sender ? tr(Msg.mailFrom) : tr(Msg.mailRecipient),
                style: c.sub,
              ),
            ),
            if (id.isNotEmpty) ...[
              RoomAvatar(w, id, size: 31),
              const SizedBox(width: 8),
            ],
            Expanded(
              child: Text(
                id.isNotEmpty
                    ? w.owner(id)
                    : tr(Msg.mobileShellSelectJoiOrAGroup),
                style: c.heading.copyWith(fontSize: 14.5),
              ),
            ),
            if (editable) Icon(Icons.expand_more, color: c.quiet, size: 18),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final keyboard = MediaQuery.viewInsetsOf(context).bottom > 0;
    final hideActions = context.short && keyboard;
    return PopScope<_MailTarget>(
      canPop: false,
      onPopInvokedWithResult: (popped, _) {
        if (!popped) unawaited(back());
      },
      child: Scaffold(
        appBar: AppBar(
          leading: BackButton(onPressed: back),
          title: Text(
            value.replyTo.isEmpty ? tr(Msg.lettersCompose) : tr(Msg.mailReply),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
          actions: [
            Padding(
              padding: const EdgeInsets.only(right: 12),
              child: value.uncertain
                  ? TextButton(
                      onPressed: w.online && !busy ? verify : null,
                      child: Text(tr(Msg.mobileShellCheckDelivery)),
                    )
                  : ChipButton(
                      tr(Msg.remoteSend),
                      ready ? () => save(true) : null,
                      primary: ready,
                      icon: Icons.send_outlined,
                    ),
            ),
          ],
        ),
        body: CanvasFrame(
          child: Column(
            children: [
              const Divider(),
              if (busy) const LinearProgressIndicator(),
              Expanded(
                child: ListView(
                  controller: scroll,
                  padding: const EdgeInsets.symmetric(horizontal: 18),
                  children: [
                    if (notice.isNotEmpty)
                      Padding(
                        padding: const EdgeInsets.symmetric(vertical: 9),
                        child: Text(
                          notice,
                          style: context.sub.copyWith(color: context.amber),
                        ),
                      ),
                    if (!w.online) _Offline(w),
                    address(context, true),
                    const Divider(),
                    address(context, false),
                    const Divider(),
                    Row(
                      children:
                          [
                                SizedBox(
                                  width: context.narrow ? 72 : 64,
                                  child: Text(
                                    tr(Msg.mailSubject),
                                    style: context.sub,
                                  ),
                                ),
                                Expanded(
                                  child: TextField(
                                    key: const Key('mail-subject'),
                                    controller: subject,
                                    readOnly: frozen,
                                    onChanged: (s) {
                                      value.subject = s;
                                      edit();
                                    },
                                    textInputAction: TextInputAction.next,
                                    decoration: InputDecoration.collapsed(
                                      hintText: tr(
                                        Msg.mobileShellWhatDoYouNeed,
                                      ),
                                    ),
                                  ),
                                ),
                              ]
                              .map(
                                (child) => child is Expanded
                                    ? child
                                    : Padding(
                                        padding: const EdgeInsets.symmetric(
                                          vertical: 18,
                                        ),
                                        child: child,
                                      ),
                              )
                              .toList(),
                    ),
                    const Divider(),
                    const SizedBox(height: 15),
                    TextField(
                      key: const Key('mail-body'),
                      controller: body,
                      readOnly: frozen,
                      minLines: context.short ? 3 : 7,
                      maxLines: null,
                      keyboardType: TextInputType.multiline,
                      decoration: InputDecoration.collapsed(
                        hintText: tr(
                          Msg.mobileShellDescribeYourRequestContextAndExpectedOutcome,
                        ),
                      ),
                      onChanged: (s) {
                        draft.text = s;
                        edit();
                      },
                    ),
                    _SelectedFiles(draft, frozen ? null : edit),
                    const SizedBox(height: 18),
                  ],
                ),
              ),
              if (!hideActions) ...[
                const Divider(),
                Padding(
                  padding: const EdgeInsets.fromLTRB(12, 5, 9, 5),
                  child: Row(
                    children: [
                      Expanded(
                        child: Row(
                          children: [
                            if (w.has('upload'))
                              Flexible(
                                child: TextButton.icon(
                                  key: const Key('mail-attach'),
                                  onPressed: frozen
                                      ? null
                                      : () async {
                                          if (await _attach(
                                                context,
                                                w,
                                                draft,
                                                mail: true,
                                              ) &&
                                              mounted) {
                                            edit();
                                            WidgetsBinding.instance
                                                .addPostFrameCallback((_) {
                                                  if (scroll.hasClients) {
                                                    scroll.jumpTo(
                                                      scroll
                                                          .position
                                                          .maxScrollExtent,
                                                    );
                                                  }
                                                });
                                          }
                                        },
                                  icon: const Icon(Icons.attach_file, size: 17),
                                  label: Text(
                                    tr(Msg.mailAddFiles),
                                    style: const TextStyle(fontSize: 13),
                                  ),
                                ),
                              ),
                            Expanded(
                              child: Text(
                                draft.total == 0
                                    ? tr(Msg.mobileShellUpTo8MiBInTotal)
                                    : '${fileSize(draft.total)} / 8 MiB',
                                style: context.sub,
                              ),
                            ),
                          ],
                        ),
                      ),
                      IconButton(
                        tooltip: tr(Msg.mailDiscard),
                        onPressed: frozen ? null : remove,
                        icon: Icon(
                          Icons.delete_outline,
                          color: context.quiet,
                          size: 20,
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}
