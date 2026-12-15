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
import { resolveAddressDetails } from '../../src/utils/address-resolver';
import {
  resolveOrderFacilityPipeline,
  resolveOrderNextFacilityId,
} from '../../src/services/routing/facility_pipeline.helper';
import { matchFacilityZoneByAdminHierarchy } from '../../src/services/warehouse/zone-matcher.util';

const orderService = new OrderService();
const shipmentService = new ShipmentService();

interface ScenarioRow {
  scenario: 'KB1' | 'KB2' | 'KB3' | 'KB4_P1' | 'KB4_P2A' | 'KB4_P2B';
  idx: number;
  senderCode: 'G1' | 'G2' | 'G3' | 'G4' | 'G5';
  deliveryStreet: string;
  deliveryWard: string;
  deliveryProvince: string;
}

const SENDERS: Record<'G1' | 'G2' | 'G3' | 'G4' | 'G5', { street: string; ward: string; province: string }> = {
  G1: { street: '97 Man Thiện', ward: 'Phường Tăng Nhơn Phú', province: 'TP. Hồ Chí Minh' },
  G2: { street: '25 Lê Văn Việt', ward: 'Phường Tăng Nhơn Phú', province: 'TP. Hồ Chí Minh' },
  G3: { street: '112 Lã Xuân Oai', ward: 'Phường Tăng Nhơn Phú', province: 'TP. Hồ Chí Minh' },
  G4: { street: '48 Dương Đình Hội', ward: 'Phường Tăng Nhơn Phú', province: 'TP. Hồ Chí Minh' },
  G5: { street: '36 Đình Phong Phú', ward: 'Phường Tăng Nhơn Phú', province: 'TP. Hồ Chí Minh' },
};

const SCENARIO_ROWS: ScenarioRow[] = [
  // Kịch bản 1: Cùng phường (10 đơn)
  { scenario: 'KB1', idx: 1, senderCode: 'G1', deliveryStreet: '400 Lê Văn Việt', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 2, senderCode: 'G2', deliveryStreet: '15 Man Thiện', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 3, senderCode: 'G3', deliveryStreet: '67 Lã Xuân Oai', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 4, senderCode: 'G4', deliveryStreet: '90 Đình Phong Phú', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 5, senderCode: 'G5', deliveryStreet: '210 Dương Đình Hội', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 6, senderCode: 'G1', deliveryStreet: 'Hẻm 120 Lê Văn Việt', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 7, senderCode: 'G2', deliveryStreet: '8/3 Man Thiện', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 8, senderCode: 'G3', deliveryStreet: '305 Lê Văn Việt', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 9, senderCode: 'G4', deliveryStreet: '54 Lã Xuân Oai', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 10, senderCode: 'G5', deliveryStreet: '17 Dương Đình Hội', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },

  // Kịch bản 2: Khác phường/xã, cùng TP.HCM (12 đơn)
  { scenario: 'KB2', idx: 1, senderCode: 'G1', deliveryStreet: '18 Hoàng Diệu 2', deliveryWard: 'Phường Linh Xuân', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 2, senderCode: 'G2', deliveryStreet: '120 Nguyễn Huệ', deliveryWard: 'Phường Bến Thành', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 3, senderCode: 'G3', deliveryStreet: '45 Phan Văn Trị', deliveryWard: 'Phường Gò Vấp', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 4, senderCode: 'G4', deliveryStreet: '230 Nguyễn Văn Linh', deliveryWard: 'Phường Tân Hưng', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 5, senderCode: 'G5', deliveryStreet: '76 Lê Văn Sỹ', deliveryWard: 'Phường Nhiêu Lộc', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 6, senderCode: 'G1', deliveryStreet: '12 Nguyễn Thị Minh Khai', deliveryWard: 'Phường Bình Thạnh', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 7, senderCode: 'G2', deliveryStreet: '88 Cách Mạng Tháng 8', deliveryWard: 'Phường Thuận An', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 8, senderCode: 'G3', deliveryStreet: '33 Yersin', deliveryWard: 'Phường Thủ Dầu Một', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 9, senderCode: 'G4', deliveryStreet: '150 Trần Phú', deliveryWard: 'Phường Vũng Tàu', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 10, senderCode: 'G5', deliveryStreet: '21 Nguyễn Hữu Cảnh', deliveryWard: 'Phường Bình Tân', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 11, senderCode: 'G1', deliveryStreet: '9 Quốc lộ 22', deliveryWard: 'Xã Củ Chi', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 12, senderCode: 'G2', deliveryStreet: '64 Nguyễn Văn Bứa', deliveryWard: 'Xã Hóc Môn', deliveryProvince: 'TP. Hồ Chí Minh' },

  // Kịch bản 3: Cùng miền, khác tỉnh (15 đơn)
  { scenario: 'KB3', idx: 1, senderCode: 'G1', deliveryStreet: '257 Nguyễn Chí Thanh', deliveryWard: 'Xã Dương Minh Châu', deliveryProvince: 'Tây Ninh' },
  { scenario: 'KB3', idx: 2, senderCode: 'G2', deliveryStreet: '35 Cách Mạng Tháng 8', deliveryWard: 'Phường Tân Ninh', deliveryProvince: 'Tây Ninh' },
  { scenario: 'KB3', idx: 3, senderCode: 'G3', deliveryStreet: '78 Nguyễn Huệ', deliveryWard: 'Phường Long An', deliveryProvince: 'Tây Ninh' },
  { scenario: 'KB3', idx: 4, senderCode: 'G4', deliveryStreet: '14 Quốc lộ 51', deliveryWard: 'Phường Trấn Biên', deliveryProvince: 'Đồng Nai' },
  { scenario: 'KB3', idx: 5, senderCode: 'G5', deliveryStreet: '102 Phạm Văn Thuận', deliveryWard: 'Phường Biên Hòa', deliveryProvince: 'Đồng Nai' },
  { scenario: 'KB3', idx: 6, senderCode: 'G1', deliveryStreet: '56 Quốc lộ 14', deliveryWard: 'Phường Đồng Xoài', deliveryProvince: 'Đồng Nai' },
  { scenario: 'KB3', idx: 7, senderCode: 'G2', deliveryStreet: '19 Trần Hưng Đạo', deliveryWard: 'Phường Ninh Kiều', deliveryProvince: 'Cần Thơ' },
  { scenario: 'KB3', idx: 8, senderCode: 'G3', deliveryStreet: '205 Nguyễn Văn Cừ', deliveryWard: 'Phường Cái Răng', deliveryProvince: 'Cần Thơ' },
  { scenario: 'KB3', idx: 9, senderCode: 'G4', deliveryStreet: '41 Lê Lợi', deliveryWard: 'Phường Long Châu', deliveryProvince: 'Vĩnh Long' },
  { scenario: 'KB3', idx: 10, senderCode: 'G5', deliveryStreet: '63 Đồng Khởi', deliveryWard: 'Phường An Hội', deliveryProvince: 'Vĩnh Long' },
  { scenario: 'KB3', idx: 11, senderCode: 'G1', deliveryStreet: '27 Ấp Bắc', deliveryWard: 'Phường Mỹ Tho', deliveryProvince: 'Đồng Tháp' },
  { scenario: 'KB3', idx: 12, senderCode: 'G2', deliveryStreet: '90 Nguyễn Huệ', deliveryWard: 'Phường Cao Lãnh', deliveryProvince: 'Đồng Tháp' },
  { scenario: 'KB3', idx: 13, senderCode: 'G3', deliveryStreet: '11 Trần Hưng Đạo', deliveryWard: 'Phường An Xuyên', deliveryProvince: 'Cà Mau' },
  { scenario: 'KB3', idx: 14, senderCode: 'G4', deliveryStreet: '72 Nguyễn Trãi', deliveryWard: 'Phường Rạch Giá', deliveryProvince: 'An Giang' },
  { scenario: 'KB3', idx: 15, senderCode: 'G5', deliveryStreet: '38 Hùng Vương', deliveryWard: 'Phường Long Xuyên', deliveryProvince: 'An Giang' },

  // Kịch bản 4 Phần 1: Đi thẳng Miền Nam -> Miền Bắc (16 đơn)
  { scenario: 'KB4_P1', idx: 1, senderCode: 'G1', deliveryStreet: '96A Trần Phú', deliveryWard: 'Phường Hà Đông', deliveryProvince: 'Hà Nội' },
  { scenario: 'KB4_P1', idx: 2, senderCode: 'G2', deliveryStreet: '15 Xuân Thủy', deliveryWard: 'Phường Cầu Giấy', deliveryProvince: 'Hà Nội' },
  { scenario: 'KB4_P1', idx: 3, senderCode: 'G3', deliveryStreet: '44 Lê Lai', deliveryWard: 'Phường Lê Chân', deliveryProvince: 'Hải Phòng' },
  { scenario: 'KB4_P1', idx: 4, senderCode: 'G4', deliveryStreet: '20 Lê Thánh Tông', deliveryWard: 'Phường Hồng Gai', deliveryProvince: 'Quảng Ninh' },
  { scenario: 'KB4_P1', idx: 5, senderCode: 'G5', deliveryStreet: '82 Lý Thái Tổ', deliveryWard: 'Phường Kinh Bắc', deliveryProvince: 'Bắc Ninh' },
  { scenario: 'KB4_P1', idx: 6, senderCode: 'G1', deliveryStreet: '31 Điện Biên', deliveryWard: 'Phường Phố Hiến', deliveryProvince: 'Hưng Yên' },
  { scenario: 'KB4_P1', idx: 7, senderCode: 'G2', deliveryStreet: '58 Trần Hưng Đạo', deliveryWard: 'Phường Nam Định', deliveryProvince: 'Ninh Bình' },
  { scenario: 'KB4_P1', idx: 8, senderCode: 'G3', deliveryStreet: '123 Lê Duẩn', deliveryWard: 'Phường Minh Xuân', deliveryProvince: 'Tuyên Quang' },
  { scenario: 'KB4_P1', idx: 9, senderCode: 'G4', deliveryStreet: '27 Hoàng Liên', deliveryWard: 'Phường Lào Cai', deliveryProvince: 'Lào Cai' },
  { scenario: 'KB4_P1', idx: 10, senderCode: 'G5', deliveryStreet: '65 Lương Ngọc Quyến', deliveryWard: 'Phường Phan Đình Phùng', deliveryProvince: 'Thái Nguyên' },
  { scenario: 'KB4_P1', idx: 11, senderCode: 'G1', deliveryStreet: '9 Nguyễn Tất Thành', deliveryWard: 'Phường Việt Trì', deliveryProvince: 'Phú Thọ' },
  { scenario: 'KB4_P1', idx: 12, senderCode: 'G2', deliveryStreet: '40 Kim Đồng', deliveryWard: 'Phường Thục Phán', deliveryProvince: 'Cao Bằng' },
  { scenario: 'KB4_P1', idx: 13, senderCode: 'G3', deliveryStreet: '72 Bà Triệu', deliveryWard: 'Phường Kỳ Lừa', deliveryProvince: 'Lạng Sơn' },
  { scenario: 'KB4_P1', idx: 14, senderCode: 'G4', deliveryStreet: '18 Trần Phú', deliveryWard: 'Phường Tân Phong', deliveryProvince: 'Lai Châu' },
  { scenario: 'KB4_P1', idx: 15, senderCode: 'G5', deliveryStreet: '53 Võ Nguyên Giáp', deliveryWard: 'Phường Điện Biên Phủ', deliveryProvince: 'Điện Biên' },
  { scenario: 'KB4_P1', idx: 16, senderCode: 'G1', deliveryStreet: '101 Chu Văn Thịnh', deliveryWard: 'Phường Tô Hiệu', deliveryProvince: 'Sơn La' },

  // Kịch bản 4 Phần 2A: Nhận ở Miền Bắc (8 đơn)
  { scenario: 'KB4_P2A', idx: 1, senderCode: 'G2', deliveryStreet: '52 Phố Huế', deliveryWard: 'Phường Hoàn Kiếm', deliveryProvince: 'Hà Nội' },
  { scenario: 'KB4_P2A', idx: 2, senderCode: 'G3', deliveryStreet: '77 Nguyễn Trãi', deliveryWard: 'Phường Thanh Xuân', deliveryProvince: 'Hà Nội' },
  { scenario: 'KB4_P2A', idx: 3, senderCode: 'G4', deliveryStreet: '16 Hoàng Văn Thụ', deliveryWard: 'Phường Hồng Bàng', deliveryProvince: 'Hải Phòng' },
  { scenario: 'KB4_P2A', idx: 4, senderCode: 'G5', deliveryStreet: '29 Nguyễn Văn Cừ', deliveryWard: 'Phường Hạ Long', deliveryProvince: 'Quảng Ninh' },
  { scenario: 'KB4_P2A', idx: 5, senderCode: 'G1', deliveryStreet: '110 Hùng Vương', deliveryWard: 'Phường Hoa Lư', deliveryProvince: 'Ninh Bình' },
  { scenario: 'KB4_P2A', idx: 6, senderCode: 'G2', deliveryStreet: '45 Trường Chinh', deliveryWard: 'Phường Thái Bình', deliveryProvince: 'Hưng Yên' },
  { scenario: 'KB4_P2A', idx: 7, senderCode: 'G3', deliveryStreet: '8 Võ Thị Sáu', deliveryWard: 'Phường Yên Bái', deliveryProvince: 'Lào Cai' },
  { scenario: 'KB4_P2A', idx: 8, senderCode: 'G4', deliveryStreet: '34 Cầu Gỗ', deliveryWard: 'Phường Hà Giang 1', deliveryProvince: 'Tuyên Quang' },

  // Kịch bản 4 Phần 2B: Nhận ở Miền Trung và Tây Nguyên (11 đơn)
  { scenario: 'KB4_P2B', idx: 1, senderCode: 'G5', deliveryStreet: '23 Lê Hoàn', deliveryWard: 'Phường Hạc Thành', deliveryProvince: 'Thanh Hóa' },
  { scenario: 'KB4_P2B', idx: 2, senderCode: 'G1', deliveryStreet: '66 Lê Lợi', deliveryWard: 'Phường Thành Vinh', deliveryProvince: 'Nghệ An' },
  { scenario: 'KB4_P2B', idx: 3, senderCode: 'G2', deliveryStreet: '14 Phan Đình Phùng', deliveryWard: 'Phường Thành Sen', deliveryProvince: 'Hà Tĩnh' },
  { scenario: 'KB4_P2B', idx: 4, senderCode: 'G3', deliveryStreet: '91 Quang Trung', deliveryWard: 'Phường Đồng Hới', deliveryProvince: 'Quảng Trị' },
  { scenario: 'KB4_P2B', idx: 5, senderCode: 'G4', deliveryStreet: '39 Lê Lợi', deliveryWard: 'Phường Thuận Hóa', deliveryProvince: 'Huế' },
  { scenario: 'KB4_P2B', idx: 6, senderCode: 'G5', deliveryStreet: '105 Nguyễn Văn Linh', deliveryWard: 'Phường Hải Châu', deliveryProvince: 'Đà Nẵng' },
  { scenario: 'KB4_P2B', idx: 7, senderCode: 'G1', deliveryStreet: '57 Phan Chu Trinh', deliveryWard: 'Phường Cẩm Thành', deliveryProvince: 'Quảng Ngãi' },
  { scenario: 'KB4_P2B', idx: 8, senderCode: 'G2', deliveryStreet: '12 Trần Phú', deliveryWard: 'Phường Nha Trang', deliveryProvince: 'Khánh Hòa' },
  { scenario: 'KB4_P2B', idx: 9, senderCode: 'G3', deliveryStreet: '88 Hùng Vương', deliveryWard: 'Phường Pleiku', deliveryProvince: 'Gia Lai' },
  { scenario: 'KB4_P2B', idx: 10, senderCode: 'G4', deliveryStreet: '43 Nguyễn Tất Thành', deliveryWard: 'Phường Buôn Ma Thuột', deliveryProvince: 'Đắk Lắk' },
  { scenario: 'KB4_P2B', idx: 11, senderCode: 'G5', deliveryStreet: '26 Phan Đình Phùng', deliveryWard: 'Phường Xuân Hương - Đà Lạt', deliveryProvince: 'Lâm Đồng' },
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
    .replace(/^(phuong|xa|thi tran|p\.|x\.)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

describe('E2E Verification (Post-Fix P0 + Method 2A): All 4 Scenarios across 34 Post-Merger Provinces (72 rows)', () => {
  const uniqueSuffix = Date.now().toString().slice(-6);
  const logDir = path.resolve(__dirname, '../logs');
  const logFilePath = path.join(logDir, 'all-34-provinces-audit.log');
  const logLines: string[] = [];

  const log = (msg: string) => {
    logLines.push(msg);
    console.log(msg);
  };

  let customer!: { id: string; userId: string };
  let shipperRole!: { id: string };
  let truckType!: { id: string };

  const createdOrderIds: string[] = [];
  const createdAddressIds: string[] = [];
  const touchedToteIds = new Set<string>();
  const createdShipmentIds = new Set<string>();
  const createdRouteIds = new Set<string>();
  const createdFleets: Array<{ driverUserId: string; driverStaffId: string; vehicleId: string }> = [];

  let origGeocodeFn: any = null;

  before(async () => {
    if (!fs.existsSync(logDir)) {
      fs.mkdirSync(logDir, { recursive: true });
    }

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

    // Override geocode inside OrderService instance ONLY in this test runtime so 72 calls never throttle external Goong/OSM APIs
    const geo = (orderService as any).geocodingService;
    origGeocodeFn = geo.geocode.bind(geo);
    geo.geocode = async (addr: string) => {
      const n = stripAccents(addr);
      if (n.includes('tang nhon phu') || n.includes('man thien') || n.includes('le van viet') || n.includes('la xuan oai') || n.includes('duong dinh hoi') || n.includes('dinh phong phu')) {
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

      const toteIds = Array.from(touchedToteIds);
      const shipmentIds = Array.from(createdShipmentIds);
      const routeIds = Array.from(createdRouteIds);

      if (createdOrderIds.length > 0) {
        await prisma.orderPaymentAudit.deleteMany({
          where: { orderPayment: { orderId: { in: createdOrderIds } } },
        });
        await prisma.orderPayment.deleteMany({
          where: { orderId: { in: createdOrderIds } },
        });
        await prisma.warehouseScan.deleteMany({
          where: { package: { orderId: { in: createdOrderIds } } },
        });
        await prisma.shipmentPackage.deleteMany({
          where: { package: { orderId: { in: createdOrderIds } } },
        });
        await prisma.packingException.deleteMany({
          where: { orderId: { in: createdOrderIds } },
        });
        await prisma.orderStatusHistory.deleteMany({
          where: { orderId: { in: createdOrderIds } },
        });
        await prisma.package.deleteMany({
          where: { orderId: { in: createdOrderIds } },
        });
        await prisma.order.deleteMany({
          where: { id: { in: createdOrderIds } },
        });
      }

      if (shipmentIds.length > 0) {
        await prisma.warehouseScan.deleteMany({
          where: { shipmentId: { in: shipmentIds } },
        });
        await prisma.trackingEvent.deleteMany({
          where: { shipmentId: { in: shipmentIds } },
        });
        await prisma.shipmentTransfer.deleteMany({
          where: { shipmentId: { in: shipmentIds } },
        });
        await prisma.shipmentPackage.deleteMany({
          where: { shipmentId: { in: shipmentIds } },
        });
        await prisma.shipment.deleteMany({
          where: { id: { in: shipmentIds } },
        });
      }

      if (routeIds.length > 0) {
        await prisma.routeAdjustmentLog.deleteMany({
          where: { routeId: { in: routeIds } },
        });
        await prisma.routeStop.deleteMany({
          where: { routeId: { in: routeIds } },
        });
        await prisma.route.deleteMany({
          where: { id: { in: routeIds } },
        });
      }

      if (toteIds.length > 0) {
        await prisma.warehouseScan.deleteMany({
          where: { toteBagId: { in: toteIds } },
        });
        await prisma.toteBag.deleteMany({
          where: { id: { in: toteIds } },
        });
      }

      for (const fl of createdFleets) {
        await prisma.driverVehicleAssignment.deleteMany({ where: { driverId: fl.driverStaffId } });
        await prisma.staffDriverType.deleteMany({ where: { staffId: fl.driverStaffId } });
        await prisma.vehicle.deleteMany({ where: { id: fl.vehicleId } });
        await prisma.staff.deleteMany({ where: { id: fl.driverStaffId } });
        await prisma.user.deleteMany({ where: { id: fl.driverUserId } });
      }

      if (createdAddressIds.length > 0) {
        await prisma.address.deleteMany({
          where: {
            id: { in: createdAddressIds },
            pickupOrders: { none: {} },
            deliveryOrders: { none: {} },
            customerAddresses: { none: {} },
            facilities: { none: {} },
          },
        });
      }

      fs.writeFileSync(logFilePath, logLines.join('\n') + '\n', 'utf8');
      console.log(`Audit log written to: ${logFilePath}`);
    } catch (cleanupErr) {
      console.error('Cleanup warning:', cleanupErr);
      fs.writeFileSync(logFilePath, logLines.join('\n') + '\n', 'utf8');
    }
  });

  async function findGroundTruthWard(wardText: string, provinceText: string) {
    const cleanP = normalizeProvinceForCompare(provinceText);
    const cleanW = normalizeWardForCompare(wardText);
    const allProvinces = await prisma.province.findMany({
      include: { administrativeRegion: true },
    });
    const prov = allProvinces.find(
      (p) => normalizeProvinceForCompare(p.name) === cleanP || normalizeProvinceForCompare(p.fullName) === cleanP
    );
    if (!prov) {
      return { prov: null, ward: null, ws: null };
    }
    const wards = await prisma.ward.findMany({
      where: { provinceCode: prov.code },
      include: { province: { include: { administrativeRegion: true } } },
    });
    const ward =
      wards.find((w) => normalizeWardForCompare(w.name) === cleanW || normalizeWardForCompare(w.fullName) === cleanW) ||
      wards.find((w) => stripAccents(w.fullName).includes(cleanW));

    const ws = ward
      ? await prisma.facility.findFirst({
          where: {
            address: { wardCode: ward.code },
            provinceCode: prov.code,
            facilityType: { typeCode: 'WARD_STATION' },
            operatingStatus: 'ACTIVE',
          },
          include: {
            address: true,
            facilityType: true,
            parentFacility: { include: { facilityType: true, parentFacility: { include: { facilityType: true } } } },
          },
        })
      : null;

    return { prov, ward, ws };
  }

  async function findFacilityStaff(facilityId: string): Promise<string | null> {
    const s = await prisma.staff.findFirst({
      where: { assignedFacilityId: facilityId, user: { status: UserStatus.ACTIVE } },
      select: { userId: true },
    });
    if (s?.userId) return s.userId;
    const f = await prisma.facility.findUnique({ where: { id: facilityId }, select: { managerUserId: true } });
    if (f?.managerUserId) return f.managerUserId;
    const fallback = await prisma.staff.findFirst({ where: { user: { status: UserStatus.ACTIVE } }, select: { userId: true } });
    return fallback?.userId ?? null;
  }

  it('audits all 72 orders across KB1-KB4: address resolution, facility matching, 6-region assumptions, zone matching, and <80% mid-route consolidation', async () => {
    log('================================================================================');
    log('DIAGNOSTIC AUDIT REPORT: 4 SCENARIOS / 34 PROVINCES (72 ORDERS) - NO EDITS TO CODE');
    log('================================================================================');

    const addressBugs: string[] = [];
    const createOrderRawBugs: string[] = [];
    const missingWardStationBugs: string[] = [];
    const assumptionDiffs: string[] = [];
    const zoneMatchBugs: string[] = [];

    const validTrueOrdersForFlow: Array<{
      row: ScenarioRow;
      orderId: string;
      orderCode: string;
      trueProvCode: string;
      trueWardCode: string;
      trueRegionId: number;
      expectedDestWsId: string;
      pipelineCodes: string[];
    }> = [];

    const allZonesByFacility = new Map<string, any[]>();
    async function getZones(facilityId: string) {
      if (!allZonesByFacility.has(facilityId)) {
        const zs = await prisma.facilityZone.findMany({ where: { facilityId } });
        allZonesByFacility.set(facilityId, zs);
      }
      return allZonesByFacility.get(facilityId)!;
    }

    // -------------------------------------------------------------------------
    // PART 1: TEST ALL 72 ROWS FOR ADDRESS RESOLUTION, CREATEORDER, PIPELINE, ZONES
    // -------------------------------------------------------------------------
    for (const row of SCENARIO_ROWS) {
      const sender = SENDERS[row.senderCode];
      const tag = `[${row.scenario}#${row.idx} -> ${row.deliveryWard}, ${row.deliveryProvince}]`;

      // A. Ground-truth lookup in DB (by exact province + ward)
      const truth = await findGroundTruthWard(row.deliveryWard, row.deliveryProvince);
      if (!truth.prov || !truth.ward) {
        missingWardStationBugs.push(`${tag} Ground-truth Ward/Province NOT FOUND in DB (prov=${truth.prov?.code}, ward=${truth.ward?.code})`);
        log(`[ERR_DB_SEED] ${tag} Missing ward/province in DB`);
        continue;
      }
      if (!truth.ws) {
        missingWardStationBugs.push(`${tag} No ACTIVE WARD_STATION for wardCode=${truth.ward.code} (${truth.ward.fullName}, ${truth.prov.name})`);
        log(`[ERR_NO_WS] ${tag} No WARD_STATION for wardCode=${truth.ward.code}`);
      }

      // B. Test REAL resolveAddressDetails (WITHOUT wardCode — exactly how user submits ward + province text!)
      const resolvedDeliv = await resolveAddressDetails({
        addressLine1: row.deliveryStreet,
        ward: row.deliveryWard,
        province: row.deliveryProvince,
      });

      const rawMatchedProv = resolvedDeliv.wardCode
        ? (
            await prisma.ward.findUnique({
              where: { code: resolvedDeliv.wardCode },
              include: { province: true },
            })
          )?.province
        : null;

      const isWrongProvince = !rawMatchedProv || rawMatchedProv.code !== truth.prov.code;
      const isWrongWard = !resolvedDeliv.wardCode || resolvedDeliv.wardCode !== truth.ward.code;

      if (isWrongProvince || isWrongWard) {
        const msg = `${tag} resolveAddressDetails(NO wardCode) resolved WRONG! Got wardCode=${resolvedDeliv.wardCode} (${resolvedDeliv.ward}, ${rawMatchedProv?.name || resolvedDeliv.province}) instead of expected wardCode=${truth.ward.code} (${truth.ward.fullName}, ${truth.prov.name})`;
        addressBugs.push(msg);
        log(`[BUG_ADDRESS_RESOLVER] ${msg}`);
      }

      // Also test sender G1..G5 via resolveAddressDetails
      const resolvedSender = await resolveAddressDetails({
        addressLine1: sender.street,
        ward: sender.ward,
        province: sender.province,
      });
      if (resolvedSender.wardCode !== '26842') {
        const msg = `${tag} Sender ${row.senderCode} resolved to wardCode=${resolvedSender.wardCode} (${resolvedSender.ward}, ${resolvedSender.province}) instead of 26842`;
        addressBugs.push(msg);
        log(`[BUG_SENDER_RESOLVER] ${msg}`);
      }

      // C. Test REAL OrderService.createOrder WITHOUT wardCode (raw user input, with true coords if address had coords from map)
      const wsLat = truth.ws?.address?.latitude ?? 16.0;
      const wsLon = truth.ws?.address?.longitude ?? 106.5;

      try {
        const rawOrder = await orderService.createOrder(customer.userId, ['CUSTOMER'], {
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
            latitude: wsLat,
            longitude: wsLon,
          },
          senderContact: { fullName: `Test ${row.senderCode}`, phone: '0901000001' },
          receiverContact: { fullName: `Test ${row.scenario}-${row.idx}`, phone: '0902000002' },
          feePayer: FeePayer.SENDER,
          shippingPaymentTiming: ShippingPaymentTiming.ON_PICKUP,
          paymentMethod: PaymentMethod.CASH,
          packages: [
            {
              weight: 2.0,
              length: 25,
              width: 20,
              height: 15,
              storageType: 'NORMAL',
              description: `Test ${row.scenario} #${row.idx}`,
            },
          ],
        });
        createdOrderIds.push(rawOrder.id);
        if (rawOrder.pickupAddressId) createdAddressIds.push(rawOrder.pickupAddressId);
        if (rawOrder.deliveryAddressId) createdAddressIds.push(rawOrder.deliveryAddressId);

        if (truth.ws && rawOrder.destinationFacilityId !== truth.ws.id) {
          const gotFac = rawOrder.destinationFacilityId
            ? await prisma.facility.findUnique({ where: { id: rawOrder.destinationFacilityId }, select: { facilityCode: true, facilityName: true, provinceCode: true } })
            : null;
          const msg = `${tag} createOrder(NO wardCode) picked destFacility=${gotFac?.facilityCode} (${gotFac?.facilityName}, prov=${gotFac?.provinceCode}) instead of expected ${truth.ws.facilityCode} (${truth.ws.facilityName}, prov=${truth.prov.code})`;
          createOrderRawBugs.push(msg);
          log(`[BUG_CREATE_ORDER_DEST] ${msg}`);
        }
      } catch (err: any) {
        const msg = `${tag} createOrder(NO wardCode) THREW: ${err.message}`;
        createOrderRawBugs.push(msg);
        log(`[ERR_CREATE_ORDER] ${msg}`);
      }

      // D. Create ground-truth Order WITH exact wardCode so we can verify Pipeline & Zone Matching independently!
      if (!truth.ws) continue;

      const cleanOrder = await orderService.createOrder(customer.userId, ['CUSTOMER'], {
        serviceCode: 'STANDARD',
        pickupType: PickupType.PICKUP,
        pickupAddress: {
          addressLine1: `${sender.street} (GT-${row.scenario}-${row.idx})`,
          ward: sender.ward,
          province: sender.province,
          wardCode: '26842',
          latitude: 10.848,
          longitude: 106.787,
        },
        deliveryAddress: {
          addressLine1: `${row.deliveryStreet} (GT-${row.scenario}-${row.idx})`,
          ward: row.deliveryWard,
          province: row.deliveryProvince,
          wardCode: truth.ward.code,
          latitude: truth.ws.address?.latitude ?? wsLat,
          longitude: truth.ws.address?.longitude ?? wsLon,
        },
        senderContact: { fullName: `GT ${row.senderCode}`, phone: '0901000001' },
        receiverContact: { fullName: `GT ${row.scenario}-${row.idx}`, phone: '0902000002' },
        feePayer: FeePayer.SENDER,
        shippingPaymentTiming: ShippingPaymentTiming.ON_PICKUP,
        paymentMethod: PaymentMethod.CASH,
        packages: [
          {
            weight: 10.0,
            length: 40,
            width: 30,
            height: 20,
            storageType: 'NORMAL',
            description: `GT ${row.scenario} #${row.idx}`,
          },
        ],
      });
      createdOrderIds.push(cleanOrder.id);
      if (cleanOrder.pickupAddressId) createdAddressIds.push(cleanOrder.pickupAddressId);
      if (cleanOrder.deliveryAddressId) createdAddressIds.push(cleanOrder.deliveryAddressId);

      // Load full order with relations & run resolveOrderFacilityPipeline
      const fullOrder = await prisma.order.findUniqueOrThrow({
        where: { id: cleanOrder.id },
        include: {
          service: { select: { serviceCode: true } },
          destinationFacility: { include: { address: true, facilityType: true, parentFacility: { include: { facilityType: true, parentFacility: true } } } },
          originFacility: { include: { address: true, facilityType: true, parentFacility: { include: { facilityType: true, parentFacility: true } } } },
          pickupAddress: { include: { wardRelation: { include: { province: { include: { administrativeRegion: true } } } } } },
          deliveryAddress: { include: { wardRelation: { include: { province: { include: { administrativeRegion: true } } } } } },
        },
      });

      const pipe = await resolveOrderFacilityPipeline(fullOrder);
      const codes = pipe.validPipeline.map((f: any) => f.facilityCode);

      // Check User's 4-Scenario assumptions vs actual DB pipeline!
      const destRegionId = truth.prov.administrativeRegionId!;
      if (row.scenario === 'KB1') {
        if (codes.length !== 1 || codes[0] !== 'FAC-W-26842') {
          assumptionDiffs.push(`${tag} Expected 1 station [FAC-W-26842], got [${codes.join(' -> ')}]`);
        }
      } else if (row.scenario === 'KB2') {
        if (codes.length !== 3 || codes[0] !== 'FAC-W-26842' || codes[1] !== 'FAC-HUB-PROV-79') {
          assumptionDiffs.push(`${tag} Expected 3-2-3 via FAC-HUB-PROV-79, got [${codes.join(' -> ')}]`);
        }
      } else if (row.scenario === 'KB3') {
        if (destRegionId === 5) {
          // Đông Nam Bộ (Tây Ninh, Đồng Nai) -> 5 hops (3-2-1-2-3)
          if (codes.length !== 5) {
            assumptionDiffs.push(`${tag} Expected 5 hops via FAC-SC-REGION5, got [${codes.join(' -> ')}]`);
          }
        } else {
          // ĐBSCL (Region 6: Cần Thơ, Vĩnh Long, Đồng Tháp, Cà Mau, An Giang) -> 6 hops (3-2-1-1-2-3 via FAC-SC-REGION5 -> FAC-SC-REGION6)
          if (codes.length !== 6 || pipe.scDest?.facilityCode !== 'FAC-SC-REGION6') {
            assumptionDiffs.push(`${tag} Expected 6 hops via FAC-SC-REGION6, got [${codes.join(' -> ')}]`);
          } else {
            log(`[INFO_6_REGION] ${tag} ĐBSCL routes as 6-region inter-region via FAC-SC-REGION5 -> FAC-SC-REGION6: ${codes.join(' -> ')}`);
          }
        }
      } else if (row.scenario === 'KB4_P1' || row.scenario === 'KB4_P2A') {
        // User assumed Miền Bắc -> Miền Bắc SC, Miền Trung+Tây Nguyên -> Miền Trung SC
        // Check actual SC (REGION1 Thái Nguyên vs REGION2 Hà Nội)
        if (codes.length !== 6) {
          assumptionDiffs.push(`${tag} Expected 6 hops (3-2-1-1-2-3), got [${codes.join(' -> ')}]`);
        }
        if (destRegionId === 1) {
          log(`[INFO_6_REGION] ${tag} Routes via FAC-SC-REGION1 (Thái Nguyên), not FAC-SC-REGION2 (Hà Nội). Pipeline: ${codes.join(' -> ')}`);
        }
      } else if (row.scenario === 'KB4_P2B') {
        if (codes.length !== 6) {
          assumptionDiffs.push(`${tag} Expected 6 hops, got [${codes.join(' -> ')}]`);
        }
        log(`[INFO_6_REGION] ${tag} Routes via ${pipe.scDest?.facilityCode} (Region ${destRegionId}). Pipeline: ${codes.join(' -> ')}`);
      }

      // E. Test matchFacilityZoneByAdminHierarchy at SC Origin (FAC-SC-REGION5) & SC Dest (if cross-region)
      if (pipe.scOrigin) {
        const scOrigZones = await getZones(pipe.scOrigin.id);
        const zOrig = matchFacilityZoneByAdminHierarchy(scOrigZones, {
          originWardCode: '26842',
          destWardCode: truth.ward.code,
          originProvinceCode: '79',
          destProvinceCode: truth.prov.code,
          destProvinceCodeName: truth.prov.codeName,
          originRegionId: 5,
          destRegionId,
          isIntraWard: false,
          isIntraProvince: truth.prov.code === '79',
          isReturnOrder: false,
          destFacilityName: truth.ws.facilityName,
          destProvinceName: truth.prov.name,
        });

        // Validate zone vs destination
        if (!zOrig) {
          zoneMatchBugs.push(`${tag} @${pipe.scOrigin.facilityCode}: NO ZONE MATCHED!`);
        } else if (row.scenario === 'KB4_P1' || row.scenario === 'KB4_P2A' || row.scenario === 'KB4_P2B' || destRegionId === 6) {
          // Check if it fell back to wrong region/generic zone or mismatched province!
          const zc = zOrig.zoneCode.toUpperCase();
          if (destRegionId === 1 && !zc.includes('REGION1') && !zc.includes('NORTH-WEST')) {
            zoneMatchBugs.push(`${tag} @${pipe.scOrigin.facilityCode}: Dest Region 1 (${truth.prov.name}) matched WRONG zone ${zOrig.zoneCode} (${zOrig.zoneName})`);
          } else if (destRegionId === 2 && !zc.includes('NORTH-DISPATCH') && !zc.includes('REGION2')) {
            zoneMatchBugs.push(`${tag} @${pipe.scOrigin.facilityCode}: Dest Region 2 (${truth.prov.name}) matched WRONG zone ${zOrig.zoneCode} (${zOrig.zoneName})`);
          } else if (destRegionId === 3 && !zc.includes('REGION3') && !zc.includes('NORTH-CENTRAL')) {
            zoneMatchBugs.push(`${tag} @${pipe.scOrigin.facilityCode}: Dest Region 3 (${truth.prov.name}) matched WRONG zone ${zOrig.zoneCode} (${zOrig.zoneName})`);
          } else if (destRegionId === 4 && !zc.includes('CENTRAL-DISPATCH') && !zc.includes('REGION4')) {
            zoneMatchBugs.push(`${tag} @${pipe.scOrigin.facilityCode}: Dest Region 4 (${truth.prov.name}) matched WRONG zone ${zOrig.zoneCode} (${zOrig.zoneName})`);
          } else if (destRegionId === 6 && !zc.includes('REGION6') && !zc.includes('MEKONG')) {
            zoneMatchBugs.push(`${tag} @${pipe.scOrigin.facilityCode}: Dest Region 6 (${truth.prov.name}) matched WRONG zone ${zOrig.zoneCode} (${zOrig.zoneName})`);
          }
        }
      }

      // Check SC Dest zone matching (province-level lane inside destination region!)
      if (pipe.scDest) {
        const scDestZones = await getZones(pipe.scDest.id);
        const zDest = matchFacilityZoneByAdminHierarchy(scDestZones, {
          originWardCode: '26842',
          destWardCode: truth.ward.code,
          originProvinceCode: '79',
          destProvinceCode: truth.prov.code,
          destProvinceCodeName: truth.prov.codeName,
          originRegionId: 5,
          destRegionId,
          isIntraWard: false,
          isIntraProvince: truth.prov.code === '79',
          isReturnOrder: false,
          destFacilityName: truth.ws.facilityName,
          destProvinceName: truth.prov.name,
        });

        const cleanProvToken = (truth.prov.codeName || '').replace(/_/g, '').toUpperCase();
        if (!zDest) {
          zoneMatchBugs.push(`${tag} @${pipe.scDest.facilityCode}: NO ZONE MATCHED!`);
        } else if (cleanProvToken && !zDest.zoneCode.toUpperCase().includes(cleanProvToken) && !(truth.prov.code === '79' && zDest.zoneCode.includes('DISPATCH-HCM'))) {
          const msg = `${tag} @${pipe.scDest.facilityCode}: Province ${truth.prov.code} (${truth.prov.name}, codeName=${truth.prov.codeName}) did NOT match dedicated province zone! Matched fallback: ${zDest.zoneCode} (${zDest.zoneName})`;
          zoneMatchBugs.push(msg);
          log(`[BUG_SC_DEST_ZONE] ${msg}`);
        }
      }

      validTrueOrdersForFlow.push({
        row,
        orderId: cleanOrder.id,
        orderCode: cleanOrder.orderCode,
        trueProvCode: truth.prov.code,
        trueWardCode: truth.ward.code,
        trueRegionId: destRegionId,
        expectedDestWsId: truth.ws.id,
        pipelineCodes: codes,
      });
    }

    // -------------------------------------------------------------------------
    // PART 2: LIVE SHIPMENT TESTS FOR SCENARIO 4 PART 1 (>=80%) & PART 2 (<80% MIỀN NAM -> MIỀN TRUNG -> MIỀN BẮC)
    // -------------------------------------------------------------------------
    log('\n--- PART 2: LIVE TRUCK CONSOLIDATION TEST (PART 1 >=80% vs PART 2 <80% MIEN NAM -> MIEN TRUNG -> MIEN BAC) ---');
    const scRegion5 = await prisma.facility.findUniqueOrThrow({ where: { facilityCode: 'FAC-SC-REGION5' } });
    const scRegion4 = await prisma.facility.findUniqueOrThrow({ where: { facilityCode: 'FAC-SC-REGION4' } });
    const scRegion3 = await prisma.facility.findUniqueOrThrow({ where: { facilityCode: 'FAC-SC-REGION3' } });
    const scRegion2 = await prisma.facility.findUniqueOrThrow({ where: { facilityCode: 'FAC-SC-REGION2' } });

    const staffSc5 = (await findFacilityStaff(scRegion5.id))!;
    const staffSc2 = (await findFacilityStaff(scRegion2.id))!;

    // Create 2 temporary heavy trucks at FAC-SC-REGION5 (maxWeight = 1000kg so >=80% = 800kg and <80% < 800kg)
    async function createTempTruck(facilityId: string, maxWeightKg: number, label: string) {
      const driverUserId = crypto.randomUUID();
      const driverStaffId = crypto.randomUUID();
      const vehicleId = crypto.randomUUID();
      const tagId = crypto.randomBytes(3).toString('hex');
      await prisma.user.create({
        data: {
          id: driverUserId,
          username: `e2e_34p_${label}_${uniqueSuffix}_${tagId}`,
          passwordHash: 'noop',
          status: UserStatus.ACTIVE,
          roleId: shipperRole.id,
        },
      });
      await prisma.staff.create({
        data: {
          id: driverStaffId,
          userId: driverUserId,
          employeeCode: `E2E-34P-${label}-${tagId}`,
          fullName: `Driver 34P ${label}`,
          phone: `09${Math.floor(10000000 + Math.random() * 89999999)}`,
          email: `e2e_34p_${label}_${tagId}@test.local`,
          citizenId: `079${Math.floor(100000000 + Math.random() * 899999999)}`,
          position: 'Tài xế Test 34 Tỉnh',
          assignedFacilityId: facilityId,
          driverLicenseNumber: `GPLX-34P-${tagId}`,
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
          vehicleCode: `VEH-34P-${tagId}`,
          plateNumber: `51D-${tagId.toUpperCase()}`,
          vehicleTypeId: truckType.id,
          assignedFacilityId: facilityId,
          maxWeight: maxWeightKg,
          maxVolume: 30,
          isRefrigerated: false,
          operatingStatus: VehicleOperatingStatus.ACTIVE,
        },
      });
      await prisma.driverVehicleAssignment.create({
        data: { driverId: driverStaffId, vehicleId, assignedFrom: new Date(), isActive: true },
      });
      createdFleets.push({ driverUserId, driverStaffId, vehicleId });
      return { driverUserId };
    }

    const linehaulErrors: string[] = [];

    // Mark KB4 orders PICKED_UP and simulate arrived at FAC-SC-REGION5 (currentFacilityId = null -> AT_HUB/assign)
    const p1Orders = validTrueOrdersForFlow.filter((o) => o.row.scenario === 'KB4_P1');
    const p2aOrders = validTrueOrdersForFlow.filter((o) => o.row.scenario === 'KB4_P2A');
    const p2bOrders = validTrueOrdersForFlow.filter((o) => o.row.scenario === 'KB4_P2B');

    // Test Case 4 Part 1 (>=80% truck): Region 2 orders (Hà Nội, Hải Phòng, Hưng Yên, Ninh Bình = 4 orders * 100kg = 400kg, use truck maxWeight = 450kg -> 88.9% >= 80%)
    const p1Reg2Orders = p1Orders.filter((o) => o.trueRegionId === 2);
    const p1Reg1Orders = p1Orders.filter((o) => o.trueRegionId === 1);

    await prisma.order.updateMany({
      where: { id: { in: [...p1Orders, ...p2aOrders, ...p2bOrders].map((o) => o.orderId) } },
      data: { status: OrderStatus.AT_HUB },
    });

    // Place all KB4 orders at FAC-SC-REGION5 & sort into zones
    const totesP1Reg2 = new Set<string>();
    const totesP1Reg1 = new Set<string>();
    const totesP2aReg2 = new Set<string>();
    const totesP2bReg4 = new Set<string>();
    const totesP2bReg3 = new Set<string>();

    for (const o of p1Reg2Orders) {
      const scan = await orderService.assignPackageToZone(o.orderId, scRegion5.id, staffSc5);
      if (scan.isException) {
        linehaulErrors.push(`[PART1_REG2_PACK_EXCEPTION] ${o.orderCode}: ${JSON.stringify((scan as any).exception)}`);
      } else {
        touchedToteIds.add(scan.toteId);
        totesP1Reg2.add(scan.toteCode);
      }
    }
    for (const o of p1Reg1Orders) {
      const scan = await orderService.assignPackageToZone(o.orderId, scRegion5.id, staffSc5);
      if (scan.isException) {
        linehaulErrors.push(`[PART1_REG1_PACK_EXCEPTION] ${o.orderCode}: ${JSON.stringify((scan as any).exception)}`);
      } else {
        touchedToteIds.add(scan.toteId);
        totesP1Reg1.add(scan.toteCode);
      }
    }
    log(`[PART1] FAC-SC-REGION5 split 16 Northern orders into: Reg2 totes=${Array.from(totesP1Reg2).join(',')} | Reg1 totes=${Array.from(totesP1Reg1).join(',')}`);
    if (totesP1Reg1.size > 0 && totesP1Reg2.size > 0) {
      assumptionDiffs.push(
        `[KB4_P1 SPLIT] User mong muốn 16 tỉnh phía Bắc đi chung 1 chuyến thẳng Miền Nam -> Miền Bắc >=80%, nhưng DB tách làm 2 tuyến SC riêng: Region 2 Hà Nội (${p1Reg2Orders.length} đơn: HN, HP, HY, NB) và Region 1 Thái Nguyên (${p1Reg1Orders.length} đơn: Bắc Ninh, Quảng Ninh, Tuyên Quang, Lào Cai, Thái Nguyên, Phú Thọ, Cao Bằng, Lạng Sơn, Lai Châu, Điện Biên, Sơn La) -> 2 sọt khác đích không thể xếp chung 1 chuyến xe!`
      );
    }

    // Load & dispatch Reg2 >=80% truck (compute exact ~85% target vehicle capacity from tote goods + tare)
    for (const tc of totesP1Reg2) {
      await orderService.sealToteBag(tc);
    }
    const p1ToteRows = await prisma.toteBag.findMany({
      where: { toteCode: { in: Array.from(totesP1Reg2) } },
      select: { currentWeightKg: true, tareWeightKg: true },
    });
    const p1TotalGrossKg = p1ToteRows.reduce(
      (sum, t) => sum + Number(t.currentWeightKg || 0) + Number(t.tareWeightKg || 0),
      0
    );
    const truckP1 = await createTempTruck(scRegion5.id, Math.max(50, Math.round((p1TotalGrossKg / 0.85) * 10) / 10), 'P1');
    let p1ShipmentId: string | null = null;
    for (const tc of totesP1Reg2) {
      const loadRes = await shipmentService.loadToteIntoShipment(truckP1.driverUserId, tc);
      p1ShipmentId = loadRes.shipmentId;
      createdShipmentIds.add(loadRes.shipmentId);
      if (loadRes.routeId) createdRouteIds.add(loadRes.routeId);
    }
    const dispP1 = await shipmentService.updateShipmentStatus(p1ShipmentId!, staffSc5, {
      status: ShipmentStatus.IN_TRANSIT,
      confirmUnderload: false,
    } as any);
    if ((dispP1 as any).requiresUnderloadConfirm) {
      linehaulErrors.push(`[PART1_UNDERLOAD] Truck >=80% unexpectedly asked requiresUnderloadConfirm: ${(dispP1 as any).message}`);
    } else {
      log(`[PART1_DISPATCH] >=80% direct truck dispatched OK: consolidatedAdded=${(dispP1 as any).consolidatedAdded}, intermediate=${(dispP1 as any).intermediateFacilityName || 'NONE'}`);
      if ((dispP1 as any).consolidatedAdded) {
        linehaulErrors.push(`[PART1_UNEXPECTED_MIDSTOP] Truck >=80% added intermediate stop ${(dispP1 as any).intermediateFacilityName}`);
      }
    }

    // Complete P1 shipment cleanly
    if (!(dispP1 as any).requiresUnderloadConfirm) {
      await shipmentService.updateShipmentStatus(p1ShipmentId!, staffSc2, { status: ShipmentStatus.AT_HUB } as any);
    }

    // -------------------------------------------------------------------------
    // PART 2B + 2A (< 80% Miền Nam -> Miền Trung -> Miền Bắc consolidation test)
    // -------------------------------------------------------------------------
    for (const o of p2aOrders) {
      const scan = await orderService.assignPackageToZone(o.orderId, scRegion5.id, staffSc5);
      if (!scan.isException) {
        touchedToteIds.add(scan.toteId);
        if (o.trueRegionId === 2) totesP2aReg2.add(scan.toteCode);
      }
    }
    for (const o of p2bOrders) {
      const scan = await orderService.assignPackageToZone(o.orderId, scRegion5.id, staffSc5);
      if (!scan.isException) {
        touchedToteIds.add(scan.toteId);
        if (o.trueRegionId === 4) totesP2bReg4.add(scan.toteCode);
        if (o.trueRegionId === 3) totesP2bReg3.add(scan.toteCode);
      }
    }

    const truckP2 = await createTempTruck(scRegion5.id, 100, 'P2'); // 2A Reg2 orders = 5*10kg = 50kg -> 50% (< 80%)
    for (const tc of totesP2aReg2) {
      await orderService.sealToteBag(tc);
    }
    for (const tc of totesP2bReg4) {
      await orderService.sealToteBag(tc);
    }
    for (const tc of totesP2bReg3) {
      await orderService.sealToteBag(tc);
    }

    let p2ShipmentId: string | null = null;
    for (const tc of totesP2aReg2) {
      const loadRes = await shipmentService.loadToteIntoShipment(truckP2.driverUserId, tc);
      p2ShipmentId = loadRes.shipmentId;
      createdShipmentIds.add(loadRes.shipmentId);
      if (loadRes.routeId) createdRouteIds.add(loadRes.routeId);
    }

    // Method 2A guard check: loading a 2B tote (FAC-SC-REGION4) onto the Northbound truck (FAC-SC-REGION2) MUST be blocked with TOTE_DESTINATION_MISMATCH
    const sample2bTote = Array.from(totesP2bReg4)[0] || Array.from(totesP2bReg3)[0];
    if (sample2bTote) {
      let blockedCrossDirection = false;
      try {
        await shipmentService.loadToteIntoShipment(truckP2.driverUserId, sample2bTote);
      } catch (err: any) {
        blockedCrossDirection = true;
        log(`[METHOD_2A_GUARD_OK] Correctly blocked mixing 2B Central tote (${sample2bTote}) onto Northbound truck: ${err.message}`);
      }
      if (!blockedCrossDirection) {
        linehaulErrors.push(`[METHOD_2A_GUARD_FAIL] Expected TOTE_DESTINATION_MISMATCH when loading ${sample2bTote} onto Northbound truck`);
      }
    }

    // Method 2A dedicated Central (2B) truck: FAC-SC-REGION5 -> FAC-SC-REGION4 -> Đà Nẵng staff CAN scan AT_HUB cleanly
    if (totesP2bReg4.size > 0) {
      const staffSc4For2B = (await findFacilityStaff(scRegion4.id))!;
      const reg4TotesArr = Array.from(totesP2bReg4);
      const reg4ToteRows = await prisma.toteBag.findMany({
        where: { toteCode: { in: reg4TotesArr } },
        select: { currentWeightKg: true, tareWeightKg: true },
      });
      const reg4Gross = reg4ToteRows.reduce((sum, t) => sum + Number(t.currentWeightKg || 0) + Number(t.tareWeightKg || 0), 0);
      const truck2B = await createTempTruck(scRegion5.id, Math.max(50, Math.round((reg4Gross / 0.85) * 10) / 10), 'P2B_DN');
      let ship2BId: string | null = null;
      for (const tc of reg4TotesArr) {
        const res = await shipmentService.loadToteIntoShipment(truck2B.driverUserId, tc);
        ship2BId = res.shipmentId;
        createdShipmentIds.add(res.shipmentId);
        if (res.routeId) createdRouteIds.add(res.routeId);
      }
      await shipmentService.updateShipmentStatus(ship2BId!, staffSc5, { status: ShipmentStatus.IN_TRANSIT, confirmUnderload: true } as any);
      await shipmentService.updateShipmentStatus(ship2BId!, staffSc4For2B, { status: ShipmentStatus.AT_HUB } as any);
      const ship2BAfter = await prisma.shipment.findUnique({ where: { id: ship2BId! }, select: { status: true } });
      if (ship2BAfter?.status !== ShipmentStatus.AT_HUB) {
        linehaulErrors.push(`[METHOD_2A_2B_INBOUND_FAIL] Expected 2B shipment at Đà Nẵng AT_HUB, got ${ship2BAfter?.status}`);
      } else {
        log(`[METHOD_2A_2B_OK] Dedicated 2B truck FAC-SC-REGION5 -> FAC-SC-REGION4 arrived & Đà Nẵng scanned AT_HUB cleanly.`);
      }
    }

    // Dispatch <80% Northbound truck WITHOUT confirm first (expect 409/requiresUnderloadConfirm), then WITH confirmUnderload: true
    const preCheckP2 = await shipmentService.updateShipmentStatus(p2ShipmentId!, staffSc5, {
      status: ShipmentStatus.IN_TRANSIT,
      confirmUnderload: false,
    } as any);
    if (!(preCheckP2 as any).requiresUnderloadConfirm) {
      linehaulErrors.push(`[PART2_NO_UNDERLOAD_PROMPT] Truck <80% did NOT trigger requiresUnderloadConfirm!`);
    }

    const dispP2 = await shipmentService.updateShipmentStatus(p2ShipmentId!, staffSc5, {
      status: ShipmentStatus.IN_TRANSIT,
      confirmUnderload: true,
    } as any);

    const p2ShipRow = p2ShipmentId
      ? await prisma.shipment.findUnique({ where: { id: p2ShipmentId }, select: { routeId: true } })
      : null;
    const p2RouteStops = p2ShipRow?.routeId
      ? await prisma.routeStop.findMany({
          where: { routeId: p2ShipRow.routeId },
          include: { facility: true },
          orderBy: { sequence: 'asc' },
        })
      : [];
    log(
      `[PART2_DISPATCH] <80% truck dispatched: consolidatedAdded=${(dispP2 as any).consolidatedAdded}, intermediate=${(dispP2 as any).intermediateFacilityName || 'NONE'}, stops=[${p2RouteStops.map((s) => `${s.sequence}:${s.stopType}:${s.facility?.facilityCode}`).join(' -> ')}]`
    );

    // Inspect whether any intermediate stop for Central (REGION4/REGION3) was added when there are NO pre-sealed totes at REGION4/REGION3 vs WITH sealed tote!
    if (!(dispP2 as any).consolidatedAdded) {
      linehaulErrors.push(
        `[KB4_P2_NO_MIDSTOP_WHEN_EMPTY] Khi chưa có sọt hàng SEALED sẵn tại Miền Trung (Đà Nẵng/Huế) đi đúng đích Hà Nội (FAC-SC-REGION2), xe <80% đi thẳng không ghé Miền Trung.`
      );
    }

    // Complete P2 outbound shipment first, then test WITH a SEALED tote waiting at FAC-SC-REGION4 (Đà Nẵng -> Hà Nội FAC-SC-REGION2)
    await shipmentService.updateShipmentStatus(p2ShipmentId!, staffSc2, { status: ShipmentStatus.AT_HUB } as any);

    const p2bReg4Order = p2bOrders.find((o) => o.trueRegionId === 4);
    const p2aReg2SecondTestOrder = p2aOrders.find((o) => o.trueRegionId === 2);
    if (p2bReg4Order && p2aReg2SecondTestOrder) {
      const staffSc4 = (await findFacilityStaff(scRegion4.id))!;
      const waitHnOrder = await orderService.createOrder(customer.userId, ['CUSTOMER'], {
        serviceCode: 'STANDARD',
        pickupType: PickupType.PICKUP,
        pickupAddress: {
          addressLine1: '105 Nguyễn Văn Linh (MIDSTOP-WAIT)',
          ward: 'Phường Hải Châu',
          province: 'Đà Nẵng',
          wardCode: p2bReg4Order.trueWardCode,
          latitude: 16.06,
          longitude: 108.22,
        },
        deliveryAddress: {
          addressLine1: '52 Phố Huế (MIDSTOP-WAIT)',
          ward: 'Phường Hoàn Kiếm',
          province: 'Hà Nội',
          wardCode: p2aReg2SecondTestOrder.trueWardCode,
          latitude: 21.02,
          longitude: 105.85,
        },
        senderContact: { fullName: 'Midstop Shop DN', phone: '0901000099' },
        receiverContact: { fullName: 'Midstop Receiver HN', phone: '0902000099' },
        feePayer: FeePayer.SENDER,
        shippingPaymentTiming: ShippingPaymentTiming.ON_PICKUP,
        paymentMethod: PaymentMethod.CASH,
        packages: [{ weight: 10.0, length: 30, width: 25, height: 20, storageType: 'NORMAL', description: 'Midstop Waiting HN' }],
      });
      createdOrderIds.push(waitHnOrder.id);
      if (waitHnOrder.pickupAddressId) createdAddressIds.push(waitHnOrder.pickupAddressId);
      if (waitHnOrder.deliveryAddressId) createdAddressIds.push(waitHnOrder.deliveryAddressId);

      await prisma.order.update({ where: { id: waitHnOrder.id }, data: { status: OrderStatus.AT_HUB } });
      const waitScan = await orderService.assignPackageToZone(waitHnOrder.id, scRegion4.id, staffSc4);
      if (!waitScan.isException) {
        touchedToteIds.add(waitScan.toteId);
        await orderService.sealToteBag(waitScan.toteCode);

        const northCarryOrder = await orderService.createOrder(customer.userId, ['CUSTOMER'], {
          serviceCode: 'STANDARD',
          pickupType: PickupType.PICKUP,
          pickupAddress: {
            addressLine1: '97 Man Thiện (CARRY-UNDERLOAD)',
            ward: 'Phường Tăng Nhơn Phú',
            province: 'TP. Hồ Chí Minh',
            wardCode: '26842',
            latitude: 10.848,
            longitude: 106.787,
          },
          deliveryAddress: {
            addressLine1: '52 Phố Huế (CARRY-UNDERLOAD)',
            ward: 'Phường Hoàn Kiếm',
            province: 'Hà Nội',
            wardCode: p2aReg2SecondTestOrder.trueWardCode,
            latitude: 21.02,
            longitude: 105.85,
          },
          senderContact: { fullName: 'South Carry Shop', phone: '0901000088' },
          receiverContact: { fullName: 'North Carry Dest', phone: '0902000088' },
          feePayer: FeePayer.SENDER,
          shippingPaymentTiming: ShippingPaymentTiming.ON_PICKUP,
          paymentMethod: PaymentMethod.CASH,
          packages: [{ weight: 10.0, length: 30, width: 25, height: 20, storageType: 'NORMAL', description: 'South->North Underload' }],
        });
        createdOrderIds.push(northCarryOrder.id);
        if (northCarryOrder.pickupAddressId) createdAddressIds.push(northCarryOrder.pickupAddressId);
        if (northCarryOrder.deliveryAddressId) createdAddressIds.push(northCarryOrder.deliveryAddressId);

        await prisma.order.update({ where: { id: northCarryOrder.id }, data: { status: OrderStatus.AT_HUB } });
        const southScan = await orderService.assignPackageToZone(northCarryOrder.id, scRegion5.id, staffSc5);
        if (!southScan.isException) {
          touchedToteIds.add(southScan.toteId);
          await orderService.sealToteBag(southScan.toteCode);

          const truckMid = await createTempTruck(scRegion5.id, 100, 'MID');
          const loadMid = await shipmentService.loadToteIntoShipment(truckMid.driverUserId, southScan.toteCode);
          createdShipmentIds.add(loadMid.shipmentId);
          if (loadMid.routeId) createdRouteIds.add(loadMid.routeId);

          const dispMid = await shipmentService.updateShipmentStatus(loadMid.shipmentId, staffSc5, {
            status: ShipmentStatus.IN_TRANSIT,
            confirmUnderload: true,
          } as any);
          const midShip = await prisma.shipment.findUnique({ where: { id: loadMid.shipmentId }, select: { routeId: true } });
          const midStops = midShip?.routeId
            ? await prisma.routeStop.findMany({ where: { routeId: midShip.routeId }, include: { facility: true }, orderBy: { sequence: 'asc' } })
            : [];
          log(
            `[PART2_WITH_WAITING_TOTE_AT_SC4] consolidatedAdded=${(dispMid as any).consolidatedAdded}, intermediate=${(dispMid as any).intermediateFacilityName || 'NONE'}, stops=[${midStops.map((s) => `${s.sequence}:${s.stopType}:${s.facility?.facilityCode}`).join(' -> ')}]`
          );
          if (!(dispMid as any).consolidatedAdded) {
            linehaulErrors.push(
              `[KB4_P2_MIDSTOP_FAILED] Có sọt SEALED đợi tại FAC-SC-REGION4 (Đà Nẵng -> Hà Nội) nhưng xe <80% từ FAC-SC-REGION5 -> FAC-SC-REGION2 KHÔNG ghé gom!`
            );
          } else {
            // Verify Method 2A intermediate stop scan at Đà Nẵng (AT_HUB arrival + IN_TRANSIT pickup dispatch with auto-load -> Hà Nội AT_HUB)
            await shipmentService.updateShipmentStatus(loadMid.shipmentId, staffSc4, { status: ShipmentStatus.AT_HUB } as any);
            const dispMidContinue = await shipmentService.updateShipmentStatus(loadMid.shipmentId, staffSc4, {
              status: ShipmentStatus.IN_TRANSIT,
              confirmUnderload: true,
            } as any);
            const autoLoadedCodes: string[] = (dispMidContinue as any).autoLoadLoadedToteCodes || [];
            log(`[PART2_SC4_PICKUP_CONTINUE] Đà Nẵng scanned AT_HUB -> IN_TRANSIT OK, autoLoaded=${JSON.stringify(autoLoadedCodes)}`);
            if (!autoLoadedCodes.includes(waitScan.toteCode)) {
              linehaulErrors.push(`[PART2_AUTOLOAD_MISSING] Expected intermediate pickup at Đà Nẵng to auto-load ${waitScan.toteCode}, got ${JSON.stringify(autoLoadedCodes)}`);
            }
            await shipmentService.updateShipmentStatus(loadMid.shipmentId, staffSc2, { status: ShipmentStatus.AT_HUB } as any);
          }
        }
      }
    }

    // Summary report
    log('\n================================================================================');
    log('AUDIT SUMMARY');
    log(`Total rows audited: ${SCENARIO_ROWS.length}`);
    log(`Missing Ward / WARD_STATION in DB: ${missingWardStationBugs.length}`);
    log(`resolveAddressDetails mismatches (without wardCode): ${addressBugs.length}`);
    log(`OrderService.createOrder dest mismatches (without wardCode): ${createOrderRawBugs.length}`);
    log(`6-Region vs Prompt Assumption diffs: ${assumptionDiffs.length}`);
    log(`Sorting Center Zone matching bugs: ${zoneMatchBugs.length}`);
    log(`Linehaul / <80% Consolidation notes/errors: ${linehaulErrors.length}`);
    log('================================================================================');

    if (missingWardStationBugs.length) {
      log('\n[LIST: MISSING WARD / WARD_STATION]');
      missingWardStationBugs.forEach((b) => log(`  - ${b}`));
    }
    if (addressBugs.length) {
      log('\n[LIST: ADDRESS RESOLVER BUGS (NO wardCode)]');
      addressBugs.forEach((b) => log(`  - ${b}`));
    }
    if (createOrderRawBugs.length) {
      log('\n[LIST: CREATE ORDER DEST FACILITY BUGS (NO wardCode)]');
      createOrderRawBugs.forEach((b) => log(`  - ${b}`));
    }
    if (assumptionDiffs.length) {
      log('\n[LIST: ASSUMPTION VS ACTUAL 6-REGION ROUTING DIFFS]');
      assumptionDiffs.forEach((b) => log(`  - ${b}`));
    }
    if (zoneMatchBugs.length) {
      log('\n[LIST: SORTING CENTER ZONE MATCHING BUGS]');
      zoneMatchBugs.forEach((b) => log(`  - ${b}`));
    }
    if (linehaulErrors.length) {
      log('\n[LIST: LINEHAUL / PART 2 (<80%) ISSUES]');
      linehaulErrors.forEach((b) => log(`  - ${b}`));
    }

    assert.equal(SCENARIO_ROWS.length, 72);
    assert.equal(missingWardStationBugs.length, 0, `Unexpected missing wards: ${missingWardStationBugs.join('; ')}`);
    assert.equal(addressBugs.length, 0, `Unexpected resolveAddressDetails mismatches: ${addressBugs.join('; ')}`);
    assert.equal(createOrderRawBugs.length, 0, `Unexpected createOrder dest mismatches: ${createOrderRawBugs.join('; ')}`);
    assert.equal(zoneMatchBugs.length, 0, `Unexpected zone matching bugs: ${zoneMatchBugs.join('; ')}`);
    assert.equal(linehaulErrors.length, 0, `Unexpected linehaul errors: ${linehaulErrors.join('; ')}`);
  });
});
