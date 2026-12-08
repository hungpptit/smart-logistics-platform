import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_styles.dart';
import '../../../services/driver_service.dart';
import 'pulsing_scan_line.dart';

class QrScannerDialog extends StatefulWidget {
  final Map<String, dynamic>? stop;
  final String? activeRouteCode;
  final String? activeRouteId;
  final String scanMode;
  final bool isLinehaulRoute;
  final void Function(String? newRouteCode) onRouteCodeUpdated;
  final VoidCallback onRefreshRoutes;
  final void Function(Map<String, dynamic>) onStopCheckedIn;

  const QrScannerDialog({
    super.key,
    this.stop,
    required this.activeRouteCode,
    required this.activeRouteId,
    this.scanMode = 'ROUTE',
    this.isLinehaulRoute = false,
    required this.onRouteCodeUpdated,
    required this.onRefreshRoutes,
    required this.onStopCheckedIn,
  });

  static void show(
    BuildContext context, {
    Map<String, dynamic>? stop,
    String? activeRouteCode,
    String? activeRouteId,
    String scanMode = 'ROUTE',
    bool isLinehaulRoute = false,
    required void Function(String? newRouteCode) onRouteCodeUpdated,
    required VoidCallback onRefreshRoutes,
    required void Function(Map<String, dynamic>) onStopCheckedIn,
  }) {
    showDialog(
      context: context,
      barrierDismissible: true,
      builder: (context) => QrScannerDialog(
        stop: stop,
        activeRouteCode: activeRouteCode,
        activeRouteId: activeRouteId,
        scanMode: scanMode,
        isLinehaulRoute: isLinehaulRoute,
        onRouteCodeUpdated: onRouteCodeUpdated,
        onRefreshRoutes: onRefreshRoutes,
        onStopCheckedIn: onStopCheckedIn,
      ),
    );
  }

  @override
  State<QrScannerDialog> createState() => _QrScannerDialogState();
}

class _QrScannerDialogState extends State<QrScannerDialog> {
  late final TextEditingController _scanController;
  bool _isProcessing = false;
  bool _isMatched = false;
  String? _errorMessage;

  @override
  void initState() {
    super.initState();
    _scanController = TextEditingController();
  }

  @override
  void dispose() {
    _scanController.dispose();
    super.dispose();
  }

  bool get _isToteScanMode => widget.scanMode == 'TOTE' || widget.isLinehaulRoute;

  String _formatCurrency(dynamic amount) {
    if (amount == null) return '0 đ';
    final num? val = num.tryParse(amount.toString());
    if (val == null || val <= 0) return '0 đ (Đã thanh toán)';
    final int value = val.round();
    final String str = value.toString();
    final RegExp reg = RegExp(r'(\d{1,3})(?=(\d{3})+(?!\d))');
    final String result = str.replaceAllMapped(reg, (Match m) => '${m[1]}.');
    return '$result đ';
  }

  String? get _targetCode {
    if (_isToteScanMode) {
      return null;
    }
    if (widget.stop != null && widget.stop!.isNotEmpty) {
      final code = widget.stop!['orderCode'] ?? widget.stop!['packageCode'] ?? widget.stop!['shipmentCode'];
      if (code != null && code.toString().trim().isNotEmpty) {
        return code.toString().trim();
      }
    }
    if (widget.activeRouteCode != null && widget.activeRouteCode!.isNotEmpty) {
      return widget.activeRouteCode;
    }
    if (widget.activeRouteId != null && widget.activeRouteId!.isNotEmpty) {
      return widget.activeRouteId;
    }
    return null;
  }

  void _handleResetScan() {
    setState(() {
      _scanController.clear();
      _isMatched = false;
      _isProcessing = false;
      _errorMessage = null;
    });
  }

  void _handleConfirmStopDelivery() {
    if (widget.stop != null && widget.stop!.isNotEmpty) {
      setState(() => _isProcessing = true);
      widget.onStopCheckedIn(widget.stop!);
      if (mounted) Navigator.pop(context);
    }
  }

  Future<void> _performScanCheck() async {
    final scannedValue = _scanController.text.trim();
    if (scannedValue.isEmpty) {
      setState(() {
        _errorMessage = 'Vui lòng đưa camera quét mã QR / nhập mã';
      });
      return;
    }

    final upperScanned = scannedValue.toUpperCase();
    final bool isOrderOrPackage = upperScanned.startsWith('ORD-') || upperScanned.startsWith('PKG-');
    final bool isStandardCrateCode = RegExp(r'-(DL|DV|TH)-\d{3,}$').hasMatch(upperScanned);
    final bool isToteCode = isStandardCrateCode ||
        upperScanned.startsWith('TOTE-') ||
        upperScanned.startsWith('TOT-') ||
        upperScanned.startsWith('ST-') ||
        upperScanned.startsWith('TB-') ||
        upperScanned.startsWith('BAG-');

    // 1. Phân quyền và Chặn quét nhầm:
    if (_isToteScanMode && isOrderOrPackage) {
      setState(() {
        _isProcessing = false;
        _isMatched = false;
        _errorMessage = 'Đây là mã đơn hàng, không phải mã sọt. Vui lòng quét mã QR trên sọt đã đóng.';
      });
      return;
    }

    if (isToteCode && !widget.isLinehaulRoute && widget.scanMode != 'TOTE') {
      setState(() {
        _isProcessing = false;
        _isMatched = false;
        _errorMessage = 'Tài xế giao nhận chặng cuối không quét mã sọt xe tải.';
      });
      return;
    }

    // 2. Case A: Quét Sọt hàng Linehaul (Tote Bag)
    if (_isToteScanMode || isToteCode) {
      setState(() {
        _isProcessing = true;
        _errorMessage = null;
      });

      final result = await DriverService.loadToteIntoShipment(scannedValue);

      if (!mounted) return;

      if (result.success) {
        HapticFeedback.lightImpact();

        if (result.routeId.isNotEmpty) {
          widget.onRouteCodeUpdated(result.routeId);
        } else if (result.routeCode.isNotEmpty) {
          widget.onRouteCodeUpdated(result.routeCode);
        }

        widget.onRefreshRoutes();

        final navigator = Navigator.of(context);
        final parentContext = navigator.context;
        navigator.pop();

        if (parentContext.mounted) {
          _showToteLoadSuccessDialog(parentContext, scannedValue, result);
        }
      } else {
        HapticFeedback.heavyImpact();
        setState(() {
          _isProcessing = false;
          _isMatched = false;
          _errorMessage = result.message;
        });

        _showToteLoadBlockedDialog(context, scannedValue, result);
      }
      return;
    }

    // Case B: Last-Mile Delivery / Pickup Route Scan
    final String? targetCode = _targetCode;
    final cleanScanned = scannedValue.toUpperCase().trim();
    final cleanTarget = (targetCode ?? '').toUpperCase().trim();
    final cleanRouteCode = (widget.activeRouteCode ?? '').toUpperCase().trim();
    final cleanRouteId = (widget.activeRouteId ?? '').toUpperCase().trim();

    final String baseScannedOrderCode = cleanScanned.contains('-PKG')
        ? cleanScanned.split('-PKG').first
        : cleanScanned;
    final String baseTargetOrderCode = cleanTarget.contains('-PKG')
        ? cleanTarget.split('-PKG').first
        : cleanTarget;

    final stopOrderCode = (widget.stop?['orderCode'] ?? '').toString().toUpperCase().trim();
    final stopPkgCode = (widget.stop?['packageCode'] ?? '').toString().toUpperCase().trim();
    final stopShipmentCode = (widget.stop?['shipmentCode'] ?? '').toString().toUpperCase().trim();
    final stopTracking = (widget.stop?['trackingNumber'] ?? '').toString().toUpperCase().trim();

    final bool isRouteStartMode = (widget.stop == null || widget.stop!.isEmpty);
    
    final bool isMatch = isRouteStartMode
        ? (cleanScanned.isNotEmpty && (
            cleanScanned == cleanRouteCode ||
            cleanScanned == cleanRouteId ||
            cleanScanned.startsWith('ORD-') ||
            cleanScanned.startsWith('RT-') ||
            cleanScanned.startsWith('SHP-') ||
            cleanScanned.startsWith('PKG-')
          ))
        : (cleanTarget.isNotEmpty && (
            cleanScanned == cleanTarget ||
            cleanScanned.startsWith(cleanTarget) ||
            cleanTarget.startsWith(cleanScanned) ||
            baseScannedOrderCode == cleanTarget ||
            baseScannedOrderCode == baseTargetOrderCode ||
            (stopOrderCode.isNotEmpty && (cleanScanned == stopOrderCode || baseScannedOrderCode == stopOrderCode || cleanScanned.startsWith(stopOrderCode))) ||
            (stopPkgCode.isNotEmpty && (cleanScanned == stopPkgCode || cleanScanned.startsWith(stopPkgCode))) ||
            (stopShipmentCode.isNotEmpty && cleanScanned == stopShipmentCode) ||
            (stopTracking.isNotEmpty && cleanScanned == stopTracking)
        ));

    if (isMatch || targetCode == null) {
      // 1. Nếu là quét bưu kiện của Shipper chặng cuối: HIỂN THỊ THÔNG TIN ĐƠN ĐỂ KIỂM TRA (CHƯA TỰ ĐỘNG CHỐT)
      if (widget.stop != null && widget.stop!.isNotEmpty) {
        setState(() {
          _isMatched = true;
          _isProcessing = false;
          _errorMessage = null;
        });
        return;
      }

      // 2. Nếu là quét nhận chuyến xe ban đầu:
      setState(() {
        _isProcessing = true;
        _errorMessage = null;
      });

      try {
        final routeToStart = (widget.activeRouteCode != null && widget.activeRouteCode!.isNotEmpty)
            ? widget.activeRouteCode!
            : ((targetCode != null && targetCode.isNotEmpty) ? targetCode : scannedValue);

        if (routeToStart.isNotEmpty) {
          bool startSuccess = false;
          if (widget.isLinehaulRoute) {
            startSuccess = await DriverService.updateShipmentStatus(routeToStart, 'IN_PROGRESS');
          } else {
            startSuccess = await DriverService.startRoute(routeToStart);
          }

          if (!startSuccess) {
            if (mounted) {
              setState(() {
                _isProcessing = false;
                _errorMessage = 'Chưa nhận được chuyến $routeToStart. Vui lòng thử lại.';
              });
            }
            return;
          }

          widget.onRouteCodeUpdated(routeToStart);
        }

        widget.onRefreshRoutes();

        if (mounted) {
          Navigator.of(context).pop();
          showDialog(
            context: context,
            builder: (dialogCtx) => AlertDialog(
              backgroundColor: AppColors.pureWhite,
              shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedXl),
              title: const Text(
                'Đã nhận chuyến xe',
                style: TextStyle(
                  color: Color(0xFF15803D),
                  fontWeight: FontWeight.bold,
                  fontSize: 18,
                ),
              ),
              content: Text(
                'Đã nhận chuyến $routeToStart. Sẵn sàng khởi hành.',
                style: const TextStyle(
                  color: AppColors.deepOnyx,
                  fontSize: 14,
                ),
              ),
              actions: [
                ElevatedButton(
                  onPressed: () => Navigator.pop(dialogCtx),
                  style: ElevatedButton.styleFrom(
                    backgroundColor: const Color(0xFF15803D),
                    foregroundColor: AppColors.pureWhite,
                    shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedLg),
                  ),
                  child: const Text('Đồng ý', style: TextStyle(fontWeight: FontWeight.bold)),
                ),
              ],
            ),
          );
        }
      } catch (e) {
        debugPrint('Lỗi khi xác nhận mã quét: $e');
        if (mounted) {
          setState(() {
            _errorMessage = 'Lỗi xử lý xác nhận. Vui lòng thử lại!';
          });
        }
      } finally {
        if (mounted) {
          setState(() {
            _isProcessing = false;
          });
        }
      }
    } else {
      setState(() {
        _isProcessing = false;
        _isMatched = false;
        _errorMessage = 'Mã vừa quét không khớp với đơn cần xử lý. Cần quét mã $targetCode.';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final targetCode = _targetCode;
    final stop = widget.stop;
    final bool isPickupStop = stop != null &&
        (stop['isPickup'] == true ||
            stop['stopType'] == 'PICKUP' ||
            stop['title']?.toString().toLowerCase().contains('lay hang') == true);

    return Dialog(
      backgroundColor: Colors.transparent,
      insetPadding: const EdgeInsets.symmetric(horizontal: 16.0, vertical: 20.0),
      child: Container(
        padding: const EdgeInsets.all(18.0),
        decoration: BoxDecoration(
          color: const Color(0xFF0F172A),
          borderRadius: BorderRadius.circular(24.0),
          border: Border.all(
            color: _isMatched ? const Color(0xFF22C55E) : const Color(0xFF334155),
            width: _isMatched ? 2.0 : 1.0,
          ),
          boxShadow: [
            BoxShadow(
              color: Colors.black.withValues(alpha: 0.6),
              blurRadius: 24,
              offset: const Offset(0, 10),
            )
          ],
        ),
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Expanded(
                    child: Row(
                      children: [
                        Icon(
                          _isToteScanMode
                              ? Icons.inventory_2_outlined
                              : (isPickupStop ? Icons.archive_outlined : Icons.unarchive_outlined),
                          color: _isMatched ? const Color(0xFF22C55E) : AppColors.logisticsRed,
                          size: 20,
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            _isToteScanMode
                                ? 'QUÉT MÃ SỌT / THÙNG HÀNG'
                                : (stop != null
                                    ? (isPickupStop ? 'XÁC NHẬN LẤY HÀNG' : 'XÁC NHẬN GIAO HÀNG')
                                    : 'QUÉT MÃ CHUYẾN XE'),
                            style: const TextStyle(
                              color: Colors.white,
                              fontWeight: FontWeight.bold,
                              fontSize: 13.5,
                              letterSpacing: 0.3,
                            ),
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                      ],
                    ),
                  ),
                  IconButton(
                    icon: const Icon(Icons.close, color: Colors.white70, size: 20),
                    padding: EdgeInsets.zero,
                    constraints: const BoxConstraints(),
                    onPressed: () => Navigator.pop(context),
                  ),
                ],
              ),
              const SizedBox(height: 12.0),

              // ==========================================
              // VIEW 1: KHI ĐÃ QUÉT TRÙNG KHỚP (CONFIRMATION CARD)
              // ==========================================
              if (_isMatched && stop != null) ...[
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.all(14.0),
                  decoration: BoxDecoration(
                    color: const Color(0xFF1E293B),
                    borderRadius: BorderRadius.circular(16.0),
                    border: Border.all(color: const Color(0xFF22C55E), width: 1.5),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      SizedBox(
                        width: double.infinity,
                        child: Wrap(
                          alignment: WrapAlignment.spaceBetween,
                          crossAxisAlignment: WrapCrossAlignment.center,
                          spacing: 8,
                          runSpacing: 6,
                          children: [
                            Container(
                              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                              decoration: BoxDecoration(
                                color: const Color(0xFF15803D),
                                borderRadius: BorderRadius.circular(6),
                              ),
                              child: Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  const Icon(Icons.check_circle, color: Colors.white, size: 14),
                                  const SizedBox(width: 4),
                                  Flexible(
                                    child: Text(
                                      isPickupStop ? 'ĐÃ KHỚP ĐIỂM LẤY HÀNG' : 'ĐÃ KHỚP ĐƠN GIAO HÀNG',
                                      style: const TextStyle(
                                        color: Colors.white,
                                        fontSize: 10.5,
                                        fontWeight: FontWeight.bold,
                                      ),
                                      overflow: TextOverflow.ellipsis,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                            Text(
                              stop['orderCode'] ?? '',
                              style: const TextStyle(
                                color: Color(0xFF60A5FA),
                                fontWeight: FontWeight.bold,
                                fontSize: 13,
                                fontFamily: 'monospace',
                              ),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(height: 12),

                      // Thông tin người nhận / lấy
                      Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Icon(Icons.person_outline, color: Colors.white60, size: 16),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              stop['receiverName'] ?? stop['customerName'] ?? 'Khách hàng',
                              style: const TextStyle(
                                color: Colors.white,
                                fontSize: 13,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 8),

                      // Địa chỉ
                      Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Icon(Icons.location_on_outlined, color: Colors.white60, size: 16),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              stop['address'] ?? stop['subtitle'] ?? '',
                              style: const TextStyle(
                                color: Colors.white70,
                                fontSize: 12,
                                height: 1.3,
                              ),
                            ),
                          ),
                        ],
                      ),
                      const Divider(color: Colors.white24, height: 20),

                      // Tiền thu COD
                      Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          const Text(
                            'Tiền thu hộ COD:',
                            style: TextStyle(color: Colors.white70, fontSize: 12),
                          ),
                          Text(
                            _formatCurrency(stop['totalToCollect'] ?? stop['codAmount'] ?? stop['cod']),
                            style: TextStyle(
                              color: ((num.tryParse((stop['totalToCollect'] ?? stop['codAmount'] ?? '0').toString()) ?? 0) > 0)
                                  ? const Color(0xFFF97316)
                                  : const Color(0xFF22C55E),
                              fontWeight: FontWeight.bold,
                              fontSize: 13.5,
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 14.0),

                // 2 Nút: Quét Lại & Xác Nhận
                Row(
                  children: [
                    Expanded(
                      flex: 4,
                      child: OutlinedButton.icon(
                        onPressed: _isProcessing ? null : _handleResetScan,
                        icon: const Icon(Icons.refresh, size: 16, color: Colors.white70),
                        label: const Text(
                          'Quét Lại',
                          style: TextStyle(color: Colors.white70, fontSize: 12.5, fontWeight: FontWeight.bold),
                        ),
                        style: OutlinedButton.styleFrom(
                          side: const BorderSide(color: Colors.white30),
                          padding: const EdgeInsets.symmetric(vertical: 12.0),
                          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10.0)),
                        ),
                      ),
                    ),
                    const SizedBox(width: 10.0),
                    Expanded(
                      flex: 6,
                      child: ElevatedButton.icon(
                        onPressed: _isProcessing ? null : _handleConfirmStopDelivery,
                        icon: _isProcessing
                            ? const SizedBox(
                                width: 16,
                                height: 16,
                                child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2),
                              )
                            : const Icon(Icons.check_circle_outline, size: 18),
                        label: Text(
                          _isProcessing
                              ? 'ĐANG LƯU...'
                              : (isPickupStop ? 'XÁC NHẬN LẤY' : 'XÁC NHẬN GIAO'),
                          style: const TextStyle(fontSize: 13, fontWeight: FontWeight.bold),
                        ),
                        style: ElevatedButton.styleFrom(
                          backgroundColor: const Color(0xFF15803D),
                          foregroundColor: AppColors.pureWhite,
                          padding: const EdgeInsets.symmetric(vertical: 12.0),
                          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10.0)),
                        ),
                      ),
                    ),
                  ],
                ),
              ]
              // ==========================================
              // VIEW 2: KHUNG CAMERA QUÉT MÃ QR
              // ==========================================
              else ...[
                ClipRRect(
                  borderRadius: BorderRadius.circular(16.0),
                  child: Container(
                    width: 250.0,
                    height: 180.0,
                    decoration: BoxDecoration(
                      border: Border.all(color: AppColors.logisticsRed, width: 2.5),
                      borderRadius: BorderRadius.circular(16.0),
                      color: Colors.black,
                    ),
                    child: Stack(
                      alignment: Alignment.center,
                      children: [
                        MobileScanner(
                          fit: BoxFit.cover,
                          onDetect: (barcodeCapture) {
                            if (_isProcessing || _isMatched) return;
                            for (final barcode in barcodeCapture.barcodes) {
                              final String? rawValue = barcode.rawValue;
                              if (rawValue != null && rawValue.trim().isNotEmpty) {
                                setState(() {
                                  _scanController.text = rawValue.trim();
                                  _errorMessage = null;
                                });
                                _performScanCheck();
                                break;
                              }
                            }
                          },
                        ),
                        const PulsingScanLine(),
                        Positioned(
                          bottom: 6,
                          child: Container(
                            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                            decoration: BoxDecoration(
                              color: Colors.black54,
                              borderRadius: BorderRadius.circular(4),
                            ),
                            child: const Text(
                              'Đưa mã QR vào khung ngắm...',
                              style: TextStyle(
                                color: Colors.amberAccent,
                                fontSize: 9.5,
                                fontWeight: FontWeight.bold,
                              ),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: 12.0),

                Text(
                  _isToteScanMode
                      ? 'Đưa camera quét mã QR trên Sọt / Thùng hàng (Tote Bag)'
                      : (targetCode != null
                          ? 'Mã Bưu kiện cần quét: $targetCode'
                          : 'Mã Chuyến xe cần quét: ${widget.activeRouteCode ?? widget.activeRouteId ?? "Tất cả"}'),
                  style: TextStyle(
                    color: _isToteScanMode ? const Color(0xFF60A5FA) : Colors.amberAccent,
                    fontWeight: FontWeight.bold,
                    fontSize: 12,
                  ),
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: 12.0),

                TextField(
                  controller: _scanController,
                  readOnly: true,
                  enableInteractiveSelection: false,
                  style: const TextStyle(
                    color: Colors.white,
                    fontWeight: FontWeight.bold,
                    fontFamily: 'monospace',
                  ),
                  decoration: InputDecoration(
                    hintText: 'Mã nhận diện tự động từ Camera',
                    hintStyle: const TextStyle(color: Colors.white38, fontSize: 11),
                    labelStyle: const TextStyle(color: Colors.white60, fontSize: 11),
                    prefixIcon: const Icon(Icons.barcode_reader, color: AppColors.logisticsRed),
                    filled: true,
                    fillColor: Colors.white10,
                    enabledBorder: OutlineInputBorder(
                      borderSide: const BorderSide(color: Colors.white30),
                      borderRadius: BorderRadius.circular(10),
                    ),
                    focusedBorder: OutlineInputBorder(
                      borderSide: const BorderSide(color: AppColors.logisticsRed),
                      borderRadius: BorderRadius.circular(10),
                    ),
                  ),
                ),

                if (_errorMessage != null) ...[
                  const SizedBox(height: 10.0),
                  Container(
                    width: double.infinity,
                    padding: const EdgeInsets.all(10.0),
                    decoration: BoxDecoration(
                      color: Colors.red.shade900.withValues(alpha: 0.8),
                      borderRadius: BorderRadius.circular(10.0),
                      border: Border.all(color: Colors.redAccent, width: 1.5),
                    ),
                    child: Row(
                      children: [
                        const Icon(Icons.error_outline, color: Colors.redAccent, size: 22),
                        const SizedBox(width: 8.0),
                        Expanded(
                          child: Text(
                            _errorMessage!,
                            style: const TextStyle(
                              color: Colors.white,
                              fontSize: 11.5,
                              fontWeight: FontWeight.bold,
                              height: 1.3,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ],

                const SizedBox(height: 14.0),

                SizedBox(
                  width: double.infinity,
                  child: ElevatedButton.icon(
                    onPressed: _isProcessing ? null : _performScanCheck,
                    icon: _isProcessing
                        ? const SizedBox(
                            width: 18,
                            height: 18,
                            child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2),
                          )
                        : const Icon(Icons.qr_code_scanner, size: 20),
                    label: Text(
                      _isProcessing ? 'ĐANG XỬ LÝ...' : 'KIỂM TRA MÃ QUÉT',
                      style: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.bold),
                    ),
                    style: ElevatedButton.styleFrom(
                      backgroundColor: AppColors.logisticsRed,
                      foregroundColor: AppColors.pureWhite,
                      padding: const EdgeInsets.symmetric(vertical: 13.0),
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12.0)),
                    ),
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }

  Color _storageTypeColor(String storageType) {
    switch (storageType.toUpperCase()) {
      case 'FROZEN':
        return const Color(0xFF0284C7); // Blue (DL)
      case 'FRAGILE':
        return const Color(0xFFEA580C); // Orange (DV)
      default:
        return const Color(0xFF475569); // Slate Grey (TH)
    }
  }

  String _blockedDialogTitle(ToteLoadResult result) {
    if (result.isNetworkOrTimeout) {
      return 'Không kết nối được máy chủ';
    }
    return 'Chưa bốc được sọt';
  }

  String? _extractLoadingHintForTote(ToteLoadResult result, String scannedCode) {
    final orderList = result.suggestedLoadingOrder;
    if (orderList.isEmpty) return null;

    final upperCode = scannedCode.trim().toUpperCase();
    final upperShort = result.shortCode.trim().toUpperCase();
    for (final item in orderList) {
      final itemCode = (item['toteCode'] ?? '').toString().trim().toUpperCase();
      final itemShort = (item['shortCode'] ?? '').toString().trim().toUpperCase();
      if (itemCode == upperCode || (upperShort.isNotEmpty && itemShort == upperShort)) {
        final seq = item['loadSequence']?.toString() ?? '';
        final hint = item['positionHint']?.toString() ?? '';
        if (hint.isNotEmpty) {
          return seq.isNotEmpty ? 'Vị trí xếp (#$seq): $hint' : hint;
        }
      }
    }
    return null;
  }

  void _showToteLoadSuccessDialog(
    BuildContext dialogContext,
    String scannedValue,
    ToteLoadResult result,
  ) {
    final String shortCode = result.shortCode.isNotEmpty
        ? result.shortCode
        : ToteLoadResult.extractShortCode(scannedValue);
    final String storageType = result.storageType;
    final String storageLabel = result.storageTypeLabel;
    final Color typeColor = _storageTypeColor(storageType);
    final Map<String, dynamic>? metrics = result.loadMetrics;
    final List<String> warnings = result.warnings;
    final String? loadingHint = _extractLoadingHintForTote(result, scannedValue);

    final num? rawWeightRatio = metrics?['weightRatio'] as num?;
    final int? weightPct = rawWeightRatio != null ? (rawWeightRatio * 100).round() : null;
    final num? loadedKg = metrics?['totalLoadedWeightKg'] as num?;
    final num? maxKg = metrics?['vehicleMaxWeightKg'] as num?;
    final num minRatio = (metrics?['minLoadRatio'] as num?) ?? 0.8;
    final int minPct = (minRatio * 100).round();
    final bool isUnderloaded = weightPct != null && weightPct < minPct;
    final Color barColor = (weightPct == null)
        ? Colors.blueGrey
        : (isUnderloaded || weightPct > 100)
            ? const Color(0xFFD97706)
            : const Color(0xFF16A34A);

    showDialog(
      context: dialogContext,
      builder: (ctx) {
        bool showWarnings = false;
        return StatefulBuilder(
          builder: (ctx, setDialogState) => AlertDialog(
            backgroundColor: AppColors.pureWhite,
            shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedXl),
            title: Row(
              children: [
                Icon(
                  result.consolidatedAdded ? Icons.bolt : Icons.check_circle,
                  color: result.consolidatedAdded ? const Color(0xFFB91C1C) : const Color(0xFF16A34A),
                  size: 26,
                ),
                const SizedBox(width: 8.0),
                Expanded(
                  child: Text(
                    result.consolidatedAdded ? 'Đã cập nhật lộ trình' : 'Đã bốc sọt',
                    style: TextStyle(
                      fontWeight: FontWeight.bold,
                      fontSize: 16,
                      color: result.consolidatedAdded ? const Color(0xFFB91C1C) : AppColors.deepOnyx,
                    ),
                  ),
                ),
              ],
            ),
            content: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  // Short code + color-coded storage type badge (DL blue / DV orange / TH grey)
                  Container(
                    width: double.infinity,
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                    decoration: BoxDecoration(
                      color: typeColor.withValues(alpha: 0.1),
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(color: typeColor, width: 1.5),
                    ),
                    child: Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Expanded(
                          child: Text(
                            shortCode,
                            style: TextStyle(
                              fontFamily: 'monospace',
                              fontSize: 22,
                              fontWeight: FontWeight.w900,
                              color: typeColor,
                            ),
                          ),
                        ),
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                          decoration: BoxDecoration(
                            color: typeColor,
                            borderRadius: BorderRadius.circular(20),
                          ),
                          child: Text(
                            storageLabel,
                            style: const TextStyle(
                              color: Colors.white,
                              fontSize: 11,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 12),

                  // Truck Load Progress Bar ("Xe đạt X% tải")
                  if (weightPct != null) ...[
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Text(
                          'Xe đạt $weightPct% tải',
                          style: TextStyle(
                            fontSize: 13,
                            fontWeight: FontWeight.bold,
                            color: barColor,
                          ),
                        ),
                        if (loadedKg != null && maxKg != null)
                          Text(
                            '${loadedKg.round()} / ${maxKg.round()} kg',
                            style: const TextStyle(
                              fontFamily: 'monospace',
                              fontSize: 12,
                              fontWeight: FontWeight.w600,
                              color: AppColors.deepOnyx,
                            ),
                          ),
                      ],
                    ),
                    const SizedBox(height: 6),
                    ClipRRect(
                      borderRadius: BorderRadius.circular(6),
                      child: LinearProgressIndicator(
                        value: (weightPct / 100.0).clamp(0.0, 1.0),
                        minHeight: 9,
                        backgroundColor: const Color(0xFFE2E8F0),
                        valueColor: AlwaysStoppedAnimation<Color>(barColor),
                      ),
                    ),
                    const SizedBox(height: 10),
                  ],

                  // Loading position hint
                  if (loadingHint != null) ...[
                    Container(
                      width: double.infinity,
                      padding: const EdgeInsets.all(10),
                      decoration: BoxDecoration(
                        color: const Color(0xFFF1F5F9),
                        borderRadius: BorderRadius.circular(10),
                        border: Border.all(color: const Color(0xFFCBD5E1)),
                      ),
                      child: Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Icon(Icons.layers_outlined, size: 16, color: Color(0xFF334155)),
                          const SizedBox(width: 6),
                          Expanded(
                            child: Text(
                              loadingHint,
                              style: const TextStyle(
                                fontSize: 12,
                                fontWeight: FontWeight.w600,
                                color: Color(0xFF1E293B),
                                height: 1.3,
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 10),
                  ],

                  if (result.consolidatedAdded && result.intermediateFacilityName.isNotEmpty) ...[
                    Text(
                      'Đã thêm điểm ghé ${result.intermediateFacilityName} để gom thêm sọt tiện đường.',
                      style: const TextStyle(
                        fontSize: 12,
                        color: Color(0xFFB91C1C),
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    const SizedBox(height: 8),
                  ] else ...[
                    Text(
                      result.message,
                      style: const TextStyle(fontSize: 12.5, height: 1.4, color: AppColors.deepOnyx),
                    ),
                  ],

                  // Collapsible secondary warnings (closed by default)
                  if (warnings.isNotEmpty) ...[
                    const SizedBox(height: 8),
                    InkWell(
                      onTap: () => setDialogState(() => showWarnings = !showWarnings),
                      borderRadius: BorderRadius.circular(8),
                      child: Padding(
                        padding: const EdgeInsets.symmetric(vertical: 4),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Icon(
                              showWarnings ? Icons.expand_more : Icons.chevron_right,
                              size: 16,
                              color: const Color(0xFFB45309),
                            ),
                            const SizedBox(width: 2),
                            Text(
                              'Xem chi tiết (${warnings.length} lưu ý)',
                              style: const TextStyle(
                                fontSize: 12,
                                fontWeight: FontWeight.bold,
                                color: Color(0xFFB45309),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                    if (showWarnings)
                      Container(
                        width: double.infinity,
                        margin: const EdgeInsets.only(top: 4),
                        padding: const EdgeInsets.all(10),
                        decoration: BoxDecoration(
                          color: const Color(0xFFFFFBEB),
                          borderRadius: BorderRadius.circular(10),
                          border: Border.all(color: const Color(0xFFF59E0B), width: 1.0),
                        ),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: warnings
                              .map(
                                (w) => Padding(
                                  padding: const EdgeInsets.only(bottom: 4),
                                  child: Row(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      const Icon(
                                        Icons.warning_amber_rounded,
                                        size: 15,
                                        color: Color(0xFFD97706),
                                      ),
                                      const SizedBox(width: 6),
                                      Expanded(
                                        child: Text(
                                          w,
                                          style: const TextStyle(
                                            fontSize: 12,
                                            fontWeight: FontWeight.w600,
                                            color: Color(0xFF92400E),
                                            height: 1.35,
                                          ),
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              )
                              .toList(),
                        ),
                      ),
                  ],
                ],
              ),
            ),
            actions: [
              ElevatedButton(
                onPressed: () => Navigator.pop(ctx),
                style: ElevatedButton.styleFrom(
                  backgroundColor:
                      result.consolidatedAdded ? const Color(0xFFB91C1C) : const Color(0xFF15803D),
                  foregroundColor: AppColors.pureWhite,
                ),
                child: const Text('Đã hiểu', style: TextStyle(fontWeight: FontWeight.bold)),
              ),
            ],
          ),
        );
      },
    );
  }

  void _showToteLoadBlockedDialog(
    BuildContext dialogContext,
    String scannedValue,
    ToteLoadResult result,
  ) {
    final title = _blockedDialogTitle(result);
    final hasDetails = result.details != null && result.details!.trim().isNotEmpty;

    showDialog(
      context: dialogContext,
      builder: (ctx) {
        bool showDetails = false;
        return StatefulBuilder(
          builder: (ctx, setDialogState) => AlertDialog(
            backgroundColor: const Color(0xFFFEF2F2),
            shape: RoundedRectangleBorder(
              borderRadius: AppStyles.roundedXl,
              side: const BorderSide(color: Color(0xFFDC2626), width: 1.8),
            ),
            title: Row(
              children: [
                const Icon(Icons.block_rounded, color: Color(0xFFDC2626), size: 26),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    title,
                    style: const TextStyle(
                      color: Color(0xFF991B1B),
                      fontWeight: FontWeight.w900,
                      fontSize: 16,
                    ),
                  ),
                ),
              ],
            ),
            content: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  result.message,
                  style: const TextStyle(
                    fontSize: 13.5,
                    fontWeight: FontWeight.w600,
                    color: Color(0xFF7F1D1D),
                    height: 1.4,
                  ),
                ),
                if (hasDetails) ...[
                  const SizedBox(height: 8),
                  InkWell(
                    onTap: () => setDialogState(() => showDetails = !showDetails),
                    borderRadius: BorderRadius.circular(6),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(vertical: 4),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(
                            showDetails ? Icons.expand_more : Icons.chevron_right,
                            size: 16,
                            color: const Color(0xFF991B1B),
                          ),
                          const SizedBox(width: 2),
                          const Text(
                            'Xem chi tiết',
                            style: TextStyle(
                              fontSize: 12,
                              fontWeight: FontWeight.bold,
                              color: Color(0xFF991B1B),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                  if (showDetails)
                    Container(
                      width: double.infinity,
                      margin: const EdgeInsets.only(top: 4),
                      padding: const EdgeInsets.all(10),
                      decoration: BoxDecoration(
                        color: const Color(0xFFFEE2E2),
                        borderRadius: BorderRadius.circular(8),
                        border: Border.all(color: const Color(0xFFFCA5A5)),
                      ),
                      child: Text(
                        result.details!,
                        style: const TextStyle(
                          fontSize: 12,
                          color: Color(0xFF7F1D1D),
                          height: 1.35,
                        ),
                      ),
                    ),
                ],
              ],
            ),
            actions: [
              ElevatedButton(
                onPressed: () => Navigator.pop(ctx),
                style: ElevatedButton.styleFrom(
                  backgroundColor: const Color(0xFFDC2626),
                  foregroundColor: Colors.white,
                ),
                child: const Text('Đóng', style: TextStyle(fontWeight: FontWeight.bold)),
              ),
            ],
          ),
        );
      },
    );
  }
}
