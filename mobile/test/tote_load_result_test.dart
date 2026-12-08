import 'package:flutter_test/flutter_test.dart';
import 'package:velocity_mobile/services/driver_service.dart';

void main() {
  group('ToteLoadResult parsing', () {
    test('extracts success fields, loadMetrics, warnings, and loadingOrder', () {
      const result = ToteLoadResult(
        success: true,
        statusCode: 200,
        message: 'Đã bốc sọt [DL-001] lên xe (79% tải trọng).',
        data: {
          'toteCode': 'HCM-TD-ZONE-W-PROVINCE-DISPATCH-DL-001',
          'shortCode': 'DL-001',
          'storageType': 'FROZEN',
          'storageTypeLabel': 'Đông lạnh',
          'routeId': 'route-1',
          'routeCode': 'RT-LH-0001',
          'loadMetrics': {
            'weightRatio': 0.79,
            'totalLoadedWeightKg': 79,
            'vehicleMaxWeightKg': 100,
            'minLoadRatio': 0.8,
          },
          'warnings': ['Xe chưa đủ 80% tải trọng – còn thiếu ~1 kg.'],
          'suggestedLoadingOrder': [
            {
              'loadSequence': 1,
              'toteCode': 'HCM-TD-ZONE-W-PROVINCE-DISPATCH-DL-001',
              'shortCode': 'DL-001',
              'positionHint': 'Xếp khu vực giữa / khoang lạnh',
            }
          ],
        },
      );

      expect(result.success, isTrue);
      expect(result.shortCode, 'DL-001');
      expect(result.storageType, 'FROZEN');
      expect(result.storageTypeLabel, 'Đông lạnh');
      expect(result.loadMetrics?['weightRatio'], 0.79);
      expect(result.warnings.length, 1);
      expect(result.suggestedLoadingOrder.first['positionHint'], 'Xếp khu vực giữa / khoang lạnh');
    });

    test('preserves server errorCode and Vietnamese message on blocked load', () {
      const err = ToteLoadResult(
        success: false,
        statusCode: 400,
        errorCode: 'REFRIGERATION_REQUIRED',
        message: 'Không thể nạp sọt Đông lạnh [DL-001] lên xe không có thùng lạnh.',
      );

      expect(err.success, isFalse);
      expect(err.errorCode, 'REFRIGERATION_REQUIRED');
      expect(err.message, contains('không có thùng lạnh'));
      expect(err.isNetworkOrTimeout, isFalse);
    });
  });
}
