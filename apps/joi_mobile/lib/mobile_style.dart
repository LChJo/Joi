import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'i18n.dart';
import 'mobile_workspace.dart';
import 'remote_controller.dart';

const lightInk = Color(0xff181a19);
const nightInk = Color(0xfff0f5f1);
ThemeData mobileTheme(Brightness brightness) {
  final dark = brightness == Brightness.dark;
  final bg = dark ? const Color(0xff151e1a) : Colors.white;
  final ink = dark ? nightInk : lightInk;
  final accent = dark ? const Color(0xff97dfb8) : const Color(0xff1f6b4c);
  final line = dark ? const Color(0xff32423a) : const Color(0xffe3e9e5);
  final palette =
      ColorScheme.fromSeed(seedColor: accent, brightness: brightness).copyWith(
        primary: accent,
        onPrimary: bg,
        onSurface: ink,
        surface: bg,
        onSurfaceVariant: dark
            ? const Color(0xffb2c2ba)
            : const Color(0xff646e69),
        surfaceContainer: dark
            ? const Color(0xff222e28)
            : const Color(0xfff1f3f2),
        surfaceContainerLow: dark
            ? const Color(0xff1c2721)
            : const Color(0xfff7f9f8),
        primaryContainer: dark
            ? const Color(0xff243e33)
            : const Color(0xffe4f2ea),
        outlineVariant: line,
        outline: dark ? const Color(0xff4c5c54) : const Color(0xffd5ded9),
        error: dark ? const Color(0xffffaaa2) : const Color(0xffb43b30),
      );
  final base = ThemeData(
    useMaterial3: true,
    brightness: brightness,
    colorScheme: palette,
  );
  return base.copyWith(
    scaffoldBackgroundColor: bg,
    dividerColor: line,
    appBarTheme: AppBarTheme(
      backgroundColor: bg,
      foregroundColor: ink,
      centerTitle: false,
      elevation: 0,
      scrolledUnderElevation: 0,
      titleTextStyle: TextStyle(
        fontSize: 18,
        fontFamily: 'Roboto',
        fontWeight: FontWeight.w700,
        color: ink,
      ),
    ),
    dividerTheme: DividerThemeData(color: line, space: 1, thickness: 1),
    textTheme: base.textTheme
        .copyWith(
          bodyMedium: TextStyle(fontSize: 15, height: 1.55, color: ink),
          bodySmall: TextStyle(
            fontSize: 12,
            height: 1.45,
            color: palette.onSurfaceVariant,
          ),
          titleMedium: TextStyle(
            fontSize: 16,
            fontWeight: FontWeight.w700,
            color: ink,
            height: 1.4,
          ),
        )
        .apply(fontFamily: 'Roboto'),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        backgroundColor: ink,
        foregroundColor: bg,
        minimumSize: const Size(44, 46),
        padding: const EdgeInsets.symmetric(horizontal: 18),
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        foregroundColor: ink,
        minimumSize: const Size(44, 46),
        side: BorderSide(color: palette.outline),
        padding: const EdgeInsets.symmetric(horizontal: 15),
      ),
    ),
    textButtonTheme: TextButtonThemeData(
      style: TextButton.styleFrom(
        minimumSize: const Size(44, 44),
        padding: const EdgeInsets.symmetric(horizontal: 8),
      ),
    ),
    iconButtonTheme: IconButtonThemeData(
      style: IconButton.styleFrom(
        minimumSize: const Size(44, 44),
        iconSize: 21,
      ),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: palette.surfaceContainer,
      hintStyle: TextStyle(color: palette.onSurfaceVariant, fontSize: 15),
      border: OutlineInputBorder(
        borderSide: BorderSide.none,
        borderRadius: BorderRadius.circular(13),
      ),
      contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
    ),
    bottomSheetTheme: BottomSheetThemeData(
      backgroundColor: bg,
      surfaceTintColor: Colors.transparent,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(26)),
      ),
    ),
  );
}

extension PhoneStyle on BuildContext {
  ColorScheme get colors => Theme.of(this).colorScheme;
  Color get ink => colors.onSurface;
  Color get quiet => colors.onSurfaceVariant;
  Color get action => colors.primary;
  Color get fill => colors.surfaceContainer;
  Color get paper => colors.surface;
  Color get line => colors.outlineVariant;
  bool get dark => Theme.of(this).brightness == Brightness.dark;
  bool get short =>
      MediaQuery.sizeOf(this).height - MediaQuery.viewInsetsOf(this).bottom <
      400;
  bool get narrow =>
      MediaQuery.sizeOf(this).width < 356 ||
      MediaQuery.textScalerOf(this).scale(14) > 17;
  bool get still =>
      MediaQuery.disableAnimationsOf(this) ||
      MediaQuery.accessibleNavigationOf(this);
  TextStyle get sub => TextStyle(color: quiet, fontSize: 12.5, height: 1.4);
  TextStyle get heading => TextStyle(
    color: ink,
    fontSize: 17,
    fontWeight: FontWeight.w700,
    height: 1.4,
  );
  Color get amber => dark ? const Color(0xffffbd7c) : const Color(0xffa45710);
  Color get warm => dark ? const Color(0xff432f1f) : const Color(0xfffcf3e7);
}

String timeOf(String raw, {bool date = false}) {
  final time = DateTime.tryParse(raw)?.toLocal();
  if (time == null) return '';
  final today = DateUtils.isSameDay(time, DateTime.now());
  final formatted = DateFormat('HH:mm').format(time);
  if (today) return date ? '${tr(Msg.statisticsToday)} $formatted' : formatted;
  final day = DateFormat(
    time.year == DateTime.now().year ? 'MM/dd' : 'yy/MM/dd',
  ).format(time);
  return date ? '$day $formatted' : day;
}

String fileSize(int bytes) => bytes < 1024
    ? '$bytes B'
    : bytes < 1024 * 1024
    ? '${(bytes / 1024).ceil()} KB'
    : '${(bytes / 1048576).toStringAsFixed(1)} MB';

class Motion extends StatefulWidget {
  const Motion(this.child, {super.key, required this.active});
  final Widget child;
  final bool active;
  @override
  State<Motion> createState() => _MotionState();
}

class _MotionState extends State<Motion> with SingleTickerProviderStateMixin {
  late final _controller = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 1250),
  );
  void _update() {
    final moving =
        widget.active && !context.still && TickerMode.valuesOf(context).enabled;
    if (moving && !_controller.isAnimating) {
      _controller.repeat(reverse: true);
    }
    if (!moving && _controller.isAnimating) {
      _controller.stop();
      _controller.value = 0;
    }
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _update();
  }

  @override
  void didUpdateWidget(Motion old) {
    super.didUpdateWidget(old);
    _update();
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AnimatedBuilder(
    animation: _controller,
    child: widget.child,
    builder: (context, child) => Transform.translate(
      offset: Offset(0, -2.4 * Curves.easeInOut.transform(_controller.value)),
      child: child,
    ),
  );
}

class Portrait extends StatelessWidget {
  const Portrait(this.face, {super.key, this.size = 34, this.moving = false});
  final String face;
  final double size;
  final bool moving;
  @override
  Widget build(BuildContext context) {
    final image = Image.asset(
      'assets/faces/$face.png',
      width: size,
      height: size,
      filterQuality: FilterQuality.medium,
      excludeFromSemantics: true,
      errorBuilder: (_, _, _) => Icon(Icons.person_outline_rounded, size: size),
    );
    return moving ? Motion(image, active: true) : image;
  }
}

class RoomAvatar extends StatelessWidget {
  const RoomAvatar(
    this.w,
    this.id, {
    super.key,
    this.size = 44,
    this.moving = false,
  });
  final MobileWorkspace w;
  final String id;
  final double size;
  final bool moving;
  @override
  Widget build(BuildContext context) {
    if (id == 'joi') return Portrait('joi', size: size);
    final ids = w.group(id)?.strings('partnerIds').take(3).toList() ?? [];
    final n = ids.length;
    if (n == 0) {
      return Container(
        width: size,
        height: size,
        decoration: BoxDecoration(
          color: context.colors.primaryContainer,
          borderRadius: BorderRadius.circular(size * .32),
        ),
        child: Icon(
          id == 'external' ? Icons.send_outlined : Icons.people_outline_rounded,
          size: size * .5,
          color: context.action,
        ),
      );
    }
    final d =
        size *
        (n == 1
            ? .80
            : n == 2
            ? .67
            : .57);
    return SizedBox.square(
      dimension: size,
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          for (final (index, p) in ids.indexed)
            Positioned(
              left: n == 3 && index == 0
                  ? (size - d) / 2
                  : index == n - 1 && n > 1
                  ? size - d
                  : 0,
              top: index == 0 ? (n == 2 ? size * .04 : 0) : size - d,
              child: Portrait(
                w.partner(p)?.s('portrait') ?? 'lime',
                size: d,
                moving: index == 0 && moving,
              ),
            ),
          if (n == 1)
            Positioned(
              right: 0,
              bottom: 0,
              child: Container(
                width: size * .43,
                height: size * .43,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  border: Border.all(color: context.line),
                  color: context.paper,
                ),
                child: Icon(
                  Icons.groups_outlined,
                  size: size * .32,
                  color: context.ink,
                ),
              ),
            ),
        ],
      ),
    );
  }
}

String signalLabel(String kind) => switch (kind) {
  'pending' => tr(Msg.mobileShellPending),
  'running' => tr(Msg.statusProcessing),
  'done' => tr(Msg.mobileShellUnreadReply),
  'read' => tr(Msg.mailRead),
  _ => '',
};
Color signalColor(BuildContext context, String kind) => switch (kind) {
  'pending' => const Color(0xffdf443e),
  'running' => const Color(0xffdc9418),
  'done' => const Color(0xff359e68),
  _ => context.quiet,
};

class DotIcon extends StatelessWidget {
  const DotIcon(
    this.icon,
    this.signal, {
    super.key,
    this.color,
    this.size = 23,
  });
  final IconData icon;
  final String signal;
  final Color? color;
  final double size;
  @override
  Widget build(BuildContext context) => Stack(
    clipBehavior: Clip.none,
    children: [
      Icon(icon, color: color, size: size),
      if (signal.isNotEmpty)
        Positioned(
          top: -4,
          right: -5,
          child: Semantics(
            label: signalLabel(signal),
            child: Container(
              width: 12,
              height: 12,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: signalColor(context, signal),
                border: Border.all(color: context.paper, width: 1.5),
              ),
            ),
          ),
        ),
    ],
  );
}

String phaseText(String phase) => switch (phase) {
  'COMPLETED' || 'COMPLETED_WITH_GAPS' => tr(Msg.statusCompleted),
  'NEEDS_ATTENTION' || 'WAITING' => tr(Msg.deskWait),
  'FAILED' => tr(Msg.statisticsFailed),
  'CANCELED' => tr(Msg.statusCanceled),
  'PAUSED' => tr(Msg.statusPaused),
  'READY' || 'PLANNED' || 'ARRANGING' => tr(Msg.deskPreparing),
  _ => tr(Msg.statusInProgress),
};
String goalPhase(RemoteGoalCard? goal) => goal == null
    ? 'ARRANGING'
    : goal.paused
    ? 'PAUSED'
    : goal.awaitingUser || goal.questions.any((q) => q.active)
    ? 'NEEDS_ATTENTION'
    : goal.status;

class StatusMark extends StatelessWidget {
  const StatusMark(this.phase, {super.key, this.dotOnly = false});
  final String phase;
  final bool dotOnly;
  @override
  Widget build(BuildContext context) {
    final done = phase.startsWith('COMPLETED');
    final color = switch (phase) {
      'FAILED' || 'WAITING' || 'NEEDS_ATTENTION' => context.amber,
      'READY' ||
      'PLANNED' ||
      'ARRANGING' ||
      'CANCELED' ||
      'PAUSED' => context.quiet,
      _ => context.action,
    };
    final dot = Container(
      width: 8,
      height: 8,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        color: done
            ? context.colors.outline
            : color == context.action
            ? const Color(0xff3ca875)
            : color,
      ),
    );
    if (dotOnly) return Semantics(label: phaseText(phase), child: dot);
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        if (done)
          Icon(Icons.check_circle_outline, size: 14, color: color)
        else
          dot,
        const SizedBox(width: 5),
        Flexible(
          child: Text(
            phaseText(phase),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: context.sub.copyWith(color: color, fontSize: 12),
          ),
        ),
      ],
    );
  }
}

class CanvasFrame extends StatelessWidget {
  const CanvasFrame({super.key, required this.child});
  final Widget child;
  @override
  Widget build(BuildContext context) => SafeArea(
    child: Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 720),
        child: SizedBox.expand(child: child),
      ),
    ),
  );
}

class ChipButton extends StatelessWidget {
  const ChipButton(
    this.label,
    this.onTap, {
    super.key,
    this.primary = false,
    this.active = false,
    this.icon,
  });
  final String label;
  final VoidCallback? onTap;
  final bool primary, active;
  final IconData? icon;
  @override
  Widget build(BuildContext context) => Semantics(
    button: true,
    enabled: onTap != null,
    child: InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(24),
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 44, minWidth: 44),
        child: Align(
          widthFactor: 1,
          heightFactor: 1,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 7),
            decoration: BoxDecoration(
              color: primary
                  ? (onTap == null ? context.quiet : context.ink)
                  : active
                  ? context.colors.primaryContainer
                  : context.paper,
              border: primary || active
                  ? null
                  : Border.all(color: context.colors.outline),
              borderRadius: BorderRadius.circular(22),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                if (icon != null)
                  Padding(
                    padding: const EdgeInsets.only(right: 5),
                    child: Icon(
                      icon,
                      size: 17,
                      color: primary ? context.paper : context.action,
                    ),
                  ),
                Flexible(
                  child: Text(
                    label,
                    style: TextStyle(
                      color: primary
                          ? context.paper
                          : active
                          ? context.action
                          : context.ink,
                      fontWeight: FontWeight.w600,
                      fontSize: 13,
                      height: 1.35,
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    ),
  );
}

class EmptyView extends StatelessWidget {
  const EmptyView(
    this.title, {
    super.key,
    this.hint = '',
    this.action,
    this.icon = Icons.inbox_outlined,
  });
  final String title, hint;
  final Widget? action;
  final IconData icon;
  @override
  Widget build(BuildContext context) => Center(
    child: SingleChildScrollView(
      padding: const EdgeInsets.all(20),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, color: context.quiet, size: 30),
          const SizedBox(height: 14),
          Text(title, style: context.heading, textAlign: TextAlign.center),
          if (hint.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text(
                hint,
                style: context.sub,
                textAlign: TextAlign.center,
              ),
            ),
          if (action != null)
            Padding(padding: const EdgeInsets.only(top: 12), child: action),
        ],
      ),
    ),
  );
}

void toast(BuildContext context, String message) {
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(
      SnackBar(content: Text(message), behavior: SnackBarBehavior.floating),
    );
}

String problem(Object e) {
  if (e is RemoteActionFailure) {
    switch (e.code) {
      case 'mail_attachments_too_large':
        return tr(Msg.mobileShellAttachmentsMustTotal8MBOrLess);
      case 'question_pending':
        return tr(Msg.mobileShellAnswerThePendingQuestionFirst);
      case 'mail_unavailable':
      case 'mail_stale':
        return tr(Msg.mobileShellRefreshToSeeTheCurrentLetter);
      case 'remote_goal_unavailable':
      case 'goal_not_found':
        return tr(Msg.mobileShellSelectTheTaskAgain);
      case 'model_source_not_ready':
        return tr(Msg.mobileShellConnectAModelOnYourComputerFirst);
      case 'chat_target_changed':
        return tr(Msg.mobileShellGroupMembersChangedChooseAgain);
    }
    return tr(Msg.mobileShellCouldNotCompleteThisActionTryAgain);
  }
  return tr(Msg.mobileShellConnectionInterruptedCheckDeliveryBeforeTryi);
}
