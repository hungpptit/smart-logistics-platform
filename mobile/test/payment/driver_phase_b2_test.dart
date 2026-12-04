import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:velocity_mobile/screens/driver/driver_cod_wallet_screen.dart';
import 'package:velocity_mobile/screens/driver/mappers/driver_route_mapper.dart';
import 'package:velocity_mobile/screens/driver/utils/driver_payment_helper.dart';
import 'package:velocity_mobile/screens/driver/widgets/cod_collection_dialog.dart';
import 'package:velocity_mobile/screens/driver/widgets/pickup_cash_collection_dialog.dart';
import 'package:velocity_mobile/services/cod_service.dart';
import 'package:velocity_mobile/services/payment_service.dart';
import 'package:velocity_mobile/services/zalopay_sdk_service.dart';

void main() {
  group('DriverPaymentHelper matrix & Crash Recovery', () {
    test('PICKUP SENDER PREPAID + PAID -> khong thu tien tai PICKUP', () {
      final res = resolveDriverStopPayment(
        firstOrder: {
          'payment': {
            'feePayer': 'SENDER',
            'shippingPaymentTiming': 'PREPAID',
            'shippingPaymentStatus': 'PAID',
            'shippingCollectionStatus': 'NOT_APPLICABLE',
            'codCollectionStatus': 'PENDING_COLLECTION',
          },
        },
        stop: const {},
        stopType: 'PICKUP',
        codAmount: 150000,
        shippingFee: 25000,
      );

      expect(res.pickupShippingToCollect, 0);
      expect(res.requiresPickupCashCollection, false);
      expect(res.isUnpaidPrepaidPlanA, false);
      expect(res.totalToCollect, 0);
    });

    test('PICKUP SENDER ON_PICKUP + UNPAID -> bat thu cuoc tien mat', () {
      final res = resolveDriverStopPayment(
        firstOrder: {
          'payment': {
            'feePayer': 'SENDER',
            'shippingPaymentTiming': 'ON_PICKUP',
            'shippingPaymentStatus': 'UNPAID',
            'shippingCollectionStatus': 'PENDING_COLLECTION',
            'codCollectionStatus': 'NOT_APPLICABLE',
          },
        },
        stop: const {},
        stopType: 'PICKUP',
        codAmount: 0,
        shippingFee: 30000,
      );

      expect(res.pickupShippingToCollect, 30000);
      expect(res.requiresPickupCashCollection, true);
      expect(res.isUnpaidPrepaidPlanA, false);
      expect(res.totalToCollect, 30000);
    });

    test('PICKUP SENDER PREPAID + UNPAID -> Phuong an A thu cuoc thay the', () {
      final res = resolveDriverStopPayment(
        firstOrder: {
          'payment': {
            'feePayer': 'SENDER',
            'shippingPaymentTiming': 'PREPAID',
            'shippingPaymentStatus': 'UNPAID',
            'shippingCollectionStatus': 'NOT_APPLICABLE',
          },
        },
        stop: const {},
        stopType: 'PICKUP',
        codAmount: 0,
        shippingFee: 22000,
      );

      expect(res.pickupShippingToCollect, 22000);
      expect(res.requiresPickupCashCollection, true);
      expect(res.isUnpaidPrepaidPlanA, true);
    });

    test('DELIVERY RECEIVER ON_DELIVERY + COD -> tach 2 khoan COD + cuoc', () {
      final res = resolveDriverStopPayment(
        firstOrder: {
          'payment': {
            'feePayer': 'RECEIVER',
            'shippingPaymentTiming': 'ON_DELIVERY',
            'shippingPaymentStatus': 'UNPAID',
            'shippingCollectionStatus': 'PENDING_COLLECTION',
            'codCollectionStatus': 'PENDING_COLLECTION',
          },
        },
        stop: const {},
        stopType: 'DELIVERY',
        codAmount: 200000,
        shippingFee: 31000,
      );

      expect(res.deliveryCodToCollect, 200000);
      expect(res.deliveryShippingToCollect, 31000);
      expect(res.totalDeliveryToCollect, 231000);
      expect(res.requiresDeliveryCollection, true);
      expect(res.isDeliveryOnlineSettled, false);
    });

    test('DELIVERY Crash Recovery: OUT_FOR_DELIVERY nhung backend da REMITTED/PAID', () {
      final res = resolveDriverStopPayment(
        firstOrder: {
          'payment': {
            'feePayer': 'RECEIVER',
            'shippingPaymentTiming': 'ON_DELIVERY',
            'shippingPaymentStatus': 'PAID',
            'shippingCollectionStatus': 'REMITTED',
            'codCollectionStatus': 'REMITTED',
          },
        },
        stop: const {},
        stopType: 'DELIVERY',
        codAmount: 200000,
        shippingFee: 31000,
      );

      expect(res.totalDeliveryToCollect, 0);
      expect(res.requiresDeliveryCollection, false);
      expect(res.isDeliveryOnlineSettled, true);

      final stopMap = {
        'isLinehaul': false,
        'stopType': 'DELIVERY',
        'orderStatus': 'OUT_FOR_DELIVERY',
        'isDeliveryOnlineSettled': res.isDeliveryOnlineSettled,
        'totalDeliveryToCollect': res.totalDeliveryToCollect,
        'requiresDeliveryCollection': res.requiresDeliveryCollection,
      };
      // Crash recovery chỉ bỏ qua bước mở lại dialog thu tiền (vẫn yêu cầu chủ động QR + ảnh + GPS 100m)
      expect(shouldSkipDeliveryPaymentDialogOnCrashRecovery(stopMap), true);
      expect(
        shouldSkipDeliveryPaymentDialogOnCrashRecovery({
          ...stopMap,
          'orderStatus': 'DELIVERED',
        }),
        false,
      );
    });
  });

  group('Phase B2 Dialogs & Wallet Widget Tests', () {
    testWidgets('CodCollectionDialog hien thi tach 2 dong, chan lech thieu note va mo QR ZaloPay',
        (tester) async {
      tester.view.physicalSize = const Size(1080, 2200);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      CodCollectionDialogResult? dialogResult;
      String? createdType;

      await tester.pumpWidget(
        MaterialApp(
          home: Builder(
            builder: (context) => Scaffold(
              body: ElevatedButton(
                onPressed: () async {
                  dialogResult = await showCodCollectionDialog(
                    context: context,
                    orderId: 'ord-1',
                    orderCode: 'ORD-B2-001',
                    expectedCodAmount: 150000,
                    expectedShippingAmount: 25000,
                    createOrderFn: ({
                      required String orderId,
                      String transactionType = 'PREPAY_SHIPPING',
                      String? description,
                      String? initiatedBy,
                    }) async {
                      createdType = transactionType;
                      return (
                        success: true,
                        message: 'OK',
                        data: const ZaloPayCreateOrderData(
                          merchantTransCode: '261203_B2_001',
                          orderUrl: 'https://qcgateway.zalopay.vn/pay?b2=1',
                          returnCode: 1,
                          amount: 175000,
                        ),
                      );
                    },
                    queryStatusFn: (_) async => (
                      success: true,
                      message: 'OK',
                      data: const ZaloPayQueryStatusData(
                        success: true,
                        returnCode: 1,
                        isProcessing: false,
                        amount: 175000,
                        localTransactionStatus: 'SUCCESS',
                      ),
                    ),
                  );
                },
                child: const Text('OPEN_COD'),
              ),
            ),
          ),
        ),
      );

      await tester.tap(find.text('OPEN_COD'));
      await tester.pumpAndSettle();

      // Kiem tra hien thi tach 2 dong + tong phai thu
      expect(find.text('Tiền thu hộ COD:'), findsOneWidget);
      expect(find.text('150.000 đ'), findsOneWidget);
      expect(find.text('Cước vận chuyển thu hộ:'), findsOneWidget);
      expect(find.text('25.000 đ'), findsOneWidget);
      expect(find.text('Tổng phải thu:'), findsOneWidget);
      expect(find.text('175.000 đ'), findsNWidgets(2));

      // Nhap lech so tien COD ma khong nhap ghi chu -> chan lai
      await tester.enterText(find.byType(TextField).first, '140000');
      await tester.pump();
      await tester.tap(find.text('XÁC NHẬN THU TIỀN MẶT'));
      await tester.pump();
      expect(
        find.text('Tổng thực thu lệch kỳ vọng — bắt buộc nhập ghi chú giải trình.'),
        findsOneWidget,
      );

      // Bam thu qua QR ZaloPay (COD_COLLECTION) -> chi hien QR (an nut mo app/web ZaloPay) -> poll server SUCCESS
      await tester.tap(find.text('Thu qua QR ZaloPay'));
      await tester.pumpAndSettle();
      expect(createdType, 'COD_COLLECTION');
      expect(find.text('Thanh toán qua app ZaloPay Sandbox'), findsNothing);
      expect(find.text('Mở trang thanh toán ZaloPay'), findsNothing);
      expect(find.textContaining('Khách hàng mở app ZaloPay'), findsOneWidget);

      // Polling timer cua ZaloPayPaymentDialog chạy mỗi 3s -> tua them 3.1s va bam HOÀN TẤT
      await tester.pump(const Duration(seconds: 4));
      await tester.pumpAndSettle();
      await tester.tap(find.text('HOÀN TẤT'));
      await tester.pumpAndSettle();

      expect(dialogResult, isNotNull);
      expect(dialogResult!.paidViaZaloPay, true);
    });

    testWidgets('PickupCashCollectionDialog chan thu lech thieu ghi chu & cho phep bao that bai',
        (tester) async {
      PickupCollectionDialogResult? pickupResult;

      await tester.pumpWidget(
        MaterialApp(
          home: Builder(
            builder: (context) => Scaffold(
              body: ElevatedButton(
                onPressed: () async {
                  pickupResult = await showPickupCashCollectionDialog(
                    context: context,
                    orderCode: 'ORD-PU-B2',
                    expectedShippingFee: 20000,
                    isUnpaidPrepaidPlanA: true,
                  );
                },
                child: const Text('OPEN_PICKUP'),
              ),
            ),
          ),
        ),
      );

      await tester.tap(find.text('OPEN_PICKUP'));
      await tester.pumpAndSettle();

      expect(find.textContaining('PREPAID'), findsOneWidget);

      // Thu lech ma khong nhap note -> bao loi validate
      await tester.enterText(find.byType(TextField).first, '15000');
      await tester.pump();
      await tester.tap(find.text('Thu tiền mặt & Lấy hàng'));
      await tester.pump();
      expect(
        find.text('Số tiền thu lệch cước kỳ vọng — bắt buộc nhập ghi chú giải trình.'),
        findsOneWidget,
      );

      // Nhap note -> confirm thanh cong
      await tester.enterText(find.byType(TextField).last, 'Giảm cước theo thỏa thuận');
      await tester.pump();
      await tester.tap(find.text('Thu tiền mặt & Lấy hàng'));
      await tester.pumpAndSettle();

      expect(pickupResult, isNotNull);
      expect(pickupResult!.isFailureReported, false);
      expect(pickupResult!.paidViaZaloPay, false);
      expect(pickupResult!.actualShippingCollected, 15000);
      expect(pickupResult!.shippingCollectionNote, 'Giảm cước theo thỏa thuận');
    });

    testWidgets('PickupCashCollectionDialog mo QR ZaloPay PREPAY_SHIPPING voi DRIVER_AT_PICKUP (TTL 180s) -> paidViaZaloPay=true',
        (tester) async {
      PickupCollectionDialogResult? pickupResult;
      String? capturedType;
      String? capturedInitiatedBy;

      await tester.pumpWidget(
        MaterialApp(
          home: Builder(
            builder: (context) => Scaffold(
              body: ElevatedButton(
                onPressed: () async {
                  pickupResult = await showPickupCashCollectionDialog(
                    context: context,
                    orderId: 'ord-pu-qr-1',
                    orderCode: 'ORD-PU-QR',
                    expectedShippingFee: 20000,
                    isUnpaidPrepaidPlanA: false,
                    sdkService: ZaloPaySdkService(androidSupportedOverride: () => true),
                    createOrderFn: ({
                      required String orderId,
                      String transactionType = 'PREPAY_SHIPPING',
                      String? description,
                      String? initiatedBy,
                    }) async {
                      capturedType = transactionType;
                      capturedInitiatedBy = initiatedBy;
                      return (
                        success: true,
                        message: 'OK',
                        data: const ZaloPayCreateOrderData(
                          merchantTransCode: '261203_PU_QR_1',
                          orderUrl: 'https://qcgateway.zalopay.vn/pay?pu=1',
                          zpTransToken: 'zp_tok_drv_pu_1',
                          returnCode: 1,
                          amount: 20000,
                        ),
                      );
                    },
                    queryStatusFn: (_) async => (
                      success: true,
                      message: 'OK',
                      data: const ZaloPayQueryStatusData(
                        success: true,
                        returnCode: 1,
                        isProcessing: false,
                        amount: 20000,
                        localTransactionStatus: 'SUCCESS',
                      ),
                    ),
                  );
                },
                child: const Text('OPEN_PICKUP_QR'),
              ),
            ),
          ),
        ),
      );

      await tester.tap(find.text('OPEN_PICKUP_QR'));
      await tester.pumpAndSettle();

      await tester.tap(find.text('Khách quét QR ZaloPay'));
      await tester.pumpAndSettle();

      expect(capturedType, 'PREPAY_SHIPPING');
      expect(capturedInitiatedBy, 'DRIVER_AT_PICKUP');
      expect(find.text('Hết hạn sau: 03:00'), findsOneWidget);
      expect(find.text('Thanh toán qua app ZaloPay Sandbox'), findsNothing);
      expect(find.text('Mở trang thanh toán ZaloPay'), findsNothing);
      expect(find.textContaining('Khách hàng mở app ZaloPay'), findsOneWidget);

      await tester.pump(const Duration(seconds: 4));
      await tester.pumpAndSettle();
      await tester.tap(find.text('HOÀN TẤT'));
      await tester.pumpAndSettle();

      expect(pickupResult, isNotNull);
      expect(pickupResult!.isFailureReported, false);
      expect(pickupResult!.paidViaZaloPay, true);
      expect(pickupResult!.actualShippingCollected, isNull);
    });

    test('PICKUP Crash Recovery: don ON_PICKUP da thanh toan QR thanh cong -> bo qua dialog thu tien nhung van giu QR/anh/GPS', () {
      final res = resolveDriverStopPayment(
        firstOrder: {
          'payment': {
            'feePayer': 'SENDER',
            'shippingPaymentTiming': 'PREPAID',
            'shippingPaymentStatus': 'PAID',
            'shippingCollectionStatus': 'REMITTED',
            'codCollectionStatus': 'PENDING_COLLECTION',
          },
        },
        stop: const {},
        stopType: 'PICKUP',
        codAmount: 150000,
        shippingFee: 20000,
      );

      expect(res.pickupShippingToCollect, 0);
      expect(res.requiresPickupCashCollection, false);
      expect(res.isPickupOnlineSettled, true);

      final stopMap = {
        'isLinehaul': false,
        'stopType': 'PICKUP',
        'orderStatus': 'PICKUP_ASSIGNED',
        'isPickupOnlineSettled': res.isPickupOnlineSettled,
        'pickupShippingToCollect': res.pickupShippingToCollect,
        'requiresPickupCashCollection': res.requiresPickupCashCollection,
      };
      expect(shouldSkipPickupPaymentDialogOnCrashRecovery(stopMap), true);
      expect(
        shouldSkipPickupPaymentDialogOnCrashRecovery({
          ...stopMap,
          'orderStatus': 'PICKED_UP',
        }),
        false,
      );
    });

    testWidgets('DriverCodWalletScreen hien thi tach 2 cot COD/Cuoc va tao phieu nop NT-...',
        (tester) async {
      tester.view.physicalSize = const Size(1080, 2200);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      List<String>? submittedOrderIds;
      String? submittedNote;

      await tester.pumpWidget(
        MaterialApp(
          home: DriverCodWalletScreen(
            fetchBalanceFn: () async => (
              success: true,
              message: '',
              data: CodBalanceData.fromJson({
                'shipper': {
                  'fullName': 'Nguyễn Văn A',
                  'employeeCode': 'DRV-01',
                  'assignedFacility': {
                    'name': 'Bưu cục Khu Công Nghệ Cao Thành phố Thủ Đức TP.HCM',
                  },
                },
                'summary': {
                  'totalHoldingCod': 200000,
                  'totalHoldingShipping': 30000,
                  'totalHoldingAmount': 230000,
                  'holdingOrdersCount': 2,
                  'pendingRemittanceAmount': 100000,
                  'pendingRemittancesCount': 1,
                },
                'holdingOrders': [
                  {
                    'orderId': 'ord-uuid-1',
                    'orderCode': 'ORD-WAL-01',
                    'receiverName': 'Anh Bình',
                    'receiverPhone': '0901112223',
                    'deliveryAddressText': 'Q1',
                    'codAmount': 200000,
                    'shippingAmount': 0,
                    'totalAmount': 200000,
                    'holdingComponents': ['COD'],
                  },
                  {
                    'orderId': 'ord-uuid-2',
                    'orderCode': 'ORD-WAL-02',
                    'receiverName': 'Chị Lan',
                    'receiverPhone': '0904445556',
                    'deliveryAddressText': 'Q3',
                    'codAmount': 0,
                    'shippingAmount': 30000,
                    'totalAmount': 30000,
                    'holdingComponents': ['SHIPPING'],
                  },
                ],
                'pendingRemittances': [],
              }),
            ),
            fetchRemittancesFn: () async => (
              success: true,
              message: '',
              items: <CodRemittanceRecord>[],
            ),
            createRemittanceFn: ({List<String>? orderIds, String? note}) async {
              submittedOrderIds = orderIds;
              submittedNote = note;
              return (
                success: true,
                message: 'OK',
                remittanceCode: 'NT-20261203-001',
              );
            },
          ),
        ),
      );

      await tester.pumpAndSettle();

      expect(find.text('Ví tiền mặt (COD & Cước)'), findsOneWidget);
      expect(find.text('230.000 đ'), findsOneWidget);
      expect(find.text('ORD-WAL-01'), findsOneWidget);
      expect(find.text('ORD-WAL-02'), findsOneWidget);
      expect(find.text('Tiền COD'), findsWidgets);
      expect(find.text('Tiền cước'), findsWidgets);

      await tester.enterText(find.byType(TextField), 'Nộp ca chiều');
      await tester.pump();
      await tester.tap(find.textContaining('Tạo phiếu nộp 2 đơn'));
      await tester.pumpAndSettle();

      expect(submittedOrderIds, ['ord-uuid-1', 'ord-uuid-2']);
      expect(submittedNote, 'Nộp ca chiều');
      expect(find.textContaining('NT-20261203-001'), findsOneWidget);
    });

    test('mergePreservedStopProgress giu isQrVerified, photo, proofFileUrl khi stop chua hoan tat nhung xoa khi da xong/that bai', () {
      final previousStops = <Map<String, dynamic>>[
        {
          'id': 'stop-1',
          'orderCode': 'ORD-KEEP-1',
          'stopType': 'DELIVERY',
          'orderStatus': 'OUT_FOR_DELIVERY',
          'status': 'ĐANG THỰC HIỆN',
          'isCheckedIn': false,
          'isQrVerified': true,
          'photo': '/tmp/proof1.jpg',
          'proofFileUrl': 'https://cdn.example/proof1.jpg',
        },
        {
          'id': 'stop-2',
          'orderCode': 'ORD-FAIL-2',
          'stopType': 'DELIVERY',
          'orderStatus': 'OUT_FOR_DELIVERY',
          'status': 'ĐANG THỰC HIỆN',
          'isCheckedIn': false,
          'isQrVerified': true,
          'photo': '/tmp/proof2.jpg',
          'proofFileUrl': 'https://cdn.example/proof2.jpg',
        },
      ];

      final freshStops = <Map<String, dynamic>>[
        {
          'id': 'stop-1',
          'orderCode': 'ORD-KEEP-1',
          'stopType': 'DELIVERY',
          'orderStatus': 'OUT_FOR_DELIVERY',
          'status': 'ĐANG THỰC HIỆN',
          'isCheckedIn': false,
          'photo': null,
        },
        {
          'id': 'stop-2',
          'orderCode': 'ORD-FAIL-2',
          'stopType': 'DELIVERY',
          'orderStatus': 'DELIVERY_FAILED',
          'status': 'THẤT BẠI',
          'isCheckedIn': false,
          'photo': null,
        },
      ];

      mergePreservedStopProgress(
        previousStops: previousStops,
        freshStops: freshStops,
      );

      expect(freshStops[0]['isQrVerified'], true);
      expect(freshStops[0]['photo'], '/tmp/proof1.jpg');
      expect(freshStops[0]['proofFileUrl'], 'https://cdn.example/proof1.jpg');

      expect(freshStops[1]['isQrVerified'], isNull);
      expect(freshStops[1]['photo'], isNull);
      expect(freshStops[1]['proofFileUrl'], isNull);
    });

    test('saveLocalStopProgress + mergePreservedStopProgress giu anh ngay ca khi object stop cu bi tach trong luc mo camera', () {
      final cache = <String, Map<String, dynamic>>{};
      final detachedStopA = <String, dynamic>{
        'id': 'stop-race-1',
        'orderCode': 'ORD-RACE-1',
        'stopType': 'DELIVERY',
        'orderStatus': 'OUT_FOR_DELIVERY',
        'status': 'ĐANG THỰC HIỆN',
        'isCheckedIn': false,
        'photo': null,
      };
      // Gia lap timer 15s da thay the _driverStops bang object moi B trong luc dang chup anh
      final refreshedStopB = <String, dynamic>{
        'id': 'stop-race-1',
        'orderCode': 'ORD-RACE-1',
        'stopType': 'DELIVERY',
        'orderStatus': 'OUT_FOR_DELIVERY',
        'status': 'ĐANG THỰC HIỆN',
        'isCheckedIn': false,
        'photo': null,
      };
      final currentDriverStops = [refreshedStopB];

      // Camera / LocationMismatchProofDialog tra ket qua ve object A da bi tach
      saveLocalStopProgress(
        cache: cache,
        stop: detachedStopA,
        activeStops: currentDriverStops,
        isQrVerified: true,
        photo: '/tmp/race_proof.jpg',
        proofFileUrl: 'https://cdn.example/race_proof.jpg',
        proofPublicId: 'velocity/delivery-proofs/proof_ORD-RACE-1_123',
      );

      // Ca refreshedStopB hien tai lan lan refresh tiep theo C deu co du anh & QR
      expect(refreshedStopB['isQrVerified'], true);
      expect(refreshedStopB['photo'], '/tmp/race_proof.jpg');
      expect(refreshedStopB['proofFileUrl'], 'https://cdn.example/race_proof.jpg');
      expect(refreshedStopB['proofPublicId'], 'velocity/delivery-proofs/proof_ORD-RACE-1_123');

      final refreshedStopC = <String, dynamic>{
        'id': 'stop-race-1',
        'orderCode': 'ORD-RACE-1',
        'stopType': 'DELIVERY',
        'orderStatus': 'OUT_FOR_DELIVERY',
        'status': 'ĐANG THỰC HIỆN',
        'isCheckedIn': false,
        'photo': null,
      };
      mergePreservedStopProgress(
        previousStops: currentDriverStops,
        freshStops: [refreshedStopC],
        progressCache: cache,
      );

      expect(refreshedStopC['isQrVerified'], true);
      expect(refreshedStopC['proofFileUrl'], 'https://cdn.example/race_proof.jpg');
      expect(refreshedStopC['proofPublicId'], 'velocity/delivery-proofs/proof_ORD-RACE-1_123');

      // Khi huy thao tac -> clearLocalStopProgress xoa sach cache & field tren stop
      clearLocalStopProgress(
        cache: cache,
        stop: refreshedStopC,
        activeStops: [refreshedStopC],
      );
      expect(cache.containsKey(stopProgressKey(refreshedStopC)), false);
      expect(refreshedStopC['isQrVerified'], false);
      expect(refreshedStopC['proofFileUrl'], isNull);
      expect(refreshedStopC['proofPublicId'], isNull);
    });

    test('CodRemittanceRecord.fromJson doc ordersCount + codAmount/shippingAmount (sua loi 0 muc)', () {
      final rec = CodRemittanceRecord.fromJson({
        'id': 'rem-1',
        'code': 'NT-20261204-001',
        'expectedAmount': '391750',
        'codAmount': '350000',
        'shippingAmount': '41750',
        'ordersCount': 2,
        'status': 'PENDING',
        'facility': {'facilityName': 'Bưu cục Tăng Nhơn Phú'},
        'createdAt': '2026-12-04T04:26:18.000Z',
      });

      expect(rec.itemsCount, 2);
      expect(rec.expectedAmount, 391750);
      expect(rec.codAmount, 350000);
      expect(rec.shippingAmount, 41750);

      // Fallback _count neu API cu/mock khong co ordersCount
      final legacyRec = CodRemittanceRecord.fromJson({
        'id': 'rem-2',
        'code': 'NT-LEGACY',
        'expectedAmount': 200000,
        'status': 'CONFIRMED',
        '_count': {'items': 3},
      });
      expect(legacyRec.itemsCount, 3);
      expect(legacyRec.codAmount, isNull);
    });

    test('CodRemittanceDetail.fromJson co lap thanh phan tach biet giua 2 tai xe', () {
      final shippingOnlyDetail = CodRemittanceDetail.fromJson({
        'id': 'rem-ship-only',
        'code': 'NT-SHIP-01',
        'status': 'PENDING',
        'expectedAmount': '41750',
        'orders': [
          {
            'orderId': 'ord-1',
            'orderCode': 'ORD-SPLIT-1',
            'receiverName': 'Anh An',
            'receiverPhone': '0901112223',
            'amount': '41750',
            'codAmount': '0',
            'shippingAmount': '41750',
            'includesCod': false,
            'includesShipping': true,
            // Gia lap truong hop note COD cua tai xe khac bi gui kem -> van phai bi chan
            'codCollectionNote': 'Khong duoc lo note tai xe B',
            'shippingCollectionNote': 'Tai xe A thu cuoc tai diem lay',
          },
        ],
      });

      expect(shippingOnlyDetail.codAmount, 0);
      expect(shippingOnlyDetail.shippingAmount, 41750);
      expect(shippingOnlyDetail.orders.first.includesCod, false);
      expect(shippingOnlyDetail.orders.first.codAmount, 0);
      expect(shippingOnlyDetail.orders.first.codCollectionNote, isNull);
      expect(shippingOnlyDetail.orders.first.includesShipping, true);
      expect(shippingOnlyDetail.orders.first.shippingAmount, 41750);
      expect(
        shippingOnlyDetail.orders.first.shippingCollectionNote,
        'Tai xe A thu cuoc tai diem lay',
      );
    });

    testWidgets('DriverCodWalletScreen hien dung so don va mo chi tiet phieu gom COD + Cuoc',
        (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: DriverCodWalletScreen(
            fetchBalanceFn: () async => (
              success: true,
              message: '',
              data: CodBalanceData.fromJson({
                'totalHoldingCod': 0,
                'totalHoldingShipping': 0,
                'totalHoldingAmount': 0,
                'orders': const [],
                'pendingRemittances': const [],
              }),
            ),
            fetchRemittancesFn: () async => (
              success: true,
              message: '',
              items: [
                CodRemittanceRecord.fromJson({
                  'id': 'rem-20261204',
                  'code': 'NT-20261204-001',
                  'expectedAmount': '391750',
                  'codAmount': '350000',
                  'shippingAmount': '41750',
                  'ordersCount': 2,
                  'status': 'PENDING',
                  'facility': {'facilityName': 'Bưu cục Tăng Nhơn Phú'},
                  'createdAt': '2026-12-04T04:26:18.000Z',
                }),
              ],
            ),
            fetchRemittanceDetailFn: (id) async => (
              success: true,
              message: '',
              data: CodRemittanceDetail.fromJson({
                'id': id,
                'code': 'NT-20261204-001',
                'status': 'PENDING',
                'expectedAmount': '391750',
                'codAmount': '350000',
                'shippingAmount': '41750',
                'orders': [
                  {
                    'orderId': 'o1',
                    'orderCode': 'ORD-9944000001',
                    'receiverName': 'Trần Văn Bảo',
                    'receiverPhone': '0912345002',
                    'amount': '241750',
                    'codAmount': '200000',
                    'shippingAmount': '41750',
                    'includesCod': true,
                    'includesShipping': true,
                  },
                  {
                    'orderId': 'o2',
                    'orderCode': 'ORD-0871000002',
                    'receiverName': 'Nguyễn Minh Anh',
                    'receiverPhone': '0912345001',
                    'amount': '150000',
                    'codAmount': '150000',
                    'shippingAmount': '0',
                    'includesCod': true,
                    'includesShipping': false,
                  },
                ],
              }),
            ),
          ),
        ),
      );

      await tester.pumpAndSettle();

      await tester.tap(find.text('Phiếu nộp (1)'));
      await tester.pumpAndSettle();

      expect(find.textContaining('2 đơn • Bưu cục Tăng Nhơn Phú'), findsOneWidget);
      expect(find.textContaining('COD: 350.000 đ • Cước: 41.750 đ'), findsOneWidget);

      await tester.tap(find.text('NT-20261204-001'));
      await tester.pumpAndSettle();

      expect(find.text('Chi tiết phiếu NT-20261204-001'), findsOneWidget);
      expect(find.text('ORD-9944000001'), findsOneWidget);
      expect(find.text('ORD-0871000002'), findsOneWidget);
      expect(find.text('Tiền COD: 200.000 đ'), findsOneWidget);
      expect(find.text('Tiền cước: 41.750 đ'), findsOneWidget);
    });
  });
}
