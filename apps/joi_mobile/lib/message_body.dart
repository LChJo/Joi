import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart' show SelectedContent;
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:url_launcher/url_launcher.dart';

import 'i18n.dart';

// Markdown blocks are separate paragraphs. Flutter concatenates selected
// fragments without separators, so keep their boundaries on the clipboard.
class _ParagraphSelection extends StaticSelectionContainerDelegate {
  @override
  SelectedContent? getSelectedContent() {
    final parts = [
      for (final block in selectables)
        if (block.getSelectedContent() case final data?) data.plainText,
    ];
    return parts.isEmpty ? null : SelectedContent(plainText: parts.join('\n'));
  }
}

class MessageBody extends StatefulWidget {
  const MessageBody(this.text, {super.key, this.scrollTables = false});
  final String text;
  final bool scrollTables;
  @override
  State<MessageBody> createState() => _MessageBodyState();
}

class _MessageBodyState extends State<MessageBody> {
  final selection = _ParagraphSelection();

  @override
  void dispose() {
    selection.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => LocalizedView(
    builder: (context) => SelectionArea(
      child: SelectionContainer(
        delegate: selection,
        child: MarkdownBody(
          data: widget.text,
          styleSheet: widget.scrollTables
              ? MarkdownStyleSheet.fromTheme(
                  Theme.of(context),
                ).copyWith(tableColumnWidth: const FixedColumnWidth(144))
              : null,
          imageBuilder: (_, _, _) => Text(tr(Msg.mobileImage)),
          onTapLink: (_, href, _) async {
            final uri = Uri.tryParse(href ?? '');
            if (uri == null || !['https', 'http'].contains(uri.scheme)) return;
            try {
              await launchUrl(uri, mode: LaunchMode.externalApplication);
            } catch (_) {
              if (context.mounted) {
                ScaffoldMessenger.of(context).showSnackBar(
                  SnackBar(
                    content: LocalizedView(
                      builder: (context) =>
                          Text(tr(Msg.mobileCouldNotOpenTheLinkCopyItToYour)),
                    ),
                  ),
                );
              }
            }
          },
        ),
      ),
    ),
  );
}
