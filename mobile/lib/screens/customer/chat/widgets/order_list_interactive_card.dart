import 'package:flutter/material.dart';
import '../../../../core/constants/order_status_constants.dart';
import '../../../../core/theme/app_colors.dart';

class OrderListInteractiveCard extends StatelessWidget {
  final List<Map<String, dynamic>> orders;
  final ValueChanged<String> onQuickPrompt;
  final bool isBusy;

  const OrderListInteractiveCard({
    super.key,
    required this.orders,
    required this.onQuickPrompt,
    this.isBusy = false,
  });

  @override
  Widget build(BuildContext context) {
    if (orders.isEmpty) return const SizedBox.shrink();

    return Container(
      margin: const EdgeInsets.only(top: 10.0),
      padding: const EdgeInsets.all(12.0),
      decoration: BoxDecoration(
        color: const Color(0xFFEFF6FF),
        borderRadius: BorderRadius.circular(12.0),
        border: Border.all(color: Colors.blue.shade200),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(Icons.inventory_2_rounded, size: 16.0, color: Colors.blue.shade700),
              const SizedBox(width: 6.0),
              Expanded(
                child: Text(
                  'DANH SÁCH ĐƠN HÀNG CỦA BẠN (${orders.length})',
                  style: TextStyle(
                    fontSize: 11.5,
                    fontWeight: FontWeight.w800,
                    color: Colors.blue.shade900,
                    letterSpacing: 0.3,
                  ),
                ),
              ),
            ],
          ),
          const Divider(height: 14.0, color: Color(0xFFBFDBFE)),
          ...orders.map((ord) {
            final String orderCode = ord['orderCode']?.toString() ?? 'N/A';
            final String statusRaw = ord['status']?.toString() ?? '';
            final String statusLabel = OrderStatusConstants.getStatusLabel(statusRaw);
            final Color statusColor = OrderStatusConstants.getStatusColor(statusRaw);
            final String? receiverName = ord['receiverName']?.toString();
            final String? deliveryAddress =
                ord['deliveryAddress']?.toString() ?? ord['deliveryAddressText']?.toString();

            return Container(
              margin: const EdgeInsets.only(bottom: 8.0),
              padding: const EdgeInsets.all(10.0),
              decoration: BoxDecoration(
                color: AppColors.pureWhite,
                borderRadius: BorderRadius.circular(10.0),
                border: Border.all(color: const Color(0xFFE5E7EB)),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Flexible(
                        child: Text(
                          orderCode,
                          style: const TextStyle(
                            fontSize: 12.5,
                            fontWeight: FontWeight.bold,
                            color: AppColors.deepOnyx,
                          ),
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 8.0, vertical: 2.0),
                        decoration: BoxDecoration(
                          color: statusColor.withValues(alpha: 0.1),
                          borderRadius: BorderRadius.circular(12.0),
                          border: Border.all(color: statusColor.withValues(alpha: 0.35)),
                        ),
                        child: Text(
                          statusLabel,
                          style: TextStyle(fontSize: 10.0, fontWeight: FontWeight.bold, color: statusColor),
                        ),
                      ),
                    ],
                  ),
                  if ((receiverName != null && receiverName.isNotEmpty) ||
                      (deliveryAddress != null && deliveryAddress.isNotEmpty)) ...[
                    const SizedBox(height: 4.0),
                    Text(
                      [
                        if (receiverName != null && receiverName.isNotEmpty) 'Giao đến: $receiverName',
                        if (deliveryAddress != null && deliveryAddress.isNotEmpty) deliveryAddress,
                      ].join(' • '),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(fontSize: 11.0, color: AppColors.secondary),
                    ),
                  ],
                  const Divider(height: 12.0, color: Color(0xFFF3F4F6)),
                  Column(
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: _quickActionBtn(
                              label: 'Chọn đơn',
                              icon: Icons.check_rounded,
                              bgColor: AppColors.deepOnyx,
                              fgColor: Colors.white,
                              onTap: isBusy ? null : () => onQuickPrompt('Tôi chọn đơn hàng $orderCode'),
                            ),
                          ),
                          const SizedBox(width: 8.0),
                          Expanded(
                            child: _quickActionBtn(
                              label: 'Tra cứu',
                              icon: Icons.search_rounded,
                              bgColor: const Color(0xFFEFF6FF),
                              fgColor: Colors.blue.shade700,
                              borderColor: Colors.blue.shade200,
                              onTap: isBusy
                                  ? null
                                  : () => onQuickPrompt('Kiểm tra vị trí đơn hàng $orderCode của tôi'),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 6.0),
                      Row(
                        children: [
                          Expanded(
                            child: _quickActionBtn(
                              label: 'Đổi thông tin',
                              icon: Icons.edit_outlined,
                              bgColor: const Color(0xFFFFFBEB),
                              fgColor: Colors.amber.shade800,
                              borderColor: Colors.amber.shade300,
                              onTap: isBusy
                                  ? null
                                  : () => onQuickPrompt(
                                        'Tôi muốn đổi thông tin người nhận / địa chỉ cho đơn hàng $orderCode',
                                      ),
                            ),
                          ),
                          const SizedBox(width: 8.0),
                          Expanded(
                            child: _quickActionBtn(
                              label: 'Hủy đơn',
                              icon: Icons.cancel_outlined,
                              bgColor: const Color(0xFFFEF2F2),
                              fgColor: AppColors.logisticsRed,
                              borderColor: AppColors.logisticsRed.withValues(alpha: 0.3),
                              onTap: isBusy ? null : () => onQuickPrompt('Tôi muốn hủy đơn hàng $orderCode'),
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                ],
              ),
            );
          }),
        ],
      ),
    );
  }

  Widget _quickActionBtn({
    required String label,
    required IconData icon,
    required Color bgColor,
    required Color fgColor,
    Color? borderColor,
    VoidCallback? onTap,
  }) {
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(8.0),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 8.0, vertical: 7.0),
        decoration: BoxDecoration(
          color: bgColor,
          borderRadius: BorderRadius.circular(8.0),
          border: borderColor != null ? Border.all(color: borderColor) : null,
        ),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Icon(icon, size: 13.0, color: fgColor),
            const SizedBox(width: 5.0),
            Flexible(
              child: Text(
                label,
                style: TextStyle(fontSize: 11.0, fontWeight: FontWeight.w600, color: fgColor),
                overflow: TextOverflow.ellipsis,
                maxLines: 1,
              ),
            ),
          ],
        ),
      ),
    );
  }
}
