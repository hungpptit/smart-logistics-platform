import 'dart:io';
import 'package:flutter/material.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../../../core/theme/app_styles.dart';
import 'report_failure_dialog.dart';
import 'shipment_qr_modal.dart';

class StopDetailsDialog extends StatelessWidget {
  final Map<String, dynamic> stop;
  final String Function(num) formatCurrency;
  final Future<void> Function(Map<String, dynamic> stop, VoidCallback onCaptured) onCapturePhoto;
  final Future<void> Function(Map<String, dynamic> stop) onCompleteStop;
  final VoidCallback onShowQRScanner;
  final VoidCallback onFailureConfirmed;
  final VoidCallback? onShowShipmentQR;

  const StopDetailsDialog({
    super.key,
    required this.stop,
    required this.formatCurrency,
    required this.onCapturePhoto,
    required this.onCompleteStop,
    required this.onShowQRScanner,
    required this.onFailureConfirmed,
    this.onShowShipmentQR,
  });

  static void show(
    BuildContext context, {
    required Map<String, dynamic> stop,
    required String Function(num) formatCurrency,
    required Future<void> Function(Map<String, dynamic>, VoidCallback) onCapturePhoto,
    required Future<void> Function(Map<String, dynamic>) onCompleteStop,
    required VoidCallback onShowQRScanner,
    required VoidCallback onFailureConfirmed,
    VoidCallback? onShowShipmentQR,
  }) {
    showDialog(
      context: context,
      builder: (context) => StopDetailsDialog(
        stop: stop,
        formatCurrency: formatCurrency,
        onCapturePhoto: onCapturePhoto,
        onCompleteStop: onCompleteStop,
        onShowQRScanner: onShowQRScanner,
        onFailureConfirmed: onFailureConfirmed,
        onShowShipmentQR: onShowShipmentQR,
      ),
    );
  }

  bool get _isPickupStop =>
      stop['isPickup'] == true ||
      stop['stopType'] == 'PICKUP' ||
      stop['title']?.toString().toLowerCase().contains('lay hang') == true ||
      stop['title']?.toString().toLowerCase().contains('xuat sot') == true ||
      stop['status'] == 'PICKING' ||
      stop['status'] == 'READY_FOR_PICKUP' ||
      stop['status'] == 'PICKUP_ASSIGNED';

  bool get _isLinehaul => stop['isLinehaul'] == true;

  @override
  Widget build(BuildContext context) {
    return StatefulBuilder(
      builder: (context, setDialogState) {
        final bool isLinehaul = _isLinehaul;
        final bool isCheckedIn =
            stop['isCheckedIn'] == true || stop['isQrVerified'] == true || isLinehaul;
        final bool hasPhoto =
            stop['photo'] != null ||
            (stop['proofFileUrl']?.toString().isNotEmpty ?? false);
        final bool canComplete = isLinehaul ? true : (isCheckedIn && hasPhoto);
        final String serviceCode =
            stop['serviceCode']?.toString().trim().toUpperCase() ?? '';
        final bool isExpressReturnStop =
            stop['isExpressReturnToSender'] == true &&
            (serviceCode.isEmpty || serviceCode == 'EXPRESS');
        final bool isStandardReturnStop =
            !isExpressReturnStop &&
            ((stop['address']?.toString().trim().startsWith('[HOÀN TRẢ NGƯỜI GỬI]') ?? false) ||
                (stop['addressSnapshot']?.toString().trim().startsWith('[HOÀN TRẢ NGƯỜI GỬI]') ?? false) ||
                stop['isExpressReturnToSender'] == true);
        final bool isReturnDeliveryStop = isExpressReturnStop || isStandardReturnStop;
        final bool isExpressHandoffStop = stop['isExpressDriverHandoff'] == true;
        final bool isPickupStop = !isReturnDeliveryStop && !isExpressHandoffStop && _isPickupStop;

        return Dialog(
          backgroundColor: AppColors.pureWhite,
          shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedXl),
          child: SingleChildScrollView(
            child: Padding(
              padding: const EdgeInsets.all(24.0),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Expanded(
                        child: Text(
                          stop['title'] as String,
                          style: AppTypography.headlineLgMobile.copyWith(
                            fontWeight: FontWeight.bold,
                            color: AppColors.deepOnyx,
                          ),
                        ),
                      ),
                      IconButton(
                        icon: const Icon(Icons.close, color: AppColors.secondary),
                        onPressed: () => Navigator.pop(context),
                      ),
                    ],
                  ),
                  Text(
                    stop['address'] as String,
                    style: AppTypography.bodyMd.copyWith(color: AppColors.secondary),
                  ),
                  const SizedBox(height: 12.0),
                  // Package / Shipment Identification Card
                  Container(
                    width: double.infinity,
                    padding: const EdgeInsets.all(12.0),
                    decoration: BoxDecoration(
                      color: AppColors.cloudGray,
                      borderRadius: BorderRadius.circular(10.0),
                      border: Border.all(color: AppColors.surfaceContainerHighest),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            Text(
                              isLinehaul ? 'MÃ CHUYỂN XE TẢI:' : 'MÃ BƯU KIỆN:',
                              style: const TextStyle(
                                  fontSize: 11.0,
                                  fontWeight: FontWeight.bold,
                                  color: AppColors.secondary),
                            ),
                            const SizedBox(width: 4.0),
                            Flexible(
                              child: Text(
                                stop['orderCode'] ?? 'SHP-LH-0001',
                                style: const TextStyle(
                                  fontSize: 12.0,
                                  fontWeight: FontWeight.bold,
                                  color: AppColors.logisticsRed,
                                  fontFamily: 'monospace',
                                ),
                                overflow: TextOverflow.ellipsis,
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: 8.0),
                        Center(
                          child: Image.network(
                            'https://bwipjs-api.metafloor.com/?bcid=code128&text=${stop['orderCode'] ?? 'SHP-LH-0001'}&scale=2&height=10',
                            height: 40.0,
                            fit: BoxFit.contain,
                            errorBuilder: (context, error, stackTrace) => Text(
                              '|||||||||||||||||||||||||\n${stop['orderCode'] ?? 'SHP-LH-0001'}',
                              style: const TextStyle(
                                  fontFamily: 'monospace',
                                  fontWeight: FontWeight.bold,
                                  fontSize: 11),
                              textAlign: TextAlign.center,
                            ),
                          ),
                        ),
                        const SizedBox(height: 8.0),
                        Text(
                          '${stop['receiverName'] ?? 'Bưu cục xử lý'}',
                          style: const TextStyle(
                              fontSize: 11.0,
                              fontWeight: FontWeight.w600,
                              color: AppColors.deepOnyx),
                          overflow: TextOverflow.ellipsis,
                        ),
                        const SizedBox(height: 8.0),
                        // Linehaul Transfer Mode OR Customer Collection info
                        if (isLinehaul) ...[
                          Container(
                            width: double.infinity,
                            padding: const EdgeInsets.all(12.0),
                            decoration: BoxDecoration(
                              color: const Color(0xFFEFF6FF),
                              borderRadius: BorderRadius.circular(8.0),
                              border: Border.all(color: const Color(0xFF93C5FD)),
                            ),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                const Row(
                                  children: [
                                    Icon(Icons.local_shipping, color: Color(0xFF1D4ED8), size: 18),
                                    SizedBox(width: 6),
                                    Expanded(
                                      child: Text(
                                        'VẬN CHUYỂN TRUNG CHUYỂN BƯU CỤC',
                                        style: TextStyle(
                                          fontSize: 11.0,
                                          fontWeight: FontWeight.w900,
                                          color: Color(0xFF1E40AF),
                                        ),
                                      ),
                                    ),
                                  ],
                                ),
                                const SizedBox(height: 6.0),
                                Text(
                                  isPickupStop
                                      ? '• Đã xuất kho & tiếp nhận toàn bộ thùng hàng lên xe tải.\n• Giao dịch vận chuyển nội bộ hệ thống (Không thu tiền mặt).'
                                      : '• Trình mã QR Chuyến xe cho Nhân viên Bưu cục đích quét nhập kho.\n• Giao dịch vận chuyển nội bộ hệ thống (Không thu tiền mặt).',
                                  style: const TextStyle(
                                    fontSize: 10.5,
                                    color: Color(0xFF1E3A8A),
                                    height: 1.4,
                                  ),
                                ),
                                const SizedBox(height: 10.0),
                                ElevatedButton.icon(
                                  onPressed: () {
                                    Navigator.pop(context);
                                    if (onShowShipmentQR != null) {
                                      onShowShipmentQR!();
                                    } else {
                                      ShipmentQrModal.show(context, activeRouteCode: stop['orderCode']?.toString(), activeRouteId: stop['shipmentId']?.toString());
                                    }
                                  },
                                  icon: const Icon(Icons.qr_code_2, size: 18),
                                  label: const Text('HIỆN MÃ QR CHUYỂN XE CHO BƯU CỤC', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 11)),
                                  style: ElevatedButton.styleFrom(
                                    backgroundColor: const Color(0xFF1D4ED8),
                                    foregroundColor: Colors.white,
                                    minimumSize: const Size(double.infinity, 38),
                                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ] else ...[
                          Container(
                            width: double.infinity,
                            padding: const EdgeInsets.all(10.0),
                            decoration: BoxDecoration(
                              color: (stop['totalToCollect'] as num? ?? 0) > 0
                                  ? const Color(0xFFDCFCE7)
                                  : const Color(0xFFF1F5F9),
                              borderRadius: BorderRadius.circular(8.0),
                              border: Border.all(
                                color: (stop['totalToCollect'] as num? ?? 0) > 0
                                    ? const Color(0xFF166534)
                                    : const Color(0xFF94A3B8),
                              ),
                            ),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Row(
                                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                  children: [
                                    Expanded(
                                      child: Text(
                                        isExpressHandoffStop
                                            ? 'NHẬN BÀN GIAO NGOÀI ĐƯỜNG (0 ĐỒNG)'
                                            : isReturnDeliveryStop
                                                ? ((stop['totalToCollect'] as num? ?? 0) > 0
                                                    ? (isExpressReturnStop
                                                        ? 'THU PHÍ HOÀN HỎA TỐC:'
                                                        : 'THU PHÍ HOÀN HÀNG:')
                                                    : 'KHÔNG THU TIỀN NGƯỜI GỬI')
                                                : ((stop['totalToCollect'] as num? ?? 0) > 0
                                                    ? (isPickupStop
                                                        ? 'CẦN THU NGƯỜI GỬI:'
                                                        : 'TỔNG CẦN THU NGƯỜI NHẬN:')
                                                    : (isPickupStop
                                                        ? 'KHÔNG THU TIỀN NGƯỜI GỬI'
                                                        : 'KHÔNG THU TIỀN NGƯỜI NHẬN')),
                                        style: TextStyle(
                                          fontSize: 11.0,
                                          fontWeight: FontWeight.w800,
                                          color: (stop['totalToCollect'] as num? ?? 0) > 0
                                              ? const Color(0xFF166534)
                                              : const Color(0xFF475569),
                                        ),
                                        overflow: TextOverflow.ellipsis,
                                      ),
                                    ),
                                    if ((stop['totalToCollect'] as num? ?? 0) > 0) ...[
                                      const SizedBox(width: 8.0),
                                      Text(
                                        formatCurrency((stop['totalToCollect'] as num? ?? 0)),
                                        style: const TextStyle(
                                          fontSize: 13.0,
                                          fontWeight: FontWeight.w900,
                                          color: Color(0xFF15803D),
                                        ),
                                      ),
                                    ],
                                  ],
                                ),
                                const SizedBox(height: 4.0),
                                Text(
                                  isExpressHandoffStop
                                      ? '✓ Quét mã QR đơn hàng để nhận bàn giao từ tài xế gặp sự cố.\n- Không thu tiền mặt tại điểm này.'
                                      : isReturnDeliveryStop
                                          ? ((stop['totalToCollect'] as num? ?? 0) > 0
                                          ? '${(stop['outboundUnpaidAtReturn'] as num? ?? 0) > 0 ? '- Cước chiều đi chưa thu (100%): ${formatCurrency((stop['outboundUnpaidAtReturn'] as num? ?? 0))}\n' : '✓ Cước chiều đi: Đã thanh toán / đã thu.\n'}- Phí hoàn trả (70%): ${formatCurrency((stop['expressReturnShippingFee'] as num? ?? 0))}\n- Tiền COD: 0 đ (Đơn hoàn trả, không thu COD)'
                                          : '✓ Cước chiều đi & cước hoàn trả (70%) đã được thu đủ.\n- Tiền COD: 0 đ (Đơn hoàn trả)')
                                      : (isPickupStop
                                          ? ((stop['totalToCollect'] as num? ?? 0) > 0
                                              ? (stop['isUnpaidPrepaidPlanA'] == true
                                                  ? '- Cước gửi hàng (Chưa trả PREPAID — thu thay thế): ${formatCurrency((stop['pickupShippingToCollect'] as num? ?? stop['totalToCollect'] as num? ?? 0))}\n- Tiền COD: ${formatCurrency((stop['codAmount'] as num? ?? 0))} (Sẽ thu từ Người Nhận khi giao)'
                                                  : '- Cước gửi hàng (Người gửi trả lúc lấy): ${formatCurrency((stop['pickupShippingToCollect'] as num? ?? stop['shippingFee'] as num? ?? stop['totalToCollect'] as num? ?? 0))}\n- Tiền COD: ${formatCurrency((stop['codAmount'] as num? ?? 0))} (Sẽ thu từ Người Nhận khi giao)')
                                              : (stop['isPickupOnlineSettled'] == true
                                                  ? '✓ Cước vận chuyển đã thanh toán trực tuyến qua ZaloPay (Không thu thêm tiền mặt).\n- Tiền COD: ${formatCurrency((stop['codAmount'] as num? ?? 0))} (Sẽ thu từ Người Nhận khi giao)'
                                                  : ((stop['isReceiverPayFee'] == true)
                                                      ? '- Cước vận chuyển: Người nhận trả khi giao hàng (Không thu Người gửi).\n- Tiền COD: ${formatCurrency((stop['codAmount'] as num? ?? 0))} (Sẽ thu từ Người Nhận khi giao)'
                                                      : '- Người gửi đã thanh toán cước trước.\n- Tiền COD: ${formatCurrency((stop['codAmount'] as num? ?? 0))} (Sẽ thu từ Người Nhận khi giao)')))
                                          : (stop['isDeliveryOnlineSettled'] == true
                                              ? '✓ Đã thanh toán đầy đủ trực tuyến qua ZaloPay (Không thu thêm tiền mặt).'
                                              : ((stop['deliveryShippingToCollect'] as num? ?? (stop['isReceiverPayFee'] == true ? (stop['shippingFee'] as num? ?? 0) : 0)) > 0
                                                  ? '- Tiền COD thu hộ: ${formatCurrency((stop['deliveryCodToCollect'] as num? ?? stop['codAmount'] as num? ?? 0))}\n- Cước vận chuyển (Người nhận trả): ${formatCurrency((stop['deliveryShippingToCollect'] as num? ?? stop['shippingFee'] as num? ?? 0))}'
                                                  : '- Tiền COD thu hộ: ${formatCurrency((stop['deliveryCodToCollect'] as num? ?? stop['codAmount'] as num? ?? 0))}\n- Cước vận chuyển: 0 đ (Người gửi đã trả / Đã thanh toán)'))),
                                  style: TextStyle(
                                    fontSize: 10.0,
                                    color: (stop['totalToCollect'] as num? ?? 0) > 0
                                        ? const Color(0xFF166534)
                                        : const Color(0xFF475569),
                                    height: 1.3,
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                  const SizedBox(height: 16.0),
                  // Step 1: QR Check-in / QR Presentation
                  Row(
                    children: [
                      Icon(
                        isCheckedIn ? Icons.check_circle : Icons.radio_button_unchecked,
                        color: isCheckedIn ? Colors.green : AppColors.secondary,
                      ),
                      const SizedBox(width: 12.0),
                      Expanded(
                        child: Text(
                          isLinehaul
                              ? (isPickupStop
                                  ? '1. Đã bốc thùng hàng lên xe & xuất bưu cục'
                                  : '1. Trình mã QR Chuyến xe cho Bưu cục đích')
                              : (isPickupStop
                                  ? '1. Quét QR / Barcode Mã Đơn Người Gửi'
                                  : '1. Quét QR Check-in'),
                          style: TextStyle(
                            fontWeight: isCheckedIn ? FontWeight.bold : FontWeight.normal,
                            color: isCheckedIn ? AppColors.deepOnyx : AppColors.secondary,
                          ),
                        ),
                      ),
                      if (!isCheckedIn && !isLinehaul)
                        ElevatedButton(
                          onPressed: () {
                            Navigator.pop(context);
                            onShowQRScanner();
                          },
                          style: ElevatedButton.styleFrom(
                            backgroundColor: AppColors.logisticsRed,
                            foregroundColor: AppColors.pureWhite,
                          ),
                          child: const Text('Quét QR'),
                        ),
                    ],
                  ),
                  const Divider(height: 24.0),
                  // Step 2: Take Photo
                  Row(
                    children: [
                      Icon(
                        hasPhoto ? Icons.check_circle : Icons.radio_button_unchecked,
                        color: hasPhoto ? Colors.green : AppColors.secondary,
                      ),
                      const SizedBox(width: 12.0),
                      Expanded(
                        child: Text(
                          isLinehaul
                              ? (isPickupStop
                                  ? '2. Chụp ảnh xe tải / niêm phong (Tùy chọn)'
                                  : '2. Chụp ảnh bàn giao tại kho đích (Tùy chọn)')
                              : (isPickupStop
                                  ? '2. Chụp hình bưu kiện đã nhận tại Shop'
                                  : '2. Chụp hình bằng chứng giao nhận'),
                          style: TextStyle(
                            fontWeight: hasPhoto ? FontWeight.bold : FontWeight.normal,
                            color: hasPhoto ? AppColors.deepOnyx : AppColors.secondary,
                          ),
                        ),
                      ),
                      if (isCheckedIn && !hasPhoto)
                        ElevatedButton(
                          onPressed: () {
                            onCapturePhoto(stop, () {
                              setDialogState(() {});
                            });
                          },
                          style: ElevatedButton.styleFrom(
                            backgroundColor: AppColors.deepOnyx,
                            foregroundColor: AppColors.pureWhite,
                          ),
                          child: const Text('Chụp ảnh'),
                        ),
                    ],
                  ),
                  if (hasPhoto) ...[
                    const SizedBox(height: 8.0),
                    Container(
                      width: double.infinity,
                      height: 100.0,
                      decoration: BoxDecoration(
                        color: AppColors.cloudGray,
                        borderRadius: BorderRadius.circular(8.0),
                      ),
                      clipBehavior: Clip.antiAlias,
                      child: () {
                        final photoPath = (stop['proofFileUrl'] ?? stop['photo'])?.toString() ?? '';
                        if (photoPath.startsWith('http://') || photoPath.startsWith('https://')) {
                          return Image.network(
                            photoPath,
                            fit: BoxFit.cover,
                            errorBuilder: (ctx, err, stack) => const Center(
                              child: Icon(Icons.broken_image, color: AppColors.secondary),
                            ),
                          );
                        }
                        if (photoPath.isNotEmpty && photoPath != 'captured_photo_url') {
                          return Image.file(
                            File(photoPath),
                            fit: BoxFit.cover,
                            errorBuilder: (ctx, err, stack) => const Center(
                              child: Icon(Icons.image_not_supported, color: AppColors.secondary),
                            ),
                          );
                        }
                        return const Center(
                          child: Row(
                            mainAxisAlignment: MainAxisAlignment.center,
                            children: [
                              Icon(Icons.check_circle_outline, color: Colors.green),
                              SizedBox(width: 8),
                              Text('Đã chụp ảnh xác nhận', style: TextStyle(fontWeight: FontWeight.w600)),
                            ],
                          ),
                        );
                      }(),
                    ),
                  ],
                  const SizedBox(height: 24.0),
                  // Action buttons
                  if (isLinehaul) ...[
                    SizedBox(
                      width: double.infinity,
                      height: 52.0,
                      child: ElevatedButton.icon(
                        onPressed: () {
                          Navigator.pop(context);
                          if (onShowShipmentQR != null) {
                            onShowShipmentQR!();
                          } else {
                            ShipmentQrModal.show(context, activeRouteCode: stop['orderCode']?.toString(), activeRouteId: stop['shipmentId']?.toString());
                          }
                        },
                        icon: const Icon(Icons.qr_code_2, size: 22),
                        label: Text(
                          isPickupStop
                              ? 'HIỆN MÃ QR XUẤT BẾN (KHO A QUÉT)'
                              : 'HIỆN MÃ QR NHẬP KHO (KHO B QUÉT)',
                          style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 13),
                        ),
                        style: ElevatedButton.styleFrom(
                          backgroundColor: isPickupStop ? const Color(0xFFB91C1C) : const Color(0xFF1E3A8A),
                          foregroundColor: AppColors.pureWhite,
                          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                        ),
                      ),
                    ),
                  ] else ...[
                    Row(
                      children: [
                        Expanded(
                          flex: 3,
                          child: SizedBox(
                            height: 56.0,
                            child: ElevatedButton(
                              onPressed: canComplete
                                  ? () {
                                      Navigator.pop(context);
                                      onCompleteStop(stop);
                                    }
                                  : null,
                              style: ElevatedButton.styleFrom(
                                backgroundColor: AppColors.logisticsRed,
                                foregroundColor: AppColors.pureWhite,
                                padding: const EdgeInsets.symmetric(horizontal: 6.0, vertical: 6.0),
                                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                              ),
                              child: Text(
                                isExpressHandoffStop
                                    ? 'XÁC NHẬN NHẬN BÀN GIAO'
                                    : isReturnDeliveryStop
                                        ? 'XÁC NHẬN ĐÃ TRẢ NGƯỜI GỬI'
                                        : (isPickupStop ? 'XÁC NHẬN ĐÃ LẤY HÀNG' : 'XÁC NHẬN ĐÃ GIAO HÀNG'),
                                textAlign: TextAlign.center,
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 12, height: 1.15),
                              ),
                            ),
                          ),
                        ),
                        if (!isExpressReturnStop && !isExpressHandoffStop) ...[
                          const SizedBox(width: 8.0),
                          Expanded(
                            flex: 2,
                            child: SizedBox(
                              height: 56.0,
                              child: OutlinedButton(
                                onPressed: () {
                                  Navigator.pop(context);
                                  ReportFailureDialog.show(
                                    context,
                                    stop: stop,
                                    onConfirmed: onFailureConfirmed,
                                  );
                                },
                                style: OutlinedButton.styleFrom(
                                  side: const BorderSide(color: AppColors.error, width: 1.5),
                                  padding: const EdgeInsets.symmetric(horizontal: 4.0, vertical: 4.0),
                                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                                ),
                                child: Column(
                                  mainAxisAlignment: MainAxisAlignment.center,
                                  children: [
                                    const Icon(Icons.warning_amber_rounded, size: 16, color: AppColors.error),
                                    const SizedBox(height: 2),
                                    Text(
                                      isStandardReturnStop
                                          ? 'Báo Trả Thất Bại'
                                          : (isPickupStop ? 'Báo Lấy Thất Bại' : 'Báo Giao Thất Bại'),
                                      textAlign: TextAlign.center,
                                      maxLines: 2,
                                      overflow: TextOverflow.ellipsis,
                                      style: const TextStyle(
                                        fontWeight: FontWeight.bold,
                                        color: AppColors.error,
                                        fontSize: 11,
                                        height: 1.1,
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            ),
                          ),
                        ],
                      ],
                    ),
                  ],
                ],
              ),
            ),
          ),
        );
      },
    );
  }
}
