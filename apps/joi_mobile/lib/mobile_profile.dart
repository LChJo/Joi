part of 'mobile_shell.dart';

void _editProfile(BuildContext context, MobileWorkspace w, Data group) {
  panel<void>(
    context,
    w,
    tr(Msg.deskEditGroup),
    (_) => [_ProfileEditor(w, group)],
  );
}

class _ProfileEditor extends StatefulWidget {
  const _ProfileEditor(this.w, this.group);
  final MobileWorkspace w;
  final Data group;
  @override
  State<_ProfileEditor> createState() => _ProfileEditorState();
}

class _ProfileEditorState extends State<_ProfileEditor> {
  late String name = widget.group.s('fullName', widget.group.s('name'));
  late String scope = widget.group.s('scopeSummary');
  late final files = widget.group
      .rows('profileAttachments')
      .map(Attachment.saved)
      .toList();
  bool changedFiles = false, busy = false;
  String? error;

  Future<void> pick([int? index]) async {
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final picked = await Attachment.choose();
      if (!mounted || picked.isEmpty) return;
      if (index == null) {
        files.addAll(picked);
      } else {
        files.replaceRange(index, index + 1, picked);
      }
      changedFiles = true;
    } catch (_) {
      error = tr(Msg.deskGroupUploadFailed);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> save() async {
    final w = widget.w;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final ids = <String>[];
      if (changedFiles) {
        for (final file in files) {
          if (!mounted || !w.live || !w.online) {
            throw StateError('joi_remote_not_ready');
          }
          ids.add(await file.upload(w.remote, purpose: 'profile'));
        }
      }
      if (!mounted) return;
      await w.perform('profile.save', {
        'workbenchId': widget.group.s('workbenchId'),
        'name': name.trim(),
        'scopeSummary': scope.trim(),
        if (changedFiles) 'profileAttachmentIds': ids,
      });
      if (mounted) Navigator.pop(context);
    } catch (e) {
      if (mounted) {
        setState(() {
          busy = false;
          error = switch (e) {
            RemoteActionFailure(code: 'group_attachment_invalid') => tr(
              Msg.deskGroupFileInvalid,
            ),
            RemoteActionFailure(code: 'workbench_scope_invalid') => tr(
              Msg.deskGroupScopeLong,
            ),
            _ => problem(e),
          };
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      TextFormField(
        initialValue: name,
        enabled: !busy,
        decoration: InputDecoration(labelText: tr(Msg.deskGroupName)),
        onChanged: (value) => setState(() => name = value),
      ),
      const SizedBox(height: 12),
      TextFormField(
        key: const Key('group-scope'),
        initialValue: scope,
        enabled: !busy,
        minLines: 3,
        maxLines: 8,
        decoration: InputDecoration(hintText: tr(Msg.deskGroupProfileHint)),
        onChanged: (value) => scope = value,
      ),
      _section(context, tr(Msg.chatAttachments)),
      for (final (index, file) in files.indexed)
        Row(
          children: [
            Expanded(child: Text(file.name)),
            IconButton(
              tooltip: tr(Msg.deskGroupFileReplace, {'name': file.name}),
              onPressed: busy ? null : () => pick(index),
              icon: const Icon(Icons.swap_horiz),
            ),
            IconButton(
              tooltip: tr(Msg.deskGroupFileDelete, {'name': file.name}),
              onPressed: busy
                  ? null
                  : () => setState(() {
                      files.removeAt(index);
                      changedFiles = true;
                    }),
              icon: const Icon(Icons.delete_outline),
            ),
          ],
        ),
      TextButton.icon(
        onPressed: busy ? null : () => pick(),
        icon: const Icon(Icons.attach_file),
        label: Text(tr(Msg.chatAddFiles)),
      ),
      if (error case final message?)
        Semantics(
          liveRegion: true,
          child: Text(message, style: TextStyle(color: context.colors.error)),
        ),
      FilledButton(
        onPressed: busy || name.trim().isEmpty ? null : save,
        child: Text(tr(busy ? Msg.deskBusy : Msg.lettersSave)),
      ),
    ],
  );
}
