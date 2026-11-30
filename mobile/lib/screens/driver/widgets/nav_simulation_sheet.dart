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

  static const List<int> kSpeedPresets = [30, 50, 70, 90];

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

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: engine,
      builder: (context, _) {
        final navState = engine.state;
        final bool isSimActive = engine.isSimulationActive;
        final double? activeSpeed = engine.simulatedSpeedTargetKmh;
        final int effectiveLimit = navState.currentSpeedLimitKmh ?? 50;
        final int totalSteps = engine.route.steps.length;
        final int curStepNum = totalSteps > 0 ? navState.currentStepIndex + 1 : 0;

        return SafeArea(
          child: Padding(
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
                            'Mô phỏng dẫn đường',
                            style: AppTypography.bodyMd.copyWith(
                              fontWeight: FontWeight.w800,
                              color: AppColors.deepOnyx,
                            ),
                          ),
                          Text(
                            isSimActive
                                ? 'Đang kích hoạt mô phỏng (tạm ngắt GPS thật)'
                                : 'Đang chạy GPS thật — Chọn mục bên dưới để kích hoạt',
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
                const SizedBox(height: 16.0),

                // 1. Speed presets
                Text(
                  '1. Mô phỏng vận tốc (Test cảnh báo quá tốc độ)',
                  style: AppTypography.labelLg.copyWith(
                    color: AppColors.deepOnyx,
                    fontWeight: FontWeight.w700,
                  ),
                ),
                const SizedBox(height: 4.0),
                Text(
                  navState.currentStep?.speedLimitKmh != null
                      ? 'Giới hạn đoạn đường hiện tại: ${navState.currentStep!.speedLimitKmh} km/h'
                      : 'Đoạn đường chưa có biển OSM (--), mô phỏng dùng mốc $effectiveLimit km/h',
                  style: AppTypography.labelMd.copyWith(
                    color: AppColors.secondary,
                  ),
                ),
                const SizedBox(height: 10.0),
                Row(
                  children: kSpeedPresets.map((kmh) {
                    final bool selected = isSimActive &&
                        activeSpeed != null &&
                        activeSpeed.round() == kmh;
                    final bool willOverspeed = kmh > effectiveLimit + 1;
                    return Expanded(
                      child: Padding(
                        padding: EdgeInsets.only(
                          right: kmh == kSpeedPresets.last ? 0.0 : 8.0,
                        ),
                        child: OutlinedButton(
                          onPressed: () {
                            engine.startSpeedSimulation(kmh.toDouble());
                            Navigator.of(context).pop();
                            ScaffoldMessenger.of(context).hideCurrentSnackBar();
                            ScaffoldMessenger.of(context).showSnackBar(
                              SnackBar(
                                content: Text(
                                  willOverspeed
                                      ? '⚡ Đang mô phỏng $kmh km/h (vượt giới hạn $effectiveLimit km/h — chờ 2s bật cảnh báo)'
                                      : '🚗 Đang mô phỏng tốc độ $kmh km/h',
                                ),
                                backgroundColor: willOverspeed
                                    ? AppColors.logisticsRed
                                    : AppColors.deepOnyx,
                                duration: const Duration(seconds: 3),
                              ),
                            );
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
                            padding: const EdgeInsets.symmetric(vertical: 10.0),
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
                                  fontSize: 15.0,
                                  fontWeight: FontWeight.w800,
                                ),
                              ),
                              const Text(
                                'km/h',
                                style: TextStyle(
                                  fontSize: 10.0,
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
                const SizedBox(height: 16.0),

                // 2. Location / Event Simulation
                Text(
                  '2. Mô phỏng vị trí & tình huống dẫn đường',
                  style: AppTypography.labelLg.copyWith(
                    color: AppColors.deepOnyx,
                    fontWeight: FontWeight.w700,
                  ),
                ),
                const SizedBox(height: 10.0),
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
              ],
            ),
          ),
        );
      },
    );
  }
}
