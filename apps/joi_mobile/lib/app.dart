import 'package:flutter/material.dart';
import 'i18n.dart';
import 'l10n/app_localizations.dart';

import 'remote_controller.dart';
import 'pairing_scanner.dart';
import 'home_screen.dart';
import 'connection_diagnostics_view.dart';
import 'mobile_style.dart';
import 'mobile_shell.dart';

class JoiMobileApp extends StatelessWidget {
  const JoiMobileApp({super.key, required this.controller});

  final RemoteController controller;

  @override
  Widget build(BuildContext context) {
    dependOnUiLocale(context);
    return ListenableBuilder(
      listenable: Listenable.merge([uiLocale, controller]),
      builder: (context, _) => MaterialApp(
        key: ValueKey((
          controller is MobileRemoteController
              ? (controller as MobileRemoteController).mobileIdentity
              : '',
          controller.state.connection == RemoteConnectionState.unpaired,
        )),
        locale: uiLocale.locale,
        supportedLocales: AppLocalizations.supportedLocales,
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        debugShowCheckedModeBanner: false,
        title: 'joi',
        themeMode: uiLocale.themeMode,
        theme: mobileTheme(Brightness.light),
        darkTheme: mobileTheme(Brightness.dark),
        home: Builder(
          builder: (context) {
            dependOnUiLocale(context);
            final state = controller.state;
            final remote = controller;
            if (state.connection == RemoteConnectionState.unpaired) {
              return PairingScreen(controller: controller);
            }
            if (remote is MobileRemoteController) {
              return MobileShell(
                remote: remote,
                pair: () => PairingScreen(controller: controller),
              );
            }
            return HomeScreen(controller: controller, state: state);
          },
        ),
      ),
    );
  }
}

class PairingScreen extends StatelessWidget {
  const PairingScreen({super.key, required this.controller});
  final RemoteController controller;
  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: Text(tr(Msg.mobileShellConnectToJoi)),
        actions: [
          const UiLanguageButton(),
          ConnectionDiagnosticsButton(controller: controller),
        ],
      ),
      body: CanvasFrame(
        child: Column(
          children: [
            const Divider(),
            Expanded(
              child: LayoutBuilder(
                builder: (context, box) => SingleChildScrollView(
                  padding: const EdgeInsets.fromLTRB(24, 18, 24, 26),
                  child: ConstrainedBox(
                    constraints: BoxConstraints(
                      minHeight: (box.maxHeight - 44).clamp(0, double.infinity),
                    ),
                    child: Column(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        const SizedBox.shrink(),
                        Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            const Center(child: Portrait('joi', size: 116)),
                            const SizedBox(height: 12),
                            Image.asset(
                              'assets/joi-wordmark.png',
                              color: context.ink,
                              width: 76,
                              height: 44,
                            ),
                            const SizedBox(height: 30),
                            Text(
                              tr(Msg.mobileShellTakeJoiWithYou),
                              style: context.heading.copyWith(fontSize: 22),
                              textAlign: TextAlign.center,
                            ),
                            const SizedBox(height: 12),
                            Center(
                              child: ConstrainedBox(
                                constraints: const BoxConstraints(
                                  maxWidth: 295,
                                ),
                                child: Text(
                                  tr(
                                    Msg.mobileShellOpenAllFeaturesDevicesOnYourComputerThenScan,
                                  ),
                                  style: context.sub.copyWith(
                                    fontSize: 14,
                                    height: 1.7,
                                  ),
                                  textAlign: TextAlign.center,
                                ),
                              ),
                            ),
                          ],
                        ),
                        Column(
                          mainAxisSize: MainAxisSize.min,
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            const SizedBox(height: 22),
                            if (controller.state.localizedNotice ??
                                    controller.state.notice
                                case final Object notice)
                              Padding(
                                padding: const EdgeInsets.only(bottom: 16),
                                child: Text(
                                  noticeText(notice),
                                  textAlign: TextAlign.center,
                                ),
                              ),
                            FilledButton.icon(
                              onPressed: () => _scan(context),
                              icon: const Icon(
                                Icons.qr_code_scanner_rounded,
                                size: 19,
                              ),
                              label: Text(
                                tr(Msg.mobileScanAQrCodeToPairWithJoi),
                              ),
                              style: FilledButton.styleFrom(
                                minimumSize: const Size(48, 51),
                              ),
                            ),
                            const SizedBox(height: 12),
                            OutlinedButton(
                              onPressed: () => _showManualPairing(context),
                              child: Text(tr(Msg.mobileEnterConnectionCode)),
                            ),
                            const SizedBox(height: 15),
                            Text(
                              tr(
                                Msg.mobilePairMultiplePhonesSecurelyWithTheSameJoi,
                              ),
                              textAlign: TextAlign.center,
                              style: context.sub,
                            ),
                          ],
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
    );
  }

  Future<void> _showManualPairing(BuildContext context) async {
    var code = '';
    final value = await showDialog<String>(
      context: context,
      builder: (context) => AlertDialog(
        scrollable: true,
        title: Text(tr(Msg.mobileEnterConnectionCode)),
        content: TextField(
          onChanged: (value) => code = value,
          autofocus: true,
          obscureText: true,
          enableSuggestions: false,
          autocorrect: false,
          decoration: InputDecoration(
            hintText: tr(Msg.mobilePasteAJoiPairLink),
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context),
            child: Text(tr(Msg.commonCancel)),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, code),
            child: Text(tr(Msg.homeConnect)),
          ),
        ],
      ),
    );
    if (value != null && context.mounted) await _connect(context, value);
  }

  Future<void> _scan(BuildContext context) async {
    final value = await Navigator.push<String>(
      context,
      MaterialPageRoute(builder: (_) => const PairingScannerPage()),
    );
    if (value != null && context.mounted) await _connect(context, value);
  }

  Future<void> _connect(BuildContext context, String value) async {
    try {
      await controller.connectFromQr(value);
    } catch (_) {
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(tr(Msg.mobileTheQrCodeIsInvalidOrExpired))),
        );
      }
    }
  }
}
