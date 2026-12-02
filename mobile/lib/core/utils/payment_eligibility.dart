const Set<String> prepayShippingAllowedStatuses = {
  'CREATED',
  'READY_FOR_PICKUP',
  'PICKUP_ASSIGNED',
  'PICKING',
  'PICK_FAILED',
  'PICKED_UP',
  'ARRIVED_ORIGIN_FACILITY',
  'READY_FOR_DISPATCH',
  'IN_TRANSIT',
  'AT_HUB',
  'OUT_FOR_DELIVERY',
};

/// Quy tắc thống nhất với Backend (`payment-eligibility.ts`):
/// Ưu tiên cờ `canPrepayShipping` từ API; nếu chưa có thì áp dụng đúng allowlist + SENDER + UNPAID.
bool canPrepayShipping(Map<String, dynamic>? order) {
  if (order == null) return false;
  final serverFlag = order['canPrepayShipping'];
  if (serverFlag is bool) {
    return serverFlag;
  }

  final status = (order['status'] ?? '').toString();
  if (!prepayShippingAllowedStatuses.contains(status)) {
    return false;
  }

  final payment = order['payment'];
  if (payment is! Map) {
    return false;
  }

  final feePayer = (payment['feePayer'] ?? order['feePayer'] ?? '').toString();
  if (feePayer != 'SENDER') {
    return false;
  }

  final timing = payment['shippingPaymentTiming']?.toString();
  if (timing == 'ON_PICKUP') {
    return false;
  }

  final shippingStatus = (payment['shippingPaymentStatus'] ?? '').toString();
  final paymentStatus = (payment['paymentStatus'] ?? '').toString();

  if (shippingStatus.isNotEmpty) {
    return shippingStatus == 'UNPAID' &&
        paymentStatus != 'PAID' &&
        paymentStatus != 'REFUNDED' &&
        paymentStatus != 'PARTIALLY_REFUNDED';
  }

  return paymentStatus == 'UNPAID';
}

/// Lấy trạng thái cước vận chuyển chuẩn từ `OrderPayment` (fallback sang `paymentStatus`).
String resolveShippingPaymentStatus(Map<String, dynamic>? order) {
  final payment = order?['payment'];
  if (payment is! Map) return 'UNPAID';
  final ship = payment['shippingPaymentStatus']?.toString();
  if (ship != null && ship.isNotEmpty) return ship;
  final overall = payment['paymentStatus']?.toString();
  if (overall != null && overall.isNotEmpty) return overall;
  final legacy = payment['status']?.toString();
  if (legacy != null && legacy.isNotEmpty) return legacy;
  return 'UNPAID';
}
