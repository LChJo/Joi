import 'dart:async';
import 'dart:math' as math;
import 'package:flutter/foundation.dart' show listEquals;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'connection_diagnostics_view.dart';
import 'conversation_screen.dart';
import 'goal_artifacts.dart';
import 'goal_detail.dart';
import 'home_screen.dart';
import 'i18n.dart';
import 'message_body.dart';
import 'mobile_style.dart';
import 'mobile_workspace.dart';
import 'remote_controller.dart';
import 'result_reader.dart';
import 'user_question_card.dart';

part 'mobile_groups.dart';
part 'mobile_chat.dart';
part 'mobile_stream.dart';
part 'mobile_details.dart';
part 'mobile_requirements.dart';
part 'mobile_profile.dart';
part 'mobile_readers.dart';
part 'mobile_mail.dart';
part 'mobile_compose.dart';
part 'mobile_routines.dart';

Future<T?> openPage<T>(
  BuildContext context,
  MobileWorkspace w,
  WidgetBuilder builder,
) {
  FocusManager.instance.primaryFocus?.unfocus();
  return Navigator.of(context).push<T>(
    MaterialPageRoute(
      builder: (_) => ListenableBuilder(
        listenable: w,
        builder: (context, _) =>
            w.live ? builder(context) : const SizedBox.shrink(),
      ),
    ),
  );
}

Future<T?> panel<T>(
  BuildContext context,
  MobileWorkspace w,
  String title,
  List<Widget> Function(BuildContext) children,
) {
  FocusManager.instance.primaryFocus?.unfocus();
  return showModalBottomSheet<T>(
    context: context,
    isScrollControlled: true,
    barrierColor: context.dark ? Colors.black54 : const Color(0x52112b20),
    useSafeArea: true,
    constraints: const BoxConstraints(maxWidth: 660),
    builder: (_) => ListenableBuilder(
      listenable: Listenable.merge([w, uiLocale]),
      builder: (context, _) {
        if (!w.live) return const SizedBox.shrink();
        final keyboard = MediaQuery.viewInsetsOf(context).bottom;
        return Padding(
          padding: EdgeInsets.only(bottom: keyboard),
          child: SafeArea(
            top: false,
            child: ConstrainedBox(
              constraints: BoxConstraints(
                maxHeight: math.max(
                  0,
                  MediaQuery.sizeOf(context).height * .92 - keyboard,
                ),
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(19, 9, 6, 5),
                    child: Row(
                      children: [
                        Expanded(
                          child: Text(
                            title,
                            style: context.heading.copyWith(fontSize: 20),
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                        const CloseButton(),
                      ],
                    ),
                  ),
                  Flexible(
                    child: SingleChildScrollView(
                      padding: const EdgeInsets.fromLTRB(17, 1, 17, 18),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: children(context),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        );
      },
    ),
  );
}

class _Entry extends StatelessWidget {
  const _Entry(
    this.title,
    this.onTap, {
    this.icon,
    this.leading,
    this.hint = '',
    this.trailing,
    this.destructive = false,
  });
  final String title, hint;
  final IconData? icon;
  final Widget? leading, trailing;
  final VoidCallback? onTap;
  final bool destructive;
  @override
  Widget build(BuildContext context) => ListTile(
    contentPadding: const EdgeInsets.symmetric(horizontal: 4),
    horizontalTitleGap: 13,
    minLeadingWidth: 25,
    leading:
        leading ??
        (icon == null
            ? null
            : Icon(
                icon,
                color: destructive ? context.colors.error : context.action,
                size: 22,
              )),
    title: Text(
      title,
      style: TextStyle(
        fontWeight: FontWeight.w600,
        fontSize: 15,
        color: destructive ? context.colors.error : context.ink,
      ),
    ),
    subtitle: hint.isEmpty
        ? null
        : Text(
            hint,
            style: context.sub,
            maxLines: 3,
            overflow: TextOverflow.ellipsis,
          ),
    trailing:
        trailing ??
        (onTap == null
            ? null
            : Icon(Icons.chevron_right, size: 18, color: context.quiet)),
    onTap: onTap,
  );
}

Widget _bar(BuildContext context, String title, List<Widget> actions) =>
    Padding(
      padding: const EdgeInsets.fromLTRB(17, 6, 10, 6),
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 50),
        child: Row(
          children: [
            Expanded(
              child: Text(
                title,
                style: context.heading.copyWith(fontSize: 24),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
              ),
            ),
            ...actions,
          ],
        ),
      ),
    );

Widget _search(
  BuildContext context,
  String hint,
  ValueChanged<String> onChanged, {
  Key? key,
  TextEditingController? controller,
}) => Padding(
  padding: const EdgeInsets.fromLTRB(17, 2, 17, 4),
  child: TextField(
    key: key,
    controller: controller,
    onChanged: onChanged,
    textInputAction: TextInputAction.search,
    decoration: InputDecoration(
      isDense: true,
      prefixIconConstraints: const BoxConstraints(minHeight: 44, minWidth: 41),
      hintText: hint,
      prefixIcon: Icon(Icons.search_rounded, color: context.quiet, size: 21),
      suffixIcon: controller != null && controller.text.isNotEmpty
          ? IconButton(
              onPressed: () {
                controller.clear();
                onChanged('');
              },
              icon: const Icon(Icons.close, size: 17),
            )
          : null,
      contentPadding: const EdgeInsets.symmetric(vertical: 11, horizontal: 9),
    ),
  ),
);
Widget _upgrade() => EmptyView(
  tr(Msg.mobileShellUpdateJoiOnYourComputer),
  hint: tr(Msg.mobileShellReconnectAfterUpdatingToUseThisFeature),
  icon: Icons.system_update_alt,
);
Future<bool> _tryAction(
  BuildContext context,
  Future<dynamic> Function() run,
) async {
  try {
    await run();
    return true;
  } catch (e) {
    if (context.mounted) toast(context, problem(e));
    return false;
  }
}

class MobileShell extends StatefulWidget {
  const MobileShell({super.key, required this.remote, required this.pair});
  final MobileRemoteController remote;
  final Widget Function() pair;
  @override
  State<MobileShell> createState() => _MobileShellState();
}

class _MobileShellState extends State<MobileShell> with WidgetsBindingObserver {
  late final MobileWorkspace w = MobileWorkspace(widget.remote);
  int tab = 0;
  final visited = {0};
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    w.dispose();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.inactive) {
      w.setForeground(state == AppLifecycleState.resumed);
    }
  }

  void choose(int index) {
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() {
      tab = index;
      visited.add(index);
    });
  }

  void devices() => openPage(context, w, (_) => _Devices(w, widget.pair));
  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: w,
    builder: (context, _) {
      final current = w.state;
      final mobile = w.has('chat');
      if (!mobile && !w.online) return _Devices(w, widget.pair, initial: true);
      final keyboard = MediaQuery.viewInsetsOf(context).bottom > 0;
      return Scaffold(
        body: CanvasFrame(
          child: Column(
            children: [
              if (!w.online ||
                  w.errors.containsKey('overview') ||
                  current.localizedNotice != null)
                _Offline(w),
              Expanded(
                child: IndexedStack(
                  index: tab,
                  children: [
                    TickerMode(
                      enabled: tab == 0,
                      child: mobile
                          ? Column(
                              children: [
                                _HomeHeader(w, devices),
                                const Divider(),
                                Expanded(child: _Chat(w)),
                              ],
                            )
                          : HomeScreen(
                              controller: w.remote,
                              state: current,
                              openDevices: devices,
                            ),
                    ),
                    TickerMode(
                      enabled: tab == 1,
                      child: !visited.contains(1)
                          ? const SizedBox()
                          : mobile
                          ? _Groups(w)
                          : _upgrade(),
                    ),
                    TickerMode(
                      enabled: tab == 2,
                      child: !visited.contains(2)
                          ? const SizedBox()
                          : w.has('mail')
                          ? _Mailbox(w, active: tab == 2)
                          : _upgrade(),
                    ),
                  ],
                ),
              ),
              if (!keyboard) ...[
                const Divider(),
                Row(
                  children: [
                    for (final (index, label, icon, selected) in [
                      (0, 'Joi', Icons.forum_outlined, Icons.forum_rounded),
                      (
                        1,
                        tr(Msg.lettersGroups),
                        Icons.groups_outlined,
                        Icons.groups_rounded,
                      ),
                      (
                        2,
                        tr(Msg.lettersMail),
                        Icons.mail_outline,
                        Icons.mail_rounded,
                      ),
                    ])
                      Expanded(
                        child: Semantics(
                          button: true,
                          selected: index == tab,
                          child: InkWell(
                            onTap: () => choose(index),
                            child: Padding(
                              padding: const EdgeInsets.only(top: 7, bottom: 4),
                              child: Column(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  AnimatedContainer(
                                    duration: Duration(
                                      milliseconds: context.still ? 0 : 160,
                                    ),
                                    width: 54,
                                    height: 30,
                                    alignment: Alignment.center,
                                    decoration: BoxDecoration(
                                      color: tab == index
                                          ? context.colors.primaryContainer
                                          : Colors.transparent,
                                      borderRadius: BorderRadius.circular(20),
                                    ),
                                    child: DotIcon(
                                      tab == index ? selected : icon,
                                      index == 2 ? w.signal() : '',
                                      color: tab == index
                                          ? context.action
                                          : context.quiet,
                                      size: index == 1 ? 24 : 21,
                                    ),
                                  ),
                                  const SizedBox(height: 1),
                                  Text(
                                    label,
                                    style: TextStyle(
                                      color: tab == index
                                          ? context.action
                                          : context.quiet,
                                      fontWeight: tab == index
                                          ? FontWeight.w700
                                          : FontWeight.w500,
                                      fontSize: 11.5,
                                      height: 1.4,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ),
                        ),
                      ),
                  ],
                ),
              ],
            ],
          ),
        ),
      );
    },
  );
}

class _Offline extends StatelessWidget {
  const _Offline(this.w);
  final MobileWorkspace w;
  @override
  Widget build(BuildContext context) => ColoredBox(
    color: context.warm,
    child: Padding(
      padding: const EdgeInsets.symmetric(horizontal: 12),
      child: Row(
        children: [
          Icon(Icons.wifi_off_outlined, size: 17, color: context.amber),
          const SizedBox(width: 7),
          Expanded(
            child: Text(
              w.online
                  ? tr(Msg.mobileShellNotSyncedRetrying)
                  : tr(Msg.mobileShellOfflineDraftsKept),
              style: context.sub.copyWith(color: context.amber),
            ),
          ),
          TextButton(
            onPressed: () =>
                _tryAction(context, w.online ? w.reload : w.remote.reconnect),
            child: Text(
              tr(Msg.deskReconnect),
              style: const TextStyle(fontSize: 13),
            ),
          ),
        ],
      ),
    ),
  );
}

class _HomeHeader extends StatelessWidget {
  const _HomeHeader(this.w, this.devices);
  final MobileWorkspace w;
  final VoidCallback devices;
  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(16, 4, 7, 4),
    child: ConstrainedBox(
      constraints: const BoxConstraints(minHeight: 55),
      child: Row(
        children: [
          Expanded(
            child: InkWell(
              onTap: devices,
              child: Semantics(
                button: true,
                label: tr(Msg.settingsDeviceConnections),
                child: Row(
                  children: [
                    const Portrait('joi', size: 43),
                    const SizedBox(width: 10),
                    Flexible(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Image.asset(
                            'assets/joi-wordmark.png',
                            width: 46,
                            height: 26,
                            color: context.ink,
                          ),
                          Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Container(
                                width: 6,
                                height: 6,
                                decoration: BoxDecoration(
                                  shape: BoxShape.circle,
                                  color: w.online
                                      ? const Color(0xff3a9d69)
                                      : context.quiet,
                                ),
                              ),
                              const SizedBox(width: 4),
                              Flexible(
                                child: Text(
                                  connectionLabel(w.state.connection),
                                  style: context.sub.copyWith(fontSize: 11),
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                ),
                              ),
                              Icon(
                                Icons.expand_more,
                                size: 14,
                                color: context.quiet,
                              ),
                            ],
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
          TextButton(
            onPressed: () => _activity(context, w),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(Icons.layers_outlined, size: 20, color: context.ink),
                const SizedBox(width: 5),
                Text(
                  tr(Msg.mobileShellActivity),
                  style: TextStyle(color: context.ink, fontSize: 14),
                ),
                if (w.pendingCount > 0)
                  Container(
                    margin: const EdgeInsets.only(left: 6),
                    padding: const EdgeInsets.symmetric(
                      horizontal: 6,
                      vertical: 2,
                    ),
                    decoration: BoxDecoration(
                      color: context.warm,
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: Text(
                      w.pendingCount.toString(),
                      style: context.sub.copyWith(color: context.amber),
                    ),
                  ),
              ],
            ),
          ),
          IconButton(
            tooltip: tr(Msg.mobileShellMore),
            icon: const Icon(Icons.grid_view_outlined),
            onPressed: () => _more(context, w, devices),
          ),
        ],
      ),
    ),
  );
}

class _Devices extends StatelessWidget {
  const _Devices(this.w, this.pair, {this.initial = false});
  final MobileWorkspace w;
  final Widget Function() pair;
  final bool initial;
  @override
  Widget build(BuildContext context) {
    final state = w.state;
    final progress = state.connection == RemoteConnectionState.connecting;
    return Scaffold(
      appBar: AppBar(
        title: Text(tr(Msg.settingsDeviceConnections)),
        actions: [
          const UiLanguageButton(),
          ConnectionDiagnosticsButton(controller: w.remote),
        ],
      ),
      body: CanvasFrame(
        child: Column(
          children: [
            const Divider(),
            Expanded(
              child: ListView(
                padding: const EdgeInsets.symmetric(
                  horizontal: 18,
                  vertical: 24,
                ),
                children: [
                  const SizedBox(height: 15),
                  Center(
                    child: Portrait(
                      w.online
                          ? 'joi-ready'
                          : progress
                          ? 'joi'
                          : 'joi-rest',
                      size: 85,
                      moving: progress,
                    ),
                  ),
                  const SizedBox(height: 15),
                  Text(
                    connectionLabel(state.connection),
                    style: context.heading.copyWith(fontSize: 21),
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 9),
                  if (w.online)
                    Text(
                      switch (state.path) {
                        RemoteConnectionPath.direct => tr(Msg.mobileDirect),
                        RemoteConnectionPath.relay => tr(Msg.mobileRelay),
                        _ => tr(Msg.mobileShellPairedWithThisComputer),
                      },
                      style: context.sub,
                      textAlign: TextAlign.center,
                    ),
                  if (!w.online) ...[
                    ConnectionProgress(controller: w.remote),
                    if (!progress)
                      Center(
                        child: TextButton(
                          onPressed: () =>
                              _tryAction(context, w.remote.reconnect),
                          child: Text(tr(Msg.deskReconnect)),
                        ),
                      ),
                  ],
                  const SizedBox(height: 36),
                  _Entry(
                    tr(Msg.mobileShellMyPhone),
                    null,
                    icon: Icons.smartphone_outlined,
                    hint: connectionLabel(state.connection),
                  ),
                  const Divider(),
                  _Entry(
                    tr(Msg.mobileConnectionDiagnostics),
                    null,
                    icon: Icons.cable_rounded,
                    trailing: ConnectionDiagnosticsButton(controller: w.remote),
                  ),
                  const Divider(),
                  _Entry(
                    tr(Msg.mobileShellPairAnotherComputer),
                    () => Navigator.push(
                      context,
                      MaterialPageRoute(builder: (_) => pair()),
                    ),
                    icon: Icons.qr_code_scanner,
                    hint: tr(Msg.mobileShellGenerateANewCodeOnTheComputer),
                  ),
                  const Divider(),
                  const SizedBox(height: 19),
                  Text(
                    tr(
                      Msg.mobileShellToReviewOrRevokePairedDevicesOpenAllFeatures,
                    ),
                    style: context.sub,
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
