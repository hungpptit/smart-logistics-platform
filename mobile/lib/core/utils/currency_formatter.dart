import 'package:flutter/services.dart';

/// Helper utility to format currency consistently across Mobile App (VNĐ)
String formatCurrency(num? amount) {
  if (amount == null) return '0 đ';
  return '${formatThousands(amount)} đ';
}

/// Formats an integer amount with dot thousand separators (e.g. 1000000 -> "1.000.000").
String formatThousands(num? amount) {
  if (amount == null) return '0';
  final int value = amount.round();
  final String str = value.toString();
  final RegExp reg = RegExp(r'(\d{1,3})(?=(\d{3})+(?!\d))');
  return str.replaceAllMapped(reg, (Match m) => '${m[1]}.');
}

/// Parses a formatted currency input (e.g. "1.000.000") back to a pure double (1000000.0).
double parseCurrencyInput(String text) {
  final digits = text.replaceAll(RegExp(r'[^0-9]'), '');
  if (digits.isEmpty) return 0.0;
  return double.tryParse(digits) ?? 0.0;
}

/// Live TextInputFormatter that inserts dot thousand separators while typing digits.
class ThousandsSeparatorInputFormatter extends TextInputFormatter {
  @override
  TextEditingValue formatEditUpdate(
    TextEditingValue oldValue,
    TextEditingValue newValue,
  ) {
    final digits = newValue.text.replaceAll(RegExp(r'[^0-9]'), '');
    if (digits.isEmpty) {
      return const TextEditingValue(
        text: '',
        selection: TextSelection.collapsed(offset: 0),
      );
    }

    // Strip leading zeros unless value is just "0"
    final normalized = digits.replaceFirst(RegExp(r'^0+(?=\d)'), '');
    final formatted = formatThousands(int.tryParse(normalized) ?? 0);

    // Preserve logical digit position of cursor
    final int rawCursor = newValue.selection.end.clamp(0, newValue.text.length);
    final int digitsBeforeCursor = newValue.text
        .substring(0, rawCursor)
        .replaceAll(RegExp(r'[^0-9]'), '')
        .length;

    int targetOffset = formatted.length;
    if (digitsBeforeCursor <= 0) {
      targetOffset = 0;
    } else {
      int seenDigits = 0;
      for (int i = 0; i < formatted.length; i++) {
        if (formatted.codeUnitAt(i) >= 48 && formatted.codeUnitAt(i) <= 57) {
          seenDigits++;
        }
        if (seenDigits >= digitsBeforeCursor) {
          targetOffset = i + 1;
          break;
        }
      }
    }

    return TextEditingValue(
      text: formatted,
      selection: TextSelection.collapsed(offset: targetOffset),
    );
  }
}
