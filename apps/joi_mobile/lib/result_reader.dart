import 'i18n.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'remote_controller.dart';
import 'connection_diagnostics_view.dart';
import 'message_body.dart';
import 'result_export.dart';
import 'result_history.dart';
import 'user_question_card.dart';

class ResultReaderPage extends StatefulWidget {
  const ResultReaderPage({
    super.key,
    required this.controller,
    required RemoteGoalCard this.goal,
    this.resultId,
    this.fromHistory = false,
    this.header,
    this.heading,
    this.service,
  }) : reply = null;

  const ResultReaderPage.reply({
    super.key,
    required this.controller,
    required String body,
    this.service,
  }) : reply = body,
       goal = null,
       resultId = null,
       header = null,
       heading = null,
       fromHistory = false;

  final RemoteController controller;
  final RemoteGoalCard? goal;
  final String? reply;
  final String? resultId;
  final bool fromHistory;
  final Widget? header;
  final String? heading;
  final ResultExportService? service;
  @override
  State<ResultReaderPage> createState() => _ResultReaderPageState();
}

class _ResultReaderPageState extends State<ResultReaderPage> {
  late final ResultExportService _service =
      widget.service ?? ResultExportService();
  String? _body;
  Object? _error;
  bool _menu = false;
  bool _loading = false;
  @override
  void initState() {
    super.initState();
    _body = widget.reply;
    if (_body == null) _load();
  }

  Future<void> _load() async {
    final goal = widget.goal;
    if (goal == null || _loading) return;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final resultId = widget.resultId ?? goal.resultId;
      final detail = await widget.controller.read(
        resultId == null ? 'goal.get' : 'goal.result',
        goalId: goal.goalId,
        resultId: resultId,
      );
      final String body;
      if (resultId == null) {
        body = resultBody(detail);
      } else {
        final value = detail['body'];
        if (value is! String ||
            value.trim().isEmpty ||
            detail['resultId'] != resultId ||
            detail['goalId'] != goal.goalId) {
          throw StateError('remote_read_invalid');
        }
        body = value;
      }
      if (mounted) setState(() => _body = body);
    } catch (_) {
      if (mounted) {
        setState(
          () => _error = UiNotice(Msg.mobileCouldNotLoadTheFullResultGoBackAnd),
        );
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) =>
      LocalizedView(builder: (context) => _reader(context, widget.goal));

  Widget _reader(BuildContext context, RemoteGoalCard? goal) => PopScope(
    canPop: !_menu,
    onPopInvokedWithResult: (didPop, _) {
      if (!didPop && _menu) setState(() => _menu = false);
    },
    child: Scaffold(
      appBar: AppBar(
        leading: widget.fromHistory && widget.header == null
            ? IconButton(
                tooltip: tr(Msg.homeBackToResultHistory),
                icon: const Icon(Icons.arrow_back),
                onPressed: () => Navigator.maybePop(context),
              )
            : null,
        title: Text(
          goal == null
              ? 'Joi · ${tr(Msg.deskReplyKind)}'
              : widget.heading ??
                    (!widget.fromHistory && goal.needsContinuationDecision
                        ? tr(Msg.homeCurrentResult)
                        : tr(Msg.mobileViewFullText)),
        ),
        actions: [
          if (goal != null)
            AnimatedBuilder(
              animation: widget.controller,
              builder: (context, _) =>
                  !widget.fromHistory &&
                      widget.controller.state.supportsResultHistory
                  ? IconButton(
                      tooltip: tr(Msg.homeResultHistory),
                      icon: const Icon(Icons.history),
                      onPressed: () {
                        Navigator.push(
                          context,
                          MaterialPageRoute(
                            builder: (_) => ResultHistoryPage(
                              controller: widget.controller,
                              goal: goal,
                              service: _service,
                            ),
                          ),
                        );
                      },
                    )
                  : const SizedBox.shrink(),
            ),
          if (widget.header == null)
            ConnectionDiagnosticsButton(controller: widget.controller),
        ],
      ),
      body: Stack(
        children: [
          ListView(
            padding: const EdgeInsets.fromLTRB(20, 20, 20, 180),
            children: [
              if (widget.header != null) widget.header!,
              if (_error != null) ...[
                Text(noticeText(_error!)),
                TextButton(
                  onPressed: _loading ? null : _load,
                  child: Text(tr(Msg.commonRetry)),
                ),
              ] else if (_body == null)
                const LinearProgressIndicator()
              else
                MessageBody(
                  _body!,
                  scrollTables: goal == null || widget.header != null,
                ),
              if (!widget.fromHistory && goal != null)
                GoalRequirementHistory(entries: goal.requirementHistory),
            ],
          ),
          if (_menu)
            Positioned.fill(
              child: GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: () => setState(() => _menu = false),
              ),
            ),
          Positioned(
            key: const ValueKey('result-export-actions'),
            right: 20,
            bottom: 20,
            left: 20,
            child: SafeArea(
              child: _ExportActions(
                title: widget.goal?.title ?? 'Joi',
                body: _body,
                service: _service,
                expanded: _menu,
                onExpanded: (value) => setState(() => _menu = value),
              ),
            ),
          ),
        ],
      ),
    ),
  );
}

Future<void> showMailExport(
  BuildContext context, {
  required String subject,
  required String body,
}) {
  final service = ResultExportService();
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    showDragHandle: true,
    builder: (context) => SafeArea(
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(20, 0, 20, 20),
        child: _ExportActions(
          title: subject,
          body: body,
          service: service,
          expanded: true,
        ),
      ),
    ),
  );
}

class _ExportActions extends StatefulWidget {
  const _ExportActions({
    required this.title,
    required this.body,
    required this.service,
    required this.expanded,
    this.onExpanded,
  });
  final String title;
  final String? body;
  final ResultExportService service;
  final bool expanded;
  final ValueChanged<bool>? onExpanded;

  @override
  State<_ExportActions> createState() => _ExportActionsState();
}

class _ExportActionsState extends State<_ExportActions> {
  bool _busy = false;
  Object _notice = '';
  SavedResult? _saved;

  Future<void> _export(String format) async {
    final body = widget.body;
    if (_busy || body == null) return;
    widget.onExpanded?.call(false);
    setState(() {
      _busy = true;
      _saved = null;
      _notice = UiNotice(Msg.exportProcessing);
    });
    try {
      if (format == 'copy') {
        await Clipboard.setData(ClipboardData(text: body));
        if (mounted) {
          setState(() => _notice = UiNotice(Msg.exportFullTextCopied));
        }
      } else {
        final saved = await widget.service.export(
          widget.title,
          body,
          format,
          (message) {
            if (mounted) setState(() => _notice = message);
          },
          localizedProgress: (message) {
            if (mounted) setState(() => _notice = message);
          },
        );
        if (mounted) {
          setState(() {
            _saved = saved;
            _notice = UiNotice(Msg.mobileValueFilesSavedToValue, {
              'p0': (saved.count).toString(),
              'p1': (saved.location).toString(),
            });
          });
        }
      }
    } on ResultExportException catch (error) {
      if (mounted) setState(() => _notice = productNotice(error.message));
    } catch (_) {
      if (mounted) {
        setState(
          () => _notice = UiNotice(
            Msg.mobileExportDidNotCompleteOrWasCanceledTryAgain,
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final sheet = widget.onExpanded == null;
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: sheet
          ? CrossAxisAlignment.stretch
          : CrossAxisAlignment.end,
      children: [
        if (noticeText(_notice).isNotEmpty)
          Material(
            borderRadius: BorderRadius.circular(8),
            child: Padding(
              padding: const EdgeInsets.all(8),
              child: Text(noticeText(_notice)),
            ),
          ),
        if (_saved != null)
          TextButton(
            onPressed: () async {
              final opened = await widget.service.store
                  .open(_saved!.id)
                  .catchError((_) => false);
              if (!opened && mounted) {
                setState(
                  () => _notice = UiNotice(
                    Msg.mobileFilesSavedButCouldNotBeOpenedFindThem,
                  ),
                );
              }
            },
            child: Text(tr(Msg.commonOpen)),
          ),
        if (widget.expanded)
          for (final (format, label) in const [
            ('copy', Msg.exportCopyFullText),
            ('md', Msg.exportExportMd),
            ('pdf', Msg.exportExportPdf),
            ('png', Msg.exportExportPng),
          ])
            FilledButton(
              onPressed: _busy ? null : () => _export(format),
              child: Text(tr(label)),
            ),
        if (!sheet)
          IconButton.filled(
            tooltip: tr(Msg.exportExportFullText),
            onPressed: widget.body == null || _busy
                ? null
                : () {
                    setState(() {
                      _notice = '';
                      _saved = null;
                    });
                    widget.onExpanded?.call(!widget.expanded);
                  },
            icon: _busy
                ? const SizedBox(
                    width: 22,
                    height: 22,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  )
                : const Icon(Icons.download_outlined),
          ),
      ],
    );
  }
}
