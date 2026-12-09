/// Example runtime configuration for Mobile App (tracked in Git).
///
/// Copy this file to `lib/core/config/app_config.dart` (gitignored) and replace
/// the placeholder values for your environment.
class AppConfig {
  /// Base REST API URL (includes backend prefix `/api/v1`).
  ///
  /// - Android Emulator: `http://10.0.2.2:5000/api/v1`
  /// - Điện thoại thật (cùng Wi-Fi/LAN): `http://<IP LAN máy tính>:5000/api/v1`
  /// - iOS Simulator: `http://localhost:5000/api/v1`
  /// - Staging / Production: `https://<your-api-domain>/api/v1`
  ///
  /// Lưu ý: `ApiConstants.socketServerUrl` tự suy ra bằng cách bỏ `/api/v1`.
  static const String baseUrl = 'http://<YOUR_BACKEND_HOST>:5000/api/v1';

  /// Raster map tile URL template for `flutter_map` (`TileLayer.urlTemplate`).
  ///
  /// Có thể dùng CartoDB Positron public (`https://basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png`)
  /// hoặc URL tile server riêng (kèm API key nếu nhà cung cấp yêu cầu).
  static const String mapTileUrl =
      'https://basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png';
}
