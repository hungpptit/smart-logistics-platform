import 'package:flutter/material.dart';
import '../core/theme/app_colors.dart';

/// Nút chọn Tỉnh/TP hoặc Phường/Xã có hộp tìm kiếm (Bottom Sheet) thân thiện với danh sách dài.
class SearchableLocationField extends StatelessWidget {
  final String? selectedCode;
  final List<Map<String, dynamic>> items;
  final String hintText;
  final String sheetTitle;
  final String searchHint;
  final IconData prefixIcon;
  final bool enabled;
  final ValueChanged<String?> onChanged;

  const SearchableLocationField({
    super.key,
    required this.selectedCode,
    required this.items,
    required this.hintText,
    required this.sheetTitle,
    required this.searchHint,
    required this.onChanged,
    this.prefixIcon = Icons.location_on_outlined,
    this.enabled = true,
  });

  String? get _selectedLabel {
    if (selectedCode == null || selectedCode!.isEmpty) return null;
    for (final item in items) {
      if ('${item['code']}' == selectedCode) {
        final label = (item['fullName'] ?? item['name'] ?? '').toString().trim();
        return label.isNotEmpty ? label : null;
      }
    }
    return null;
  }

  Future<void> _openPicker(BuildContext context) async {
    if (!enabled || items.isEmpty) return;
    FocusScope.of(context).unfocus();
    final picked = await showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      backgroundColor: Colors.transparent,
      builder: (ctx) => _LocationSearchSheet(
        title: sheetTitle,
        searchHint: searchHint,
        items: items,
        selectedCode: selectedCode,
        icon: prefixIcon,
      ),
    );
    if (picked != null && picked != selectedCode) {
      onChanged(picked);
    }
  }

  @override
  Widget build(BuildContext context) {
    final label = _selectedLabel;
    final bool canTap = enabled && items.isNotEmpty;

    return InkWell(
      onTap: canTap ? () => _openPicker(context) : null,
      borderRadius: BorderRadius.circular(10.0),
      child: Container(
        width: double.infinity,
        padding: const EdgeInsets.symmetric(horizontal: 12.0, vertical: 12.0),
        decoration: BoxDecoration(
          color: canTap ? Colors.white : const Color(0xFFF8FAFC),
          borderRadius: BorderRadius.circular(10.0),
          border: Border.all(
            color: canTap ? const Color(0xFFD1D5DB) : const Color(0xFFE2E8F0),
          ),
        ),
        child: Row(
          children: [
            Icon(
              prefixIcon,
              size: 18.0,
              color: label != null ? AppColors.logisticsRed : Colors.grey.shade400,
            ),
            const SizedBox(width: 8.0),
            Expanded(
              child: Text(
                label ?? hintText,
                style: TextStyle(
                  fontSize: 13.0,
                  color: label != null ? AppColors.deepOnyx : Colors.grey.shade500,
                  fontWeight: label != null ? FontWeight.w500 : FontWeight.normal,
                ),
                overflow: TextOverflow.ellipsis,
                maxLines: 1,
              ),
            ),
            const SizedBox(width: 6.0),
            Icon(
              Icons.keyboard_arrow_down_rounded,
              size: 20.0,
              color: canTap ? Colors.grey.shade600 : Colors.grey.shade400,
            ),
          ],
        ),
      ),
    );
  }
}

class _LocationSearchSheet extends StatefulWidget {
  final String title;
  final String searchHint;
  final List<Map<String, dynamic>> items;
  final String? selectedCode;
  final IconData icon;

  const _LocationSearchSheet({
    required this.title,
    required this.searchHint,
    required this.items,
    required this.selectedCode,
    required this.icon,
  });

  @override
  State<_LocationSearchSheet> createState() => _LocationSearchSheetState();
}

class _LocationSearchSheetState extends State<_LocationSearchSheet> {
  final TextEditingController _searchCtrl = TextEditingController();
  String _query = '';

  @override
  void dispose() {
    _searchCtrl.dispose();
    super.dispose();
  }

  static String _normalizeVn(String input) {
    String s = input.toLowerCase().trim();
    const withDia =
        'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ';
    const withoutDia =
        'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd';
    for (int i = 0; i < withDia.length; i++) {
      s = s.replaceAll(withDia[i], withoutDia[i]);
    }
    return s;
  }

  List<Map<String, dynamic>> get _filteredItems {
    if (_query.trim().isEmpty) return widget.items;
    final q = _normalizeVn(_query);
    return widget.items.where((item) {
      final fullName = (item['fullName'] ?? item['name'] ?? '').toString();
      return _normalizeVn(fullName).contains(q);
    }).toList();
  }

  @override
  Widget build(BuildContext context) {
    final filtered = _filteredItems;
    final bottomInset = MediaQuery.of(context).viewInsets.bottom;
    final sheetHeight = MediaQuery.of(context).size.height * 0.72;

    return Padding(
      padding: EdgeInsets.only(bottom: bottomInset),
      child: Container(
        height: sheetHeight,
        decoration: const BoxDecoration(
          color: Colors.white,
          borderRadius: BorderRadius.vertical(top: Radius.circular(20.0)),
        ),
        child: Column(
          children: [
            const SizedBox(height: 10.0),
            Container(
              width: 40.0,
              height: 4.0,
              decoration: BoxDecoration(
                color: Colors.grey.shade300,
                borderRadius: BorderRadius.circular(2.0),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(16.0, 12.0, 8.0, 8.0),
              child: Row(
                children: [
                  Container(
                    padding: const EdgeInsets.all(7.0),
                    decoration: BoxDecoration(
                      color: AppColors.logisticsRed.withValues(alpha: 0.1),
                      borderRadius: BorderRadius.circular(8.0),
                    ),
                    child: Icon(widget.icon, size: 18.0, color: AppColors.logisticsRed),
                  ),
                  const SizedBox(width: 10.0),
                  Expanded(
                    child: Text(
                      widget.title,
                      style: const TextStyle(
                        fontSize: 15.0,
                        fontWeight: FontWeight.bold,
                        color: AppColors.deepOnyx,
                      ),
                    ),
                  ),
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8.0, vertical: 3.0),
                    decoration: BoxDecoration(
                      color: const Color(0xFFF1F5F9),
                      borderRadius: BorderRadius.circular(12.0),
                    ),
                    child: Text(
                      '${filtered.length}',
                      style: TextStyle(
                        fontSize: 11.5,
                        fontWeight: FontWeight.w700,
                        color: Colors.grey.shade700,
                      ),
                    ),
                  ),
                  IconButton(
                    icon: const Icon(Icons.close_rounded, size: 20.0),
                    color: Colors.grey.shade600,
                    onPressed: () => Navigator.of(context).pop(),
                  ),
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(16.0, 0.0, 16.0, 10.0),
              child: TextField(
                controller: _searchCtrl,
                onChanged: (v) => setState(() => _query = v),
                textInputAction: TextInputAction.search,
                decoration: InputDecoration(
                  hintText: widget.searchHint,
                  hintStyle: TextStyle(fontSize: 13.0, color: Colors.grey.shade400),
                  prefixIcon: Icon(Icons.search_rounded, size: 20.0, color: Colors.grey.shade500),
                  suffixIcon: _query.isNotEmpty
                      ? IconButton(
                          icon: Icon(Icons.clear_rounded, size: 18.0, color: Colors.grey.shade500),
                          onPressed: () {
                            _searchCtrl.clear();
                            setState(() => _query = '');
                          },
                        )
                      : null,
                  filled: true,
                  fillColor: const Color(0xFFF8FAFC),
                  contentPadding: const EdgeInsets.symmetric(horizontal: 12.0, vertical: 10.0),
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(12.0),
                    borderSide: const BorderSide(color: Color(0xFFE2E8F0)),
                  ),
                  enabledBorder: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(12.0),
                    borderSide: const BorderSide(color: Color(0xFFE2E8F0)),
                  ),
                  focusedBorder: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(12.0),
                    borderSide: const BorderSide(color: AppColors.logisticsRed, width: 1.5),
                  ),
                ),
              ),
            ),
            const Divider(height: 1.0, color: Color(0xFFF1F5F9)),
            Expanded(
              child: filtered.isEmpty
                  ? Center(
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(Icons.search_off_rounded, size: 36.0, color: Colors.grey.shade300),
                          const SizedBox(height: 8.0),
                          Text(
                            'Không tìm thấy kết quả phù hợp',
                            style: TextStyle(fontSize: 13.0, color: Colors.grey.shade500),
                          ),
                        ],
                      ),
                    )
                  : ListView.separated(
                      padding: const EdgeInsets.symmetric(vertical: 4.0),
                      itemCount: filtered.length,
                      separatorBuilder: (_, _) => const Divider(
                        height: 1.0,
                        indent: 16.0,
                        endIndent: 16.0,
                        color: Color(0xFFF1F5F9),
                      ),
                      itemBuilder: (ctx, index) {
                        final item = filtered[index];
                        final code = '${item['code']}';
                        final name = (item['fullName'] ?? item['name'] ?? '').toString();
                        final isSelected = code == widget.selectedCode;

                        return InkWell(
                          onTap: () => Navigator.of(context).pop(code),
                          child: Container(
                            color: isSelected
                                ? AppColors.logisticsRed.withValues(alpha: 0.07)
                                : Colors.transparent,
                            padding: const EdgeInsets.symmetric(horizontal: 16.0, vertical: 13.0),
                            child: Row(
                              children: [
                                Expanded(
                                  child: Text(
                                    name,
                                    style: TextStyle(
                                      fontSize: 13.5,
                                      fontWeight: isSelected ? FontWeight.w700 : FontWeight.w500,
                                      color: isSelected ? AppColors.logisticsRed : AppColors.deepOnyx,
                                    ),
                                  ),
                                ),
                                if (isSelected)
                                  const Icon(
                                    Icons.check_circle_rounded,
                                    size: 18.0,
                                    color: AppColors.logisticsRed,
                                  ),
                              ],
                            ),
                          ),
                        );
                      },
                    ),
            ),
          ],
        ),
      ),
    );
  }
}
