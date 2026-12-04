import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import '../core/constants/api_constants.dart';
import 'auth_service.dart';

double _toDouble(dynamic value) {
  if (value == null) return 0;
  if (value is num) return value.toDouble();
  return double.tryParse(value.toString()) ?? 0;
}

class CodHoldingOrderItem {
  final String orderId;
  final String orderCode;
  final String receiverName;
  final String receiverPhone;
  final String deliveryAddressText;
  final double codAmount;
  final double shippingAmount;
  final double totalAmount;
  final List<String> holdingComponents;
  final String? note;
  final String? collectedAt;

  const CodHoldingOrderItem({
    required this.orderId,
    required this.orderCode,
    required this.receiverName,
    required this.receiverPhone,
    required this.deliveryAddressText,
    required this.codAmount,
    required this.shippingAmount,
    required this.totalAmount,
    required this.holdingComponents,
    this.note,
    this.collectedAt,
  });

  factory CodHoldingOrderItem.fromJson(Map<String, dynamic> json) {
    final rawComponents = json['holdingComponents'];
    final List<String> components = rawComponents is List
        ? rawComponents.map((e) => e.toString().toUpperCase()).toList()
        : <String>[];

    return CodHoldingOrderItem(
      orderId: (json['orderId'] ?? '').toString(),
      orderCode: (json['orderCode'] ?? '').toString(),
      receiverName: (json['receiverName'] ?? '').toString(),
      receiverPhone: (json['receiverPhone'] ?? '').toString(),
      deliveryAddressText: (json['deliveryAddressText'] ?? '').toString(),
      codAmount: _toDouble(json['codAmount']),
      shippingAmount: _toDouble(json['shippingAmount']),
      totalAmount: _toDouble(json['totalAmount']),
      holdingComponents: components,
      note: json['note']?.toString(),
      collectedAt: (json['codCollectedAt'] ?? json['shippingCollectedAt'])?.toString(),
    );
  }
}

class CodPendingRemittance {
  final String id;
  final String code;
  final double expectedAmount;
  final String createdAt;

  const CodPendingRemittance({
    required this.id,
    required this.code,
    required this.expectedAmount,
    required this.createdAt,
  });

  factory CodPendingRemittance.fromJson(Map<String, dynamic> json) {
    return CodPendingRemittance(
      id: (json['id'] ?? '').toString(),
      code: (json['code'] ?? '').toString(),
      expectedAmount: _toDouble(json['expectedAmount']),
      createdAt: (json['createdAt'] ?? '').toString(),
    );
  }
}

class CodBalanceSummary {
  final double totalHoldingCod;
  final double totalHoldingShipping;
  final double totalHoldingAmount;
  final int holdingOrdersCount;
  final double pendingRemittanceAmount;
  final int pendingRemittancesCount;

  const CodBalanceSummary({
    required this.totalHoldingCod,
    required this.totalHoldingShipping,
    required this.totalHoldingAmount,
    required this.holdingOrdersCount,
    required this.pendingRemittanceAmount,
    required this.pendingRemittancesCount,
  });

  factory CodBalanceSummary.fromJson(Map<String, dynamic> json) {
    return CodBalanceSummary(
      totalHoldingCod: _toDouble(json['totalHoldingCod']),
      totalHoldingShipping: _toDouble(json['totalHoldingShipping']),
      totalHoldingAmount: _toDouble(json['totalHoldingAmount']),
      holdingOrdersCount: (json['holdingOrdersCount'] is num)
          ? (json['holdingOrdersCount'] as num).toInt()
          : int.tryParse(json['holdingOrdersCount']?.toString() ?? '0') ?? 0,
      pendingRemittanceAmount: _toDouble(json['pendingRemittanceAmount']),
      pendingRemittancesCount: (json['pendingRemittancesCount'] is num)
          ? (json['pendingRemittancesCount'] as num).toInt()
          : int.tryParse(json['pendingRemittancesCount']?.toString() ?? '0') ?? 0,
    );
  }
}

class CodBalanceData {
  final String shipperName;
  final String? employeeCode;
  final String? facilityName;
  final CodBalanceSummary summary;
  final List<CodHoldingOrderItem> holdingOrders;
  final List<CodPendingRemittance> pendingRemittances;

  const CodBalanceData({
    required this.shipperName,
    this.employeeCode,
    this.facilityName,
    required this.summary,
    required this.holdingOrders,
    required this.pendingRemittances,
  });

  factory CodBalanceData.fromJson(Map<String, dynamic> json) {
    final shipper = json['shipper'] is Map ? Map<String, dynamic>.from(json['shipper'] as Map) : <String, dynamic>{};
    final facility = shipper['assignedFacility'] is Map
        ? Map<String, dynamic>.from(shipper['assignedFacility'] as Map)
        : null;
    final summaryMap = json['summary'] is Map
        ? Map<String, dynamic>.from(json['summary'] as Map)
        : <String, dynamic>{};
    final ordersRaw = json['holdingOrders'] is List ? json['holdingOrders'] as List : const [];
    final pendingRaw = json['pendingRemittances'] is List ? json['pendingRemittances'] as List : const [];

    return CodBalanceData(
      shipperName: (shipper['fullName'] ?? 'Tài xế').toString(),
      employeeCode: shipper['employeeCode']?.toString(),
      facilityName: facility?['name']?.toString(),
      summary: CodBalanceSummary.fromJson(summaryMap),
      holdingOrders: ordersRaw
          .whereType<Map>()
          .map((m) => CodHoldingOrderItem.fromJson(Map<String, dynamic>.from(m)))
          .toList(),
      pendingRemittances: pendingRaw
          .whereType<Map>()
          .map((m) => CodPendingRemittance.fromJson(Map<String, dynamic>.from(m)))
          .toList(),
    );
  }
}

class CodRemittanceRecord {
  final String id;
  final String code;
  final double expectedAmount;
  final double? codAmount;
  final double? shippingAmount;
  final double? actualAmount;
  final String status;
  final String? facilityName;
  final String? note;
  final String? rejectReason;
  final String createdAt;
  final int itemsCount;

  const CodRemittanceRecord({
    required this.id,
    required this.code,
    required this.expectedAmount,
    this.codAmount,
    this.shippingAmount,
    this.actualAmount,
    required this.status,
    this.facilityName,
    this.note,
    this.rejectReason,
    required this.createdAt,
    required this.itemsCount,
  });

  factory CodRemittanceRecord.fromJson(Map<String, dynamic> json) {
    final facility = json['facility'] is Map ? json['facility'] as Map : null;
    final count = json['_count'] is Map ? json['_count'] as Map : null;
    final int resolvedCount = json['ordersCount'] is num
        ? (json['ordersCount'] as num).toInt()
        : (count?['items'] is num
            ? (count!['items'] as num).toInt()
            : (count?['orderPayments'] is num
                ? (count!['orderPayments'] as num).toInt()
                : 0));
    return CodRemittanceRecord(
      id: (json['id'] ?? '').toString(),
      code: (json['code'] ?? '').toString(),
      expectedAmount: _toDouble(json['expectedAmount']),
      codAmount: json['codAmount'] != null ? _toDouble(json['codAmount']) : null,
      shippingAmount: json['shippingAmount'] != null ? _toDouble(json['shippingAmount']) : null,
      actualAmount: json['actualAmount'] != null ? _toDouble(json['actualAmount']) : null,
      status: (json['status'] ?? 'PENDING').toString().toUpperCase(),
      facilityName: facility?['facilityName']?.toString(),
      note: json['note']?.toString(),
      rejectReason: json['rejectReason']?.toString(),
      createdAt: (json['createdAt'] ?? '').toString(),
      itemsCount: resolvedCount,
    );
  }
}

class CodRemittanceDetailOrder {
  final String orderId;
  final String orderCode;
  final String receiverName;
  final String receiverPhone;
  final double amount;
  final double codAmount;
  final double shippingAmount;
  final bool includesCod;
  final bool includesShipping;
  final String? codCollectionNote;
  final String? shippingCollectionNote;

  const CodRemittanceDetailOrder({
    required this.orderId,
    required this.orderCode,
    required this.receiverName,
    required this.receiverPhone,
    required this.amount,
    required this.codAmount,
    required this.shippingAmount,
    required this.includesCod,
    required this.includesShipping,
    this.codCollectionNote,
    this.shippingCollectionNote,
  });

  factory CodRemittanceDetailOrder.fromJson(Map<String, dynamic> json) {
    final rawCod = _toDouble(json['codAmount']);
    final rawShip = _toDouble(json['shippingAmount']);
    final rawTotal = _toDouble(json['amount']);
    final isLegacy = json['isLegacyItem'] == true ||
        (rawCod == 0 && rawShip == 0 && rawTotal > 0);
    final includesCod = json['includesCod'] is bool
        ? json['includesCod'] as bool
        : (isLegacy || rawCod > 0);
    final includesShipping = json['includesShipping'] is bool
        ? json['includesShipping'] as bool
        : rawShip > 0;
    final effectiveCod = includesCod ? (isLegacy ? rawTotal : rawCod) : 0.0;
    final effectiveShip = includesShipping ? rawShip : 0.0;

    return CodRemittanceDetailOrder(
      orderId: (json['orderId'] ?? '').toString(),
      orderCode: (json['orderCode'] ?? '').toString(),
      receiverName: (json['receiverName'] ?? 'Người nhận').toString(),
      receiverPhone: (json['receiverPhone'] ?? '').toString(),
      amount: rawTotal > 0 ? rawTotal : (effectiveCod + effectiveShip),
      codAmount: effectiveCod,
      shippingAmount: effectiveShip,
      includesCod: includesCod,
      includesShipping: includesShipping,
      codCollectionNote: includesCod ? json['codCollectionNote']?.toString() : null,
      shippingCollectionNote:
          includesShipping ? json['shippingCollectionNote']?.toString() : null,
    );
  }
}

class CodRemittanceDetail {
  final String id;
  final String code;
  final String status;
  final double expectedAmount;
  final double codAmount;
  final double shippingAmount;
  final double? actualAmount;
  final String? facilityName;
  final String? note;
  final String? rejectReason;
  final List<CodRemittanceDetailOrder> orders;

  const CodRemittanceDetail({
    required this.id,
    required this.code,
    required this.status,
    required this.expectedAmount,
    required this.codAmount,
    required this.shippingAmount,
    this.actualAmount,
    this.facilityName,
    this.note,
    this.rejectReason,
    required this.orders,
  });

  factory CodRemittanceDetail.fromJson(Map<String, dynamic> json) {
    final facility = json['facility'] is Map ? json['facility'] as Map : null;
    final rawOrders = json['orders'] is List ? json['orders'] as List : const [];
    final parsedOrders = rawOrders
        .whereType<Map>()
        .map((m) => CodRemittanceDetailOrder.fromJson(Map<String, dynamic>.from(m)))
        .toList();

    final double computedCod = json['codAmount'] != null
        ? _toDouble(json['codAmount'])
        : parsedOrders.fold(0.0, (acc, o) => acc + o.codAmount);
    final double computedShip = json['shippingAmount'] != null
        ? _toDouble(json['shippingAmount'])
        : parsedOrders.fold(0.0, (acc, o) => acc + o.shippingAmount);

    return CodRemittanceDetail(
      id: (json['id'] ?? '').toString(),
      code: (json['code'] ?? '').toString(),
      status: (json['status'] ?? 'PENDING').toString().toUpperCase(),
      expectedAmount: _toDouble(json['expectedAmount']),
      codAmount: computedCod,
      shippingAmount: computedShip,
      actualAmount: json['actualAmount'] != null ? _toDouble(json['actualAmount']) : null,
      facilityName: facility?['facilityName']?.toString(),
      note: json['note']?.toString(),
      rejectReason: json['rejectReason']?.toString(),
      orders: parsedOrders,
    );
  }
}

class CodService {
  static Map<String, String> _headers(String token) => {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer $token',
        'ngrok-skip-browser-warning': 'true',
      };

  static Future<({bool success, bool strictDriverCashCollection})> fetchConfig() async {
    try {
      final token = await AuthService.getToken();
      if (token == null || token.isEmpty) {
        return (success: false, strictDriverCashCollection: false);
      }
      final res = await http
          .get(Uri.parse(ApiConstants.codConfig), headers: _headers(token))
          .timeout(const Duration(seconds: 8));
      if (res.statusCode == 200) {
        final body = jsonDecode(res.body);
        if (body is Map && body['success'] == true && body['data'] is Map) {
          return (
            success: true,
            strictDriverCashCollection: body['data']['strictDriverCashCollection'] == true,
          );
        }
      }
    } catch (e) {
      debugPrint('⚠️ [CodService] fetchConfig fallback: $e');
    }
    return (success: false, strictDriverCashCollection: false);
  }

  static Future<({bool success, String message, CodBalanceData? data})> fetchMyBalance() async {
    try {
      final token = await AuthService.getToken();
      if (token == null || token.isEmpty) {
        return (success: false, message: 'Phiên đăng nhập đã hết hạn.', data: null);
      }
      final res = await http
          .get(Uri.parse(ApiConstants.codMyBalance), headers: _headers(token))
          .timeout(const Duration(seconds: 15));

      final body = jsonDecode(res.body);
      if (res.statusCode == 200 && body is Map && body['success'] == true && body['data'] is Map) {
        return (
          success: true,
          message: (body['message'] ?? '').toString(),
          data: CodBalanceData.fromJson(Map<String, dynamic>.from(body['data'] as Map)),
        );
      }

      if (res.statusCode == 401) {
        await AuthService.tryRefreshToken();
      }
      return (
        success: false,
        message: (body is Map ? body['message']?.toString() : null) ??
            'Không thể tải dữ liệu ví tiền mặt (${res.statusCode}).',
        data: null,
      );
    } catch (e) {
      debugPrint('💥 [CodService] fetchMyBalance error: $e');
      return (
        success: false,
        message: 'Lỗi kết nối máy chủ khi tải ví tiền mặt.',
        data: null,
      );
    }
  }

  static Future<({bool success, String message, String? remittanceCode})> createRemittance({
    List<String>? orderIds,
    String? note,
  }) async {
    try {
      final token = await AuthService.getToken();
      if (token == null || token.isEmpty) {
        return (success: false, message: 'Phiên đăng nhập đã hết hạn.', remittanceCode: null);
      }

      final payload = <String, dynamic>{
        if (orderIds != null && orderIds.isNotEmpty) 'orderIds': orderIds,
        if (note != null && note.trim().isNotEmpty) 'note': note.trim(),
      };

      final res = await http
          .post(
            Uri.parse(ApiConstants.codRemittances),
            headers: _headers(token),
            body: jsonEncode(payload),
          )
          .timeout(const Duration(seconds: 20));

      final body = jsonDecode(res.body);
      if ((res.statusCode == 201 || res.statusCode == 200) &&
          body is Map &&
          body['success'] == true) {
        final code = body['data']?['remittance']?['code']?.toString();
        return (
          success: true,
          message: (body['message'] ?? 'Tạo phiếu nộp tiền thành công').toString(),
          remittanceCode: code,
        );
      }

      return (
        success: false,
        message: (body is Map ? body['message']?.toString() : null) ??
            'Không thể tạo phiếu nộp tiền (${res.statusCode}).',
        remittanceCode: null,
      );
    } catch (e) {
      debugPrint('💥 [CodService] createRemittance error: $e');
      return (
        success: false,
        message: 'Lỗi kết nối máy chủ khi tạo phiếu nộp tiền.',
        remittanceCode: null,
      );
    }
  }

  static Future<({bool success, String message, List<CodRemittanceRecord> items})>
      fetchMyRemittances({int page = 1, int limit = 20}) async {
    try {
      final token = await AuthService.getToken();
      if (token == null || token.isEmpty) {
        return (success: false, message: 'Phiên đăng nhập đã hết hạn.', items: <CodRemittanceRecord>[]);
      }
      final uri = Uri.parse('${ApiConstants.codRemittances}?page=$page&limit=$limit');
      final res = await http.get(uri, headers: _headers(token)).timeout(const Duration(seconds: 15));
      final body = jsonDecode(res.body);
      if (res.statusCode == 200 && body is Map && body['success'] == true) {
        final list = body['data'] is List ? body['data'] as List : const [];
        return (
          success: true,
          message: '',
          items: list
              .whereType<Map>()
              .map((m) => CodRemittanceRecord.fromJson(Map<String, dynamic>.from(m)))
              .toList(),
        );
      }
      return (
        success: false,
        message: (body is Map ? body['message']?.toString() : null) ??
            'Không thể tải lịch sử phiếu nộp tiền.',
        items: <CodRemittanceRecord>[],
      );
    } catch (e) {
      debugPrint('💥 [CodService] fetchMyRemittances error: $e');
      return (
        success: false,
        message: 'Lỗi kết nối khi tải lịch sử phiếu nộp tiền.',
        items: <CodRemittanceRecord>[],
      );
    }
  }

  static Future<({bool success, String message, CodRemittanceDetail? data})>
      fetchRemittanceDetail(String id) async {
    try {
      final token = await AuthService.getToken();
      if (token == null || token.isEmpty) {
        return (success: false, message: 'Phiên đăng nhập đã hết hạn.', data: null);
      }
      final uri = Uri.parse(ApiConstants.codRemittanceDetail(id));
      final res = await http.get(uri, headers: _headers(token)).timeout(const Duration(seconds: 15));
      final body = jsonDecode(res.body);
      if (res.statusCode == 200 && body is Map && body['success'] == true && body['data'] is Map) {
        return (
          success: true,
          message: '',
          data: CodRemittanceDetail.fromJson(Map<String, dynamic>.from(body['data'] as Map)),
        );
      }
      return (
        success: false,
        message: (body is Map ? body['message']?.toString() : null) ??
            'Không thể tải chi tiết phiếu nộp tiền.',
        data: null,
      );
    } catch (e) {
      debugPrint('💥 [CodService] fetchRemittanceDetail error: $e');
      return (
        success: false,
        message: 'Lỗi kết nối khi tải chi tiết phiếu nộp tiền.',
        data: null,
      );
    }
  }
}
