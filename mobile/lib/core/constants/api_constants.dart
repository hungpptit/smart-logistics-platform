import '../config/app_config.dart';

/// Centralized API Endpoints & Third-Party API Keys for Mobile App
class ApiConstants {
  // Third-Party API Keys
  static const String goongApiKey = 'eMakQnqI4WmtsVb5KNRIuRBQE5S9YxTbedZYs8CE';

  // Base Socket Gateway Server URL
  static String get socketServerUrl =>
      AppConfig.baseUrl.replaceAll('/api/v1', '').replaceAll('/api', '');

  // OSRM Public Routing URL
  static String osrmRoutingUrl(String coords) =>
      'https://router.project-osrm.org/route/v1/driving/$coords?overview=full&geometries=geojson';

  // Barcode 1D Generator API URL
  static String barcodeUrl(String code) =>
      'https://bwipjs-api.metafloor.com/?bcid=code128&text=$code&scale=2&height=10';

  // Authentication Endpoints
  static String get login => '${AppConfig.baseUrl}/auth/login';
  static String get register => '${AppConfig.baseUrl}/auth/register';
  static String get verifyOtp => '${AppConfig.baseUrl}/auth/verify-otp';
  static String get resendOtp => '${AppConfig.baseUrl}/auth/resend-otp';
  static String get resetPassword => '${AppConfig.baseUrl}/auth/reset-password';
  static String get refresh => '${AppConfig.baseUrl}/auth/refresh';
  static String get me => '${AppConfig.baseUrl}/auth/me';
  static String get updateProfile => '${AppConfig.baseUrl}/auth/profile';

  // Route & Shipper Dispatch Endpoints
  static String get routes => '${AppConfig.baseUrl}/routes';
  static String routeDetail(String id) => '${AppConfig.baseUrl}/routes/$id';
  static String routeStart(String id) => '${AppConfig.baseUrl}/routes/$id/start';
  static String routeComplete(String id) => '${AppConfig.baseUrl}/routes/$id/complete';
  static String routeIncidentStop(String id) => '${AppConfig.baseUrl}/routes/$id/incident-stop';
  static String routeExpressHandoffScan(String id) =>
      '${AppConfig.baseUrl}/routes/$id/express-handoff-scan';
  static String routeReject(String id) => '${AppConfig.baseUrl}/routes/$id/reject';
  static String get dutyStatus => '${AppConfig.baseUrl}/drivers/duty-status';

  // Shipment & Tote Endpoints
  static String shipmentStatus(String id) => '${AppConfig.baseUrl}/shipments/$id/status';
  static String shipmentLoadSummary(String idOrCode) =>
      '${AppConfig.baseUrl}/shipments/${Uri.encodeComponent(idOrCode)}/load-summary';
  static String get loadTote => '${AppConfig.baseUrl}/shipments/load-tote';
  static String get unloadTote => '${AppConfig.baseUrl}/shipments/unload-tote';
  static String totePackages(String toteCode) => '${AppConfig.baseUrl}/orders/tote/$toteCode/packages';

  static String get customerAddresses => '${AppConfig.baseUrl}/customers/me/addresses';
  static String customerAddressDetail(String customerId, String addressId) =>
      '${AppConfig.baseUrl}/customers/$customerId/addresses/$addressId';
  static String get forgotPassword => '${AppConfig.baseUrl}/auth/forgot-password';

  // Location Endpoints
  static String locationAutocomplete(String input) =>
      '${AppConfig.baseUrl}/locations/autocomplete?input=${Uri.encodeComponent(input)}';
  static String get locationProvinces => '${AppConfig.baseUrl}/locations/provinces';
  static String locationWards(String provinceCode) =>
      '${AppConfig.baseUrl}/locations/provinces/$provinceCode/wards';
  static String locationPlaceDetail(String placeId) =>
      '${AppConfig.baseUrl}/locations/place-detail?placeId=${Uri.encodeComponent(placeId)}';
  static String locationGeocode(String address) =>
      '${AppConfig.baseUrl}/locations/geocode?address=${Uri.encodeComponent(address)}';

  // Order Endpoints
  static String get orders => '${AppConfig.baseUrl}/orders';
  static String orderDetail(String id) => '${AppConfig.baseUrl}/orders/$id';
  static String orderByCode(String code) => '${AppConfig.baseUrl}/orders/by-code/$code';
  static String publicTracking(String code) =>
      '${AppConfig.baseUrl}/tracking/public/${Uri.encodeComponent(code)}';
  static String cancelOrder(String id) => '${AppConfig.baseUrl}/orders/$id/cancel';
  static String orderStatus(String idOrCode) => '${AppConfig.baseUrl}/orders/$idOrCode/status';
  static String orderProofPhoto(String idOrCode) => '${AppConfig.baseUrl}/orders/$idOrCode/proof-photo';
  static String get calculateFee => '${AppConfig.baseUrl}/orders/calculate-fee';
  static String get calculatePricing => '${AppConfig.baseUrl}/orders/calculate-pricing';
  static String payOrder(String id) => '${AppConfig.baseUrl}/orders/$id/pay';

  // ZaloPay Gateway Endpoints
  static String get zalopayCreate => '${AppConfig.baseUrl}/payments/zalopay/create';
  static String zalopayQuery(String appTransId) =>
      '${AppConfig.baseUrl}/payments/zalopay/query/${Uri.encodeComponent(appTransId)}';

  // Driver COD & Cash Wallet Endpoints (Phase B2)
  static String get codConfig => '${AppConfig.baseUrl}/cod/config';
  static String get codMyBalance => '${AppConfig.baseUrl}/cod/my-balance';
  static String get codRemittances => '${AppConfig.baseUrl}/cod/remittances';
  static String codRemittanceDetail(String id) => '${AppConfig.baseUrl}/cod/remittances/$id';

  // Traffic Enforcement Camera & Violation Endpoints
  static String get trafficCameras => '${AppConfig.baseUrl}/cameras';
  static String get trafficViolations => '${AppConfig.baseUrl}/cameras/violations';

  // AI Driver Chat Endpoints
  static String get driverChat => '${AppConfig.baseUrl}/chat/driver';
  static String get driverChatMessages => '${AppConfig.baseUrl}/chat/driver/messages';
  static String get driverChatNew => '${AppConfig.baseUrl}/chat/driver/new';
  static String get driverChatTimeoutCheck => '${AppConfig.baseUrl}/chat/driver/timeout-check';
  static String get driverChatClose => '${AppConfig.baseUrl}/chat/driver/close';
  static String get driverChatUnreadCount => '${AppConfig.baseUrl}/chat/driver/unread-count';
  static String get driverChatMarkRead => '${AppConfig.baseUrl}/chat/driver/mark-read';
  static String get driverChatReplyStaff => '${AppConfig.baseUrl}/chat/driver/reply-staff';

  // AI Customer Chat Endpoints
  static String get customerChat => '${AppConfig.baseUrl}/chat/customer';
  static String get customerChatActive => '${AppConfig.baseUrl}/chat/customer/active';
  static String get customerChatNew => '${AppConfig.baseUrl}/chat/customer/new';
  static String get customerChatTimeoutCheck => '${AppConfig.baseUrl}/chat/customer/timeout-check';
  static String get customerChatClose => '${AppConfig.baseUrl}/chat/customer/close';
  static String get customerChatConfirmAction => '${AppConfig.baseUrl}/chat/customer/confirm-action';
  static String get customerChatCancelAction => '${AppConfig.baseUrl}/chat/customer/cancel-action';
}
