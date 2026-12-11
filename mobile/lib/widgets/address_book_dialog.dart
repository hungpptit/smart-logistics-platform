import 'package:flutter/material.dart';
import '../core/theme/app_colors.dart';
import '../core/theme/app_styles.dart';
import '../core/theme/app_typography.dart';
import '../services/auth_service.dart';
import '../services/location_service.dart';

/// Shared Add / Edit Address Book modal using live Province & Ward dropdowns from DB.
Future<void> showAddressBookDialog({
  required BuildContext context,
  required VoidCallback onSaved,
  Map<String, dynamic>? editItem,
  bool showContactFields = false,
  String defaultContactName = '',
  String defaultContactPhone = '',
}) async {
  await showDialog(
    context: context,
    builder: (ctx) => _AddressBookDialogBody(
      editItem: editItem,
      showContactFields: showContactFields,
      defaultContactName: defaultContactName,
      defaultContactPhone: defaultContactPhone,
      onSaved: onSaved,
    ),
  );
}

class _AddressBookDialogBody extends StatefulWidget {
  final Map<String, dynamic>? editItem;
  final bool showContactFields;
  final String defaultContactName;
  final String defaultContactPhone;
  final VoidCallback onSaved;

  const _AddressBookDialogBody({
    this.editItem,
    required this.showContactFields,
    required this.defaultContactName,
    required this.defaultContactPhone,
    required this.onSaved,
  });

  @override
  State<_AddressBookDialogBody> createState() => _AddressBookDialogBodyState();
}

class _AddressBookDialogBodyState extends State<_AddressBookDialogBody> {
  late final TextEditingController _contactNameCtrl;
  late final TextEditingController _contactPhoneCtrl;
  late final TextEditingController _addressLineCtrl;

  List<Map<String, dynamic>> _provinces = [];
  List<Map<String, dynamic>> _wards = [];
  String? _selectedProvinceCode;
  String? _selectedWardCode;
  String _selectedType = 'HOME';
  bool _isDefault = false;

  bool _loadingProvinces = true;
  bool _loadingWards = false;
  bool _saving = false;
  bool _addressModified = false;

  String _customerId = '';
  String _addressId = '';
  double? _existingLat;
  double? _existingLng;

  bool get _isEditing => widget.editItem != null;

  @override
  void initState() {
    super.initState();
    final item = widget.editItem;
    final addrObj = item != null && item['address'] is Map
        ? Map<String, dynamic>.from(item['address'])
        : (item != null ? Map<String, dynamic>.from(item) : <String, dynamic>{});

    _customerId = (item?['customerId'] ?? '').toString();
    _addressId = (item?['addressId'] ?? item?['id'] ?? addrObj['id'] ?? '').toString();
    _existingLat = (addrObj['latitude'] as num?)?.toDouble();
    _existingLng = (addrObj['longitude'] as num?)?.toDouble();

    final rawWardName = (addrObj['wardRelation']?['fullName'] ??
            addrObj['wardRelation']?['name'] ??
            addrObj['wardName'] ??
            addrObj['ward'] ??
            '')
        .toString();
    final rawProvName = (addrObj['wardRelation']?['province']?['fullName'] ??
            addrObj['wardRelation']?['province']?['name'] ??
            addrObj['provinceName'] ??
            addrObj['province'] ??
            '')
        .toString();

    _contactNameCtrl = TextEditingController(
      text: (item?['contactName'] ?? addrObj['contactName'] ?? widget.defaultContactName).toString(),
    );
    _contactPhoneCtrl = TextEditingController(
      text: (item?['contactPhone'] ?? addrObj['contactPhone'] ?? widget.defaultContactPhone).toString(),
    );

    final cleanedLine1 = LocationService.stripAdminSuffixFromLine1(
      (addrObj['addressLine1'] ?? '').toString(),
      wardName: rawWardName,
      provinceName: rawProvName,
    );
    _addressLineCtrl = TextEditingController(text: cleanedLine1);

    final typeRaw = (item?['addressType'] ?? 'HOME').toString();
    _selectedType = (typeRaw == 'HOME' || typeRaw == 'WORK') ? typeRaw : 'HOME';
    _isDefault = item?['isDefault'] == true;

    _loadInitialLocations(
      initialProvCode: (addrObj['wardRelation']?['provinceCode'] ??
              addrObj['wardRelation']?['province']?['code'] ??
              addrObj['provinceCode'] ??
              '')
          .toString(),
      initialWardCode: (addrObj['wardCode'] ?? addrObj['wardRelation']?['code'] ?? '').toString(),
      initialProvName: rawProvName,
      initialWardName: rawWardName,
    );
  }

  @override
  void dispose() {
    _contactNameCtrl.dispose();
    _contactPhoneCtrl.dispose();
    _addressLineCtrl.dispose();
    super.dispose();
  }

  Future<void> _loadInitialLocations({
    String initialProvCode = '',
    String initialWardCode = '',
    String initialProvName = '',
    String initialWardName = '',
  }) async {
    setState(() => _loadingProvinces = true);
    final provs = await LocationService.fetchProvinces();
    if (!mounted) return;

    String? matchedProvCode = initialProvCode.isNotEmpty ? initialProvCode : null;
    if (matchedProvCode == null && initialProvName.isNotEmpty) {
      matchedProvCode = LocationService.matchProvinceCode(provs, initialProvName);
    }

    setState(() {
      _provinces = provs;
      _loadingProvinces = false;
      _selectedProvinceCode =
          provs.any((p) => '${p['code']}' == matchedProvCode) ? matchedProvCode : null;
    });

    if (_selectedProvinceCode != null) {
      await _loadWardsForProvince(
        _selectedProvinceCode!,
        preferredWardCode: initialWardCode,
        preferredWardName: initialWardName,
      );
    }
  }

  Future<void> _loadWardsForProvince(
    String provinceCode, {
    String preferredWardCode = '',
    String preferredWardName = '',
  }) async {
    setState(() => _loadingWards = true);
    final wardList = await LocationService.fetchWards(provinceCode);
    if (!mounted) return;

    String? matchedWardCode = preferredWardCode.isNotEmpty ? preferredWardCode : null;
    if (matchedWardCode != null && !wardList.any((w) => '${w['code']}' == matchedWardCode)) {
      matchedWardCode = null;
    }
    if (matchedWardCode == null && preferredWardName.isNotEmpty) {
      matchedWardCode = LocationService.matchWardCode(wardList, preferredWardName);
    }

    setState(() {
      _wards = wardList;
      _selectedWardCode = matchedWardCode;
      _loadingWards = false;
    });
  }

  Future<void> _submit() async {
    final addrLine = _addressLineCtrl.text.trim();
    final provObj = _provinces.firstWhere(
      (p) => '${p['code']}' == _selectedProvinceCode,
      orElse: () => {},
    );
    final wardObj = _wards.firstWhere(
      (w) => '${w['code']}' == _selectedWardCode,
      orElse: () => {},
    );

    final provName = (provObj['fullName'] ?? provObj['name'] ?? '').toString().trim();
    final wardName = (wardObj['fullName'] ?? wardObj['name'] ?? '').toString().trim();

    if (addrLine.isEmpty || _selectedProvinceCode == null || _selectedWardCode == null || provName.isEmpty || wardName.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Vui lòng nhập số nhà/đường và chọn đầy đủ Tỉnh/TP, Phường/Xã')),
      );
      return;
    }

    setState(() => _saving = true);
    final messenger = ScaffoldMessenger.of(context);
    final navigator = Navigator.of(context);

    final cName = _contactNameCtrl.text.trim();
    final cPhone = _contactPhoneCtrl.text.trim();

    // Only reuse old coords during edit when address fields were NOT changed.
    final double? latToSend = (_isEditing && !_addressModified && _existingLat != null && _existingLat != 0)
        ? _existingLat
        : null;
    final double? lngToSend = (_isEditing && !_addressModified && _existingLng != null && _existingLng != 0)
        ? _existingLng
        : null;

    final Map<String, dynamic> res = (_isEditing && _customerId.isNotEmpty && _addressId.isNotEmpty)
        ? await AuthService.updateAddress(
            customerId: _customerId,
            addressId: _addressId,
            addressLine1: addrLine,
            ward: wardName,
            province: provName,
            wardCode: _selectedWardCode,
            contactName: cName,
            contactPhone: cPhone,
            addressType: _selectedType,
            isDefault: _isDefault,
            latitude: latToSend,
            longitude: lngToSend,
          )
        : await AuthService.addAddress(
            addressLine1: addrLine,
            ward: wardName,
            province: provName,
            wardCode: _selectedWardCode,
            contactName: cName,
            contactPhone: cPhone,
            addressType: _selectedType,
            isDefault: _isDefault,
          );

    if (!mounted) return;
    navigator.pop();

    if (res['success'] == true) {
      widget.onSaved();
      messenger.showSnackBar(
        SnackBar(
          content: Text(res['message'] ?? (_isEditing ? 'Cập nhật địa chỉ thành công!' : 'Thêm địa chỉ thành công!')),
          backgroundColor: Colors.green,
        ),
      );
    } else {
      messenger.showSnackBar(
        SnackBar(
          content: Text(res['message'] ?? 'Có lỗi xảy ra'),
          backgroundColor: AppColors.logisticsRed,
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      backgroundColor: AppColors.pureWhite,
      surfaceTintColor: Colors.transparent,
      shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedXl),
      title: Row(
        children: [
          Container(
            padding: const EdgeInsets.all(6.0),
            decoration: BoxDecoration(
              color: AppColors.logisticsRed.withValues(alpha: 0.1),
              shape: BoxShape.circle,
            ),
            child: Icon(
              _isEditing ? Icons.edit_location_alt : Icons.add_location_alt,
              color: AppColors.logisticsRed,
              size: 20.0,
            ),
          ),
          const SizedBox(width: 8.0),
          Text(
            _isEditing ? 'Chỉnh sửa địa chỉ' : 'Thêm địa chỉ mới',
            style: AppTypography.headlineMd.copyWith(
              fontWeight: FontWeight.bold,
              color: AppColors.deepOnyx,
              fontSize: 16.0,
            ),
          ),
        ],
      ),
      content: SizedBox(
        width: double.maxFinite,
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (widget.showContactFields) ...[
                Text('Tên người liên hệ', style: AppTypography.labelMd.copyWith(color: AppColors.deepOnyx)),
                const SizedBox(height: 6.0),
                TextField(
                  controller: _contactNameCtrl,
                  decoration: InputDecoration(
                    hintText: 'VD: Nguyễn Văn A',
                    border: OutlineInputBorder(borderRadius: AppStyles.roundedLg),
                    contentPadding: const EdgeInsets.symmetric(horizontal: 12.0, vertical: 10.0),
                  ),
                ),
                const SizedBox(height: 12.0),
                Text('Số điện thoại liên hệ', style: AppTypography.labelMd.copyWith(color: AppColors.deepOnyx)),
                const SizedBox(height: 6.0),
                TextField(
                  controller: _contactPhoneCtrl,
                  keyboardType: TextInputType.phone,
                  decoration: InputDecoration(
                    hintText: 'VD: 0901234567',
                    border: OutlineInputBorder(borderRadius: AppStyles.roundedLg),
                    contentPadding: const EdgeInsets.symmetric(horizontal: 12.0, vertical: 10.0),
                  ),
                ),
                const SizedBox(height: 12.0),
              ],
              Text('Tỉnh / Thành phố *', style: AppTypography.labelMd.copyWith(color: AppColors.deepOnyx)),
              const SizedBox(height: 6.0),
              if (_loadingProvinces)
                const LinearProgressIndicator(color: AppColors.logisticsRed)
              else if (_provinces.isEmpty)
                Row(
                  children: [
                    const Expanded(
                      child: Text(
                        'Không tải được danh sách Tỉnh/TP.',
                        style: TextStyle(fontSize: 12.0, color: AppColors.error),
                      ),
                    ),
                    TextButton(
                      onPressed: () => _loadInitialLocations(),
                      child: const Text('Tải lại'),
                    ),
                  ],
                )
              else
                DropdownButtonFormField<String>(
                  initialValue: _selectedProvinceCode,
                  isExpanded: true,
                  decoration: InputDecoration(
                    hintText: '-- Chọn Tỉnh/TP --',
                    border: OutlineInputBorder(borderRadius: AppStyles.roundedLg),
                    contentPadding: const EdgeInsets.symmetric(horizontal: 12.0, vertical: 10.0),
                  ),
                  items: _provinces
                      .map(
                        (p) => DropdownMenuItem<String>(
                          value: '${p['code']}',
                          child: Text(
                            (p['fullName'] ?? p['name'] ?? '').toString(),
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                      )
                      .toList(),
                  onChanged: (val) {
                    if (val == null) return;
                    setState(() {
                      _selectedProvinceCode = val;
                      _selectedWardCode = null;
                      _wards = [];
                      _addressModified = true;
                    });
                    _loadWardsForProvince(val);
                  },
                ),
              const SizedBox(height: 12.0),
              Text('Phường / Xã *', style: AppTypography.labelMd.copyWith(color: AppColors.deepOnyx)),
              const SizedBox(height: 6.0),
              if (_loadingWards)
                const LinearProgressIndicator(color: AppColors.logisticsRed)
              else if (_selectedProvinceCode != null && _wards.isEmpty)
                Row(
                  children: [
                    const Expanded(
                      child: Text(
                        'Không tải được danh sách Phường/Xã.',
                        style: TextStyle(fontSize: 12.0, color: AppColors.error),
                      ),
                    ),
                    TextButton(
                      onPressed: () => _loadWardsForProvince(_selectedProvinceCode!),
                      child: const Text('Tải lại'),
                    ),
                  ],
                )
              else
                DropdownButtonFormField<String>(
                  initialValue: _selectedWardCode,
                  isExpanded: true,
                  decoration: InputDecoration(
                    hintText: _selectedProvinceCode == null ? '-- Chọn Tỉnh/TP trước --' : '-- Chọn Phường/Xã --',
                    border: OutlineInputBorder(borderRadius: AppStyles.roundedLg),
                    contentPadding: const EdgeInsets.symmetric(horizontal: 12.0, vertical: 10.0),
                  ),
                  items: _wards
                      .map(
                        (w) => DropdownMenuItem<String>(
                          value: '${w['code']}',
                          child: Text(
                            (w['fullName'] ?? w['name'] ?? '').toString(),
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                      )
                      .toList(),
                  onChanged: _selectedProvinceCode == null
                      ? null
                      : (val) {
                          setState(() {
                            _selectedWardCode = val;
                            _addressModified = true;
                          });
                        },
                ),
              const SizedBox(height: 12.0),
              Text('Địa chỉ chi tiết (Số nhà, đường) *', style: AppTypography.labelMd.copyWith(color: AppColors.deepOnyx)),
              const SizedBox(height: 6.0),
              TextField(
                controller: _addressLineCtrl,
                onChanged: (_) => _addressModified = true,
                decoration: InputDecoration(
                  hintText: 'VD: 97 Đường Man Thiện',
                  border: OutlineInputBorder(borderRadius: AppStyles.roundedLg),
                  contentPadding: const EdgeInsets.symmetric(horizontal: 12.0, vertical: 10.0),
                ),
              ),
              const SizedBox(height: 12.0),
              Text('Loại địa chỉ', style: AppTypography.labelMd.copyWith(color: AppColors.deepOnyx)),
              const SizedBox(height: 6.0),
              DropdownButtonFormField<String>(
                initialValue: _selectedType,
                decoration: InputDecoration(
                  border: OutlineInputBorder(borderRadius: AppStyles.roundedLg),
                  contentPadding: const EdgeInsets.symmetric(horizontal: 12.0),
                ),
                items: const [
                  DropdownMenuItem(value: 'HOME', child: Text('Nhà riêng')),
                  DropdownMenuItem(value: 'WORK', child: Text('Văn phòng / Kho')),
                ],
                onChanged: (val) {
                  if (val != null) {
                    setState(() => _selectedType = val);
                  }
                },
              ),
              const SizedBox(height: 10.0),
              Row(
                children: [
                  Checkbox(
                    value: _isDefault,
                    activeColor: AppColors.logisticsRed,
                    onChanged: (val) {
                      if (val != null) {
                        setState(() => _isDefault = val);
                      }
                    },
                  ),
                  Text(
                    'Đặt làm địa chỉ mặc định',
                    style: AppTypography.bodyMd.copyWith(color: AppColors.deepOnyx),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
      actions: [
        TextButton(
          onPressed: _saving ? null : () => Navigator.pop(context),
          child: Text('Hủy', style: AppTypography.labelLg.copyWith(color: AppColors.secondary)),
        ),
        ElevatedButton(
          onPressed: _saving ? null : _submit,
          style: ElevatedButton.styleFrom(
            backgroundColor: AppColors.logisticsRed,
            shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedLg),
          ),
          child: _saving
              ? const SizedBox(
                  width: 18.0,
                  height: 18.0,
                  child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                )
              : Text(
                  _isEditing ? 'Cập nhật' : 'Lưu địa chỉ',
                  style: AppTypography.button.copyWith(color: AppColors.pureWhite),
                ),
        ),
      ],
    );
  }
}
