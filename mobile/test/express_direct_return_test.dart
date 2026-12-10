import 'package:flutter_test/flutter_test.dart';
import 'package:velocity_mobile/screens/driver/mappers/driver_route_mapper.dart';
import 'package:velocity_mobile/screens/driver/utils/driver_payment_helper.dart';

void main() {
  group('Express Direct Return — Payment Helper (Mức 2)', () {
    test('ZaloPay PAID outbound: Stop #3 zeroes COD and collects only 70% return fee', () {
      final breakdown = resolveDriverStopPayment(
        firstOrder: {
          'orderCode': 'ORD-EXP-001',
          'codAmount': 500000,
          'payment': {
            'feePayer': 'SENDER',
            'shippingPaymentTiming': 'PREPAID',
            'shippingPaymentStatus': 'PAID',
            'shippingCollectionStatus': 'NOT_APPLICABLE',
            'codCollectionStatus': 'PENDING_COLLECTION',
            'finalShippingFee': 50000,
            'finalInsuranceFee': 5000,
            'expressReturnShippingFee': 35000,
            'expressReturnCollectionStatus': 'PENDING_COLLECTION',
          },
        },
        stop: {
          'id': 'stop-3',
          'status': 'PENDING',
          'stopType': 'DELIVERY',
          'addressSnapshot': '$kExpressReturnStopPrefix 96 Man Thiện, TP. Thủ Đức',
        },
        stopType: 'DELIVERY',
        codAmount: 500000,
        shippingFee: 55000,
      );

      expect(breakdown.isExpressReturnToSenderStop, isTrue);
      expect(breakdown.codAmount, 0);
      expect(breakdown.deliveryCodToCollect, 0);
      expect(breakdown.requiresDeliveryCollection, isFalse);
      expect(breakdown.outboundUnpaidAtReturn, 0);
      expect(breakdown.expressReturnShippingFee, 35000);
      expect(breakdown.totalExpressReturnToCollect, 35000);
      expect(breakdown.totalToCollect, 35000);
    });

    test('RECEIVER-pay unpaid flipped to SENDER: collects 100% outbound + 70% return fee, COD=0', () {
      final breakdown = resolveDriverStopPayment(
        firstOrder: {
          'orderCode': 'ORD-EXP-002',
          'codAmount': 300000,
          'payment': {
            'feePayer': 'SENDER',
            'shippingPaymentTiming': 'ON_DELIVERY',
            'shippingPaymentStatus': 'UNPAID',
            'shippingCollectionStatus': 'PENDING_COLLECTION',
            'codCollectionStatus': 'PENDING_COLLECTION',
            'finalShippingFee': 50000,
            'finalInsuranceFee': 5000,
            'expressReturnShippingFee': 35000,
            'expressReturnCollectionStatus': 'PENDING_COLLECTION',
          },
        },
        stop: {
          'id': 'stop-3',
          'status': 'PENDING',
          'stopType': 'DELIVERY',
          'addressSnapshot': '$kExpressReturnStopPrefix 96 Man Thiện, TP. Thủ Đức',
        },
        stopType: 'DELIVERY',
        codAmount: 300000,
        shippingFee: 55000,
      );

      expect(breakdown.isExpressReturnToSenderStop, isTrue);
      expect(breakdown.codAmount, 0);
      expect(breakdown.outboundUnpaidAtReturn, 55000);
      expect(breakdown.expressReturnShippingFee, 35000);
      expect(breakdown.totalExpressReturnToCollect, 90000);
      expect(breakdown.totalToCollect, 90000);
    });

    test('Completed Stop #3 (COLLECTED/DEPARTED) collects 0đ', () {
      final breakdown = resolveDriverStopPayment(
        firstOrder: {
          'orderCode': 'ORD-EXP-003',
          'codAmount': 300000,
          'payment': {
            'feePayer': 'SENDER',
            'shippingPaymentStatus': 'PAID',
            'shippingCollectionStatus': 'NOT_APPLICABLE',
            'finalShippingFee': 50000,
            'expressReturnShippingFee': 35000,
            'expressReturnCollectionStatus': 'COLLECTED',
          },
        },
        stop: {
          'id': 'stop-3',
          'status': 'DEPARTED',
          'stopType': 'DELIVERY',
          'addressSnapshot': '$kExpressReturnStopPrefix 96 Man Thiện',
        },
        stopType: 'DELIVERY',
        codAmount: 300000,
        shippingFee: 50000,
      );

      expect(breakdown.isExpressReturnToSenderStop, isTrue);
      expect(breakdown.outboundUnpaidAtReturn, 0);
      expect(breakdown.expressReturnShippingFee, 0);
      expect(breakdown.totalExpressReturnToCollect, 0);
      expect(breakdown.totalToCollect, 0);
    });
  });

  group('Express Direct Return — Route Mapper & Hub Handover Progress', () {
    Map<String, dynamic> buildExpressDirectRoute({
      required String stop3Status,
      required String orderStatus,
    }) {
      final orderObj = {
        'id': 'ord-exp-1',
        'orderCode': 'ORD-EXP-001',
        'status': orderStatus,
        'senderName': 'Shop Hoa Tươi',
        'senderPhone': '0901111222',
        'customer': {
          'fullName': 'Shop Hoa Tươi',
          'phone': '0901111222',
        },
        'receiverName': 'Anh Khách',
        'receiverPhone': '0903333444',
        'codAmount': 400000,
        'shippingFee': 50000,
        'service': {'code': 'EXPRESS', 'name': 'Hỏa tốc 2h'},
        'payment': {
          'feePayer': 'SENDER',
          'shippingPaymentTiming': 'PREPAID',
          'shippingPaymentStatus': 'PAID',
          'shippingCollectionStatus': 'NOT_APPLICABLE',
          'finalShippingFee': 50000,
          'expressReturnShippingFee': 35000,
          'expressReturnCollectionStatus':
              orderStatus == 'RETURNED' ? 'COLLECTED' : 'PENDING_COLLECTION',
        },
      };

      return {
        'firstRoute': {
          'id': 'rt-exp-1',
          'routeCode': 'RT-EXP-001',
          'status': 'IN_PROGRESS',
          'shipments': <dynamic>[],
        },
        'stopsRaw': [
          {
            'id': 'stop-1',
            'stopType': 'PICKUP',
            'status': 'DEPARTED',
            'orderId': 'ord-exp-1',
            'facilityId': null,
            'addressSnapshot': '96 Man Thiện, TP. Thủ Đức',
            'order': orderObj,
          },
          {
            'id': 'stop-2',
            'stopType': 'DELIVERY',
            'status': 'FAILED',
            'orderId': 'ord-exp-1',
            'facilityId': null,
            'addressSnapshot': '180 Đặng Văn Bi, TP. Thủ Đức',
            'order': orderObj,
          },
          {
            'id': 'stop-3',
            'stopType': 'DELIVERY',
            'status': stop3Status,
            'orderId': 'ord-exp-1',
            'facilityId': null,
            'addressSnapshot': '$kExpressReturnStopPrefix 96 Man Thiện, TP. Thủ Đức',
            'order': orderObj,
          },
        ],
      };
    }

    test('maps Stop #3 as active direct-return stop with sender contact and 70% fee', () {
      final data = buildExpressDirectRoute(
        stop3Status: 'PENDING',
        orderStatus: 'RETURNING',
      );
      final mapped = mapRouteToStops(
        firstRoute: data['firstRoute'] as Map,
        stopsRaw: data['stopsRaw'] as List,
        isLinehaulDriverProfile: false,
        isRouteStarted: true,
        prevLoadedTotesCount: 0,
      );

      expect(mapped.isDirectExpress, isTrue);
      expect(mapped.mappedStops.length, 3);

      final stop3 = mapped.mappedStops[2];
      expect(stop3['isExpressReturnToSender'], isTrue);
      expect(stop3['isActive'], isTrue);
      expect(stop3['receiverName'], 'Shop Hoa Tươi (0901111222)');
      expect(stop3['codAmount'], 0);
      expect(stop3['expressReturnShippingFee'], 35000);
      expect(stop3['totalToCollect'], 35000);
    });

    test('completed Stop #3 (RETURNED) has status ĐÃ HOÀN NGƯỜI GỬI and 0 required hub scans', () {
      final data = buildExpressDirectRoute(
        stop3Status: 'DEPARTED',
        orderStatus: 'RETURNED',
      );
      final mapped = mapRouteToStops(
        firstRoute: data['firstRoute'] as Map,
        stopsRaw: data['stopsRaw'] as List,
        isLinehaulDriverProfile: false,
        isRouteStarted: true,
        prevLoadedTotesCount: 0,
      );

      final stop3 = mapped.mappedStops[2];
      expect(stop3['status'], 'ĐÃ HOÀN NGƯỜI GỬI');
      expect(stop3['isActive'], isFalse);

      final progress = computeDeliveryReturnProgress(mapped.mappedStops);
      expect(progress.requiredCount, 0);
      expect(progress.returnedCount, 0);
      expect(progress.pendingOrderCodes, isEmpty);
    });

    test('Stop #3 SKIPPED (INCIDENT_STOP) still requires warehouse return scan', () {
      final data = buildExpressDirectRoute(
        stop3Status: 'SKIPPED',
        orderStatus: 'RETURNING',
      );
      final mapped = mapRouteToStops(
        firstRoute: data['firstRoute'] as Map,
        stopsRaw: data['stopsRaw'] as List,
        isLinehaulDriverProfile: false,
        isRouteStarted: true,
        prevLoadedTotesCount: 0,
      );

      final progress = computeDeliveryReturnProgress(mapped.mappedStops);
      expect(progress.requiredCount, 1);
      expect(progress.returnedCount, 0);
      expect(progress.pendingOrderCodes, ['ORD-EXP-001']);
    });

    test('Express Driver Handoff Stop 1 zeroes cash collection and stays active until DEPARTED', () {
      final breakdown = resolveDriverStopPayment(
        firstOrder: {
          'orderCode': 'ORD-HND-001',
          'codAmount': 350000,
          'payment': {
            'feePayer': 'SENDER',
            'shippingPaymentTiming': 'ON_PICKUP',
            'shippingPaymentStatus': 'UNPAID',
            'shippingCollectionStatus': 'PENDING_COLLECTION',
            'finalShippingFee': 50000,
          },
        },
        stop: {
          'id': 'stop-hnd-1',
          'status': 'ARRIVED',
          'stopType': 'PICKUP',
          'addressSnapshot': '$kExpressHandoffStopPrefix Nhận từ Tài xế A (0909111222)',
        },
        stopType: 'PICKUP',
        codAmount: 350000,
        shippingFee: 50000,
      );

      expect(breakdown.isExpressDriverHandoffStop, isTrue);
      expect(breakdown.totalToCollect, 0);
      expect(breakdown.requiresPickupCashCollection, isFalse);

      final mapped = mapRouteToStops(
        firstRoute: {
          'id': 'rt-hnd-1',
          'routeCode': 'RT-HND-001',
          'status': 'ASSIGNED',
          'shipments': <dynamic>[],
        },
        stopsRaw: [
          {
            'id': 'stop-hnd-1',
            'stopType': 'PICKUP',
            'status': 'ARRIVED',
            'orderId': 'ord-hnd-1',
            'facilityId': null,
            'addressSnapshot': '$kExpressHandoffStopPrefix Nhận từ Tài xế A (0909111222)',
            'order': {
              'id': 'ord-hnd-1',
              'orderCode': 'ORD-HND-001',
              'status': 'OUT_FOR_DELIVERY',
              'codAmount': 350000,
              'shippingFee': 50000,
              'service': {'code': 'EXPRESS', 'name': 'Hỏa tốc 2h'},
            },
          },
          {
            'id': 'stop-hnd-2',
            'stopType': 'DELIVERY',
            'status': 'PENDING',
            'orderId': 'ord-hnd-1',
            'facilityId': null,
            'addressSnapshot': '180 Đặng Văn Bi',
            'order': {
              'id': 'ord-hnd-1',
              'orderCode': 'ORD-HND-001',
              'status': 'OUT_FOR_DELIVERY',
              'codAmount': 350000,
              'shippingFee': 50000,
              'service': {'code': 'EXPRESS', 'name': 'Hỏa tốc 2h'},
            },
          },
        ],
        isLinehaulDriverProfile: false,
        isRouteStarted: true,
        prevLoadedTotesCount: 0,
      );

      expect(mapped.mappedStops[0]['isExpressDriverHandoff'], isTrue);
      expect(mapped.mappedStops[0]['isActive'], isTrue);
      expect(mapped.mappedStops[0]['totalToCollect'], 0);
      expect(mapped.mappedStops[0]['status'], isNot('ĐÃ NHẬN BÀN GIAO'));
    });
  });
}
