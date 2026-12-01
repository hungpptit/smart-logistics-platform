import 'package:flutter_test/flutter_test.dart';
import 'package:velocity_mobile/core/utils/payment_eligibility.dart';

void main() {
  group('canPrepayShipping', () {
    test('ưu tiên cờ server canPrepayShipping khi có sẵn', () {
      expect(
        canPrepayShipping({
          'status': 'CREATED',
          'canPrepayShipping': false,
          'payment': {
            'feePayer': 'SENDER',
            'shippingPaymentStatus': 'UNPAID',
          },
        }),
        isFalse,
      );
      expect(
        canPrepayShipping({
          'status': 'DELIVERED',
          'canPrepayShipping': true,
          'payment': {
            'feePayer': 'RECEIVER',
            'shippingPaymentStatus': 'PAID',
          },
        }),
        isTrue,
      );
    });

    test('fallback allowlist: cho phép SENDER + UNPAID trong trạng thái hoạt động', () {
      for (final status in prepayShippingAllowedStatuses) {
        expect(
          canPrepayShipping({
            'status': status,
            'payment': {
              'feePayer': 'SENDER',
              'shippingPaymentTiming': 'PREPAID',
              'shippingPaymentStatus': 'UNPAID',
              'paymentStatus': 'UNPAID',
            },
          }),
          isTrue,
          reason: 'Expected allowed for status=$status',
        );
      }
    });

    test('fallback chặn RECEIVER, ON_PICKUP, PAID, REFUNDED, DELIVERED, CANCELLED', () {
      final blockedOrders = [
        {
          'status': 'CREATED',
          'payment': {'feePayer': 'RECEIVER', 'shippingPaymentStatus': 'UNPAID'},
        },
        {
          'status': 'CREATED',
          'payment': {
            'feePayer': 'SENDER',
            'shippingPaymentTiming': 'ON_PICKUP',
            'shippingPaymentStatus': 'UNPAID',
          },
        },
        {
          'status': 'CREATED',
          'payment': {'feePayer': 'SENDER', 'shippingPaymentStatus': 'PAID', 'paymentStatus': 'PAID'},
        },
        {
          'status': 'CREATED',
          'payment': {'feePayer': 'SENDER', 'shippingPaymentStatus': 'REFUNDED'},
        },
        {
          'status': 'DELIVERED',
          'payment': {'feePayer': 'SENDER', 'shippingPaymentStatus': 'UNPAID'},
        },
        {
          'status': 'CANCELLED',
          'payment': {'feePayer': 'SENDER', 'shippingPaymentStatus': 'UNPAID'},
        },
        {
          'status': 'RETURNED',
          'payment': {'feePayer': 'SENDER', 'shippingPaymentStatus': 'UNPAID'},
        },
      ];

      for (final order in blockedOrders) {
        expect(canPrepayShipping(order), isFalse, reason: 'Blocked case failed: $order');
      }
    });

    test('resolveShippingPaymentStatus ưu tiên shippingPaymentStatus rồi mới fallback', () {
      expect(
        resolveShippingPaymentStatus({
          'payment': {'shippingPaymentStatus': 'PAID', 'paymentStatus': 'UNPAID'},
        }),
        'PAID',
      );
      expect(
        resolveShippingPaymentStatus({
          'payment': {'paymentStatus': 'UNPAID'},
        }),
        'UNPAID',
      );
      expect(resolveShippingPaymentStatus(null), 'UNPAID');
    });
  });
}
