import 'package:flutter/material.dart';

import 'i18n.dart';
import 'remote_controller.dart';

List<Map<String, dynamic>> _rows(Object? value) =>
    (value is List ? value : const [])
        .whereType<Map<String, dynamic>>()
        .toList();

class WorkspaceWaitFacts extends StatelessWidget {
  const WorkspaceWaitFacts({super.key, required this.wait});
  final Map<String, dynamic> wait;

  @override
  Widget build(BuildContext context) {
    final since = DateTime.tryParse(wait['waitingSince'] as String? ?? '');
    final elapsed = since == null
        ? '—'
        : DateTime.now()
              .difference(since)
              .inMinutes
              .clamp(0, 1 << 31)
              .toString();
    final blockers = _rows(wait['blockers']);
    final last = DateTime.tryParse(wait['lastProgressAt'] as String? ?? '');
    final count = wait['blockerCount'] as int? ?? blockers.length;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          [
            tr(
              wait['reason'] == 'WORKSPACE_WRITE'
                  ? Msg.homeWaitingToWrite
                  : Msg.homeWaitingForWorkspaceReadAccess,
            ),
            tr(Msg.homeWorkspaceWaitElapsed, {'minutes': elapsed}),
            if (wait['queuePosition'] case final int position)
              tr(Msg.homeWorkspaceWaitPosition, {'position': '$position'}),
          ].join(' · '),
        ),
        for (final blocker in blockers)
          Text(
            [
              tr(Msg.homeWorkspaceBlockedBy, {
                'title':
                    blocker['title'] as String? ??
                    tr(Msg.homeWorkspaceAnotherTask),
              }),
              if (blocker['kind'] == 'QUARANTINE')
                tr(Msg.homeWorkspaceQuarantined),
            ].join(' · '),
          ),
        if (count > blockers.length)
          Text(
            tr(Msg.homeWorkspaceMoreBlockers, {
              'count': '${count - blockers.length}',
            }),
          ),
        Text(
          last == null
              ? tr(Msg.homeWorkspaceProgressUnavailable)
              : tr(Msg.homeWorkspaceLastProgress, {'time': formatUiDate(last)}),
        ),
      ],
    );
  }
}

class GoalProgressFacts extends StatelessWidget {
  const GoalProgressFacts({
    super.key,
    required this.progress,
    required this.controller,
    required this.goalId,
  });
  final RemoteController controller;
  final String goalId;
  final Map<String, dynamic> progress;

  @override
  Widget build(BuildContext context) {
    final turns = _rows(progress['recentTurns']);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const Divider(height: 32),
        Text(
          tr(Msg.homeJoiProgressTitle),
          style: Theme.of(context).textTheme.titleLarge,
        ),
        if (progress['turnCount'] case final int count)
          Text(
            tr(Msg.homeJoiProgressCounts, {
              'turns': '$count',
              'reviews': '${progress['reviewCount'] ?? 0}',
            }),
          ),
        if (DateTime.tryParse(progress['updatedAt'] as String? ?? '')
            case final DateTime updated)
          Text('${tr(Msg.homeJoiProgressUpdated)}: ${formatUiDate(updated)}'),
        for (final wait in _rows(progress['workspaceWaits']))
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 6),
            child: WorkspaceWaitFacts(wait: wait),
          ),
        Text(tr(Msg.homeJoiProgressRecent)),
        if (turns.isEmpty) Text(tr(Msg.homeJoiProgressNoTurns)),
        for (final turn in turns)
          _TurnFacts(key: ValueKey(turn['turnId']), turn: turn),
        if ((progress['turnCount'] as int? ?? 0) > turns.length)
          Text(tr(Msg.homeJoiProgressRecentLimit)),
        ListenableBuilder(
          listenable: controller,
          builder: (context, _) => !controller.state.supportsGoalTurns
              ? const SizedBox.shrink()
              : TextButton.icon(
                  onPressed:
                      controller.state.connection !=
                          RemoteConnectionState.connected
                      ? null
                      : () => Navigator.push(
                          context,
                          MaterialPageRoute(
                            builder: (_) => GoalTurnHistoryPage(
                              controller: controller,
                              goalId: goalId,
                            ),
                          ),
                        ),
                  icon: const Icon(Icons.history),
                  label: Text(tr(Msg.homeJoiProgressAllTurns)),
                ),
        ),
      ],
    );
  }
}

class _TurnFacts extends StatelessWidget {
  const _TurnFacts({super.key, required this.turn});
  final Map<String, dynamic> turn;

  @override
  Widget build(BuildContext context) {
    final summary = turn['summary'] as Map<String, dynamic>?;
    final started = DateTime.tryParse(turn['startedAt'] as String? ?? '');
    return ExpansionTile(
      title: Text(
        tr(switch (turn['stage']) {
          'PLANNING' => Msg.homeJoiProgressPlanning,
          'FINALIZING' => Msg.homeJoiProgressFinalizing,
          'REVIEWING' => Msg.homeJoiProgressReviewing,
          'RECOVERING' => Msg.homeJoiProgressRecovery,
          _ => Msg.homeUnknown,
        }),
      ),
      subtitle: Text(
        [
          tr(switch (turn['status']) {
            'PENDING' => Msg.homeJoiProgressQueued,
            'RUNNING' => Msg.homeJoiProgressRunning,
            'WAITING' => Msg.homeJoiProgressTurnWaiting,
            'COMPLETED' => Msg.homeJoiProgressTurnCompleted,
            'ABORTED' => Msg.homeJoiProgressTurnAborted,
            'FAILED' => Msg.homeJoiProgressTurnFailed,
            _ => Msg.homeUnknown,
          }),
          if (started != null) formatUiDate(started),
        ].join(' · '),
      ),
      expandedCrossAxisAlignment: CrossAxisAlignment.start,
      childrenPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
      children: [
        if (turn['status'] == 'FAILED' &&
            turn['failureReasonCode'] ==
                'goal_independent_review_assignment_invalid')
          Text(tr(Msg.homeJoiProgressIndependentReviewInvalid)),
        if (turn['status'] == 'FAILED' &&
            turn['failureReasonCode'] == 'goal_requirements_reply_unassigned')
          Text(tr(Msg.homeJoiProgressReplyUnassigned)),
        if (summary == null)
          Text(tr(Msg.homeJoiProgressTurnSummaryUnavailable))
        else ...[
          if (summary['outcome'] == null &&
              ![
                'plannedWork',
                'dispatchAttempts',
                'evidenceReads',
                'decisions',
                'directions',
                'fogDispositions',
              ].any((field) => (summary[field] as int? ?? 0) > 0))
            Text(tr(Msg.homeJoiProgressTurnSummaryNoFacts)),
          if (summary['outcome'] case final String outcome)
            Text(
              tr(switch (outcome) {
                'DIRECT_ANSWER' => Msg.homeJoiProgressOutcomeDirect,
                'TEAM_READY' => Msg.homeJoiProgressOutcomeTeamReady,
                'RESULT_SYNTHESIZED' => Msg.homeJoiProgressOutcomeSynthesized,
                'RESULT_CONTINUE' => Msg.homeJoiProgressOutcomeContinue,
                'RESULT_BLOCKED' => Msg.homeJoiProgressOutcomeBlocked,
                _ => Msg.homeUnknown,
              }),
            ),
          for (final (field, label) in const [
            ('plannedWork', Msg.homeJoiProgressSummaryPlanned),
            ('dispatchAttempts', Msg.homeJoiProgressSummaryDispatches),
            ('evidenceReads', Msg.homeJoiProgressSummaryReads),
            ('decisions', Msg.homeJoiProgressSummaryDecisions),
            ('directions', Msg.homeJoiProgressSummaryDirections),
            ('fogDispositions', Msg.homeJoiProgressSummaryFog),
          ])
            if (summary[field] case final int count)
              Text('${tr(label)}: $count'),
          for (final field in ['workTitles', 'decisionSummaries'])
            for (final title
                in (summary[field] as List? ?? []).whereType<String>())
              Text(title),
        ],
      ],
    );
  }
}

class LeaderModelFacts extends StatelessWidget {
  const LeaderModelFacts({super.key, required this.model});
  final Map<String, dynamic> model;

  @override
  Widget build(BuildContext context) => Text(
    [
      tr(Msg.settingsLeaderModels),
      if (model['name'] case final String name) name,
      if (model['model'] case final String id) id,
      if (model['changeReason'] case final String reason)
        '${tr(Msg.settingsLeaderFallback)}: ${tr(switch (reason) {
          'preferred_source_unavailable' => Msg.settingsLeaderFallbackPreferredSourceUnavailable,
          'timeout' => Msg.settingsLeaderFallbackTimeout,
          'connect' => Msg.settingsLeaderFallbackConnect,
          'rate_limited' => Msg.settingsLeaderFallbackRateLimited,
          'server_error' => Msg.settingsLeaderFallbackServerError,
          'access' => Msg.settingsLeaderFallbackAccess,
          'protocol' => Msg.settingsLeaderFallbackProtocol,
          'auth' => Msg.settingsLeaderFallbackAuth,
          'balance' => Msg.settingsLeaderFallbackBalance,
          'configuration' => Msg.settingsLeaderFallbackConfiguration,
          'safety_refusal' => Msg.settingsLeaderFallbackSafetyRefusal,
          'content_refusal' => Msg.settingsLeaderFallbackContentRefusal,
          _ => Msg.settingsLeaderFallbackSourceUnavailable,
        })}',
    ].join(' · '),
  );
}

class GoalTurnHistoryPage extends StatefulWidget {
  const GoalTurnHistoryPage({
    super.key,
    required this.controller,
    required this.goalId,
  });
  final RemoteController controller;
  final String goalId;

  @override
  State<GoalTurnHistoryPage> createState() => _GoalTurnHistoryPageState();
}

class _GoalTurnHistoryPageState extends State<GoalTurnHistoryPage> {
  List<Map<String, dynamic>> _turns = [];
  String? _next;
  bool _loading = false;
  bool _failed = false;
  bool _more = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load({bool more = false}) async {
    if (_loading || (more && _next == null)) return;
    setState(() {
      _loading = true;
      _failed = false;
      _more = more;
    });
    try {
      final page = await widget.controller.read(
        'goal.turns',
        goalId: widget.goalId,
        cursor: more ? _next : null,
      );
      if (!mounted) return;
      setState(() {
        _turns = {
          for (final turn in [if (more) ..._turns, ..._rows(page['items'])])
            turn['turnId']: turn,
        }.values.toList();
        _next = page['nextCursor'] as String?;
      });
    } catch (_) {
      if (mounted) setState(() => _failed = true);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    dependOnUiLocale(context);
    return Scaffold(
      appBar: AppBar(
        title: Text(tr(Msg.homeJoiProgressHistoryTitle)),
        actions: [
          IconButton(
            tooltip: tr(Msg.mobileRefresh),
            onPressed: _loading ? null : () => _load(),
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          if (_loading) const LinearProgressIndicator(),
          if (_failed) ...[
            Text(tr(Msg.homeJoiProgressHistoryFailed)),
            TextButton(
              onPressed: () => _load(more: _more),
              child: Text(tr(Msg.commonRetry)),
            ),
          ],
          if (!_loading && !_failed && _turns.isEmpty)
            Text(tr(Msg.homeJoiProgressNoTurns)),
          for (final turn in _turns)
            _TurnFacts(key: ValueKey(turn['turnId']), turn: turn),
          if (_next != null && !_failed)
            TextButton(
              onPressed: _loading ? null : () => _load(more: true),
              child: Text(tr(Msg.homeJoiProgressLoadMoreTurns)),
            ),
        ],
      ),
    );
  }
}
