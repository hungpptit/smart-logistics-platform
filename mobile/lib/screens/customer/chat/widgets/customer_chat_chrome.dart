import 'dart:io';
import 'package:flutter/material.dart';
import '../../../../core/theme/app_colors.dart';

class CustomerChatAppBarTitle extends StatelessWidget {
  final bool isClosed;
  final bool isAITyping;

  const CustomerChatAppBarTitle({
    super.key,
    required this.isClosed,
    required this.isAITyping,
  });

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        Container(
          width: 36.0,
          height: 36.0,
          decoration: BoxDecoration(
            color: AppColors.logisticsRed.withValues(alpha: 0.1),
            shape: BoxShape.circle,
            border: Border.all(color: AppColors.logisticsRed.withValues(alpha: 0.2)),
          ),
          child: const Icon(Icons.smart_toy_rounded, color: AppColors.logisticsRed, size: 20.0),
        ),
        const SizedBox(width: 10.0),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text(
                'Trợ lý AI CSKH Velocity',
                style: TextStyle(fontSize: 15.0, fontWeight: FontWeight.w700, color: AppColors.deepOnyx),
                overflow: TextOverflow.ellipsis,
              ),
              Row(
                children: [
                  Container(
                    width: 7.0,
                    height: 7.0,
                    decoration: BoxDecoration(
                      color: isClosed ? Colors.grey : const Color(0xFF10B981),
                      shape: BoxShape.circle,
                    ),
                  ),
                  const SizedBox(width: 4.0),
                  Text(
                    isClosed ? 'Phiên đã đóng' : (isAITyping ? 'Đang xử lý...' : 'Sẵn sàng hỗ trợ'),
                    style: TextStyle(
                      fontSize: 11.5,
                      color: isClosed ? Colors.grey : const Color(0xFF059669),
                      fontWeight: FontWeight.w500,
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ],
    );
  }
}

class CustomerQuickChipsBar extends StatelessWidget {
  final List<String> chips;
  final ValueChanged<String> onChipTap;
  final bool isDisabled;

  const CustomerQuickChipsBar({
    super.key,
    required this.chips,
    required this.onChipTap,
    this.isDisabled = false,
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      height: 48.0,
      color: AppColors.pureWhite,
      padding: const EdgeInsets.symmetric(vertical: 6.0),
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: 14.0),
        itemCount: chips.length,
        separatorBuilder: (_, _) => const SizedBox(width: 8.0),
        itemBuilder: (_, index) {
          final chip = chips[index];
          return ActionChip(
            label: Text(
              chip,
              style: const TextStyle(fontSize: 12.0, color: AppColors.deepOnyx, fontWeight: FontWeight.w500),
            ),
            backgroundColor: AppColors.surface,
            side: BorderSide(color: AppColors.surfaceContainerHighest.withValues(alpha: 0.8)),
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16.0)),
            onPressed: isDisabled ? null : () => onChipTap(chip),
          );
        },
      ),
    );
  }
}

class CustomerAttachedImageBar extends StatelessWidget {
  final File imageFile;
  final VoidCallback onClear;

  const CustomerAttachedImageBar({
    super.key,
    required this.imageFile,
    required this.onClear,
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14.0, vertical: 6.0),
      color: Colors.grey.shade100,
      child: Row(
        children: [
          ClipRRect(
            borderRadius: BorderRadius.circular(8.0),
            child: Image.file(imageFile, width: 44.0, height: 44.0, fit: BoxFit.cover),
          ),
          const SizedBox(width: 10.0),
          const Expanded(
            child: Text(
              'Đã đính kèm ảnh kiện hàng / phiếu gửi',
              style: TextStyle(fontSize: 12.0, fontWeight: FontWeight.w500),
            ),
          ),
          IconButton(
            icon: const Icon(Icons.close, size: 18.0, color: Colors.grey),
            onPressed: onClear,
          ),
        ],
      ),
    );
  }
}

class CustomerTypingIndicator extends StatelessWidget {
  const CustomerTypingIndicator({super.key});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6.0),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.start,
        children: [
          Container(
            margin: const EdgeInsets.only(top: 2.0, right: 8.0),
            width: 32.0,
            height: 32.0,
            decoration: BoxDecoration(
              color: AppColors.logisticsRed.withValues(alpha: 0.1),
              shape: BoxShape.circle,
              border: Border.all(color: AppColors.logisticsRed.withValues(alpha: 0.2)),
            ),
            child: const Icon(Icons.smart_toy_rounded, color: AppColors.logisticsRed, size: 18.0),
          ),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14.0, vertical: 10.0),
            decoration: BoxDecoration(
              color: AppColors.pureWhite,
              borderRadius: BorderRadius.circular(16.0),
              border: Border.all(color: const Color(0xFFE5E7EB)),
            ),
            child: const Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                SizedBox(
                  width: 14.0,
                  height: 14.0,
                  child: CircularProgressIndicator(strokeWidth: 2.0, color: AppColors.logisticsRed),
                ),
                SizedBox(width: 8.0),
                Text('Trợ lý AI đang trả lời...', style: TextStyle(fontSize: 12.0, color: Colors.grey)),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class CustomerClosedSessionBanner extends StatelessWidget {
  final VoidCallback onStartNew;

  const CustomerClosedSessionBanner({super.key, required this.onStartNew});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14.0, vertical: 10.0),
      color: const Color(0xFFFFFBEB),
      child: Row(
        children: [
          Icon(Icons.schedule_rounded, size: 18.0, color: Colors.amber.shade800),
          const SizedBox(width: 8.0),
          Expanded(
            child: Text(
              'Phiên chat đã đóng do không phản hồi sau 5 phút. Nhấn để mở phiên mới hoặc nhắn tiếp.',
              style: TextStyle(fontSize: 11.5, color: Colors.amber.shade900, fontWeight: FontWeight.w500),
            ),
          ),
          TextButton(
            onPressed: onStartNew,
            child: const Text(
              'Phiên mới',
              style: TextStyle(fontWeight: FontWeight.bold, color: AppColors.logisticsRed),
            ),
          ),
        ],
      ),
    );
  }
}

class CustomerChatInputBar extends StatelessWidget {
  final TextEditingController controller;
  final bool isBusy;
  final VoidCallback onPickImage;
  final VoidCallback onPickOrder;
  final VoidCallback onSend;

  const CustomerChatInputBar({
    super.key,
    required this.controller,
    required this.isBusy,
    required this.onPickImage,
    required this.onPickOrder,
    required this.onSend,
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8.0, vertical: 8.0),
      decoration: BoxDecoration(
        color: AppColors.pureWhite,
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.05),
            blurRadius: 10.0,
            offset: const Offset(0, -2),
          ),
        ],
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          IconButton(
            icon: const Icon(Icons.photo_camera_back_outlined, color: AppColors.deepOnyx, size: 22.0),
            tooltip: 'Đính kèm ảnh kiện hàng',
            onPressed: isBusy ? null : onPickImage,
          ),
          IconButton(
            icon: const Icon(Icons.inventory_2_outlined, color: AppColors.logisticsRed, size: 22.0),
            tooltip: 'Chọn đơn hàng',
            onPressed: isBusy ? null : onPickOrder,
          ),
          Expanded(
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 14.0, vertical: 2.0),
              decoration: BoxDecoration(
                color: const Color(0xFFF3F4F6),
                borderRadius: BorderRadius.circular(20.0),
                border: Border.all(color: const Color(0xFFE5E7EB)),
              ),
              child: TextField(
                controller: controller,
                enabled: !isBusy,
                minLines: 1,
                maxLines: 5,
                maxLength: 2000,
                buildCounter: (_, {required currentLength, required isFocused, maxLength}) => null,
                keyboardType: TextInputType.multiline,
                textInputAction: TextInputAction.newline,
                style: const TextStyle(fontSize: 13.5, color: AppColors.deepOnyx, height: 1.4),
                decoration: const InputDecoration(
                  hintText: 'Nhập câu hỏi của quý khách...',
                  hintStyle: TextStyle(fontSize: 12.5, color: Colors.grey),
                  border: InputBorder.none,
                  enabledBorder: InputBorder.none,
                  focusedBorder: InputBorder.none,
                  disabledBorder: InputBorder.none,
                  isDense: true,
                  contentPadding: EdgeInsets.symmetric(vertical: 9.0),
                ),
              ),
            ),
          ),
          const SizedBox(width: 8.0),
          Padding(
            padding: const EdgeInsets.only(bottom: 2.0),
            child: InkWell(
              onTap: isBusy ? null : onSend,
              borderRadius: BorderRadius.circular(24.0),
              child: Container(
                width: 42.0,
                height: 42.0,
                decoration: BoxDecoration(
                  color: isBusy ? Colors.grey : AppColors.logisticsRed,
                  shape: BoxShape.circle,
                  boxShadow: [
                    BoxShadow(
                      color: AppColors.logisticsRed.withValues(alpha: 0.3),
                      blurRadius: 6.0,
                      offset: const Offset(0, 2),
                    ),
                  ],
                ),
                child: const Icon(Icons.send_rounded, color: Colors.white, size: 20.0),
              ),
            ),
          ),
        ],
      ),
    );
  }
}
