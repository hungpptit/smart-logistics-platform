import 'dart:math';

const String kExpressReturnStopPrefix = '[HOÀN TRẢ NGƯỜI GỬI]';
const String kExpressHandoffStopPrefix = '[NHẬN BÀN GIAO TÀI XẾ]';

bool isExpressReturnAddressSnapshot(String? snapshot) {
  return (snapshot ?? '').trim().startsWith(kExpressReturnStopPrefix);
}

bool isExpressHandoffAddressSnapshot(String? snapshot) {
  return (snapshot ?? '').trim().startsWith(kExpressHandoffStopPrefix);
}

class DriverStopPaymentBreakdown {
  final String feePayer;
  final String? shippingPaymentTiming;
  final String shippingPaymentStatus;
  final String codCollectionStatus;
  final String shippingCollectionStatus;
  final double codAmount;
  final double shippingFee;
  final bool isReceiverPayFee;
  final double pickupShippingToCollect;
  final double deliveryCodToCollect;
  final double deliveryShippingToCollect;
  final double totalDeliveryToCollect;
  final double totalToCollect;
  final bool requiresPickupCashCollection;
  final bool isUnpaidPrepaidPlanA;
  final bool isPickupOnlineSettled;
  final bool requiresDeliveryCollection;
  final bool isDeliveryOnlineSettled;
  final bool isExpressReturnToSenderStop;
  final bool isExpressDriverHandoffStop;
  final double expressReturnShippingFee;
  final double outboundUnpaidAtReturn;
  final double totalExpressReturnToCollect;

  const DriverStopPaymentBreakdown({
    required this.feePayer,
    required this.shippingPaymentTiming,
    required this.shippingPaymentStatus,
    required this.codCollectionStatus,
    required this.shippingCollectionStatus,
    required this.codAmount,
    required this.shippingFee,
    required this.isReceiverPayFee,
    required this.pickupShippingToCollect,
    required this.deliveryCodToCollect,
    required this.deliveryShippingToCollect,
    required this.totalDeliveryToCollect,
    required this.totalToCollect,
    required this.requiresPickupCashCollection,
    required this.isUnpaidPrepaidPlanA,
    required this.isPickupOnlineSettled,
    required this.requiresDeliveryCollection,
    required this.isDeliveryOnlineSettled,
    this.isExpressReturnToSenderStop = false,
    this.isExpressDriverHandoffStop = false,
    this.expressReturnShippingFee = 0.0,
    this.outboundUnpaidAtReturn = 0.0,
    this.totalExpressReturnToCollect = 0.0,
  });
}

DriverStopPaymentBreakdown resolveDriverStopPayment({
  required dynamic firstOrder,
  required dynamic stop,
  required String stopType,
  required num codAmount,
  required num shippingFee,
  bool enableDriverCashCollection = true,
}) {
  final paymentInfo = firstOrder?['payment'] ?? stop?['payment'];
  final String feePayer =
      (paymentInfo?['feePayer'] ?? firstOrder?['feePayer'] ?? stop?['feePayer'] ?? 'SENDER')
          .toString()
          .trim()
          .toUpperCase();

  final String? rawTiming = paymentInfo?['shippingPaymentTiming']?.toString().trim().toUpperCase();
  final String? shippingPaymentTiming =
      (rawTiming != null && rawTiming.isNotEmpty) ? rawTiming : null;

  final String shippingPaymentStatus =
      (paymentInfo?['shippingPaymentStatus'] ?? paymentInfo?['paymentStatus'] ?? 'UNPAID')
          .toString()
          .trim()
          .toUpperCase();

  final String codCollectionStatus =
      (paymentInfo?['codCollectionStatus'] ??
              (codAmount > 0 ? 'PENDING_COLLECTION' : 'NOT_APPLICABLE'))
          .toString()
          .trim()
          .toUpperCase();

  final String shippingCollectionStatus =
      (paymentInfo?['shippingCollectionStatus'] ?? 'NOT_APPLICABLE')
          .toString()
          .trim()
          .toUpperCase();

  final bool isReceiverPayFee = feePayer == 'RECEIVER';
  final bool isSenderPayFee = feePayer == 'SENDER';
  final bool hasExplicitTiming = shippingPaymentTiming != null;

  final bool isShippingSettledOrCollected = shippingPaymentStatus == 'PAID' ||
      shippingCollectionStatus == 'COLLECTED' ||
      shippingCollectionStatus == 'REMITTED';

  // --- PICKUP ---
  final bool isOnPickup = shippingPaymentTiming == 'ON_PICKUP';
  final bool isUnpaidSenderPrepaid =
      shippingPaymentTiming == 'PREPAID' && isSenderPayFee;

  double pickupShippingToCollect = 0;
  bool isUnpaidPrepaidPlanA = false;

  if (stopType.toUpperCase() == 'PICKUP') {
    if (hasExplicitTiming) {
      if (!isShippingSettledOrCollected &&
          (isOnPickup || isUnpaidSenderPrepaid) &&
          shippingFee > 0) {
        pickupShippingToCollect = shippingFee.toDouble();
        isUnpaidPrepaidPlanA = isUnpaidSenderPrepaid;
      }
    } else {
      // Legacy fixture thiếu shippingPaymentTiming
      if (!isShippingSettledOrCollected && isSenderPayFee && shippingFee > 0) {
        pickupShippingToCollect = shippingFee.toDouble();
      }
    }
  }

  final bool requiresPickupCashCollection =
      enableDriverCashCollection &&
      stopType.toUpperCase() == 'PICKUP' &&
      pickupShippingToCollect > 0;

  final bool isPickupOnlineSettled = stopType.toUpperCase() == 'PICKUP' &&
      isSenderPayFee &&
      shippingFee > 0 &&
      (shippingPaymentStatus == 'PAID' ||
          shippingCollectionStatus == 'REMITTED') &&
      pickupShippingToCollect == 0;

  final String addressSnap = (stop?['addressSnapshot'] ??
          stop?['address'] ??
          stop?['addressLine1'] ??
          '')
      .toString();
  final String serviceCode =
      (firstOrder?['service']?['serviceCode'] ?? stop?['serviceCode'] ?? '')
          .toString()
          .trim()
          .toUpperCase();
  final bool isExpressDriverHandoffStop =
      stopType.toUpperCase() == 'PICKUP' &&
      stop?['facilityId'] == null &&
      isExpressHandoffAddressSnapshot(addressSnap);

  if (isExpressDriverHandoffStop) {
    return DriverStopPaymentBreakdown(
      feePayer: feePayer,
      shippingPaymentTiming: shippingPaymentTiming,
      shippingPaymentStatus: shippingPaymentStatus,
      codCollectionStatus: codCollectionStatus,
      shippingCollectionStatus: shippingCollectionStatus,
      codAmount: 0.0,
      shippingFee: shippingFee.toDouble(),
      isReceiverPayFee: isReceiverPayFee,
      pickupShippingToCollect: 0.0,
      deliveryCodToCollect: 0.0,
      deliveryShippingToCollect: 0.0,
      totalDeliveryToCollect: 0.0,
      totalToCollect: 0.0,
      requiresPickupCashCollection: false,
      isUnpaidPrepaidPlanA: false,
      isPickupOnlineSettled: false,
      requiresDeliveryCollection: false,
      isDeliveryOnlineSettled: false,
      isExpressReturnToSenderStop: false,
      isExpressDriverHandoffStop: true,
    );
  }

  final bool isExpressReturnToSenderStop =
      stopType.toUpperCase() == 'DELIVERY' &&
      stop?['facilityId'] == null &&
      isExpressReturnAddressSnapshot(addressSnap) &&
      (serviceCode.isEmpty || serviceCode == 'EXPRESS');

  if (isExpressReturnToSenderStop) {
    final double baseShip =
        double.tryParse(paymentInfo?['finalShippingFee']?.toString() ?? '') ??
            shippingFee.toDouble();
    final double storedRet =
        double.tryParse(paymentInfo?['expressReturnShippingFee']?.toString() ?? '0') ?? 0.0;
    final double retFee =
        storedRet > 0 ? storedRet.roundToDouble() : (baseShip * 0.7).roundToDouble();
    final String retStatus =
        (paymentInfo?['expressReturnCollectionStatus'] ?? 'PENDING_COLLECTION')
            .toString()
            .trim()
            .toUpperCase();
    final bool isRetSettled =
        retFee <= 0 || retStatus == 'COLLECTED' || retStatus == 'REMITTED';

    final double outboundUnpaid = isShippingSettledOrCollected ? 0.0 : shippingFee.toDouble();
    final double retUnpaid = isRetSettled ? 0.0 : retFee;
    final double totalReturnCash = enableDriverCashCollection ? (outboundUnpaid + retUnpaid) : 0.0;

    return DriverStopPaymentBreakdown(
      feePayer: 'SENDER',
      shippingPaymentTiming: shippingPaymentTiming,
      shippingPaymentStatus: shippingPaymentStatus,
      codCollectionStatus: codCollectionStatus,
      shippingCollectionStatus: shippingCollectionStatus,
      codAmount: 0.0,
      shippingFee: shippingFee.toDouble(),
      isReceiverPayFee: false,
      pickupShippingToCollect: 0.0,
      deliveryCodToCollect: 0.0,
      deliveryShippingToCollect: 0.0,
      totalDeliveryToCollect: 0.0,
      totalToCollect: totalReturnCash,
      requiresPickupCashCollection: false,
      isUnpaidPrepaidPlanA: false,
      isPickupOnlineSettled: false,
      requiresDeliveryCollection: false,
      isDeliveryOnlineSettled: false,
      isExpressReturnToSenderStop: true,
      expressReturnShippingFee: retUnpaid,
      outboundUnpaidAtReturn: outboundUnpaid,
      totalExpressReturnToCollect: totalReturnCash,
    );
  }

  final bool isStandardReturnToSenderStop =
      stopType.toUpperCase() == 'DELIVERY' &&
      stop?['facilityId'] == null &&
      isExpressReturnAddressSnapshot(addressSnap) &&
      serviceCode.isNotEmpty &&
      serviceCode != 'EXPRESS';

  if (isStandardReturnToSenderStop) {
    final double baseShip =
        double.tryParse(paymentInfo?['finalShippingFee']?.toString() ?? '') ??
            shippingFee.toDouble();
    final bool isOutboundSettled =
        shippingPaymentStatus == 'PAID' ||
        shippingCollectionStatus == 'COLLECTED' ||
        shippingCollectionStatus == 'REMITTED';
    final double outboundUnpaid = isOutboundSettled ? 0.0 : baseShip;
    final double ret70 = baseShip > 0 ? (baseShip * 0.7).roundToDouble() : 0.0;
    final double totalReturnToCollect = outboundUnpaid + ret70;

    return DriverStopPaymentBreakdown(
      feePayer: feePayer,
      shippingPaymentTiming: shippingPaymentTiming,
      shippingPaymentStatus: shippingPaymentStatus,
      codCollectionStatus: codCollectionStatus,
      shippingCollectionStatus: shippingCollectionStatus,
      codAmount: 0.0,
      shippingFee: shippingFee.toDouble(),
      isReceiverPayFee: false,
      pickupShippingToCollect: 0.0,
      deliveryCodToCollect: 0.0,
      deliveryShippingToCollect: 0.0,
      totalDeliveryToCollect: 0.0,
      totalToCollect: totalReturnToCollect,
      requiresPickupCashCollection: false,
      isUnpaidPrepaidPlanA: false,
      isPickupOnlineSettled: false,
      requiresDeliveryCollection: false,
      isDeliveryOnlineSettled: totalReturnToCollect <= 0,
      expressReturnShippingFee: ret70,
      outboundUnpaidAtReturn: outboundUnpaid,
      totalExpressReturnToCollect: totalReturnToCollect,
    );
  }

  // --- DELIVERY ---
  final bool hasCod = codAmount > 0;
  final bool isCodCollectedOrRemitted =
      codCollectionStatus == 'COLLECTED' || codCollectionStatus == 'REMITTED';
  final bool needsCodAtDelivery =
      stopType.toUpperCase() == 'DELIVERY' && hasCod && !isCodCollectedOrRemitted;

  final bool requiresReceiverShippingAtDelivery = hasExplicitTiming
      ? (shippingPaymentTiming == 'ON_DELIVERY')
      : isReceiverPayFee;
  final bool needsShippingAtDelivery = stopType.toUpperCase() == 'DELIVERY' &&
      requiresReceiverShippingAtDelivery &&
      !isShippingSettledOrCollected &&
      shippingFee > 0;

  final double deliveryCodToCollect = needsCodAtDelivery ? codAmount.toDouble() : 0.0;
  final double deliveryShippingToCollect =
      needsShippingAtDelivery ? shippingFee.toDouble() : 0.0;
  final double totalDeliveryToCollect = deliveryCodToCollect + deliveryShippingToCollect;
  final bool requiresDeliveryCollection =
      enableDriverCashCollection &&
      stopType.toUpperCase() == 'DELIVERY' &&
      totalDeliveryToCollect > 0;

  // Crash recovery: đơn đáng lẽ phải thu tại DELIVERY nhưng Backend đã REMITTED/PAID online hết
  final bool expectedAnyDeliveryCollection =
      hasCod || (requiresReceiverShippingAtDelivery && shippingFee > 0);
  final bool codSettledOnline = !hasCod || codCollectionStatus == 'REMITTED';
  final bool shippingSettledOnline = !requiresReceiverShippingAtDelivery ||
      shippingPaymentStatus == 'PAID' ||
      shippingCollectionStatus == 'REMITTED';
  final bool isDeliveryOnlineSettled = stopType.toUpperCase() == 'DELIVERY' &&
      expectedAnyDeliveryCollection &&
      codSettledOnline &&
      shippingSettledOnline &&
      totalDeliveryToCollect == 0;

  // Bảo toàn contract test cũ cho các fixture chưa có shippingPaymentTiming
  final double totalToCollect;
  if (stopType.toUpperCase() == 'PICKUP') {
    totalToCollect = hasExplicitTiming
        ? pickupShippingToCollect
        : (isSenderPayFee ? shippingFee.toDouble() : 0.0);
  } else {
    totalToCollect = hasExplicitTiming
        ? totalDeliveryToCollect
        : (codAmount.toDouble() + (isReceiverPayFee ? shippingFee.toDouble() : 0.0));
  }

  return DriverStopPaymentBreakdown(
    feePayer: feePayer,
    shippingPaymentTiming: shippingPaymentTiming,
    shippingPaymentStatus: shippingPaymentStatus,
    codCollectionStatus: codCollectionStatus,
    shippingCollectionStatus: shippingCollectionStatus,
    codAmount: codAmount.toDouble(),
    shippingFee: shippingFee.toDouble(),
    isReceiverPayFee: isReceiverPayFee,
    pickupShippingToCollect: pickupShippingToCollect,
    deliveryCodToCollect: deliveryCodToCollect,
    deliveryShippingToCollect: deliveryShippingToCollect,
    totalDeliveryToCollect: totalDeliveryToCollect,
    totalToCollect: totalToCollect,
    requiresPickupCashCollection: requiresPickupCashCollection,
    isUnpaidPrepaidPlanA: isUnpaidPrepaidPlanA,
    isPickupOnlineSettled: isPickupOnlineSettled,
    requiresDeliveryCollection: requiresDeliveryCollection,
    isDeliveryOnlineSettled: isDeliveryOnlineSettled,
  );
}

/// Kiểm tra nhanh stop PICKUP còn ở trạng thái lấy hàng nhưng cước đã được thanh toán online
/// (ZaloPay PREPAY_SHIPPING -> PAID / REMITTED) trước khi app kịp chốt PICKED_UP.
/// Tài xế vẫn bắt buộc QR Check-in + Chụp ảnh POD + Kiểm tra GPS 100m, chỉ BỎ QUA dialog thu tiền lần 2.
bool shouldSkipPickupPaymentDialogOnCrashRecovery(Map<String, dynamic> stop) {
  final bool isLinehaul = stop['isLinehaul'] == true;
  if (isLinehaul) return false;
  final String stopType = (stop['stopType']?.toString() ?? '').toUpperCase();
  if (stopType != 'PICKUP') return false;
  final String orderStatus = (stop['orderStatus']?.toString() ?? '').toUpperCase();
  if (orderStatus != 'READY_FOR_PICKUP' &&
      orderStatus != 'PICKUP_ASSIGNED' &&
      orderStatus != 'PICKING') {
    return false;
  }
  return stop['isPickupOnlineSettled'] == true &&
      (stop['pickupShippingToCollect'] as num? ?? 0) == 0 &&
      stop['requiresPickupCashCollection'] != true;
}

/// Kiểm tra nhanh stop DELIVERY ở trạng thái OUT_FOR_DELIVERY nhưng đã được thanh toán online
/// (ZaloPay COD_COLLECTION -> REMITTED / PAID) ở backend trước khi app kịp chốt DELIVERED.
/// Khi đúng điều kiện Crash Recovery, Driver App vẫn bắt buộc tài xế chủ động thực hiện
/// QR Check-in + Chụp ảnh POD + Kiểm tra GPS 100m tại điểm dừng, nhưng BỎ QUA dialog thu tiền lần 2.
bool shouldSkipDeliveryPaymentDialogOnCrashRecovery(Map<String, dynamic> stop) {
  final bool isLinehaul = stop['isLinehaul'] == true;
  if (isLinehaul) return false;
  final String stopType = (stop['stopType']?.toString() ?? '').toUpperCase();
  if (stopType != 'DELIVERY') return false;
  final String orderStatus = (stop['orderStatus']?.toString() ?? '').toUpperCase();
  if (orderStatus != 'OUT_FOR_DELIVERY') return false;
  return stop['isDeliveryOnlineSettled'] == true &&
      (stop['totalDeliveryToCollect'] as num? ?? 0) == 0 &&
      stop['requiresDeliveryCollection'] != true;
}

final Random _reqIdRandom = Random();

/// Tạo requestId idempotent gửi kèm PUT /orders/:id/status để chống lặp thu tiền khi retry.
String buildDriverStatusRequestId(String orderCode, String targetStatus) {
  final ts = DateTime.now().millisecondsSinceEpoch;
  final suffix = _reqIdRandom.nextInt(999999).toString().padLeft(6, '0');
  final cleanCode = orderCode.replaceAll(RegExp(r'[^a-zA-Z0-9_-]'), '');
  return 'drv_${targetStatus.toLowerCase()}_${cleanCode}_${ts}_$suffix';
}
