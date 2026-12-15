import 'package:flutter/material.dart';
import '../../../../core/theme/app_colors.dart';
import '../../../../core/theme/app_typography.dart';
import '../../../../core/theme/app_styles.dart';
import 'form_section_header.dart';

/// Dark card showing the computed shipping price breakdown
class PriceSummaryCard extends StatefulWidget {
  final double basePrice;
  final double serviceFee;
  final double fuelTax;
  final double totalCost;
  final double codAmount;
  final String Function(double) formatCurrency;

  const PriceSummaryCard({
    super.key,
    required this.basePrice,
    required this.serviceFee,
    required this.fuelTax,
    required this.totalCost,
    this.codAmount = 0,
    required this.formatCurrency,
  });

  @override
  State<PriceSummaryCard> createState() => _PriceSummaryCardState();
}

class _PriceSummaryCardState extends State<PriceSummaryCard> {
  String? _activeHint;

  void _toggleHint(String key) {
    setState(() {
      _activeHint = _activeHint == key ? null : key;
    });
  }

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(16.0),
      decoration: BoxDecoration(
        color: AppColors.deepOnyx,
        borderRadius: AppStyles.roundedXl,
        boxShadow: AppStyles.ambientShadow,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Icon(Icons.receipt_long, color: AppColors.logisticsRed, size: 18.0),
              const SizedBox(width: 8.0),
              Expanded(
                child: Text(
                  'Chi tiết cước tạm tính',
                  style: AppTypography.headlineMd.copyWith(color: AppColors.pureWhite, fontSize: 15.0),
                ),
              ),
            ],
          ),
          const SizedBox(height: 10.0),
          const Divider(color: Colors.white24, height: 1.0),
          const SizedBox(height: 10.0),
          SummaryRow(label: 'Cước cơ bản', value: widget.formatCurrency(widget.basePrice)),
          const SizedBox(height: 6.0),
          _buildRowWithHelp(
            label: 'Cước khoảng cách & phụ phí',
            value: widget.formatCurrency(widget.serviceFee),
            hintKey: 'distance',
            hintText: 'Gồm cước vượt quãng đường miễn phí (Hỏa tốc / Lạnh) và phụ thu hàng dễ vỡ (+15.000 đ nếu chọn).',
          ),
          const SizedBox(height: 6.0),
          _buildRowWithHelp(
            label: 'Cước cân nặng & bảo hiểm',
            value: widget.formatCurrency(widget.fuelTax),
            hintKey: 'weight_insurance',
            hintText: 'Gồm cước phần cân nặng vượt mức miễn phí và phí bảo hiểm COD (0,5% × Tiền thu hộ COD, tối đa 50.000 đ).',
          ),
          const SizedBox(height: 10.0),
          const Divider(color: Colors.white24, height: 1.0),
          const SizedBox(height: 10.0),
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Expanded(
                child: Text(
                  'Tổng cước tạm tính',
                  style: AppTypography.headlineMd.copyWith(
                    color: AppColors.pureWhite,
                    fontWeight: FontWeight.bold,
                    fontSize: 14.5,
                  ),
                ),
              ),
              const SizedBox(width: 8.0),
              Text(
                widget.formatCurrency(widget.totalCost),
                style: AppTypography.headlineMd.copyWith(
                  color: AppColors.logisticsRed,
                  fontWeight: FontWeight.w900,
                  fontSize: 16.5,
                ),
              ),
            ],
          ),
          if (widget.codAmount > 0) ...[
            const SizedBox(height: 10.0),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 10.0, vertical: 8.0),
              decoration: BoxDecoration(
                color: const Color(0xFFF59E0B).withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(8.0),
                border: Border.all(color: const Color(0xFFF59E0B).withValues(alpha: 0.35)),
              ),
              child: Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text(
                          'Tiền thu hộ COD',
                          style: TextStyle(
                            color: Color(0xFFFCD34D),
                            fontSize: 12.0,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                        Text(
                          'Không tính vào cước (thu người nhận, hoàn trả người gửi)',
                          style: TextStyle(
                            color: Colors.white.withValues(alpha: 0.7),
                            fontSize: 10.0,
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(width: 8.0),
                  Text(
                    widget.formatCurrency(widget.codAmount),
                    style: const TextStyle(
                      color: Color(0xFFFBBF24),
                      fontSize: 14.0,
                      fontWeight: FontWeight.w800,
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

  Widget _buildRowWithHelp({
    required String label,
    required String value,
    required String hintKey,
    required String hintText,
  }) {
    final isOpen = _activeHint == hintKey;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Expanded(
              child: InkWell(
                onTap: () => _toggleHint(hintKey),
                borderRadius: BorderRadius.circular(4.0),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Flexible(
                      child: Text(
                        label,
                        style: const TextStyle(color: Colors.white70, fontSize: 12.5),
                      ),
                    ),
                    const SizedBox(width: 5.0),
                    Icon(
                      Icons.help_outline_rounded,
                      size: 14.0,
                      color: isOpen ? const Color(0xFFFBBF24) : Colors.white54,
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(width: 8.0),
            Text(
              value,
              style: const TextStyle(color: Colors.white, fontSize: 13.0, fontWeight: FontWeight.w600),
            ),
          ],
        ),
        if (isOpen)
          Container(
            margin: const EdgeInsets.only(top: 6.0),
            padding: const EdgeInsets.symmetric(horizontal: 10.0, vertical: 7.0),
            decoration: BoxDecoration(
              color: Colors.white.withValues(alpha: 0.08),
              borderRadius: BorderRadius.circular(6.0),
              border: Border.all(color: Colors.white12),
            ),
            child: Text(
              hintText,
              style: const TextStyle(color: Colors.white70, fontSize: 11.0, height: 1.35),
            ),
          ),
      ],
    );
  }
}
