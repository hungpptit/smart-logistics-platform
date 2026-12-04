import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:velocity_mobile/screens/driver/widgets/dashboard/location_permission_dialog.dart';
import 'package:velocity_mobile/screens/driver/widgets/dashboard/location_service_dialog.dart';

void main() {
  group('Mandatory GPS dialogs (bat GPS hoac thoat app)', () {
    testWidgets('LocationServiceDialog has no Hủy button, blocks back-pop, and triggers onExitApp',
        (tester) async {
      bool exited = false;

      await tester.pumpWidget(
        MaterialApp(
          home: Builder(
            builder: (context) => Scaffold(
              body: ElevatedButton(
                onPressed: () {
                  LocationServiceDialog.show(
                    context,
                    onRetryInit: () {},
                    onExitApp: () => exited = true,
                  );
                },
                child: const Text('SHOW_GPS'),
              ),
            ),
          ),
        ),
      );

      await tester.tap(find.text('SHOW_GPS'));
      await tester.pumpAndSettle();

      expect(find.text('Bắt buộc bật định vị GPS'), findsOneWidget);
      expect(find.text('Bật GPS ngay'), findsOneWidget);
      expect(find.text('Thoát ứng dụng'), findsOneWidget);
      expect(find.text('Hủy'), findsNothing);

      final popScope = tester.widget<PopScope>(find.byType(PopScope));
      expect(popScope.canPop, isFalse);

      await tester.tap(find.text('Thoát ứng dụng'));
      await tester.pumpAndSettle();

      expect(exited, isTrue);
    });

    testWidgets('LocationPermissionDialog triggers onRetryInit or onExitApp and blocks back-pop',
        (tester) async {
      bool exited = false;
      bool retried = false;

      await tester.pumpWidget(
        MaterialApp(
          home: Builder(
            builder: (context) => Scaffold(
              body: Column(
                children: [
                  ElevatedButton(
                    onPressed: () {
                      LocationPermissionDialog.show(
                        context,
                        permanent: false,
                        onRetryInit: () => retried = true,
                        onExitApp: () => exited = true,
                      );
                    },
                    child: const Text('SHOW_TEMP'),
                  ),
                  ElevatedButton(
                    onPressed: () {
                      LocationPermissionDialog.show(
                        context,
                        permanent: true,
                        onRetryInit: () {},
                        onExitApp: () => exited = true,
                      );
                    },
                    child: const Text('SHOW_PERM'),
                  ),
                ],
              ),
            ),
          ),
        ),
      );

      await tester.tap(find.text('SHOW_TEMP'));
      await tester.pumpAndSettle();
      expect(find.text('Bắt buộc cấp quyền GPS'), findsOneWidget);
      expect(find.text('Hủy'), findsNothing);
      final popScope = tester.widget<PopScope>(find.byType(PopScope));
      expect(popScope.canPop, isFalse);

      await tester.tap(find.text('Cấp quyền ngay'));
      await tester.pumpAndSettle();
      expect(retried, isTrue);
      expect(exited, isFalse);

      await tester.tap(find.text('SHOW_PERM'));
      await tester.pumpAndSettle();
      expect(find.text('Mở Cài đặt'), findsOneWidget);
      await tester.tap(find.text('Thoát ứng dụng'));
      await tester.pumpAndSettle();
      expect(exited, isTrue);
    });
  });
}
