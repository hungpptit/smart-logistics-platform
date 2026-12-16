import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OrderStatus } from '@prisma/client';
import {
  resolveNearestPickupSlot,
  resolveOrderDeadline as backendResolveOrderDeadline,
  resolvePickupShiftInfo as backendResolvePickupShiftInfo,
} from '../../src/services/routing/vrp.service';
import {
  resolveOrderDeadline as aiResolveOrderDeadline,
  resolvePickupShiftInfo as aiResolvePickupShiftInfo,
} from '../../../ai-service/src/services/vrp.service';
import { filterPickupOrdersForShift } from '../../src/services/routing/routing.service';
import { resolveChatbotScheduledPickup } from '../../src/services/ai/tools/customer_action.tools';

test('resolvePickupShiftInfo maps VN 11:00 (04:00Z) to MORNING 10:30-12:00 and VN 17:00 (10:00Z) to AFTERNOON 16:00-18:00', () => {
  const morningUtc = '2026-12-06T04:00:00.000Z'; // 11:00 VN
  const afternoonUtc = '2026-12-06T10:00:00.000Z'; // 17:00 VN

  const bMorning = backendResolvePickupShiftInfo(morningUtc);
  const aMorning = aiResolvePickupShiftInfo(morningUtc);
  assert.ok(bMorning);
  assert.deepEqual(bMorning, aMorning);
  assert.equal(bMorning.shift, 'MORNING');
  assert.equal(bMorning.shiftKey, '2026-12-06_MORNING');
  assert.equal(bMorning.openAt.toISOString(), '2026-12-06T03:30:00.000Z'); // 10:30 VN
  assert.equal(bMorning.deadlineAt.toISOString(), '2026-12-06T05:00:00.000Z'); // 12:00 VN

  const bAfternoon = backendResolvePickupShiftInfo(afternoonUtc);
  const aAfternoon = aiResolvePickupShiftInfo(afternoonUtc);
  assert.ok(bAfternoon);
  assert.deepEqual(bAfternoon, aAfternoon);
  assert.equal(bAfternoon.shift, 'AFTERNOON');
  assert.equal(bAfternoon.shiftKey, '2026-12-06_AFTERNOON');
  assert.equal(bAfternoon.openAt.toISOString(), '2026-12-06T09:00:00.000Z'); // 16:00 VN
  assert.equal(bAfternoon.deadlineAt.toISOString(), '2026-12-06T11:00:00.000Z'); // 18:00 VN
});

test('resolveOrderDeadline uses pickup shift deadline only for pickup orders and preserves estimatedDeliveryDate for DELIVERY', () => {
  const estDelivery = '2026-12-08T10:00:00.000Z';
  const scheduledMorning = '2026-12-06T04:00:00.000Z'; // 11:00 VN -> deadline 12:00 VN (05:00Z)

  const pickupOrder = {
    status: OrderStatus.READY_FOR_PICKUP,
    scheduledPickupAt: scheduledMorning,
    estimatedDeliveryDate: estDelivery,
  };
  assert.equal(backendResolveOrderDeadline(pickupOrder)?.toISOString(), '2026-12-06T05:00:00.000Z');
  assert.equal(aiResolveOrderDeadline(pickupOrder)?.toISOString(), '2026-12-06T05:00:00.000Z');

  // DELIVERY (AT_HUB) must never be affected even if scheduledPickupAt exists
  const deliveryOrder = {
    status: OrderStatus.AT_HUB,
    scheduledPickupAt: scheduledMorning,
    estimatedDeliveryDate: estDelivery,
  };
  assert.equal(backendResolveOrderDeadline(deliveryOrder)?.toISOString(), estDelivery);
  assert.equal(aiResolveOrderDeadline(deliveryOrder)?.toISOString(), estDelivery);

  // PICKUP without scheduledPickupAt falls back to estimatedDeliveryDate
  const unscheduledPickup = {
    status: OrderStatus.READY_FOR_PICKUP,
    scheduledPickupAt: null,
    estimatedDeliveryDate: estDelivery,
  };
  assert.equal(backendResolveOrderDeadline(unscheduledPickup)?.toISOString(), estDelivery);
});

test('filterPickupOrdersForShift pulls READY_FOR_PICKUP early, enforces shift/date for CREATED, and excludes DROP_OFF', () => {
  const nowMorning = new Date('2026-12-07T02:30:00.000Z'); // 09:30 VN ngày 07/12 (< 12:00)
  const nowAfternoon = new Date('2026-12-07T07:55:00.000Z'); // 14:55 VN ngày 07/12 (>= 12:00)

  const orders = [
    { id: 'c-overdue', status: OrderStatus.CREATED, pickupType: 'PICKUP', scheduledPickupAt: '2026-12-06T10:00:00.000Z' },
    { id: 'c-unscheduled', status: OrderStatus.CREATED, pickupType: 'PICKUP', scheduledPickupAt: null },
    { id: 'c-today-am', status: OrderStatus.CREATED, pickupType: 'PICKUP', scheduledPickupAt: '2026-12-07T04:00:00.000Z' },
    { id: 'c-today-pm', status: OrderStatus.CREATED, pickupType: 'PICKUP', scheduledPickupAt: '2026-12-07T10:00:00.000Z' },
    { id: 'c-tomorrow-am', status: OrderStatus.CREATED, pickupType: 'PICKUP', scheduledPickupAt: '2026-12-08T04:00:00.000Z' },
    { id: 'r-tomorrow-am', status: OrderStatus.READY_FOR_PICKUP, pickupType: 'PICKUP', scheduledPickupAt: '2026-12-08T04:00:00.000Z' },
    { id: 'c-dropoff', status: OrderStatus.CREATED, pickupType: 'DROP_OFF', scheduledPickupAt: '2026-12-07T04:00:00.000Z' },
  ];

  // 1. Lúc 09:30 VN chọn Ca Sáng:
  //    - READY_FOR_PICKUP hẹn ngày mai (r-tomorrow-am) VẪN được gom sớm
  //    - CREATED đúng Ca Sáng / quá hạn / null được gom
  //    - CREATED hẹn Ca Chiều / Ngày mai và DROP_OFF bị loại
  const morningRes = filterPickupOrdersForShift(orders, 'MORNING', nowMorning);
  assert.equal(morningRes.shift, 'MORNING');
  assert.deepEqual(
    morningRes.matchedOrders.map((o) => o.id),
    ['c-overdue', 'c-unscheduled', 'c-today-am', 'r-tomorrow-am']
  );
  assert.equal(morningRes.missedMorningCount, 0);
  assert.equal(morningRes.deferredCount, 3); // c-today-pm, c-tomorrow-am, c-dropoff

  // 2. Lúc 09:30 VN chọn Ca Chiều: tách riêng, KHÔNG lấy c-today-am (CREATED ca sáng chưa miss)
  const earlyAfternoonRes = filterPickupOrdersForShift(orders, 'AFTERNOON', nowMorning);
  assert.equal(earlyAfternoonRes.shift, 'AFTERNOON');
  assert.deepEqual(
    earlyAfternoonRes.matchedOrders.map((o) => o.id),
    ['c-overdue', 'c-unscheduled', 'c-today-pm', 'r-tomorrow-am']
  );
  assert.equal(earlyAfternoonRes.missedMorningCount, 0);
  assert.equal(earlyAfternoonRes.deferredCount, 3);

  // 3. Lúc 14:55 VN (>= 12:00, < 18:00): khóa về AFTERNOON, gom bù c-today-am bị miss, vẫn chặn c-tomorrow-am & c-dropoff
  const lateAfternoonRes = filterPickupOrdersForShift(orders, 'MORNING', nowAfternoon);
  assert.equal(lateAfternoonRes.shift, 'AFTERNOON');
  assert.deepEqual(
    lateAfternoonRes.matchedOrders.map((o) => o.id),
    ['c-overdue', 'c-unscheduled', 'c-today-am', 'c-today-pm', 'r-tomorrow-am']
  );
  assert.equal(lateAfternoonRes.missedMorningCount, 1);
  assert.equal(lateAfternoonRes.deferredCount, 2); // c-tomorrow-am, c-dropoff

  // 4. Lúc 23:20 VN (>= 18:00): nhảy sang ngày hôm sau (08/12), mặc định MORNING,
  //    gom đơn miss các ca trước (c-overdue, c-today-am, c-today-pm) + đơn Ca Sáng ngày mai (c-tomorrow-am),
  //    vẫn chặn đơn Ca Chiều ngày mai (c-tomorrow-pm) & DROP_OFF
  const nowNight = new Date('2026-12-07T16:20:00.000Z'); // 23:20 VN ngày 07/12
  const ordersWithTomorrowPm = [
    ...orders,
    { id: 'c-tomorrow-pm', status: OrderStatus.CREATED, pickupType: 'PICKUP', scheduledPickupAt: '2026-12-08T10:00:00.000Z' },
  ];
  const nightRes = filterPickupOrdersForShift(ordersWithTomorrowPm, undefined, nowNight);
  assert.equal(nightRes.todayKey, '2026-12-08');
  assert.equal(nightRes.shift, 'MORNING');
  assert.deepEqual(
    nightRes.matchedOrders.map((o) => o.id),
    ['c-overdue', 'c-unscheduled', 'c-today-am', 'c-today-pm', 'c-tomorrow-am', 'r-tomorrow-am']
  );
  assert.equal(nightRes.deferredCount, 2); // c-dropoff, c-tomorrow-pm
});

test('resolveNearestPickupSlot returns current/next shift slot in UTC+7', () => {
  const morningNow = new Date('2026-12-07T02:30:00.000Z'); // 09:30 VN -> Ca Sáng hôm nay (11:00 VN = 04:00Z)
  const s1 = resolveNearestPickupSlot(morningNow);
  assert.equal(s1.shift, 'MORNING');
  assert.equal(s1.scheduledPickupAt.toISOString(), '2026-12-07T04:00:00.000Z');

  const afternoonNow = new Date('2026-12-07T07:30:00.000Z'); // 14:30 VN -> Ca Chiều hôm nay (17:00 VN = 10:00Z)
  const s2 = resolveNearestPickupSlot(afternoonNow);
  assert.equal(s2.shift, 'AFTERNOON');
  assert.equal(s2.scheduledPickupAt.toISOString(), '2026-12-07T10:00:00.000Z');

  const eveningNow = new Date('2026-12-07T11:30:00.000Z'); // 18:30 VN -> Ca Sáng ngày mai (11:00 VN 08/12 = 04:00Z)
  const s3 = resolveNearestPickupSlot(eveningNow);
  assert.equal(s3.shift, 'MORNING');
  assert.equal(s3.scheduledPickupAt.toISOString(), '2026-12-08T04:00:00.000Z');
});

test('resolveChatbotScheduledPickup computes UTC+7 shift schedule for TODAY/TOMORROW and returns null for DROP_OFF', () => {
  // 2026-12-06 09:30 VN (02:30Z)
  const morningNow = new Date('2026-12-06T02:30:00.000Z');
  const todayMorning = resolveChatbotScheduledPickup('TODAY', 'MORNING', 'PICKUP', morningNow);
  assert.equal(todayMorning.pickupDateOption, 'TODAY');
  assert.equal(todayMorning.pickupShiftOption, 'MORNING');
  assert.equal(todayMorning.scheduledPickupAt, '2026-12-06T04:00:00.000Z'); // 11:00 VN

  const tomorrowAfternoon = resolveChatbotScheduledPickup('TOMORROW', 'AFTERNOON', 'PICKUP', morningNow);
  assert.equal(tomorrowAfternoon.pickupDateOption, 'TOMORROW');
  assert.equal(tomorrowAfternoon.pickupShiftOption, 'AFTERNOON');
  assert.equal(tomorrowAfternoon.scheduledPickupAt, '2026-12-07T10:00:00.000Z'); // 17:00 VN ngày mai

  // 2026-12-06 18:00 VN (11:00Z): qua 17h tự đẩy sang ngày mai
  const eveningNow = new Date('2026-12-06T11:00:00.000Z');
  const rolledToTomorrow = resolveChatbotScheduledPickup('TODAY', 'AFTERNOON', 'PICKUP', eveningNow);
  assert.equal(rolledToTomorrow.pickupDateOption, 'TOMORROW');
  assert.equal(rolledToTomorrow.scheduledPickupAt, '2026-12-07T10:00:00.000Z');

  // DROP_OFF không cần lịch lấy hàng
  const dropOff = resolveChatbotScheduledPickup('TOMORROW', 'MORNING', 'DROP_OFF', morningNow);
  assert.equal(dropOff.scheduledPickupAt, null);
  assert.equal(dropOff.scheduledPickupLabel, null);
});
