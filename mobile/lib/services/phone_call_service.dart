import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';
import '../core/theme/app_colors.dart';

typedef PhoneCanLaunchChecker = Future<bool> Function(Uri uri);
typedef PhoneUrlLauncher = Future<bool> Function(
  Uri uri, {
  LaunchMode mode,
});

class PhoneCallService {
  static final RegExp _plus84Pattern = RegExp(r'^\+84(\d{9})$');
  static final RegExp _localVnMobilePattern = RegExp(r'^0[35789]\d{8}$');

  /// Normalizes a Vietnam phone number (`0xxxxxxxxx` or `+84xxxxxxxxx`, with
  /// optional spaces/dashes/dots/parentheses) to local 10-digit `0xxxxxxxxx`.
  /// Returns `null` for empty, placeholder (`N/A`, `0000000000`), or invalid inputs.
  static String? normalizeVietnamPhone(String? raw) {
    if (raw == null) return null;
    final String trimmed = raw.trim();
    if (trimmed.isEmpty || trimmed.toUpperCase() == 'N/A') return null;

    final String cleaned = trimmed.replaceAll(RegExp(r'[\s\-().]'), '');
    String? candidate;

    final Match? plus84Match = _plus84Pattern.firstMatch(cleaned);
    if (plus84Match != null) {
      candidate = '0${plus84Match.group(1)}';
    } else if (cleaned.startsWith('0') && cleaned.length == 10) {
      candidate = cleaned;
    }

    if (candidate == null || !_localVnMobilePattern.hasMatch(candidate)) {
      return null;
    }
    return candidate;
  }

  /// Formats a normalized 10-digit Vietnam phone number as `0901 234 567`.
  static String formatVietnamPhone(String phone) {
    final String? normalized = normalizeVietnamPhone(phone);
    final String digits = normalized ?? phone.trim();
    if (digits.length == 10) {
      return '${digits.substring(0, 4)} ${digits.substring(4, 7)} ${digits.substring(7)}';
    }
    return digits;
  }

  /// Builds a `tel:` URI for the system dialer (pre-filled, no CALL_PHONE needed).
  static Uri buildDialUri(String normalizedPhone) {
    return Uri(scheme: 'tel', path: normalizedPhone);
  }

  /// Launches the platform dialer via `url_launcher`.
  static Future<bool> launchDialer(
    String rawPhone, {
    PhoneCanLaunchChecker? customCanLaunch,
    PhoneUrlLauncher? customLauncher,
  }) async {
    final String? normalized = normalizeVietnamPhone(rawPhone);
    if (normalized == null) return false;

    final Uri uri = buildDialUri(normalized);
    final PhoneCanLaunchChecker canLaunchFn = customCanLaunch ?? canLaunchUrl;
    final PhoneUrlLauncher launcherFn = customLauncher ??
        (Uri target, {LaunchMode mode = LaunchMode.externalApplication}) =>
            launchUrl(target, mode: mode);

    try {
      final bool supported = await canLaunchFn(uri);
      if (!supported) return false;
      return await launcherFn(uri, mode: LaunchMode.externalApplication);
    } catch (_) {
      return false;
    }
  }

  /// Shows a compact confirmation dialog before opening the system dialer.
  static Future<void> confirmAndDial(
    BuildContext context, {
    required String contactName,
    required String phone,
    PhoneCanLaunchChecker? customCanLaunch,
    PhoneUrlLauncher? customLauncher,
  }) async {
    final String? normalized = normalizeVietnamPhone(phone);
    if (normalized == null) {
      if (context.mounted) {
        ScaffoldMessenger.of(context)
          ..hideCurrentSnackBar()
          ..showSnackBar(
            const SnackBar(
              content: Text('Chưa có số điện thoại'),
              behavior: SnackBarBehavior.floating,
              duration: Duration(seconds: 2),
            ),
          );
      }
      return;
    }

    final String displayPhone = formatVietnamPhone(normalized);
    final String displayName =
        contactName.trim().isNotEmpty ? contactName.trim() : 'Khách hàng';

    final bool? confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
        title: const Text(
          'Xác nhận gọi điện',
          style: TextStyle(fontSize: 16, fontWeight: FontWeight.bold),
        ),
        content: Text(
          'Gọi cho $displayName — $displayPhone?',
          style: const TextStyle(fontSize: 14),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: const Text('Hủy'),
          ),
          ElevatedButton.icon(
            onPressed: () => Navigator.of(dialogContext).pop(true),
            icon: const Icon(Icons.call_rounded, size: 16),
            label: const Text('Gọi ngay'),
            style: ElevatedButton.styleFrom(
              backgroundColor: AppColors.emeraldSuccess,
              foregroundColor: AppColors.pureWhite,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(8),
              ),
            ),
          ),
        ],
      ),
    );

    if (confirmed != true || !context.mounted) return;

    final bool launched = await launchDialer(
      normalized,
      customCanLaunch: customCanLaunch,
      customLauncher: customLauncher,
    );

    if (!launched && context.mounted) {
      ScaffoldMessenger.of(context)
        ..hideCurrentSnackBar()
        ..showSnackBar(
          const SnackBar(
            content: Text('Không mở được trình gọi điện trên máy này'),
            behavior: SnackBarBehavior.floating,
            duration: Duration(seconds: 2),
          ),
        );
    }
  }
}
