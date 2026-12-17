import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  DriverEmploymentStatus,
  DriverType,
  FeePayer,
  OrderStatus,
  PaymentMethod,
  PickupType,
  ShippingPaymentTiming,
  ShipmentStatus,
  UserStatus,
  VehicleOperatingStatus,
} from '@prisma/client';
import { prisma } from '../../src/config/prisma';
import { OrderService } from '../../src/services/order.service';
import { ShipmentService } from '../../src/services/shipment.service';
import { standardReturnService } from '../../src/services/returns/standard-return.service';
import { resolveAddressDetails } from '../../src/utils/address-resolver';
import {
  resolveOrderFacilityPipeline,
  resolveOrderNextFacilityId,
} from '../../src/services/routing/facility_pipeline.helper';

const orderService = new OrderService();
const shipmentService = new ShipmentService();

interface ScenarioRow {
  scenario: 'KB1' | 'KB2' | 'KB3' | 'KB4';
  idx: number;
  senderCode: 'K1' | 'K2' | 'K3' | 'K4' | 'K5' | 'K6';
  deliveryStreet: string;
  deliveryWard: string;
  deliveryProvince: string;
}

const SENDERS: Record<'K1' | 'K2' | 'K3' | 'K4' | 'K5' | 'K6', { street: string; ward: string; province: string }> = {
  K1: { street: '34 Đỗ Xuân Hợp', ward: 'Phường Tăng Nhơn Phú', province: 'TP. Hồ Chí Minh' },
  K2: { street: '128 Lê Văn Việt', ward: 'Phường Tăng Nhơn Phú', province: 'TP. Hồ Chí Minh' },
  K3: { street: '19/4 Man Thiện', ward: 'Phường Tăng Nhơn Phú', province: 'TP. Hồ Chí Minh' },
  K4: { street: '56 Hoàng Hữu Nam', ward: 'Phường Tăng Nhơn Phú', province: 'TP. Hồ Chí Minh' },
  K5: { street: '7 Đường số 3', ward: 'Phường Tăng Nhơn Phú', province: 'TP. Hồ Chí Minh' },
  K6: { street: '245 Đình Phong Phú', ward: 'Phường Tăng Nhơn Phú', province: 'TP. Hồ Chí Minh' },
};

const SCENARIO_ROWS: ScenarioRow[] = [
  // Kịch bản 1: Cùng phường (20 đơn)
  { scenario: 'KB1', idx: 1, senderCode: 'K1', deliveryStreet: '12 Lê Văn Việt', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 2, senderCode: 'K2', deliveryStreet: '76 Man Thiện', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 3, senderCode: 'K3', deliveryStreet: 'Hẻm 214 Lê Văn Việt', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 4, senderCode: 'K4', deliveryStreet: '33 Lã Xuân Oai', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 5, senderCode: 'K5', deliveryStreet: '58 Dương Đình Hội', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 6, senderCode: 'K6', deliveryStreet: '140 Đình Phong Phú', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 7, senderCode: 'K1', deliveryStreet: '9 Nguyễn Duy Trinh', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 8, senderCode: 'K2', deliveryStreet: '25/7 Man Thiện', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 9, senderCode: 'K3', deliveryStreet: '360 Lê Văn Việt', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 10, senderCode: 'K4', deliveryStreet: 'Hẻm 71 Lã Xuân Oai', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 11, senderCode: 'K5', deliveryStreet: '18 Đường số 6', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 12, senderCode: 'K6', deliveryStreet: '47 Đỗ Xuân Hợp', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 13, senderCode: 'K1', deliveryStreet: '5 Hoàng Hữu Nam', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 14, senderCode: 'K2', deliveryStreet: '82 Đình Phong Phú', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 15, senderCode: 'K3', deliveryStreet: '16 Đường số 10', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 16, senderCode: 'K4', deliveryStreet: '291 Lê Văn Việt', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 17, senderCode: 'K5', deliveryStreet: '40/2 Dương Đình Hội', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 18, senderCode: 'K6', deliveryStreet: '124 Man Thiện', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 19, senderCode: 'K1', deliveryStreet: 'Hẻm 35 Đình Phong Phú', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 20, senderCode: 'K2', deliveryStreet: '67 Nguyễn Duy Trinh', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },

  // Kịch bản 2: Khác phường/xã, cùng TP. Hồ Chí Minh (20 đơn)
  { scenario: 'KB2', idx: 1, senderCode: 'K3', deliveryStreet: '52 Nguyễn Duy Trinh', deliveryWard: 'Phường Bình Trưng', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 2, senderCode: 'K4', deliveryStreet: '18 Song Hành', deliveryWard: 'Phường Cát Lái', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 3, senderCode: 'K5', deliveryStreet: '77 Lê Văn Việt', deliveryWard: 'Phường Long Bình', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 4, senderCode: 'K6', deliveryStreet: '230 Kha Vạn Cân', deliveryWard: 'Phường Hiệp Bình', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 5, senderCode: 'K1', deliveryStreet: '14 Phạm Văn Đồng', deliveryWard: 'Phường Hiệp Bình', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 6, senderCode: 'K2', deliveryStreet: '95 Nguyễn Văn Linh', deliveryWard: 'Phường Tân Mỹ', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 7, senderCode: 'K3', deliveryStreet: '41 Lê Văn Khương', deliveryWard: 'Phường Thới An', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 8, senderCode: 'K4', deliveryStreet: '6 Điện Biên Phủ', deliveryWard: 'Phường Bàn Cờ', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 9, senderCode: 'K5', deliveryStreet: '120 Lý Thường Kiệt', deliveryWard: 'Phường Diên Hồng', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 10, senderCode: 'K6', deliveryStreet: '33 Cộng Hòa', deliveryWard: 'Phường Tân Bình', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 11, senderCode: 'K1', deliveryStreet: '215 Nguyễn Kiệm', deliveryWard: 'Phường Đức Nhuận', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 12, senderCode: 'K2', deliveryStreet: '88 Xô Viết Nghệ Tĩnh', deliveryWard: 'Phường Bình Thạnh', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 13, senderCode: 'K3', deliveryStreet: '10 Đại lộ Bình Dương', deliveryWard: 'Phường Thủ Dầu Một', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 14, senderCode: 'K4', deliveryStreet: '57 Nguyễn An Ninh', deliveryWard: 'Phường Dĩ An', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 15, senderCode: 'K5', deliveryStreet: '29 Quốc lộ 13', deliveryWard: 'Phường Thuận An', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 16, senderCode: 'K6', deliveryStreet: '64 Hùng Vương', deliveryWard: 'Phường Tân Uyên', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 17, senderCode: 'K1', deliveryStreet: '13 Lê Lợi', deliveryWard: 'Phường Vũng Tàu', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 18, senderCode: 'K2', deliveryStreet: '46 Nguyễn Hữu Cảnh', deliveryWard: 'Phường Bà Rịa', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 19, senderCode: 'K3', deliveryStreet: 'Ấp 3', deliveryWard: 'Xã Củ Chi', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 20, senderCode: 'K4', deliveryStreet: '22 Lê Văn Lương', deliveryWard: 'Xã Nhà Bè', deliveryProvince: 'TP. Hồ Chí Minh' },

  // Kịch bản 3: Cùng miền, khác tỉnh, hub Miền Nam (20 đơn)
  { scenario: 'KB3', idx: 1, senderCode: 'K5', deliveryStreet: '88 Trưng Nữ Vương', deliveryWard: 'Phường Tân Ninh', deliveryProvince: 'Tây Ninh' },
  { scenario: 'KB3', idx: 2, senderCode: 'K6', deliveryStreet: '31 Quốc lộ 22B', deliveryWard: 'Phường Trảng Bàng', deliveryProvince: 'Tây Ninh' },
  { scenario: 'KB3', idx: 3, senderCode: 'K1', deliveryStreet: '15 Nguyễn Huệ', deliveryWard: 'Phường Long An', deliveryProvince: 'Tây Ninh' },
  { scenario: 'KB3', idx: 4, senderCode: 'K2', deliveryStreet: '120 Phạm Văn Thuận', deliveryWard: 'Phường Trấn Biên', deliveryProvince: 'Đồng Nai' },
  { scenario: 'KB3', idx: 5, senderCode: 'K3', deliveryStreet: '74 Quốc lộ 1K', deliveryWard: 'Phường Long Bình', deliveryProvince: 'Đồng Nai' },
  { scenario: 'KB3', idx: 6, senderCode: 'K4', deliveryStreet: '9 Hùng Vương', deliveryWard: 'Phường Long Khánh', deliveryProvince: 'Đồng Nai' },
  { scenario: 'KB3', idx: 7, senderCode: 'K5', deliveryStreet: '36 Nguyễn Văn Cừ', deliveryWard: 'Phường Ninh Kiều', deliveryProvince: 'Cần Thơ' },
  { scenario: 'KB3', idx: 8, senderCode: 'K6', deliveryStreet: '205 Võ Văn Kiệt', deliveryWard: 'Phường Cái Răng', deliveryProvince: 'Cần Thơ' },
  { scenario: 'KB3', idx: 9, senderCode: 'K1', deliveryStreet: '18 Phạm Hùng', deliveryWard: 'Phường Sóc Trăng', deliveryProvince: 'Cần Thơ' },
  { scenario: 'KB3', idx: 10, senderCode: 'K2', deliveryStreet: '52 Hòa Bình', deliveryWard: 'Phường Vị Thanh', deliveryProvince: 'Cần Thơ' },
  { scenario: 'KB3', idx: 11, senderCode: 'K3', deliveryStreet: '47 Phạm Thái Bường', deliveryWard: 'Phường Long Châu', deliveryProvince: 'Vĩnh Long' },
  { scenario: 'KB3', idx: 12, senderCode: 'K4', deliveryStreet: '83 Đại lộ Đồng Khởi', deliveryWard: 'Phường Bến Tre', deliveryProvince: 'Vĩnh Long' },
  { scenario: 'KB3', idx: 13, senderCode: 'K5', deliveryStreet: '26 Điện Biên Phủ', deliveryWard: 'Phường Trà Vinh', deliveryProvince: 'Vĩnh Long' },
  { scenario: 'KB3', idx: 14, senderCode: 'K6', deliveryStreet: '61 Nguyễn Huệ', deliveryWard: 'Phường Cao Lãnh', deliveryProvince: 'Đồng Tháp' },
  { scenario: 'KB3', idx: 15, senderCode: 'K1', deliveryStreet: '14 Ấp Bắc', deliveryWard: 'Phường Mỹ Tho', deliveryProvince: 'Đồng Tháp' },
  { scenario: 'KB3', idx: 16, senderCode: 'K2', deliveryStreet: '39 Nguyễn Sinh Sắc', deliveryWard: 'Phường Sa Đéc', deliveryProvince: 'Đồng Tháp' },
  { scenario: 'KB3', idx: 17, senderCode: 'K3', deliveryStreet: '72 Hùng Vương', deliveryWard: 'Phường An Xuyên', deliveryProvince: 'Cà Mau' },
  { scenario: 'KB3', idx: 18, senderCode: 'K4', deliveryStreet: '28 Trần Phú', deliveryWard: 'Phường Bạc Liêu', deliveryProvince: 'Cà Mau' },
  { scenario: 'KB3', idx: 19, senderCode: 'K5', deliveryStreet: '95 Hà Hoàng Hổ', deliveryWard: 'Phường Long Xuyên', deliveryProvince: 'An Giang' },
  { scenario: 'KB3', idx: 20, senderCode: 'K6', deliveryStreet: '11 Dương Đông', deliveryWard: 'Đặc khu Phú Quốc', deliveryProvince: 'An Giang' },

  // Kịch bản 4: Khác miền, đi thẳng Nam -> Bắc (20 đơn)
  { scenario: 'KB4', idx: 1, senderCode: 'K1', deliveryStreet: '25 Trần Duy Hưng', deliveryWard: 'Phường Yên Hòa', deliveryProvince: 'Hà Nội' },
  { scenario: 'KB4', idx: 2, senderCode: 'K2', deliveryStreet: '78 Hào Nam', deliveryWard: 'Phường Ô Chợ Dừa', deliveryProvince: 'Hà Nội' },
  { scenario: 'KB4', idx: 3, senderCode: 'K3', deliveryStreet: 'Ngõ 36 Nguyễn Chí Thanh', deliveryWard: 'Phường Láng', deliveryProvince: 'Hà Nội' },
  { scenario: 'KB4', idx: 4, senderCode: 'K4', deliveryStreet: '102 Quang Trung', deliveryWard: 'Phường Hà Đông', deliveryProvince: 'Hà Nội' },
  { scenario: 'KB4', idx: 5, senderCode: 'K5', deliveryStreet: '55 Lê Hồng Phong', deliveryWard: 'Phường Gia Viên', deliveryProvince: 'Hải Phòng' },
  { scenario: 'KB4', idx: 6, senderCode: 'K6', deliveryStreet: '17 Nguyễn Lương Bằng', deliveryWard: 'Phường Thành Đông', deliveryProvince: 'Hải Phòng' },
  { scenario: 'KB4', idx: 7, senderCode: 'K1', deliveryStreet: '43 Lê Thánh Tông', deliveryWard: 'Phường Hồng Gai', deliveryProvince: 'Quảng Ninh' },
  { scenario: 'KB4', idx: 8, senderCode: 'K2', deliveryStreet: '91 Lý Thái Tổ', deliveryWard: 'Phường Kinh Bắc', deliveryProvince: 'Bắc Ninh' },
  { scenario: 'KB4', idx: 9, senderCode: 'K3', deliveryStreet: '8 Lê Lợi', deliveryWard: 'Phường Bắc Giang', deliveryProvince: 'Bắc Ninh' },
  { scenario: 'KB4', idx: 10, senderCode: 'K4', deliveryStreet: '66 Nguyễn Văn Linh', deliveryWard: 'Phường Phố Hiến', deliveryProvince: 'Hưng Yên' },
  { scenario: 'KB4', idx: 11, senderCode: 'K5', deliveryStreet: '34 Trần Hưng Đạo', deliveryWard: 'Phường Nam Định', deliveryProvince: 'Ninh Bình' },
  { scenario: 'KB4', idx: 12, senderCode: 'K6', deliveryStreet: '20 Quang Trung', deliveryWard: 'Phường Nông Tiến', deliveryProvince: 'Tuyên Quang' },
  { scenario: 'KB4', idx: 13, senderCode: 'K1', deliveryStreet: '59 Hoàng Liên', deliveryWard: 'Phường Lào Cai', deliveryProvince: 'Lào Cai' },
  { scenario: 'KB4', idx: 14, senderCode: 'K2', deliveryStreet: '14 Lương Ngọc Quyến', deliveryWard: 'Phường Phan Đình Phùng', deliveryProvince: 'Thái Nguyên' },
  { scenario: 'KB4', idx: 15, senderCode: 'K3', deliveryStreet: '27 Nguyễn Tất Thành', deliveryWard: 'Phường Việt Trì', deliveryProvince: 'Phú Thọ' },
  { scenario: 'KB4', idx: 16, senderCode: 'K4', deliveryStreet: '6 Kim Đồng', deliveryWard: 'Phường Thục Phán', deliveryProvince: 'Cao Bằng' },
  { scenario: 'KB4', idx: 17, senderCode: 'K5', deliveryStreet: '48 Bà Triệu', deliveryWard: 'Phường Kỳ Lừa', deliveryProvince: 'Lạng Sơn' },
  { scenario: 'KB4', idx: 18, senderCode: 'K6', deliveryStreet: '12 Trần Phú', deliveryWard: 'Phường Tân Phong', deliveryProvince: 'Lai Châu' },
  { scenario: 'KB4', idx: 19, senderCode: 'K1', deliveryStreet: '30 Võ Nguyên Giáp', deliveryWard: 'Phường Điện Biên Phủ', deliveryProvince: 'Điện Biên' },
  { scenario: 'KB4', idx: 20, senderCode: 'K2', deliveryStreet: '73 Tô Hiệu', deliveryWard: 'Phường Tô Hiệu', deliveryProvince: 'Sơn La' },
];

function stripAccents(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

function normalizeProvinceForCompare(raw: string): string {
  return stripAccents(raw)
    .replace(/^(tinh|thanh pho|tp\.?)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeWardForCompare(raw: string): string {
  return stripAccents(raw)
    .replace(/^(phuong|xa|thi tran|dac khu|p\.|x\.)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

interface TrackedOrder {
  tag: string;
  row: ScenarioRow;
  orderId: string;
  orderCode: string;
  originFacId: string;
  originFacCode: string;
  destFacId: string;
  destFacCode: string;
  expectedForwardCodes: string[];
  expectedReturnCodes: string[];
  shippingFee: number;
}

describe('E2E 80-Order Direct South->North Suite (Run 1: 100% Delivered, Run 2: 100% Returned)', () => {
  const uniqueSuffix = Date.now().toString().slice(-6);
  const logDir = path.resolve(__dirname, '../logs');
  const successLogPath = path.join(logDir, '80-orders-success-audit.log');
  const returnLogPath = path.join(logDir, '80-orders-return-audit.log');

  let customer!: { id: string; userId: string };
  let shipperRole!: { id: string };
  let truckType!: { id: string };

  const createdOrderIds: string[] = [];
  const createdAddressIds: string[] = [];
  const touchedToteIds = new Set<string>();
  const createdShipmentIds = new Set<string>();
  const createdRouteIds = new Set<string>();
  const createdFleetRows: Array<{ driverUserId: string; driverStaffId: string; vehicleId: string }> = [];
  const fleetByFacilityId = new Map<string, { driverUserId: string; driverStaffId: string; vehicleId: string }>();
  const staffByFacilityId = new Map<string, string>();
  const facilityById = new Map<string, { id: string; facilityCode: string; facilityName: string }>();

  let origGeocodeFn: any = null;

  before(async () => {
    customer = await prisma.customer.findFirstOrThrow({
      where: { user: { status: UserStatus.ACTIVE } },
      select: { id: true, userId: true },
    });

    shipperRole = await prisma.role.findFirstOrThrow({
      where: { roleCode: 'SHIPPER' },
      select: { id: true },
    });

    truckType = await prisma.vehicleType.findFirstOrThrow({
      where: { typeCode: { in: ['TRUCK', 'VAN', 'TRUCK_MEDIUM', 'CONTAINER'] } },
      select: { id: true },
    });

    const geo = (orderService as any).geocodingService;
    origGeocodeFn = geo.geocode.bind(geo);
    geo.geocode = async (addr: string) => {
      const n = stripAccents(addr);
      if (n.includes('tang nhon phu') || n.includes('dinh phong phu') || n.includes('le van viet') || n.includes('man thien') || n.includes('do xuan hop') || n.includes('hoang huu nam') || n.includes('duong so 3')) {
        return { latitude: 10.848, longitude: 106.787, formattedAddress: addr };
      }
      return { latitude: 16.0, longitude: 106.5, formattedAddress: addr };
    };
  });

  after(async () => {
    try {
      if (origGeocodeFn) {
        (orderService as any).geocodingService.geocode = origGeocodeFn;
      }

      const orderIds = [...createdOrderIds];
      const shipIds = Array.from(createdShipmentIds);
      const routeIds = Array.from(createdRouteIds);
      const toteIds = Array.from(touchedToteIds);

      if (orderIds.length > 0) {
        await prisma.orderPaymentAudit.deleteMany({ where: { orderPayment: { orderId: { in: orderIds } } } });
        await prisma.orderPayment.deleteMany({ where: { orderId: { in: orderIds } } });
        await prisma.warehouseScan.deleteMany({ where: { package: { orderId: { in: orderIds } } } });
        await prisma.shipmentPackage.deleteMany({ where: { package: { orderId: { in: orderIds } } } });
        await prisma.packingException.deleteMany({ where: { orderId: { in: orderIds } } });
        await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: orderIds } } });
        await prisma.package.deleteMany({ where: { orderId: { in: orderIds } } });
        await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
      }

      if (shipIds.length > 0) {
        await prisma.warehouseScan.deleteMany({ where: { shipmentId: { in: shipIds } } });
        await prisma.trackingEvent.deleteMany({ where: { shipmentId: { in: shipIds } } });
        await prisma.shipmentTransfer.deleteMany({ where: { shipmentId: { in: shipIds } } });
        await prisma.shipmentPackage.deleteMany({ where: { shipmentId: { in: shipIds } } });
        await prisma.shipment.deleteMany({ where: { id: { in: shipIds } } });
      }

      if (routeIds.length > 0) {
        await prisma.routeAdjustmentLog.deleteMany({ where: { routeId: { in: routeIds } } });
        await prisma.routeStop.deleteMany({ where: { routeId: { in: routeIds } } });
        await prisma.route.deleteMany({ where: { id: { in: routeIds } } });
      }

      if (toteIds.length > 0) {
        await prisma.warehouseScan.deleteMany({ where: { toteBagId: { in: toteIds } } });
        await prisma.toteBag.deleteMany({ where: { id: { in: toteIds } } });
      }

      for (const f of createdFleetRows) {
        await prisma.driverVehicleAssignment.deleteMany({ where: { driverId: f.driverStaffId } });
        await prisma.staffDriverType.deleteMany({ where: { staffId: f.driverStaffId } });
        await prisma.vehicle.deleteMany({ where: { id: f.vehicleId } });
        await prisma.staff.deleteMany({ where: { id: f.driverStaffId } });
        await prisma.user.deleteMany({ where: { id: f.driverUserId } });
      }

      if (createdAddressIds.length > 0) {
        await prisma.address.deleteMany({ where: { id: { in: createdAddressIds } } });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  async function findGroundTruth(wardNameInput: string, provinceNameInput: string) {
    const allProvinces = await prisma.province.findMany({ select: { code: true, name: true } });
    const targetProvNorm = normalizeProvinceForCompare(provinceNameInput);
    const prov = allProvinces.find((p) => normalizeProvinceForCompare(p.name) === targetProvNorm);
    if (!prov) return { prov: null, ward: null, ws: null };

    const wards = await prisma.ward.findMany({
      where: { provinceCode: prov.code },
      select: { code: true, name: true, fullName: true },
    });
    const normFullInput = stripAccents(wardNameInput);
    const normShortInput = normalizeWardForCompare(wardNameInput);
    const ward =
      wards.find((w) => stripAccents(w.name) === normFullInput || stripAccents(w.fullName || '') === normFullInput) ||
      wards.find((w) => normalizeWardForCompare(w.name) === normShortInput);

    const ws = ward
      ? await prisma.facility.findFirst({
          where: {
            address: { wardCode: ward.code },
            provinceCode: prov.code,
            facilityType: { typeCode: 'WARD_STATION' },
            operatingStatus: 'ACTIVE',
          },
          include: { address: true },
        })
      : null;

    return { prov, ward, ws };
  }

  async function getFacilityMeta(facilityId: string) {
    if (!facilityById.has(facilityId)) {
      const f = await prisma.facility.findUniqueOrThrow({
        where: { id: facilityId },
        select: { id: true, facilityCode: true, facilityName: true },
      });
      facilityById.set(facilityId, f);
    }
    return facilityById.get(facilityId)!;
  }

  async function getFacilityStaffUserId(facilityId: string): Promise<string> {
    if (staffByFacilityId.has(facilityId)) return staffByFacilityId.get(facilityId)!;
    const s = await prisma.staff.findFirst({
      where: { assignedFacilityId: facilityId, user: { status: UserStatus.ACTIVE } },
      select: { userId: true },
    });
    if (s?.userId) {
      staffByFacilityId.set(facilityId, s.userId);
      return s.userId;
    }
    const f = await prisma.facility.findUnique({ where: { id: facilityId }, select: { managerUserId: true } });
    if (f?.managerUserId) {
      staffByFacilityId.set(facilityId, f.managerUserId);
      return f.managerUserId;
    }
    const fallback = await prisma.staff.findFirstOrThrow({
      where: { user: { status: UserStatus.ACTIVE } },
      select: { userId: true },
    });
    staffByFacilityId.set(facilityId, fallback.userId);
    return fallback.userId;
  }

  async function createFleetTruck(facilityId: string, maxWeightKg: number) {
    const driverUserId = crypto.randomUUID();
    const driverStaffId = crypto.randomUUID();
    const vehicleId = crypto.randomUUID();
    const tag = crypto.randomBytes(3).toString('hex');
    await prisma.user.create({
      data: {
        id: driverUserId,
        username: `e2e_80_${uniqueSuffix}_${tag}`,
        passwordHash: 'noop',
        status: UserStatus.ACTIVE,
        roleId: shipperRole.id,
      },
    });
    await prisma.staff.create({
      data: {
        id: driverStaffId,
        userId: driverUserId,
        employeeCode: `DRV80-${tag}`,
        fullName: `Driver 80-${tag}`,
        phone: `09${Math.floor(10000000 + Math.random() * 89999999)}`,
        email: `e2e_80_${tag}@test.local`,
        citizenId: `079${Math.floor(100000000 + Math.random() * 899999999)}`,
        position: 'Tài xế Test 80 Đơn',
        assignedFacilityId: facilityId,
        driverLicenseNumber: `GPLX80-${tag}`,
        driverLicenseClass: 'FC',
        employmentStatus: DriverEmploymentStatus.ACTIVE,
        hireDate: new Date(),
      },
    });
    await prisma.staffDriverType.create({
      data: { staffId: driverStaffId, driverType: DriverType.LINEHAUL_TRANSFER },
    });
    await prisma.vehicle.create({
      data: {
        id: vehicleId,
        vehicleCode: `VEH80-${tag}`,
        plateNumber: `51H-${tag.toUpperCase()}`,
        vehicleTypeId: truckType.id,
        assignedFacilityId: facilityId,
        maxWeight: maxWeightKg,
        maxVolume: 50,
        isRefrigerated: false,
        operatingStatus: VehicleOperatingStatus.ACTIVE,
      },
    });
    await prisma.driverVehicleAssignment.create({
      data: {
        driverId: driverStaffId,
        vehicleId,
        assignedFrom: new Date(),
        isActive: true,
      },
    });
    const entry = { driverUserId, driverStaffId, vehicleId };
    createdFleetRows.push(entry);
    return entry;
  }

  async function getOrCreateTruck(facilityId: string) {
    if (!fleetByFacilityId.has(facilityId)) {
      fleetByFacilityId.set(facilityId, await createFleetTruck(facilityId, 5000));
    }
    return fleetByFacilityId.get(facilityId)!;
  }

  async function create80Orders(runLabel: string, log: (m: string) => void, errors: string[]): Promise<{
    trackedOrders: TrackedOrder[];
    distinctFacilities: Set<string>;
    distinctProvinces: Set<string>;
  }> {
    const trackedOrders: TrackedOrder[] = [];
    const distinctFacilities = new Set<string>();
    const distinctProvinces = new Set<string>();

    log(`\n--- [${runLabel}] PHASE 1: CREATE ALL 80 ORDERS VIA OrderService.createOrder (NO wardCode) ---`);
    for (const row of SCENARIO_ROWS) {
      const sender = SENDERS[row.senderCode];
      const tag = `${row.scenario}#${row.idx}`;
      const truth = await findGroundTruth(row.deliveryWard, row.deliveryProvince);

      if (!truth.prov || !truth.ward || !truth.ws) {
        errors.push(`[ERR_DB_SEED] ${tag} (${row.deliveryWard}, ${row.deliveryProvince}) missing in DB (prov=${truth.prov?.code}, ward=${truth.ward?.code}, ws=${truth.ws?.facilityCode})`);
        log(`[ERR_DB_SEED] ${tag} Missing ward/station: ${row.deliveryWard}, ${row.deliveryProvince}`);
        continue;
      }

      const resolvedText = await resolveAddressDetails({
        addressLine1: row.deliveryStreet,
        ward: row.deliveryWard,
        province: row.deliveryProvince,
      });

      if (resolvedText.wardCode !== truth.ward.code) {
        errors.push(`[ERR_RESOLVE] ${tag} expected ward ${truth.ward.code} (${truth.ward.name}), got ${resolvedText.wardCode} (${resolvedText.ward})`);
      }

      const order = await orderService.createOrder(customer.userId, ['CUSTOMER'], {
        serviceCode: 'STANDARD',
        pickupType: PickupType.PICKUP,
        pickupAddress: {
          addressLine1: sender.street,
          ward: sender.ward,
          province: sender.province,
          latitude: 10.848,
          longitude: 106.787,
        },
        deliveryAddress: {
          addressLine1: row.deliveryStreet,
          ward: row.deliveryWard,
          province: row.deliveryProvince,
          latitude: truth.ws.address?.latitude ?? 16.0,
          longitude: truth.ws.address?.longitude ?? 106.5,
        },
        senderContact: { fullName: `Người gửi ${row.senderCode}`, phone: '0901000001' },
        receiverContact: { fullName: `Người nhận ${tag}`, phone: '0902000002' },
        feePayer: FeePayer.SENDER,
        shippingPaymentTiming: ShippingPaymentTiming.ON_PICKUP,
        paymentMethod: PaymentMethod.CASH,
        codAmount: 300000,
        packages: [
          {
            weight: 1.5,
            length: 25,
            width: 20,
            height: 15,
            storageType: 'NORMAL',
            description: `Kiện test ${runLabel} ${tag}`,
          },
        ],
      } as any);

      createdOrderIds.push(order.id);
      if (order.pickupAddressId) createdAddressIds.push(order.pickupAddressId);
      if (order.deliveryAddressId) createdAddressIds.push(order.deliveryAddressId);

      if (order.destinationFacilityId !== truth.ws.id) {
        const msg = `[ERR_DEST_FAC] ${tag} (${order.orderCode}) expected ${truth.ws.facilityCode}, got ${order.destinationFacilityId}`;
        errors.push(msg);
        log(msg);
      }

      const fullOrder = await prisma.order.findUniqueOrThrow({
        where: { id: order.id },
        include: {
          service: { select: { serviceCode: true } },
          destinationFacility: { include: { address: true, facilityType: true, parentFacility: { include: { facilityType: true, parentFacility: true } } } },
          originFacility: { include: { address: true, facilityType: true, parentFacility: { include: { facilityType: true, parentFacility: true } } } },
          pickupAddress: { include: { wardRelation: { include: { province: { include: { administrativeRegion: true } } } } } },
          deliveryAddress: { include: { wardRelation: { include: { province: { include: { administrativeRegion: true } } } } } },
        },
      });

      const pipe = await resolveOrderFacilityPipeline(fullOrder);
      const fwdCodes = pipe.validPipeline.map((f: any) => f.facilityCode);
      const revCodes = [...fwdCodes].reverse();
      for (const f of pipe.validPipeline) distinctFacilities.add(f.facilityCode);
      distinctProvinces.add(truth.prov.code);

      const origMeta = await getFacilityMeta(order.originFacilityId!);
      const destMeta = await getFacilityMeta(order.destinationFacilityId!);
      const fullPayment = await prisma.orderPayment.findUnique({ where: { orderId: order.id } });

      trackedOrders.push({
        tag,
        row,
        orderId: order.id,
        orderCode: order.orderCode,
        originFacId: origMeta.id,
        originFacCode: origMeta.facilityCode,
        destFacId: destMeta.id,
        destFacCode: destMeta.facilityCode,
        expectedForwardCodes: fwdCodes,
        expectedReturnCodes: revCodes,
        shippingFee: Number(fullPayment?.finalShippingFee ?? order.estimatedShippingFee ?? 0),
      });
    }

    log(`[${runLabel} PHASE 1 SUMMARY] Created=${trackedOrders.length}/80 | Provinces=${distinctProvinces.size} | Pre-check Errors=${errors.length}`);
    assert.equal(trackedOrders.length, 80, `[${runLabel}] Expected all 80 orders to be created; errors: ${errors.join('; ')}`);

    await prisma.order.updateMany({
      where: { id: { in: trackedOrders.map((o) => o.orderId) } },
      data: { status: OrderStatus.PICKED_UP },
    });

    return { trackedOrders, distinctFacilities, distinctProvinces };
  }

  async function runHopByHopNetwork(
    orders: TrackedOrder[],
    phase: 'FORWARD' | 'RETURN',
    errors: string[],
    log: (m: string) => void
  ) {
    const remaining = new Map(orders.map((o) => [o.orderId, o]));
    let round = 0;

    while (remaining.size > 0 && round < 12) {
      round++;
      const legBatches = new Map<
        string,
        { fromFacId: string; toFacId: string; toteCodes: Set<string>; orderIds: string[] }
      >();

      for (const [orderId, item] of Array.from(remaining.entries())) {
        const dbOrd = await prisma.order.findUniqueOrThrow({
          where: { id: orderId },
          include: {
            service: { select: { serviceCode: true } },
            package: true,
          },
        });
        const curFacId = dbOrd.package?.currentFacilityId || item.originFacId;
        const staffId = await getFacilityStaffUserId(curFacId);

        const nextRes = await resolveOrderNextFacilityId(dbOrd, curFacId);
        if (nextRes.isLocalDelivery || !nextRes.nextFacilityId) {
          const targetFacId = phase === 'FORWARD' ? item.destFacId : item.originFacId;
          if (curFacId !== targetFacId) {
            const curMeta = await getFacilityMeta(curFacId);
            const tgtMeta = await getFacilityMeta(targetFacId);
            errors.push(`[${phase}_EARLY_STOP] ${item.tag} (${item.orderCode}) stopped at ${curMeta.facilityCode} instead of ${tgtMeta.facilityCode}`);
          } else {
            const finalScan = await orderService.assignPackageToZone(
              item.orderCode,
              undefined,
              staffId,
              undefined,
              undefined,
              curFacId
            );
            if (finalScan.toteId) touchedToteIds.add(finalScan.toteId);
            const expectedFinalZone = phase === 'FORWARD' ? 'ZONE-W-LOCAL' : 'ZONE-W-RETURN';
            if (finalScan.zoneCode !== expectedFinalZone) {
              errors.push(`[${phase}_FINAL_ZONE_ERR] ${item.tag} @${curFacId} expected ${expectedFinalZone}, got ${finalScan.zoneCode}`);
            }
          }
          remaining.delete(orderId);
          continue;
        }

        let scan: any;
        try {
          scan = await orderService.assignPackageToZone(
            item.orderCode,
            undefined,
            staffId,
            undefined,
            undefined,
            curFacId
          );
        } catch (packErr: any) {
          const curMeta = await getFacilityMeta(curFacId);
          errors.push(`[${phase}_PACK_ERR] ${item.tag} (${item.orderCode}) @${curMeta.facilityCode}: ${packErr?.message || packErr}`);
          remaining.delete(orderId);
          continue;
        }
        if (scan.toteId) touchedToteIds.add(scan.toteId);
        if (!scan.toteCode) {
          errors.push(`[${phase}_NO_TOTE] ${item.tag} (${item.orderCode}) @${curFacId} returned no toteCode`);
          remaining.delete(orderId);
          continue;
        }

        const batchKey = `${curFacId}|${nextRes.nextFacilityId}`;
        if (!legBatches.has(batchKey)) {
          legBatches.set(batchKey, {
            fromFacId: curFacId,
            toFacId: nextRes.nextFacilityId,
            toteCodes: new Set<string>(),
            orderIds: [],
          });
        }
        const batch = legBatches.get(batchKey)!;
        batch.toteCodes.add(scan.toteCode!);
        batch.orderIds.push(orderId);
      }

      if (legBatches.size === 0) break;

      log(`[${phase} ROUND ${round}] Dispatching ${legBatches.size} consolidated leg shipments...`);

      for (const batch of legBatches.values()) {
        const fromMeta = await getFacilityMeta(batch.fromFacId);
        const toMeta = await getFacilityMeta(batch.toFacId);
        const fromStaff = await getFacilityStaffUserId(batch.fromFacId);
        const toStaff = await getFacilityStaffUserId(batch.toFacId);

        const toteArr = Array.from(batch.toteCodes);
        for (const tc of toteArr) {
          const curTote = await prisma.toteBag.findUnique({ where: { toteCode: tc }, select: { status: true } });
          if (curTote?.status === 'OPEN') {
            await orderService.sealToteBag(tc);
          }
        }

        // On inter-SC legs (FAC-SC-REGION* <-> FAC-SC-REGION*), size truck to ~85% (>=80%)
        // so KB4 runs straight South <-> North without <80% mid-route consolidation.
        const isInterScLeg =
          fromMeta.facilityCode.startsWith('FAC-SC-REGION') &&
          toMeta.facilityCode.startsWith('FAC-SC-REGION');

        let fleet: { driverUserId: string; driverStaffId: string; vehicleId: string };
        if (isInterScLeg) {
          const toteRows = await prisma.toteBag.findMany({
            where: { toteCode: { in: toteArr } },
            select: { currentWeightKg: true, tareWeightKg: true },
          });
          const totalGrossKg = toteRows.reduce(
            (sum, t) => sum + Number(t.currentWeightKg || 0) + Number(t.tareWeightKg || 0),
            0
          );
          const targetMaxKg = Math.max(1, Math.round((totalGrossKg / 0.85) * 10) / 10);
          fleet = await createFleetTruck(batch.fromFacId, targetMaxKg);
        } else {
          fleet = await getOrCreateTruck(batch.fromFacId);
        }

        let shipmentId: string | null = null;
        for (const tc of toteArr) {
          const curTote = await prisma.toteBag.findUnique({ where: { toteCode: tc }, select: { status: true } });
          if (curTote?.status === 'LOADED') continue;
          const loadRes = await shipmentService.loadToteIntoShipment(fleet.driverUserId, tc);
          shipmentId = loadRes.shipmentId;
          createdShipmentIds.add(loadRes.shipmentId);
          if (loadRes.routeId) createdRouteIds.add(loadRes.routeId);
        }

        if (!shipmentId) continue;

        const dispRes = await shipmentService.updateShipmentStatus(shipmentId!, fromStaff, {
          status: ShipmentStatus.IN_TRANSIT,
          confirmUnderload: !isInterScLeg,
        } as any);

        if (isInterScLeg) {
          if ((dispRes as any).requiresUnderloadConfirm) {
            errors.push(`[${phase}_UNDERLOAD_ERR] ${fromMeta.facilityCode} -> ${toMeta.facilityCode} unexpectedly required underload confirm`);
          }
          if ((dispRes as any).consolidatedAdded) {
            errors.push(`[${phase}_UNEXPECTED_MIDSTOP] ${fromMeta.facilityCode} -> ${toMeta.facilityCode} unexpectedly inserted ${(dispRes as any).intermediateFacilityName}`);
          }
        }

        await shipmentService.updateShipmentStatus(shipmentId!, toStaff, {
          status: ShipmentStatus.AT_HUB,
        } as any);

        log(
          `  -> [${phase}] ${fromMeta.facilityCode} -> ${toMeta.facilityCode} | Orders=${batch.orderIds.length} | Totes=${toteArr.length}${isInterScLeg ? ' | >=80% DIRECT' : ''} | OK`
        );
      }
    }

    assert.equal(remaining.size, 0, `[${phase}] Unfinished orders remaining: ${remaining.size}`);
  }

  it('RUN 1 (SUCCESS): creates 80 orders, routes straight South->North, and delivers all 80/80 COMPLETED', async () => {
    const logLines: string[] = [];
    const log = (msg: string) => {
      logLines.push(`[${new Date().toISOString()}] ${msg}`);
      console.log(msg);
    };
    const errors: string[] = [];

    try {
      log('================================================================================');
      log('RUN 1: 80-ORDER DIRECT SOUTH->NORTH E2E AUDIT — 100% SUCCESSFUL DELIVERY');
      log('================================================================================');

      const { trackedOrders, distinctFacilities, distinctProvinces } = await create80Orders('RUN1_SUCCESS', log, errors);

      log('\n--- [RUN1_SUCCESS] PHASE 2: FORWARD PIPELINE (ALL 80 ORDERS -> DESTINATION WARD STATIONS) ---');
      await runHopByHopNetwork(trackedOrders, 'FORWARD', errors, log);

      log('\n--- [RUN1_SUCCESS] PHASE 3: LAST-MILE DELIVERY OUT_FOR_DELIVERY -> COMPLETED (80/80) ---');
      let pathMatchCount = 0;
      for (const item of trackedOrders) {
        const destStaff = await getFacilityStaffUserId(item.destFacId);
        await orderService.updateStatus(
          item.orderId,
          { status: OrderStatus.OUT_FOR_DELIVERY, reason: `Xuất phát giao chặng cuối (${item.tag})` },
          destStaff,
          ['STAFF']
        );
        const completed = await orderService.updateStatus(
          item.orderId,
          { status: OrderStatus.COMPLETED, reason: `Giao thành công đơn ${item.tag}` },
          destStaff,
          ['STAFF']
        );
        assert.equal(completed.status, OrderStatus.COMPLETED);

        const scans = await prisma.warehouseScan.findMany({
          where: { package: { orderId: item.orderId } },
          include: { facility: { select: { facilityCode: true } } },
          orderBy: { scannedAt: 'asc' },
        });
        const actualSeq: string[] = [];
        for (const s of scans) {
          const fc = s.facility?.facilityCode;
          if (fc) {
            distinctFacilities.add(fc);
            if (actualSeq.length === 0 || actualSeq[actualSeq.length - 1] !== fc) {
              actualSeq.push(fc);
            }
          }
        }

        const matched = item.expectedForwardCodes.join(' -> ') === actualSeq.join(' -> ');
        if (!matched) {
          errors.push(`[RUN1_PATH_MISMATCH] ${item.tag} (${item.orderCode})\n  Expected: ${item.expectedForwardCodes.join(' -> ')}\n  Actual:   ${actualSeq.join(' -> ')}`);
        } else {
          pathMatchCount++;
        }

        log(`[RECONCILE_SUCCESS] ${item.tag} (${item.orderCode}) | Path=[${actualSeq.join(' -> ')}] | Status=COMPLETED | Fee=${item.shippingFee} đ | ${matched ? 'MATCH 100%' : 'MISMATCH!'}`);
      }

      log('\n================================================================================');
      log('RUN 1 (SUCCESSFUL DELIVERY) SUMMARY');
      log(`Total orders delivered COMPLETED: ${trackedOrders.length}/80`);
      log(`Total destination provinces covered (KB3+KB4+HCM): ${distinctProvinces.size}`);
      log(`Total distinct facilities traversed: ${distinctFacilities.size}`);
      log(`Forward Path 100% Match (no <80% mid-stops): ${pathMatchCount}/${trackedOrders.length}`);
      log(`Errors: ${errors.length}`);
      if (errors.length > 0) errors.forEach((e) => log(`  - ${e}`));
      log('================================================================================');

      assert.equal(errors.length, 0, `RUN 1 errors (${errors.length}):\n${errors.join('\n')}`);
      assert.equal(pathMatchCount, 80);
    } finally {
      fs.mkdirSync(logDir, { recursive: true });
      fs.writeFileSync(successLogPath, logLines.join('\n') + '\n', 'utf-8');
      console.log(`Run 1 success audit log written to: ${successLogPath}`);
    }
  });

  it('RUN 2 (RETURN): creates 80 orders, routes straight South->North, fails 3x, and returns all 80/80 RETURNED', async () => {
    const logLines: string[] = [];
    const log = (msg: string) => {
      logLines.push(`[${new Date().toISOString()}] ${msg}`);
      console.log(msg);
    };
    const errors: string[] = [];

    try {
      log('================================================================================');
      log('RUN 2: 80-ORDER DIRECT SOUTH->NORTH E2E AUDIT — FAIL 3X & 100% RETURN TO ORIGIN');
      log('================================================================================');

      const { trackedOrders, distinctFacilities, distinctProvinces } = await create80Orders('RUN2_RETURN', log, errors);

      log('\n--- [RUN2_RETURN] PHASE 2: FORWARD PIPELINE (ALL 80 ORDERS -> DESTINATION WARD STATIONS) ---');
      await runHopByHopNetwork(trackedOrders, 'FORWARD', errors, log);

      log('\n--- [RUN2_RETURN] PHASE 3: SIMULATE 3 FAILED DELIVERIES -> RETURNING (80/80) ---');
      for (const item of trackedOrders) {
        const destStaff = await getFacilityStaffUserId(item.destFacId);
        for (let attempt = 1; attempt <= 3; attempt++) {
          await orderService.updateStatus(
            item.orderId,
            { status: OrderStatus.OUT_FOR_DELIVERY, reason: `Giao chặng cuối lần ${attempt} (${item.tag})` },
            destStaff,
            ['STAFF']
          );
          await orderService.updateStatus(
            item.orderId,
            { status: OrderStatus.DELIVERY_FAILED, reason: `Không liên hệ được người nhận lần ${attempt}` },
            destStaff,
            ['STAFF']
          );
          if (attempt < 3) {
            await orderService.updateStatus(
              item.orderId,
              { status: OrderStatus.AT_HUB, reason: `Nhập kho chờ giao lại lần ${attempt + 1}` },
              destStaff,
              ['STAFF']
            );
          }
        }
        await orderService.updateStatus(
          item.orderId,
          { status: OrderStatus.RETURNING, reason: `Giao thất bại 3/3 lần -> Kích hoạt hoàn trả (${item.tag})` },
          destStaff,
          ['STAFF']
        );
      }
      log('[RUN2_RETURN PHASE 3 COMPLETE] All 80 orders transitioned to RETURNING.');

      log('\n--- [RUN2_RETURN] PHASE 4: REVERSE RETURN PIPELINE (ALL 80 ORDERS -> BACK TO FAC-W-26842) ---');
      await runHopByHopNetwork(trackedOrders, 'RETURN', errors, log);

      log('\n--- [RUN2_RETURN] PHASE 5: FINALIZE RETURNED AT ORIGIN & FULL ROUND-TRIP RECONCILIATION ---');
      const originStaff = await getFacilityStaffUserId(trackedOrders[0].originFacId);
      let pathMatchCount = 0;

      for (const item of trackedOrders) {
        const retRes = await standardReturnService.confirmStandardReturnToSender({
          orderId: item.orderId,
          userId: originStaff,
          userRoles: ['STAFF'],
          reason: `Hoàn trả thành công đơn ${item.tag}`,
        });
        assert.equal(retRes.order.status, OrderStatus.RETURNED);
        assert.equal(retRes.forwardShippingRefunded, false);

        const scans = await prisma.warehouseScan.findMany({
          where: { package: { orderId: item.orderId } },
          include: { facility: { select: { facilityCode: true } } },
          orderBy: { scannedAt: 'asc' },
        });
        const actualSeq: string[] = [];
        for (const s of scans) {
          const fc = s.facility?.facilityCode;
          if (fc) {
            distinctFacilities.add(fc);
            if (actualSeq.length === 0 || actualSeq[actualSeq.length - 1] !== fc) {
              actualSeq.push(fc);
            }
          }
        }

        const expectedFull =
          item.expectedForwardCodes.length === 1
            ? [...item.expectedForwardCodes]
            : [...item.expectedForwardCodes, ...item.expectedReturnCodes.slice(1)];

        const matched = expectedFull.join(' -> ') === actualSeq.join(' -> ');
        if (!matched) {
          errors.push(`[RUN2_PATH_MISMATCH] ${item.tag} (${item.orderCode})\n  Expected: ${expectedFull.join(' -> ')}\n  Actual:   ${actualSeq.join(' -> ')}`);
        } else {
          pathMatchCount++;
        }

        log(`[RECONCILE_RETURN] ${item.tag} (${item.orderCode}) | Path=[${actualSeq.join(' -> ')}] | Status=RETURNED | ReturnFee=${retRes.returnShippingFee} đ | ${matched ? 'MATCH 100%' : 'MISMATCH!'}`);
      }

      log('\n================================================================================');
      log('RUN 2 (FAILED 3X & RETURNED) SUMMARY');
      log(`Total orders returned RETURNED: ${trackedOrders.length}/80`);
      log(`Total destination provinces covered (KB3+KB4+HCM): ${distinctProvinces.size}`);
      log(`Total distinct facilities traversed: ${distinctFacilities.size}`);
      log(`Full Forward+Return Path 100% Match (no <80% mid-stops): ${pathMatchCount}/${trackedOrders.length}`);
      log(`Errors: ${errors.length}`);
      if (errors.length > 0) errors.forEach((e) => log(`  - ${e}`));
      log('================================================================================');

      assert.equal(errors.length, 0, `RUN 2 errors (${errors.length}):\n${errors.join('\n')}`);
      assert.equal(pathMatchCount, 80);
    } finally {
      fs.mkdirSync(logDir, { recursive: true });
      fs.writeFileSync(returnLogPath, logLines.join('\n') + '\n', 'utf-8');
      console.log(`Run 2 return audit log written to: ${returnLogPath}`);
    }
  });
});
