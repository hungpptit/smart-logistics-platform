import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:geolocator/geolocator.dart';
import '../../../../core/theme/app_colors.dart';

class LocationServiceDialog extends StatelessWidget {
  final VoidCallback onRetryInit;
  final VoidCallback? onExitApp;

  const LocationServiceDialog({
    super.key,
    required this.onRetryInit,
    this.onExitApp,
  });

  static Future<void> show(
    BuildContext context, {
    required VoidCallback onRetryInit,
    VoidCallback? onExitApp,
  }) {
    return showDialog(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => LocationServiceDialog(
        onRetryInit: onRetryInit,
        onExitApp: onExitApp,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return PopScope(
      canPop: false,
      child: AlertDialog(
        title: const Row(
          children: [
            Icon(Icons.location_off, color: AppColors.logisticsRed),
            SizedBox(width: 8),
            Expanded(child: Text('Bắt buộc bật định vị GPS')),
          ],
        ),
        content: const Text(
          'Ứng dụng tài xế bắt buộc phải bật dịch vụ định vị GPS để xác nhận khoảng cách tại điểm lấy/giao hàng và dẫn đường chính xác. Nếu không bật GPS, ứng dụng sẽ thoát.',
        ),
        actions: [
          TextButton(
            onPressed: () {
              Navigator.of(context).pop();
              if (onExitApp != null) {
                onExitApp!();
              } else {
                SystemNavigator.pop();
              }
            },
            child: const Text(
              'Thoát ứng dụng',
              style: TextStyle(color: AppColors.logisticsRed, fontWeight: FontWeight.bold),
            ),
          ),
          ElevatedButton(
            onPressed: () async {
              Navigator.of(context).pop();
              await Geolocator.openLocationSettings();
              Future.delayed(const Duration(milliseconds: 600), onRetryInit);
            },
            style: ElevatedButton.styleFrom(
              backgroundColor: AppColors.deepOnyx,
              foregroundColor: AppColors.pureWhite,
            ),
            child: const Text('Bật GPS ngay'),
          ),
        ],
      ),
    );
  }
}
