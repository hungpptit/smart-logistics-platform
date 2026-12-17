import 'dart:convert';
import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:flutter_markdown/flutter_markdown.dart';
import '../../../../core/theme/app_colors.dart';
import '../../../../core/utils/chat_markdown_formatter.dart';
import '../../../../models/customer_chat_message.dart';
import 'action_confirmation_card.dart';
import 'draft_order_card.dart';
import 'escalation_card.dart';
import 'order_list_interactive_card.dart';
import 'tool_badges_row.dart';

class CustomerUserBubble extends StatelessWidget {
  final CustomerChatMessage msg;
  final VoidCallback onRetry;

  const CustomerUserBubble({
    super.key,
    required this.msg,
    required this.onRetry,
  });

  Uint8List? _safeDecodeBase64(String raw) {
    try {
      final clean = raw.contains(',') ? raw.split(',').last : raw;
      return base64Decode(clean);
    } catch (_) {
      return null;
    }
  }

  @override
  Widget build(BuildContext context) {
    final Uint8List? memoryBytes =
        msg.imageBase64 != null ? _safeDecodeBase64(msg.imageBase64!) : null;

    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6.0),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.end,
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Padding(
                padding: const EdgeInsets.only(right: 6.0, bottom: 2.0),
                child: Text(msg.time, style: const TextStyle(fontSize: 10.0, color: Colors.grey)),
              ),
              Flexible(
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 14.0, vertical: 10.0),
                  decoration: BoxDecoration(
                    color: msg.status == CustomerMessageStatus.failed
                        ? Colors.red.shade400
                        : AppColors.logisticsRed,
                    borderRadius: const BorderRadius.only(
                      topLeft: Radius.circular(16.0),
                      topRight: Radius.circular(16.0),
                      bottomLeft: Radius.circular(16.0),
                      bottomRight: Radius.circular(4.0),
                    ),
                    boxShadow: [
                      BoxShadow(
                        color: AppColors.logisticsRed.withValues(alpha: 0.22),
                        blurRadius: 6.0,
                        offset: const Offset(0, 2),
                      ),
                    ],
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.end,
                    children: [
                      if (memoryBytes != null) ...[
                        ClipRRect(
                          borderRadius: BorderRadius.circular(8.0),
                          child: Image.memory(
                            memoryBytes,
                            height: 140,
                            width: double.infinity,
                            fit: BoxFit.cover,
                            errorBuilder: (_, _, _) => const SizedBox.shrink(),
                          ),
                        ),
                        const SizedBox(height: 6.0),
                      ] else if (msg.imageUrl != null && msg.imageUrl!.isNotEmpty) ...[
                        ClipRRect(
                          borderRadius: BorderRadius.circular(8.0),
                          child: Image.network(
                            msg.imageUrl!,
                            height: 140,
                            width: double.infinity,
                            fit: BoxFit.cover,
                            errorBuilder: (_, _, _) => const SizedBox.shrink(),
                          ),
                        ),
                        const SizedBox(height: 6.0),
                      ],
                      if (msg.text.isNotEmpty)
                        MarkdownBody(
                          data: msg.text,
                          selectable: false,
                          styleSheet: MarkdownStyleSheet(
                            p: const TextStyle(
                              color: Colors.white,
                              fontSize: 13.5,
                              height: 1.4,
                              fontWeight: FontWeight.w500,
                            ),
                            strong: const TextStyle(
                              color: Colors.white,
                              fontSize: 13.5,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                        ),
                    ],
                  ),
                ),
              ),
            ],
          ),
          if (msg.status == CustomerMessageStatus.failed)
            Padding(
              padding: const EdgeInsets.only(top: 4.0),
              child: GestureDetector(
                onTap: onRetry,
                child: const Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(Icons.error_outline, size: 14.0, color: AppColors.logisticsRed),
                    SizedBox(width: 4.0),
                    Text(
                      'Gửi thất bại • Nhấn để thử lại',
                      style: TextStyle(
                        fontSize: 11.0,
                        color: AppColors.logisticsRed,
                        fontWeight: FontWeight.w600,
                      ),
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

class CustomerAiBubble extends StatelessWidget {
  final CustomerChatMessage msg;
  final bool isBusy;
  final ConfirmActionCallback onConfirmAction;
  final CancelActionCallback onCancelAction;
  final ValueChanged<String> onQuickPrompt;
  final VoidCallback onOpenOrderPicker;
  final VoidCallback? onOpenCreateOrderTab;

  const CustomerAiBubble({
    super.key,
    required this.msg,
    required this.isBusy,
    required this.onConfirmAction,
    required this.onCancelAction,
    required this.onQuickPrompt,
    required this.onOpenOrderPicker,
    this.onOpenCreateOrderTab,
  });

  List<Map<String, dynamic>> _extractOrders(Map<String, dynamic>? actionData) {
    final raw = actionData?['orders'];
    if (raw is! List) return const [];
    return raw
        .whereType<Map>()
        .map((m) => m.map((k, v) => MapEntry(k.toString(), v)))
        .toList();
  }

  @override
  Widget build(BuildContext context) {
    final action = msg.actionData;
    final bool requiresConfirm = action?['requiresConfirmation'] == true;
    final bool isDraft = !requiresConfirm && (action?['isDraft'] == true || action?['isDraftOrder'] == true);
    final bool isEscalation = action?['isEscalation'] == true;
    final bool isOrderList = action?['isOrderList'] == true;
    final List<Map<String, dynamic>> orderItems = isOrderList ? _extractOrders(action) : const [];

    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6.0),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.start,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            margin: const EdgeInsets.only(top: 2.0, right: 8.0),
            width: 32.0,
            height: 32.0,
            decoration: BoxDecoration(
              color: AppColors.logisticsRed.withValues(alpha: 0.1),
              shape: BoxShape.circle,
              border: Border.all(color: AppColors.logisticsRed.withValues(alpha: 0.25)),
            ),
            child: const Icon(Icons.smart_toy_rounded, color: AppColors.logisticsRed, size: 18.0),
          ),
          Flexible(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 14.0, vertical: 12.0),
                  decoration: BoxDecoration(
                    color: AppColors.pureWhite,
                    borderRadius: const BorderRadius.only(
                      topLeft: Radius.circular(4.0),
                      topRight: Radius.circular(16.0),
                      bottomLeft: Radius.circular(16.0),
                      bottomRight: Radius.circular(16.0),
                    ),
                    border: Border.all(color: const Color(0xFFE5E7EB)),
                    boxShadow: [
                      BoxShadow(
                        color: Colors.black.withValues(alpha: 0.03),
                        blurRadius: 6.0,
                        offset: const Offset(0, 2),
                      ),
                    ],
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      if (msg.toolsUsed.isNotEmpty) ToolBadgesRow(toolsUsed: msg.toolsUsed),
                      if (msg.imageUrl != null && msg.imageUrl!.isNotEmpty) ...[
                        ClipRRect(
                          borderRadius: BorderRadius.circular(8.0),
                          child: Image.network(
                            msg.imageUrl!,
                            height: 140,
                            width: double.infinity,
                            fit: BoxFit.cover,
                            errorBuilder: (_, _, _) => const SizedBox.shrink(),
                          ),
                        ),
                        const SizedBox(height: 6.0),
                      ],
                      MarkdownBody(
                        data: ChatMarkdownFormatter.format(_stripEmojiIcons(msg.text)),
                        selectable: false,
                        styleSheet: MarkdownStyleSheet(
                          p: const TextStyle(color: AppColors.deepOnyx, fontSize: 13.0, height: 1.5),
                          strong: const TextStyle(
                            color: AppColors.deepOnyx,
                            fontSize: 13.0,
                            fontWeight: FontWeight.w700,
                          ),
                          listBullet: const TextStyle(
                            color: AppColors.logisticsRed,
                            fontSize: 14.0,
                            fontWeight: FontWeight.bold,
                          ),
                          listIndent: 16.0,
                          blockSpacing: 8.0,
                        ),
                      ),
                      if (!isOrderList && !requiresConfirm) ...[
                        const SizedBox(height: 10.0),
                        const Divider(height: 1.0, color: Color(0xFFF3F4F6)),
                        const SizedBox(height: 8.0),
                        InkWell(
                          onTap: isBusy ? null : onOpenOrderPicker,
                          borderRadius: BorderRadius.circular(8.0),
                          child: Container(
                            padding: const EdgeInsets.symmetric(horizontal: 10.0, vertical: 6.0),
                            decoration: BoxDecoration(
                              color: const Color(0xFFFEF2F2),
                              borderRadius: BorderRadius.circular(8.0),
                              border: Border.all(color: AppColors.logisticsRed.withValues(alpha: 0.25)),
                            ),
                            child: const Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Icon(Icons.inventory_2_outlined, size: 14.0, color: AppColors.logisticsRed),
                                SizedBox(width: 6.0),
                                Text(
                                  'Chọn đơn hàng của bạn',
                                  style: TextStyle(
                                    fontSize: 11.5,
                                    fontWeight: FontWeight.w700,
                                    color: AppColors.logisticsRed,
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ],
                      if (requiresConfirm && action != null)
                        ActionConfirmationCard(
                          actionData: action,
                          messageCreatedAt: msg.createdAt,
                          onConfirm: onConfirmAction,
                          onCancel: onCancelAction,
                        ),
                      if (isDraft && action != null)
                        DraftOrderCard(
                          actionData: action,
                          onOpenCreateForm: onOpenCreateOrderTab,
                        ),
                      if (isEscalation && action != null)
                        EscalationCard(actionData: action),
                      if (orderItems.isNotEmpty)
                        OrderListInteractiveCard(
                          orders: orderItems,
                          isBusy: isBusy,
                          onQuickPrompt: onQuickPrompt,
                        ),
                    ],
                  ),
                ),
                Padding(
                  padding: const EdgeInsets.only(left: 4.0, top: 4.0),
                  child: Text(msg.time, style: const TextStyle(fontSize: 10.0, color: Colors.grey)),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  /// Strips unicode emoji characters for clean mobile chat display without altering backend/web.
  static String _stripEmojiIcons(String raw) {
    if (raw.isEmpty) return raw;
    const emojiPattern = r'[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE00}-\u{FE0F}\u{200D}\u{20E3}]';
    String text = raw.replaceAllMapped(
      RegExp(
        r'^[ \t]*(?:[-*][ \t]+)?(?:' + emojiPattern + r')+[ \t]*(?=\*{0,2}[^:\n]+:)',
        multiLine: true,
        unicode: true,
      ),
      (_) => '- ',
    );
    text = text.replaceAll(RegExp(emojiPattern, unicode: true), '');
    text = text.replaceAll(RegExp(r'^[ \t]+', multiLine: true), '');
    text = text.replaceAll(RegExp(r' {2,}'), ' ');
    return text.trim();
  }
}
