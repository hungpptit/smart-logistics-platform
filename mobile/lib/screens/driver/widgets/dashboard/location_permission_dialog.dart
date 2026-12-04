import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:geolocator/geolocator.dart';
import '../../../../core/theme/app_colors.dart';

class LocationPermissionDialog extends StatelessWidget {
  final bool permanent;
  final VoidCallback onRetryInit;
  final VoidCallback? onExitApp;

  const LocationPermissionDialog({
    super.key,
    required this.permanent,
    required this.onRetryInit,
    this.onExitApp,
  });

  static Future<void> show(
    BuildContext context, {
    required bool permanent,
    required VoidCallback onRetryInit,
    VoidCallback? onExitApp,
  }) {
    return showDialog(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => LocationPermissionDialog(
        permanent: permanent,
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
            Icon(Icons.security, color: AppColors.logisticsRed),
            SizedBox(width: 8),
            Expanded(child: Text('Bắt buộc cấp quyền GPS')),
          ],
        ),
        content: Text(
          permanent
              ? 'Bạn đã từ chối vĩnh viễn quyền định vị GPS. Ứng dụng tài xế bắt buộc phải có quyền truy cập vị trí để hoạt động. Vui lòng mở Cài đặt cấp quyền hoặc thoát ứng dụng.'
              : 'Ứng dụng tài xế bắt buộc cần quyền truy cập vị trí GPS để xác nhận khoảng cách điểm dừng và dẫn đường. Nếu không cấp quyền, ứng dụng sẽ thoát.',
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
              if (permanent) {
                await Geolocator.openAppSettings();
                Future.delayed(const Duration(milliseconds: 600), onRetryInit);
              } else {
                onRetryInit();
              }
            },
            style: ElevatedButton.styleFrom(
              backgroundColor: AppColors.deepOnyx,
              foregroundColor: AppColors.pureWhite,
            ),
            child: Text(permanent ? 'Mở Cài đặt' : 'Cấp quyền ngay'),
          ),
        ],
      ),
    );
  }
}
