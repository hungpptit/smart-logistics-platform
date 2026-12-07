import 'package:flutter/material.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_styles.dart';
import '../../../core/theme/app_typography.dart';
import '../../../navigation/navigation_engine.dart';

class NavSimulationSheet extends StatelessWidget {
  final NavigationEngine engine;
  final VoidCallback? onSimulatedStepMoved;

  const NavSimulationSheet({
    super.key,
    required this.engine,
    this.onSimulatedStepMoved,
  });

  static const List<int> kSpeedPresets = [0, 30, 50, 70, 90];
  static const List<int> kLimitFallbackOptions = [40, 50, 60];

  static Future<void> show(
    BuildContext context, {
    required NavigationEngine engine,
    VoidCallback? onSimulatedStepMoved,
  }) {
    return showModalBottomSheet<void>(
      context: context,
      backgroundColor: AppColors.pureWhite,
      isScrollControlled: true,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(20.0)),
      ),
      builder: (ctx) => NavSimulationSheet(
        engine: engine,
        onSimulatedStepMoved: onSimulatedStepMoved,
      ),
    );
  }

  String _formatTimeScaleLabel(double scale) {
    final int x = scale.round();
    if (x == 1) return '1x (Thực)';
    if (x == 10) return '10x (2s=20s)';
    return '${x}x (2s=${x * 2}s)';
  }

  String _violationTitle(String type) {
    switch (type) {
      case 'SPEED_CAMERA':
        return 'Phạt nguội tốc độ';
      case 'RED_LIGHT':
        return 'Vượt đèn đỏ Camera';
      case 'FORBIDDEN_ROAD':
        return 'Đi vào đường cấm';
      case 'OFF_ROUTE':
        return 'Đi lệch lộ trình';
      case 'OVERSPEED':
      default:
        return 'Chạy quá tốc độ';
    }
  }

  @override
  Widget build(BuildContext context) {
    return ConstrainedBox(
      constraints: BoxConstraints(
        maxHeight: MediaQuery.of(context).size.height * 0.86,
      ),
      child: ListenableBuilder(
        listenable: engine,
        builder: (context, _) {
          final navState = engine.state;
          final bool isSimActive = engine.isSimulationActive;
          final bool isAutoDriving = engine.isAutoDriving;
          final bool isPaused = engine.isSimPaused;
          final double timeScale = engine.simulationTimeScale;
          final double? activeSpeed = engine.simulatedSpeedTargetKmh;
          final int effectiveLimit = navState.currentSpeedLimitKmh ?? 50;
          final int fallbackLimit = engine.simulatedSpeedLimitFallbackKmh ?? 50;
          final int totalSteps = engine.route.steps.length;
          final int curStepNum = totalSteps > 0 ? navState.currentStepIndex + 1 : 0;
          final double totalM = navState.totalRouteMeters;
          final double progM = (navState.simulationProgressRatio * totalM).clamp(0.0, totalM);
          final violations = navState.sessionViolations;

          return SafeArea(
            child: SingleChildScrollView(
              padding: const EdgeInsets.fromLTRB(16.0, 14.0, 16.0, 20.0),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  // Header
                  Row(
                    children: [
                      Container(
                        padding: const EdgeInsets.all(8.0),
                        decoration: BoxDecoration(
                          color: isSimActive
                              ? Colors.green.shade50
                              : AppColors.surfaceContainer,
                          shape: BoxShape.circle,
                        ),
                        child: Icon(
                          Icons.science_outlined,
                          size: 20.0,
                          color: isSimActive
                              ? Colors.green.shade700
                              : AppColors.deepOnyx,
                        ),
                      ),
                      const SizedBox(width: 10.0),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              'Mô phỏng chạy & Vi phạm',
                              style: AppTypography.bodyMd.copyWith(
                                fontWeight: FontWeight.w800,
                                color: AppColors.deepOnyx,
                              ),
                            ),
                            Text(
                              isAutoDriving
                                  ? (isPaused
                                      ? 'Đang tạm dừng Auto-Drive (${timeScale.round()}x)'
                                      : 'Đang tự lái dọc tuyến • ${timeScale.round()}x (2s = ${timeScale.round() * 2}s)')
                                  : (isSimActive
                                      ? 'Đang kích hoạt mô phỏng (tạm ngắt GPS thật)'
                                      : 'Đang dùng GPS thật — Bật Tự lái để xe chạy dọc đường'),
                              style: AppTypography.labelMd.copyWith(
                                color: isSimActive
                                    ? Colors.green.shade700
                                    : AppColors.secondary,
                                fontWeight: isSimActive
                                    ? FontWeight.w700
                                    : FontWeight.normal,
                              ),
                            ),
                          ],
                        ),
                      ),
                      if (isSimActive)
                        TextButton.icon(
                          onPressed: () {
                            engine.stopSimulation();
                            Navigator.of(context).pop();
                            ScaffoldMessenger.of(context).hideCurrentSnackBar();
                            ScaffoldMessenger.of(context).showSnackBar(
                              const SnackBar(
                                content: Text('Đã tắt mô phỏng, quay lại GPS thật'),
                                duration: Duration(seconds: 2),
                              ),
                            );
                          },
                          icon: const Icon(Icons.gps_fixed, size: 16.0),
                          label: const Text(
                            'Về GPS thật',
                            style: TextStyle(fontWeight: FontWeight.bold),
                          ),
                          style: TextButton.styleFrom(
                            foregroundColor: AppColors.logisticsRed,
                            backgroundColor: Colors.red.shade50,
                            padding: const EdgeInsets.symmetric(
                              horizontal: 10.0,
                              vertical: 6.0,
                            ),
                          ),
                        ),
                    ],
                  ),
                  const SizedBox(height: 14.0),

                  // 1. Auto-Drive & Time Acceleration
                  Container(
                    padding: const EdgeInsets.all(12.0),
                    decoration: BoxDecoration(
                      color: const Color(0xFFF8FAFC),
                      borderRadius: AppStyles.roundedLg,
                      border: Border.all(color: AppColors.surfaceContainerHighest),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          '1. Chạy tự động dọc tuyến & Tua tốc độ thời gian',
                          style: AppTypography.labelLg.copyWith(
                            color: AppColors.deepOnyx,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                        const SizedBox(height: 8.0),
                        Row(
                          children: [
                            Expanded(
                              flex: 2,
                              child: ElevatedButton.icon(
                                onPressed: () {
                                  if (!isAutoDriving) {
                                    engine.startAutoDriveSimulation(
                                      initialSpeedKmh: activeSpeed != null && activeSpeed > 0 ? activeSpeed : 45.0,
                                      timeScale: timeScale,
                                    );
                                  } else if (isPaused) {
                                    engine.resumeAutoDrive();
                                  } else {
                                    engine.pauseAutoDrive();
                                  }
                                  onSimulatedStepMoved?.call();
                                },
                                icon: Icon(
                                  !isAutoDriving || isPaused
                                      ? Icons.play_arrow_rounded
                                      : Icons.pause_rounded,
                                  size: 18.0,
                                ),
                                label: Text(
                                  !isAutoDriving
                                      ? 'Chạy tự động'
                                      : (isPaused ? 'Chạy tiếp' : 'Tạm dừng'),
                                  style: const TextStyle(
                                    fontSize: 12.5,
                                    fontWeight: FontWeight.bold,
                                  ),
                                ),
                                style: ElevatedButton.styleFrom(
                                  backgroundColor: !isAutoDriving || isPaused
                                      ? const Color(0xFF15803D)
                                      : const Color(0xFF0F172A),
                                  foregroundColor: Colors.white,
                                  elevation: 0,
                                  padding: const EdgeInsets.symmetric(vertical: 10.0),
                                  shape: RoundedRectangleBorder(
                                    borderRadius: AppStyles.roundedLg,
                                  ),
                                ),
                              ),
                            ),
                            const SizedBox(width: 8.0),
                            OutlinedButton.icon(
                              onPressed: engine.route.isNotEmpty
                                  ? () {
                                      engine.seekSimulationProgress(0.0);
                                      onSimulatedStepMoved?.call();
                                    }
                                  : null,
                              icon: const Icon(Icons.replay_rounded, size: 16.0),
                              label: const Text(
                                'Đầu tuyến',
                                style: TextStyle(fontSize: 12.0, fontWeight: FontWeight.w700),
                              ),
                              style: OutlinedButton.styleFrom(
                                foregroundColor: AppColors.deepOnyx,
                                padding: const EdgeInsets.symmetric(horizontal: 10.0, vertical: 10.0),
                                shape: RoundedRectangleBorder(
                                  borderRadius: AppStyles.roundedLg,
                                ),
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: 10.0),
                        Text(
                          'Tốc độ tua thời gian (demo nhanh hơn):',
                          style: AppTypography.labelMd.copyWith(color: AppColors.secondary),
                        ),
                        const SizedBox(height: 6.0),
                        Wrap(
                          spacing: 6.0,
                          runSpacing: 6.0,
                          children: NavigationEngine.kTimeScalePresets.map((scale) {
                            final bool selected = timeScale.round() == scale.round();
                            return ChoiceChip(
                              label: Text(
                                _formatTimeScaleLabel(scale),
                                style: TextStyle(
                                  fontSize: 11.0,
                                  fontWeight: FontWeight.w700,
                                  color: selected ? Colors.white : AppColors.deepOnyx,
                                ),
                              ),
                              selected: selected,
                              selectedColor: const Color(0xFF1D4ED8),
                              backgroundColor: Colors.white,
                              onSelected: (_) => engine.setSimulationTimeScale(scale),
                            );
                          }).toList(),
                        ),
                        if (totalM > 0) ...[
                          const SizedBox(height: 8.0),
                          Row(
                            mainAxisAlignment: MainAxisAlignment.spaceBetween,
                            children: [
                              Text(
                                'Tiến độ tuyến: ${(navState.simulationProgressRatio * 100).round()}%',
                                style: AppTypography.labelMd.copyWith(fontWeight: FontWeight.w700),
                              ),
                              Text(
                                '${progM.round()}m / ${totalM.round()}m',
                                style: AppTypography.labelMd.copyWith(color: AppColors.secondary),
                              ),
                            ],
                          ),
                          SliderTheme(
                            data: SliderTheme.of(context).copyWith(
                              trackHeight: 4.0,
                              thumbShape: const RoundSliderThumbShape(enabledThumbRadius: 7.0),
                            ),
                            child: Slider(
                              value: navState.simulationProgressRatio.clamp(0.0, 1.0),
                              activeColor: AppColors.logisticsRed,
                              onChanged: (v) {
                                engine.seekSimulationProgress(v);
                                onSimulatedStepMoved?.call();
                              },
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                  const SizedBox(height: 14.0),

                  // 2. Speed presets + Fallback limit + Smooth acceleration
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          '2. Vận tốc xe (Giới hạn hiện tại: $effectiveLimit km/h)',
                          style: AppTypography.labelLg.copyWith(
                            color: AppColors.deepOnyx,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 6.0),
                  Row(
                    children: kSpeedPresets.map((kmh) {
                      final bool selected = isSimActive &&
                          activeSpeed != null &&
                          activeSpeed.round() == kmh;
                      final bool willOverspeed = kmh > effectiveLimit + 1;
                      return Expanded(
                        child: Padding(
                          padding: EdgeInsets.only(
                            right: kmh == kSpeedPresets.last ? 0.0 : 6.0,
                          ),
                          child: OutlinedButton(
                            onPressed: () {
                              engine.startSpeedSimulation(kmh.toDouble());
                              if (!isAutoDriving) {
                                Navigator.of(context).pop();
                              }
                            },
                            style: OutlinedButton.styleFrom(
                              backgroundColor: selected
                                  ? (willOverspeed
                                      ? AppColors.logisticsRed
                                      : AppColors.deepOnyx)
                                  : (willOverspeed
                                      ? Colors.red.shade50
                                      : AppColors.surfaceContainer),
                              foregroundColor: selected
                                  ? AppColors.pureWhite
                                  : (willOverspeed
                                      ? AppColors.logisticsRed
                                      : AppColors.deepOnyx),
                              side: BorderSide(
                                color: selected || willOverspeed
                                    ? AppColors.logisticsRed.withValues(alpha: 0.45)
                                    : AppColors.surfaceContainerHighest,
                              ),
                              padding: const EdgeInsets.symmetric(vertical: 8.0),
                              shape: RoundedRectangleBorder(
                                borderRadius: AppStyles.roundedLg,
                              ),
                            ),
                            child: Column(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Text(
                                  '$kmh',
                                  style: const TextStyle(
                                    fontSize: 14.0,
                                    fontWeight: FontWeight.w800,
                                  ),
                                ),
                                Text(
                                  kmh == 0 ? 'Đèn đỏ' : 'km/h',
                                  style: const TextStyle(
                                    fontSize: 9.5,
                                    fontWeight: FontWeight.w600,
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      );
                    }).toList(),
                  ),
                  const SizedBox(height: 8.0),
                  Row(
                    children: [
                      Text(
                        'Giới hạn đường:',
                        style: AppTypography.labelMd.copyWith(color: AppColors.secondary),
                      ),
                      const SizedBox(width: 6.0),
                      Expanded(
                        child: Wrap(
                          spacing: 4.0,
                          runSpacing: 4.0,
                          children: kLimitFallbackOptions.map((lim) {
                            final isSel = fallbackLimit == lim;
                            return ChoiceChip(
                              label: Text('$lim km/h', style: const TextStyle(fontSize: 10.5, fontWeight: FontWeight.bold)),
                              selected: isSel,
                              visualDensity: VisualDensity.compact,
                              onSelected: (_) => engine.setSimulatedSpeedLimitFallback(lim),
                            );
                          }).toList(),
                        ),
                      ),
                      Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text('Ga mượt', style: AppTypography.labelMd),
                          Switch.adaptive(
                            value: engine.smoothAcceleration,
                            onChanged: engine.setSmoothAcceleration,
                          ),
                        ],
                      ),
                    ],
                  ),
                  const SizedBox(height: 12.0),

                  // 3. Violation Scenarios (1-Tap Demo)
                  Text(
                    '3. Mô phỏng tình huống Vi phạm & Phạt nguội',
                    style: AppTypography.labelLg.copyWith(
                      color: AppColors.deepOnyx,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                  const SizedBox(height: 8.0),
                  GridView.count(
                    crossAxisCount: 2,
                    shrinkWrap: true,
                    physics: const NeverScrollableScrollPhysics(),
                    mainAxisSpacing: 8.0,
                    crossAxisSpacing: 8.0,
                    childAspectRatio: 2.75,
                    children: [
                      OutlinedButton.icon(
                        onPressed: () async {
                          final cam = await engine.triggerSpeedCameraViolationDemo();
                          if (!context.mounted) return;
                          Navigator.of(context).pop();
                          onSimulatedStepMoved?.call();
                          ScaffoldMessenger.of(context).hideCurrentSnackBar();
                          ScaffoldMessenger.of(context).showSnackBar(
                            SnackBar(
                              content: Text(
                                cam != null
                                    ? '📸 Đang lao qua ${cam.name} vượt tốc — chờ flash phạt nguội!'
                                    : 'Không tìm thấy camera tốc độ phù hợp',
                              ),
                              backgroundColor: const Color(0xFFD32F2F),
                              duration: const Duration(seconds: 3),
                            ),
                          );
                        },
                        icon: const Icon(Icons.speed_rounded, size: 17.0, color: Color(0xFFD32F2F)),
                        label: const Text(
                          'Vượt tốc qua Camera',
                          style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700),
                        ),
                        style: OutlinedButton.styleFrom(
                          foregroundColor: AppColors.deepOnyx,
                          backgroundColor: Colors.red.shade50,
                          side: BorderSide(color: Colors.red.shade200),
                          shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedLg),
                        ),
                      ),
                      OutlinedButton.icon(
                        onPressed: () async {
                          final cam = await engine.triggerRedLightViolationDemo();
                          if (!context.mounted) return;
                          Navigator.of(context).pop();
                          onSimulatedStepMoved?.call();
                          ScaffoldMessenger.of(context).hideCurrentSnackBar();
                          ScaffoldMessenger.of(context).showSnackBar(
                            SnackBar(
                              content: Text(
                                cam != null
                                    ? '🚦 Đèn đỏ đang bật trước ${cam.name} — nhấn Phanh hoặc chạy vượt vạch!'
                                    : 'Không tìm thấy camera đèn đỏ phù hợp',
                              ),
                              backgroundColor: const Color(0xFFB91C1C),
                              duration: const Duration(seconds: 3),
                            ),
                          );
                        },
                        icon: const Icon(Icons.traffic_rounded, size: 17.0, color: Color(0xFFB91C1C)),
                        label: const Text(
                          'Vượt đèn đỏ Camera',
                          style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700),
                        ),
                        style: OutlinedButton.styleFrom(
                          foregroundColor: AppColors.deepOnyx,
                          backgroundColor: Colors.orange.shade50,
                          side: BorderSide(color: Colors.orange.shade300),
                          shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedLg),
                        ),
                      ),
                      OutlinedButton.icon(
                        onPressed: () {
                          engine.toggleSimulatedForbiddenRoad(!engine.isSimulatedForbiddenRoadActive);
                          onSimulatedStepMoved?.call();
                        },
                        icon: const Icon(Icons.block, size: 17.0, color: Color(0xFF991B1B)),
                        label: Text(
                          engine.isSimulatedForbiddenRoadActive ? 'Tắt đường cấm' : 'Đi vào đường cấm',
                          style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700),
                        ),
                        style: OutlinedButton.styleFrom(
                          foregroundColor: engine.isSimulatedForbiddenRoadActive ? Colors.white : AppColors.deepOnyx,
                          backgroundColor: engine.isSimulatedForbiddenRoadActive ? const Color(0xFF991B1B) : Colors.amber.shade50,
                          side: BorderSide(color: Colors.amber.shade300),
                          shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedLg),
                        ),
                      ),
                      OutlinedButton.icon(
                        onPressed: () {
                          engine.toggleSimulatedOffRoute(!engine.isSimulatedOffRouteActive);
                          onSimulatedStepMoved?.call();
                        },
                        icon: const Icon(Icons.alt_route_rounded, size: 17.0, color: Color(0xFFC2410C)),
                        label: Text(
                          engine.isSimulatedOffRouteActive ? 'Quay lại đúng tuyến' : 'Lệch tuyến (Reroute)',
                          style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700),
                        ),
                        style: OutlinedButton.styleFrom(
                          foregroundColor: engine.isSimulatedOffRouteActive ? Colors.white : AppColors.deepOnyx,
                          backgroundColor: engine.isSimulatedOffRouteActive ? const Color(0xFFC2410C) : Colors.deepOrange.shade50,
                          side: BorderSide(color: Colors.deepOrange.shade200),
                          shape: RoundedRectangleBorder(borderRadius: AppStyles.roundedLg),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 10.0),

                  // 4. Quick step/camera jump (preserved controls)
                  Row(
                    children: [
                      Expanded(
                        child: OutlinedButton.icon(
                          onPressed: () async {
                            final cam = await engine.simulateMoveToNearestCamera();
                            if (!context.mounted) return;
                            Navigator.of(context).pop();
                            onSimulatedStepMoved?.call();
                            ScaffoldMessenger.of(context).hideCurrentSnackBar();
                            ScaffoldMessenger.of(context).showSnackBar(
                              SnackBar(
                                content: Text(
                                  cam != null
                                      ? '📷 Đã tới vùng cảnh báo: ${cam.name}'
                                      : 'Không tìm thấy camera phạt nguội đang hoạt động',
                                ),
                                backgroundColor: cam != null
                                    ? const Color(0xFFD32F2F)
                                    : AppColors.deepOnyx,
                                duration: const Duration(seconds: 3),
                              ),
                            );
                          },
                          icon: const Icon(
                            Icons.videocam_rounded,
                            size: 18.0,
                            color: Color(0xFFD32F2F),
                          ),
                          label: const Text(
                            'Tới camera\nphạt nguội',
                            textAlign: TextAlign.center,
                            style: TextStyle(
                              fontSize: 12.0,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                          style: OutlinedButton.styleFrom(
                            foregroundColor: AppColors.deepOnyx,
                            backgroundColor: Colors.orange.shade50,
                            side: BorderSide(color: Colors.orange.shade200),
                            padding: const EdgeInsets.symmetric(
                              vertical: 10.0,
                              horizontal: 8.0,
                            ),
                            shape: RoundedRectangleBorder(
                              borderRadius: AppStyles.roundedLg,
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(width: 10.0),
                      Expanded(
                        child: OutlinedButton.icon(
                          onPressed: () {
                            final ok = engine.simulateAdvanceToNextStep();
                            Navigator.of(context).pop();
                            if (ok) {
                              onSimulatedStepMoved?.call();
                            }
                            ScaffoldMessenger.of(context).hideCurrentSnackBar();
                            ScaffoldMessenger.of(context).showSnackBar(
                              SnackBar(
                                content: Text(
                                  ok
                                      ? '🧭 Đã chuyển sang bước ${engine.state.currentStepIndex + 1}/$totalSteps'
                                      : 'Chưa có dữ liệu bước dẫn đường',
                                ),
                                duration: const Duration(seconds: 2),
                              ),
                            );
                          },
                          icon: const Icon(
                            Icons.turn_right_rounded,
                            size: 18.0,
                            color: AppColors.tertiary,
                          ),
                          label: Text(
                            totalSteps > 0
                                ? 'Bước tiếp theo\n($curStepNum/$totalSteps)'
                                : 'Bước tiếp theo',
                            textAlign: TextAlign.center,
                            style: const TextStyle(
                              fontSize: 12.0,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                          style: OutlinedButton.styleFrom(
                            foregroundColor: AppColors.deepOnyx,
                            backgroundColor: const Color(0xFFF0F7FF),
                            side: const BorderSide(color: Color(0xFFBFDBFE)),
                            padding: const EdgeInsets.symmetric(
                              vertical: 10.0,
                              horizontal: 8.0,
                            ),
                            shape: RoundedRectangleBorder(
                              borderRadius: AppStyles.roundedLg,
                            ),
                          ),
                        ),
                      ),
                    ],
                  ),

                  // 5. Session Violation Log
                  if (violations.isNotEmpty) ...[
                    const SizedBox(height: 14.0),
                    Text(
                      'Nhật ký vi phạm trong phiên (${violations.length})',
                      style: AppTypography.labelLg.copyWith(
                        color: const Color(0xFFB91C1C),
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                    const SizedBox(height: 6.0),
                    ...violations.take(5).map(
                          (v) => Container(
                            margin: const EdgeInsets.only(bottom: 6.0),
                            padding: const EdgeInsets.symmetric(horizontal: 10.0, vertical: 8.0),
                            decoration: BoxDecoration(
                              color: Colors.red.shade50,
                              borderRadius: AppStyles.roundedMd,
                              border: Border.all(color: Colors.red.shade200),
                            ),
                            child: Row(
                              children: [
                                Icon(
                                  v.violationType == 'RED_LIGHT'
                                      ? Icons.traffic_rounded
                                      : Icons.warning_rounded,
                                  size: 16.0,
                                  color: const Color(0xFFB91C1C),
                                ),
                                const SizedBox(width: 8.0),
                                Expanded(
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      Text(
                                        _violationTitle(v.violationType),
                                        style: const TextStyle(
                                          fontSize: 11.5,
                                          fontWeight: FontWeight.w800,
                                          color: Color(0xFF991B1B),
                                        ),
                                      ),
                                      Text(
                                        v.description,
                                        maxLines: 2,
                                        overflow: TextOverflow.ellipsis,
                                        style: const TextStyle(
                                          fontSize: 10.5,
                                          color: Color(0xFF475569),
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                  ],
                ],
              ),
            ),
          );
        },
      ),
    );
  }
}
