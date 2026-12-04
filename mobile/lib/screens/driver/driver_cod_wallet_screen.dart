import 'package:flutter/material.dart';
import '../../core/theme/app_colors.dart';
import '../../core/theme/app_styles.dart';
import '../../core/utils/currency_formatter.dart';
import '../../services/cod_service.dart';

typedef FetchCodBalanceFn = Future<({bool success, String message, CodBalanceData? data})> Function();
typedef FetchCodRemittancesFn = Future<({bool success, String message, List<CodRemittanceRecord> items})> Function();
typedef FetchCodRemittanceDetailFn = Future<({bool success, String message, CodRemittanceDetail? data})> Function(
  String id,
);
typedef CreateCodRemittanceFn = Future<({bool success, String message, String? remittanceCode})> Function({
  List<String>? orderIds,
  String? note,
});

class DriverCodWalletScreen extends StatefulWidget {
  final FetchCodBalanceFn? fetchBalanceFn;
  final FetchCodRemittancesFn? fetchRemittancesFn;
  final FetchCodRemittanceDetailFn? fetchRemittanceDetailFn;
  final CreateCodRemittanceFn? createRemittanceFn;

  const DriverCodWalletScreen({
    super.key,
    this.fetchBalanceFn,
    this.fetchRemittancesFn,
    this.fetchRemittanceDetailFn,
    this.createRemittanceFn,
  });

  @override
  State<DriverCodWalletScreen> createState() => _DriverCodWalletScreenState();
}

class _DriverCodWalletScreenState extends State<DriverCodWalletScreen>
    with SingleTickerProviderStateMixin {
  late final TabController _tabController;
  late final FetchCodBalanceFn _fetchBalanceFn;
  late final FetchCodRemittancesFn _fetchRemittancesFn;
  late final FetchCodRemittanceDetailFn _fetchRemittanceDetailFn;
  late final CreateCodRemittanceFn _createRemittanceFn;

  bool _isLoading = true;
  bool _isSubmitting = false;
  String? _errorMessage;
  CodBalanceData? _balance;
  List<CodRemittanceRecord> _remittances = [];
  final Set<String> _selectedOrderIds = <String>{};
  final TextEditingController _noteController = TextEditingController();

  @override
  void initState() {
    super.initState();
    _tabController = TabController(length: 2, vsync: this);
    _fetchBalanceFn = widget.fetchBalanceFn ?? CodService.fetchMyBalance;
    _fetchRemittancesFn = widget.fetchRemittancesFn ?? CodService.fetchMyRemittances;
    _fetchRemittanceDetailFn =
        widget.fetchRemittanceDetailFn ?? CodService.fetchRemittanceDetail;
    _createRemittanceFn = widget.createRemittanceFn ?? CodService.createRemittance;
    _loadData();
  }

  @override
  void dispose() {
    _tabController.dispose();
    _noteController.dispose();
    super.dispose();
  }

  Future<void> _loadData() async {
    setState(() {
      _isLoading = true;
      _errorMessage = null;
    });

    final results = await Future.wait([
      _fetchBalanceFn(),
      _fetchRemittancesFn(),
    ]);

    if (!mounted) return;
    final balRes = results[0] as ({bool success, String message, CodBalanceData? data});
    final remRes = results[1] as ({bool success, String message, List<CodRemittanceRecord> items});

    setState(() {
      _isLoading = false;
      if (balRes.success && balRes.data != null) {
        _balance = balRes.data;
        _selectedOrderIds
          ..clear()
          ..addAll(balRes.data!.holdingOrders.map((e) => e.orderId));
      } else {
        _errorMessage = balRes.message;
      }
      if (remRes.success) {
        _remittances = remRes.items;
      }
    });
  }

  double get _selectedTotalAmount {
    final orders = _balance?.holdingOrders ?? const <CodHoldingOrderItem>[];
    double sum = 0;
    for (final item in orders) {
      if (_selectedOrderIds.contains(item.orderId)) {
        sum += item.totalAmount;
      }
    }
    return sum;
  }

  Future<void> _submitRemittance() async {
    if (_selectedOrderIds.isEmpty || _isSubmitting) return;

    setState(() => _isSubmitting = true);
    final res = await _createRemittanceFn(
      orderIds: _selectedOrderIds.toList(),
      note: _noteController.text.trim().isNotEmpty ? _noteController.text.trim() : null,
    );
    if (!mounted) return;
    setState(() => _isSubmitting = false);

    if (res.success) {
      _noteController.clear();
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            res.remittanceCode != null
                ? 'Đã tạo phiếu nộp tiền ${res.remittanceCode} thành công!'
                : 'Đã tạo phiếu nộp tiền gửi Staff duyệt!',
          ),
          backgroundColor: const Color(0xFF15803D),
          behavior: SnackBarBehavior.floating,
        ),
      );
      await _loadData();
    } else {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(res.message),
          backgroundColor: AppColors.error,
          behavior: SnackBarBehavior.floating,
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final summary = _balance?.summary;
    final holdingOrders = _balance?.holdingOrders ?? const <CodHoldingOrderItem>[];

    return Scaffold(
      backgroundColor: AppColors.cloudGray,
      appBar: AppBar(
        backgroundColor: AppColors.deepOnyx,
        foregroundColor: AppColors.pureWhite,
        title: const Text(
          'Ví tiền mặt (COD & Cước)',
          style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16),
        ),
        bottom: TabBar(
          controller: _tabController,
          indicatorColor: AppColors.logisticsRed,
          labelColor: Colors.white,
          unselectedLabelColor: Colors.white70,
          tabs: [
            Tab(text: 'Đang giữ (${holdingOrders.length})'),
            Tab(text: 'Phiếu nộp (${_remittances.length})'),
          ],
        ),
      ),
      body: _isLoading
          ? const Center(child: CircularProgressIndicator())
          : _errorMessage != null && _balance == null
              ? Center(
                  child: Padding(
                    padding: const EdgeInsets.all(24),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(_errorMessage!, textAlign: TextAlign.center),
                        const SizedBox(height: 12),
                        ElevatedButton(
                          onPressed: _loadData,
                          child: const Text('Thử lại'),
                        ),
                      ],
                    ),
                  ),
                )
              : TabBarView(
                  controller: _tabController,
                  children: [
                    _buildHoldingTab(summary, holdingOrders),
                    _buildRemittancesTab(),
                  ],
                ),
    );
  }

  Widget _buildHoldingTab(
    CodBalanceSummary? summary,
    List<CodHoldingOrderItem> holdingOrders,
  ) {
    final bool allSelected = holdingOrders.isNotEmpty &&
        _selectedOrderIds.length == holdingOrders.length;

    return Column(
      children: [
        Container(
          margin: const EdgeInsets.all(14),
          padding: const EdgeInsets.all(16),
          decoration: BoxDecoration(
            color: AppColors.deepOnyx,
            borderRadius: AppStyles.roundedXl,
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  const Text(
                    'Tổng tiền mặt đang giữ',
                    style: TextStyle(color: Colors.white70, fontSize: 12.5),
                  ),
                  if (_balance?.facilityName != null) ...[
                    const SizedBox(width: 8),
                    Flexible(
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                        decoration: BoxDecoration(
                          color: Colors.white12,
                          borderRadius: BorderRadius.circular(6),
                        ),
                        child: Text(
                          _balance!.facilityName!,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(color: Colors.white, fontSize: 10.5),
                        ),
                      ),
                    ),
                  ],
                ],
              ),
              const SizedBox(height: 6),
              Text(
                formatCurrency(summary?.totalHoldingAmount ?? 0),
                style: const TextStyle(
                  color: Colors.white,
                  fontSize: 24,
                  fontWeight: FontWeight.w900,
                ),
              ),
              const SizedBox(height: 12),
              Row(
                children: [
                  Expanded(
                    child: _WalletMiniMetric(
                      label: 'Tiền COD',
                      value: formatCurrency(summary?.totalHoldingCod ?? 0),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: _WalletMiniMetric(
                      label: 'Tiền cước',
                      value: formatCurrency(summary?.totalHoldingShipping ?? 0),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: _WalletMiniMetric(
                      label: 'Chờ duyệt (${summary?.pendingRemittancesCount ?? 0})',
                      value: formatCurrency(summary?.pendingRemittanceAmount ?? 0),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
        if (holdingOrders.isNotEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                const Text(
                  'Chi tiết theo đơn hàng',
                  style: TextStyle(
                    fontWeight: FontWeight.bold,
                    fontSize: 13.5,
                    color: AppColors.deepOnyx,
                  ),
                ),
                TextButton(
                  onPressed: () {
                    setState(() {
                      if (allSelected) {
                        _selectedOrderIds.clear();
                      } else {
                        _selectedOrderIds
                          ..clear()
                          ..addAll(holdingOrders.map((e) => e.orderId));
                      }
                    });
                  },
                  child: Text(allSelected ? 'Bỏ chọn tất cả' : 'Chọn tất cả'),
                ),
              ],
            ),
          ),
        Expanded(
          child: RefreshIndicator(
            onRefresh: _loadData,
            child: holdingOrders.isEmpty
                ? ListView(
                    children: const [
                      SizedBox(height: 60),
                      Center(
                        child: Text(
                          'Bạn hiện không giữ khoản tiền mặt nào chưa nộp.',
                          style: TextStyle(color: AppColors.secondary),
                        ),
                      ),
                    ],
                  )
                : ListView.separated(
                    padding: const EdgeInsets.fromLTRB(14, 4, 14, 14),
                    itemCount: holdingOrders.length,
                    separatorBuilder: (_, _) => const SizedBox(height: 10),
                    itemBuilder: (_, idx) {
                      final item = holdingOrders[idx];
                      final isChecked = _selectedOrderIds.contains(item.orderId);
                      return InkWell(
                        onTap: () {
                          setState(() {
                            if (isChecked) {
                              _selectedOrderIds.remove(item.orderId);
                            } else {
                              _selectedOrderIds.add(item.orderId);
                            }
                          });
                        },
                        borderRadius: BorderRadius.circular(12),
                        child: Container(
                          padding: const EdgeInsets.all(12),
                          decoration: BoxDecoration(
                            color: Colors.white,
                            borderRadius: BorderRadius.circular(12),
                            border: Border.all(
                              color: isChecked
                                  ? const Color(0xFF15803D)
                                  : AppColors.surfaceContainerHighest,
                              width: isChecked ? 1.5 : 1.0,
                            ),
                          ),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Row(
                                children: [
                                  Checkbox(
                                    value: isChecked,
                                    activeColor: const Color(0xFF15803D),
                                    visualDensity: VisualDensity.compact,
                                    onChanged: (v) {
                                      setState(() {
                                        if (v == true) {
                                          _selectedOrderIds.add(item.orderId);
                                        } else {
                                          _selectedOrderIds.remove(item.orderId);
                                        }
                                      });
                                    },
                                  ),
                                  Expanded(
                                    child: Text(
                                      item.orderCode,
                                      style: const TextStyle(
                                        fontFamily: 'monospace',
                                        fontWeight: FontWeight.bold,
                                        color: AppColors.logisticsRed,
                                        fontSize: 13,
                                      ),
                                    ),
                                  ),
                                  Wrap(
                                    spacing: 4,
                                    children: item.holdingComponents
                                        .map(
                                          (c) => Container(
                                            padding: const EdgeInsets.symmetric(
                                                horizontal: 6, vertical: 2),
                                            decoration: BoxDecoration(
                                              color: c == 'COD'
                                                  ? const Color(0xFFDCFCE7)
                                                  : const Color(0xFFDBEAFE),
                                              borderRadius: BorderRadius.circular(4),
                                            ),
                                            child: Text(
                                              c == 'COD' ? 'COD' : 'Cước',
                                              style: TextStyle(
                                                fontSize: 10,
                                                fontWeight: FontWeight.bold,
                                                color: c == 'COD'
                                                    ? const Color(0xFF166534)
                                                    : const Color(0xFF1E40AF),
                                              ),
                                            ),
                                          ),
                                        )
                                        .toList(),
                                  ),
                                ],
                              ),
                              if (item.receiverName.isNotEmpty)
                                Padding(
                                  padding: const EdgeInsets.only(left: 8, bottom: 8),
                                  child: Text(
                                    item.receiverName,
                                    style: const TextStyle(
                                      fontSize: 12,
                                      color: AppColors.secondary,
                                    ),
                                  ),
                                ),
                              // 2 cột tách bạch Tiền COD & Tiền cước
                              Container(
                                padding: const EdgeInsets.all(10),
                                decoration: BoxDecoration(
                                  color: AppColors.cloudGray,
                                  borderRadius: BorderRadius.circular(8),
                                ),
                                child: Row(
                                  children: [
                                    Expanded(
                                      child: Column(
                                        crossAxisAlignment: CrossAxisAlignment.start,
                                        children: [
                                          const Text(
                                            'Tiền COD',
                                            style: TextStyle(
                                              fontSize: 11,
                                              color: AppColors.secondary,
                                            ),
                                          ),
                                          const SizedBox(height: 2),
                                          Text(
                                            formatCurrency(item.codAmount),
                                            style: const TextStyle(
                                              fontSize: 13,
                                              fontWeight: FontWeight.bold,
                                              color: AppColors.deepOnyx,
                                            ),
                                          ),
                                        ],
                                      ),
                                    ),
                                    Expanded(
                                      child: Column(
                                        crossAxisAlignment: CrossAxisAlignment.start,
                                        children: [
                                          const Text(
                                            'Tiền cước',
                                            style: TextStyle(
                                              fontSize: 11,
                                              color: AppColors.secondary,
                                            ),
                                          ),
                                          const SizedBox(height: 2),
                                          Text(
                                            formatCurrency(item.shippingAmount),
                                            style: const TextStyle(
                                              fontSize: 13,
                                              fontWeight: FontWeight.bold,
                                              color: AppColors.deepOnyx,
                                            ),
                                          ),
                                        ],
                                      ),
                                    ),
                                    Column(
                                      crossAxisAlignment: CrossAxisAlignment.end,
                                      children: [
                                        const Text(
                                          'Tổng thu',
                                          style: TextStyle(
                                            fontSize: 11,
                                            color: AppColors.secondary,
                                          ),
                                        ),
                                        const SizedBox(height: 2),
                                        Text(
                                          formatCurrency(item.totalAmount),
                                          style: const TextStyle(
                                            fontSize: 13.5,
                                            fontWeight: FontWeight.w900,
                                            color: Color(0xFF15803D),
                                          ),
                                        ),
                                      ],
                                    ),
                                  ],
                                ),
                              ),
                            ],
                          ),
                        ),
                      );
                    },
                  ),
          ),
        ),
        if (holdingOrders.isNotEmpty)
          Container(
            padding: const EdgeInsets.fromLTRB(14, 10, 14, 16),
            decoration: BoxDecoration(
              color: Colors.white,
              boxShadow: [
                BoxShadow(
                  color: Colors.black.withValues(alpha: 0.06),
                  blurRadius: 8,
                  offset: const Offset(0, -2),
                ),
              ],
            ),
            child: SafeArea(
              top: false,
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  TextField(
                    controller: _noteController,
                    decoration: InputDecoration(
                      isDense: true,
                      hintText: 'Ghi chú phiếu nộp tiền cho Staff (tùy chọn)',
                      border: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(10),
                      ),
                    ),
                  ),
                  const SizedBox(height: 10),
                  SizedBox(
                    width: double.infinity,
                    height: 46,
                    child: ElevatedButton.icon(
                      onPressed: (_selectedOrderIds.isEmpty || _isSubmitting)
                          ? null
                          : _submitRemittance,
                      icon: _isSubmitting
                          ? const SizedBox(
                              width: 16,
                              height: 16,
                              child: CircularProgressIndicator(
                                strokeWidth: 2,
                                color: Colors.white,
                              ),
                            )
                          : const Icon(Icons.receipt_long_rounded, size: 18),
                      label: Text(
                        _selectedOrderIds.isEmpty
                            ? 'Chọn đơn để tạo phiếu nộp'
                            : 'Tạo phiếu nộp ${_selectedOrderIds.length} đơn • ${formatCurrency(_selectedTotalAmount)}',
                        style: const TextStyle(
                          fontWeight: FontWeight.bold,
                          fontSize: 13,
                        ),
                      ),
                      style: ElevatedButton.styleFrom(
                        backgroundColor: const Color(0xFF15803D),
                        foregroundColor: Colors.white,
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(10),
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
      ],
    );
  }

  Widget _buildRemittancesTab() {
    if (_remittances.isEmpty) {
      return RefreshIndicator(
        onRefresh: _loadData,
        child: ListView(
          children: const [
            SizedBox(height: 60),
            Center(
              child: Text(
                'Chưa có phiếu nộp tiền nào.',
                style: TextStyle(color: AppColors.secondary),
              ),
            ),
          ],
        ),
      );
    }

    return RefreshIndicator(
      onRefresh: _loadData,
      child: ListView.separated(
        padding: const EdgeInsets.all(14),
        itemCount: _remittances.length,
        separatorBuilder: (_, _) => const SizedBox(height: 10),
        itemBuilder: (_, idx) {
          final rem = _remittances[idx];
          final Color badgeBg;
          final Color badgeFg;
          final String statusLabel;
          switch (rem.status) {
            case 'CONFIRMED':
              badgeBg = const Color(0xFFDCFCE7);
              badgeFg = const Color(0xFF166534);
              statusLabel = 'ĐÃ DUYỆT';
              break;
            case 'REJECTED':
              badgeBg = const Color(0xFFFEE2E2);
              badgeFg = const Color(0xFF991B1B);
              statusLabel = 'TỪ CHỐI';
              break;
            default:
              badgeBg = const Color(0xFFFEF3C7);
              badgeFg = const Color(0xFF92400E);
              statusLabel = 'CHỜ DUYỆT';
              break;
          }

          return InkWell(
            borderRadius: BorderRadius.circular(12),
            onTap: () => _openRemittanceDetail(rem),
            child: Container(
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(
                color: Colors.white,
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: AppColors.surfaceContainerHighest),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Text(
                        rem.code,
                        style: const TextStyle(
                          fontFamily: 'monospace',
                          fontWeight: FontWeight.w800,
                          fontSize: 14,
                          color: AppColors.deepOnyx,
                        ),
                      ),
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                        decoration: BoxDecoration(
                          color: badgeBg,
                          borderRadius: BorderRadius.circular(6),
                        ),
                        child: Text(
                          statusLabel,
                          style: TextStyle(
                            fontSize: 10.5,
                            fontWeight: FontWeight.bold,
                            color: badgeFg,
                          ),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Expanded(
                        child: Text(
                          '${rem.itemsCount} đơn • ${rem.facilityName ?? 'Bưu cục'}',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(fontSize: 12, color: AppColors.secondary),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Text(
                        formatCurrency(rem.actualAmount ?? rem.expectedAmount),
                        style: const TextStyle(
                          fontSize: 14.5,
                          fontWeight: FontWeight.w900,
                          color: Color(0xFF15803D),
                        ),
                      ),
                    ],
                  ),
                  if (rem.codAmount != null || rem.shippingAmount != null) ...[
                    const SizedBox(height: 6),
                    Text(
                      'COD: ${formatCurrency(rem.codAmount ?? 0)} • Cước: ${formatCurrency(rem.shippingAmount ?? 0)}',
                      style: const TextStyle(fontSize: 11.5, color: AppColors.secondary),
                    ),
                  ],
                  if (rem.rejectReason != null && rem.rejectReason!.isNotEmpty) ...[
                    const SizedBox(height: 6),
                    Text(
                      'Lý do từ chối: ${rem.rejectReason}',
                      style: const TextStyle(fontSize: 11.5, color: AppColors.error),
                    ),
                  ],
                  const SizedBox(height: 6),
                  const Row(
                    mainAxisAlignment: MainAxisAlignment.end,
                    children: [
                      Text(
                        'Xem chi tiết đơn trong phiếu',
                        style: TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.w600,
                          color: AppColors.logisticsRed,
                        ),
                      ),
                      SizedBox(width: 2),
                      Icon(Icons.chevron_right, size: 15, color: AppColors.logisticsRed),
                    ],
                  ),
                ],
              ),
            ),
          );
        },
      ),
    );
  }

  Future<void> _openRemittanceDetail(CodRemittanceRecord rem) async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.white,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(18)),
      ),
      builder: (ctx) {
        return DraggableScrollableSheet(
          initialChildSize: 0.72,
          minChildSize: 0.45,
          maxChildSize: 0.92,
          expand: false,
          builder: (_, scrollController) {
            return FutureBuilder<({bool success, String message, CodRemittanceDetail? data})>(
              future: _fetchRemittanceDetailFn(rem.id),
              builder: (_, snapshot) {
                final detail = snapshot.data?.data;
                return Padding(
                  padding: const EdgeInsets.fromLTRB(16, 12, 16, 16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Center(
                        child: Container(
                          width: 40,
                          height: 4,
                          margin: const EdgeInsets.only(bottom: 12),
                          decoration: BoxDecoration(
                            color: AppColors.surfaceContainerHighest,
                            borderRadius: BorderRadius.circular(2),
                          ),
                        ),
                      ),
                      Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          Text(
                            'Chi tiết phiếu ${rem.code}',
                            style: const TextStyle(
                              fontSize: 16,
                              fontWeight: FontWeight.bold,
                              color: AppColors.deepOnyx,
                            ),
                          ),
                          IconButton(
                            onPressed: () => Navigator.of(ctx).pop(),
                            icon: const Icon(Icons.close, size: 20),
                          ),
                        ],
                      ),
                      if (snapshot.connectionState == ConnectionState.waiting)
                        const Expanded(
                          child: Center(
                            child: CircularProgressIndicator(color: AppColors.logisticsRed),
                          ),
                        )
                      else if (snapshot.data?.success != true || detail == null)
                        Expanded(
                          child: Center(
                            child: Text(
                              snapshot.data?.message ?? 'Không thể tải chi tiết phiếu nộp tiền.',
                              style: const TextStyle(color: AppColors.error),
                            ),
                          ),
                        )
                      else ...[
                        Container(
                          padding: const EdgeInsets.all(12),
                          decoration: BoxDecoration(
                            color: AppColors.surfaceContainerLow,
                            borderRadius: BorderRadius.circular(10),
                            border: Border.all(color: AppColors.surfaceContainerHighest),
                          ),
                          child: Row(
                            children: [
                              _WalletMiniMetric(
                                label: 'COD nộp',
                                value: formatCurrency(detail.codAmount),
                              ),
                              const SizedBox(width: 8),
                              _WalletMiniMetric(
                                label: 'Cước nộp',
                                value: formatCurrency(detail.shippingAmount),
                              ),
                              const SizedBox(width: 8),
                              _WalletMiniMetric(
                                label: 'Tổng cần nộp',
                                value: formatCurrency(detail.expectedAmount),
                              ),
                            ],
                          ),
                        ),
                        const SizedBox(height: 12),
                        Text(
                          'Danh sách đơn trong phiếu (${detail.orders.length} đơn)',
                          style: const TextStyle(
                            fontSize: 12.5,
                            fontWeight: FontWeight.bold,
                            color: AppColors.deepOnyx,
                          ),
                        ),
                        const SizedBox(height: 8),
                        Expanded(
                          child: ListView.separated(
                            controller: scrollController,
                            itemCount: detail.orders.length,
                            separatorBuilder: (_, _) => const SizedBox(height: 8),
                            itemBuilder: (_, idx) {
                              final ord = detail.orders[idx];
                              return Container(
                                padding: const EdgeInsets.all(12),
                                decoration: BoxDecoration(
                                  color: Colors.white,
                                  borderRadius: BorderRadius.circular(10),
                                  border: Border.all(color: AppColors.surfaceContainerHighest),
                                ),
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Row(
                                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                      children: [
                                        Text(
                                          ord.orderCode,
                                          style: const TextStyle(
                                            fontFamily: 'monospace',
                                            fontWeight: FontWeight.bold,
                                            fontSize: 13,
                                          ),
                                        ),
                                        Text(
                                          formatCurrency(ord.amount),
                                          style: const TextStyle(
                                            fontWeight: FontWeight.w800,
                                            color: Color(0xFF15803D),
                                            fontSize: 13.5,
                                          ),
                                        ),
                                      ],
                                    ),
                                    const SizedBox(height: 4),
                                    Text(
                                      '${ord.receiverName}${ord.receiverPhone.isNotEmpty ? ' • ${ord.receiverPhone}' : ''}',
                                      style: const TextStyle(
                                        fontSize: 12,
                                        color: AppColors.secondary,
                                      ),
                                    ),
                                    const SizedBox(height: 6),
                                    Wrap(
                                      spacing: 8,
                                      runSpacing: 4,
                                      children: [
                                        if (ord.includesCod)
                                          Text(
                                            'Tiền COD: ${formatCurrency(ord.codAmount)}',
                                            style: const TextStyle(
                                              fontSize: 11.5,
                                              fontWeight: FontWeight.w600,
                                              color: AppColors.deepOnyx,
                                            ),
                                          ),
                                        if (ord.includesShipping)
                                          Text(
                                            'Tiền cước: ${formatCurrency(ord.shippingAmount)}',
                                            style: const TextStyle(
                                              fontSize: 11.5,
                                              fontWeight: FontWeight.w600,
                                              color: Color(0xFF1D4ED8),
                                            ),
                                          ),
                                      ],
                                    ),
                                    if ((ord.codCollectionNote ?? '').isNotEmpty)
                                      Padding(
                                        padding: const EdgeInsets.only(top: 4),
                                        child: Text(
                                          'COD: ${ord.codCollectionNote}',
                                          style: const TextStyle(
                                            fontSize: 11,
                                            color: AppColors.secondary,
                                            fontStyle: FontStyle.italic,
                                          ),
                                        ),
                                      ),
                                    if ((ord.shippingCollectionNote ?? '').isNotEmpty)
                                      Padding(
                                        padding: const EdgeInsets.only(top: 2),
                                        child: Text(
                                          'Cước: ${ord.shippingCollectionNote}',
                                          style: const TextStyle(
                                            fontSize: 11,
                                            color: AppColors.secondary,
                                            fontStyle: FontStyle.italic,
                                          ),
                                        ),
                                      ),
                                  ],
                                ),
                              );
                            },
                          ),
                        ),
                      ],
                    ],
                  ),
                );
              },
            );
          },
        );
      },
    );
  }
}

class _WalletMiniMetric extends StatelessWidget {
  final String label;
  final String value;

  const _WalletMiniMetric({required this.label, required this.value});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 8),
      decoration: BoxDecoration(
        color: Colors.white10,
        borderRadius: BorderRadius.circular(8),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            label,
            style: const TextStyle(color: Colors.white70, fontSize: 10.5),
            overflow: TextOverflow.ellipsis,
          ),
          const SizedBox(height: 3),
          Text(
            value,
            style: const TextStyle(
              color: Colors.white,
              fontSize: 12.5,
              fontWeight: FontWeight.bold,
            ),
            overflow: TextOverflow.ellipsis,
          ),
        ],
      ),
    );
  }
}
