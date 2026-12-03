import 'dart:io';
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import '../../../../core/theme/app_colors.dart';
import '../../../../services/driver_service.dart';

class LocationMismatchProofDialog extends StatefulWidget {
  final String orderCode;
  final String address;
  final bool isPickupStop;
  final String formattedDistance;

  const LocationMismatchProofDialog({
    super.key,
    required this.orderCode,
    required this.address,
    required this.isPickupStop,
    required this.formattedDistance,
  });

  static Future<Map<String, String>?> show(
    BuildContext context, {
    required String orderCode,
    required String address,
    required bool isPickupStop,
    required String formattedDistance,
  }) {
    return showDialog<Map<String, String>>(
      context: context,
      barrierDismissible: false,
      builder: (ctx) => LocationMismatchProofDialog(
        orderCode: orderCode,
        address: address,
        isPickupStop: isPickupStop,
        formattedDistance: formattedDistance,
      ),
    );
  }

  @override
  State<LocationMismatchProofDialog> createState() =>
      _LocationMismatchProofDialogState();
}

class _LocationMismatchProofDialogState
    extends State<LocationMismatchProofDialog> {
  String? _capturedFilePath;
  bool _isUploading = false;
  String? _errorText;

  Future<void> _capturePhoto() async {
    setState(() => _errorText = null);
    try {
      final picker = ImagePicker();
      final XFile? image = await picker.pickImage(
        source: ImageSource.camera,
        maxWidth: 1280,
        maxHeight: 1280,
        imageQuality: 80,
      );
      if (!mounted) return;
      if (image != null) {
        setState(() {
          _capturedFilePath = image.path;
        });
      }
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _errorText = 'Không thể mở máy ảnh: $e';
      });
    }
  }

  Future<void> _submitProof() async {
    final path = _capturedFilePath;
    if (path == null || path.isEmpty || _isUploading) return;

    setState(() {
      _isUploading = true;
      _errorText = null;
    });

    final res = await DriverService.uploadProofPhoto(widget.orderCode, path);
    if (!mounted) return;

    if (res.success && res.fileUrl != null) {
      Navigator.pop(context, {
        'fileUrl': res.fileUrl!,
        if (res.publicId != null && res.publicId!.isNotEmpty) 'publicId': res.publicId!,
        'localPath': path,
      });
      return;
    }

    setState(() {
      _isUploading = false;
      _errorText = res.errorMessage ?? 'Không thể tải ảnh chứng minh lên hệ thống.';
    });
  }

  @override
  Widget build(BuildContext context) {
    final actionText = widget.isPickupStop ? 'lấy hàng' : 'giao hàng';

    return Dialog(
      backgroundColor: AppColors.pureWhite,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
      insetPadding: const EdgeInsets.symmetric(horizontal: 18, vertical: 24),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 420),
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Container(
                    padding: const EdgeInsets.all(10),
                    decoration: BoxDecoration(
                      color: const Color(0xFFFEF3C7),
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: const Icon(
                      Icons.wrong_location_outlined,
                      color: Color(0xFFD97706),
                      size: 26,
                    ),
                  ),
                  const SizedBox(width: 12),
                  const Expanded(
                    child: Text(
                      'Phát hiện vị trí chưa khớp điểm dừng',
                      style: TextStyle(
                        fontSize: 16,
                        fontWeight: FontWeight.w800,
                        color: AppColors.deepOnyx,
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 14),
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: const Color(0xFFFFFBEB),
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(color: const Color(0xFFFDE68A)),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'Vị trí hiện tại của bạn đang cách điểm $actionText khoảng ${widget.formattedDistance} (vượt ngưỡng cho phép 100 m).',
                      style: const TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.w600,
                        color: Color(0xFF92400E),
                        height: 1.4,
                      ),
                    ),
                    const SizedBox(height: 6),
                    Text(
                      'Đơn ${widget.orderCode} • ${widget.address}',
                      style: const TextStyle(
                        fontSize: 12,
                        color: Color(0xFF78350F),
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 12),
              const Text(
                'Để tiếp tục xác nhận, vui lòng chụp ảnh thực tế tại hiện trường (biển số nhà, kiện hàng hoặc người nhận/gửi) làm bằng chứng.',
                style: TextStyle(
                  fontSize: 13,
                  color: AppColors.secondary,
                  height: 1.4,
                ),
              ),
              const SizedBox(height: 14),
              if (_capturedFilePath != null) ...[
                ClipRRect(
                  borderRadius: BorderRadius.circular(10),
                  child: Image.file(
                    File(_capturedFilePath!),
                    width: double.infinity,
                    height: 170,
                    fit: BoxFit.cover,
                  ),
                ),
                const SizedBox(height: 10),
              ],
              SizedBox(
                width: double.infinity,
                child: OutlinedButton.icon(
                  onPressed: _isUploading ? null : _capturePhoto,
                  icon: Icon(
                    _capturedFilePath == null ? Icons.camera_alt : Icons.refresh,
                    size: 18,
                  ),
                  label: Text(
                    _capturedFilePath == null
                        ? 'Chụp ảnh chứng minh'
                        : 'Chụp lại ảnh khác',
                    style: const TextStyle(fontWeight: FontWeight.bold),
                  ),
                  style: OutlinedButton.styleFrom(
                    foregroundColor: AppColors.deepOnyx,
                    side: const BorderSide(color: AppColors.deepOnyx, width: 1.2),
                    padding: const EdgeInsets.symmetric(vertical: 12),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(10),
                    ),
                  ),
                ),
              ),
              if (_errorText != null) ...[
                const SizedBox(height: 10),
                Text(
                  _errorText!,
                  style: const TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w600,
                    color: AppColors.error,
                  ),
                ),
              ],
              const SizedBox(height: 16),
              Row(
                children: [
                  Expanded(
                    child: OutlinedButton(
                      onPressed: _isUploading ? null : () => Navigator.pop(context, null),
                      style: OutlinedButton.styleFrom(
                        padding: const EdgeInsets.symmetric(vertical: 12),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(10),
                        ),
                      ),
                      child: const Text(
                        'Hủy',
                        style: TextStyle(fontWeight: FontWeight.bold),
                      ),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    flex: 2,
                    child: ElevatedButton.icon(
                      onPressed: (_capturedFilePath == null || _isUploading)
                          ? null
                          : _submitProof,
                      icon: _isUploading
                          ? const SizedBox(
                              width: 16,
                              height: 16,
                              child: CircularProgressIndicator(
                                strokeWidth: 2,
                                color: Colors.white,
                              ),
                            )
                          : const Icon(Icons.cloud_upload_outlined, size: 18),
                      label: Text(
                        _isUploading ? 'Đang tải ảnh...' : 'Xác nhận & Gửi ảnh',
                        style: const TextStyle(fontWeight: FontWeight.bold),
                      ),
                      style: ElevatedButton.styleFrom(
                        backgroundColor: AppColors.logisticsRed,
                        foregroundColor: AppColors.pureWhite,
                        disabledBackgroundColor: Colors.grey.shade300,
                        padding: const EdgeInsets.symmetric(vertical: 12),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(10),
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}
