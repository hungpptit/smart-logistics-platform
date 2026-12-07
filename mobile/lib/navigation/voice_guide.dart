import 'dart:async';
import 'package:flutter/foundation.dart';
import 'package:flutter_tts/flutter_tts.dart';
import '../services/alert_sound_service.dart';
import 'nav_config.dart';
import 'route_model.dart';

typedef TestSpeakHandler = Future<void> Function(String message);

/// Text-to-Speech (TTS) Voice Guidance + Post-Alert Warning Sound Effects
class VoiceGuide {
  static final VoiceGuide _instance = VoiceGuide._internal();
  factory VoiceGuide() => _instance;
  VoiceGuide._internal();

  FlutterTts? _tts;
  bool _isInitialized = false;
  bool _isInitializing = false;
  bool isEnabled = true;
  bool _isVietnamese = true;

  int _speechSequence = 0;
  Completer<void>? _pendingSpeechCompletion;
  TestSpeakHandler? _testSpeakHandler;
  DateTime? _lastAutoSpeechAt;

  bool _canSpeakAutoCue({int minIntervalSeconds = 2}) {
    if (_testSpeakHandler != null) return true;
    final now = DateTime.now();
    if (_lastAutoSpeechAt != null &&
        now.difference(_lastAutoSpeechAt!).inSeconds < minIntervalSeconds) {
      return false;
    }
    _lastAutoSpeechAt = now;
    return true;
  }

  @visibleForTesting
  void configureForTesting({
    TestSpeakHandler? speakHandler,
    bool vietnamese = true,
    bool enabled = true,
  }) {
    _testSpeakHandler = speakHandler;
    _isVietnamese = vietnamese;
    isEnabled = enabled;
    _isInitialized = true;
    _completePendingSpeech();
    _speechSequence++;
  }

  void _completePendingSpeech() {
    final pending = _pendingSpeechCompletion;
    _pendingSpeechCompletion = null;
    if (pending != null && !pending.isCompleted) {
      pending.complete();
    }
  }

  Future<void> init() async {
    if (_isInitialized) return;
    if (_isInitializing) return;
    _isInitializing = true;
    try {
      _tts ??= FlutterTts();

      // Gọi getLanguages để đảm bảo IPC bindService với Android TextToSpeech engine hoàn tất
      try {
        await _tts!.getLanguages;
      } catch (_) {}

      // Ưu tiên tiếng Việt (vi-VN / vi)
      bool langSet = false;
      try {
        final dynamic res = await _tts!.setLanguage('vi-VN');
        if (res == 1 || res == true || res == '1') langSet = true;
      } catch (_) {}
      if (!langSet) {
        try {
          final dynamic res = await _tts!.setLanguage('vi');
          if (res == 1 || res == true || res == '1') langSet = true;
        } catch (_) {}
      }

      if (langSet) {
        _isVietnamese = true;
        debugPrint('🎙️ [VoiceGuide] Đã kích hoạt ngôn ngữ Tiếng Việt (vi-VN) thành công');
      } else {
        // Fallback sang tiếng Anh nếu thiết bị chưa cài gói tiếng Việt
        _isVietnamese = false;
        try {
          await _tts!.setLanguage('en-US');
        } catch (_) {}
        debugPrint('🎙️ [VoiceGuide] Thiết bị chưa có gói vi-VN, tự động chuyển sang tiếng Anh (en-US)');
      }

      await _tts!.setSpeechRate(0.5);
      await _tts!.setVolume(1.0);
      await _tts!.setPitch(1.0);
      
      try {
        await _tts!.awaitSpeakCompletion(false);
      } catch (_) {}

      try {
        _tts!.setCompletionHandler(_completePendingSpeech);
        _tts!.setCancelHandler(_completePendingSpeech);
        _tts!.setErrorHandler((_) => _completePendingSpeech());
      } catch (_) {}

      _isInitialized = true;
    } catch (e) {
      debugPrint('⚠️ [VoiceGuide] Lỗi khởi tạo TTS: $e');
    } finally {
      _isInitializing = false;
    }
  }

  bool get isAvailable => _isInitialized;
  bool get isVietnamese => _isVietnamese;

  Future<void> stop() async {
    _speechSequence++;
    _completePendingSpeech();
    try {
      await _tts?.stop();
    } catch (_) {}
    await AlertSoundService().stopAlert();
  }

  /// Phát âm thanh kiểm tra (Test Speak): đọc xác nhận xong phát 1 nhịp sound
  Future<void> testSpeak() async {
    await init();
    final msg = _isVietnamese
        ? 'Hệ thống cảnh báo camera phạt nguội và dẫn đường đã kích hoạt thành công.'
        : 'Speed enforcement camera alert and navigation system is active.';
    await _speak(msg, trailingSound: NavAlertSoundType.turnCue);
  }

  /// Cảnh báo camera phạt nguội: đọc thông báo xong phát sound cảnh báo camera
  Future<void> speakCameraAlert({String cameraName = '', double? distanceMeters}) async {
    if (!isEnabled) return;
    final distVi = distanceMeters != null ? ', cách ${distanceMeters.round()} mét' : '';
    final distEn = distanceMeters != null ? ' in ${distanceMeters.round()} meters' : '';
    if (_isVietnamese) {
      final phrase = cameraName.isNotEmpty
          ? 'Phía trước có camera phạt nguội, $cameraName$distVi'
          : 'Phía trước có camera phạt nguội$distVi';
      await _speak(phrase, trailingSound: NavAlertSoundType.cameraAlert);
    } else {
      final phrase = cameraName.isNotEmpty
          ? 'Traffic camera ahead at $cameraName$distEn'
          : 'Speed enforcement camera ahead$distEn';
      await _speak(phrase, trailingSound: NavAlertSoundType.cameraAlert);
    }
  }

  /// Cảnh báo chạy quá tốc độ giới hạn: đọc thông báo xong phát sound cảnh báo tốc độ
  Future<void> speakSpeedAlert({required int speedLimit, double? currentSpeed}) async {
    if (!isEnabled) return;
    if (_isVietnamese) {
      await _speak(
        'Bạn đang chạy quá tốc độ $speedLimit ki-lô-mét một giờ. Vui lòng giảm tốc độ.',
        trailingSound: NavAlertSoundType.speedAlert,
      );
    } else {
      await _speak(
        'Speed limit $speedLimit kilometers per hour exceeded. Please slow down.',
        trailingSound: NavAlertSoundType.speedAlert,
      );
    }
  }

  /// Thông báo thay đổi tốc độ giới hạn của đoạn đường mới
  Future<void> speakSpeedLimitChanged({required int newLimit, String roadName = ''}) async {
    if (!isEnabled) return;
    final roadPart = roadName.isNotEmpty ? 'vào $roadName, ' : '';
    if (_isVietnamese) {
      await _speak('Đã $roadPart tốc độ tối đa $newLimit ki-lô-mét một giờ.');
    } else {
      await _speak('Speed limit is $newLimit kilometers per hour.');
    }
  }

  /// Cảnh báo xe máy đi vào đường cấm (Cao tốc): đọc thông báo xong phát sound cảnh báo khẩn
  Future<void> speakMotorcycleForbidden() async {
    if (!isEnabled || !_canSpeakAutoCue(minIntervalSeconds: 2)) return;
    if (_isVietnamese) {
      await _speak(
        'Tuyến đường phía trước cấm xe máy, vui lòng chú ý.',
        trailingSound: NavAlertSoundType.forbiddenAlert,
      );
    } else {
      await _speak(
        'Road ahead prohibits motorcycles, please slow down.',
        trailingSound: NavAlertSoundType.forbiddenAlert,
      );
    }
  }

  /// Cảnh báo ghi nhận vi phạm giao thông (quá tốc qua camera, vượt đèn đỏ, đường cấm)
  Future<void> speakViolationRecorded({
    required String violationType,
    String? cameraName,
    int? recordedSpeedKmh,
    int? speedLimitKmh,
  }) async {
    if (!isEnabled || !_canSpeakAutoCue(minIntervalSeconds: 2)) return;
    final camPart = (cameraName != null && cameraName.isNotEmpty) ? ' tại $cameraName' : '';
    String msgVi;
    switch (violationType) {
      case 'RED_LIGHT':
        msgVi = 'Cảnh báo vi phạm vượt đèn đỏ$camPart.';
        break;
      case 'FORBIDDEN_ROAD':
        msgVi = 'Cảnh báo vi phạm đi vào đoạn đường cấm.';
        break;
      case 'OFF_ROUTE':
        msgVi = 'Cảnh báo đi lệch khỏi lộ trình giao nhận.';
        break;
      case 'SPEED_CAMERA':
      case 'OVERSPEED':
      default:
        final spd = recordedSpeedKmh != null && speedLimitKmh != null
            ? ' ($recordedSpeedKmh trên $speedLimitKmh ki-lô-mét giờ)'
            : '';
        msgVi = 'Phát hiện vi phạm quá tốc độ$camPart$spd.';
        break;
    }

    await _speak(
      _isVietnamese ? msgVi : 'Traffic violation recorded.',
      trailingSound: violationType == 'FORBIDDEN_ROAD'
          ? NavAlertSoundType.forbiddenAlert
          : NavAlertSoundType.cameraAlert,
    );
  }

  /// Mở rộng viết tắt và định dạng câu tiếng Việt
  static String cleanVietnameseSpeechText(String raw) {
    String text = raw
        .replaceAll(RegExp(r'<[^>]*>'), '')
        .replaceAll('&nbsp;', ' ')
        .replaceAll(RegExp(r'\s+'), ' ')
        .trim();

    text = text.replaceAllMapped(RegExp(r'\bQL\s*(\d+)', caseSensitive: false), (m) => 'quốc lộ ${m[1]}');
    text = text.replaceAllMapped(RegExp(r'\bĐT\s*(\d+)', caseSensitive: false), (m) => 'đường tỉnh ${m[1]}');
    text = text.replaceAll(RegExp(r'\bTP\.\s*', caseSensitive: false), 'thành phố ');
    text = text.replaceAll(RegExp(r'\bQ\.\s*', caseSensitive: false), 'quận ');
    text = text.replaceAll(RegExp(r'\bP\.\s*', caseSensitive: false), 'phường ');
    text = text.replaceAll(RegExp(r'\bĐ\.\s*', caseSensitive: false), 'đường ');
    return text;
  }

  static String roundDistanceToSpokenVietnamese(double meters) {
    if (meters >= 1000) {
      final km = (meters / 1000.0).toStringAsFixed(1).replaceAll('.0', '');
      return 'sau $km ki-lô-mét';
    }
    if (meters > 500) return 'sau khoảng 500 mét';
    if (meters > 300) return 'sau 300 mét';
    if (meters > 200) return 'sau 200 mét';
    if (meters > 150) return 'sau 150 mét';
    if (meters > 100) return 'sau 100 mét';
    if (meters > 50) return 'sau 50 mét';
    return 'ngay phía trước';
  }

  /// Speak instruction immediately (e.g. at start or manual tap)
  Future<void> speakInstruction(String rawText, {String prefix = ''}) async {
    if (!isEnabled) return;
    if (!_isInitialized) await init();
    final clean = _isVietnamese ? cleanVietnameseSpeechText(rawText) : rawText;
    final msg = prefix.isNotEmpty ? '$prefix $clean' : clean;
    await _speak(msg);
  }

  /// Evaluate distance to turn and speak if step announcement milestones are reached
  Future<void> evaluateAndSpeak({
    required NavStep currentStep,
    NavStep? nextStep,
    required double distanceToTurnMeters,
    required double speedMps,
  }) async {
    if (!isEnabled) return;
    if (!_isInitialized) await init();

    final double farThreshold = NavConfig.voiceFarThresholdBaseMeters +
        speedMps * NavConfig.voiceFarSpeedMultiplier;
    final double nearThreshold = NavConfig.voiceNearThresholdBaseMeters +
        speedMps * NavConfig.voiceNearSpeedMultiplier;

    // Milestone 1: Far warning
    if (distanceToTurnMeters <= farThreshold &&
        distanceToTurnMeters > nearThreshold &&
        !currentStep.announcedFar) {
      currentStep.announcedFar = true;
      if (!_canSpeakAutoCue(minIntervalSeconds: 2)) return;
      final distText = roundDistanceToSpokenVietnamese(distanceToTurnMeters);
      final instruction = cleanVietnameseSpeechText(currentStep.instruction);
      final phrase = '$distText, $instruction';
      await _speak(phrase);
      return;
    }

    // Milestone 2: Near warning (Turn now)
    if (distanceToTurnMeters <= nearThreshold && !currentStep.announcedNear) {
      currentStep.announcedNear = true;
      if (!_canSpeakAutoCue(minIntervalSeconds: 2)) return;
      final instruction = cleanVietnameseSpeechText(currentStep.instruction);

      // Check if subsequent step is very close (< 50m)
      if (nextStep != null && nextStep.stepLengthMeters <= NavConfig.shortNextStepThresholdMeters) {
        final nextInstruction = cleanVietnameseSpeechText(nextStep.instruction);
        final phrase = '$instruction, sau đó $nextInstruction ngay';
        await _speak(phrase);
      } else {
        await _speak(instruction);
      }
    }
  }

  Future<void> speakRerouting() async {
    if (!isEnabled) return;
    if (!_isInitialized) await init();
    await _speak(_isVietnamese ? 'Đang tính toán lại lộ trình' : 'Rerouting, calculating new path');
  }

  Future<void> speakArrival() async {
    if (!isEnabled) return;
    if (!_isInitialized) await init();
    await _speak(_isVietnamese ? 'Bạn đã đến điểm giao nhận' : 'You have arrived at your destination');
  }

  Future<void> _speak(
    String message, {
    NavAlertSoundType? trailingSound,
  }) async {
    final int token = ++_speechSequence;
    try {
      if (!_isInitialized) await init();
      debugPrint('🔊 [VoiceGuide] Phát âm thanh (${_isVietnamese ? "VI" : "EN"}): "$message"');

      if (_testSpeakHandler != null) {
        await _testSpeakHandler!(message);
      } else if (_tts != null) {
        if (trailingSound != null) {
          _completePendingSpeech();
          final completer = Completer<void>();
          _pendingSpeechCompletion = completer;

          final result = await _tts!.speak(message);
          debugPrint('🔊 [VoiceGuide] Kết quả gọi TTS speak: $result');
          if (result == 1 || result == true || result == '1') {
            await completer.future.timeout(
              const Duration(seconds: 5),
              onTimeout: () {},
            );
          }
        } else {
          final result = await _tts!.speak(message);
          debugPrint('🔊 [VoiceGuide] Kết quả gọi TTS speak: $result');
        }
      }

      if (trailingSound != null &&
          isEnabled &&
          token == _speechSequence) {
        await AlertSoundService().playAlert(trailingSound);
      }
    } catch (e) {
      debugPrint('⚠️ [VoiceGuide] Lỗi phát âm: $e');
    }
  }
}
