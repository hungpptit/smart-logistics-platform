import 'package:flutter/foundation.dart';
import 'package:latlong2/latlong.dart';
import '../../../core/config/feature_flags.dart';
import '../../../core/constants/app_constants.dart';
import '../../../services/phone_call_service.dart';
import '../utils/driver_payment_helper.dart';

const Set<String> kPickupHandedOverOrderStatuses = {
  'ARRIVED_ORIGIN_FACILITY',
  'AT_HUB',
  'READY_FOR_DISPATCH',
  'IN_TRANSIT',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'COMPLETED',
};

const Set<String> kPickupExemptOrderStatuses = {
  'PICK_FAILED',
  'CANCELLED',
};

const String kIncidentStopDisplayStatus = 'DỪNG DO SỰ CỐ';

/// Kiểm tra điểm dừng bị bỏ qua do sự cố tài xế/xe (`SKIPPED` nhưng đơn không phải `CANCELLED`).
///
/// Lưu ý đồng bộ 3 tầng — Mọi thay đổi quy tắc phải cập nhật đồng bộ cùng bảng truth-table tại:
/// - Backend:  `backend/src/utils/pickup-handover.util.ts` (`isIncidentSkippedStop`)
/// - Frontend: `frontend/src/features/dashboard/components/staff/zone-sorting/PickupHandoverPanel.tsx` (`isIncidentSkippedStop`)
bool isIncidentSkippedStop(String? stopStatus, String? orderStatus) {
  final String normalizedStop = (stopStatus ?? '').trim().toUpperCase();
  if (normalizedStop != 'SKIPPED') return false;
  final String normalizedOrder = (orderStatus ?? '').trim().toUpperCase();
  return normalizedOrder != 'CANCELLED';
}

bool isDeliveryStopReturnedOrderStatus(
  String? stopStatus,
  String? orderStatus,
) {
  final String normalizedStop = (stopStatus ?? '').trim().toUpperCase();
  final String normalizedOrder = (orderStatus ?? '').trim().toUpperCase();
  if (normalizedOrder == 'RETURNED') return true;
  if (normalizedStop != 'DEPARTED') return false;
  return normalizedOrder == 'DELIVERY_FAILED' ||
      normalizedOrder == 'RETURNING' ||
      normalizedOrder == 'AT_HUB' ||
      normalizedOrder == 'READY_FOR_DISPATCH';
}

bool isStopCompletedOrStopped(Map<String, dynamic> stop) {
  if (stop['isCheckedIn'] == true) return true;
  final String stopStatus =
      (stop['stopStatus']?.toString() ?? '').trim().toUpperCase();
  final String orderStatus =
      (stop['orderStatus']?.toString() ?? '').trim().toUpperCase();
  if (isIncidentSkippedStop(stopStatus, orderStatus)) return true;

  final String status = (stop['status']?.toString() ?? '').trim().toUpperCase();
  const Set<String> doneDisplay = {
    'DA LAY HANG',
    'ĐÃ LẤY HÀNG',
    'LẤY THẤT BẠI',
    'DA GIAO',
    'ĐÃ GIAO',
    'GIAO THẤT BẠI',
    'THẤT BẠI',
    'THAT BAI',
    'ĐÃ HỦY',
    'ĐÃ BỎ QUA (LẤY THẤT BẠI)',
    'DỪNG DO SỰ CỐ',
    'ĐÃ HOÀN KHO',
    'ĐÃ HOÀN NGƯỜI GỬI',
    'ĐÃ NHẬN BÀN GIAO',
    'ĐÃ XUẤT BƯU CỤC',
    'ĐÃ TỚI KHO ĐÍCH',
    'COMPLETED',
  };
  return doneDisplay.contains(status);
}

const Set<String> kDirectExpressPostPickupStatuses = {
  'PICKED_UP',
  'ARRIVED_ORIGIN_FACILITY',
  'AT_HUB',
  'READY_FOR_DISPATCH',
  'IN_TRANSIT',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'COMPLETED',
  'DELIVERY_FAILED',
  'RETURNING',
  'RETURNED',
};

const Set<String> kDirectExpressUnpickedStatuses = {
  'CREATED',
  'READY_FOR_PICKUP',
  'PICKUP_ASSIGNED',
  'PICKING',
  'PICK_FAILED',
  'CANCELLED',
};

String _resolveMappedStopOrderKey(Map<String, dynamic> stop) {
  final oid = (stop['orderId']?.toString() ?? '').trim();
  if (oid.isNotEmpty) return oid;
  return (stop['orderCode']?.toString() ?? '').trim();
}

/// Trả về tập khóa đơn hàng xuất hiện ở cả điểm PICKUP lẫn điểm DELIVERY trên cùng chuyến (tuyến Hỏa tốc trực tiếp).
/// Với mọi tuyến gom ca / giao kho / trung chuyển, tập này LUÔN RỖNG (isEmpty == true).
Set<String> extractDirectExpressOrderKeys(List<Map<String, dynamic>> stops) {
  final Set<String> pickupKeys = {};
  final Set<String> directKeys = {};
  for (final s in stops) {
    if (s['isLinehaul'] == true) continue;
    final bool isPickup = s['stopType'] == 'PICKUP' || s['isPickup'] == true;
    if (isPickup) {
      final k = _resolveMappedStopOrderKey(s);
      if (k.isNotEmpty) pickupKeys.add(k);
    }
  }
  if (pickupKeys.isEmpty) return directKeys;
  for (final s in stops) {
    if (s['isLinehaul'] == true) continue;
    final bool isPickup = s['stopType'] == 'PICKUP' || s['isPickup'] == true;
    if (!isPickup) {
      final k = _resolveMappedStopOrderKey(s);
      if (k.isNotEmpty && pickupKeys.contains(k)) {
        directKeys.add(k);
      }
    }
  }
  return directKeys;
}

bool isDirectExpressMappedStops(List<Map<String, dynamic>> stops) {
  return extractDirectExpressOrderKeys(stops).isNotEmpty;
}

bool isPickupOrderHandedOver(String? orderStatus) {
  if (orderStatus == null || orderStatus.isEmpty) return false;
  return kPickupHandedOverOrderStatuses.contains(orderStatus.toUpperCase());
}

class PickupHandoverProgress {
  final int handedOverCount;
  final int requiredCount;
  final List<String> pendingOrderCodes;

  const PickupHandoverProgress({
    required this.handedOverCount,
    required this.requiredCount,
    required this.pendingOrderCodes,
  });

  bool get allHandedOver => requiredCount == 0 || handedOverCount >= requiredCount;
}

PickupHandoverProgress computePickupHandoverProgress(
  List<Map<String, dynamic>> stops,
) {
  int handedOver = 0;
  int required = 0;
  final List<String> pendingCodes = [];
  final Set<String> directExpressKeys = extractDirectExpressOrderKeys(stops);

  for (final stop in stops) {
    final bool isPickupStop =
        stop['stopType'] == 'PICKUP' || stop['isPickup'] == true;
    if (!isPickupStop) continue;

    final String rawStatus =
        (stop['orderStatus']?.toString() ?? '').trim().toUpperCase();
    final String stopStatus =
        (stop['stopStatus']?.toString() ?? '').trim().toUpperCase();
    final String displayStatus =
        (stop['status']?.toString() ?? '').trim().toUpperCase();
    final String orderKey = _resolveMappedStopOrderKey(stop);

    if (stopStatus == 'FAILED' ||
        isIncidentSkippedStop(stopStatus, rawStatus) ||
        displayStatus == kIncidentStopDisplayStatus ||
        displayStatus == 'LẤY THẤT BẠI' ||
        displayStatus == 'ĐÃ HỦY' ||
        kPickupExemptOrderStatuses.contains(rawStatus)) {
      continue;
    }

    // Cô lập Hỏa tốc: khi đã lấy xong ở Stop 1, trách nhiệm chuyển sang Stop 2 (không bắt nhập kho gốc)
    if (directExpressKeys.contains(orderKey) &&
        (stopStatus == 'COMPLETED' ||
            stopStatus == 'DEPARTED' ||
            displayStatus == 'ĐÃ LẤY HÀNG' ||
            kDirectExpressPostPickupStatuses.contains(rawStatus))) {
      continue;
    }

    required++;
    if (isPickupOrderHandedOver(rawStatus)) {
      handedOver++;
    } else {
      final String code = stop['orderCode']?.toString().trim() ?? '';
      if (code.isNotEmpty) {
        pendingCodes.add(code);
      } else {
        final String fallback = stop['title']?.toString().trim() ?? 'Đơn hàng';
        pendingCodes.add(fallback);
      }
    }
  }

  return PickupHandoverProgress(
    handedOverCount: handedOver,
    requiredCount: required,
    pendingOrderCodes: pendingCodes,
  );
}

class DeliveryReturnProgress {
  final int returnedCount;
  final int requiredCount;
  final List<String> pendingOrderCodes;

  const DeliveryReturnProgress({
    required this.returnedCount,
    required this.requiredCount,
    required this.pendingOrderCodes,
  });

  bool get allReturned => requiredCount == 0 || returnedCount >= requiredCount;
}

bool isExpressReturnToSenderStop(Map<String, dynamic> stop) {
  if (stop['isExpressReturnToSender'] == true) return true;
  if (stop['stopType'] != 'DELIVERY' || stop['facilityId'] != null) {
    return false;
  }
  final String addr = (stop['addressSnapshot'] ?? stop['address'] ?? '').toString();
  return isExpressReturnAddressSnapshot(addr);
}

DeliveryReturnProgress computeDeliveryReturnProgress(
  List<Map<String, dynamic>> stops,
) {
  int returned = 0;
  int required = 0;
  final List<String> pendingCodes = [];
  final Set<String> directExpressKeys = extractDirectExpressOrderKeys(stops);
  final Set<String> unpickedExpressKeys = {};
  final Set<String> expressReturnOrderKeys = {};

  if (directExpressKeys.isNotEmpty) {
    for (final s in stops) {
      final String k = _resolveMappedStopOrderKey(s);
      if (!directExpressKeys.contains(k)) continue;
      if (isExpressReturnToSenderStop(s)) {
        expressReturnOrderKeys.add(k);
        continue;
      }
      final bool isPickup = s['stopType'] == 'PICKUP' || s['isPickup'] == true;
      if (!isPickup) continue;
      final String pStopStatus = (s['stopStatus']?.toString() ?? '').trim().toUpperCase();
      final String pOrderStatus = (s['orderStatus']?.toString() ?? '').trim().toUpperCase();
      final String pDisplay = (s['status']?.toString() ?? '').trim().toUpperCase();
      if (pStopStatus == 'FAILED' ||
          pDisplay == 'LẤY THẤT BẠI' ||
          pOrderStatus == 'PICK_FAILED' ||
          (pStopStatus == 'SKIPPED' && kDirectExpressUnpickedStatuses.contains(pOrderStatus))) {
        unpickedExpressKeys.add(k);
      }
    }
  }

  for (final stop in stops) {
    final bool isPickupStop =
        stop['stopType'] == 'PICKUP' || stop['isPickup'] == true;
    if (isPickupStop || stop['isLinehaul'] == true) continue;

    final String rawOrderStatus =
        (stop['orderStatus']?.toString() ?? '').trim().toUpperCase();
    final String stopStatus =
        (stop['stopStatus']?.toString() ?? '').trim().toUpperCase();
    final String displayStatus =
        (stop['status']?.toString() ?? '').trim().toUpperCase();
    final String orderKey = _resolveMappedStopOrderKey(stop);

    // Miễn hoàn kho với đơn Hỏa tốc chưa từng lấy ở Stop 1
    if (directExpressKeys.contains(orderKey) &&
        (unpickedExpressKeys.contains(orderKey) ||
            rawOrderStatus == 'PICK_FAILED' ||
            (stopStatus == 'SKIPPED' &&
                kDirectExpressUnpickedStatuses.contains(rawOrderStatus)))) {
      continue;
    }

    // Cô lập Hỏa tốc (Direct Return): khi đơn đã chuyển sang Stop 3 hoàn trả trực tiếp Người gửi:
    // - Bỏ qua Stop 2 FAILED cũ (tránh bắt về kho nhầm).
    // - Chỉ bắt về kho nếu Stop 3 gặp sự cố INCIDENT_STOP (SKIPPED) giữa đường về.
    if (directExpressKeys.contains(orderKey) &&
        expressReturnOrderKeys.contains(orderKey)) {
      if (!isExpressReturnToSenderStop(stop)) continue;
      if (isIncidentSkippedStop(stopStatus, rawOrderStatus) ||
          displayStatus == kIncidentStopDisplayStatus) {
        required++;
        final String code = stop['orderCode']?.toString().trim() ?? '';
        pendingCodes.add(
          code.isNotEmpty
              ? code
              : (stop['title']?.toString().trim() ?? 'Đơn hàng'),
        );
        continue;
      }
      if (isDeliveryStopReturnedOrderStatus(stopStatus, rawOrderStatus)) {
        if (rawOrderStatus == 'RETURNED') continue;
        required++;
        returned++;
      }
      continue;
    }

    final bool isAlreadyReturned =
        isDeliveryStopReturnedOrderStatus(stopStatus, rawOrderStatus);

    if (isAlreadyReturned) {
      required++;
      returned++;
      continue;
    }

    if (rawOrderStatus == 'DELIVERED' ||
        rawOrderStatus == 'COMPLETED' ||
        rawOrderStatus == 'CANCELLED' ||
        ((stopStatus == 'COMPLETED' || stopStatus == 'DEPARTED') &&
            rawOrderStatus != 'DELIVERY_FAILED' &&
            rawOrderStatus != 'RETURNING' &&
            rawOrderStatus != 'RETURNED' &&
            rawOrderStatus != 'AT_HUB' &&
            rawOrderStatus != 'READY_FOR_DISPATCH')) {
      continue;
    }

    final bool isFailedOrIncidentOnTruck = stopStatus == 'FAILED' ||
        isIncidentSkippedStop(stopStatus, rawOrderStatus) ||
        displayStatus == kIncidentStopDisplayStatus ||
        displayStatus == 'GIAO THẤT BẠI' ||
        displayStatus == 'THẤT BẠI' ||
        displayStatus == 'THAT BAI' ||
        rawOrderStatus == 'DELIVERY_FAILED' ||
        rawOrderStatus == 'RETURNING';

    if (isFailedOrIncidentOnTruck) {
      required++;
      final String code = stop['orderCode']?.toString().trim() ?? '';
      pendingCodes.add(
        code.isNotEmpty
            ? code
            : (stop['title']?.toString().trim() ?? 'Đơn hàng'),
      );
    }
  }

  return DeliveryReturnProgress(
    returnedCount: returned,
    requiredCount: required,
    pendingOrderCodes: pendingCodes,
  );
}

class DriverFacilityInfo {
  final String? id;
  final String code;
  final String name;
  final String address;
  final LatLng? location;

  const DriverFacilityInfo({
    this.id,
    required this.code,
    required this.name,
    required this.address,
    this.location,
  });

  bool get hasValidLocation => location != null;
}

DriverFacilityInfo? _parseFacilityMap(dynamic raw) {
  if (raw is! Map) return null;
  final addrObj = raw['address'];
  final double? lat =
      double.tryParse((addrObj?['latitude'] ?? raw['latitude'])?.toString() ?? '');
  final double? lng =
      double.tryParse((addrObj?['longitude'] ?? raw['longitude'])?.toString() ?? '');
  final bool validCoords =
      lat != null && lng != null && lat.isFinite && lng.isFinite && lat != 0 && lng != 0;

  final String name = raw['facilityName']?.toString().trim() ?? '';
  final String code = raw['facilityCode']?.toString().trim() ?? '';
  final String addrLine = addrObj?['addressLine1']?.toString().trim() ?? '';
  if (name.isEmpty && code.isEmpty && !validCoords) return null;

  return DriverFacilityInfo(
    id: raw['id']?.toString(),
    code: code.isNotEmpty ? code : 'KHO',
    name: name.isNotEmpty ? name : 'Bưu cục quản lý',
    address: addrLine,
    location: validCoords ? LatLng(lat, lng) : null,
  );
}

dynamic _extractStopOrderObj(Map stop) {
  if (stop['order'] != null) return stop['order'];
  final shipment = stop['shipment'];
  if (shipment is Map) {
    final pkgs = shipment['shipmentPackages'];
    if (pkgs is List && pkgs.isNotEmpty && pkgs.first is Map) {
      final pkg = pkgs.first['package'];
      if (pkg is Map) return pkg['order'];
    }
  }
  return null;
}

DriverFacilityInfo? resolveManagingFacilityForRoute({
  required Map firstRoute,
  required List stopsRaw,
  required bool isPickupRoute,
}) {
  final List<DriverFacilityInfo> candidates = [];

  void addCandidate(dynamic raw) {
    final parsed = _parseFacilityMap(raw);
    if (parsed != null) candidates.add(parsed);
  }

  if (isPickupRoute) {
    for (final s in stopsRaw) {
      if (s is! Map) continue;
      final orderObj = _extractStopOrderObj(s);
      addCandidate(orderObj?['originFacility']);
    }
    addCandidate(firstRoute['endFacility']);
    addCandidate(firstRoute['startFacility']);
  } else {
    addCandidate(firstRoute['startFacility']);
    for (final s in stopsRaw) {
      if (s is! Map) continue;
      final orderObj = _extractStopOrderObj(s);
      addCandidate(orderObj?['destinationFacility']);
    }
    addCandidate(firstRoute['endFacility']);
  }

  for (final c in candidates) {
    if (c.hasValidLocation) return c;
  }
  return candidates.isNotEmpty ? candidates.first : null;
}

class DriverRouteMapResult {
  final List<Map<String, dynamic>> mappedStops;
  final bool isLinehaul;
  final bool isDirectExpress;
  final int loadedTotesCount;
  final List<String> loadedToteCodes;
  final int totalPkgCount;
  final DriverFacilityInfo? managingFacility;

  const DriverRouteMapResult({
    required this.mappedStops,
    required this.isLinehaul,
    this.isDirectExpress = false,
    required this.loadedTotesCount,
    required this.loadedToteCodes,
    required this.totalPkgCount,
    this.managingFacility,
  });
}

class _ToteAndPackages {
  final Set<String> toteCodes;
  final int totalPkgCount;
  final bool isLinehaul;

  const _ToteAndPackages({
    required this.toteCodes,
    required this.totalPkgCount,
    required this.isLinehaul,
  });
}

_ToteAndPackages _extractToteAndPackages(
  Map firstRoute,
  List stopsRaw,
  bool isLinehaulDriverProfile,
) {
  final Set<String> allToteCodes = {};
  int totalPkgCount = 0;

  final String routeCodeUpper =
      (firstRoute['routeCode']?.toString() ?? '').trim().toUpperCase();
  final bool hasLinehaulRouteCode = routeCodeUpper.startsWith('RT-LH-');

  bool hasLinehaulShipmentCode = false;
  final routeShipmentsCheck = firstRoute['shipments'] as List?;
  if (routeShipmentsCheck != null) {
    for (final sh in routeShipmentsCheck) {
      final code = (sh?['shipmentCode']?.toString() ?? '').trim().toUpperCase();
      if (code.startsWith('SHP-LH-')) {
        hasLinehaulShipmentCode = true;
        break;
      }
    }
  }
  if (!hasLinehaulShipmentCode) {
    for (final s in stopsRaw) {
      final code =
          (s?['shipment']?['shipmentCode']?.toString() ?? '').trim().toUpperCase();
      if (code.startsWith('SHP-LH-')) {
        hasLinehaulShipmentCode = true;
        break;
      }
    }
  }

  final bool hasFacilityOrHubStop = stopsRaw.any((s) {
    final st = (s?['stopType']?.toString() ?? '').trim().toUpperCase();
    return st == 'HUB' || s?['facilityId'] != null || s?['facility'] != null;
  });

  // Chuyến có điểm dừng khách hàng Last-Mile (PICKUP/DELIVERY không gắn facility/HUB)
  // KHÔNG bao giờ bị ép thành Linehaul chỉ vì hồ sơ tài xế có LINEHAUL_TRANSFER
  // hoặc vì đơn hàng đó đã từng có WarehouseScan phân loại vào sọt.
  final bool isExplicitLastMileCustomerRoute = stopsRaw.isNotEmpty &&
      !hasLinehaulRouteCode &&
      !hasLinehaulShipmentCode &&
      stopsRaw.every((s) {
        final st = (s?['stopType']?.toString() ?? '').trim().toUpperCase();
        final bool hasFacility = s?['facilityId'] != null || s?['facility'] != null;
        return !hasFacility && (st == 'PICKUP' || st == 'DELIVERY');
      });

  final bool hasExplicitLinehaulSignal =
      hasLinehaulRouteCode || hasLinehaulShipmentCode || hasFacilityOrHubStop;

  bool isLinehaul = false;

  // 1. Accumulate from firstRoute shipments
  final routeShipments = firstRoute['shipments'] as List?;
  if (routeShipments != null) {
    for (final sh in routeShipments) {
      final pkgs = sh['shipmentPackages'] as List?;
      if (pkgs != null) totalPkgCount += pkgs.length;
      final scans = sh['warehouseScans'] as List?;
      if (scans != null) {
        for (final scan in scans) {
          final tote = scan['toteBag'];
          final toteStatus = (tote?['status']?.toString() ?? '').trim().toUpperCase();
          if (tote != null && tote['toteCode'] != null && toteStatus != 'OPEN') {
            allToteCodes.add(tote['toteCode'].toString());
          }
        }
      }
    }
  }

  // 2. Accumulate from stop shipments
  for (final s in stopsRaw) {
    final shipment = s['shipment'];
    if (shipment != null) {
      final pkgs = shipment['shipmentPackages'] as List?;
      if (pkgs != null && pkgs.length > totalPkgCount) {
        totalPkgCount = pkgs.length;
      }
      final scans = shipment['warehouseScans'] as List?;
      if (scans != null) {
        for (final scan in scans) {
          final tote = scan['toteBag'];
          final toteStatus = (tote?['status']?.toString() ?? '').trim().toUpperCase();
          if (tote != null && tote['toteCode'] != null && toteStatus != 'OPEN') {
            allToteCodes.add(tote['toteCode'].toString());
          }
        }
      }
    }
  }

  if (isExplicitLastMileCustomerRoute) {
    isLinehaul = false;
  } else if (hasExplicitLinehaulSignal || allToteCodes.isNotEmpty) {
    isLinehaul = true;
  }

  return _ToteAndPackages(
    toteCodes: allToteCodes,
    totalPkgCount: totalPkgCount,
    isLinehaul: isLinehaul,
  );
}

class _StopMoney {
  final DriverStopPaymentBreakdown breakdown;

  const _StopMoney({required this.breakdown});

  String get feePayer => breakdown.feePayer;
  num get codAmount => breakdown.codAmount;
  num get shippingFee => breakdown.shippingFee;
  bool get isReceiverPayFee => breakdown.isReceiverPayFee;
  num get totalToCollect => breakdown.totalToCollect;
}

_StopMoney _resolveStopMoney(
  dynamic firstOrder,
  dynamic stop,
  dynamic stopType,
) {
  final paymentInfo = firstOrder?['payment'] ?? stop['payment'];
  final num codAmount = num.tryParse(paymentInfo?['finalCodAmount']?.toString() ?? firstOrder?['estimatedCodAmount']?.toString() ?? firstOrder?['codAmount']?.toString() ?? stop['estimatedCodAmount']?.toString() ?? stop['codAmount']?.toString() ?? '0') ?? 0;
  final num baseFee = num.tryParse(paymentInfo?['finalShippingFee']?.toString() ?? firstOrder?['estimatedShippingFee']?.toString() ?? firstOrder?['estimatedTotalAmount']?.toString() ?? firstOrder?['shippingFee']?.toString() ?? stop['estimatedShippingFee']?.toString() ?? stop['shippingFee']?.toString() ?? '0') ?? 0;
  final num insuranceFee = num.tryParse(paymentInfo?['finalInsuranceFee']?.toString() ?? firstOrder?['estimatedInsuranceFee']?.toString() ?? firstOrder?['insuranceFee']?.toString() ?? stop['estimatedInsuranceFee']?.toString() ?? stop['insuranceFee']?.toString() ?? '0') ?? 0;
  final num shippingFee = (baseFee + insuranceFee) > 0 ? (baseFee + insuranceFee) : (baseFee > 0 ? baseFee : AppConstants.defaultShippingFee);

  final breakdown = resolveDriverStopPayment(
    firstOrder: firstOrder,
    stop: stop,
    stopType: (stopType ?? 'DELIVERY').toString(),
    codAmount: codAmount,
    shippingFee: shippingFee,
    enableDriverCashCollection: AppFeatureFlags.enableMobileDriverCashCollection,
  );

  return _StopMoney(breakdown: breakdown);
}

bool _resolveIsDispatched(
  List? transfers,
  String rawShipmentStatus,
  String rawStopStatus,
) {
  bool isDispatched = false;
  if (transfers != null && transfers.isNotEmpty) {
    if (transfers.any((t) => t['status'] == 'IN_TRANSIT' || t['status'] == 'ARRIVED' || t['status'] == 'COMPLETED')) {
      isDispatched = true;
    }
  }
  if (!isDispatched && (rawShipmentStatus == 'IN_TRANSIT' || rawShipmentStatus == 'AT_HUB' || rawShipmentStatus == 'ARRIVED_DEST_FACILITY' || rawShipmentStatus == 'DELIVERED')) {
    isDispatched = true;
  }
  if (!isDispatched && (rawStopStatus == 'DEPARTED' || rawStopStatus == 'COMPLETED')) {
    isDispatched = true;
  }
  return isDispatched;
}

class _StopStatus {
  final bool isCompleted;
  final String displayStatus;
  final bool isActive;

  const _StopStatus({
    required this.isCompleted,
    required this.displayStatus,
    required this.isActive,
  });
}

_StopStatus _resolveLinehaulStatus({
  required bool isFirstStop,
  required bool isIntermediateStop,
  required String rawStopStatus,
  required String rawShipmentStatus,
  required bool isDispatched,
  required List? transfers,
  required List stopsRaw,
  required int prevLoadedTotesCount,
}) {
  bool isCompleted = false;
  String displayStatus = 'CHỜ THỰC HIỆN';
  bool isActive = false;

  if (isFirstStop) {
    if (rawStopStatus == 'DEPARTED' || rawStopStatus == 'COMPLETED' || isDispatched) {
      isCompleted = true;
      displayStatus = 'ĐÃ XUẤT BƯU CỤC';
      isActive = false;
    } else {
      isCompleted = false;
      displayStatus = prevLoadedTotesCount > 0 ? 'ĐÃ BỐC $prevLoadedTotesCount THÙNG' : 'CHỜ BỐC HÀNG';
      isActive = true;
    }
  } else if (isIntermediateStop) {
    if (rawStopStatus == 'DEPARTED' || rawStopStatus == 'COMPLETED') {
      isCompleted = true;
      displayStatus = 'ĐÃ BỐC & RỜI TRẠM GHÉ';
      isActive = false;
    } else if (rawStopStatus == 'ARRIVED' || rawStopStatus == 'IN_PROGRESS') {
      isCompleted = false;
      displayStatus = 'ĐANG BỐC HÀNG TẠI TRẠM';
      isActive = true;
    } else if (isDispatched) {
      isCompleted = false;
      displayStatus = 'ĐANG THỰC HIỆN';
      isActive = true;
    } else {
      isCompleted = false;
      displayStatus = 'CHỜ THỰC HIỆN';
      isActive = false;
    }
  } else {
    // Last Destination Stop
    final bool isDestInbounded = rawShipmentStatus == 'AT_HUB' ||
        rawShipmentStatus == 'ARRIVED_DEST_FACILITY' ||
        rawShipmentStatus == 'DELIVERED' ||
        rawStopStatus == 'COMPLETED' ||
        rawStopStatus == 'DEPARTED' ||
        (transfers != null && transfers.any((t) => t['status'] == 'COMPLETED'));
    if (isDestInbounded) {
      isCompleted = true;
      displayStatus = 'ĐÃ TỚI KHO ĐÍCH';
      isActive = false;
    } else {
      final bool prevStopsDone = (stopsRaw.length > 2)
          ? stopsRaw
              .sublist(1, stopsRaw.length - 1)
              .every((s) => s['status'] == 'DEPARTED' || s['status'] == 'COMPLETED')
          : isDispatched;
      if (prevStopsDone && isDispatched) {
        isCompleted = false;
        displayStatus = 'ĐANG THỰC HIỆN';
        isActive = true;
      } else {
        isCompleted = false;
        displayStatus = 'CHỜ THỰC HIỆN';
        isActive = false;
      }
    }
  }

  return _StopStatus(
    isCompleted: isCompleted,
    displayStatus: displayStatus,
    isActive: isActive,
  );
}

class _LastMileStatus {
  final bool isCompleted;
  final String displayStatus;
  final bool isActive;
  final bool foundActiveIncomplete;

  const _LastMileStatus({
    required this.isCompleted,
    required this.displayStatus,
    required this.isActive,
    required this.foundActiveIncomplete,
  });
}

enum StopCallDisabledReason {
  notActive,
  missingPhone,
  linehaulHidden,
}

class StopCallTarget {
  final String displayName;
  final String? normalizedPhone;
  final String? formattedPhone;
  final bool isVisible;
  final bool canCall;
  final StopCallDisabledReason? disabledReason;

  const StopCallTarget({
    required this.displayName,
    this.normalizedPhone,
    this.formattedPhone,
    required this.isVisible,
    required this.canCall,
    this.disabledReason,
  });
}

String? _firstNonEmptyString(List<dynamic> candidates) {
  for (final candidate in candidates) {
    final String trimmed = candidate?.toString().trim() ?? '';
    if (trimmed.isNotEmpty && trimmed.toUpperCase() != 'N/A') {
      return trimmed;
    }
  }
  return null;
}

String? _stripTrailingPhoneInParens(String? raw) {
  if (raw == null) return null;
  final String trimmed = raw.trim();
  if (trimmed.isEmpty) return null;
  final String stripped =
      trimmed.replaceFirst(RegExp(r'\s*\([+\d\s\-().]+\)\s*$'), '').trim();
  return stripped.isNotEmpty ? stripped : trimmed;
}

/// Single source of truth for whether a Last-Mile stop is in a terminal state,
/// returning its canonical Vietnamese display label when terminal or `null` otherwise.
String? _resolveLastMileTerminalDisplayStatus({
  required String stopType,
  required String rawStopStatus,
  required String rawOrderStatus,
  bool isExpressReturnStop = false,
  bool isExpressHandoffStop = false,
}) {
  if (isExpressReturnStop) {
    if (rawOrderStatus == 'CANCELLED') {
      return 'ĐÃ HỦY';
    }
    if (isIncidentSkippedStop(rawStopStatus, rawOrderStatus)) {
      return kIncidentStopDisplayStatus;
    }
    if (rawStopStatus == 'DEPARTED' &&
        (rawOrderStatus == 'AT_HUB' || rawOrderStatus == 'READY_FOR_DISPATCH')) {
      return 'ĐÃ HOÀN KHO';
    }
    if (rawStopStatus == 'COMPLETED' ||
        rawStopStatus == 'DEPARTED' ||
        rawOrderStatus == 'RETURNED') {
      return 'ĐÃ HOÀN NGƯỜI GỬI';
    }
    return null;
  }

  if (isExpressHandoffStop) {
    if (rawOrderStatus == 'CANCELLED') {
      return 'ĐÃ HỦY';
    }
    if (isIncidentSkippedStop(rawStopStatus, rawOrderStatus)) {
      return kIncidentStopDisplayStatus;
    }
    if (rawStopStatus == 'COMPLETED' || rawStopStatus == 'DEPARTED') {
      return 'ĐÃ NHẬN BÀN GIAO';
    }
    return null;
  }

  if (stopType == 'PICKUP') {
    if (rawOrderStatus == 'CANCELLED') {
      return 'ĐÃ HỦY';
    }
    if (rawStopStatus == 'FAILED' || rawOrderStatus == 'PICK_FAILED') {
      return 'LẤY THẤT BẠI';
    }
    if (isIncidentSkippedStop(rawStopStatus, rawOrderStatus)) {
      return kIncidentStopDisplayStatus;
    }
    if (rawStopStatus == 'COMPLETED' ||
        rawStopStatus == 'DEPARTED' ||
        rawOrderStatus == 'PICKED_UP' ||
        isPickupOrderHandedOver(rawOrderStatus)) {
      return 'ĐÃ LẤY HÀNG';
    }
    return null;
  }

  if (rawOrderStatus == 'CANCELLED') {
    return 'ĐÃ HỦY';
  }
  if (rawStopStatus == 'FAILED' ||
      rawOrderStatus == 'DELIVERY_FAILED' ||
      rawOrderStatus == 'RETURNING' ||
      rawOrderStatus == 'RETURNED') {
    return 'GIAO THẤT BẠI';
  }
  if (rawStopStatus == 'SKIPPED' && rawOrderStatus == 'PICK_FAILED') {
    return 'ĐÃ BỎ QUA (LẤY THẤT BẠI)';
  }
  if (isIncidentSkippedStop(rawStopStatus, rawOrderStatus)) {
    return kIncidentStopDisplayStatus;
  }
  if (rawStopStatus == 'DEPARTED' &&
      (rawOrderStatus == 'AT_HUB' || rawOrderStatus == 'READY_FOR_DISPATCH')) {
    return 'ĐÃ HOÀN KHO';
  }
  if (rawStopStatus == 'COMPLETED' ||
      rawStopStatus == 'DEPARTED' ||
      rawOrderStatus == 'DELIVERED' ||
      rawOrderStatus == 'COMPLETED') {
    return 'ĐÃ GIAO';
  }
  return null;
}

/// Checks whether a mapped stop is already in a terminal state (picked up,
/// delivered, failed, skipped, cancelled, returned, etc.).
bool isTerminalStop(Map<String, dynamic> stop) {
  if (isStopCompletedOrStopped(stop)) return true;
  final String stopType = (stop['stopType']?.toString() ??
          (stop['isPickup'] == true ? 'PICKUP' : 'DELIVERY'))
      .trim()
      .toUpperCase();
  final String rawStopStatus =
      (stop['stopStatus']?.toString() ?? '').trim().toUpperCase();
  final String rawOrderStatus =
      (stop['orderStatus']?.toString() ?? '').trim().toUpperCase();
  final bool isExpressReturn = isExpressReturnToSenderStop(stop);
  final bool isExpressHandoff = stop['isExpressDriverHandoff'] == true ||
      (stopType == 'PICKUP' &&
          stop['facilityId'] == null &&
          isExpressHandoffAddressSnapshot(
            (stop['addressSnapshot'] ?? stop['address'] ?? '').toString(),
          ));

  return _resolveLastMileTerminalDisplayStatus(
        stopType: stopType,
        rawStopStatus: rawStopStatus,
        rawOrderStatus: rawOrderStatus,
        isExpressReturnStop: isExpressReturn,
        isExpressHandoffStop: isExpressHandoff,
      ) !=
      null;
}

int _stopSequenceOrder(Map<String, dynamic> stop, int fallbackPos) {
  final int? seq = int.tryParse(stop['sequence']?.toString() ?? '');
  if (seq != null) return seq;
  final int? idx = int.tryParse(stop['index']?.toString() ?? '');
  if (idx != null) return idx;
  return fallbackPos + 1;
}

/// Returns the list index of the first non-terminal stop ordered by `sequence`,
/// or `null` when the route has not started or every stop is already terminal.
int? findCurrentActiveStopIndex(
  List<Map<String, dynamic>> stops, {
  bool isRouteStarted = true,
}) {
  if (!isRouteStarted || stops.isEmpty) return null;

  final List<int> orderedIndices = List<int>.generate(stops.length, (i) => i);
  orderedIndices.sort((a, b) {
    final int seqCmp = _stopSequenceOrder(stops[a], a)
        .compareTo(_stopSequenceOrder(stops[b], b));
    if (seqCmp != 0) return seqCmp;
    return a.compareTo(b);
  });

  for (final int i in orderedIndices) {
    if (!isTerminalStop(stops[i])) {
      return i;
    }
  }
  return null;
}

/// Synchronizes `isActive` and display `status` across a list of Last-Mile stops
/// using the exact same rules as `_resolveLastMileStatus`.
void syncActiveStopInList(
  List<Map<String, dynamic>> stops, {
  bool isRouteStarted = true,
}) {
  final int? activeIndex = findCurrentActiveStopIndex(
    stops,
    isRouteStarted: isRouteStarted,
  );

  for (int i = 0; i < stops.length; i++) {
    final Map<String, dynamic> stop = stops[i];
    if (isTerminalStop(stop)) {
      stop['isActive'] = false;
      continue;
    }
    if (!isRouteStarted) {
      final bool isPickup =
          stop['stopType']?.toString().toUpperCase() == 'PICKUP' ||
              stop['isPickup'] == true;
      stop['isActive'] = false;
      stop['status'] = isPickup ? 'CHỜ XÁC NHẬN' : 'CHỜ QUÉT NHẬN';
      continue;
    }
    if (i == activeIndex) {
      stop['isActive'] = true;
      stop['status'] = 'ĐANG THỰC HIỆN';
    } else {
      stop['isActive'] = false;
      stop['status'] = 'TIẾP THEO';
    }
  }
}

/// Resolves whether the call button is visible and enabled for a stop card,
/// along with the target contact name and normalized/formatted Vietnam phone.
StopCallTarget resolveStopCallTarget(Map<String, dynamic> stop) {
  final String stopType = (stop['stopType']?.toString() ??
          (stop['isPickup'] == true ? 'PICKUP' : 'DELIVERY'))
      .trim()
      .toUpperCase();
  final bool isLinehaul = stop['isLinehaul'] == true ||
      stopType == 'HUB' ||
      stop['facilityId'] != null;

  if (isLinehaul) {
    return const StopCallTarget(
      displayName: '',
      isVisible: false,
      canCall: false,
      disabledReason: StopCallDisabledReason.linehaulHidden,
    );
  }

  final bool isPickup = stopType == 'PICKUP' || stop['isPickup'] == true;
  final bool isExpressReturn = isExpressReturnToSenderStop(stop);
  final bool isExpressHandoff = stop['isExpressDriverHandoff'] == true ||
      (isPickup &&
          stop['facilityId'] == null &&
          isExpressHandoffAddressSnapshot(
            (stop['addressSnapshot'] ?? stop['address'] ?? '').toString(),
          ));

  String? rawPhone;
  String displayName;
  if (isExpressHandoff) {
    rawPhone = _firstNonEmptyString([stop['contactPhone']]);
    displayName =
        _firstNonEmptyString([stop['contactName']]) ?? 'Tài xế bàn giao';
  } else if (isPickup || isExpressReturn) {
    rawPhone = _firstNonEmptyString([stop['contactPhone'], stop['senderPhone']]);
    displayName =
        _firstNonEmptyString([stop['contactName'], stop['senderName']]) ??
            'Người gửi';
  } else {
    rawPhone =
        _firstNonEmptyString([stop['contactPhone'], stop['receiverPhone']]);
    displayName = _firstNonEmptyString([
          stop['contactName'],
          stop['receiverNameRaw'],
          _stripTrailingPhoneInParens(stop['receiverName']?.toString()),
        ]) ??
        'Người nhận';
  }

  final String? normalizedPhone =
      PhoneCallService.normalizeVietnamPhone(rawPhone);
  final String? formattedPhone = normalizedPhone != null
      ? PhoneCallService.formatVietnamPhone(normalizedPhone)
      : null;

  final bool isCurrentlyActive =
      stop['isActive'] == true && !isTerminalStop(stop);

  if (!isCurrentlyActive) {
    return StopCallTarget(
      displayName: displayName,
      normalizedPhone: normalizedPhone,
      formattedPhone: formattedPhone,
      isVisible: true,
      canCall: false,
      disabledReason: StopCallDisabledReason.notActive,
    );
  }

  if (normalizedPhone == null) {
    return StopCallTarget(
      displayName: displayName,
      normalizedPhone: null,
      formattedPhone: null,
      isVisible: true,
      canCall: false,
      disabledReason: StopCallDisabledReason.missingPhone,
    );
  }

  return StopCallTarget(
    displayName: displayName,
    normalizedPhone: normalizedPhone,
    formattedPhone: formattedPhone,
    isVisible: true,
    canCall: true,
    disabledReason: null,
  );
}

_LastMileStatus _resolveLastMileStatus({
  required dynamic stopType,
  required String rawStopStatus,
  required String rawOrderStatus,
  required bool isRouteStarted,
  required bool foundActiveIncomplete,
  bool isExpressReturnStop = false,
  bool isExpressHandoffStop = false,
}) {
  final String normalizedType =
      (stopType?.toString() ?? 'DELIVERY').trim().toUpperCase();
  final String? terminalDisplay = _resolveLastMileTerminalDisplayStatus(
    stopType: normalizedType,
    rawStopStatus: rawStopStatus,
    rawOrderStatus: rawOrderStatus,
    isExpressReturnStop: isExpressReturnStop,
    isExpressHandoffStop: isExpressHandoffStop,
  );

  bool isCompleted = terminalDisplay != null;
  String displayStatus = terminalDisplay ?? 'CHỜ THỰC HIỆN';
  bool isActive = false;

  if (!isCompleted) {
    if (!isRouteStarted) {
      displayStatus =
          (normalizedType == 'PICKUP') ? 'CHỜ XÁC NHẬN' : 'CHỜ QUÉT NHẬN';
      isActive = false;
    } else if (!foundActiveIncomplete) {
      displayStatus = 'ĐANG THỰC HIỆN';
      isActive = true;
      foundActiveIncomplete = true;
    } else {
      displayStatus = 'TIẾP THEO';
      isActive = false;
    }
  }

  return _LastMileStatus(
    isCompleted: isCompleted,
    displayStatus: displayStatus,
    isActive: isActive,
    foundActiveIncomplete: foundActiveIncomplete,
  );
}

DriverRouteMapResult mapRouteToStops({
  required Map firstRoute,
  required List stopsRaw,
  required bool isLinehaulDriverProfile,
  required bool isRouteStarted,
  required int prevLoadedTotesCount,
}) {
  final extracted = _extractToteAndPackages(
    firstRoute,
    stopsRaw,
    isLinehaulDriverProfile,
  );
  final Set<String> allToteCodes = extracted.toteCodes;
  final int totalPkgCount = extracted.totalPkgCount;
  final bool isLinehaul = extracted.isLinehaul;

  final int loadedTotesCount = allToteCodes.length;
  final List<String> loadedToteCodes = allToteCodes.toList();

  final List<Map<String, dynamic>> mappedStops = [];
  bool foundActiveIncomplete = false;
  for (int i = 0; i < stopsRaw.length; i++) {
    try {
      final stop = stopsRaw[i];
      final stopType = stop['stopType'] ?? 'DELIVERY';
      final facilityObj = stop['facility'];
      final String address = (facilityObj != null && facilityObj['facilityName'] != null)
          ? '${facilityObj['facilityName']}${facilityObj['address'] != null && facilityObj['address']['addressLine1'] != null ? " - ${facilityObj['address']['addressLine1']}" : ""}'
          : (stop['addressSnapshot'] ??
              stop['addressLine1'] ??
              stop['address'] ??
              'Địa điểm giao nhận Việt Nam');
      final shipmentId = stop['shipmentId'];
      final double lat = double.tryParse(stop['latitude']?.toString() ?? facilityObj?['address']?['latitude']?.toString() ?? '') ?? (10.762 + i * 0.004);
      final double lng = double.tryParse(stop['longitude']?.toString() ?? facilityObj?['address']?['longitude']?.toString() ?? '') ?? (106.682 + i * 0.004);

      dynamic firstOrder;
      try {
        final shipment = stop['shipment'];
        if (shipment != null) {
          final pkgs = shipment['shipmentPackages'];
          if (pkgs is List && pkgs.isNotEmpty) {
            final firstPkg = pkgs.first;
            if (firstPkg != null && firstPkg['package'] != null) {
              firstOrder = firstPkg['package']['order'];
            }
          }
          firstOrder ??= shipment['order'];
        }
        firstOrder ??= stop['order'];
      } catch (_) {}

      final String? shipmentIdStr = shipmentId?.toString();
      final String orderCode = firstOrder?['orderCode']?.toString() ??
          stop['shipment']?['trackingNumber']?.toString() ??
          stop['shipment']?['shipmentCode']?.toString() ??
          (shipmentIdStr != null
              ? 'SHP-${(shipmentIdStr.length >= 8 ? shipmentIdStr.substring(0, 8) : shipmentIdStr).toUpperCase()}'
              : 'ORD-66266482-0${i + 1}');
      final String receiverName = firstOrder?['receiverName']?.toString() ??
          stop['receiverName']?.toString() ??
          (facilityObj?['facilityName'] != null ? 'Bưu cục: ${facilityObj['facilityName']}' : 'Chuyến xe trung chuyển');
      final String receiverPhone = firstOrder?['receiverPhone']?.toString() ?? stop['receiverPhone']?.toString() ?? '';
      final String orderId = (firstOrder?['id'] ?? stop['orderId'] ?? '').toString();
      final money = _resolveStopMoney(firstOrder, stop, stopType);
      final String feePayer = money.feePayer;
      final num codAmount = money.codAmount;
      final num shippingFee = money.shippingFee;
      final bool isReceiverPayFee = money.isReceiverPayFee;
      final num totalToCollect = money.totalToCollect;
      final paymentBreakdown = money.breakdown;
      final String rawStopStatus = (stop['status']?.toString() ?? '').toUpperCase();
      final String rawOrderStatus = (firstOrder?['status']?.toString() ?? '').toUpperCase();
      final shipmentObj = stop['shipment'];
      final String rawShipmentStatus = (shipmentObj?['status']?.toString() ?? '').toUpperCase();
      final transfers = shipmentObj?['shipmentTransfers'] as List?;

      final bool isDispatched = _resolveIsDispatched(transfers, rawShipmentStatus, rawStopStatus);

      final bool isFirstStop = (i == 0);
      final bool isLastStop = (i == stopsRaw.length - 1);
      final bool isIntermediateStop = !isFirstStop && !isLastStop;

      bool isCompleted = false;
      String displayStatus = 'CHỜ THỰC HIỆN';
      bool isActive = false;

      final bool isExpressReturnStop =
          stopType == 'DELIVERY' &&
          stop['facilityId'] == null &&
          isExpressReturnAddressSnapshot(address);
      final bool isExpressHandoffStop =
          stopType == 'PICKUP' &&
          stop['facilityId'] == null &&
          isExpressHandoffAddressSnapshot(address);
      final String serviceCodeStr =
          (firstOrder?['service']?['serviceCode']?.toString() ?? '').trim().toUpperCase();
      final bool isExpressOrder = serviceCodeStr == 'EXPRESS';

      final String customerName = _firstNonEmptyString([
            firstOrder?['senderName'],
            stop['senderName'],
            firstOrder?['customer']?['fullName'],
            firstOrder?['customer']?['companyName'],
          ]) ??
          '';
      final String customerPhone = _firstNonEmptyString([
            firstOrder?['senderPhone'],
            stop['senderPhone'],
            firstOrder?['customer']?['phone'],
          ]) ??
          '';
      final int stopSequence =
          int.tryParse(stop['sequence']?.toString() ?? '') ?? (i + 1);
      final String? resolvedContactName = isLinehaul
          ? null
          : _firstNonEmptyString([
              stop['contactName'],
              if (stopType == 'PICKUP' || isExpressReturnStop)
                customerName
              else if (!isExpressHandoffStop)
                receiverName,
            ]);
      final String? resolvedContactPhone = isLinehaul
          ? null
          : _firstNonEmptyString([
              stop['contactPhone'],
              if (stopType == 'PICKUP' || isExpressReturnStop)
                customerPhone
              else if (!isExpressHandoffStop)
                receiverPhone,
            ]);
      final String displayPersonName = isExpressReturnStop
          ? (customerName.isNotEmpty
              ? (customerPhone.isNotEmpty ? '$customerName ($customerPhone)' : customerName)
              : 'Người gửi ($orderCode)')
          : isExpressHandoffStop
              ? address.replaceFirst(kExpressHandoffStopPrefix, '').trim()
              : (receiverPhone.isNotEmpty ? '$receiverName ($receiverPhone)' : receiverName);

      if (isLinehaul) {
        final stopStatus = _resolveLinehaulStatus(
          isFirstStop: isFirstStop,
          isIntermediateStop: isIntermediateStop,
          rawStopStatus: rawStopStatus,
          rawShipmentStatus: rawShipmentStatus,
          isDispatched: isDispatched,
          transfers: transfers,
          stopsRaw: stopsRaw,
          prevLoadedTotesCount: prevLoadedTotesCount,
        );
        isCompleted = stopStatus.isCompleted;
        displayStatus = stopStatus.displayStatus;
        isActive = stopStatus.isActive;
      } else {
        final stopStatus = _resolveLastMileStatus(
          stopType: stopType,
          rawStopStatus: rawStopStatus,
          rawOrderStatus: rawOrderStatus,
          isRouteStarted: isRouteStarted,
          foundActiveIncomplete: foundActiveIncomplete,
          isExpressReturnStop: isExpressReturnStop,
          isExpressHandoffStop: isExpressHandoffStop,
        );
        isCompleted = stopStatus.isCompleted;
        displayStatus = stopStatus.displayStatus;
        isActive = stopStatus.isActive;
        foundActiveIncomplete = stopStatus.foundActiveIncomplete;
      }

      final String stopTitle = isLinehaul
          ? (isFirstStop
              ? 'Điểm xuất thùng trung chuyển'
              : isIntermediateStop
                  ? 'Điểm ghé trung chuyển (Bốc thêm hàng)'
                  : 'Điểm giao thùng kho đích')
          : (isExpressReturnStop
              ? 'Điểm hoàn trả Người gửi'
              : isExpressHandoffStop
                  ? 'Nhận bàn giao từ tài xế'
                  : (stopType == 'PICKUP' ? 'Điểm lấy hàng' : 'Điểm giao hàng'));

      mappedStops.add({
        'index': i + 1,
        'sequence': stopSequence,
        'id': stop['id'] ?? '$i',
        'facilityId': stop['facilityId'],
        'shipmentId': shipmentId,
        'orderId': orderId.isNotEmpty ? orderId : null,
        'orderCode': orderCode,
        'receiverName': displayPersonName,
        'receiverNameRaw': receiverName,
        'receiverPhone': receiverPhone,
        'senderName': customerName,
        'senderPhone': customerPhone,
        'contactName': resolvedContactName,
        'contactPhone': resolvedContactPhone,
        'serviceCode': serviceCodeStr,
        'isExpressOrder': isExpressOrder,
        'isExpressReturnToSender': isExpressReturnStop,
        'isExpressDriverHandoff': isExpressHandoffStop,
        'addressSnapshot': address,
        'codAmount': codAmount,
        'shippingFee': shippingFee,
        'feePayer': feePayer,
        'isReceiverPayFee': isReceiverPayFee,
        'totalToCollect': totalToCollect,
        'shippingPaymentTiming': paymentBreakdown.shippingPaymentTiming,
        'shippingPaymentStatus': paymentBreakdown.shippingPaymentStatus,
        'codCollectionStatus': paymentBreakdown.codCollectionStatus,
        'shippingCollectionStatus': paymentBreakdown.shippingCollectionStatus,
        'pickupShippingToCollect': paymentBreakdown.pickupShippingToCollect,
        'deliveryCodToCollect': paymentBreakdown.deliveryCodToCollect,
        'deliveryShippingToCollect': paymentBreakdown.deliveryShippingToCollect,
        'totalDeliveryToCollect': paymentBreakdown.totalDeliveryToCollect,
        'requiresPickupCashCollection': paymentBreakdown.requiresPickupCashCollection,
        'isUnpaidPrepaidPlanA': paymentBreakdown.isUnpaidPrepaidPlanA,
        'isPickupOnlineSettled': paymentBreakdown.isPickupOnlineSettled,
        'requiresDeliveryCollection': paymentBreakdown.requiresDeliveryCollection,
        'isDeliveryOnlineSettled': paymentBreakdown.isDeliveryOnlineSettled,
        'expressReturnShippingFee': paymentBreakdown.expressReturnShippingFee,
        'outboundUnpaidAtReturn': paymentBreakdown.outboundUnpaidAtReturn,
        'totalExpressReturnToCollect': paymentBreakdown.totalExpressReturnToCollect,
        'stopType': stopType,
        'isPickup': (stopType == 'PICKUP'),
        'isFirstStop': isFirstStop,
        'isLastStop': isLastStop,
        'isIntermediate': isIntermediateStop,
        'title': stopTitle,
        'address': address,
        'latitude': lat,
        'longitude': lng,
        'packages': totalPkgCount > 0 ? totalPkgCount : 1,
        'loadedTotesCount': loadedTotesCount,
        'loadedTotes': loadedToteCodes,
        'isLinehaul': isLinehaul,
        'isDispatched': isDispatched,
        'eta': 'Chờ giao',
        'distance': 'Theo tuyến',
        'status': displayStatus,
        'stopStatus': rawStopStatus,
        'orderStatus': rawOrderStatus,
        'isActive': isActive,
        'isCheckedIn': isCompleted,
        'signature': null,
        'photo': null,
      });
    } catch (e) {
      debugPrint('[DriverDashboard] Loi khi map diem dung $i: $e');
    }
  }

  final bool isDirectExpress =
      !isLinehaul && isDirectExpressMappedStops(mappedStops);
  final bool isPickupRoute = mappedStops.isNotEmpty &&
      mappedStops.every((s) => s['stopType'] == 'PICKUP' || s['isPickup'] == true);
  final managingFacility = resolveManagingFacilityForRoute(
    firstRoute: firstRoute,
    stopsRaw: stopsRaw,
    isPickupRoute: isPickupRoute && !isLinehaul,
  );

  return DriverRouteMapResult(
    mappedStops: mappedStops,
    isLinehaul: isLinehaul,
    isDirectExpress: isDirectExpress,
    loadedTotesCount: loadedTotesCount,
    loadedToteCodes: loadedToteCodes,
    totalPkgCount: totalPkgCount,
    managingFacility: managingFacility,
  );
}

/// Returns a stable identifier for a stop across periodic route refreshes.
String stopProgressKey(Map<String, dynamic> stop) {
  final orderCode = stop['orderCode']?.toString().trim() ?? '';
  final stopType = stop['stopType']?.toString().trim() ?? '';
  final id = stop['id']?.toString().trim() ?? '';
  if (id.isNotEmpty && orderCode.isNotEmpty) {
    return 'id:$id|order:$orderCode|$stopType';
  }
  if (id.isNotEmpty) return 'id:$id';
  return 'order:$orderCode|$stopType';
}

bool isStopTerminalForLocalDraft(Map<String, dynamic> stop) {
  if (stop['isCheckedIn'] == true) return true;
  final stopStatus = (stop['stopStatus'] ?? '').toString().toUpperCase();
  final orderStatus = (stop['orderStatus'] ?? '').toString().toUpperCase();
  if (isIncidentSkippedStop(stopStatus, orderStatus)) return true;
  if (const {
    'DELIVERED',
    'PICKED_UP',
    'PICK_FAILED',
    'DELIVERY_FAILED',
    'CANCELLED',
    'RETURNED',
    'COMPLETED',
  }.contains(orderStatus)) {
    return true;
  }
  final displayStatus = (stop['status'] ?? '').toString().toUpperCase();
  return const {
    'ĐÃ GIAO',
    'ĐÃ LẤY HÀNG',
    'LẤY THẤT BẠI',
    'GIAO THẤT BẠI',
    'THẤT BẠI',
    'THAT BAI',
    'ĐÃ HỦY',
    'ĐÃ BỎ QUA (LẤY THẤT BẠI)',
    'DỪNG DO SỰ CỐ',
    'ĐÃ HOÀN KHO',
    'ĐÃ HOÀN NGƯỜI GỬI',
    'ĐÃ NHẬN BÀN GIAO',
    'COMPLETED',
  }.contains(displayStatus);
}

void _applyProgressFields(
  Map<String, dynamic> target,
  Map<String, dynamic> source,
) {
  if (source['isQrVerified'] == true) {
    target['isQrVerified'] = true;
  }
  if (source['photo'] != null && source['photo'].toString().isNotEmpty) {
    target['photo'] = source['photo'];
  }
  if (source['proofFileUrl'] != null &&
      source['proofFileUrl'].toString().isNotEmpty) {
    target['proofFileUrl'] = source['proofFileUrl'];
  }
  if (source['proofPublicId'] != null &&
      source['proofPublicId'].toString().isNotEmpty) {
    target['proofPublicId'] = source['proofPublicId'];
  }
}

/// Saves local QR check-in / photo proof state into both the persistent cache and any
/// matching active stop map (protecting against route refresh replacing list maps mid-dialog).
void saveLocalStopProgress({
  required Map<String, Map<String, dynamic>> cache,
  required Map<String, dynamic> stop,
  List<Map<String, dynamic>>? activeStops,
  bool? isQrVerified,
  String? photo,
  String? proofFileUrl,
  String? proofPublicId,
}) {
  final key = stopProgressKey(stop);
  final entry = cache.putIfAbsent(key, () => <String, dynamic>{});
  if (isQrVerified == true) {
    entry['isQrVerified'] = true;
  }
  if (photo != null && photo.isNotEmpty) {
    entry['photo'] = photo;
  }
  if (proofFileUrl != null && proofFileUrl.isNotEmpty) {
    entry['proofFileUrl'] = proofFileUrl;
  }
  if (proofPublicId != null && proofPublicId.isNotEmpty) {
    entry['proofPublicId'] = proofPublicId;
  }

  _applyProgressFields(stop, entry);
  if (activeStops != null) {
    for (final active in activeStops) {
      if (stopProgressKey(active) == key && !isStopTerminalForLocalDraft(active)) {
        _applyProgressFields(active, entry);
      }
    }
  }
}

/// Populates any missing local QR / proof fields onto [stop] from [cache].
void hydrateStopFromLocalCache({
  required Map<String, Map<String, dynamic>> cache,
  required Map<String, dynamic> stop,
}) {
  if (isStopTerminalForLocalDraft(stop)) return;
  final cached = cache[stopProgressKey(stop)];
  if (cached != null) {
    _applyProgressFields(stop, cached);
  }
}

/// Clears cached local progress once a stop succeeds or is reported failed.
void clearLocalStopProgress({
  required Map<String, Map<String, dynamic>> cache,
  required Map<String, dynamic> stop,
  List<Map<String, dynamic>>? activeStops,
}) {
  final key = stopProgressKey(stop);
  cache.remove(key);
  stop['isQrVerified'] = false;
  stop.remove('photo');
  stop.remove('proofFileUrl');
  stop.remove('proofPublicId');
  if (activeStops != null) {
    for (final active in activeStops) {
      if (stopProgressKey(active) == key) {
        active['isQrVerified'] = false;
        active.remove('photo');
        active.remove('proofFileUrl');
        active.remove('proofPublicId');
      }
    }
  }
}

/// Preserves transient QR check-in and uploaded proof photo fields across periodic route refreshes
/// while a stop is still active (for example when waiting out a 409 ZaloPay PENDING window).
void mergePreservedStopProgress({
  required List<Map<String, dynamic>> previousStops,
  required List<Map<String, dynamic>> freshStops,
  Map<String, Map<String, dynamic>>? progressCache,
}) {
  final Map<String, Map<String, dynamic>> combined = {};
  if (progressCache != null) {
    progressCache.forEach((key, value) {
      combined[key] = Map<String, dynamic>.from(value);
    });
  }

  for (final prev in previousStops) {
    if (isStopTerminalForLocalDraft(prev)) continue;
    final hasQr = prev['isQrVerified'] == true;
    final hasPhoto = prev['photo'] != null && prev['photo'].toString().isNotEmpty;
    final hasProofUrl =
        prev['proofFileUrl'] != null && prev['proofFileUrl'].toString().isNotEmpty;
    final hasProofPublicId =
        prev['proofPublicId'] != null && prev['proofPublicId'].toString().isNotEmpty;
    if (!hasQr && !hasPhoto && !hasProofUrl && !hasProofPublicId) continue;
    final key = stopProgressKey(prev);
    final entry = combined.putIfAbsent(key, () => <String, dynamic>{});
    _applyProgressFields(entry, prev);
    if (progressCache != null) {
      progressCache[key] = Map<String, dynamic>.from(entry);
    }
  }

  if (freshStops.isEmpty) return;

  for (final fresh in freshStops) {
    final key = stopProgressKey(fresh);
    if (isStopTerminalForLocalDraft(fresh)) {
      progressCache?.remove(key);
      continue;
    }
    final saved = combined[key];
    if (saved != null) {
      _applyProgressFields(fresh, saved);
    }
  }
}
