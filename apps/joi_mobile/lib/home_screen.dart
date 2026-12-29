import 'dart:async';

import 'i18n.dart';
import 'result_reader.dart';
import 'package:flutter/material.dart';

import 'archived_goals.dart';
import 'conversation_screen.dart';
import 'remote_controller.dart';
import 'goal_detail.dart';
import 'connection_diagnostics_view.dart';
import 'composer_text_field.dart';
import 'joi_brand.dart';
import 'workbench_choice.dart';

String goalWorkbenchName(RemoteGoalCard goal) => goal.workbenchName.isEmpty
    ? tr(Msg.commonAwaitingAssignment)
    : goal.workbenchName;
String goalTitle(RemoteGoalCard goal) =>
    goal.title.isEmpty ? tr(Msg.commonInputAwaitingConfirmation) : goal.title;

const _goalDetailMessages = <String, Msg>{
  'ARRANGING': Msg.homePlanning,
  'ARRANGED': Msg.homeQueued,
  'RUNNING': Msg.homeExecuting,
  'REVIEWING': Msg.homeReviewing,
  'FINALIZING': Msg.homeSummarizing,
  'SETTLING': Msg.homeLifecycleSettling,
  'EXTENDING': Msg.homeExtendingAfterReview,
  'INSPECTING_PARTNERS': Msg.homeLifecycleInspecting,
  'RECONCILING': Msg.homeLifecycleExploring,
  'RECOVERING': Msg.homeJoiProgressRecovering,
  'STOPPING': Msg.homeSupervisionStopping,
  'STOP_UNCONFIRMED': Msg.homeSupervisionUnconfirmed,
  'COMPLETED': Msg.statusCompleted,
  'COMPLETED_WITH_GAPS': Msg.homeCompletedWithGaps,
  'FAILED': Msg.homeFailed763284,
  'CANCELED': Msg.statusCanceled,
};

const _goalPolicyMessages = <String, Msg>{
  'WAITING_PARTNERS': Msg.homeJoiProgressPartners,
  'DISPATCHING': Msg.homePlanning,
  'ORGANIZING': Msg.homeSummarizing,
  'RECOVERING': Msg.homeJoiProgressRecovering,
  'EXPLORING': Msg.homeLifecycleExploring,
  'FINISHED': Msg.homeJoiProgressCompleted,
};

String goalStatusLabel(RemoteGoalCard goal) {
  final lifecycle = goal.lifecycle;
  if (lifecycle != null) {
    if (lifecycle.policyClass == 'PAUSED') {
      return tr(
        lifecycle.detailedState == 'USER_PAUSED'
            ? Msg.homeLifecycleUserPaused
            : Msg.homeLifecyclePaused,
      );
    }
    if (lifecycle.policyClass == 'WAITING_USER') {
      return tr(
        lifecycle.detailedState == 'NEEDS_SUPPLEMENT'
            ? Msg.homeLifecycleNeedsSupplement
            : Msg.homeJoiProgressUser,
      );
    }
    final label = tr(
      _goalDetailMessages[lifecycle.detailedState] ??
          _goalPolicyMessages[lifecycle.policyClass] ??
          Msg.homeLifecycleExploring,
    );
    final queued = tr(Msg.homeJoiProgressQueued);
    return goal.inProgress &&
            lifecycle.executionState == 'QUEUED' &&
            label != queued
        ? '$label · $queued'
        : label;
  }
  if (goal.status == 'NEEDS_ATTENTION' &&
      goal.reasonCode == 'harness_review_unrecoverable') {
    return tr(Msg.homeReviewInterrupted);
  }
  final legacyMessage = _goalDetailMessages[goal.status];
  return switch (goal.recovery?.phase) {
    'QUEUED' => tr(Msg.homeSynthesisQueued),
    'WAITING_RETRY' => tr(Msg.homeSynthesisRetryWaiting),
    _ => legacyMessage == null ? statusLabel(goal.status) : tr(legacyMessage),
  };
}

String? goalRecoveryHint(RemoteGoalCard goal) {
  final lifecycle = goal.lifecycle;
  if (lifecycle != null) {
    if (lifecycle.policyClass == 'PAUSED') {
      if (lifecycle.detailedState == 'USER_PAUSED') return null;
      return tr(
        <String, Msg>{
              'goal_queue_stalled': Msg.homeLifecycleQueueStalled,
              'goal_inspection_failed': Msg.homeLifecycleInspectionFailed,
              'goal_no_progress': Msg.homeLifecycleNoProgressPaused,
              'goal_recovery_exhausted': Msg.homeLifecycleRecoveryExhausted,
              'goal_unknown_effects_unresolved':
                  Msg.homeLifecycleUnknownEffectsUnresolved,
              'goal_source_unavailable': Msg.homeLifecycleSourceUnavailable,
              'main_turn_stop_unconfirmed':
                  Msg.homeLifecycleStopUnconfirmedPaused,
            }[lifecycle.reasonCode] ??
            Msg.homeLifecyclePausedHint,
      );
    }
    if (goal.terminal || goal.awaitingUser) return null;
    if (lifecycle.nextActionAt case final DateTime at) {
      return tr(Msg.homeLifecycleActionScheduled, {'time': formatUiDate(at)});
    }
    return null;
  }
  return switch (goal.recovery) {
    (phase: 'QUEUED', attempts: _, retryAt: _) => tr(
      Msg.homeSynthesisQueuedHint,
    ),
    (
      phase: 'WAITING_RETRY',
      :final attempts,
      retryAt: final DateTime retryAt,
    ) =>
      tr(Msg.homeSynthesisRetryScheduled, {
        'attempts': attempts,
        'time': formatUiDate(retryAt),
      }),
    _ => null,
  };
}

String statusLabel(String value) =>
    {
      'ARRANGING': tr(Msg.homePlanning),
      'ARRANGED': tr(Msg.statusScheduled),
      'RUNNING': tr(Msg.homeExecuting),
      'REVIEWING': tr(Msg.mobileReviewing),
      'EXTENDING': tr(Msg.remoteExtending),
      'NEEDS_ATTENTION': tr(Msg.homeNeedsYou),
      'FINALIZING': tr(Msg.mobilePreparingResults),
      'COMPLETED': tr(Msg.statusCompleted),
      'COMPLETED_WITH_GAPS': tr(Msg.mobileCompletedWithGaps),
      'FAILED': tr(Msg.mobileNotCompleted),
      'CANCELED': tr(Msg.statusCanceled),
      'WAITING': tr(Msg.mobileAwaitingAnAnswer),
      'IDLE': tr(Msg.mobileIdle),
      'UNKNOWN': tr(Msg.mobileStatusUnconfirmed),
      'ROUTING': tr(Msg.homeChooseWorkbench),
      'PLANNING': tr(Msg.mobilePlanning),
      'DISPATCHING': tr(Msg.mobileAssigningPartners),
    }[value] ??
    tr(Msg.mobileUpdatingStatus);

Map<String, String> get _waitLabels => {
  'CAPACITY': tr(Msg.homeWaitingForExecutionCapacity),
  'WORKSPACE_READ': tr(Msg.homeWaitingForWorkspaceReadAccess),
  'WORKSPACE_WRITE': tr(Msg.homeWaitingToWrite),
};

String? goalWaitHint(RemoteGoalCard goal) {
  if (!goal.inProgress || goal.questions.any((q) => q.active)) return null;
  final labels = _waitLabels;
  final reasons = goal.waitingReasons
      .map((reason) => labels[reason])
      .nonNulls
      .toSet();
  if (reasons.isNotEmpty) return reasons.join(' · ');
  final life = goal.lifecycle;
  final scheduled = life?.executionState == 'SCHEDULED';
  if (life != null && !scheduled && life.executionState != 'QUEUED') {
    return null;
  }
  if (life == null && goal.recovery == null) {
    return (goal.executingWork ?? 0) == 0 &&
            (goal.resourceWaitingWork ?? 0) > 0 &&
            goal.status == 'RUNNING'
        ? tr(Msg.deskWaitPartner)
        : null;
  }
  // Compare deadlines with the observation from the same host clock.
  final observed = life?.observedAt ?? DateTime.tryParse(goal.updatedAt ?? '');
  final retry = life != null
      ? life.nextActionAt
      : goal.recovery?.phase == 'WAITING_RETRY'
      ? goal.recovery?.retryAt
      : null;
  if (retry != null && observed != null && retry.isAfter(observed)) {
    return '${tr(Msg.deskWaitRetry)}\n${tr(Msg.homeLifecycleNextAction)} ${formatUiDate(retry)}';
  }
  final label = tr(switch (life?.detailedState) {
    null || 'FINALIZING' => Msg.deskWaitSummary,
    'ARRANGING' => Msg.deskWaitAssignment,
    'INSPECTING_PARTNERS' => Msg.deskWaitInspection,
    'REVIEWING' => Msg.deskWaitReview,
    'SETTLING' => Msg.deskWaitSettlement,
    'RECOVERING' => Msg.deskWaitRecovery,
    'RECONCILING' => scheduled ? Msg.deskWaitCheck : Msg.deskWaitReconciliation,
    _ when life?.policyClass == 'WAITING_PARTNERS' => Msg.deskWaitPartner,
    _ when life?.policyClass == 'RECOVERING' => Msg.deskWaitRecovery,
    _ => scheduled ? Msg.deskWaitCheck : Msg.deskJoiQueued,
  });
  final check = life?.nextCheckAt;
  if (scheduled &&
      life?.ownerTurnId == null &&
      check != null &&
      observed != null &&
      check.isAfter(observed)) {
    return '$label\n${tr(Msg.homeLifecycleNextCheck)} ${formatUiDate(check)}';
  }
  return label;
}

String executionStatusLabel({
  required String status,
  String? supervisionState,
  String? resultAssessment,
  String? executionPhase,
  String? waitReason,
  String? questionContinuation,
}) {
  if (supervisionState == 'STOPPING') return tr(Msg.homeSupervisionStopping);
  if (supervisionState == 'STOP_UNCONFIRMED') {
    return tr(Msg.homeSupervisionUnconfirmed);
  }
  if (status == 'FAILED' && resultAssessment == 'INSUFFICIENT') {
    return tr(Msg.homeInsufficient);
  }
  if (const [
    'COMPLETED',
    'FAILED',
    'CANCELED',
    'UNKNOWN',
    'IDLE',
  ].contains(status)) {
    return statusLabel(status);
  }
  if (questionContinuation == 'QUEUED') {
    return tr(Msg.homeQuestionContinuationQueued);
  }
  if (questionContinuation == 'CONTINUED') return tr(Msg.homeQuestionContinued);
  if (waitReason == 'CAPACITY') return _waitLabels['CAPACITY']!;
  if (waitReason == 'WORKSPACE_WRITE') return _waitLabels['WORKSPACE_WRITE']!;
  return switch (executionPhase) {
    'READ_QUEUED' => _waitLabels['WORKSPACE_READ']!,
    'READ_RUNNING' => tr(Msg.homeAnalyzing),
    'WRITE_QUEUED' => _waitLabels['WORKSPACE_WRITE']!,
    'WRITE_RUNNING' => tr(Msg.homeWriting),
    _ => statusLabel(status),
  };
}

String goalProgressLabel(RemoteGoalCard goal) {
  final parts = [
    tr(Msg.deskGroupCount, {'n': goal.agentCount}),
  ];
  if (goal.completedWork > 0) {
    parts.add(tr(Msg.homeValueWorkCompleted, {'p0': '${goal.completedWork}'}));
  }
  if (goal.failedWork > 0) {
    parts.add(
      goal.failedResolvedWork > 0
          ? tr(Msg.homeValueFailedValueResolved, {
              'p0': formatUiNumber(goal.failedWork),
              'p1': formatUiNumber(goal.failedResolvedWork),
            })
          : tr(Msg.homeValueFailed, {'p0': formatUiNumber(goal.failedWork)}),
    );
  }
  if (goal.executingWork != null || goal.resourceWaitingWork != null) {
    if ((goal.executingWork ?? 0) > 0) {
      parts.add(
        tr(Msg.homeValueExecuting, {'p0': formatUiNumber(goal.executingWork!)}),
      );
    }
    if ((goal.resourceWaitingWork ?? 0) > 0) {
      parts.add(
        tr(Msg.homeValueWaiting, {
          'p0': formatUiNumber(goal.resourceWaitingWork!),
        }),
      );
    }
    for (final reason in goal.waitingReasons) {
      final label = _waitLabels[reason];
      if (label != null) parts.add(label);
    }
  } else if (goal.activeWork > 0) {
    parts.add(
      tr(Msg.homeValueInProgress, {'p0': formatUiNumber(goal.activeWork)}),
    );
  }
  if (goal.lifecycle == null && goal.inProgress && goal.stage != null) {
    parts.add(statusLabel(goal.stage!));
  }
  return parts.join(' · ');
}

DateTime? goalInspectionDeadline(RemoteGoalCard goal) {
  final lifecycle = goal.lifecycle;
  if (lifecycle == null || lifecycle.ownerTurnId != null || !goal.inProgress) {
    return null;
  }
  return lifecycle.nextCheckAt;
}

String goalInspectionRemaining(DateTime deadline, DateTime now) {
  final micros = deadline.difference(now).inMicroseconds;
  final seconds = micros <= 0 ? 0 : (micros + 999999) ~/ 1000000;
  return '${(seconds ~/ 60).toString().padLeft(2, '0')}:${(seconds % 60).toString().padLeft(2, '0')}';
}

class GoalProgressLine extends StatelessWidget {
  const GoalProgressLine({super.key, required this.goal});

  final RemoteGoalCard goal;

  @override
  Widget build(BuildContext context) {
    final progress = goalProgressLabel(goal);
    final deadline = goalInspectionDeadline(goal);
    return deadline == null
        ? Text(progress)
        : _GoalInspectionProgress(progress: progress, deadline: deadline);
  }
}

class _GoalInspectionProgress extends StatefulWidget {
  const _GoalInspectionProgress({
    required this.progress,
    required this.deadline,
  });

  final String progress;
  final DateTime deadline;

  @override
  State<_GoalInspectionProgress> createState() =>
      _GoalInspectionProgressState();
}

class _GoalInspectionProgressState extends State<_GoalInspectionProgress> {
  late final Timer _timer;

  @override
  void initState() {
    super.initState();
    _timer = Timer.periodic(const Duration(seconds: 1), (_) => setState(() {}));
  }

  @override
  void dispose() {
    _timer.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final time = goalInspectionRemaining(widget.deadline, DateTime.now());
    return Text(
      '${widget.progress} · ${tr(Msg.homeLifecycleCheckCountdown, {'time': time})}',
    );
  }
}

/// The tappable part of a goal card.
///
/// Shared with the archive page, which asks for the [compact] shape: a filed-away goal is not
/// mid-flight, so its progress bar, Work counts and result preview would only make a list of things
/// put away harder to scan. What is left is the workbench, the goal and when it was filed; the full
/// result is still one tap in, at `GoalDetailPage`.
class GoalCardBody extends StatelessWidget {
  const GoalCardBody({
    super.key,
    required this.goal,
    required this.supportsHome,
    required this.onOpen,
    required this.onOpenResult,
    this.compact = false,
  });

  final RemoteGoalCard goal;
  final bool supportsHome;
  final VoidCallback onOpen;
  final VoidCallback onOpenResult;
  final bool compact;

  @override
  Widget build(BuildContext context) => LocalizedView(
    builder: (context) => InkWell(
      onTap: !supportsHome || goal.goalId.isEmpty ? null : onOpen,
      child: compact ? _compact(context) : _full(context),
    ),
  );

  Widget _compact(BuildContext context) {
    final archivedAt = goal.archivedAt;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            _WorkbenchOrb(name: goalWorkbenchName(goal)),
            const SizedBox(width: 10),
            Expanded(child: Text(goalWorkbenchName(goal))),
            const SizedBox(width: 8),
            Flexible(
              child: Text(goalStatusLabel(goal), textAlign: TextAlign.end),
            ),
          ],
        ),
        const SizedBox(height: 6),
        Text(goalTitle(goal), style: Theme.of(context).textTheme.titleMedium),
        if (archivedAt != null)
          Padding(
            padding: const EdgeInsets.only(top: 4),
            child: Text(
              tr(Msg.homeValueArchived, {
                'p0':
                    (DateTime.tryParse(archivedAt) == null
                            ? archivedAt
                            : formatUiDate(DateTime.parse(archivedAt)))
                        .toString(),
              }),
              style: Theme.of(context).textTheme.bodySmall,
            ),
          ),
      ],
    );
  }

  Widget _full(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Row(
        children: [
          Expanded(child: Text(goalWorkbenchName(goal))),
          const SizedBox(width: 8),
          Flexible(
            child: Text(goalStatusLabel(goal), textAlign: TextAlign.end),
          ),
        ],
      ),
      const SizedBox(height: 8),
      Text(goalTitle(goal), style: Theme.of(context).textTheme.titleMedium),
      const SizedBox(height: 12),
      LinearProgressIndicator(value: goal.workProgress),
      const SizedBox(height: 8),
      GoalProgressLine(goal: goal),
      if (goalRecoveryHint(goal) case final String hint) Text(hint),
      if (goal.summary != null &&
          (!supportsHome || !goal.needsContinuationDecision))
        Padding(
          padding: const EdgeInsets.only(top: 10),
          child: InkWell(
            onTap: supportsHome ? onOpenResult : null,
            child: Text(
              goal.summary!,
              maxLines: 3,
              overflow: TextOverflow.ellipsis,
            ),
          ),
        ),
      if (supportsHome)
        Padding(
          padding: EdgeInsets.only(top: 8),
          child: Text(tr(Msg.mobileViewDetails)),
        ),
    ],
  );
}

/// The small round workbench mark that heads a compact card, so a list of archived goals still shows
/// at a glance which workbench each one belonged to.
class _WorkbenchOrb extends StatelessWidget {
  const _WorkbenchOrb({required this.name});

  final String name;

  @override
  Widget build(BuildContext context) {
    dependOnUiLocale(context);
    final scheme = Theme.of(context).colorScheme;
    return Container(
      width: 28,
      height: 28,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        color: scheme.primaryContainer,
      ),
      child: Text(
        name.isEmpty ? '·' : name.substring(0, 1),
        style: TextStyle(
          color: scheme.onPrimaryContainer,
          fontSize: 13,
          fontWeight: FontWeight.w700,
        ),
      ),
    );
  }
}

Future<RemoteChoice?> chooseRemote(
  BuildContext context,
  String title,
  List<RemoteChoice> choices, {
  bool automatic = false,
}) {
  var query = '';
  String subtitle(RemoteChoice choice) =>
      automatic ? choice.bindingPath : choice.description;
  bool matches(RemoteChoice choice) =>
      '${choice.name} ${subtitle(choice)}'.toLowerCase().contains(query);
  return showModalBottomSheet<RemoteChoice>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    builder: (context) => StatefulBuilder(
      builder: (context, setState) => Padding(
        padding: EdgeInsets.fromLTRB(
          20,
          20,
          20,
          MediaQuery.viewInsetsOf(context).bottom + 20,
        ),
        child: SizedBox(
          height:
              (MediaQuery.sizeOf(context).height -
                  MediaQuery.viewInsetsOf(context).bottom) *
              .55,
          child: Column(
            children: [
              Text(title, style: Theme.of(context).textTheme.titleLarge),
              TextField(
                autofocus: false,
                decoration: InputDecoration(
                  labelText: tr(
                    automatic
                        ? Msg.homeSearchWorkbenches
                        : Msg.mobileSearchNameOrScope,
                  ),
                ),
                onChanged: (text) =>
                    setState(() => query = text.trim().toLowerCase()),
              ),
              if (automatic)
                ListTile(
                  title: Text(tr(Msg.mobileLetJoiDecide)),
                  onTap: () => Navigator.pop(
                    context,
                    RemoteChoice('', tr(Msg.mobileLetJoiDecide)),
                  ),
                ),
              Expanded(
                child: ListView(
                  children: [
                    for (final item in choices.where(matches))
                      ListTile(
                        title: Text(
                          item.name,
                          maxLines: automatic ? 1 : null,
                          overflow: automatic ? TextOverflow.ellipsis : null,
                        ),
                        subtitle: subtitle(item).isEmpty
                            ? null
                            : Text(
                                subtitle(item),
                                maxLines: automatic ? 2 : null,
                                overflow: automatic
                                    ? TextOverflow.ellipsis
                                    : null,
                              ),
                        dense: automatic,
                        onTap: () => Navigator.pop(context, item),
                      ),
                    if (choices.where(matches).isEmpty)
                      ListTile(
                        title: Text(
                          tr(
                            Msg.mobileNoMatchesConfigureOnTheDesktopThenRefresh,
                          ),
                        ),
                      ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    ),
  );
}

class HomeScreen extends StatefulWidget {
  const HomeScreen({
    super.key,
    required this.controller,
    required this.state,
    this.openDevices,
  });
  final VoidCallback? openDevices;
  final RemoteController controller;
  final RemoteViewState state;
  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> with WidgetsBindingObserver {
  final _composer = TextEditingController();
  String? _workbenchId;
  Object? _notice;
  bool _sending = false;
  bool _workbenchChoiceOpen = false;
  final _shownWorkbenchQuestions = <String>{};
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _offerWorkbenchChoice();
  }

  @override
  void didUpdateWidget(covariant HomeScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    _offerWorkbenchChoice();
  }

  void _offerWorkbenchChoice() {
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      if (!mounted ||
          _workbenchChoiceOpen ||
          !(ModalRoute.of(context)?.isCurrent ?? true) ||
          widget.state.connection != RemoteConnectionState.connected) {
        return;
      }
      String key(RemoteGoalCard goal) =>
          '${goal.goalId}:${goal.questionId ?? "legacy"}:${goal.questionVersion ?? 1}';
      final next = widget.state.goals
          .where(
            (goal) =>
                goal.needsWorkbenchChoice &&
                !_shownWorkbenchQuestions.contains(key(goal)),
          )
          .firstOrNull;
      if (next == null) return;
      _shownWorkbenchQuestions.add(key(next));
      _workbenchChoiceOpen = true;
      try {
        await showWorkbenchChoice(context, widget.controller, next);
      } finally {
        _workbenchChoiceOpen = false;
        if (mounted) _offerWorkbenchChoice();
      }
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) =>
      widget.controller.setForeground(state == AppLifecycleState.resumed);
  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _composer.dispose();
    super.dispose();
  }

  bool get _canSend =>
      widget.state.connection == RemoteConnectionState.connected &&
      !_sending &&
      !widget.state.sending &&
      _composer.text.trim().isNotEmpty;

  Future<void> _send() async {
    if (!_canSend) return;
    final text = _composer.text.trim();
    setState(() {
      _sending = true;
      _notice = null;
    });
    try {
      final selected = widget.state.workbenches.any((b) => b.id == _workbenchId)
          ? _workbenchId
          : null;
      await widget.controller.sendMessage(text, workbenchId: selected);
      if (mounted) setState(() => _workbenchId = null);
      if (mounted && _composer.text.trim() == text) _composer.clear();
    } catch (_) {
      if (mounted) {
        setState(
          () => _notice = UiNotice(
            Msg.mobileDeliveryWasNotConfirmedYourInputIsPreservedRetry,
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    dependOnUiLocale(context);
    final state = widget.state;
    final ready = state.connection == RemoteConnectionState.connected;
    final selected = state.workbenches
        .where((b) => b.id == _workbenchId)
        .firstOrNull;
    final link = !ready
        ? (state.connection == RemoteConnectionState.offline
              ? tr(Msg.mobileOffline)
              : tr(Msg.mobileReconnecting))
        : switch (state.path) {
            RemoteConnectionPath.direct => tr(Msg.mobileDirect),
            RemoteConnectionPath.relay => tr(Msg.mobileRelay),
            _ => tr(Msg.mobileConnected),
          };
    final groups = <String, List<RemoteGoalCard>>{
      tr(Msg.homeNeedsYou): state.goals.where((g) => g.awaitingUser).toList(),
      tr(Msg.statusInProgress): state.goals.where((g) => g.inProgress).toList(),
      tr(Msg.statusPaused): state.goals.where((g) => g.paused).toList(),
      tr(Msg.mobileFinished): state.goals.where((g) => g.terminal).toList(),
    };
    return Scaffold(
      bottomNavigationBar: NavigationBar(
        selectedIndex: 0,
        onDestinationSelected: (index) {
          if (index != 1) return;
          final Object controller = widget.controller;
          if (controller is ConversationRemoteController &&
              controller.supportsConversations) {
            Navigator.push(
              context,
              MaterialPageRoute<void>(
                builder: (_) => ConversationScreen(controller: controller),
              ),
            );
          } else {
            ScaffoldMessenger.of(context).showSnackBar(
              SnackBar(
                content: Text(
                  tr(Msg.mobileTheDesktopVersionIsOlderUpdateItToRead),
                ),
              ),
            );
          }
        },
        destinations: [
          const NavigationDestination(
            icon: Icon(Icons.favorite_outline),
            label: 'joi',
          ),
          NavigationDestination(
            icon: const Icon(Icons.chat_bubble_outline_rounded),
            label: tr(Msg.chatTitle),
            tooltip: tr(Msg.chatTitle),
          ),
        ],
      ),
      appBar: AppBar(
        title: const JoiBrand(),
        actions: [
          const UiLanguageButton(),
          Padding(padding: const EdgeInsets.all(16), child: Text(link)),
          IconButton(
            tooltip: tr(Msg.commonArchived),
            icon: const Icon(Icons.inventory_2_outlined),
            onPressed: () => Navigator.push(
              context,
              MaterialPageRoute(
                builder: (_) =>
                    ArchivedGoalsPage(controller: widget.controller),
              ),
            ),
          ),
          if (widget.openDevices != null)
            IconButton(
              tooltip: tr(Msg.settingsDeviceConnections),
              icon: const Icon(Icons.devices_outlined),
              onPressed: widget.openDevices,
            )
          else
            ConnectionDiagnosticsButton(controller: widget.controller),
        ],
      ),
      body: SafeArea(
        child: Column(
          children: [
            if (ready && !state.supportsHome)
              Padding(
                padding: EdgeInsets.all(12),
                child: Text(
                  tr(Msg.mobileTheDesktopVersionIsOlderUpdateItToRead),
                ),
              ),
            if (_notice ?? state.localizedNotice ?? state.notice
                case final Object notice)
              Padding(
                padding: const EdgeInsets.all(12),
                child: Text(
                  noticeText(notice),
                  semanticsLabel: noticeText(notice),
                ),
              ),
            if (!ready || homeSyncPending(state))
              ConnectionProgress(controller: widget.controller),
            Expanded(
              child: RefreshIndicator(
                onRefresh: () async {
                  try {
                    await widget.controller.refresh();
                    if (mounted) setState(() => _notice = null);
                    widget.controller.setForeground(true);
                  } catch (_) {
                    if (mounted) {
                      setState(
                        () => _notice = UiNotice(
                          Msg.mobileRefreshFailedPreviousContentIsPreserved,
                        ),
                      );
                    }
                  }
                },
                child: ListView(
                  key: const PageStorageKey('home-feed'),
                  physics: const AlwaysScrollableScrollPhysics(),
                  padding: const EdgeInsets.all(16),
                  children: [
                    if (state.goals.isEmpty)
                      Padding(
                        padding: const EdgeInsets.all(24),
                        child: Text(
                          // An empty feed with a full archive is a state the user caused, so it
                          // says where the cards went instead of reading as data loss.
                          !ready
                              ? tr(
                                  Msg.mobileTheHomePageHasNotSyncedYetDesktopTasks,
                                )
                              : state.archivedGoals.isEmpty
                              ? tr(Msg.mobileNoTasksYetTellJoiWhatYouHaveIn)
                              : tr(
                                  Msg.mobileNoTasksOnTheHomePageArchivedCardsAre,
                                ),
                        ),
                      ),
                    for (final group in groups.entries)
                      if (group.value.isNotEmpty) ...[
                        Padding(
                          padding: const EdgeInsets.symmetric(vertical: 10),
                          child: Text(
                            group.key,
                            style: Theme.of(context).textTheme.titleMedium,
                          ),
                        ),
                        for (final goal in group.value)
                          Card(
                            key: ValueKey(goal.goalId),
                            margin: const EdgeInsets.only(bottom: 12),
                            child: Padding(
                              padding: const EdgeInsets.all(16),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  GoalCardBody(
                                    goal: goal,
                                    supportsHome: state.supportsHome,
                                    onOpen: () => Navigator.push(
                                      context,
                                      MaterialPageRoute(
                                        builder: (_) => GoalDetailPage(
                                          controller: widget.controller,
                                          initial: goal,
                                        ),
                                      ),
                                    ),
                                    onOpenResult: () => Navigator.push(
                                      context,
                                      MaterialPageRoute(
                                        builder: (_) => ResultReaderPage(
                                          controller: widget.controller,
                                          goal: goal,
                                        ),
                                      ),
                                    ),
                                  ),
                                  if (state.supportsHome)
                                    GoalActions(
                                      key: ValueKey('actions-${goal.goalId}'),
                                      controller: widget.controller,
                                      goal: goal,
                                    ),
                                ],
                              ),
                            ),
                          ),
                      ],
                  ],
                ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(14, 8, 14, 14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  TextButton.icon(
                    icon: const Icon(Icons.workspaces_outline, size: 18),
                    label: Text(selected?.name ?? tr(Msg.mobileLetJoiDecide)),
                    onPressed: !ready || !state.supportsHome || _sending
                        ? null
                        : () async {
                            final choice = await chooseRemote(
                              context,
                              tr(Msg.homeChooseWorkbench),
                              state.workbenches,
                              automatic: true,
                            );
                            if (choice != null && mounted) {
                              setState(
                                () => _workbenchId = choice.id.isEmpty
                                    ? null
                                    : choice.id,
                              );
                            }
                          },
                  ),
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.end,
                    children: [
                      Expanded(
                        child: ComposerTextField(
                          controller: _composer,
                          enabled: !_sending,
                          maxLength: 32000,
                          onChanged: (_) => setState(() {}),
                          onSend: _canSend ? _send : null,
                          decoration: InputDecoration(
                            hintText: tr(Msg.mobileSaySomethingToJoi),
                            counterText: '',
                            border: OutlineInputBorder(),
                          ),
                        ),
                      ),
                      const SizedBox(width: 8),
                      IconButton.filled(
                        tooltip: tr(Msg.remoteSend),
                        onPressed: _canSend ? _send : null,
                        icon: _sending
                            ? const SizedBox(
                                width: 20,
                                height: 20,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                ),
                              )
                            : const Icon(Icons.arrow_upward_rounded),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
