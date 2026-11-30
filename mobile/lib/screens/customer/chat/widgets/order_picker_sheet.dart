import 'package:flutter/material.dart';
import '../../../../core/constants/order_status_constants.dart';
import '../../../../core/theme/app_colors.dart';
import '../../../../services/order_service.dart';

class OrderPickerSheet extends StatefulWidget {
  final ValueChanged<String> onSelectPrompt;
  final Future<List<Map<String, dynamic>>> Function()? fetchOrdersOverride;

  const OrderPickerSheet({
    super.key,
    required this.onSelectPrompt,
    this.fetchOrdersOverride,
  });

  static Future<void> show(
    BuildContext context, {
    required ValueChanged<String> onSelectPrompt,
    Future<List<Map<String, dynamic>>> Function()? fetchOrdersOverride,
  }) {
    return showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (_) => OrderPickerSheet(
        onSelectPrompt: onSelectPrompt,
        fetchOrdersOverride: fetchOrdersOverride,
      ),
    );
  }

  @override
  State<OrderPickerSheet> createState() => _OrderPickerSheetState();
}

class _OrderPickerSheetState extends State<OrderPickerSheet> {
  final TextEditingController _searchController = TextEditingController();
  List<Map<String, dynamic>> _orders = [];
  bool _loading = true;
  String _search = '';

  @override
  void initState() {
    super.initState();
    _loadOrders();
  }

  @override
  void dispose() {
    _searchController.dispose();
    super.dispose();
  }

  Future<void> _loadOrders() async {
    setState(() => _loading = true);
    try {
      final fetched = await (widget.fetchOrdersOverride?.call() ?? OrderService.fetchOrders());
      if (!mounted) return;
      setState(() {
        _orders = fetched;
        _loading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() => _loading = false);
    }
  }

  List<Map<String, dynamic>> get _filteredOrders {
    final q = _search.trim().toLowerCase();
    if (q.isEmpty) return _orders;
    return _orders.where((ord) {
      final code = (ord['orderCode'] ?? ord['trackingCode'] ?? '').toString().toLowerCase();
      final name = (ord['receiverName'] ?? '').toString().toLowerCase();
      final phone = (ord['receiverPhone'] ?? '').toString();
      return code.contains(q) || name.contains(q) || phone.contains(q);
    }).toList();
  }

  void _pick(String prompt) {
    Navigator.pop(context);
    widget.onSelectPrompt(prompt);
  }

  @override
  Widget build(BuildContext context) {
    final bottomInset = MediaQuery.of(context).viewInsets.bottom;

    return Container(
      height: MediaQuery.of(context).size.height * 0.78,
      padding: EdgeInsets.only(bottom: bottomInset),
      decoration: const BoxDecoration(
        color: AppColors.pureWhite,
        borderRadius: BorderRadius.vertical(top: Radius.circular(20.0)),
      ),
      child: Column(
        children: [
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 16.0, vertical: 14.0),
            decoration: const BoxDecoration(
              color: AppColors.deepOnyx,
              borderRadius: BorderRadius.vertical(top: Radius.circular(20.0)),
            ),
            child: Row(
              children: [
                const Icon(Icons.inventory_2_outlined, color: AppColors.logisticsRed, size: 20.0),
                const SizedBox(width: 8.0),
                const Expanded(
                  child: Text(
                    'CHỌN ĐƠN HÀNG CỦA BẠN',
                    style: TextStyle(
                      fontSize: 13.5,
                      fontWeight: FontWeight.w800,
                      color: Colors.white,
                      letterSpacing: 0.4,
                    ),
                  ),
                ),
                IconButton(
                  icon: const Icon(Icons.close, color: Colors.white70, size: 20.0),
                  onPressed: () => Navigator.pop(context),
                ),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.all(12.0),
            child: TextField(
              controller: _searchController,
              onChanged: (val) => setState(() => _search = val),
              decoration: InputDecoration(
                hintText: 'Tìm theo mã đơn hoặc tên/SĐT người nhận...',
                hintStyle: const TextStyle(fontSize: 12.5, color: Colors.grey),
                prefixIcon: const Icon(Icons.search_rounded, size: 18.0, color: Colors.grey),
                filled: true,
                fillColor: const Color(0xFFF9FAFB),
                contentPadding: const EdgeInsets.symmetric(horizontal: 12.0, vertical: 10.0),
                border: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(10.0),
                  borderSide: const BorderSide(color: Color(0xFFE5E7EB)),
                ),
                enabledBorder: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(10.0),
                  borderSide: const BorderSide(color: Color(0xFFE5E7EB)),
                ),
              ),
            ),
          ),
          Expanded(
            child: _loading
                ? const Center(child: CircularProgressIndicator(color: AppColors.logisticsRed))
                : _filteredOrders.isEmpty
                    ? const Center(
                        child: Padding(
                          padding: EdgeInsets.all(24.0),
                          child: Text(
                            'Chưa tìm thấy đơn hàng phù hợp.',
                            style: TextStyle(fontSize: 13.0, color: AppColors.secondary),
                          ),
                        ),
                      )
                    : ListView.separated(
                        padding: const EdgeInsets.symmetric(horizontal: 12.0, vertical: 4.0),
                        itemCount: _filteredOrders.length,
                        separatorBuilder: (_, _) => const SizedBox(height: 8.0),
                        itemBuilder: (_, idx) {
                          final ord = _filteredOrders[idx];
                          final code = (ord['orderCode'] ?? ord['trackingCode'] ?? 'N/A').toString();
                          final statusRaw = (ord['status'] ?? '').toString();
                          final statusLabel = OrderStatusConstants.getStatusLabel(statusRaw);
                          final statusColor = OrderStatusConstants.getStatusColor(statusRaw);
                          final receiver = (ord['receiverName'] ?? '').toString();
                          final phone = (ord['receiverPhone'] ?? '').toString();
                          final address = (ord['deliveryAddressText'] ?? '').toString();

                          return Container(
                            padding: const EdgeInsets.all(12.0),
                            decoration: BoxDecoration(
                              color: AppColors.pureWhite,
                              borderRadius: BorderRadius.circular(12.0),
                              border: Border.all(color: const Color(0xFFE5E7EB)),
                            ),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Row(
                                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                  children: [
                                    Text(
                                      code,
                                      style: const TextStyle(
                                        fontSize: 13.0,
                                        fontWeight: FontWeight.bold,
                                        color: AppColors.deepOnyx,
                                      ),
                                    ),
                                    Container(
                                      padding: const EdgeInsets.symmetric(horizontal: 8.0, vertical: 2.0),
                                      decoration: BoxDecoration(
                                        color: statusColor.withValues(alpha: 0.1),
                                        borderRadius: BorderRadius.circular(12.0),
                                      ),
                                      child: Text(
                                        statusLabel,
                                        style: TextStyle(
                                          fontSize: 10.5,
                                          fontWeight: FontWeight.bold,
                                          color: statusColor,
                                        ),
                                      ),
                                    ),
                                  ],
                                ),
                                if (receiver.isNotEmpty) ...[
                                  const SizedBox(height: 4.0),
                                  Text(
                                    'Người nhận: $receiver${phone.isNotEmpty ? ' ($phone)' : ''}',
                                    style: const TextStyle(fontSize: 12.0, color: AppColors.deepOnyx),
                                  ),
                                ],
                                if (address.isNotEmpty)
                                  Text(
                                    'Đến: $address',
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: const TextStyle(fontSize: 11.5, color: AppColors.secondary),
                                  ),
                                const SizedBox(height: 8.0),
                                Wrap(
                                  spacing: 6.0,
                                  runSpacing: 6.0,
                                  children: [
                                    _chipBtn('Chọn đơn', AppColors.deepOnyx, Colors.white,
                                        () => _pick('Tôi chọn đơn hàng $code')),
                                    _chipBtn('Tra cứu', const Color(0xFFEFF6FF), Colors.blue.shade700,
                                        () => _pick('Kiểm tra vị trí đơn hàng $code của tôi')),
                                    _chipBtn('Hủy đơn', const Color(0xFFFEF2F2), AppColors.logisticsRed,
                                        () => _pick('Tôi muốn hủy đơn hàng $code')),
                                    _chipBtn('Đổi thông tin', const Color(0xFFFFFBEB), Colors.amber.shade800,
                                        () => _pick('Tôi muốn đổi thông tin người nhận / địa chỉ cho đơn hàng $code')),
                                  ],
                                ),
                              ],
                            ),
                          );
                        },
                      ),
          ),
        ],
      ),
    );
  }

  Widget _chipBtn(String label, Color bg, Color fg, VoidCallback onTap) {
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(6.0),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 9.0, vertical: 5.0),
        decoration: BoxDecoration(color: bg, borderRadius: BorderRadius.circular(6.0)),
        child: Text(label, style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600, color: fg)),
      ),
    );
  }
}
