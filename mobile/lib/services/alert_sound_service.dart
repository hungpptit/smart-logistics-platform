import 'dart:io' show Platform;
import 'package:flutter/foundation.dart' show kIsWeb, visibleForTesting;
import 'package:flutter/services.dart';

enum NavAlertSoundType {
  speedAlert('speed_alert'),
  cameraAlert('camera_alert'),
  forbiddenAlert('forbidden_alert'),
  turnCue('turn_cue'),
  newOrderAlert('new_order_alert'),
  newMessageAlert('new_message_alert');

  final String wireName;
  const NavAlertSoundType(this.wireName);
}

typedef AlertSoundInvoker = Future<void> Function(NavAlertSoundType type);

class AlertSoundService {
  static final AlertSoundService _instance = AlertSoundService._internal();
  factory AlertSoundService() => _instance;
  AlertSoundService._internal();

  static const MethodChannel _channel =
      MethodChannel('com.velocity.slp/alert_sound');

  AlertSoundInvoker? _testInvoker;

  @visibleForTesting
  void setTestInvoker(AlertSoundInvoker? invoker) {
    _testInvoker = invoker;
  }

  Future<void> playAlert(
    NavAlertSoundType type, {
    bool vibrate = true,
    bool loop = false,
  }) async {
    if (_testInvoker != null) {
      await _testInvoker!(type);
      return;
    }

    if (vibrate) {
      try {
        if (type == NavAlertSoundType.speedAlert ||
            type == NavAlertSoundType.forbiddenAlert ||
            type == NavAlertSoundType.newOrderAlert) {
          await HapticFeedback.heavyImpact();
        } else {
          await HapticFeedback.mediumImpact();
        }
      } catch (_) {}
    }

    if (!kIsWeb && Platform.isAndroid) {
      try {
        await _channel.invokeMethod<bool>(
          'playAlert',
          {'type': type.wireName, 'loop': loop},
        );
        return;
      } catch (_) {
        // Fallback below if native channel is unavailable
      }
    }

    try {
      await SystemSound.play(SystemSoundType.alert);
    } catch (_) {}
  }

  Future<void> stopAlert() async {
    if (_testInvoker != null) return;
    if (!kIsWeb && Platform.isAndroid) {
      try {
        await _channel.invokeMethod<bool>('stopAlert');
      } catch (_) {}
    }
  }
}
