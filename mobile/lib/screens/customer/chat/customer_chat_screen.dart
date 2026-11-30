import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import '../../../../core/theme/app_colors.dart';
import '../../../../core/utils/app_snackbar.dart';
import '../../../../core/utils/time_format.dart';
import '../../../../models/customer_chat_message.dart';
import '../../../../services/auth_service.dart';
import '../../../../services/customer_chat_service.dart';
import 'controllers/customer_chat_timeout_controller.dart';
import 'widgets/customer_chat_bubbles.dart';
import 'widgets/customer_chat_chrome.dart';
import 'widgets/order_picker_sheet.dart';

class CustomerChatScreen extends StatefulWidget {
  final VoidCallback? onSwitchToCreateOrder;

  const CustomerChatScreen({
    super.key,
    this.onSwitchToCreateOrder,
  });

  @override
  State<CustomerChatScreen> createState() => _CustomerChatScreenState();
}

class _CustomerChatScreenState extends State<CustomerChatScreen> with WidgetsBindingObserver {
  final TextEditingController _textController = TextEditingController();
  final ScrollController _scrollController = ScrollController();
  final ImagePicker _imagePicker = ImagePicker();

  static const int _maxImageBytes = 5 * 1024 * 1024;
  static const List<String> _quickChips = [
    'Đơn hàng của tôi đang ở đâu?',
    'Tôi muốn hủy đơn hàng',
    'Đổi SĐT / địa chỉ nhận hàng',
    'Tính phí gửi 2kg khoảng 12km gói Tiêu chuẩn',
    'Tôi muốn gặp nhân viên CSKH',
  ];

  late final CustomerChatTimeoutController _timeoutController;
  List<CustomerChatMessage> _messages = [];
  String? _conversationId;
  bool _isLoadingHistory = true;
  bool _isAITyping = false;
  bool _isSending = false;
  bool _isClosed = false;
  bool _isAuthorized = false;
  String? _accessDeniedReason;

  File? _attachedImageFile;
  String? _attachedImageBase64;

  @override
  void initState() {
    super.initState();
    _timeoutController = CustomerChatTimeoutController(
      onReminder: (text) {
        if (!mounted) return;
        setState(() {
          _messages.add(CustomerChatMessage(
            id: 'rem-${DateTime.now().microsecondsSinceEpoch}',
            text: text,
            isUser: false,
            time: formatHHmm(DateTime.now()),
          ));
        });
        _scrollToBottom();
      },
      onClosed: (text) {
        if (!mounted) return;
        setState(() {
          _isClosed = true;
          _messages.add(CustomerChatMessage(
            id: 'cls-${DateTime.now().microsecondsSinceEpoch}',
            text: text,
            isUser: false,
            time: formatHHmm(DateTime.now()),
          ));
        });
        _scrollToBottom();
      },
    );
    WidgetsBinding.instance.addObserver(this);
    _verifyAccessAndLoad();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _timeoutController.dispose();
    _textController.dispose();
    _scrollController.dispose();
    try {
      ScaffoldMessenger.of(context).hideCurrentSnackBar();
    } catch (_) {}
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && _isAuthorized) {
      _timeoutController.checkBackgroundTimeout();
    }
  }

  Future<void> _verifyAccessAndLoad() async {
    final token = await AuthService.getToken();
    final role = await AuthService.getStoredRole();
    if (!mounted) return;

    if (token == null || token.isEmpty) {
      setState(() {
        _isAuthorized = false;
        _isLoadingHistory = false;
        _accessDeniedReason = 'Vui lòng đăng nhập tài khoản Khách hàng để sử dụng Trợ lý AI.';
      });
      return;
    }

    // Kiểm tra chặt chẽ role == CUSTOMER (không cho phép SHIPPER/STAFF/ADMIN hay role null đi nhầm)
    final String normalizedRole = (role ?? '').trim().toUpperCase();
    if (normalizedRole != 'CUSTOMER') {
      setState(() {
        _isAuthorized = false;
        _isLoadingHistory = false;
        _accessDeniedReason = 'Trợ lý AI CSKH chỉ dành cho tài khoản Khách hàng.';
      });
      return;
    }

    setState(() => _isAuthorized = true);
    await _loadConversationHistory();
  }

  Future<void> _loadConversationHistory() async {
    if (!mounted) return;
    setState(() => _isLoadingHistory = true);

    final res = await CustomerChatService.getActiveMessages();
    if (!mounted) return;

    if (res['success'] == true) {
      _conversationId = res['conversationId']?.toString();
      _isClosed = res['isClosed'] == true || res['status']?.toString() == 'CLOSED';

      final rawMessages = res['messages'] is List ? res['messages'] as List : const [];
      final List<CustomerChatMessage> loaded = [];
      DateTime? lastRealAiTime;

      for (final raw in rawMessages) {
        if (raw is! Map) continue;
        final mapped = raw.map((k, v) => MapEntry(k.toString(), v));
        final parsed = CustomerChatMessage.fromJson(mapped);
        if (parsed.text.trim().isEmpty &&
            (parsed.imageUrl == null || parsed.imageUrl!.isEmpty) &&
            (parsed.imageBase64 == null || parsed.imageBase64!.isEmpty)) {
          continue;
        }
        loaded.add(parsed);
        if (!parsed.isUser && parsed.createdAt != null) {
          lastRealAiTime = parsed.createdAt;
        }
      }

      setState(() {
        _messages = loaded.isNotEmpty ? loaded : _defaultWelcomeMessages();
        _timeoutController.syncState(
          conversationId: _conversationId,
          isClosed: _isClosed,
          lastAiReplyTimestamp: lastRealAiTime,
        );
        _isLoadingHistory = false;
      });

      if (!_isClosed && lastRealAiTime != null) {
        _timeoutController.scheduleTimers();
        _timeoutController.checkBackgroundTimeout();
      }
    } else {
      if (res['statusCode'] == 401) {
        setState(() {
          _isAuthorized = false;
          _isLoadingHistory = false;
          _accessDeniedReason = res['message']?.toString() ?? 'Phiên đăng nhập đã hết hạn.';
        });
        return;
      }
      setState(() {
        _messages = _defaultWelcomeMessages();
        _isLoadingHistory = false;
      });
    }

    _scrollToBottom();
  }

  List<CustomerChatMessage> _defaultWelcomeMessages() {
    return [
      CustomerChatMessage(
        id: 'welcome',
        text:
            'Xin chào quý khách! Em là Trợ lý AI CSKH của Velocity. Em có thể hỗ trợ tra cứu đơn hàng, ước tính cước, hủy đơn, đổi địa chỉ, đặt đơn nháp hoặc phân tích ảnh kiện hàng. Quý khách có thể bấm biểu tượng hộp hàng bên dưới để chọn đơn nhanh nhé!',
        isUser: false,
        time: formatHHmm(DateTime.now()),
      ),
    ];
  }

  String? _detectSupportedImageMime(Uint8List bytes) {
    if (bytes.length >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF) {
      return 'image/jpeg';
    }
    if (bytes.length >= 8 &&
        bytes[0] == 0x89 &&
        bytes[1] == 0x50 &&
        bytes[2] == 0x4E &&
        bytes[3] == 0x47) {
      return 'image/png';
    }
    return null;
  }

  Future<void> _showImageSourceSelector() async {
    final source = await showModalBottomSheet<ImageSource>(
      context: context,
      builder: (ctx) => SafeArea(
        child: Wrap(
          children: [
            ListTile(
              leading: const Icon(Icons.photo_library_outlined, color: AppColors.logisticsRed),
              title: const Text('Chọn ảnh từ Thư viện'),
              onTap: () => Navigator.pop(ctx, ImageSource.gallery),
            ),
            ListTile(
              leading: const Icon(Icons.camera_alt_outlined, color: AppColors.deepOnyx),
              title: const Text('Chụp ảnh kiện hàng'),
              onTap: () => Navigator.pop(ctx, ImageSource.camera),
            ),
          ],
        ),
      ),
    );

    if (source != null && mounted) {
      await _pickImage(source);
    }
  }

  Future<void> _pickImage(ImageSource source) async {
    try {
      final picked = await _imagePicker.pickImage(
        source: source,
        imageQuality: 70,
        maxWidth: 1024,
        maxHeight: 1024,
      );
      if (picked == null || !mounted) return;

      final bytes = await picked.readAsBytes();
      if (!mounted) return;

      if (bytes.length > _maxImageBytes) {
        AppSnackBar.show(
          context,
          content: const Text('Ảnh vượt quá giới hạn 5MB. Quý khách vui lòng chọn ảnh nhẹ hơn.'),
          backgroundColor: AppColors.logisticsRed,
        );
        return;
      }

      final mime = _detectSupportedImageMime(bytes);
      if (mime == null) {
        AppSnackBar.show(
          context,
          content: const Text('Chỉ hỗ trợ ảnh định dạng JPEG hoặc PNG.'),
          backgroundColor: AppColors.logisticsRed,
        );
        return;
      }

      setState(() {
        _attachedImageFile = File(picked.path);
        _attachedImageBase64 = 'data:$mime;base64,${base64Encode(bytes)}';
      });
    } catch (e) {
      debugPrint('⚠️ [CustomerChatScreen] Lỗi chọn ảnh: $e');
      if (!mounted) return;
      AppSnackBar.show(
        context,
        content: const Text('Không thể tải ảnh đính kèm lúc này.'),
        backgroundColor: AppColors.logisticsRed,
      );
    }
  }

  void _clearAttachedImage() {
    if (!mounted) return;
    setState(() {
      _attachedImageFile = null;
      _attachedImageBase64 = null;
    });
  }

  Future<String?> _startNewConversation({bool resetMessages = true}) async {
    _timeoutController.cancelTimers();
    final res = await CustomerChatService.createNewConversation();
    if (!mounted) return null;

    final String? newId = res['success'] == true ? res['conversationId']?.toString() : null;
    setState(() {
      _conversationId = newId;
      _isClosed = false;
      if (resetMessages) {
        _messages = _defaultWelcomeMessages();
      }
      _timeoutController.syncState(
        conversationId: newId,
        isClosed: false,
        lastAiReplyTimestamp: null,
      );
    });
    _scrollToBottom();
    return newId;
  }

  Future<void> _confirmStartNewDialog() async {
    final confirm = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Tạo cuộc trò chuyện mới?'),
        content: const Text('Phiên hiện tại sẽ được lưu trữ và làm mới khung chat hỗ trợ.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Hủy')),
          ElevatedButton(
            style: ElevatedButton.styleFrom(backgroundColor: AppColors.logisticsRed),
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Tạo mới', style: TextStyle(color: Colors.white)),
          ),
        ],
      ),
    );
    if (confirm == true && mounted) {
      await _startNewConversation(resetMessages: true);
    }
  }

  Future<void> _sendMessage({String? customText, CustomerChatMessage? retryMessage}) async {
    if (!_isAuthorized || _isSending || _isAITyping) return;

    final rawText = (customText ?? retryMessage?.text ?? _textController.text).trim();
    final imageBase64 = retryMessage?.imageBase64 ?? _attachedImageBase64;
    if (rawText.isEmpty && imageBase64 == null) return;

    final String safeText = rawText.length > 2000 ? rawText.substring(0, 2000) : rawText;
    final String displayText = safeText.isNotEmpty
        ? safeText
        : 'Kiểm tra hình ảnh kiện hàng này giúp tôi và hướng dẫn quy trình bồi thường / khiếu nại.';

    _timeoutController.cancelTimers();

    if (_isClosed && retryMessage == null) {
      await _startNewConversation(resetMessages: false);
      if (!mounted) return;
    }

    late CustomerChatMessage userMsg;
    if (retryMessage != null) {
      userMsg = retryMessage;
      userMsg.status = CustomerMessageStatus.sending;
    } else {
      userMsg = CustomerChatMessage(
        id: 'usr-${DateTime.now().microsecondsSinceEpoch}',
        text: displayText,
        isUser: true,
        time: formatHHmm(DateTime.now()),
        imageBase64: imageBase64,
        status: CustomerMessageStatus.sending,
      );
      _messages.add(userMsg);
      if (customText == null) _textController.clear();
      _clearAttachedImage();
    }

    setState(() {
      _isSending = true;
      _isAITyping = true;
    });
    _scrollToBottom();

    final recentHistory = _messages
        .where((m) => m.id != userMsg.id && m.id != 'welcome' && m.status == CustomerMessageStatus.sent)
        .toList();
    final tailHistory = recentHistory.length > 4
        ? recentHistory.sublist(recentHistory.length - 4)
        : recentHistory;
    final historyPayload = tailHistory
        .map((m) => {
              'sender': m.isUser ? 'user' : 'ai',
              'text': m.text,
            })
        .toList();

    final res = await CustomerChatService.sendMessage(
      message: displayText,
      imageBase64: imageBase64,
      conversationId: _conversationId,
      conversationHistory: historyPayload,
    );
    if (!mounted) return;

    if (res['success'] == true) {
      final rawData = res['data'];
      final data = rawData is Map
          ? rawData.map((k, v) => MapEntry(k.toString(), v))
          : <String, dynamic>{};

      final String? updatedConvId = data['conversationId']?.toString();
      if (updatedConvId != null && updatedConvId.isNotEmpty) {
        _conversationId = updatedConvId;
      }

      final aiMsg = CustomerChatMessage.fromJson({
        'id': 'ai-${DateTime.now().microsecondsSinceEpoch}',
        'sender': 'ai',
        'text': data['reply']?.toString() ?? 'Dạ em đã ghi nhận yêu cầu của quý khách ạ.',
        'toolsUsed': data['toolsUsed'],
        'actionData': data['actionData'],
        'createdAt': DateTime.now().toIso8601String(),
      });

      setState(() {
        userMsg.status = CustomerMessageStatus.sent;
        _isAITyping = false;
        _isSending = false;
        _messages.add(aiMsg);
        _timeoutController.syncState(
          conversationId: _conversationId,
          isClosed: false,
          lastAiReplyTimestamp: DateTime.now(),
        );
      });
      _timeoutController.scheduleTimers();
    } else {
      final int? statusCode = res['statusCode'] is int ? res['statusCode'] as int : null;
      final String errMsg = res['message']?.toString() ?? 'Gửi tin nhắn thất bại.';

      setState(() {
        userMsg.status = CustomerMessageStatus.failed;
        _isAITyping = false;
        _isSending = false;
      });

      AppSnackBar.show(
        context,
        content: Text(errMsg),
        backgroundColor: AppColors.logisticsRed,
        action: statusCode == 401
            ? null
            : SnackBarAction(
                label: 'Thử lại',
                textColor: Colors.white,
                onPressed: () => _sendMessage(retryMessage: userMsg),
              ),
      );
    }

    _scrollToBottom();
  }

  void _scrollToBottom() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_scrollController.hasClients) {
        _scrollController.animateTo(
          _scrollController.position.maxScrollExtent,
          duration: const Duration(milliseconds: 280),
          curve: Curves.easeOut,
        );
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    if (!_isLoadingHistory && !_isAuthorized) {
      return Scaffold(
        backgroundColor: AppColors.surface,
        appBar: AppBar(
          backgroundColor: AppColors.pureWhite,
          elevation: 0.5,
          title: const Text(
            'Trợ lý AI CSKH',
            style: TextStyle(color: AppColors.deepOnyx, fontWeight: FontWeight.bold, fontSize: 16.0),
          ),
        ),
        body: Center(
          child: Padding(
            padding: const EdgeInsets.all(24.0),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Icon(Icons.lock_outline_rounded, size: 48.0, color: AppColors.logisticsRed),
                const SizedBox(height: 12.0),
                Text(
                  _accessDeniedReason ?? 'Không có quyền truy cập Trợ lý AI Khách hàng.',
                  textAlign: TextAlign.center,
                  style: const TextStyle(fontSize: 14.0, fontWeight: FontWeight.w600, color: AppColors.deepOnyx),
                ),
                const SizedBox(height: 16.0),
                ElevatedButton(
                  style: ElevatedButton.styleFrom(backgroundColor: AppColors.logisticsRed),
                  onPressed: () => Navigator.pushNamedAndRemoveUntil(context, '/login', (r) => false),
                  child: const Text('Đăng nhập lại', style: TextStyle(color: Colors.white)),
                ),
              ],
            ),
          ),
        ),
      );
    }

    return Scaffold(
      backgroundColor: AppColors.surface,
      appBar: AppBar(
        backgroundColor: AppColors.pureWhite,
        elevation: 0.5,
        leading: IconButton(
          icon: const Icon(Icons.arrow_back_ios_new_rounded, color: AppColors.deepOnyx, size: 20.0),
          onPressed: () => Navigator.pop(context),
        ),
        titleSpacing: 0,
        title: CustomerChatAppBarTitle(isClosed: _isClosed, isAITyping: _isAITyping),
        actions: [
          IconButton(
            icon: const Icon(Icons.add_comment_outlined, color: AppColors.deepOnyx, size: 22.0),
            tooltip: 'Cuộc trò chuyện mới',
            onPressed: _isSending ? null : _confirmStartNewDialog,
          ),
        ],
      ),
      body: SafeArea(
        child: Column(
          children: [
            CustomerQuickChipsBar(
              chips: _quickChips,
              isDisabled: _isSending || _isAITyping,
              onChipTap: (chip) => _sendMessage(customText: chip),
            ),
            Expanded(
              child: _isLoadingHistory
                  ? const Center(child: CircularProgressIndicator(color: AppColors.logisticsRed))
                  : ListView.builder(
                      controller: _scrollController,
                      padding: const EdgeInsets.symmetric(horizontal: 14.0, vertical: 12.0),
                      itemCount: _messages.length + (_isAITyping ? 1 : 0),
                      itemBuilder: (_, index) {
                        if (index == _messages.length && _isAITyping) {
                          return const CustomerTypingIndicator();
                        }
                        final msg = _messages[index];
                        if (msg.isUser) {
                          return CustomerUserBubble(
                            msg: msg,
                            onRetry: () => _sendMessage(retryMessage: msg),
                          );
                        }
                        return CustomerAiBubble(
                          msg: msg,
                          isBusy: _isSending || _isAITyping,
                          onConfirmAction: CustomerChatService.confirmAction,
                          onCancelAction: CustomerChatService.cancelAction,
                          onQuickPrompt: (prompt) => _sendMessage(customText: prompt),
                          onOpenOrderPicker: () => OrderPickerSheet.show(
                            context,
                            onSelectPrompt: (prompt) => _sendMessage(customText: prompt),
                          ),
                          onOpenCreateOrderTab: widget.onSwitchToCreateOrder == null
                              ? null
                              : () {
                                  Navigator.pop(context);
                                  widget.onSwitchToCreateOrder?.call();
                                },
                        );
                      },
                    ),
            ),
            if (_isClosed)
              CustomerClosedSessionBanner(
                onStartNew: () => _startNewConversation(resetMessages: true),
              ),
            if (_attachedImageFile != null)
              CustomerAttachedImageBar(
                imageFile: _attachedImageFile!,
                onClear: _clearAttachedImage,
              ),
            CustomerChatInputBar(
              controller: _textController,
              isBusy: _isSending || _isAITyping,
              onPickImage: _showImageSourceSelector,
              onPickOrder: () => OrderPickerSheet.show(
                context,
                onSelectPrompt: (prompt) => _sendMessage(customText: prompt),
              ),
              onSend: () => _sendMessage(),
            ),
          ],
        ),
      ),
    );
  }
}
