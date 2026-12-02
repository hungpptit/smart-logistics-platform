import 'dart:async';
import 'package:flutter_test/flutter_test.dart';
import 'package:velocity_mobile/navigation/voice_guide.dart';
import 'package:velocity_mobile/services/alert_sound_service.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  tearDown(() {
    AlertSoundService().setTestInvoker(null);
    VoiceGuide().configureForTesting(
      speakHandler: null,
      vietnamese: true,
      enabled: true,
    );
  });

  group('VoiceGuide post-TTS warning sound sequence', () {
    test('reads speed warning first, then plays speedAlert sound after completion', () async {
      final List<String> events = [];
      VoiceGuide().configureForTesting(
        speakHandler: (msg) async {
          events.add('speak:$msg');
        },
        vietnamese: true,
        enabled: true,
      );
      AlertSoundService().setTestInvoker((type) async {
        events.add('sound:${type.wireName}');
      });

      await VoiceGuide().speakSpeedAlert(speedLimit: 50, currentSpeed: 72);

      expect(events.length, 2);
      expect(events[0], startsWith('speak:Bạn đang chạy quá tốc độ 50'));
      expect(events[1], 'sound:speed_alert');
    });

    test('reads camera warning first, then plays cameraAlert sound after completion', () async {
      final List<String> events = [];
      VoiceGuide().configureForTesting(
        speakHandler: (msg) async {
          events.add('speak:$msg');
        },
        vietnamese: true,
        enabled: true,
      );
      AlertSoundService().setTestInvoker((type) async {
        events.add('sound:${type.wireName}');
      });

      await VoiceGuide().speakCameraAlert(
        cameraName: 'Camera Ngã tư Thủ Đức',
        distanceMeters: 160,
      );

      expect(events.length, 2);
      expect(events[0], contains('Phía trước có camera phạt nguội'));
      expect(events[1], 'sound:camera_alert');
    });

    test('reads forbidden road warning then plays forbiddenAlert sound', () async {
      final List<String> events = [];
      VoiceGuide().configureForTesting(
        speakHandler: (msg) async {
          events.add('speak:$msg');
        },
        vietnamese: true,
        enabled: true,
      );
      AlertSoundService().setTestInvoker((type) async {
        events.add('sound:${type.wireName}');
      });

      await VoiceGuide().speakMotorcycleForbidden();

      expect(events.length, 2);
      expect(events[0], contains('Tuyến đường phía trước cấm xe máy'));
      expect(events[1], 'sound:forbidden_alert');
    });

    test('does not speak or play sound when muted (isEnabled = false)', () async {
      final List<String> events = [];
      VoiceGuide().configureForTesting(
        speakHandler: (msg) async => events.add('speak'),
        enabled: false,
      );
      AlertSoundService().setTestInvoker((type) async => events.add('sound'));

      await VoiceGuide().speakSpeedAlert(speedLimit: 50);
      await VoiceGuide().speakCameraAlert(cameraName: 'Cam');
      await VoiceGuide().speakMotorcycleForbidden();

      expect(events, isEmpty);
    });

    test('stop() cancels pending trailing alert sound when speech is interrupted', () async {
      final List<String> events = [];
      final speakGate = Completer<void>();

      VoiceGuide().configureForTesting(
        speakHandler: (msg) async {
          events.add('speak:$msg');
          await speakGate.future;
        },
        enabled: true,
      );
      AlertSoundService().setTestInvoker((type) async {
        events.add('sound:${type.wireName}');
      });

      final future = VoiceGuide().speakSpeedAlert(speedLimit: 50);
      await Future<void>.delayed(Duration.zero);
      await VoiceGuide().stop();
      speakGate.complete();
      await future;

      expect(events.length, 1);
      expect(events[0], startsWith('speak:'));
    });
  });
}
