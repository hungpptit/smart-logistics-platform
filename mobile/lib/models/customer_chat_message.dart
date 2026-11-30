import '../../core/utils/time_format.dart';

enum CustomerMessageStatus { sending, sent, failed }

class CustomerChatMessage {
  final String id;
  final String text;
  final bool isUser;
  final String time;
  final DateTime? createdAt;
  final String? imageBase64;
  final String? imageUrl;
  final List<String> toolsUsed;
  final Map<String, dynamic>? actionData;
  CustomerMessageStatus status;

  CustomerChatMessage({
    required this.id,
    required this.text,
    required this.isUser,
    required this.time,
    this.createdAt,
    this.imageBase64,
    this.imageUrl,
    List<String>? toolsUsed,
    this.actionData,
    this.status = CustomerMessageStatus.sent,
  }) : toolsUsed = toolsUsed ?? const [];

  static DateTime? _parseDate(dynamic raw) {
    if (raw == null) return null;
    if (raw is DateTime) return raw.toLocal();
    return DateTime.tryParse(raw.toString())?.toLocal();
  }

  static Map<String, dynamic>? _asStringMap(dynamic raw) {
    if (raw is Map<String, dynamic>) return raw;
    if (raw is Map) {
      return raw.map((key, value) => MapEntry(key.toString(), value));
    }
    return null;
  }

  static List<String> _asStringList(dynamic raw) {
    if (raw is List) {
      return raw.map((e) => e.toString()).where((e) => e.isNotEmpty).toList();
    }
    return const [];
  }

  factory CustomerChatMessage.fromJson(Map<String, dynamic> json) {
    final sender = json['sender']?.toString().toLowerCase();
    final role = json['role']?.toString().toUpperCase();
    final bool isUserMsg = sender == 'user' || role == 'USER';

    final String content = (json['text'] ?? json['content'] ?? '').toString();
    final String? rawImage = json['image']?.toString() ?? json['imageUrl']?.toString();
    final bool isDataImage = rawImage != null && rawImage.startsWith('data:image');

    final DateTime? parsedDate = _parseDate(json['createdAt']);
    final String? rawTime = json['timestamp']?.toString() ?? json['time']?.toString();
    final String displayTime = (rawTime != null && rawTime.trim().isNotEmpty)
        ? rawTime.trim()
        : formatHHmm(parsedDate ?? DateTime.now());

    return CustomerChatMessage(
      id: json['id']?.toString() ?? '${DateTime.now().microsecondsSinceEpoch}',
      text: content,
      isUser: isUserMsg,
      time: displayTime,
      createdAt: parsedDate,
      imageBase64: isDataImage ? rawImage : null,
      imageUrl: (!isDataImage && rawImage != null && rawImage.isNotEmpty) ? rawImage : null,
      toolsUsed: _asStringList(json['toolsUsed']),
      actionData: _asStringMap(json['actionData']),
      status: CustomerMessageStatus.sent,
    );
  }
}
