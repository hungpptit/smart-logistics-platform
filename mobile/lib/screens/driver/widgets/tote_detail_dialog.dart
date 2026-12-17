import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import '../../../core/constants/api_constants.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_styles.dart';
import '../../../core/theme/app_typography.dart';
import '../../../services/auth_service.dart';
import '../../../services/driver_service.dart';

/// Dialog displaying list of totes in a shipment, current truck load summary,
/// drill-down to packages inside each tote, and full order details view.
class TruckLoadMetricsView extends StatelessWidget {
  final Map<String, dynamic> evaluation;
  final String weightTitlePrefix;
  final bool showBorderCard;

  const TruckLoadMetricsView({
    super.key,
    required this.evaluation,
    this.weightTitlePrefix = 'Tải trọng xe',
    this.showBorderCard = true,
  });

  static String? formatRatioPercent(num? ratio) {
    if (ratio == null) return null;
    final double pct = ratio.toDouble() * 100.0;
    if (pct <= 0) return '0%';
    if (pct < 1.0) {
      final String oneDec = pct.toStringAsFixed(1);
      if (oneDec == '0.0') {
        final String twoDec = pct.toStringAsFixed(2);
        return twoDec == '0.00' ? '< 0.01%' : '$twoDec%';
      }
      return '$oneDec%';
    }
    if (pct < 10.0) {
      return '${pct.toStringAsFixed(1).replaceFirst(RegExp(r'\.0$'), '')}%';
    }
    return '${pct.round()}%';
  }

  static String formatVolumeM3(num value) {
    final double v = value.toDouble();
    if (v <= 0) return '0';
    final int decimals = v < 1.0 ? 2 : 1;
    return v
        .toStringAsFixed(decimals)
        .replaceFirst(RegExp(r'\.?0+$'), '');
  }

  @override
  Widget build(BuildContext context) {
    final num? weightRatio = evaluation['weightRatio'] as num?;
    final num? volumeRatio = evaluation['volumeRatio'] as num?;
    final num loadedKg = (evaluation['totalLoadedWeightKg'] as num?) ?? 0;
    final num? maxKg = evaluation['vehicleMaxWeightKg'] as num?;
    final num loadedVolumeM3 = (evaluation['totalLoadedVolumeM3'] as num?) ?? 0;
    final num? maxVolumeM3 = evaluation['vehicleMaxVolumeM3'] as num?;
    final num minRatio = (evaluation['minLoadRatio'] as num?) ?? 0.8;
    final num bulkyRatio = (evaluation['bulkyVolumeRatio'] as num?) ?? 0.95;

    final String? weightPctText = formatRatioPercent(weightRatio);
    final String? volumePctText = formatRatioPercent(volumeRatio);

    final bool isUnder = weightRatio != null && weightRatio < minRatio;
    final bool isOverWeight = weightRatio != null && weightRatio > 1.0;
    final Color weightColor = weightRatio == null
        ? Colors.blueGrey
        : (isUnder || isOverWeight)
            ? const Color(0xFFDC2626)
            : const Color(0xFF16A34A);

    final Color volumeColor = volumeRatio == null
        ? const Color(0xFF0284C7)
        : volumeRatio > 1.0
            ? const Color(0xFFDC2626)
            : volumeRatio >= bulkyRatio
                ? const Color(0xFFD97706)
                : const Color(0xFF0284C7);

    final Widget content = Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Text(
              weightPctText != null ? '$weightTitlePrefix: $weightPctText' : weightTitlePrefix,
              style: TextStyle(fontSize: 12, fontWeight: FontWeight.bold, color: weightColor),
            ),
            Text(
              maxKg != null
                  ? '${loadedKg.round()} / ${maxKg.round()} kg'
                  : '${loadedKg.round()} kg',
              style: const TextStyle(
                fontSize: 11.5,
                fontWeight: FontWeight.bold,
                fontFamily: 'monospace',
                color: AppColors.deepOnyx,
              ),
            ),
          ],
        ),
        if (weightRatio != null) ...[
          const SizedBox(height: 5),
          ClipRRect(
            borderRadius: BorderRadius.circular(4),
            child: LinearProgressIndicator(
              value: weightRatio.toDouble().clamp(0.0, 1.0),
              minHeight: 7,
              backgroundColor: const Color(0xFFE2E8F0),
              valueColor: AlwaysStoppedAnimation<Color>(weightColor),
            ),
          ),
        ],
        if (volumePctText != null || loadedVolumeM3 > 0) ...[
          const SizedBox(height: 9),
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text(
                volumePctText != null
                    ? 'Thể tích thùng xe: $volumePctText'
                    : 'Thể tích sọt trên xe',
                style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600, color: volumeColor),
              ),
              Text(
                maxVolumeM3 != null
                    ? '${formatVolumeM3(loadedVolumeM3)} / ${formatVolumeM3(maxVolumeM3)} m³'
                    : '${formatVolumeM3(loadedVolumeM3)} m³',
                style: const TextStyle(
                  fontSize: 11,
                  fontWeight: FontWeight.w600,
                  fontFamily: 'monospace',
                  color: AppColors.secondary,
                ),
              ),
            ],
          ),
          if (volumeRatio != null) ...[
            const SizedBox(height: 4),
            ClipRRect(
              borderRadius: BorderRadius.circular(4),
              child: LinearProgressIndicator(
                value: volumeRatio.toDouble().clamp(0.0, 1.0),
                minHeight: 5,
                backgroundColor: const Color(0xFFE2E8F0),
                valueColor: AlwaysStoppedAnimation<Color>(volumeColor),
              ),
            ),
          ],
        ],
      ],
    );

    if (!showBorderCard) return content;

    return Container(
      margin: const EdgeInsets.fromLTRB(16, 12, 16, 0),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: const Color(0xFFF8FAFC),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: const Color(0xFFCBD5E1)),
      ),
      child: content,
    );
  }
}

class ToteDetailDialog extends StatefulWidget {
  final List<String> loadedTotes;
  final int totalPackageCount;
  final String? shipmentIdOrCode;
  final VoidCallback? onTotesChanged;

  const ToteDetailDialog({
    super.key,
    required this.loadedTotes,
    this.totalPackageCount = 0,
    this.shipmentIdOrCode,
    this.onTotesChanged,
  });

  static void show(
    BuildContext context, {
    required List<String> loadedTotes,
    int totalPackageCount = 0,
    String? shipmentIdOrCode,
    VoidCallback? onTotesChanged,
  }) {
    showDialog(
      context: context,
      barrierDismissible: true,
      builder: (ctx) => ToteDetailDialog(
        loadedTotes: loadedTotes,
        totalPackageCount: totalPackageCount,
        shipmentIdOrCode: shipmentIdOrCode,
        onTotesChanged: onTotesChanged,
      ),
    );
  }

  @override
  State<ToteDetailDialog> createState() => _ToteDetailDialogState();
}

class _ToteDetailDialogState extends State<ToteDetailDialog> {
  static const Color primaryCrimson = Color(0xFF991B1B); // Softer elegant dark crimson red
  static const Color accentCrimson = Color(0xFFB91C1C);  // Soft rose red
  static const Color softRedBg = Color(0xFFFEF2F2);      // Light soft blush red background
  static const Color softRedBorder = Color(0xFFFCA5A5);  // Soft pastel red border

  late List<String> _loadedTotes;
  String? _selectedToteCode;
  Map<String, dynamic>? _selectedPackage;
  bool _isLoadingPackages = false;
  List<Map<String, dynamic>> _totePackages = [];
  String? _errorMessage;
  Map<String, dynamic>? _loadSummary;
  bool _isLoadingSummary = false;
  String? _unloadingToteCode;

  @override
  void initState() {
    super.initState();
    _loadedTotes = List<String>.from(widget.loadedTotes);
    _fetchTruckLoadSummary();
  }

  bool get _canUnloadTotes {
    final status = _loadSummary?['status']?.toString().toUpperCase();
    return status == 'CREATED' || status == 'ASSIGNED';
  }

  Future<void> _confirmAndUnloadTote(String toteCode) async {
    final shortCode = ToteLoadResult.extractShortCode(toteCode);
    final bool isLastTote = _loadedTotes.length <= 1;

    final bool? confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('Gỡ sọt $shortCode khỏi xe?'),
        content: Text(
          isLastTote
              ? 'Sọt $shortCode sẽ được trả về trạng thái đã đóng. Vì đây là sọt duy nhất trên xe, chuyến tạm sẽ được hủy để bạn quét lại đúng sọt đầu tiên.'
              : 'Sọt $shortCode sẽ được gỡ khỏi xe và trả về trạng thái đã đóng để bốc lên đúng chuyến xe khác.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Hủy'),
          ),
          ElevatedButton(
            onPressed: () => Navigator.pop(ctx, true),
            style: ElevatedButton.styleFrom(
              backgroundColor: primaryCrimson,
              foregroundColor: AppColors.pureWhite,
            ),
            child: const Text('Xác nhận gỡ'),
          ),
        ],
      ),
    );

    if (confirmed != true || !mounted) return;

    setState(() => _unloadingToteCode = toteCode);
    final shipmentId = _loadSummary?['shipmentId']?.toString();
    final result = await DriverService.unloadToteFromShipment(
      toteCode,
      shipmentId: shipmentId,
    );

    if (!mounted) return;
    setState(() => _unloadingToteCode = null);

    if (result.success) {
      final data = result.data ?? <String, dynamic>{};
      final bool shipmentCancelled = data['shipmentCancelled'] == true ||
          (data['remainingToteCount'] is num && (data['remainingToteCount'] as num).toInt() == 0);
      final updatedSummary = data['loadSummary'] is Map
          ? Map<String, dynamic>.from(data['loadSummary'] as Map)
          : null;

      setState(() {
        _loadedTotes.removeWhere((t) => t == toteCode);
        if (shipmentCancelled) {
          _loadSummary = null;
        } else if (updatedSummary != null) {
          _loadSummary = updatedSummary;
        }
      });

      widget.onTotesChanged?.call();

      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(result.message),
          backgroundColor: const Color(0xFF16A34A),
          behavior: SnackBarBehavior.floating,
        ),
      );

      if (shipmentCancelled && mounted) {
        Navigator.pop(context);
      }
    } else {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(result.message),
          backgroundColor: AppColors.error,
          behavior: SnackBarBehavior.floating,
        ),
      );
    }
  }

  Future<void> _fetchTruckLoadSummary() async {
    final targetId = widget.shipmentIdOrCode?.trim();
    if (targetId == null || targetId.isEmpty) return;
    setState(() => _isLoadingSummary = true);
    final summary = await DriverService.fetchShipmentLoadSummary(targetId);
    if (!mounted) return;
    setState(() {
      _loadSummary = summary;
      _isLoadingSummary = false;
    });
  }

  Future<void> _fetchTotePackages(String toteCode) async {
    setState(() {
      _selectedToteCode = toteCode;
      _selectedPackage = null;
      _isLoadingPackages = true;
      _errorMessage = null;
      _totePackages.clear();
    });

    try {
      final token = await AuthService.getToken();
      final url = Uri.parse(ApiConstants.totePackages(toteCode));
      final response = await http.get(
        url,
        headers: {
          'Content-Type': 'application/json',
          if (token != null) 'Authorization': 'Bearer $token',
          'ngrok-skip-browser-warning': 'true',
        },
      ).timeout(const Duration(seconds: 8));

      if (response.statusCode == 200) {
        final body = jsonDecode(response.body);
        if (body['success'] == true && body['data'] != null) {
          final rawPkgs = body['data']['packages'] as List? ?? [];
          setState(() {
            _totePackages = List<Map<String, dynamic>>.from(rawPkgs);
            _isLoadingPackages = false;
          });
          return;
        }
      }
      final shortCode = ToteLoadResult.extractShortCode(toteCode);
      setState(() {
        _errorMessage = 'Không tải được danh sách đơn trong sọt $shortCode. Vui lòng thử lại.';
        _isLoadingPackages = false;
      });
    } catch (e) {
      debugPrint('💥 Error fetching tote packages: $e');
      setState(() {
        _errorMessage = 'Không kết nối được máy chủ. Kiểm tra mạng và thử lại.';
        _isLoadingPackages = false;
      });
    }
  }

  void _goBackToToteList() {
    setState(() {
      _selectedToteCode = null;
      _selectedPackage = null;
      _totePackages.clear();
      _errorMessage = null;
    });
  }

  void _goBackToPackageList() {
    setState(() {
      _selectedPackage = null;
    });
  }

  @override
  Widget build(BuildContext context) {
    final bool isViewingPackageDetail = _selectedPackage != null;
    final bool isViewingPackagesList = _selectedToteCode != null && !isViewingPackageDetail;
    final bool isViewingTotesList = _selectedToteCode == null;

    String headerTitle = 'Danh sách sọt trên xe (${_loadedTotes.length} sọt)';
    String headerSubtitle = 'Tổng số kiện: ${widget.totalPackageCount} kiện';

    if (isViewingPackageDetail) {
      headerTitle = 'Chi tiết đơn hàng';
      headerSubtitle = 'Mã đơn: ${_selectedPackage!['orderCode'] ?? _selectedPackage!['packageCode'] ?? ''}';
    } else if (isViewingPackagesList) {
      final shortSelected = ToteLoadResult.extractShortCode(_selectedToteCode ?? '');
      headerTitle = 'Đơn hàng trong sọt $shortSelected';
      headerSubtitle = '${_totePackages.length} kiện hàng';
    }

    return Dialog(
      backgroundColor: AppColors.pureWhite,
      insetPadding: const EdgeInsets.symmetric(horizontal: 16.0, vertical: 24.0),
      shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedXl),
      clipBehavior: Clip.antiAlias,
      child: Container(
        constraints: const BoxConstraints(maxHeight: 580),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            // Header (Soft Dark Crimson Theme)
            Container(
              padding: const EdgeInsets.all(16.0),
              decoration: const BoxDecoration(
                color: primaryCrimson,
              ),
              child: Row(
                children: [
                  if (!isViewingTotesList)
                    IconButton(
                      icon: const Icon(Icons.arrow_back, color: AppColors.pureWhite),
                      onPressed: () {
                        if (isViewingPackageDetail) {
                          _goBackToPackageList();
                        } else {
                          _goBackToToteList();
                        }
                      },
                      tooltip: 'Quay lại',
                    )
                  else
                    const Icon(Icons.inventory_2, color: AppColors.pureWhite, size: 24),
                  const SizedBox(width: 8.0),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          headerTitle,
                          style: AppTypography.labelLg.copyWith(
                            color: AppColors.pureWhite,
                            fontWeight: FontWeight.bold,
                          ),
                        ),
                        Text(
                          headerSubtitle,
                          style: const TextStyle(
                            color: Colors.white70,
                            fontSize: 11,
                            fontFamily: 'monospace',
                          ),
                          overflow: TextOverflow.ellipsis,
                        ),
                      ],
                    ),
                  ),
                  IconButton(
                    icon: const Icon(Icons.close, color: Colors.white70),
                    onPressed: () => Navigator.pop(context),
                  ),
                ],
              ),
            ),

            // Truck Load Summary Strip (from GET /shipments/:id/load-summary)
            if (isViewingTotesList) _buildTruckLoadSummaryBanner(),

            // Content Body
            Expanded(
              child: isViewingPackageDetail
                  ? _buildPackageDetailView()
                  : (isViewingPackagesList ? _buildPackagesListView() : _buildTotesListView()),
            ),

            // Footer (Crimson Button)
            if (!isViewingTotesList)
              Container(
                padding: const EdgeInsets.all(12.0),
                decoration: const BoxDecoration(
                  border: Border(top: BorderSide(color: AppColors.surfaceContainer)),
                ),
                child: SizedBox(
                  width: double.infinity,
                  child: ElevatedButton.icon(
                    onPressed: () {
                      if (isViewingPackageDetail) {
                        _goBackToPackageList();
                      } else {
                        _goBackToToteList();
                      }
                    },
                    icon: const Icon(Icons.arrow_back, size: 18),
                    label: Text(
                      isViewingPackageDetail ? 'QUAY LẠI DANH SÁCH ĐƠN' : 'QUAY LẠI DANH SÁCH THÙNG',
                      style: const TextStyle(fontWeight: FontWeight.bold),
                    ),
                    style: ElevatedButton.styleFrom(
                      backgroundColor: primaryCrimson,
                      foregroundColor: AppColors.pureWhite,
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }

  Widget _buildTruckLoadSummaryBanner() {
    if (_isLoadingSummary) {
      return const Padding(
        padding: EdgeInsets.fromLTRB(16, 12, 16, 0),
        child: LinearProgressIndicator(minHeight: 3, color: primaryCrimson),
      );
    }
    final eval = _loadSummary?['evaluation'];
    if (eval is! Map) return const SizedBox.shrink();

    return TruckLoadMetricsView(
      evaluation: Map<String, dynamic>.from(eval),
      weightTitlePrefix: 'Tải xe hiện tại',
      showBorderCard: true,
    );
  }

  Widget _buildTotesListView() {
    if (_loadedTotes.isEmpty) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24.0),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Icon(Icons.inventory_2_outlined, size: 48, color: AppColors.secondary),
              const SizedBox(height: 12),
              Text(
                'Chưa có Thùng hàng nào được quét lên xe',
                style: AppTypography.labelLg.copyWith(color: AppColors.secondary, fontWeight: FontWeight.bold),
              ),
              const SizedBox(height: 6),
              const Text(
                'Vui lòng dùng nút "Quét Nhận Thùng Hàng" để nạp các Thùng hàng lên xe tải!',
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 12, color: AppColors.secondary),
              ),
            ],
          ),
        ),
      );
    }

    return ListView.separated(
      padding: const EdgeInsets.all(16.0),
      itemCount: _loadedTotes.length,
      separatorBuilder: (_, _) => const SizedBox(height: 10),
      itemBuilder: (ctx, index) {
        final toteCode = _loadedTotes[index];
        final shortCode = ToteLoadResult.extractShortCode(toteCode);
        final bool isUnloadingThis = _unloadingToteCode == toteCode;
        return InkWell(
          onTap: () => _fetchTotePackages(toteCode),
          borderRadius: BorderRadius.circular(12),
          child: Container(
            padding: const EdgeInsets.all(14.0),
            decoration: BoxDecoration(
              color: AppColors.pureWhite,
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: softRedBorder, width: 1.2),
              boxShadow: AppStyles.ambientShadow,
            ),
            child: Row(
              children: [
                Container(
                  padding: const EdgeInsets.all(10),
                  decoration: const BoxDecoration(
                    color: softRedBg,
                    shape: BoxShape.circle,
                  ),
                  child: const Icon(Icons.inventory_2, color: accentCrimson, size: 20),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Sọt $shortCode',
                        style: const TextStyle(
                          fontSize: 14,
                          fontWeight: FontWeight.bold,
                          color: AppColors.deepOnyx,
                          fontFamily: 'monospace',
                        ),
                        overflow: TextOverflow.ellipsis,
                      ),
                      const SizedBox(height: 2),
                      const Text(
                        'Nhấn để xem các đơn hàng trong sọt ›',
                        style: TextStyle(fontSize: 11, color: accentCrimson, fontWeight: FontWeight.w600),
                      ),
                    ],
                  ),
                ),
                if (_canUnloadTotes)
                  Padding(
                    padding: const EdgeInsets.only(right: 4),
                    child: isUnloadingThis
                        ? const SizedBox(
                            width: 20,
                            height: 20,
                            child: CircularProgressIndicator(strokeWidth: 2, color: accentCrimson),
                          )
                        : TextButton(
                            onPressed: _unloadingToteCode != null
                                ? null
                                : () => _confirmAndUnloadTote(toteCode),
                            style: TextButton.styleFrom(
                              foregroundColor: accentCrimson,
                              backgroundColor: softRedBg,
                              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                              minimumSize: Size.zero,
                              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                              shape: RoundedRectangleBorder(
                                borderRadius: BorderRadius.circular(8),
                                side: const BorderSide(color: softRedBorder),
                              ),
                            ),
                            child: const Text(
                              'Gỡ',
                              style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.bold),
                            ),
                          ),
                  ),
                const Icon(Icons.chevron_right, color: accentCrimson),
              ],
            ),
          ),
        );
      },
    );
  }

  Widget _buildPackagesListView() {
    if (_isLoadingPackages) {
      return const Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            CircularProgressIndicator(color: primaryCrimson),
            SizedBox(height: 12),
            Text('Đang tải danh sách bưu kiện...', style: TextStyle(fontSize: 12, fontWeight: FontWeight.bold)),
          ],
        ),
      );
    }

    if (_errorMessage != null) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24.0),
          child: Text(_errorMessage!, style: const TextStyle(color: AppColors.error, fontSize: 13)),
        ),
      );
    }

    if (_totePackages.isEmpty) {
      return const Center(
        child: Padding(
          padding: EdgeInsets.all(24.0),
          child: Text('Thùng hàng này hiện chưa chứa bưu kiện nào.', style: TextStyle(color: AppColors.secondary, fontSize: 13)),
        ),
      );
    }

    return ListView.separated(
      padding: const EdgeInsets.all(16.0),
      itemCount: _totePackages.length,
      separatorBuilder: (_, _) => const SizedBox(height: 10),
      itemBuilder: (ctx, index) {
        final pkg = _totePackages[index];
        final orderCode = pkg['orderCode'] ?? pkg['packageCode'] ?? 'N/A';
        final receiverName = pkg['receiverName'] ?? 'Khách hàng nhận';
        final receiverPhone = pkg['receiverPhone'] ?? '';
        final destFacility = pkg['destinationFacilityName'] ?? 'Bưu cục đích';

        return Container(
          padding: const EdgeInsets.all(12.0),
          decoration: BoxDecoration(
            color: AppColors.pureWhite,
            borderRadius: BorderRadius.circular(10),
            border: Border.all(color: AppColors.surfaceContainer),
            boxShadow: AppStyles.ambientShadow,
          ),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                width: 32,
                height: 32,
                decoration: const BoxDecoration(
                  color: softRedBg,
                  shape: BoxShape.circle,
                ),
                alignment: Alignment.center,
                child: Text(
                  '${index + 1}',
                  style: const TextStyle(fontWeight: FontWeight.bold, color: accentCrimson, fontSize: 12),
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      orderCode,
                      style: const TextStyle(
                        fontWeight: FontWeight.bold,
                        color: primaryCrimson,
                        fontSize: 12.5,
                        fontFamily: 'monospace',
                      ),
                    ),
                    const SizedBox(height: 3),
                    Text(
                      'Người nhận: $receiverName ${receiverPhone.isNotEmpty ? "($receiverPhone)" : ""}',
                      style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600, color: AppColors.deepOnyx),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      'Đích: $destFacility',
                      style: const TextStyle(fontSize: 11, color: AppColors.secondary),
                    ),
                    const SizedBox(height: 8),
                    Align(
                      alignment: Alignment.centerRight,
                      child: ElevatedButton.icon(
                        onPressed: () {
                          setState(() {
                            _selectedPackage = pkg;
                          });
                        },
                        icon: const Icon(Icons.info_outline, size: 14),
                        label: const Text('Xem chi tiết đơn', style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold)),
                        style: ElevatedButton.styleFrom(
                          backgroundColor: primaryCrimson,
                          foregroundColor: AppColors.pureWhite,
                          padding: const EdgeInsets.symmetric(horizontal: 10.0, vertical: 4.0),
                          minimumSize: Size.zero,
                          tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(6)),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        );
      },
    );
  }

  Widget _buildPackageDetailView() {
    if (_selectedPackage == null) return const SizedBox.shrink();
    final pkg = _selectedPackage!;
    final orderCode = pkg['orderCode'] ?? pkg['packageCode'] ?? 'N/A';
    final senderName = pkg['senderName'] ?? 'Khách hàng gửi';
    final senderPhone = pkg['senderPhone'] ?? '';
    final pickupAddr = pkg['pickupAddressText'] ?? pkg['originFacilityName'] ?? 'Bưu cục nguồn';

    final receiverName = pkg['receiverName'] ?? 'Khách hàng nhận';
    final receiverPhone = pkg['receiverPhone'] ?? '';
    final deliveryAddr = pkg['deliveryAddressText'] ?? pkg['destinationFacilityName'] ?? 'Bưu cục đích';

    final num shippingFee = pkg['shippingFee'] ?? 15000;
    final num codAmount = pkg['codAmount'] ?? 0;
    final String feePayer = (pkg['feePayer'] ?? 'SENDER').toString().toUpperCase();
    final bool isReceiverPay = feePayer == 'RECEIVER';

    return SingleChildScrollView(
      padding: const EdgeInsets.all(16.0),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          // Order Header Card
          Container(
            padding: const EdgeInsets.all(14.0),
            decoration: BoxDecoration(
              color: softRedBg,
              borderRadius: BorderRadius.circular(10),
              border: Border.all(color: softRedBorder),
            ),
            child: Row(
              children: [
                const Icon(Icons.local_shipping, color: primaryCrimson, size: 28),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text('MÃ VẬN ĐƠN / BƯU KIỆN', style: TextStyle(fontSize: 10, fontWeight: FontWeight.bold, color: AppColors.secondary)),
                      Text(
                        orderCode,
                        style: const TextStyle(fontSize: 14, fontWeight: FontWeight.bold, color: primaryCrimson, fontFamily: 'monospace'),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 16),

          // 1. Sender Info
          _buildSectionTitle(Icons.unarchive, 'THÔNG TIN NGƯỜI GỬI'),
          const SizedBox(height: 6),
          _buildInfoBox(
            title: '$senderName ${senderPhone.isNotEmpty ? "($senderPhone)" : ""}',
            subtitle: 'Địa chỉ lấy: $pickupAddr',
          ),
          const SizedBox(height: 14),

          // 2. Receiver Info
          _buildSectionTitle(Icons.archive, 'THÔNG TIN NGƯỜI NHẬN'),
          const SizedBox(height: 6),
          _buildInfoBox(
            title: '$receiverName ${receiverPhone.isNotEmpty ? "($receiverPhone)" : ""}',
            subtitle: 'Địa chỉ giao: $deliveryAddr',
          ),
          const SizedBox(height: 14),

          // 3. Fee & Payment Info
          _buildSectionTitle(Icons.payments, 'CƯỚC PHÍ & NGƯỜI THANH TOÁN'),
          const SizedBox(height: 6),
          Container(
            padding: const EdgeInsets.all(12.0),
            decoration: BoxDecoration(
              color: AppColors.pureWhite,
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: AppColors.surfaceContainer),
            ),
            child: Column(
              children: [
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    const Text('Cước phí vận chuyển:', style: TextStyle(fontSize: 12, color: AppColors.secondary)),
                    Text(
                      '${_formatCurrency(shippingFee)} đ',
                      style: const TextStyle(fontSize: 12, fontWeight: FontWeight.bold, color: AppColors.deepOnyx),
                    ),
                  ],
                ),
                const SizedBox(height: 6),
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    const Text('Tiền thu hộ (COD):', style: TextStyle(fontSize: 12, color: AppColors.secondary)),
                    Text(
                      codAmount > 0 ? '${_formatCurrency(codAmount)} đ' : 'Không có',
                      style: TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.bold,
                        color: codAmount > 0 ? accentCrimson : AppColors.secondary,
                      ),
                    ),
                  ],
                ),
                const Divider(height: 16),
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    const Text('Người trả cước phí:', style: TextStyle(fontSize: 12, fontWeight: FontWeight.bold, color: AppColors.deepOnyx)),
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 8.0, vertical: 3.0),
                      decoration: BoxDecoration(
                        color: isReceiverPay ? softRedBg : Colors.amber.shade50,
                        borderRadius: BorderRadius.circular(4),
                        border: Border.all(
                          color: isReceiverPay ? softRedBorder : Colors.amber.shade300,
                        ),
                      ),
                      child: Text(
                        isReceiverPay ? 'NGƯỜI NHẬN TRẢ CƯỚC' : 'NGƯỜI GỬI TRẢ CƯỚC',
                        style: TextStyle(
                          fontSize: 10.5,
                          fontWeight: FontWeight.bold,
                          color: isReceiverPay ? primaryCrimson : const Color(0xFFB45309),
                        ),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildSectionTitle(IconData icon, String title) {
    return Row(
      children: [
        Icon(icon, size: 16, color: primaryCrimson),
        const SizedBox(width: 6),
        Text(
          title,
          style: const TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: primaryCrimson),
        ),
      ],
    );
  }

  Widget _buildInfoBox({required String title, required String subtitle}) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(12.0),
      decoration: BoxDecoration(
        color: AppColors.pureWhite,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: AppColors.surfaceContainer),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(title, style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.bold, color: AppColors.deepOnyx)),
          const SizedBox(height: 2),
          Text(subtitle, style: const TextStyle(fontSize: 11.5, color: AppColors.secondary)),
        ],
      ),
    );
  }

  String _formatCurrency(num amount) {
    return amount.toStringAsFixed(0).replaceAllMapped(
          RegExp(r'(\d{1,3})(?=(\d{3})+(?!\d))'),
          (Match m) => '${m[1]}.',
        );
  }
}
