import 'dart:async';
import 'dart:math' show cos, sqrt;
import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:latlong2/latlong.dart';
import 'package:geolocator/geolocator.dart';
import 'package:file_picker/file_picker.dart';
import 'package:csv/csv.dart';
import 'package:excel/excel.dart' hide Border;
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_typography.dart';
import '../../../core/theme/app_styles.dart';
import '../../../core/utils/currency_formatter.dart';
import '../../../core/utils/payment_eligibility.dart';
import '../../../services/location_service.dart';
import '../../../services/order_service.dart';
import '../../../services/auth_service.dart';
import '../../../widgets/zalopay_payment_dialog.dart';
import '../../../widgets/searchable_location_picker.dart';
import 'create_order/order_step_indicator.dart';
import 'create_order/form_section_header.dart';
import 'create_order/service_option_card.dart';
import 'create_order/map_preview_widget.dart';
import 'create_order/segmented_toggle.dart';
import 'create_order/price_summary_card.dart';
import 'create_order/saved_address_selector.dart';

class CreateOrderTab extends StatefulWidget {
  final VoidCallback onOrderCreated;
  final int initialOrderType;
  final Map<String, dynamic>? editingOrder;

  const CreateOrderTab({
    super.key,
    required this.onOrderCreated,
    this.initialOrderType = 0,
    this.editingOrder,
  });

  @override
  State<CreateOrderTab> createState() => _CreateOrderTabState();
}

class _CreateOrderTabState extends State<CreateOrderTab> {
  final _formKey = GlobalKey<FormState>();

  // Form Fields
  final _senderNameController = TextEditingController();
  final _senderPhoneController = TextEditingController();
  final _senderAddressController = TextEditingController();
  final _receiverNameController = TextEditingController();
  final _receiverPhoneController = TextEditingController();
  final _receiverAddressController = TextEditingController();

  // Package Fields (Step 3)
  final _descriptionController = TextEditingController();
  final _declaredValueController = TextEditingController();
  final _weightController = TextEditingController();
  final _lengthController = TextEditingController();
  final _widthController = TextEditingController();
  final _heightController = TextEditingController();
  final _tempController = TextEditingController();

  // Payment & Logistics Fields (Step 4)
  final _codController = TextEditingController();
  bool _isFragilePackage = false;

  // New Fields Matching DB & Web Form Steps
  String _pickupType = 'PICKUP'; // 'PICKUP', 'DROP_OFF'
  String _pickupDateOption = 'TODAY'; // 'TODAY', 'TOMORROW'
  String _pickupShiftOption = 'MORNING'; // 'MORNING', 'AFTERNOON'
  String _feePayer = 'SENDER'; // 'SENDER', 'RECEIVER'
  String _paymentMethodCode = 'CASH'; // 'CASH', 'COD', 'BANK_TRANSFER', 'E_WALLET'
  String _serviceLevel = 'EXPRESS'; // 'EXPRESS', 'STANDARD', 'SAVING', 'COLD_CHAIN'

  // Saved Addresses Quick Selector States (Shopee Style)
  List<Map<String, dynamic>> _savedAddresses = [];
  bool _loadingSavedAddresses = false;
  String? _selectedSenderAddressId;

  // Address Autocomplete Suggestions
  List<AddressPrediction> _senderSuggestions = [];
  List<AddressPrediction> _receiverSuggestions = [];
  bool _showSenderSuggestions = false;
  bool _showReceiverSuggestions = false;
  bool _loadingSenderSuggestions = false;
  bool _loadingReceiverSuggestions = false;

  // Debounce timers
  Timer? _senderDebounceTimer;
  Timer? _receiverDebounceTimer;

  // Location Dropdowns State
  String? _senderProvinceCode;
  String? _senderWardCode;
  List<Map<String, dynamic>> _senderProvinces = [];
  List<Map<String, dynamic>> _senderWards = [];

  String? _receiverProvinceCode;
  String? _receiverWardCode;
  List<Map<String, dynamic>> _receiverProvinces = [];
  List<Map<String, dynamic>> _receiverWards = [];

  // Live Map Coordinates & Controllers (visual default only; never sent unless _has*Coords is true)
  double _senderLat = 10.776889;
  double _senderLng = 106.700806;
  bool _hasSenderCoords = false;
  final MapController _senderMapController = MapController();

  double _receiverLat = 10.776889;
  double _receiverLng = 106.700806;
  bool _hasReceiverCoords = false;
  final MapController _receiverMapController = MapController();

  bool _suppressSenderListener = false;
  bool _suppressReceiverListener = false;
  Timer? _senderGeocodeTimer;
  Timer? _receiverGeocodeTimer;

  // Bulk submission progress counters
  int _bulkCreatedProgress = 0;
  int _bulkTotalProgress = 0;

  // Pricing calculation in VNĐ
  double _basePrice = 20000.0;
  double _serviceFee = 0.0;
  double _fuelTax = 0.0;
  double _totalCost = 20000.0;

  bool _isSubmitting = false;
  int _currentStep = 0;

  int _orderType = 0; // 0 = Đơn lẻ, 1 = Hàng loạt
  bool _isImported = false;
  bool _isBulkSubmitting = false;
  List<Map<String, dynamic>> _importedOrders = [];
  List<String> _bulkCreatedCodes = [];

  void _nextStep() {
    FocusScope.of(context).unfocus();

    if (_currentStep == 0) {
      bool isFormValid = _formKey.currentState?.validate() ?? false;
      bool isProvinceSenderValid = _senderProvinceCode != null;
      bool isWardSenderValid = _senderWardCode != null;
      bool isProvinceReceiverValid = _receiverProvinceCode != null;
      bool isWardReceiverValid = _receiverWardCode != null;

      if (!isFormValid || !isProvinceSenderValid || !isWardSenderValid || !isProvinceReceiverValid || !isWardReceiverValid) {
        String msg = 'Vui lòng điền đầy đủ và chính xác các thông tin còn thiếu!';
        if (!isProvinceSenderValid || !isWardSenderValid) {
          msg = 'Vui lòng chọn Tỉnh/TP và Phường/Xã của Người gửi!';
        } else if (!isProvinceReceiverValid || !isWardReceiverValid) {
          msg = 'Vui lòng chọn Tỉnh/TP và Phường/Xã của Người nhận!';
        }
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('⚠️ $msg'),
            backgroundColor: Colors.red.shade700,
            duration: const Duration(seconds: 3),
          ),
        );
        return;
      }
    } else if (_currentStep == 1) {
      if (!(_formKey.currentState?.validate() ?? false)) {
        return;
      }
    }

    setState(() {
      _currentStep++;
    });
  }

  void _prevStep() {
    setState(() {
      _currentStep--;
    });
  }

  bool get _isEditMode => widget.editingOrder != null;
  bool get _isPaymentLockedForEdit {
    if (!_isEditMode) return false;
    final o = widget.editingOrder!;
    final p = o['payment'];
    return o['isPaymentLockedForEdit'] == true ||
        (p is Map &&
            (p['shippingPaymentStatus'] == 'PAID' ||
                p['paymentStatus'] == 'PAID' ||
                p['shippingCollectionStatus'] == 'COLLECTED' ||
                p['shippingCollectionStatus'] == 'REMITTED'));
  }

  @override
  void initState() {
    super.initState();
    _orderType = _isEditMode ? 0 : widget.initialOrderType;
    _weightController.addListener(_calculatePrice);
    _lengthController.addListener(_calculatePrice);
    _widthController.addListener(_calculatePrice);
    _heightController.addListener(_calculatePrice);
    _tempController.addListener(_calculatePrice);
    _codController.addListener(_calculatePrice);
    _declaredValueController.addListener(_calculatePrice);

    _initAddressListeners();
    _initDataAndLocate();
    if (_isEditMode) {
      _prefillEditingOrder(widget.editingOrder!);
    } else {
      _loadSavedAddressesAndProfile();
    }
  }

  Future<void> _prefillEditingOrder(Map<String, dynamic> order) async {
    final pickupAddr = (order['pickupAddress'] is Map) ? Map<String, dynamic>.from(order['pickupAddress']) : <String, dynamic>{};
    final deliveryAddr = (order['deliveryAddress'] is Map) ? Map<String, dynamic>.from(order['deliveryAddress']) : <String, dynamic>{};
    final pkg = (order['package'] is Map) ? Map<String, dynamic>.from(order['package']) : <String, dynamic>{};
    final svc = (order['service'] is Map) ? Map<String, dynamic>.from(order['service']) : <String, dynamic>{};
    final pay = (order['payment'] is Map) ? Map<String, dynamic>.from(order['payment']) : <String, dynamic>{};

    Map<String, String> parseFallbackAddr(Map<String, dynamic> addrObj, dynamic fullTextObj) {
      String provCode = (addrObj['wardRelation']?['provinceCode'] ?? addrObj['wardRelation']?['province']?['code'] ?? '')?.toString() ?? '';
      String wardCode = (addrObj['wardCode'] ?? addrObj['wardRelation']?['code'] ?? '')?.toString() ?? '';
      String provName = (addrObj['wardRelation']?['province']?['fullName'] ?? addrObj['wardRelation']?['province']?['name'] ?? '')?.toString() ?? '';
      String wardName = (addrObj['wardRelation']?['fullName'] ?? addrObj['wardRelation']?['name'] ?? '')?.toString() ?? '';

      final rawCombined = (fullTextObj ?? addrObj['addressLine1'] ?? '').toString().trim();
      final parts = rawCombined.split(',').map((s) => s.trim()).where((s) => s.isNotEmpty).toList();
      if ((provName.isEmpty || wardName.isEmpty) && parts.length >= 3) {
        if (provName.isEmpty) provName = parts.last;
        if (wardName.isEmpty) wardName = parts[parts.length - 2];
      } else if ((provName.isEmpty || wardName.isEmpty) && parts.length == 2) {
        if (RegExp(r'^(tỉnh|thành phố|tp\.?|hồ chí minh|hà nội|đà nẵng|cần thơ|hải phòng)', caseSensitive: false).hasMatch(parts[1])) {
          if (provName.isEmpty) provName = parts[1];
        } else if (wardName.isEmpty) {
          wardName = parts[1];
        }
      }

      String line1 = (addrObj['addressLine1'] ?? '').toString().trim();
      if (line1.isEmpty && parts.length >= 3) {
        line1 = parts.sublist(0, parts.length - 2).join(', ');
      } else if (line1.isEmpty) {
        line1 = parts.isNotEmpty ? parts.first : rawCombined;
      }
      if (wardName.isNotEmpty) {
        line1 = line1.replaceAll(RegExp(',\\s*${RegExp.escape(wardName)}\$', caseSensitive: false), '').trim();
      }
      if (provName.isNotEmpty) {
        line1 = line1.replaceAll(RegExp(',\\s*${RegExp.escape(provName)}\$', caseSensitive: false), '').trim();
      }
      return {
        'provCode': provCode,
        'wardCode': wardCode,
        'provName': provName,
        'wardName': wardName,
        'line1': line1,
      };
    }

    final parsedPickup = parseFallbackAddr(pickupAddr, order['pickupAddressText']);
    final parsedDelivery = parseFallbackAddr(deliveryAddr, order['deliveryAddressText']);

    _suppressSenderListener = true;
    _suppressReceiverListener = true;
    _senderNameController.text = (order['senderName'] ?? '').toString();
    _senderPhoneController.text = (order['senderPhone'] ?? '').toString();
    _senderAddressController.text = parsedPickup['line1'] ?? '';
    _receiverNameController.text = (order['receiverName'] ?? '').toString();
    _receiverPhoneController.text = (order['receiverPhone'] ?? '').toString();
    _receiverAddressController.text = parsedDelivery['line1'] ?? '';
    _suppressSenderListener = false;
    _suppressReceiverListener = false;

    _descriptionController.text = (pkg['description'] ?? '').toString();
    if (pkg['declaredValue'] != null) {
      final decNum = num.tryParse(pkg['declaredValue'].toString()) ?? 0;
      if (decNum > 0) {
        _declaredValueController.text = formatThousands(decNum);
      }
    }
    _weightController.text = (pkg['weight'] ?? 1).toString();
    _lengthController.text = (pkg['length'] ?? 20).toString();
    _widthController.text = (pkg['width'] ?? 15).toString();
    _heightController.text = (pkg['height'] ?? 10).toString();
    _tempController.text = (pkg['temperatureRequirement'] ?? '').toString();

    final rawPLat = (order['pickupLatitude'] ?? pickupAddr['latitude']) as num?;
    final rawPLng = (order['pickupLongitude'] ?? pickupAddr['longitude']) as num?;
    final rawDLat = (order['deliveryLatitude'] ?? deliveryAddr['latitude']) as num?;
    final rawDLng = (order['deliveryLongitude'] ?? deliveryAddr['longitude']) as num?;
    final hasValidPickupCoords =
        rawPLat != null && rawPLng != null && (rawPLat != 0 || rawPLng != 0);
    final hasValidDeliveryCoords =
        rawDLat != null && rawDLng != null && (rawDLat != 0 || rawDLng != 0);

    String? pProvCode = parsedPickup['provCode']!.isNotEmpty ? parsedPickup['provCode'] : null;
    String? pWardCode = parsedPickup['wardCode']!.isNotEmpty ? parsedPickup['wardCode'] : null;
    String? dProvCode = parsedDelivery['provCode']!.isNotEmpty ? parsedDelivery['provCode'] : null;
    String? dWardCode = parsedDelivery['wardCode']!.isNotEmpty ? parsedDelivery['wardCode'] : null;

    setState(() {
      _hasSenderCoords = hasValidPickupCoords;
      if (hasValidPickupCoords) {
        _senderLat = rawPLat.toDouble();
        _senderLng = rawPLng.toDouble();
      }
      _hasReceiverCoords = hasValidDeliveryCoords;
      if (hasValidDeliveryCoords) {
        _receiverLat = rawDLat.toDouble();
        _receiverLng = rawDLng.toDouble();
      }
      _senderProvinceCode = pProvCode;
      _receiverProvinceCode = dProvCode;
      _isFragilePackage = pkg['isFragile'] == true;
      _serviceLevel = (svc['serviceCode'] ?? 'STANDARD').toString().toUpperCase();
      _pickupType = (order['pickupType'] ?? 'PICKUP').toString().toUpperCase();
      _feePayer = (pay['feePayer'] ?? 'SENDER').toString().toUpperCase();
      _paymentMethodCode = (pay['paymentMethod'] ?? 'CASH').toString().toUpperCase();
      final codNum = num.tryParse((pay['finalCodAmount'] ?? order['estimatedCodAmount'] ?? 0).toString()) ?? 0;
      if (codNum > 0) {
        _codController.text = formatThousands(codNum);
      }
      if (order['scheduledPickupAt'] != null) {
        final dt = DateTime.tryParse(order['scheduledPickupAt'].toString());
        if (dt != null) {
          final vn = dt.toUtc().add(const Duration(hours: 7));
          final vnNow = DateTime.now().toUtc().add(const Duration(hours: 7));
          final isSameDay = vn.year == vnNow.year && vn.month == vnNow.month && vn.day == vnNow.day;
          _pickupDateOption = isSameDay ? 'TODAY' : 'TOMORROW';
          _pickupShiftOption = vn.hour < 13 ? 'MORNING' : 'AFTERNOON';
        }
      }
    });

    final provs = _senderProvinces.isNotEmpty ? _senderProvinces : await LocationService.fetchProvinces();
    if (mounted && _senderProvinces.isEmpty && provs.isNotEmpty) {
      setState(() {
        _senderProvinces = provs;
        _receiverProvinces = provs;
      });
    }

    pProvCode ??= LocationService.matchProvinceCode(provs, parsedPickup['provName']);
    dProvCode ??= LocationService.matchProvinceCode(provs, parsedDelivery['provName']);
    if (mounted) {
      setState(() {
        _senderProvinceCode = pProvCode;
        _receiverProvinceCode = dProvCode;
      });
    }

    if (pProvCode != null && pProvCode.isNotEmpty) {
      final sw = await LocationService.fetchWards(pProvCode);
      pWardCode ??= LocationService.matchWardCode(sw, parsedPickup['wardName']);
      if (mounted) {
        setState(() {
          _senderWards = sw;
          _senderWardCode = pWardCode;
        });
      }
    }
    if (dProvCode != null && dProvCode.isNotEmpty) {
      final dw = await LocationService.fetchWards(dProvCode);
      dWardCode ??= LocationService.matchWardCode(dw, parsedDelivery['wardName']);
      if (mounted) {
        setState(() {
          _receiverWards = dw;
          _receiverWardCode = dWardCode;
        });
      }
    }

    if (hasValidPickupCoords) {
      _moveMapSafely(_senderMapController, _senderLat, _senderLng);
    }
    if (hasValidDeliveryCoords) {
      _moveMapSafely(_receiverMapController, _receiverLat, _receiverLng);
    }

    _calculatePrice();
  }

  Future<void> _loadSavedAddressesAndProfile() async {
    if (!mounted) return;
    setState(() {
      _loadingSavedAddresses = true;
    });
    try {
      final addrs = await AuthService.fetchAddresses();
      if (mounted) {
        setState(() {
          _savedAddresses = addrs;
          _loadingSavedAddresses = false;
        });

        if (addrs.isNotEmpty) {
          final defaultAddr = addrs.firstWhere(
            (a) => a['isDefault'] == true,
            orElse: () => addrs.first,
          );
          if (_senderAddressController.text.isEmpty && _senderNameController.text.isEmpty) {
            _applySavedAddressToSender(defaultAddr);
          }
        } else {
          final username = await AuthService.getStoredUsername();
          final phone = await AuthService.getStoredPhone();
          if (_senderNameController.text.isEmpty && username != null && username.isNotEmpty) {
            _senderNameController.text = username;
          }
          if (_senderPhoneController.text.isEmpty && phone != null && phone.isNotEmpty) {
            _senderPhoneController.text = phone;
          }
        }
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _loadingSavedAddresses = false;
        });
      }
    }
  }

  Future<void> _applySavedAddressToSender(Map<String, dynamic> item) async {
    final itemId = (item['addressId'] ?? item['id'] ?? item['address']?['id'])?.toString();
    setState(() {
      _selectedSenderAddressId = itemId;
    });

    final addr = (item['address'] is Map) ? item['address'] as Map<String, dynamic> : item;
    final wardCode = addr['wardCode'] ?? addr['wardRelation']?['code']?.toString() ?? '';
    final provinceCode = addr['wardRelation']?['provinceCode']?.toString() ??
        addr['wardRelation']?['province']?['code']?.toString() ??
        addr['provinceCode']?.toString() ??
        '';
    final wardName = addr['wardRelation']?['fullName'] ??
        addr['wardRelation']?['name'] ??
        addr['wardName'] ??
        addr['ward'] ??
        '';
    final provinceName = addr['wardRelation']?['province']?['fullName'] ??
        addr['wardRelation']?['province']?['name'] ??
        addr['provinceName'] ??
        addr['province'] ??
        '';

    final cleanedAddressLine1 = LocationService.stripAdminSuffixFromLine1(
      (addr['addressLine1'] ?? '').toString(),
      wardName: wardName.toString(),
      provinceName: provinceName.toString(),
    );

    final contactName = (item['contactName'] ?? addr['contactName'] ?? '').toString().trim();
    final contactPhone = (item['contactPhone'] ?? addr['contactPhone'] ?? '').toString().trim();
    final storedName = await AuthService.getStoredUsername() ?? '';
    final storedPhone = await AuthService.getStoredPhone() ?? '';

    _suppressSenderListener = true;
    _senderNameController.text = contactName.isNotEmpty ? contactName : storedName;
    _senderPhoneController.text = contactPhone.isNotEmpty ? contactPhone : storedPhone;
    _senderAddressController.text = cleanedAddressLine1;
    _suppressSenderListener = false;

    String? effectiveProvCode = provinceCode.isNotEmpty ? provinceCode : null;
    if (effectiveProvCode == null && provinceName.toString().isNotEmpty && _senderProvinces.isNotEmpty) {
      effectiveProvCode = LocationService.matchProvinceCode(_senderProvinces, provinceName.toString());
    }

    if (effectiveProvCode != null && effectiveProvCode.isNotEmpty) {
      _senderProvinceCode = effectiveProvCode;
      final w = await LocationService.fetchWards(effectiveProvCode);
      final effectiveWardCode = wardCode.toString().isNotEmpty
          ? wardCode.toString()
          : LocationService.matchWardCode(w, wardName.toString());
      if (mounted) {
        setState(() {
          _senderWards = w;
          _senderWardCode = effectiveWardCode;
        });
      }
    }

    final rawLat = (addr['latitude'] as num?)?.toDouble();
    final rawLng = (addr['longitude'] as num?)?.toDouble();
    final hasValidCoords = rawLat != null && rawLng != null && (rawLat != 0 || rawLng != 0);
    if (mounted) {
      setState(() {
        _hasSenderCoords = hasValidCoords;
        if (hasValidCoords) {
          _senderLat = rawLat;
          _senderLng = rawLng;
        }
      });
    }
    if (hasValidCoords) {
      _moveMapSafely(_senderMapController, rawLat, rawLng);
    } else {
      _scheduleAutoGeocode(isSender: true);
    }

    _calculatePrice();
  }

  void _clearSelectedSavedAddress() {
    setState(() {
      _selectedSenderAddressId = null;
    });
  }

  Future<void> _initDataAndLocate() async {
    final provs = await LocationService.fetchProvinces();
    if (mounted) {
      setState(() {
        _senderProvinces = provs;
        _receiverProvinces = provs;
      });
      debugPrint('✅ [CreateOrderTab] Đã nạp ${provs.length} Tỉnh/TP.');
    }
  }

  void _moveMapSafely(MapController controller, double lat, double lng) {
    try {
      controller.move(LatLng(lat, lng), 15.0);
    } catch (_) {}
  }

  void _scheduleAutoGeocode({required bool isSender}) {
    if (isSender) {
      _senderGeocodeTimer?.cancel();
      if (_hasSenderCoords) return;
    } else {
      _receiverGeocodeTimer?.cancel();
      if (_hasReceiverCoords) return;
    }

    final addrLine = (isSender ? _senderAddressController : _receiverAddressController).text.trim();
    final provCode = isSender ? _senderProvinceCode : _receiverProvinceCode;
    final wardCode = isSender ? _senderWardCode : _receiverWardCode;
    if (addrLine.length < 3 || provCode == null || wardCode == null) return;

    final timer = Timer(const Duration(milliseconds: 1000), () async {
      if (!mounted) return;
      final stillNeeds = isSender ? !_hasSenderCoords : !_hasReceiverCoords;
      if (!stillNeeds) return;

      final provinces = isSender ? _senderProvinces : _receiverProvinces;
      final wards = isSender ? _senderWards : _receiverWards;
      final provObj = provinces.firstWhere((p) => '${p['code']}' == provCode, orElse: () => {});
      final wardObj = wards.firstWhere((w) => '${w['code']}' == wardCode, orElse: () => {});
      final provName = (provObj['fullName'] ?? provObj['name'] ?? '').toString();
      final wardName = (wardObj['fullName'] ?? wardObj['name'] ?? '').toString();
      if (provName.isEmpty || wardName.isEmpty) return;

      final fullAddress = [addrLine, wardName, provName].where((s) => s.isNotEmpty).join(', ');
      final coords = await LocationService.geocodeAddress(fullAddress);
      if (!mounted || coords == null) return;

      final lat = (coords['latitude'] as num?)?.toDouble();
      final lng = (coords['longitude'] as num?)?.toDouble();
      if (lat == null || lng == null || (lat == 0 && lng == 0)) return;

      final currentStillNeeds = isSender ? !_hasSenderCoords : !_hasReceiverCoords;
      if (!currentStillNeeds) return;

      setState(() {
        if (isSender) {
          _senderLat = lat;
          _senderLng = lng;
          _hasSenderCoords = true;
        } else {
          _receiverLat = lat;
          _receiverLng = lng;
          _hasReceiverCoords = true;
        }
      });
      _moveMapSafely(isSender ? _senderMapController : _receiverMapController, lat, lng);
      _calculatePrice();
    });

    if (isSender) {
      _senderGeocodeTimer = timer;
    } else {
      _receiverGeocodeTimer = timer;
    }
  }

  String _buildAutocompleteQuery(String rawInput, {required bool isSender}) {
    final trimmed = rawInput.trim();
    final provCode = isSender ? _senderProvinceCode : _receiverProvinceCode;
    final wardCode = isSender ? _senderWardCode : _receiverWardCode;
    final provinces = isSender ? _senderProvinces : _receiverProvinces;
    final wards = isSender ? _senderWards : _receiverWards;

    String provName = '';
    if (provCode != null) {
      final p = provinces.firstWhere((e) => '${e['code']}' == provCode, orElse: () => {});
      provName = (p['fullName'] ?? p['name'] ?? '').toString().trim();
    }
    String wardName = '';
    if (wardCode != null) {
      final w = wards.firstWhere((e) => '${e['code']}' == wardCode, orElse: () => {});
      wardName = (w['fullName'] ?? w['name'] ?? '').toString().trim();
    }

    final contextParts = [wardName, provName].where((s) => s.isNotEmpty).toList();
    if (contextParts.isEmpty) return trimmed;
    return '$trimmed, ${contextParts.join(', ')}';
  }

  void _initAddressListeners() {
    _senderAddressController.addListener(() {
      if (_suppressSenderListener) return;
      _hasSenderCoords = false;
      _scheduleAutoGeocode(isSender: true);

      final query = _senderAddressController.text;
      if (query.trim().length < 3) {
        _senderDebounceTimer?.cancel();
        if (mounted) setState(() => _senderSuggestions = []);
        return;
      }
      _senderDebounceTimer?.cancel();
      _senderDebounceTimer = Timer(const Duration(milliseconds: 500), () async {
        if (!mounted || !_showSenderSuggestions) return;
        if (mounted) setState(() => _loadingSenderSuggestions = true);
        final contextualQuery = _buildAutocompleteQuery(query, isSender: true);
        final results = await LocationService.fetchAutocomplete(contextualQuery);
        if (mounted) {
          setState(() {
            _senderSuggestions = results;
            _loadingSenderSuggestions = false;
          });
        }
      });
    });

    _receiverAddressController.addListener(() {
      if (_suppressReceiverListener) return;
      _hasReceiverCoords = false;
      _scheduleAutoGeocode(isSender: false);

      final query = _receiverAddressController.text;
      if (query.trim().length < 3) {
        _receiverDebounceTimer?.cancel();
        if (mounted) setState(() => _receiverSuggestions = []);
        return;
      }
      _receiverDebounceTimer?.cancel();
      _receiverDebounceTimer = Timer(const Duration(milliseconds: 500), () async {
        if (!mounted || !_showReceiverSuggestions) return;
        if (mounted) setState(() => _loadingReceiverSuggestions = true);
        final contextualQuery = _buildAutocompleteQuery(query, isSender: false);
        final results = await LocationService.fetchAutocomplete(contextualQuery);
        if (mounted) {
          setState(() {
            _receiverSuggestions = results;
            _loadingReceiverSuggestions = false;
          });
        }
      });
    });
  }

  Future<void> _handleSelectSuggestion({
    required AddressPrediction item,
    required bool isSender,
  }) async {
    if (isSender) {
      _suppressSenderListener = true;
      _senderAddressController.text = item.mainText.isNotEmpty ? item.mainText : item.description;
      _suppressSenderListener = false;
      setState(() {
        _showSenderSuggestions = false;
        _senderSuggestions = [];
      });
    } else {
      _suppressReceiverListener = true;
      _receiverAddressController.text = item.mainText.isNotEmpty ? item.mainText : item.description;
      _suppressReceiverListener = false;
      setState(() {
        _showReceiverSuggestions = false;
        _receiverSuggestions = [];
      });
    }

    if (item.placeId.startsWith('dyn-') || item.placeId.startsWith('vn-')) {
      return;
    }

    final provinces = isSender ? _senderProvinces : _receiverProvinces;
    String? matchedProvinceCode = isSender ? _senderProvinceCode : _receiverProvinceCode;
    String? matchedWardCode = isSender ? _senderWardCode : _receiverWardCode;
    List<Map<String, dynamic>> matchedWards = isSender ? _senderWards : _receiverWards;

    String? provHint = item.provinceHint;
    String? communeHint = item.communeHint;
    String formattedAddress = item.description;
    double? lat = item.lat;
    double? lng = item.lng;

    // Only call backend Goong place-detail when prediction doesn't already carry OSM coordinates
    if (!item.placeId.startsWith('osm-') && (lat == null || lng == null) && item.placeId.isNotEmpty) {
      final detail = await LocationService.fetchPlaceDetail(item.placeId);
      if (detail != null && mounted) {
        formattedAddress = (detail['formatted_address'] as String?) ?? formattedAddress;
        final compound = detail['compound'] as Map<String, dynamic>?;
        if (compound != null) {
          provHint ??= compound['province']?.toString();
          communeHint ??= compound['commune']?.toString();
        }
        final loc = detail['geometry']?['location'];
        if (loc != null) {
          lat = (loc['lat'] as num?)?.toDouble() ?? lat;
          lng = (loc['lng'] as num?)?.toDouble() ?? lng;
        }
      }
    }

    if (!mounted) return;

    if (provHint != null && provHint.isNotEmpty) {
      final resolvedP = LocationService.matchProvinceCode(provinces, provHint);
      if (resolvedP != null) {
        matchedProvinceCode = resolvedP;
      }
    }

    if (matchedProvinceCode != null) {
      matchedWards = await LocationService.fetchWards(matchedProvinceCode);
      if (!mounted) return;
      if (communeHint != null && communeHint.isNotEmpty && matchedWards.isNotEmpty) {
        final resolvedW = LocationService.matchWardCode(matchedWards, communeHint);
        if (resolvedW != null) {
          matchedWardCode = resolvedW;
        }
      }
    }

    final matchedProvName = (provinces.firstWhere(
              (p) => '${p['code']}' == matchedProvinceCode,
              orElse: () => {},
            )['fullName'] ??
            provHint ??
            '')
        .toString();
    final matchedWardName = (matchedWards.firstWhere(
              (w) => '${w['code']}' == matchedWardCode,
              orElse: () => {},
            )['fullName'] ??
            communeHint ??
            '')
        .toString();

    final cleanLine1 = LocationService.extractCleanAddressLine1(
      formattedAddress: formattedAddress,
      mainText: item.mainText,
      secondaryText: item.secondaryText,
      wardName: matchedWardName,
      provinceName: matchedProvName,
    );

    final hasValidCoords = lat != null && lng != null && (lat != 0 || lng != 0);

    if (isSender) {
      _suppressSenderListener = true;
      _senderAddressController.text = cleanLine1.isNotEmpty ? cleanLine1 : _senderAddressController.text;
      _suppressSenderListener = false;
      setState(() {
        if (matchedProvinceCode != null) {
          _senderProvinceCode = matchedProvinceCode;
          _senderWards = matchedWards;
        }
        if (matchedWardCode != null) _senderWardCode = matchedWardCode;
        _hasSenderCoords = hasValidCoords;
        if (lat != null && lng != null && (lat != 0 || lng != 0)) {
          _senderLat = lat;
          _senderLng = lng;
        }
      });
      if (_hasSenderCoords) {
        _moveMapSafely(_senderMapController, _senderLat, _senderLng);
      } else {
        _scheduleAutoGeocode(isSender: true);
      }
    } else {
      _suppressReceiverListener = true;
      _receiverAddressController.text = cleanLine1.isNotEmpty ? cleanLine1 : _receiverAddressController.text;
      _suppressReceiverListener = false;
      setState(() {
        if (matchedProvinceCode != null) {
          _receiverProvinceCode = matchedProvinceCode;
          _receiverWards = matchedWards;
        }
        if (matchedWardCode != null) _receiverWardCode = matchedWardCode;
        _hasReceiverCoords = hasValidCoords;
        if (lat != null && lng != null && (lat != 0 || lng != 0)) {
          _receiverLat = lat;
          _receiverLng = lng;
        }
      });
      if (_hasReceiverCoords) {
        _moveMapSafely(_receiverMapController, _receiverLat, _receiverLng);
      } else {
        _scheduleAutoGeocode(isSender: false);
      }
    }
    _calculatePrice();
  }

  bool _isLocatingSender = false;
  bool _isLocatingReceiver = false;

  void _handleMapTap({required bool isSender, required LatLng point}) {
    setState(() {
      if (isSender) {
        _senderLat = point.latitude;
        _senderLng = point.longitude;
        _hasSenderCoords = true;
      } else {
        _receiverLat = point.latitude;
        _receiverLng = point.longitude;
        _hasReceiverCoords = true;
      }
    });
    _moveMapSafely(
      isSender ? _senderMapController : _receiverMapController,
      point.latitude,
      point.longitude,
    );
    _calculatePrice();
  }

  Future<void> _locateCurrentPosition({required bool isSender}) async {
    if ((isSender && _isLocatingSender) || (!isSender && _isLocatingReceiver)) return;

    setState(() {
      if (isSender) {
        _isLocatingSender = true;
      } else {
        _isLocatingReceiver = true;
      }
    });

    try {
      bool serviceEnabled = await Geolocator.isLocationServiceEnabled();
      if (!serviceEnabled) {
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(content: Text('Vui lòng bật dịch vụ vị trí GPS trên thiết bị')),
          );
        }
        return;
      }

      LocationPermission permission = await Geolocator.checkPermission();
      if (permission == LocationPermission.denied) {
        permission = await Geolocator.requestPermission();
        if (permission == LocationPermission.denied) return;
      }

      final pos = await Geolocator.getCurrentPosition(
        locationSettings: const LocationSettings(accuracy: LocationAccuracy.high),
      );
      if (!mounted) return;
      setState(() {
        if (isSender) {
          _senderLat = pos.latitude;
          _senderLng = pos.longitude;
          _hasSenderCoords = true;
        } else {
          _receiverLat = pos.latitude;
          _receiverLng = pos.longitude;
          _hasReceiverCoords = true;
        }
      });
      _moveMapSafely(
        isSender ? _senderMapController : _receiverMapController,
        pos.latitude,
        pos.longitude,
      );

      final rev = await LocationService.reverseGeocode(pos.latitude, pos.longitude);
      if (rev != null && mounted) {
        final shortAddress = rev['shortAddress'] as String? ?? '';
        final formattedAddress = rev['formattedAddress'] as String? ?? '';
        final provHint = rev['province'] as String? ?? '';
        final communeHint = rev['commune'] as String? ?? '';
        final provinces = isSender ? _senderProvinces : _receiverProvinces;

        final matchedProvCode = LocationService.matchProvinceCode(provinces, provHint);
        List<Map<String, dynamic>> nextWards = [];
        String? matchedWardCode;
        if (matchedProvCode != null) {
          nextWards = await LocationService.fetchWards(matchedProvCode);
          if (!mounted) return;
          matchedWardCode = LocationService.matchWardCode(nextWards, communeHint);
        }

        final matchedProvName = matchedProvCode != null
            ? (provinces.firstWhere((p) => '${p['code']}' == matchedProvCode, orElse: () => {})['fullName'] ?? provHint).toString()
            : provHint;
        final matchedWardName = matchedWardCode != null
            ? (nextWards.firstWhere((w) => '${w['code']}' == matchedWardCode, orElse: () => {})['fullName'] ?? communeHint).toString()
            : communeHint;

        final rawDisplay = shortAddress.isNotEmpty ? shortAddress : formattedAddress;
        final cleanedDisplay = LocationService.stripAdminSuffixFromLine1(
          rawDisplay,
          wardName: matchedWardName,
          provinceName: matchedProvName,
        );

        if (mounted) {
          if (isSender) {
            if (cleanedDisplay.isNotEmpty) {
              _suppressSenderListener = true;
              _senderAddressController.text = cleanedDisplay;
              _suppressSenderListener = false;
            }
            setState(() {
              if (matchedProvCode != null) {
                _senderProvinceCode = matchedProvCode;
                _senderWards = nextWards;
                if (matchedWardCode != null) _senderWardCode = matchedWardCode;
              }
            });
          } else {
            if (cleanedDisplay.isNotEmpty) {
              _suppressReceiverListener = true;
              _receiverAddressController.text = cleanedDisplay;
              _suppressReceiverListener = false;
            }
            setState(() {
              if (matchedProvCode != null) {
                _receiverProvinceCode = matchedProvCode;
                _receiverWards = nextWards;
                if (matchedWardCode != null) _receiverWardCode = matchedWardCode;
              }
            });
          }
        }
      }
      _calculatePrice();
    } catch (e) {
      debugPrint('Error getting location: $e');
    } finally {
      if (mounted) {
        setState(() {
          if (isSender) {
            _isLocatingSender = false;
          } else {
            _isLocatingReceiver = false;
          }
        });
      }
    }
  }

  @override
  void dispose() {
    _senderDebounceTimer?.cancel();
    _receiverDebounceTimer?.cancel();
    _senderGeocodeTimer?.cancel();
    _receiverGeocodeTimer?.cancel();
    _priceCalcDebounce?.cancel();
    _senderNameController.dispose();
    _senderPhoneController.dispose();
    _senderAddressController.dispose();
    _receiverNameController.dispose();
    _receiverPhoneController.dispose();
    _receiverAddressController.dispose();
    _descriptionController.dispose();
    _declaredValueController.dispose();
    _weightController.dispose();
    _lengthController.dispose();
    _widthController.dispose();
    _heightController.dispose();
    _tempController.dispose();
    _codController.dispose();
    super.dispose();
  }

  double _calculateDistance(double lat1, double lon1, double lat2, double lon2) {
    const p = 0.017453292519943295;
    final a = 0.5 - cos((lat2 - lat1) * p) / 2 +
        cos(lat1 * p) * cos(lat2 * p) * (1 - cos((lon2 - lon1) * p)) / 2;
    return 12742 * sqrt(a);
  }

  Timer? _priceCalcDebounce;

  void _calculatePrice() {
    if (_priceCalcDebounce?.isActive ?? false) _priceCalcDebounce!.cancel();
    _priceCalcDebounce = Timer(const Duration(milliseconds: 400), () async {
      final weight = double.tryParse(_weightController.text) ?? 1.0;
      final length = double.tryParse(_lengthController.text) ?? 10.0;
      final width = double.tryParse(_widthController.text) ?? 10.0;
      final height = double.tryParse(_heightController.text) ?? 10.0;
      final declaredVal = parseCurrencyInput(_declaredValueController.text);

      final volWeight = (length * width * height) / 5000.0;
      final chargeableWeight = weight > volWeight ? weight : volWeight;

      final distance = _calculateDistance(_senderLat, _senderLng, _receiverLat, _receiverLng);

      if (chargeableWeight <= 0) return;

      final res = await OrderService.calculatePricing(
        serviceCode: _serviceLevel.toUpperCase(),
        distanceKm: distance,
        totalWeightKg: chargeableWeight,
        isFragile: _isFragilePackage,
        codAmount: parseCurrencyInput(_codController.text),
      );

      if (mounted) {
        if (res['success'] == true) {
          final data = res['data'];
          setState(() {
            _basePrice = double.tryParse(data['basePrice'].toString()) ?? 20000.0;
            _serviceFee = double.tryParse((data['distanceFee'] ?? 0.0).toString()) ?? 0.0;
            _fuelTax = double.tryParse((data['weightFee'] ?? 0.0).toString()) ?? 0.0;
            final insuranceFee = double.tryParse((data['insuranceFee'] ?? 0.0).toString()) ?? 0.0;
            final fragileSurcharge = double.tryParse((data['fragileSurcharge'] ?? 0.0).toString()) ?? 0.0;
            _serviceFee += fragileSurcharge;
            _fuelTax += insuranceFee;

            _totalCost = double.tryParse(data['totalAmount'].toString()) ?? (_basePrice + _serviceFee + _fuelTax);
          });
        } else {
          _calculatePriceClientSide(
            serviceCode: _serviceLevel.toUpperCase(),
            distanceKm: distance,
            totalWeightKg: chargeableWeight,
            isFragile: _isFragilePackage,
            codAmount: parseCurrencyInput(_codController.text),
            declaredValue: declaredVal,
          );
        }
      }
    });
  }

  void _calculatePriceClientSide({
    required String serviceCode,
    required double distanceKm,
    required double totalWeightKg,
    required bool isFragile,
    required double codAmount,
    required double declaredValue,
  }) {
    double base = 20000.0;
    double freeDist = 2.0;
    double rateDist = 5000.0;
    double freeWt = 1.0;
    double rateWt = 3000.0;

    switch (serviceCode) {
      case 'EXPRESS':
        base = 35000.0;
        rateDist = 8000.0;
        rateWt = 5000.0;
        break;
      case 'SAVING':
        base = 15000.0;
        rateDist = 3000.0;
        rateWt = 2000.0;
        break;
      case 'COLD_CHAIN':
        base = 60000.0;
        rateDist = 12000.0;
        rateWt = 8000.0;
        break;
      case 'STANDARD':
      default:
        base = 20000.0;
        rateDist = 5000.0;
        rateWt = 3000.0;
        break;
    }

    double billableDistance = (distanceKm - freeDist) > 0 ? (distanceKm - freeDist) : 0.0;
    double distanceFee = billableDistance * rateDist;

    double billableWeight = (totalWeightKg - freeWt) > 0 ? (totalWeightKg - freeWt) : 0.0;
    double weightFee = billableWeight * rateWt;

    double fragileSurcharge = isFragile ? 15000.0 : 0.0;
    double insuranceFee = declaredValue > 0 ? declaredValue * 0.005 : 0.0;

    setState(() {
      _basePrice = base;
      _serviceFee = distanceFee + fragileSurcharge;
      _fuelTax = weightFee + insuranceFee;
      _totalCost = base + distanceFee + weightFee + fragileSurcharge + insuranceFee;
    });
  }

  void _submitForm() async {
    if (!(_formKey.currentState?.validate() ?? false)) return;

    setState(() {
      _isSubmitting = true;
    });

    final String senderProvinceName = _senderProvinces.firstWhere(
      (p) => '${p['code']}' == _senderProvinceCode,
      orElse: () => {'fullName': 'Hồ Chí Minh', 'name': 'Hồ Chí Minh'},
    )['fullName'] ?? 'Hồ Chí Minh';

    final String senderWardName = _senderWards.firstWhere(
      (w) => '${w['code']}' == _senderWardCode,
      orElse: () => {'fullName': '', 'name': ''},
    )['fullName'] ?? '';

    final String receiverProvinceName = _receiverProvinces.firstWhere(
      (p) => '${p['code']}' == _receiverProvinceCode,
      orElse: () => {'fullName': 'Hồ Chí Minh', 'name': 'Hồ Chí Minh'},
    )['fullName'] ?? 'Hồ Chí Minh';

    final String receiverWardName = _receiverWards.firstWhere(
      (w) => '${w['code']}' == _receiverWardCode,
      orElse: () => {'fullName': '', 'name': ''},
    )['fullName'] ?? '';

    final weight = double.tryParse(_weightController.text) ?? 1.0;
    final length = double.tryParse(_lengthController.text) ?? 10.0;
    final width = double.tryParse(_widthController.text) ?? 10.0;
    final height = double.tryParse(_heightController.text) ?? 10.0;
    final declaredVal = parseCurrencyInput(_declaredValueController.text);
    final codVal = parseCurrencyInput(_codController.text);
    final bool isExpressOrder = _serviceLevel.toUpperCase() == 'EXPRESS';
    final double expressDistanceKm = _calculateDistance(
      _senderLat,
      _senderLng,
      _receiverLat,
      _receiverLng,
    );

    if (isExpressOrder) {
      String? expressConstraintErr;
      if (expressDistanceKm > 20.0) {
        expressConstraintErr =
            'Dịch vụ Hỏa tốc 2h chỉ hỗ trợ khoảng cách tối đa 20 km (hiện tại ${expressDistanceKm.toStringAsFixed(1)} km).';
      } else if (weight > 30.0) {
        expressConstraintErr =
            'Dịch vụ Hỏa tốc 2h bằng xe máy chỉ hỗ trợ tối đa 30 kg (hiện tại ${weight.toStringAsFixed(1)} kg).';
      } else if (_tempController.text.trim().isNotEmpty) {
        expressConstraintErr =
            'Hàng cần bảo quản nhiệt độ/Đông lạnh không áp dụng cho Hỏa tốc 2h xe máy.';
      }
      if (expressConstraintErr != null) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(expressConstraintErr),
            backgroundColor: AppColors.error,
          ),
        );
        return;
      }
    }

    final String effectivePickupType = isExpressOrder ? 'PICKUP' : _pickupType;
    final now = DateTime.now();
    final pickupDate = _pickupDateOption == 'TOMORROW' ? now.add(const Duration(days: 1)) : now;
    final pickupHour = _pickupShiftOption == 'AFTERNOON' ? 17 : 11;
    final String? scheduledPickupAt = effectivePickupType == 'DROP_OFF'
        ? null
        : isExpressOrder
            ? now.toIso8601String()
            : DateTime(pickupDate.year, pickupDate.month, pickupDate.day, pickupHour, 0).toIso8601String();

    final Map<String, dynamic> payload = _isPaymentLockedForEdit
        ? {
            'senderContact': {
              'fullName': _senderNameController.text.trim().isNotEmpty ? _senderNameController.text.trim() : 'Kho hàng Khách hàng',
              'phone': _senderPhoneController.text.trim().isNotEmpty ? _senderPhoneController.text.trim() : '0900000000',
            },
            'receiverContact': {
              'fullName': _receiverNameController.text.trim(),
              'phone': _receiverPhoneController.text.trim(),
            },
            'packages': [
              {
                'weight': weight,
                'length': length,
                'width': width,
                'height': height,
                'isFragile': _isFragilePackage,
                'description': _descriptionController.text.trim().isNotEmpty ? _descriptionController.text.trim() : 'Hàng hóa tổng hợp',
                'declaredValue': declaredVal > 0 ? declaredVal : null,
                'temperatureRequirement': _tempController.text.isNotEmpty ? _tempController.text.trim() : null,
              }
            ],
          }
        : {
            'serviceCode': _serviceLevel.toUpperCase(),
            'feePayer': _feePayer,
            'paymentMethod': _paymentMethodCode,
            'pickupType': effectivePickupType,
            'scheduledPickupAt': scheduledPickupAt,
            'codAmount': codVal,
            'senderContact': {
              'fullName': _senderNameController.text.trim().isNotEmpty ? _senderNameController.text.trim() : 'Kho hàng Khách hàng',
              'phone': _senderPhoneController.text.trim().isNotEmpty ? _senderPhoneController.text.trim() : '0900000000',
            },
            'receiverContact': {
              'fullName': _receiverNameController.text.trim(),
              'phone': _receiverPhoneController.text.trim(),
            },
            'pickupAddress': LocationService.buildOrderAddressPayload(
              addressLine1: _senderAddressController.text,
              province: senderProvinceName,
              ward: senderWardName,
              wardCode: _senderWardCode,
              latitude: _senderLat,
              longitude: _senderLng,
              hasRealCoords: _hasSenderCoords,
            ),
            'deliveryAddress': LocationService.buildOrderAddressPayload(
              addressLine1: _receiverAddressController.text,
              province: receiverProvinceName,
              ward: receiverWardName,
              wardCode: _receiverWardCode,
              latitude: _receiverLat,
              longitude: _receiverLng,
              hasRealCoords: _hasReceiverCoords,
            ),
            'packages': [
              {
                'weight': weight,
                'length': length,
                'width': width,
                'height': height,
                'isFragile': _isFragilePackage,
                'description': _descriptionController.text.trim().isNotEmpty ? _descriptionController.text.trim() : 'Hàng hóa tổng hợp',
                'declaredValue': declaredVal > 0 ? declaredVal : null,
                'temperatureRequirement': _tempController.text.isNotEmpty ? _tempController.text.trim() : null,
              }
            ],
          };

    final result = _isEditMode
        ? await OrderService.updateOrder(widget.editingOrder!['id'].toString(), payload)
        : await OrderService.createOrder(payload);
    if (!mounted) return;

    setState(() {
      _isSubmitting = false;
    });

    if (result['success'] == true && result['data'] != null) {
      final orderData = result['data'];
      final String generatedOrderCode = orderData['orderCode'] ?? orderData['trackingCode'] ?? orderData['id'] ?? 'ORD-SLP';
      final String pickupTimeStr = 'Hẹn lấy hàng: ${_pickupDateOption == 'TOMORROW' ? 'Ngày mai' : 'Hôm nay'} ca ${_pickupShiftOption == 'AFTERNOON' ? 'Chiều (16:00 - 18:00)' : 'Sáng (10:30 - 12:00)'}';

      showDialog(
        context: context,
        barrierDismissible: false,
        builder: (BuildContext context) {
          return Dialog(
            backgroundColor: AppColors.pureWhite,
            insetPadding: const EdgeInsets.symmetric(horizontal: 24.0, vertical: 24.0),
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18.0)),
            child: Padding(
              padding: const EdgeInsets.fromLTRB(18.0, 20.0, 18.0, 18.0),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Container(
                    width: 52,
                    height: 52,
                    decoration: const BoxDecoration(
                      color: Color(0xFFDCFCE7),
                      shape: BoxShape.circle,
                    ),
                    child: const Icon(
                      Icons.check_circle_rounded,
                      color: Color(0xFF166534),
                      size: 32,
                    ),
                  ),
                  const SizedBox(height: 12.0),
                  Text(
                    _isEditMode ? 'CẬP NHẬT ĐƠN HÀNG THÀNH CÔNG!' : 'TẠO ĐƠN HÀNG THÀNH CÔNG!',
                    style: const TextStyle(
                      fontSize: 16.0,
                      color: AppColors.deepOnyx,
                      fontWeight: FontWeight.w800,
                      letterSpacing: 0.2,
                    ),
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 4.0),
                  Text(
                    _isEditMode
                        ? 'Thông tin đơn hàng đã được lưu lại thành công.'
                        : 'Đơn hàng của bạn đã được ghi nhận trên hệ thống SLP.',
                    style: AppTypography.bodyMd.copyWith(color: AppColors.secondary, fontSize: 12.0),
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 14.0),

                  Container(
                    padding: const EdgeInsets.all(12.0),
                    decoration: BoxDecoration(
                      color: AppColors.surfaceContainerLow,
                      borderRadius: BorderRadius.circular(12.0),
                      border: Border.all(color: AppColors.surfaceContainerHigh),
                    ),
                    child: Column(
                      children: [
                        Row(
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            Text('Mã vận đơn:', style: AppTypography.labelMd.copyWith(color: AppColors.secondary, fontSize: 12.0)),
                            const SizedBox(width: 8.0),
                            Flexible(
                              child: FittedBox(
                                fit: BoxFit.scaleDown,
                                alignment: Alignment.centerRight,
                                child: SelectableText(
                                  generatedOrderCode,
                                  style: const TextStyle(
                                    fontSize: 14.5,
                                    color: AppColors.logisticsRed,
                                    fontWeight: FontWeight.w800,
                                  ),
                                ),
                              ),
                            ),
                          ],
                        ),
                        const Divider(height: 16.0),
                        Row(
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            Text('Tổng tiền cước:', style: AppTypography.labelMd.copyWith(color: AppColors.secondary, fontSize: 12.0)),
                            const SizedBox(width: 8.0),
                            Flexible(
                              child: Text(
                                formatCurrency(_totalCost),
                                style: const TextStyle(
                                  fontSize: 14.5,
                                  color: AppColors.deepOnyx,
                                  fontWeight: FontWeight.w800,
                                ),
                                overflow: TextOverflow.ellipsis,
                              ),
                            ),
                          ],
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 10.0),

                  Container(
                    width: double.infinity,
                    padding: const EdgeInsets.symmetric(horizontal: 12.0, vertical: 8.0),
                    decoration: BoxDecoration(
                      color: const Color(0xFFFEF3C7),
                      borderRadius: BorderRadius.circular(10.0),
                    ),
                    child: Text(
                      pickupTimeStr,
                      style: const TextStyle(
                        color: Color(0xFF92400E),
                        fontWeight: FontWeight.w700,
                        fontSize: 11.5,
                      ),
                      textAlign: TextAlign.center,
                    ),
                  ),
                  const SizedBox(height: 16.0),

                  if (orderData is Map<String, dynamic> &&
                      canPrepayShipping(orderData)) ...[
                    SizedBox(
                      width: double.infinity,
                      height: 44.0,
                      child: ElevatedButton.icon(
                        onPressed: () async {
                          final orderId = (orderData['id'] ?? '').toString();
                          if (orderId.isEmpty) return;
                          final navigator = Navigator.of(context);
                          final messenger = ScaffoldMessenger.of(this.context);
                          navigator.pop();
                          final paid = await showZaloPayPaymentDialog(
                            context: this.context,
                            orderId: orderId,
                            orderCode: generatedOrderCode,
                            transactionType: 'PREPAY_SHIPPING',
                            expectedAmount: _totalCost,
                          );
                          if (!mounted) return;
                          if (paid == true) {
                            messenger.showSnackBar(
                              const SnackBar(
                                content: Text('Thanh toán cước qua ZaloPay thành công!'),
                                backgroundColor: Color(0xFF16A34A),
                              ),
                            );
                          }
                          widget.onOrderCreated();
                        },
                        icon: const Icon(
                          Icons.account_balance_wallet_rounded,
                          color: AppColors.pureWhite,
                          size: 18.0,
                        ),
                        label: const Text(
                          'THANH TOÁN ZALOPAY',
                          style: TextStyle(
                            fontSize: 13.0,
                            color: AppColors.pureWhite,
                            fontWeight: FontWeight.bold,
                            letterSpacing: 0.3,
                          ),
                        ),
                        style: ElevatedButton.styleFrom(
                          backgroundColor: const Color(0xFF0068FF),
                          foregroundColor: AppColors.pureWhite,
                          elevation: 0,
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(10.0),
                          ),
                        ),
                      ),
                    ),
                    const SizedBox(height: 8.0),
                  ],

                  SizedBox(
                    width: double.infinity,
                    height: 44.0,
                    child: ElevatedButton.icon(
                      onPressed: () {
                        Navigator.of(context).pop();
                        widget.onOrderCreated();
                      },
                      icon: const Icon(Icons.check, color: AppColors.pureWhite, size: 18.0),
                      label: const Text(
                        'HOÀN TẤT',
                        style: TextStyle(
                          fontSize: 13.0,
                          color: AppColors.pureWhite,
                          fontWeight: FontWeight.bold,
                          letterSpacing: 0.3,
                        ),
                      ),
                      style: ElevatedButton.styleFrom(
                        backgroundColor: AppColors.deepOnyx,
                        foregroundColor: AppColors.pureWhite,
                        elevation: 0,
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(12.0),
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          );
        },
      );
    } else {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('${result['message'] ?? 'Không thể tạo đơn hàng. Vui lòng thử lại.'}'),
            backgroundColor: Colors.red.shade700,
            duration: const Duration(seconds: 4),
          ),
        );
      }
    }
  }

  // --- EXCEL BULK IMPORT PARSER (26 COLUMNS FULLY SUPPORTED) ---
  Future<void> _pickFile() async {
    try {
      final res = await FilePicker.platform.pickFiles(
        type: FileType.custom,
        allowedExtensions: ['xlsx', 'xls', 'csv'],
        withData: true,
      );

      if (res == null || res.files.isEmpty) return;

      final file = res.files.first;
      final bytes = file.bytes;
      if (bytes == null) return;

      final ext = file.extension?.toLowerCase();

      showDialog(
        context: context,
        barrierDismissible: false,
        builder: (_) => const Center(
          child: CircularProgressIndicator(color: AppColors.logisticsRed),
        ),
      );

      List<Map<String, dynamic>> parsedOrders = [];

      try {
        if (ext == 'csv') {
          final content = String.fromCharCodes(bytes);
          final rows = const CsvToListConverter(eol: '\n').convert(content);

          for (int i = 1; i < rows.length; i++) {
            final row = rows[i];
            if (row.length < 5) continue;

            final String rName = row.length > 5 ? row[5]?.toString().trim() ?? '' : row[0]?.toString().trim() ?? '';
            final String rPhone = row.length > 6 ? row[6]?.toString().trim() ?? '' : row[1]?.toString().trim() ?? '';
            final String rAddr = row.length > 7 ? row[7]?.toString().trim() ?? '' : row[2]?.toString().trim() ?? '';
            final String rWard = row.length > 8 ? row[8]?.toString().trim() ?? '' : '';
            final String rProv = row.length > 9 ? row[9]?.toString().trim() ?? '' : 'Thành phố Hồ Chí Minh';

            if (rName.isEmpty || rPhone.isEmpty || rAddr.isEmpty) continue;

            parsedOrders.add({
              'senderName': row.length > 0 ? row[0]?.toString().trim() ?? '' : '',
              'senderPhone': row.length > 1 ? row[1]?.toString().trim() ?? '' : '',
              'senderAddress': row.length > 2 ? row[2]?.toString().trim() ?? '' : '',
              'senderWard': row.length > 3 ? row[3]?.toString().trim() ?? '' : '',
              'senderProvince': row.length > 4 ? row[4]?.toString().trim() ?? '' : '',
              'receiverName': rName,
              'receiverPhone': rPhone,
              'deliveryAddressText': rAddr,
              'receiverWard': rWard,
              'receiverProvince': rProv,
              'description': row.length > 10 ? row[10]?.toString().trim() ?? 'Hàng hóa tổng hợp' : 'Hàng hóa',
              'weight': double.tryParse(row.length > 11 ? row[11]?.toString().trim() ?? '1.0' : '1.0') ?? 1.0,
              'length': double.tryParse(row.length > 12 ? row[12]?.toString().trim() ?? '10' : '10') ?? 10.0,
              'width': double.tryParse(row.length > 13 ? row[13]?.toString().trim() ?? '10' : '10') ?? 10.0,
              'height': double.tryParse(row.length > 14 ? row[14]?.toString().trim() ?? '10' : '10') ?? 10.0,
              'declaredValue': double.tryParse(row.length > 15 ? row[15]?.toString().trim() ?? '0' : '0') ?? 0.0,
              'isFragile': row.length > 16 && (row[16]?.toString().trim().toLowerCase() == 'có' || row[16]?.toString().trim().toLowerCase() == 'true'),
              'serviceCode': row.length > 18 && row[18].toString().contains('EXPRESS') ? 'EXPRESS' : 'STANDARD',
              'feePayer': row.length > 22 && row[22].toString().contains('RECEIVER') ? 'RECEIVER' : 'SENDER',
              'paymentMethod': row.length > 23 && row[23].toString().contains('COD') ? 'COD' : 'CASH',
              'codAmount': double.tryParse(row.length > 24 ? row[24]?.toString().trim() ?? '0' : '0') ?? 0.0,
            });
          }
        } else if (ext == 'xlsx' || ext == 'xls') {
          final excel = Excel.decodeBytes(bytes);
          final sheet = excel.tables[excel.tables.keys.first];
          if (sheet != null) {
            for (int i = 1; i < sheet.rows.length; i++) {
              final row = sheet.rows[i];
              if (row.length < 5) continue;

              final String rName = row.length > 5 ? row[5]?.value?.toString().trim() ?? '' : row[0]?.value?.toString().trim() ?? '';
              final String rPhone = row.length > 6 ? row[6]?.value?.toString().trim() ?? '' : row[1]?.value?.toString().trim() ?? '';
              final String rAddr = row.length > 7 ? row[7]?.value?.toString().trim() ?? '' : row[2]?.value?.toString().trim() ?? '';
              final String rWard = row.length > 8 ? row[8]?.value?.toString().trim() ?? '' : '';
              final String rProv = row.length > 9 ? row[9]?.value?.toString().trim() ?? '' : 'Thành phố Hồ Chí Minh';

              if (rName.isEmpty || rPhone.isEmpty || rAddr.isEmpty) continue;

              parsedOrders.add({
                'senderName': row.length > 0 ? row[0]?.value?.toString().trim() ?? '' : '',
                'senderPhone': row.length > 1 ? row[1]?.value?.toString().trim() ?? '' : '',
                'senderAddress': row.length > 2 ? row[2]?.value?.toString().trim() ?? '' : '',
                'senderWard': row.length > 3 ? row[3]?.value?.toString().trim() ?? '' : '',
                'senderProvince': row.length > 4 ? row[4]?.value?.toString().trim() ?? '' : '',
                'receiverName': rName,
                'receiverPhone': rPhone,
                'deliveryAddressText': rAddr,
                'receiverWard': rWard,
                'receiverProvince': rProv,
                'description': row.length > 10 ? row[10]?.value?.toString().trim() ?? 'Hàng hóa tổng hợp' : 'Hàng hóa',
                'weight': double.tryParse(row.length > 11 ? row[11]?.value?.toString().trim() ?? '1.0' : '1.0') ?? 1.0,
                'length': double.tryParse(row.length > 12 ? row[12]?.value?.toString().trim() ?? '10' : '10') ?? 10.0,
                'width': double.tryParse(row.length > 13 ? row[13]?.value?.toString().trim() ?? '10' : '10') ?? 10.0,
                'height': double.tryParse(row.length > 14 ? row[14]?.value?.toString().trim() ?? '10' : '10') ?? 10.0,
                'declaredValue': double.tryParse(row.length > 15 ? row[15]?.value?.toString().trim() ?? '0' : '0') ?? 0.0,
                'isFragile': row.length > 16 && (row[16]?.value?.toString().trim().toLowerCase() == 'có' || row[16]?.value?.toString().trim().toLowerCase() == 'true'),
                'serviceCode': row.length > 18 && row[18]?.value?.toString().contains('EXPRESS') == true ? 'EXPRESS' : 'STANDARD',
                'feePayer': row.length > 22 && row[22]?.value?.toString().contains('RECEIVER') == true ? 'RECEIVER' : 'SENDER',
                'paymentMethod': row.length > 23 && row[23]?.value?.toString().contains('COD') == true ? 'COD' : 'CASH',
                'codAmount': double.tryParse(row.length > 24 ? row[24]?.value?.toString().trim() ?? '0' : '0') ?? 0.0,
              });
            }
          }
        }
      } catch (_) {
        parsedOrders = [];
      }

      if (mounted) Navigator.pop(context);

      if (parsedOrders.isEmpty) {
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text('⚠️ Không đọc được dữ liệu. Vui lòng sử dụng file mẫu MAU_FILE_TAO_DON_HANG_LOAT_SLP.xlsx',
                style: AppTypography.labelMd.copyWith(color: AppColors.pureWhite),
              ),
              backgroundColor: AppColors.deepOnyx,
              behavior: SnackBarBehavior.floating,
              duration: const Duration(seconds: 4),
            ),
          );
        }
        return;
      }

      if (mounted) {
        setState(() {
          _isImported = true;
          _importedOrders = parsedOrders;
        });
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('✅ Đã đọc thành công ${parsedOrders.length} đơn hàng từ file Excel!'),
            backgroundColor: const Color(0xFF166534),
            behavior: SnackBarBehavior.floating,
          ),
        );
      }
    } catch (e) {
      if (mounted) {
        try { Navigator.pop(context); } catch (_) {}
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('Lỗi đọc file: $e'),
            backgroundColor: AppColors.error,
          ),
        );
      }
    }
  }

  Future<void> _submitBulkOrders() async {
    setState(() {
      _isBulkSubmitting = true;
      _bulkCreatedProgress = 0;
      _bulkTotalProgress = _importedOrders.length;
    });

    final String defaultSenderName = _senderNameController.text.trim().isNotEmpty ? _senderNameController.text.trim() : 'Kho hàng Khách hàng';
    final String defaultSenderPhone = _senderPhoneController.text.trim().isNotEmpty ? _senderPhoneController.text.trim() : '0900000000';
    final String defaultSenderAddress = _senderAddressController.text.trim().isNotEmpty ? _senderAddressController.text.trim() : '100 Nguyễn Du';
    final String defaultSenderProv = _senderProvinces.firstWhere(
      (p) => '${p['code']}' == _senderProvinceCode,
      orElse: () => {'fullName': 'Thành phố Hồ Chí Minh'},
    )['fullName'] ?? 'Thành phố Hồ Chí Minh';
    final String defaultSenderWard = _senderWards.firstWhere(
      (w) => '${w['code']}' == _senderWardCode,
      orElse: () => {'fullName': 'Phường Bến Thành'},
    )['fullName'] ?? 'Phường Bến Thành';

    final List<String> codes = [];
    for (int i = 0; i < _importedOrders.length; i++) {
      final order = _importedOrders[i];
      if (mounted) {
        setState(() {
          _bulkCreatedProgress = i + 1;
        });
      }

      final hasRowSenderAddr = (order['senderAddress'] as String?)?.trim().isNotEmpty == true;
      final hasRowSenderWard = (order['senderWard'] as String?)?.trim().isNotEmpty == true;
      final hasRowSenderProv = (order['senderProvince'] as String?)?.trim().isNotEmpty == true;
      final hasRowSenderOverride = hasRowSenderAddr || hasRowSenderWard || hasRowSenderProv;

      final sName = (order['senderName'] as String?).toString().trim().isNotEmpty ? order['senderName'] : defaultSenderName;
      final sPhone = (order['senderPhone'] as String?).toString().trim().isNotEmpty ? order['senderPhone'] : defaultSenderPhone;
      final sAddr = hasRowSenderAddr ? order['senderAddress'] : defaultSenderAddress;
      final sWard = hasRowSenderWard ? order['senderWard'] : defaultSenderWard;
      final sProv = hasRowSenderProv ? order['senderProvince'] : defaultSenderProv;

      final payload = {
        'serviceCode': order['serviceCode'] ?? 'STANDARD',
        'feePayer': order['feePayer'] ?? 'SENDER',
        'paymentMethod': order['paymentMethod'] ?? 'CASH',
        'pickupType': 'PICKUP',
        'codAmount': order['codAmount'] ?? 0.0,
        'senderContact': {
          'fullName': sName,
          'phone': sPhone,
        },
        'receiverContact': {
          'fullName': order['receiverName'],
          'phone': order['receiverPhone'],
        },
        'pickupAddress': LocationService.buildOrderAddressPayload(
          addressLine1: sAddr.toString(),
          province: sProv.toString(),
          ward: sWard.toString(),
          wardCode: !hasRowSenderOverride ? _senderWardCode : null,
          latitude: _senderLat,
          longitude: _senderLng,
          hasRealCoords: !hasRowSenderOverride && _hasSenderCoords,
        ),
        'deliveryAddress': LocationService.buildOrderAddressPayload(
          addressLine1: (order['deliveryAddressText'] ?? '').toString(),
          province: (order['receiverProvince'] as String?).toString().isNotEmpty ? order['receiverProvince'] : 'Thành phố Hồ Chí Minh',
          ward: (order['receiverWard'] as String?).toString().isNotEmpty ? order['receiverWard'] : '',
          hasRealCoords: false,
        ),
        'packages': [
          {
            'weight': order['weight'] ?? 1.0,
            'length': order['length'] ?? 10.0,
            'width': order['width'] ?? 10.0,
            'height': order['height'] ?? 10.0,
            'isFragile': order['isFragile'] ?? false,
            'description': order['description'] ?? 'Hàng hóa tổng hợp',
            'declaredValue': order['declaredValue'] ?? 0.0,
          }
        ],
      };

      final res = await OrderService.createOrder(payload);
      if (res['success'] == true && res['data'] != null) {
        final code = res['data']['orderCode'] ?? res['data']['id'] ?? 'ORD-GEN';
        codes.add(code);
      }
    }

    if (!mounted) return;
    setState(() {
      _isBulkSubmitting = false;
      _bulkCreatedProgress = 0;
      _bulkTotalProgress = 0;
      _bulkCreatedCodes = codes;
    });
  }

  Widget _buildBulkOrderView() {
    if (_bulkCreatedCodes.isNotEmpty) {
      return _buildBulkSuccessView();
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Container(
          padding: const EdgeInsets.all(20.0),
          decoration: BoxDecoration(
            color: AppColors.surfaceContainerLow,
            borderRadius: AppStyles.roundedXl,
            border: Border.all(color: AppColors.surfaceContainerHigh),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  const Icon(Icons.upload_file, color: AppColors.logisticsRed, size: 28),
                  const SizedBox(width: 10),
                  Text('Tạo Đơn Hàng Loạt Bằng File Excel', style: AppTypography.headlineMd.copyWith(fontWeight: FontWeight.bold)),
                ],
              ),
              const SizedBox(height: 10),
              Text(
                'Tải file mẫu Excel MAU_FILE_TAO_DON_HANG_LOAT_SLP.xlsx đã được nạp sẵn Menu chọn Tỉnh/TP & Phường/Xã chuẩn từ CSDL.',
                style: AppTypography.bodyMd.copyWith(color: AppColors.secondary),
              ),
              const SizedBox(height: 16),
              SizedBox(
                width: double.infinity,
                height: 48,
                child: ElevatedButton.icon(
                  onPressed: _pickFile,
                  icon: const Icon(Icons.file_open, color: Colors.white),
                  label: const Text('TẢI FILE EXCEL LÊN (XLSX / CSV)', style: TextStyle(fontWeight: FontWeight.bold, color: Colors.white)),
                  style: ElevatedButton.styleFrom(
                    backgroundColor: AppColors.logisticsRed,
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                  ),
                ),
              ),
            ],
          ),
        ),
        if (_isImported && _importedOrders.isNotEmpty) ...[
          const SizedBox(height: 24),
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text('Danh sách ${_importedOrders.length} đơn nhập từ Excel', style: AppTypography.headlineMd.copyWith(fontWeight: FontWeight.bold)),
              IconButton(
                icon: const Icon(Icons.delete_outline, color: Colors.red),
                onPressed: () {
                  setState(() {
                    _isImported = false;
                    _importedOrders = [];
                  });
                },
              ),
            ],
          ),
          const SizedBox(height: 12),
          ListView.builder(
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            itemCount: _importedOrders.length,
            itemBuilder: (ctx, idx) {
              final item = _importedOrders[idx];
              return Container(
                margin: const EdgeInsets.only(bottom: 10),
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: Colors.white,
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: Colors.grey.shade200),
                ),
                child: Row(
                  children: [
                    CircleAvatar(
                      backgroundColor: Colors.red.shade50,
                      child: Text('${idx + 1}', style: const TextStyle(color: AppColors.logisticsRed, fontWeight: FontWeight.bold)),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text('${item['receiverName']} - ${item['receiverPhone']}', style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 13)),
                          const SizedBox(height: 2),
                          Text('${item['deliveryAddressText']}, ${item['receiverWard']}, ${item['receiverProvince']}', style: TextStyle(color: Colors.grey.shade600, fontSize: 11)),
                          const SizedBox(height: 2),
                          Text('Hàng: ${item['description']} (${item['weight']}kg)', style: const TextStyle(color: AppColors.logisticsRed, fontSize: 11, fontWeight: FontWeight.w600)),
                        ],
                      ),
                    ),
                  ],
                ),
              );
            },
          ),
          const SizedBox(height: 20),
          SizedBox(
            width: double.infinity,
            height: 52,
            child: ElevatedButton(
              onPressed: _isBulkSubmitting ? null : _submitBulkOrders,
              style: ElevatedButton.styleFrom(
                backgroundColor: AppColors.deepOnyx,
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
              ),
              child: _isBulkSubmitting
                  ? Row(
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: [
                        const SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2),
                        ),
                        const SizedBox(width: 10),
                        Text(
                          'ĐANG TẠO $_bulkCreatedProgress/$_bulkTotalProgress ĐƠN...',
                          style: const TextStyle(fontWeight: FontWeight.bold, color: Colors.white),
                        ),
                      ],
                    )
                  : Text('XÁC NHẬN TẠO ${_importedOrders.length} ĐƠN HÀNG', style: const TextStyle(fontWeight: FontWeight.bold, color: Colors.white)),
            ),
          ),
        ],
      ],
    );
  }

  Widget _buildBulkSuccessView() {
    return Column(
      children: [
        Container(
          padding: const EdgeInsets.all(16.0),
          decoration: const BoxDecoration(
            color: Color(0xFFDCFCE7),
            shape: BoxShape.circle,
          ),
          child: const Icon(
            Icons.check_circle,
            color: Color(0xFF166534),
            size: 48.0,
          ),
        ),
        const SizedBox(height: 20.0),
        Text('TẠO HÀNG LOẠT THÀNH CÔNG!', style: AppTypography.headlineMd.copyWith(fontWeight: FontWeight.bold)),
        const SizedBox(height: 8.0),
        Text('Đã khởi tạo thành công ${_bulkCreatedCodes.length} đơn hàng trên hệ thống.', style: AppTypography.bodyMd.copyWith(color: AppColors.secondary)),
        const SizedBox(height: 20.0),
        SizedBox(
          width: double.infinity,
          height: 50.0,
          child: ElevatedButton(
            onPressed: () {
              setState(() {
                _bulkCreatedCodes = [];
                _importedOrders = [];
                _isImported = false;
              });
              widget.onOrderCreated();
            },
            style: ElevatedButton.styleFrom(
              backgroundColor: AppColors.deepOnyx,
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12.0)),
            ),
            child: const Text('HOÀN TẤT', style: TextStyle(fontWeight: FontWeight.bold, color: Colors.white)),
          ),
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final body = SingleChildScrollView(
      physics: const BouncingScrollPhysics(),
      padding: const EdgeInsets.symmetric(
        horizontal: AppStyles.marginMobile,
        vertical: 24.0,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (_isPaymentLockedForEdit)
            Container(
              width: double.infinity,
              margin: const EdgeInsets.only(bottom: 16.0),
              padding: const EdgeInsets.all(12.0),
              decoration: BoxDecoration(
                color: Colors.amber.shade50,
                borderRadius: BorderRadius.circular(10.0),
                border: Border.all(color: Colors.amber.shade300),
              ),
              child: const Row(
                children: [
                  Icon(Icons.info_outline, color: Color(0xFFB45309), size: 18),
                  SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      'Đơn hàng đã thanh toán cước — chỉ hỗ trợ cập nhật Tên/SĐT người gửi, người nhận và mô tả hàng hóa.',
                      style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: Color(0xFF92400E)),
                    ),
                  ),
                ],
              ),
            ),
          if (!_isEditMode)
            Container(
            margin: const EdgeInsets.only(bottom: 20.0),
            padding: const EdgeInsets.all(4.0),
            decoration: BoxDecoration(
              color: AppColors.surfaceContainerLow,
              borderRadius: BorderRadius.circular(12.0),
              border: Border.all(color: AppColors.surfaceContainerHighest),
            ),
            child: Row(
              children: [
                Expanded(
                  child: GestureDetector(
                    onTap: () {
                      setState(() {
                        _orderType = 0;
                      });
                    },
                    child: Container(
                      padding: const EdgeInsets.symmetric(vertical: 12.0),
                      decoration: BoxDecoration(
                        color: _orderType == 0 ? AppColors.logisticsRed : Colors.transparent,
                        borderRadius: BorderRadius.circular(8.0),
                      ),
                      alignment: Alignment.center,
                      child: Text(
                        'Đơn lẻ',
                        style: AppTypography.labelLg.copyWith(
                          color: _orderType == 0 ? AppColors.pureWhite : AppColors.secondary,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                    ),
                  ),
                ),
                Expanded(
                  child: GestureDetector(
                    onTap: () {
                      setState(() {
                        _orderType = 1;
                      });
                    },
                    child: Container(
                      padding: const EdgeInsets.symmetric(vertical: 12.0),
                      decoration: BoxDecoration(
                        color: _orderType == 1 ? AppColors.logisticsRed : Colors.transparent,
                        borderRadius: BorderRadius.circular(8.0),
                      ),
                      alignment: Alignment.center,
                      child: Text(
                        'Hàng loạt (Excel)',
                        style: AppTypography.labelLg.copyWith(
                          color: _orderType == 1 ? AppColors.pureWhite : AppColors.secondary,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
          if (_orderType == 1)
            _buildBulkOrderView()
          else
            Form(
              key: _formKey,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  OrderStepIndicator(currentStep: _currentStep),
                  const SizedBox(height: 24.0),

                  if (_currentStep == 0) ...[
                    // Section 1: Pickup Info
                    const FormSectionHeader(num: 1, title: 'Thông tin người gửi & điểm lấy hàng'),
                    const SizedBox(height: 12.0),
                    if (!_isPaymentLockedForEdit) ...[
                      SavedAddressSelector(
                        savedAddresses: _savedAddresses,
                        selectedAddressId: _selectedSenderAddressId,
                        isLoading: _loadingSavedAddresses,
                        onSelectAddress: (item) => _applySavedAddressToSender(item),
                        onSelectManual: _clearSelectedSavedAddress,
                        onRefreshAddresses: _loadSavedAddressesAndProfile,
                      ),
                      const SizedBox(height: 12.0),
                    ],
                    FormCard(
                      children: [
                        _buildTextField(
                          'Họ tên người gửi',
                          'Tên đầy đủ hoặc Tên công ty',
                          _senderNameController,
                          readOnly: _isPaymentLockedForEdit || (_selectedSenderAddressId != null && _selectedSenderAddressId!.isNotEmpty),
                        ),
                        const SizedBox(height: 16.0),
                        _buildTextField(
                          'Số điện thoại',
                          '+84 000 000 000',
                          _senderPhoneController,
                          isPhone: true,
                          readOnly: _isPaymentLockedForEdit || (_selectedSenderAddressId != null && _selectedSenderAddressId!.isNotEmpty),
                        ),
                        const SizedBox(height: 16.0),
                        _buildLockedSection(
                          locked: _selectedSenderAddressId != null && _selectedSenderAddressId!.isNotEmpty,
                          Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              _buildAddressFormFieldsGroup(
                                titlePrefix: 'Người gửi',
                                selectedProvinceCode: _senderProvinceCode,
                                selectedWardCode: _senderWardCode,
                                provinces: _senderProvinces,
                                wards: _senderWards,
                                onProvinceChanged: (code) async {
                                  setState(() {
                                    _senderProvinceCode = code;
                                    _senderWardCode = null;
                                    _senderWards = [];
                                    _hasSenderCoords = false;
                                  });
                                  if (code != null) {
                                    final w = await LocationService.fetchWards(code);
                                    if (mounted) {
                                      setState(() {
                                        _senderWards = w;
                                      });
                                    }
                                  }
                                },
                                onWardChanged: (code) {
                                  setState(() {
                                    _senderWardCode = code;
                                    _hasSenderCoords = false;
                                  });
                                  _scheduleAutoGeocode(isSender: true);
                                },
                                addressController: _senderAddressController,
                                suggestions: _senderSuggestions,
                                showSuggestions: _showSenderSuggestions,
                                loadingSuggestions: _loadingSenderSuggestions,
                                onFocusChange: (focus) {
                                  setState(() {
                                    _showSenderSuggestions = focus;
                                    if (focus) _showReceiverSuggestions = false;
                                  });
                                },
                                onSelectSuggestion: (item) {
                                  _handleSelectSuggestion(item: item, isSender: true);
                                },
                              ),
                              const SizedBox(height: 16.0),
                              AddressMapPreview(
                                isSender: true,
                                lat: _senderLat,
                                lng: _senderLng,
                                mapController: _senderMapController,
                                isLocating: _isLocatingSender,
                                hasRealCoords: _hasSenderCoords,
                                onLocate: () => _locateCurrentPosition(isSender: true),
                                onMapTap: (point) => _handleMapTap(isSender: true, point: point),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 28.0),

                    // Section 2: Delivery Info
                    const FormSectionHeader(num: 2, title: 'Thông tin người nhận & điểm giao hàng'),
                    const SizedBox(height: 12.0),
                    FormCard(
                      children: [
                        _buildTextField('Họ tên người nhận', 'Tên đầy đủ hoặc Tên công ty', _receiverNameController),
                        const SizedBox(height: 16.0),
                        _buildTextField('Số điện thoại', '+84 000 000 000', _receiverPhoneController, isPhone: true),
                        const SizedBox(height: 16.0),
                        _buildLockedSection(
                          Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              _buildAddressFormFieldsGroup(
                                titlePrefix: 'Người nhận',
                                selectedProvinceCode: _receiverProvinceCode,
                                selectedWardCode: _receiverWardCode,
                                provinces: _receiverProvinces,
                                wards: _receiverWards,
                                onProvinceChanged: (code) async {
                                  setState(() {
                                    _receiverProvinceCode = code;
                                    _receiverWardCode = null;
                                    _receiverWards = [];
                                    _hasReceiverCoords = false;
                                  });
                                  if (code != null) {
                                    final w = await LocationService.fetchWards(code);
                                    if (mounted) {
                                      setState(() {
                                        _receiverWards = w;
                                      });
                                    }
                                  }
                                },
                                onWardChanged: (code) {
                                  setState(() {
                                    _receiverWardCode = code;
                                    _hasReceiverCoords = false;
                                  });
                                  _scheduleAutoGeocode(isSender: false);
                                },
                                addressController: _receiverAddressController,
                                suggestions: _receiverSuggestions,
                                showSuggestions: _showReceiverSuggestions,
                                loadingSuggestions: _loadingReceiverSuggestions,
                                onFocusChange: (focus) {
                                  setState(() {
                                    _showReceiverSuggestions = focus;
                                    if (focus) _showSenderSuggestions = false;
                                  });
                                },
                                onSelectSuggestion: (item) {
                                  _handleSelectSuggestion(item: item, isSender: false);
                                },
                              ),
                              const SizedBox(height: 16.0),
                              AddressMapPreview(
                                isSender: false,
                                lat: _receiverLat,
                                lng: _receiverLng,
                                mapController: _receiverMapController,
                                isLocating: _isLocatingReceiver,
                                hasRealCoords: _hasReceiverCoords,
                                onLocate: () => _locateCurrentPosition(isSender: false),
                                onMapTap: (point) => _handleMapTap(isSender: false, point: point),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 32.0),

                    SizedBox(
                      width: double.infinity,
                      height: 52.0,
                      child: ElevatedButton(
                        onPressed: _nextStep,
                        style: ElevatedButton.styleFrom(
                          backgroundColor: AppColors.logisticsRed,
                          foregroundColor: AppColors.pureWhite,
                          shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedLg),
                          elevation: 0,
                        ),
                        child: Row(
                          mainAxisAlignment: MainAxisAlignment.center,
                          children: [
                            Text('TIẾP TỤC BƯỚC 3', style: AppTypography.button.copyWith(color: AppColors.pureWhite)),
                            const SizedBox(width: 8.0),
                            const Icon(Icons.arrow_forward, size: 16.0),
                          ],
                        ),
                      ),
                    ),
                    const SizedBox(height: 32.0),
                  ] else if (_currentStep == 1) ...[
                    // Section 3: Package Details
                    const FormSectionHeader(num: 3, title: 'Thông tin gói hàng & bảo hiểm'),
                    const SizedBox(height: 12.0),
                    FormCard(
                      children: [
                        _buildTextField(
                          'Mô tả chi tiết danh mục hàng hóa',
                          'Ví dụ: Quần áo, Điện thoại, Nồi chiên...',
                          _descriptionController,
                        ),
                        const SizedBox(height: 16.0),
                        _buildLockedSection(
                          Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              _buildTextField('Khai giá hàng hóa (VNĐ)', '0', _declaredValueController, isNumber: true, isOptional: true, isCurrency: true),
                              const SizedBox(height: 14.0),
                              _buildTextField('Trọng lượng (kg)', '1.0', _weightController, isNumber: true),
                              const SizedBox(height: 16.0),
                              Row(
                                children: [
                                  Expanded(child: _buildTextField('Dài (cm)', '10', _lengthController, isNumber: true)),
                                  const SizedBox(width: 8.0),
                                  Expanded(child: _buildTextField('Rộng (cm)', '10', _widthController, isNumber: true)),
                                  const SizedBox(width: 8.0),
                                  Expanded(child: _buildTextField('Cao (cm)', '10', _heightController, isNumber: true)),
                                ],
                              ),
                              const SizedBox(height: 16.0),
                              _buildTextField(
                                'Yêu cầu nhiệt độ (nếu có)',
                                'Ví dụ: -18°C hoặc 2°C - 8°C',
                                _tempController,
                                isOptional: true,
                              ),
                              const SizedBox(height: 16.0),
                              Row(
                                children: [
                                  Checkbox(
                                    value: _isFragilePackage,
                                    activeColor: AppColors.logisticsRed,
                                    onChanged: (val) {
                                      if (val != null) {
                                        setState(() {
                                          _isFragilePackage = val;
                                          _calculatePrice();
                                        });
                                      }
                                    },
                                  ),
                                  Expanded(
                                    child: Text(
                                      'HÀNG DỄ VỠ / CẦN NHẸ TAY (Phụ thu 15.000đ)',
                                      style: AppTypography.bodyMd.copyWith(color: AppColors.deepOnyx, fontWeight: FontWeight.bold, fontSize: 12.0),
                                    ),
                                  ),
                                ],
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 28.0),

                    // Section 4: Service Options
                    const FormSectionHeader(num: 4, title: 'Gói dịch vụ vận chuyển'),
                    const SizedBox(height: 12.0),
                    _buildLockedSection(
                      Column(
                        children: [
                          ServiceOptionCard(
                            code: 'EXPRESS',
                            title: 'Velocity Express (Hỏa Tốc 2h)',
                            subtitle: 'Giao hàng hỏa tốc trong vòng 2h nội tỉnh (<= 20km, <= 30kg).',
                            priceText: '35.000đ',
                            isSelected: _serviceLevel == 'EXPRESS',
                            onTap: () => setState(() {
                              _serviceLevel = 'EXPRESS';
                              _pickupType = 'PICKUP';
                              _calculatePrice();
                            }),
                          ),
                          if (_serviceLevel == 'EXPRESS') ...[
                            Builder(
                              builder: (context) {
                                final double dKm = _calculateDistance(
                                  _senderLat,
                                  _senderLng,
                                  _receiverLat,
                                  _receiverLng,
                                );
                                final double wt = double.tryParse(_weightController.text) ?? 1.0;
                                final bool overDist = _hasSenderCoords && _hasReceiverCoords && dKm > 20.0;
                                final bool overWeight = wt > 30.0;
                                final bool hasColdTemp = _tempController.text.trim().isNotEmpty;
                                if (!overDist && !overWeight && !hasColdTemp) {
                                  return const SizedBox.shrink();
                                }
                                final String warningText = overDist
                                    ? 'Khoảng cách hiện tại ${dKm.toStringAsFixed(1)} km vượt quá giới hạn 20 km của Hỏa tốc 2h.'
                                    : overWeight
                                        ? 'Khối lượng ${wt.toStringAsFixed(1)} kg vượt quá giới hạn 30 kg của xe máy Hỏa tốc 2h.'
                                        : 'Hàng cần kiểm soát nhiệt độ / Đông lạnh không hỗ trợ Hỏa tốc 2h.';
                                return Container(
                                  margin: const EdgeInsets.only(top: 10.0),
                                  padding: const EdgeInsets.all(10.0),
                                  decoration: BoxDecoration(
                                    color: Colors.red.shade50,
                                    borderRadius: BorderRadius.circular(8.0),
                                    border: Border.all(color: Colors.red.shade200),
                                  ),
                                  child: Row(
                                    children: [
                                      Icon(Icons.warning_amber_rounded, color: Colors.red.shade700, size: 18),
                                      const SizedBox(width: 8),
                                      Expanded(
                                        child: Text(
                                          warningText,
                                          style: TextStyle(
                                            fontSize: 11.5,
                                            fontWeight: FontWeight.w600,
                                            color: Colors.red.shade800,
                                          ),
                                        ),
                                      ),
                                    ],
                                  ),
                                );
                              },
                            ),
                          ],
                          const SizedBox(height: 10.0),
                          ServiceOptionCard(
                            code: 'STANDARD',
                            title: 'Velocity Standard (Tiêu Chuẩn 24h)',
                            subtitle: 'Giao hàng tiêu chuẩn trong vòng 24h.',
                            priceText: '20.000đ',
                            isSelected: _serviceLevel == 'STANDARD',
                            onTap: () => setState(() { _serviceLevel = 'STANDARD'; _calculatePrice(); }),
                          ),
                          const SizedBox(height: 10.0),
                          ServiceOptionCard(
                            code: 'SAVING',
                            title: 'Velocity Saving (Tiết Kiệm)',
                            subtitle: 'Cước phí tối ưu, giao từ 3-5 ngày.',
                            priceText: '15.000đ',
                            isSelected: _serviceLevel == 'SAVING',
                            onTap: () => setState(() { _serviceLevel = 'SAVING'; _calculatePrice(); }),
                          ),
                          const SizedBox(height: 10.0),
                          ServiceOptionCard(
                            code: 'COLD_CHAIN',
                            title: 'Chuỗi Cung Ứng Lạnh (Cold Chain)',
                            subtitle: 'Xe tải lạnh chuyên dụng, bảo quản nhiệt độ (2°C - 8°C / -18°C).',
                            priceText: '60.000đ',
                            isSelected: _serviceLevel == 'COLD_CHAIN',
                            onTap: () => setState(() { _serviceLevel = 'COLD_CHAIN'; _calculatePrice(); }),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 32.0),

                    Row(
                      children: [
                        Expanded(
                          flex: 2,
                          child: SizedBox(
                            height: 52.0,
                            child: OutlinedButton(
                              onPressed: _prevStep,
                              style: OutlinedButton.styleFrom(
                                foregroundColor: AppColors.deepOnyx,
                                padding: const EdgeInsets.symmetric(horizontal: 10.0),
                                side: const BorderSide(color: AppColors.surfaceContainerHigh, width: 1.5),
                                shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedLg),
                              ),
                              child: const Text(
                                'QUAY LẠI',
                                style: TextStyle(fontWeight: FontWeight.bold),
                                overflow: TextOverflow.ellipsis,
                              ),
                            ),
                          ),
                        ),
                        const SizedBox(width: 10.0),
                        Expanded(
                          flex: 3,
                          child: SizedBox(
                            height: 52.0,
                            child: ElevatedButton(
                              onPressed: _nextStep,
                              style: ElevatedButton.styleFrom(
                                backgroundColor: AppColors.logisticsRed,
                                foregroundColor: AppColors.pureWhite,
                                padding: const EdgeInsets.symmetric(horizontal: 10.0),
                                shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedLg),
                                elevation: 0,
                              ),
                              child: FittedBox(
                                fit: BoxFit.scaleDown,
                                child: Row(
                                  mainAxisAlignment: MainAxisAlignment.center,
                                  children: [
                                    Text('TIẾP TỤC BƯỚC 4', style: AppTypography.button.copyWith(color: AppColors.pureWhite)),
                                    const SizedBox(width: 6.0),
                                    const Icon(Icons.arrow_forward, size: 16.0),
                                  ],
                                ),
                              ),
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 32.0),
                  ] else ...[
                    // Step 4: Logistics Schedule & Payment Options
                    const FormSectionHeader(num: 4, title: 'Lịch hẹn lấy hàng & Thanh toán'),
                    const SizedBox(height: 12.0),
                    _buildLockedSection(
                      FormCard(
                        children: [
                          // Hình thức gửi hàng
                          Text('Hình thức gửi hàng', style: AppTypography.labelLg.copyWith(fontWeight: FontWeight.bold)),
                          const SizedBox(height: 8.0),
                          if (_serviceLevel.toUpperCase() == 'EXPRESS') ...[
                            Container(
                              width: double.infinity,
                              padding: const EdgeInsets.all(12.0),
                              decoration: BoxDecoration(
                                color: const Color(0xFFECFDF5),
                                borderRadius: BorderRadius.circular(10.0),
                                border: Border.all(color: const Color(0xFF6EE7B7)),
                              ),
                              child: const Row(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Icon(Icons.bolt, color: Color(0xFF059669), size: 20),
                                  SizedBox(width: 8),
                                  Expanded(
                                    child: Text(
                                      'Hỏa tốc 2h: Shipper lấy tận nơi và giao thẳng tới người nhận (không qua ca kho). Tài xế sẽ được điều phối ngay khi bạn bấm Sẵn sàng lấy hàng.',
                                      style: TextStyle(
                                        fontSize: 12,
                                        fontWeight: FontWeight.w600,
                                        color: Color(0xFF065F46),
                                        height: 1.35,
                                      ),
                                    ),
                                  ),
                                ],
                              ),
                            ),
                            const SizedBox(height: 20.0),
                          ] else ...[
                            SegmentedToggle<String>(
                              selectedValue: _pickupType,
                              options: const {
                                'PICKUP': 'Shipper lấy tận nơi',
                                'DROP_OFF': 'Tự gửi bưu cục',
                              },
                              onChanged: (val) { setState(() => _pickupType = val); },
                            ),
                            const SizedBox(height: 14.0),

                            // Lịch hẹn lấy hàng (Ngày & Ca lấy)
                            Text('Lịch hẹn Shipper lấy hàng', style: AppTypography.labelLg.copyWith(fontWeight: FontWeight.bold)),
                            const SizedBox(height: 8.0),
                            Text('Ngày lấy:', style: AppTypography.labelMd.copyWith(color: AppColors.secondary)),
                            const SizedBox(height: 6.0),
                            SegmentedToggle<String>(
                              selectedValue: _pickupDateOption,
                              options: const {
                                'TODAY': 'Hôm nay',
                                'TOMORROW': 'Ngày mai',
                              },
                              onChanged: (val) => setState(() => _pickupDateOption = val),
                            ),
                            const SizedBox(height: 10.0),
                            Text('Ca lấy hàng:', style: AppTypography.labelMd.copyWith(color: AppColors.secondary)),
                            const SizedBox(height: 6.0),
                            SegmentedToggle<String>(
                              selectedValue: _pickupShiftOption,
                              options: const {
                                'MORNING': 'Ca sáng (10:30-12:00)',
                                'AFTERNOON': 'Ca chiều (16:00-18:00)',
                              },
                              onChanged: (val) => setState(() => _pickupShiftOption = val),
                            ),
                            const SizedBox(height: 14.0),
                          ],

                          // Người chịu phí (SENDER / RECEIVER)
                          Text('Người chịu phí ship', style: AppTypography.labelLg.copyWith(fontWeight: FontWeight.bold)),
                          const SizedBox(height: 8.0),
                          SegmentedToggle<String>(
                            selectedValue: _feePayer,
                            options: const {
                              'SENDER': 'Người gửi trả',
                              'RECEIVER': 'Người nhận trả',
                            },
                            onChanged: (val) { setState(() => _feePayer = val); },
                          ),
                          const SizedBox(height: 14.0),

                          // Phương thức thanh toán
                          Text('Phương thức thanh toán', style: AppTypography.labelLg.copyWith(fontWeight: FontWeight.bold)),
                          const SizedBox(height: 8.0),
                          DropdownButtonFormField<String>(
                            isExpanded: true,
                            value: const {'CASH', 'COD', 'BANK_TRANSFER', 'E_WALLET', 'ZALOPAY'}
                                    .contains(_paymentMethodCode)
                                ? _paymentMethodCode
                                : 'CASH',
                            dropdownColor: Colors.white,
                            borderRadius: BorderRadius.circular(12.0),
                            elevation: 4,
                            icon: const Icon(Icons.keyboard_arrow_down_rounded, size: 20.0),
                            style: const TextStyle(fontSize: 13.0, color: AppColors.deepOnyx, fontWeight: FontWeight.w500),
                            decoration: InputDecoration(
                              filled: true,
                              fillColor: Colors.white,
                              contentPadding: const EdgeInsets.symmetric(horizontal: 12.0, vertical: 10.0),
                              border: OutlineInputBorder(borderRadius: BorderRadius.circular(10.0)),
                              enabledBorder: OutlineInputBorder(
                                borderRadius: BorderRadius.circular(10.0),
                                borderSide: const BorderSide(color: Color(0xFFD1D5DB)),
                              ),
                            ),
                            items: const [
                              DropdownMenuItem(value: 'CASH', child: Text('Tiền mặt (CASH)', overflow: TextOverflow.ellipsis)),
                              DropdownMenuItem(value: 'COD', child: Text('Thu hộ COD (Thanh toán khi nhận)', overflow: TextOverflow.ellipsis)),
                              DropdownMenuItem(value: 'BANK_TRANSFER', child: Text('Chuyển khoản ngân hàng', overflow: TextOverflow.ellipsis)),
                              DropdownMenuItem(value: 'E_WALLET', child: Text('Ví điện tử (ZaloPay / MoMo)', overflow: TextOverflow.ellipsis)),
                              DropdownMenuItem(value: 'ZALOPAY', child: Text('Ví ZaloPay (Đã thanh toán)', overflow: TextOverflow.ellipsis)),
                            ],
                            onChanged: (val) {
                              if (val != null) {
                                setState(() {
                                  _paymentMethodCode = val;
                                  _calculatePrice();
                                });
                              }
                            },
                          ),
                          const SizedBox(height: 14.0),
                          _buildTextField(
                            'Tiền thu hộ COD (nếu có)',
                            '0',
                            _codController,
                            isNumber: true,
                            isCurrency: true,
                            isOptional: true,
                          ),
                          const SizedBox(height: 4.0),
                          Text(
                            '* Số tiền shipper thu hộ người gửi khi giao thành công (nếu không thu hộ hãy để trống hoặc 0).',
                            style: TextStyle(fontSize: 10.5, color: Colors.grey.shade500, height: 1.3),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 18.0),

                    // Order Price Summary Card
                    PriceSummaryCard(
                      basePrice: _basePrice,
                      serviceFee: _serviceFee,
                      fuelTax: _fuelTax,
                      totalCost: _totalCost,
                      codAmount: parseCurrencyInput(_codController.text),
                      formatCurrency: formatCurrency,
                    ),
                    const SizedBox(height: 20.0),

                    Row(
                      children: [
                        Expanded(
                          flex: 2,
                          child: SizedBox(
                            height: 46.0,
                            child: OutlinedButton(
                              onPressed: _prevStep,
                              style: OutlinedButton.styleFrom(
                                foregroundColor: AppColors.deepOnyx,
                                padding: const EdgeInsets.symmetric(horizontal: 10.0),
                                side: const BorderSide(color: AppColors.surfaceContainerHigh, width: 1.5),
                                shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedLg),
                              ),
                              child: const Text('QUAY LẠI', style: TextStyle(fontWeight: FontWeight.bold, fontSize: 13.0)),
                            ),
                          ),
                        ),
                        const SizedBox(width: 10.0),
                        Expanded(
                          flex: 3,
                          child: SizedBox(
                            height: 46.0,
                            child: ElevatedButton(
                              onPressed: _isSubmitting ? null : _submitForm,
                              style: ElevatedButton.styleFrom(
                                backgroundColor: AppColors.logisticsRed,
                                foregroundColor: AppColors.pureWhite,
                                padding: const EdgeInsets.symmetric(horizontal: 10.0),
                                shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedLg),
                                elevation: 0,
                              ),
                              child: _isSubmitting
                                  ? const SizedBox(
                                      width: 20.0,
                                      height: 20.0,
                                      child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2.2),
                                    )
                                  : FittedBox(
                                      fit: BoxFit.scaleDown,
                                      child: Row(
                                        mainAxisAlignment: MainAxisAlignment.center,
                                        children: [
                                          Text(
                                            _isEditMode ? 'LƯU THAY ĐỔI' : 'ĐỒNG Ý TẠO ĐƠN',
                                            style: AppTypography.button.copyWith(color: AppColors.pureWhite, fontWeight: FontWeight.bold),
                                          ),
                                          const SizedBox(width: 6.0),
                                          const Icon(Icons.check, size: 17.0),
                                        ],
                                      ),
                                    ),
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 24.0),
                  ],
                ],
              ),
            ),
        ],
      ),
    );

    if (_isEditMode) {
      return Scaffold(
        backgroundColor: AppColors.background,
        appBar: AppBar(
          backgroundColor: AppColors.pureWhite,
          foregroundColor: AppColors.deepOnyx,
          elevation: 0.5,
          title: Text(
            'Chỉnh sửa ${widget.editingOrder?['orderCode'] ?? 'đơn hàng'}',
            style: AppTypography.headlineMd.copyWith(fontWeight: FontWeight.bold, fontSize: 15),
          ),
        ),
        body: body,
      );
    }
    return body;
  }

  Widget _buildLockedSection(Widget child, {bool locked = false}) {
    final bool isLocked = _isPaymentLockedForEdit || locked;
    if (!isLocked) return child;
    return AbsorbPointer(
      absorbing: true,
      child: Opacity(
        opacity: 0.72,
        child: child,
      ),
    );
  }

  Widget _buildTextField(
    String label,
    String hint,
    TextEditingController controller, {
    bool isPhone = false,
    bool isNumber = false,
    bool isCurrency = false,
    bool isOptional = false,
    bool readOnly = false,
  }) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Flexible(
              child: Text(
                label,
                style: AppTypography.labelLg.copyWith(fontWeight: FontWeight.bold),
              ),
            ),
            if (!isOptional) const Text(' *', style: TextStyle(color: AppColors.logisticsRed, fontWeight: FontWeight.bold)),
          ],
        ),
        const SizedBox(height: 6.0),
        TextFormField(
          controller: controller,
          readOnly: readOnly,
          enableInteractiveSelection: !readOnly,
          inputFormatters: isCurrency ? [ThousandsSeparatorInputFormatter()] : null,
          keyboardType: isPhone
              ? TextInputType.phone
              : isCurrency
                  ? TextInputType.number
                  : isNumber
                      ? const TextInputType.numberWithOptions(decimal: true)
                      : TextInputType.text,
          validator: (val) {
            if (isOptional) return null;
            if (val == null || val.trim().isEmpty) return 'Vui lòng không để trống ô này';
            return null;
          },
          decoration: InputDecoration(
            filled: readOnly,
            fillColor: readOnly ? const Color(0xFFF1F5F9) : null,
            errorMaxLines: 2,
            hintText: hint,
            hintStyle: TextStyle(color: Colors.grey.shade400, fontSize: 12.0),
            contentPadding: const EdgeInsets.symmetric(horizontal: 14.0, vertical: 12.0),
            border: OutlineInputBorder(borderRadius: BorderRadius.circular(10.0)),
            enabledBorder: OutlineInputBorder(
              borderRadius: BorderRadius.circular(10.0),
              borderSide: BorderSide(color: readOnly ? const Color(0xFFE2E8F0) : const Color(0xFFD1D5DB)),
            ),
            focusedBorder: OutlineInputBorder(
              borderRadius: BorderRadius.circular(10.0),
              borderSide: BorderSide(
                color: readOnly ? const Color(0xFFE2E8F0) : AppColors.logisticsRed,
                width: readOnly ? 1.0 : 1.5,
              ),
            ),
          ),
        ),
      ],
    );
  }

  Widget _buildAddressFormFieldsGroup({
    required String titlePrefix,
    required String? selectedProvinceCode,
    required String? selectedWardCode,
    required List<Map<String, dynamic>> provinces,
    required List<Map<String, dynamic>> wards,
    required ValueChanged<String?> onProvinceChanged,
    required ValueChanged<String?> onWardChanged,
    required TextEditingController addressController,
    required List<AddressPrediction> suggestions,
    required bool showSuggestions,
    required bool loadingSuggestions,
    required ValueChanged<bool> onFocusChange,
    required ValueChanged<AddressPrediction> onSelectSuggestion,
  }) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('Tỉnh / Thành Phố *', style: AppTypography.labelLg.copyWith(fontWeight: FontWeight.bold)),
            const SizedBox(height: 6.0),
            provinces.isEmpty
                ? OutlinedButton.icon(
                    onPressed: _initDataAndLocate,
                    icon: const Icon(Icons.refresh, size: 16.0),
                    label: const Text('Tải lại Tỉnh/TP', style: TextStyle(fontSize: 12.5)),
                    style: OutlinedButton.styleFrom(
                      minimumSize: const Size(double.infinity, 44.0),
                      foregroundColor: AppColors.logisticsRed,
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10.0)),
                    ),
                  )
                : SearchableLocationField(
                    selectedCode: selectedProvinceCode,
                    items: provinces,
                    hintText: '-- Chọn Tỉnh/TP --',
                    sheetTitle: 'Chọn Tỉnh / Thành phố',
                    searchHint: 'Tìm Tỉnh/TP (vd: Ho Chi Minh, Ha Noi...)',
                    prefixIcon: Icons.location_city_rounded,
                    onChanged: onProvinceChanged,
                  ),
          ],
        ),
        const SizedBox(height: 14.0),
        Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('Phường / Xã *', style: AppTypography.labelLg.copyWith(fontWeight: FontWeight.bold)),
            const SizedBox(height: 6.0),
            SearchableLocationField(
              selectedCode: selectedWardCode,
              items: wards,
              hintText: selectedProvinceCode == null ? '-- Chọn Tỉnh/TP trước --' : '-- Chọn Phường/Xã --',
              sheetTitle: 'Chọn Phường / Xã',
              searchHint: 'Tìm Phường/Xã (vd: Tang Nhon Phu, Linh Trung...)',
              prefixIcon: Icons.map_outlined,
              enabled: selectedProvinceCode != null,
              onChanged: onWardChanged,
            ),
          ],
        ),
        const SizedBox(height: 16.0),
        Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('Địa chỉ chi tiết (Số nhà, đường) *', style: AppTypography.labelLg.copyWith(fontWeight: FontWeight.bold)),
            const SizedBox(height: 6.0),
            Focus(
              onFocusChange: onFocusChange,
              child: TextFormField(
                controller: addressController,
                validator: (val) {
                  if (val == null || val.trim().isEmpty) return 'Vui lòng nhập số nhà, đường';
                  return null;
                },
                decoration: InputDecoration(
                  hintText: 'Ví dụ: 123 Nguyễn Trãi',
                  hintStyle: TextStyle(color: Colors.grey.shade400, fontSize: 12.0),
                  contentPadding: const EdgeInsets.symmetric(horizontal: 14.0, vertical: 12.0),
                  border: OutlineInputBorder(borderRadius: BorderRadius.circular(10.0)),
                  focusedBorder: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(10.0),
                    borderSide: const BorderSide(color: AppColors.logisticsRed, width: 1.5),
                  ),
                ),
              ),
            ),
            if (showSuggestions && (loadingSuggestions || suggestions.isNotEmpty)) ...[
              Container(
                margin: const EdgeInsets.only(top: 4.0),
                decoration: BoxDecoration(
                  color: Colors.white,
                  borderRadius: BorderRadius.circular(10.0),
                  border: Border.all(color: Colors.grey.shade300),
                  boxShadow: AppStyles.ambientShadow,
                ),
                constraints: const BoxConstraints(maxHeight: 180.0),
                child: loadingSuggestions
                    ? const Padding(
                        padding: EdgeInsets.all(12.0),
                        child: Center(child: CircularProgressIndicator(strokeWidth: 2.0, color: AppColors.logisticsRed)),
                      )
                    : ListView.separated(
                        shrinkWrap: true,
                        itemCount: suggestions.length,
                        separatorBuilder: (_, __) => const Divider(height: 1),
                        itemBuilder: (ctx, idx) {
                          final item = suggestions[idx];
                          return ListTile(
                            dense: true,
                            leading: const Icon(Icons.location_on, color: AppColors.logisticsRed, size: 18.0),
                            title: Text(item.mainText, style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 12.0)),
                            subtitle: Text(item.secondaryText, style: const TextStyle(fontSize: 11.0)),
                            onTap: () => onSelectSuggestion(item),
                          );
                        },
                      ),
              ),
            ],
          ],
        ),
      ],
    );
  }
}

