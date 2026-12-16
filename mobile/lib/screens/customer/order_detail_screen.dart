import 'package:flutter/material.dart';
import '../../core/theme/app_colors.dart';
import '../../core/theme/app_typography.dart';
import '../../core/theme/app_styles.dart';
import '../../core/utils/currency_formatter.dart';
import '../../core/utils/payment_eligibility.dart';
import '../../services/order_service.dart';
import '../../widgets/zalopay_payment_dialog.dart';
import 'tabs/create_order_tab.dart';
import 'widgets/order_route_checklist_card.dart';

class OrderDetailScreen extends StatefulWidget {
  const OrderDetailScreen({super.key});

  @override
  State<OrderDetailScreen> createState() => _OrderDetailScreenState();
}

class _OrderDetailScreenState extends State<OrderDetailScreen> {
  String _orderId = '';
  Map<String, dynamic>? _order;
  bool _isLoading = true;
  String? _error;
  bool _isCancelling = false;
  bool _isUpdatingStatus = false;

  void _handleUpdateStatus(String newStatus) async {
    final confirm = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(
          'Xác nhận sẵn sàng lấy hàng',
          style: AppTypography.headlineMd.copyWith(fontWeight: FontWeight.bold),
        ),
        content: const Text('Bạn có chắc chắn hàng đã chuẩn bị xong và sẵn sàng cho shipper/tài xế đến lấy không?'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('Hủy'),
          ),
          ElevatedButton(
            onPressed: () => Navigator.pop(context, true),
            style: ElevatedButton.styleFrom(
              backgroundColor: const Color(0xFF16A34A),
              foregroundColor: AppColors.pureWhite,
            ),
            child: const Text('Xác nhận'),
          ),
        ],
      ),
    );

    if (confirm != true) return;

    setState(() => _isUpdatingStatus = true);
    final res = await OrderService.updateOrderStatus(_orderId, newStatus);
    setState(() => _isUpdatingStatus = false);

    if (!mounted) return;
    if (res['success'] == true) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(res['message'] ?? 'Đã xác nhận sẵn sàng lấy hàng!'),
          backgroundColor: const Color(0xFF16A34A),
        ),
      );
      _loadOrderDetail();
    } else {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(res['message'] ?? 'Không thể cập nhật trạng thái.'),
          backgroundColor: AppColors.logisticsRed,
        ),
      );
    }
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final args = ModalRoute.of(context)?.settings.arguments as Map<String, dynamic>?;
    if (args != null && _orderId.isEmpty) {
      _orderId = args['orderId'] ?? '';
      _loadOrderDetail();
    }
  }

  Future<void> _loadOrderDetail() async {
    setState(() {
      _isLoading = true;
      _error = null;
    });

    final data = await OrderService.fetchOrderDetail(_orderId);

    if (mounted) {
      setState(() {
        _isLoading = false;
        if (data != null) {
          _order = data;
        } else {
          _error = 'Không thể lấy thông tin chi tiết đơn hàng.';
        }
      });
    }
  }

  void _handleCancelOrder() async {
    final confirm = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(
          'Xác nhận hủy đơn',
          style: AppTypography.headlineMd.copyWith(fontWeight: FontWeight.bold),
        ),
        content: const Text('Bạn có chắc chắn muốn hủy đơn hàng này không? Hành động này không thể hoàn tác.'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('Bỏ qua'),
          ),
          ElevatedButton(
            onPressed: () => Navigator.pop(context, true),
            style: ElevatedButton.styleFrom(
              backgroundColor: AppColors.logisticsRed,
              foregroundColor: AppColors.pureWhite,
            ),
            child: const Text('Xác nhận hủy'),
          ),
        ],
      ),
    );

    if (confirm != true) return;

    setState(() {
      _isCancelling = true;
    });

    final res = await OrderService.cancelOrder(_orderId);

    if (mounted) {
      setState(() {
        _isCancelling = false;
      });

      if (res['success'] == true) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(res['message'] ?? 'Hủy đơn hàng thành công!'),
            backgroundColor: const Color(0xFF166534),
          ),
        );
        Navigator.pop(context);
      } else {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(res['message'] ?? 'Không thể hủy đơn hàng.'),
            backgroundColor: AppColors.error,
          ),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.cloudGray,
      appBar: AppBar(
        title: const Text('Chi tiết đơn hàng'),
        backgroundColor: AppColors.pureWhite,
        foregroundColor: AppColors.deepOnyx,
        elevation: 0.5,
        leading: IconButton(
          icon: const Icon(Icons.arrow_back),
          onPressed: () => Navigator.pop(context),
        ),
      ),
      body: _buildBody(),
    );
  }

  Widget _buildBody() {
    if (_isLoading) {
      return const Center(child: CircularProgressIndicator(color: AppColors.logisticsRed));
    }

    if (_error != null) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24.0),
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              const Icon(Icons.error_outline, size: 48.0, color: AppColors.secondary),
              const SizedBox(height: 16.0),
              Text(_error!, style: AppTypography.bodyMd, textAlign: TextAlign.center),
              const SizedBox(height: 16.0),
              ElevatedButton(
                onPressed: _loadOrderDetail,
                style: ElevatedButton.styleFrom(backgroundColor: AppColors.logisticsRed),
                child: const Text('Tải lại'),
              ),
            ],
          ),
        ),
      );
    }

    if (_order == null) return const SizedBox();

    final status = _order!['status'] ?? 'CREATED';
    final code = _order!['orderCode'] ?? '';
    final canEdit = status == 'CREATED';
    final canCancel = status == 'CREATED' || status == 'READY_FOR_PICKUP' || status == 'PENDING' || status == 'DRAFT';
    final canMarkReady = status == 'CREATED' || status == 'PENDING' || status == 'DRAFT';

    return SafeArea(
      child: Column(
        children: [
          Expanded(
            child: SingleChildScrollView(
              physics: const BouncingScrollPhysics(),
              padding: const EdgeInsets.all(AppStyles.marginMobile),
              child: Column(
                children: [
                  // QR label card
                  _buildQRCard(code),
                  const SizedBox(height: 16.0),

                  // Order Info Card
                  _buildOrderInfoCard(),
                  const SizedBox(height: 16.0),

                  // Cost Breakdown Card
                  _buildCostBreakdownCard(),
                  const SizedBox(height: 16.0),

                  // Timeline Card
                  _buildTimelineCard(),
                  const SizedBox(height: 20.0),
                ],
              ),
            ),
          ),
          if (canEdit || canCancel || canMarkReady)
            Container(
              padding: const EdgeInsets.all(AppStyles.marginMobile),
              decoration: const BoxDecoration(
                color: AppColors.pureWhite,
                border: Border(top: BorderSide(color: AppColors.surfaceContainerHighest)),
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (canEdit) ...[
                    SizedBox(
                      width: double.infinity,
                      height: 44.0,
                      child: OutlinedButton.icon(
                        onPressed: (_isCancelling || _isUpdatingStatus)
                            ? null
                            : () async {
                                final updated = await Navigator.of(context).push<bool>(
                                  MaterialPageRoute(
                                    builder: (_) => CreateOrderTab(
                                      editingOrder: _order,
                                      onOrderCreated: () {
                                        Navigator.of(context).pop(true);
                                      },
                                    ),
                                  ),
                                );
                                if (updated == true && mounted) {
                                  _loadOrderDetail();
                                }
                              },
                        icon: const Icon(Icons.edit_outlined, size: 18.0, color: Color(0xFFB45309)),
                        label: const Text(
                          'CHỈNH SỬA ĐƠN HÀNG',
                          style: TextStyle(
                            fontWeight: FontWeight.bold,
                            color: Color(0xFFB45309),
                            fontSize: 13.0,
                          ),
                        ),
                        style: OutlinedButton.styleFrom(
                          backgroundColor: const Color(0xFFFFFBEB),
                          side: const BorderSide(color: Color(0xFFF59E0B), width: 1.5),
                          shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedLg),
                        ),
                      ),
                    ),
                    const SizedBox(height: 8.0),
                  ],
                  if (canMarkReady) ...[
                    SizedBox(
                      width: double.infinity,
                      height: 48.0,
                      child: ElevatedButton.icon(
                        onPressed: (_isCancelling || _isUpdatingStatus) ? null : () => _handleUpdateStatus('READY_FOR_PICKUP'),
                        icon: const Icon(Icons.check_circle_outline, color: AppColors.pureWhite),
                        label: _isUpdatingStatus
                            ? const SizedBox(
                                width: 20.0,
                                height: 20.0,
                                child: CircularProgressIndicator(color: AppColors.pureWhite, strokeWidth: 2.0),
                              )
                            : Text(
                                'SẴN SÀNG LẤY HÀNG',
                                style: AppTypography.button.copyWith(fontWeight: FontWeight.bold, color: AppColors.pureWhite),
                              ),
                        style: ElevatedButton.styleFrom(
                          backgroundColor: const Color(0xFF16A34A),
                          foregroundColor: AppColors.pureWhite,
                          shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedLg),
                          elevation: 0,
                        ),
                      ),
                    ),
                    const SizedBox(height: 8.0),
                  ],
                  if (canCancel)
                    SizedBox(
                      width: double.infinity,
                      height: 44.0,
                      child: ElevatedButton(
                        onPressed: (_isCancelling || _isUpdatingStatus) ? null : _handleCancelOrder,
                        style: ElevatedButton.styleFrom(
                          backgroundColor: AppColors.logisticsRed,
                          foregroundColor: AppColors.pureWhite,
                          disabledBackgroundColor: AppColors.logisticsRed.withValues(alpha: 0.5),
                          shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedLg),
                          elevation: 0,
                        ),
                        child: _isCancelling
                            ? const SizedBox(
                                width: 20.0,
                                height: 20.0,
                                child: CircularProgressIndicator(color: AppColors.pureWhite, strokeWidth: 2.0),
                              )
                            : Text(
                                'HỦY ĐƠN HÀNG',
                                style: AppTypography.button.copyWith(fontWeight: FontWeight.bold),
                              ),
                      ),
                    ),
                ],
              ),
            ),
        ],
      ),
    );
  }

  Widget _buildQRCard(String code) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(20.0),
      decoration: BoxDecoration(
        color: AppColors.pureWhite,
        borderRadius: AppStyles.roundedXl,
        border: Border.all(color: AppColors.surfaceContainerHighest),
        boxShadow: AppStyles.ambientShadow,
      ),
      child: Column(
        children: [
          Text(
            'Mã vận đơn',
            style: AppTypography.labelLg.copyWith(color: AppColors.secondary),
          ),
          const SizedBox(height: 4.0),
          Text(
            code,
            style: AppTypography.headlineLgMobile.copyWith(
              fontWeight: FontWeight.bold,
              color: AppColors.logisticsRed,
            ),
          ),
          const SizedBox(height: 16.0),
          // 1D Barcode Code 128
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 16.0, vertical: 8.0),
            decoration: BoxDecoration(
              color: Colors.white,
              border: Border.all(color: AppColors.surfaceContainerHighest),
              borderRadius: AppStyles.roundedLg,
            ),
            child: Column(
              children: [
                Image.network(
                  'https://bwipjs-api.metafloor.com/?bcid=code128&text=$code&scale=2&height=12',
                  height: 60.0,
                  fit: BoxFit.contain,
                  errorBuilder: (context, error, stackTrace) => Container(
                    height: 50.0,
                    alignment: Alignment.center,
                    child: Text(
                      '||||||||||||||||||||||||||||\n$code',
                      style: const TextStyle(fontFamily: 'monospace', fontSize: 12, fontWeight: FontWeight.bold),
                      textAlign: TextAlign.center,
                    ),
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 16.0),
          // 2D QR Code
          Container(
            padding: const EdgeInsets.all(12.0),
            decoration: BoxDecoration(
              border: Border.all(color: AppColors.surfaceContainerHighest),
              borderRadius: AppStyles.roundedLg,
            ),
            child: Image.network(
              'https://api.qrserver.com/v1/create-qr-code/?size=150x150&data=$code',
              width: 140.0,
              height: 140.0,
              errorBuilder: (context, error, stackTrace) => const Icon(
                Icons.qr_code,
                size: 140.0,
                color: AppColors.secondary,
              ),
            ),
          ),
          const SizedBox(height: 12.0),
          Text(
            'In nhãn Vận đơn (Mã vạch 1D & QR Code) dán lên bưu kiện để Shipper quét khi giao nhận',
            style: AppTypography.labelMd.copyWith(color: AppColors.secondary),
            textAlign: TextAlign.center,
          ),
        ],
      ),
    );
  }

  Widget _buildOrderInfoCard() {
    final senderName = _order!['senderName'] ?? '';
    final senderPhone = _order!['senderPhone'] ?? '';
    final senderAddress = _order!['senderAddressLine1'] ?? '';

    final receiverName = _order!['receiverName'] ?? '';
    final receiverPhone = _order!['receiverPhone'] ?? '';
    final receiverAddress = _order!['receiverAddressLine1'] ?? '';

    final service = _order!['service'] != null ? _order!['service']['serviceName'] ?? '' : '';

    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(20.0),
      decoration: BoxDecoration(
        color: AppColors.pureWhite,
        borderRadius: AppStyles.roundedXl,
        border: Border.all(color: AppColors.surfaceContainerHighest),
        boxShadow: AppStyles.ambientShadow,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'Thông tin vận chuyển',
            style: AppTypography.headlineMd.copyWith(
              fontWeight: FontWeight.bold,
              color: AppColors.deepOnyx,
            ),
          ),
          const SizedBox(height: 16.0),

          // Sender
          _buildInfoRow(
            icon: Icons.circle,
            iconColor: const Color(0xFF1E40AF),
            title: 'Người gửi: $senderName ($senderPhone)',
            desc: senderAddress,
          ),
          const SizedBox(height: 16.0),

          // Receiver
          _buildInfoRow(
            icon: Icons.location_on,
            iconColor: AppColors.logisticsRed,
            title: 'Người nhận: $receiverName ($receiverPhone)',
            desc: receiverAddress,
          ),
          const SizedBox(height: 16.0),
          const Divider(),
          const SizedBox(height: 12.0),

          // Service Level
          Row(
            children: [
              const Icon(Icons.local_shipping_outlined, color: AppColors.secondary, size: 20.0),
              const SizedBox(width: 8.0),
              Expanded(
                child: RichText(
                  text: TextSpan(
                    style: AppTypography.bodyMd.copyWith(color: AppColors.deepOnyx),
                    children: [
                      const TextSpan(text: 'Dịch vụ: '),
                      TextSpan(
                        text: service,
                        style: const TextStyle(fontWeight: FontWeight.bold),
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ),
          if (_order!['activeExpressDriver'] is Map) ...[
            const SizedBox(height: 10.0),
            Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(horizontal: 12.0, vertical: 10.0),
              decoration: BoxDecoration(
                color: const Color(0xFFECFDF5),
                borderRadius: BorderRadius.circular(10.0),
                border: Border.all(color: const Color(0xFFA7F3D0)),
              ),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Icon(Icons.electric_bolt, color: Color(0xFF059669), size: 18.0),
                  const SizedBox(width: 8.0),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          'Tài xế Hỏa tốc phụ trách',
                          style: AppTypography.labelMd.copyWith(
                            color: const Color(0xFF065F46),
                            fontWeight: FontWeight.bold,
                          ),
                        ),
                        const SizedBox(height: 2.0),
                        Text(
                          [
                            _order!['activeExpressDriver']['driverName']?.toString() ?? '',
                            if ((_order!['activeExpressDriver']['driverPhone']?.toString() ?? '').isNotEmpty)
                              '(${_order!['activeExpressDriver']['driverPhone']})',
                            if ((_order!['activeExpressDriver']['vehiclePlate']?.toString() ?? '').isNotEmpty)
                              '• ${_order!['activeExpressDriver']['vehiclePlate']}',
                          ].where((e) => e.isNotEmpty).join(' '),
                          style: AppTypography.bodyMd.copyWith(
                            color: const Color(0xFF064E3B),
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }

  Widget _buildInfoRow({
    required IconData icon,
    required Color iconColor,
    required String title,
    required String desc,
  }) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.only(top: 4.0),
          child: Icon(icon, color: iconColor, size: 14.0),
        ),
        const SizedBox(width: 12.0),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                title,
                style: AppTypography.bodyMd.copyWith(
                  fontWeight: FontWeight.bold,
                  color: AppColors.deepOnyx,
                ),
              ),
              const SizedBox(height: 4.0),
              Text(
                desc,
                style: AppTypography.labelLg.copyWith(color: AppColors.secondary),
              ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _buildCostBreakdownCard() {
    final rawShipping = _order!['estimatedShippingFee'] ?? _order!['shippingFee'] ?? _order!['payment']?['shippingFee'] ?? _order!['payment']?['finalShippingFee'];
    final rawInsurance = _order!['estimatedInsuranceFee'] ?? _order!['insuranceFee'] ?? _order!['payment']?['insuranceFee'] ?? _order!['payment']?['finalInsuranceFee'];
    final rawCod = _order!['estimatedCodAmount'] ?? _order!['codAmount'] ?? _order!['payment']?['codAmount'] ?? _order!['payment']?['finalCodAmount'];

    final double shippingFee = rawShipping != null ? (double.tryParse(rawShipping.toString()) ?? 0.0) : 0.0;
    final double insuranceFee = rawInsurance != null ? (double.tryParse(rawInsurance.toString()) ?? 0.0) : 0.0;
    final double codAmount = rawCod != null ? (double.tryParse(rawCod.toString()) ?? 0.0) : 0.0;

    final paymentInfo = _order!['payment'];
    final String feePayer = (paymentInfo?['feePayer'] ?? _order!['feePayer'] ?? 'SENDER').toString();
    final String feePayerText = feePayer == 'RECEIVER' ? 'NGƯỜI NHẬN' : 'NGƯỜI GỬI';

    final rawPaymentAmount = paymentInfo?['amount'];
    final rawTotal = rawPaymentAmount ?? _order!['estimatedTotalAmount'] ?? _order!['totalAmount'];
    final parsedTotal = rawTotal != null ? (double.tryParse(rawTotal.toString()) ?? 0.0) : 0.0;
    final double totalAmount = parsedTotal > 0 ? parsedTotal : (shippingFee + insuranceFee + codAmount);

    final paymentMethod = paymentInfo != null ? (paymentInfo['paymentMethod'] ?? 'CASH') : 'CASH';
    final shippingPaymentStatus = resolveShippingPaymentStatus(_order);
    final showZaloPayButton = canPrepayShipping(_order) && (shippingFee + insuranceFee) > 0;

    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(20.0),
      decoration: BoxDecoration(
        color: AppColors.pureWhite,
        borderRadius: AppStyles.roundedXl,
        border: Border.all(color: AppColors.surfaceContainerHighest),
        boxShadow: AppStyles.ambientShadow,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'Mục thanh toán',
            style: AppTypography.headlineMd.copyWith(
              fontWeight: FontWeight.bold,
              color: AppColors.deepOnyx,
            ),
          ),
          const SizedBox(height: 16.0),
          _buildPriceRow('Cước vận chuyển gốc:', formatCurrency(shippingFee)),
          if (insuranceFee > 0)
            _buildPriceRow('Phí bảo hiểm khai giá:', formatCurrency(insuranceFee)),
          if (codAmount > 0)
            _buildPriceRow('Tiền thu hộ COD:', formatCurrency(codAmount), isHighlight: true),
          const Divider(),
          const SizedBox(height: 8.0),
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text(
                'Tổng chi phí đơn:',
                style: AppTypography.bodyMd.copyWith(
                  fontWeight: FontWeight.bold,
                  color: AppColors.deepOnyx,
                ),
              ),
              Text(
                formatCurrency(totalAmount),
                style: AppTypography.headlineLgMobile.copyWith(
                  fontWeight: FontWeight.bold,
                  color: AppColors.logisticsRed,
                  fontSize: 18.0,
                ),
              ),
            ],
          ),
          const SizedBox(height: 12.0),
          Container(
            width: double.infinity,
            padding: const EdgeInsets.all(10.0),
            decoration: BoxDecoration(
              color: AppColors.cloudGray,
              borderRadius: BorderRadius.circular(8.0),
            ),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Thanh toán bởi:',
                  style: AppTypography.labelLg.copyWith(color: AppColors.secondary, fontWeight: FontWeight.w600),
                ),
                const SizedBox(width: 8.0),
                Expanded(
                  child: Text(
                    '$feePayerText ($paymentMethod)',
                    textAlign: TextAlign.end,
                    softWrap: true,
                    style: AppTypography.labelLg.copyWith(color: AppColors.deepOnyx, fontWeight: FontWeight.bold),
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 12.0),
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Flexible(
                child: Text(
                  'Trạng thái cước:',
                  style: AppTypography.labelLg.copyWith(color: AppColors.secondary),
                ),
              ),
              const SizedBox(width: 8.0),
              _buildPaymentStatusChip(shippingPaymentStatus),
            ],
          ),
          if (showZaloPayButton) ...[
            const SizedBox(height: 16.0),
            SizedBox(
              width: double.infinity,
              height: 46.0,
              child: ElevatedButton.icon(
                onPressed: () => _handlePayWithZaloPay(shippingFee + insuranceFee),
                icon: const Icon(Icons.account_balance_wallet_rounded, size: 18.0),
                label: Text(
                  'THANH TOÁN CƯỚC ZALOPAY (${formatCurrency(shippingFee + insuranceFee)})',
                  style: AppTypography.labelLg.copyWith(
                    color: AppColors.pureWhite,
                    fontWeight: FontWeight.bold,
                  ),
                ),
                style: ElevatedButton.styleFrom(
                  backgroundColor: const Color(0xFF0068FF),
                  foregroundColor: AppColors.pureWhite,
                  shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedLg),
                  elevation: 0,
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }

  Future<void> _handlePayWithZaloPay(double amountToPay) async {
    final orderId = (_order?['id'] ?? _orderId).toString();
    final orderCode = (_order?['orderCode'] ?? orderId).toString();
    if (orderId.isEmpty) return;

    final paid = await showZaloPayPaymentDialog(
      context: context,
      orderId: orderId,
      orderCode: orderCode,
      transactionType: 'PREPAY_SHIPPING',
      expectedAmount: amountToPay,
      onPaymentSuccess: () {
        if (mounted) {
          _loadOrderDetail();
        }
      },
    );

    if (paid == true && mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Cước vận chuyển đã được thanh toán qua ZaloPay!'),
          backgroundColor: Color(0xFF16A34A),
        ),
      );
      _loadOrderDetail();
    }
  }

  Widget _buildPriceRow(String label, String value, {bool isHighlight = false}) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4.0),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Text(label, style: AppTypography.bodyMd.copyWith(color: isHighlight ? const Color(0xFFD97706) : AppColors.secondary, fontWeight: isHighlight ? FontWeight.bold : FontWeight.normal)),
          Text(value, style: AppTypography.bodyMd.copyWith(color: isHighlight ? const Color(0xFFD97706) : AppColors.deepOnyx, fontWeight: isHighlight ? FontWeight.w800 : FontWeight.w600)),
        ],
      ),
    );
  }

  Widget _buildPaymentStatusChip(String status) {
    final isPaid = status == 'PAID';
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10.0, vertical: 4.0),
      decoration: BoxDecoration(
        color: isPaid ? const Color(0xFFDCFCE7) : const Color(0xFFFEE2E2),
        borderRadius: BorderRadius.circular(12.0),
      ),
      child: Text(
        isPaid ? 'Đã thanh toán' : 'Chưa thanh toán',
        style: AppTypography.labelMd.copyWith(
          color: isPaid ? const Color(0xFF166534) : const Color(0xFF991B1B),
          fontWeight: FontWeight.bold,
        ),
      ),
    );
  }

  Widget _buildTimelineCard() {
    final historyList = _order!['statusHistory'] as List? ?? [];
    final checklist = _order!['routeChecklist'] as List? ?? [];

    if (checklist.isNotEmpty) {
      return OrderRouteChecklistCard(
        checklist: checklist,
        statusHistory: historyList,
        title: 'Lộ trình đơn hàng',
      );
    }

    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(20.0),
      decoration: BoxDecoration(
        color: AppColors.pureWhite,
        borderRadius: AppStyles.roundedXl,
        border: Border.all(color: AppColors.surfaceContainerHighest),
        boxShadow: AppStyles.ambientShadow,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'Hành trình đơn hàng',
            style: AppTypography.headlineMd.copyWith(
              fontWeight: FontWeight.bold,
              color: AppColors.deepOnyx,
            ),
          ),
          const SizedBox(height: 20.0),
          if (historyList.isEmpty)
            Text(
              'Chưa có thông tin cập nhật hành trình.',
              style: AppTypography.bodyMd.copyWith(color: AppColors.secondary),
            )
          else
            ListView.builder(
              shrinkWrap: true,
              physics: const NeverScrollableScrollPhysics(),
              itemCount: historyList.length,
              itemBuilder: (context, index) {
                // Reverse list to show newest on top
                final history = historyList[historyList.length - 1 - index];
                final isFirst = index == 0;
                final isLast = index == historyList.length - 1;

                final status = history['status'] ?? '';
                final rawReason = (history['reason'] ?? '').toString();
                final reason = rawReason
                    .replaceAll(
                      RegExp(r'\s*\[(?:Cảnh báo GPS|req):[^\]]*\]', caseSensitive: false),
                      '',
                    )
                    .trim();
                final date = history['createdAt'] != null
                    ? DateTime.parse(history['createdAt']).toLocal().toString().substring(0, 16)
                    : '';

                return _buildTimelineStep(
                  status: status,
                  reason: reason,
                  time: date,
                  isFirst: isFirst,
                  isLast: isLast,
                );
              },
            ),
        ],
      ),
    );
  }

  Widget _buildTimelineStep({
    required String status,
    required String reason,
    required String time,
    required bool isFirst,
    required bool isLast,
  }) {
    Color activeColor = isFirst ? AppColors.logisticsRed : AppColors.secondary;
    double dotSize = isFirst ? 14.0 : 10.0;

    String statusLabel;
    switch (status) {
      case 'CREATED':
        statusLabel = 'Đã tạo đơn';
        break;
      case 'READY_FOR_PICKUP':
        statusLabel = 'Sẵn sàng gom hàng';
        break;
      case 'PICKUP_ASSIGNED':
        statusLabel = 'Đã phân công tài xế gom';
        break;
      case 'PICKING':
        statusLabel = 'Tài xế đang đến lấy hàng';
        break;
      case 'PICKED_UP':
        statusLabel = 'Gom hàng thành công';
        break;
      case 'ARRIVED_ORIGIN_FACILITY':
        statusLabel = 'Đã đến bưu cục gửi';
        break;
      case 'READY_FOR_DISPATCH':
        statusLabel = 'Sẵn sàng trung chuyển';
        break;
      case 'IN_TRANSIT':
        statusLabel = 'Đang trung chuyển giữa các kho';
        break;
      case 'AT_HUB':
        statusLabel = 'Đã đến kho phân loại trung tâm';
        break;
      case 'OUT_FOR_DELIVERY':
        statusLabel = 'Đang giao hàng';
        break;
      case 'DELIVERED':
        statusLabel = 'Giao hàng thành công';
        break;
      case 'DELIVERY_FAILED':
        statusLabel = 'Giao hàng thất bại';
        break;
      case 'CANCELLED':
        statusLabel = 'Đơn hàng đã hủy';
        break;
      default:
        statusLabel = status;
    }

    return IntrinsicHeight(
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          // Indicator column
          Column(
            children: [
              Container(
                width: dotSize,
                height: dotSize,
                decoration: BoxDecoration(
                  color: activeColor,
                  shape: BoxShape.circle,
                ),
              ),
              if (!isLast)
                Expanded(
                  child: Container(
                    width: 2.0,
                    color: AppColors.surfaceContainerHighest,
                  ),
                ),
            ],
          ),
          const SizedBox(width: 16.0),

          // Content column
          Expanded(
            child: Padding(
              padding: const EdgeInsets.only(bottom: 20.0),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    statusLabel,
                    style: AppTypography.bodyMd.copyWith(
                      fontWeight: isFirst ? FontWeight.bold : FontWeight.w600,
                      color: isFirst ? AppColors.logisticsRed : AppColors.deepOnyx,
                    ),
                  ),
                  if (reason.isNotEmpty) ...[
                    const SizedBox(height: 4.0),
                    Text(
                      reason,
                      style: AppTypography.labelLg.copyWith(color: AppColors.secondary),
                    ),
                  ],
                  const SizedBox(height: 4.0),
                  Text(
                    time,
                    style: AppTypography.labelMd.copyWith(color: AppColors.secondary),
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
