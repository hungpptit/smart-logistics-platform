/// Tracked feature flags for Mobile App (configurable via --dart-define).
class AppFeatureFlags {
  /// Feature flag đồng bộ Phase B2 Driver thu tiền (bật/tắt qua --dart-define=ENABLE_DRIVER_CASH_COLLECTION).
  static const bool enableMobileDriverCashCollection = bool.fromEnvironment(
    'ENABLE_DRIVER_CASH_COLLECTION',
    defaultValue: true,
  );
}
