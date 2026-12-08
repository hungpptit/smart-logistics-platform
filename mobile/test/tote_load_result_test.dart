import 'package:flutter_test/flutter_test.dart';
import 'package:velocity_mobile/services/driver_service.dart';

void main() {
  group('ToteLoadResult parsing', () {
    test('extracts success fields, shortCode fallback, loadMetrics, warnings, and loadingOrder', () {
      const result = ToteLoadResult(
        success: true,
        statusCode: 200,
        message: 'Đã bốc sọt DL-001 lên xe (79% tải).',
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
          'warnings': ['Xe mới đạt 79% tải (cần tối thiểu 80%). Nên gom thêm khoảng 1 kg hàng hoặc đổi xe nhỏ hơn.'],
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
      expect(ToteLoadResult.extractShortCode('FAC-TD-ZONE-W-PROVINCE-DISPATCH-TH-003'), 'TH-003');
    });

    test('preserves server errorCode, clean message, and optional details on blocked load', () {
      const err = ToteLoadResult(
        success: false,
        statusCode: 400,
        errorCode: 'OVERWEIGHT',
        message: 'Xe đã đủ tải. Không thể bốc thêm sọt TH-002.',
        details: 'Nếu thêm sọt TH-002, tổng tải đạt 36/35 kg (103%).',
      );

      expect(err.success, isFalse);
      expect(err.errorCode, 'OVERWEIGHT');
      expect(err.message, 'Xe đã đủ tải. Không thể bốc thêm sọt TH-002.');
      expect(err.details, contains('36/35 kg'));
      expect(err.isNetworkOrTimeout, isFalse);
    });
  });
}
