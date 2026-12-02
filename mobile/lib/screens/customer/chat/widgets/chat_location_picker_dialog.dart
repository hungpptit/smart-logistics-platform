import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:latlong2/latlong.dart';
import '../../../../core/config/app_config.dart';
import '../../../../core/theme/app_colors.dart';

class ChatLocationPickerDialog extends StatefulWidget {
  final double initialLat;
  final double initialLng;
  final String? deliveryAddress;

  const ChatLocationPickerDialog({
    super.key,
    required this.initialLat,
    required this.initialLng,
    this.deliveryAddress,
  });

  static Future<({double lat, double lng})?> show(
    BuildContext context, {
    required double initialLat,
    required double initialLng,
    String? deliveryAddress,
  }) {
    return showDialog<({double lat, double lng})>(
      context: context,
      builder: (_) => ChatLocationPickerDialog(
        initialLat: initialLat,
        initialLng: initialLng,
        deliveryAddress: deliveryAddress,
      ),
    );
  }

  @override
  State<ChatLocationPickerDialog> createState() => _ChatLocationPickerDialogState();
}

class _ChatLocationPickerDialogState extends State<ChatLocationPickerDialog> {
  late double _lat;
  late double _lng;
  final MapController _mapController = MapController();

  @override
  void initState() {
    super.initState();
    _lat = widget.initialLat;
    _lng = widget.initialLng;
  }

  @override
  Widget build(BuildContext context) {
    return Dialog(
      insetPadding: const EdgeInsets.symmetric(horizontal: 16.0, vertical: 24.0),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16.0)),
      clipBehavior: Clip.antiAlias,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 16.0, vertical: 12.0),
            color: const Color(0xFFF9FAFB),
            child: Row(
              children: [
                const Icon(Icons.location_on_rounded, color: AppColors.emeraldSuccess, size: 22.0),
                const SizedBox(width: 8.0),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text(
                        'Căn chỉnh vị trí giao hàng',
                        style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.bold, color: AppColors.deepOnyx),
                      ),
                      if (widget.deliveryAddress != null && widget.deliveryAddress!.isNotEmpty)
                        Text(
                          widget.deliveryAddress!,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(fontSize: 11.5, color: AppColors.secondary),
                        ),
                    ],
                  ),
                ),
                IconButton(
                  icon: const Icon(Icons.close, size: 20.0),
                  onPressed: () => Navigator.pop(context),
                ),
              ],
            ),
          ),
          const Divider(height: 1.0),
          Padding(
            padding: const EdgeInsets.all(12.0),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text(
                  'Chạm vào bản đồ để ghim chính xác vị trí người nhận:',
                  style: TextStyle(fontSize: 12.0, color: AppColors.secondary),
                ),
                const SizedBox(height: 8.0),
                SizedBox(
                  height: 300.0,
                  width: double.infinity,
                  child: ClipRRect(
                    borderRadius: BorderRadius.circular(12.0),
                    child: FlutterMap(
                      mapController: _mapController,
                      options: MapOptions(
                        initialCenter: LatLng(_lat, _lng),
                        initialZoom: 15.0,
                        onTap: (_, point) {
                          setState(() {
                            _lat = point.latitude;
                            _lng = point.longitude;
                          });
                        },
                      ),
                      children: [
                        TileLayer(
                          urlTemplate: AppConfig.mapTileUrl,
                          userAgentPackageName: 'com.velocity.slp.velocity_mobile',
                          maxZoom: 20.0,
                          maxNativeZoom: 18,
                        ),
                        MarkerLayer(
                          markers: [
                            Marker(
                              point: LatLng(_lat, _lng),
                              width: 42.0,
                              height: 42.0,
                              child: const Icon(
                                Icons.location_on,
                                color: AppColors.logisticsRed,
                                size: 40.0,
                              ),
                            ),
                          ],
                        ),
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: 8.0),
                Text(
                  'Tọa độ đã chọn: ${_lat.toStringAsFixed(5)}, ${_lng.toStringAsFixed(5)}',
                  style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600, color: AppColors.deepOnyx),
                ),
              ],
            ),
          ),
          const Divider(height: 1.0),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16.0, vertical: 10.0),
            child: Row(
              mainAxisAlignment: MainAxisAlignment.end,
              children: [
                TextButton(
                  onPressed: () => Navigator.pop(context),
                  child: const Text('Đóng'),
                ),
                const SizedBox(width: 8.0),
                ElevatedButton.icon(
                  style: ElevatedButton.styleFrom(
                    backgroundColor: AppColors.emeraldSuccess,
                    foregroundColor: Colors.white,
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8.0)),
                  ),
                  onPressed: () => Navigator.pop(context, (lat: _lat, lng: _lng)),
                  icon: const Icon(Icons.check, size: 16.0),
                  label: const Text('Xác nhận vị trí này', style: TextStyle(fontWeight: FontWeight.bold)),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
