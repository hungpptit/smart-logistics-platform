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
  scenario: 'KB1' | 'KB2' | 'KB3' | 'KB4_P1' | 'KB4_P2A' | 'KB4_P2B';
  idx: number;
  senderCode: 'H1' | 'H2' | 'H3' | 'H4' | 'H5';
  deliveryStreet: string;
  deliveryWard: string;
  deliveryProvince: string;
}

const SENDERS: Record<'H1' | 'H2' | 'H3' | 'H4' | 'H5', { street: string; ward: string; province: string }> = {
  H1: { street: '61 Đình Phong Phú', ward: 'Phường Tăng Nhơn Phú', province: 'TP. Hồ Chí Minh' },
  H2: { street: '14/2 Lê Văn Việt', ward: 'Phường Tăng Nhơn Phú', province: 'TP. Hồ Chí Minh' },
  H3: { street: '203 Man Thiện', ward: 'Phường Tăng Nhơn Phú', province: 'TP. Hồ Chí Minh' },
  H4: { street: '9 Đường số 8', ward: 'Phường Tăng Nhơn Phú', province: 'TP. Hồ Chí Minh' },
  H5: { street: '77 Lã Xuân Oai', ward: 'Phường Tăng Nhơn Phú', province: 'TP. Hồ Chí Minh' },
};

const SCENARIO_ROWS: ScenarioRow[] = [
  // Kịch bản 1: Cùng phường (11 đơn)
  { scenario: 'KB1', idx: 1, senderCode: 'H1', deliveryStreet: '188 Lê Văn Việt', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 2, senderCode: 'H2', deliveryStreet: '52 Đình Phong Phú', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 3, senderCode: 'H3', deliveryStreet: 'Hẻm 45 Lã Xuân Oai', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 4, senderCode: 'H4', deliveryStreet: '30 Man Thiện', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 5, senderCode: 'H5', deliveryStreet: '6 Đường số 12', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 6, senderCode: 'H1', deliveryStreet: '415 Lê Văn Việt', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 7, senderCode: 'H2', deliveryStreet: '22/5 Dương Đình Hội', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 8, senderCode: 'H3', deliveryStreet: '140 Lã Xuân Oai', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 9, senderCode: 'H4', deliveryStreet: 'Hẻm 88 Man Thiện', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 10, senderCode: 'H5', deliveryStreet: '95 Nguyễn Duy Trinh', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB1', idx: 11, senderCode: 'H1', deliveryStreet: '3 Đường số 5', deliveryWard: 'Phường Tăng Nhơn Phú', deliveryProvince: 'TP. Hồ Chí Minh' },

  // Kịch bản 2: Khác phường/xã, cùng TP. Hồ Chí Minh (13 đơn)
  { scenario: 'KB2', idx: 1, senderCode: 'H1', deliveryStreet: '27 Võ Văn Ngân', deliveryWard: 'Phường Thủ Đức', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 2, senderCode: 'H2', deliveryStreet: '64 Nguyễn Thị Minh Khai', deliveryWard: 'Phường Sài Gòn', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 3, senderCode: 'H3', deliveryStreet: '310 Lê Quang Định', deliveryWard: 'Phường Bình Lợi Trung', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 4, senderCode: 'H4', deliveryStreet: '18 Tân Kỳ Tân Quý', deliveryWard: 'Phường Tân Sơn Nhì', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 5, senderCode: 'H5', deliveryStreet: '99 Nguyễn Thị Thập', deliveryWard: 'Phường Tân Mỹ', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 6, senderCode: 'H1', deliveryStreet: '145 Hoàng Văn Thụ', deliveryWard: 'Phường Phú Nhuận', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 7, senderCode: 'H2', deliveryStreet: '56 Đại lộ Bình Dương', deliveryWard: 'Phường Thủ Dầu Một', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 8, senderCode: 'H3', deliveryStreet: '12 Lý Thường Kiệt', deliveryWard: 'Phường Dĩ An', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 9, senderCode: 'H4', deliveryStreet: '71 Thích Quảng Đức', deliveryWard: 'Phường Bến Cát', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 10, senderCode: 'H5', deliveryStreet: '8 Võ Thị Sáu', deliveryWard: 'Phường Bà Rịa', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 11, senderCode: 'H1', deliveryStreet: '33 Hạ Long', deliveryWard: 'Phường Tam Thắng', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 12, senderCode: 'H2', deliveryStreet: 'Khu phố 3', deliveryWard: 'Xã Bình Chánh', deliveryProvince: 'TP. Hồ Chí Minh' },
  { scenario: 'KB2', idx: 13, senderCode: 'H3', deliveryStreet: '21 Rừng Sác', deliveryWard: 'Xã Cần Giờ', deliveryProvince: 'TP. Hồ Chí Minh' },

  // Kịch bản 3: Cùng miền, khác tỉnh (19 đơn)
  { scenario: 'KB3', idx: 1, senderCode: 'H1', deliveryStreet: '45 Lý Thường Kiệt', deliveryWard: 'Phường Long Hoa', deliveryProvince: 'Tây Ninh' },
  { scenario: 'KB3', idx: 2, senderCode: 'H2', deliveryStreet: '112 Quốc lộ 22', deliveryWard: 'Xã Trảng Bàng', deliveryProvince: 'Tây Ninh' },
  { scenario: 'KB3', idx: 3, senderCode: 'H3', deliveryStreet: '19 Hùng Vương', deliveryWard: 'Phường Long An', deliveryProvince: 'Tây Ninh' },
  { scenario: 'KB3', idx: 4, senderCode: 'H4', deliveryStreet: '230 Võ Thị Sáu', deliveryWard: 'Phường Trảng Dài', deliveryProvince: 'Đồng Nai' },
  { scenario: 'KB3', idx: 5, senderCode: 'H5', deliveryStreet: '58 Hà Huy Giáp', deliveryWard: 'Phường Hố Nai', deliveryProvince: 'Đồng Nai' },
  { scenario: 'KB3', idx: 6, senderCode: 'H1', deliveryStreet: '7 Hùng Vương', deliveryWard: 'Phường Long Khánh', deliveryProvince: 'Đồng Nai' },
  { scenario: 'KB3', idx: 7, senderCode: 'H2', deliveryStreet: '36 Quốc lộ 13', deliveryWard: 'Phường Bình Long', deliveryProvince: 'Đồng Nai' },
  { scenario: 'KB3', idx: 8, senderCode: 'H3', deliveryStreet: '84 Mậu Thân', deliveryWard: 'Phường Ninh Kiều', deliveryProvince: 'Cần Thơ' },
  { scenario: 'KB3', idx: 9, senderCode: 'H4', deliveryStreet: '15 Nguyễn Văn Linh', deliveryWard: 'Phường Sóc Trăng', deliveryProvince: 'Cần Thơ' },
  { scenario: 'KB3', idx: 10, senderCode: 'H5', deliveryStreet: '62 Trần Hưng Đạo', deliveryWard: 'Phường Vị Thanh', deliveryProvince: 'Cần Thơ' },
  { scenario: 'KB3', idx: 11, senderCode: 'H1', deliveryStreet: '29 Đoàn Hoàng Minh', deliveryWard: 'Phường Bến Tre', deliveryProvince: 'Vĩnh Long' },
  { scenario: 'KB3', idx: 12, senderCode: 'H2', deliveryStreet: '140 Nguyễn Thị Minh Khai', deliveryWard: 'Phường Trà Vinh', deliveryProvince: 'Vĩnh Long' },
  { scenario: 'KB3', idx: 13, senderCode: 'H3', deliveryStreet: '51 Nguyễn Trãi', deliveryWard: 'Phường Mỹ Tho', deliveryProvince: 'Đồng Tháp' },
  { scenario: 'KB3', idx: 14, senderCode: 'H4', deliveryStreet: '17 Nguyễn Sinh Sắc', deliveryWard: 'Phường Sa Đéc', deliveryProvince: 'Đồng Tháp' },
  { scenario: 'KB3', idx: 15, senderCode: 'H5', deliveryStreet: '93 Hùng Vương', deliveryWard: 'Phường Bạc Liêu', deliveryProvince: 'Cà Mau' },
  { scenario: 'KB3', idx: 16, senderCode: 'H1', deliveryStreet: '24 Phan Ngọc Hiển', deliveryWard: 'Phường An Xuyên', deliveryProvince: 'Cà Mau' },
  { scenario: 'KB3', idx: 17, senderCode: 'H2', deliveryStreet: '38 Nguyễn Trung Trực', deliveryWard: 'Phường Rạch Giá', deliveryProvince: 'An Giang' },
  { scenario: 'KB3', idx: 18, senderCode: 'H3', deliveryStreet: '6 Trần Hưng Đạo', deliveryWard: 'Đặc khu Phú Quốc', deliveryProvince: 'An Giang' },
  { scenario: 'KB3', idx: 19, senderCode: 'H4', deliveryStreet: '70 Lê Lợi', deliveryWard: 'Phường Châu Đốc', deliveryProvince: 'An Giang' },

  // Kịch bản 4 Phần 1: Đi thẳng Miền Nam -> Miền Bắc (22 đơn)
  { scenario: 'KB4_P1', idx: 1, senderCode: 'H1', deliveryStreet: '22 Láng Hạ', deliveryWard: 'Phường Láng', deliveryProvince: 'Hà Nội' },
  { scenario: 'KB4_P1', idx: 2, senderCode: 'H2', deliveryStreet: 'Ngõ 105 Xuân Đỉnh', deliveryWard: 'Phường Xuân Đỉnh', deliveryProvince: 'Hà Nội' },
  { scenario: 'KB4_P1', idx: 3, senderCode: 'H3', deliveryStreet: '48 Nguyễn Văn Linh', deliveryWard: 'Phường Long Biên', deliveryProvince: 'Hà Nội' },
  { scenario: 'KB4_P1', idx: 4, senderCode: 'H4', deliveryStreet: '137 Lạch Tray', deliveryWard: 'Phường Ngô Quyền', deliveryProvince: 'Hải Phòng' },
  { scenario: 'KB4_P1', idx: 5, senderCode: 'H5', deliveryStreet: '29 Quang Trung', deliveryWard: 'Phường Hải Dương', deliveryProvince: 'Hải Phòng' },
  { scenario: 'KB4_P1', idx: 6, senderCode: 'H1', deliveryStreet: '11 Trần Phú', deliveryWard: 'Phường Cẩm Phả', deliveryProvince: 'Quảng Ninh' },
  { scenario: 'KB4_P1', idx: 7, senderCode: 'H2', deliveryStreet: '63 Ngô Gia Tự', deliveryWard: 'Phường Từ Sơn', deliveryProvince: 'Bắc Ninh' },
  { scenario: 'KB4_P1', idx: 8, senderCode: 'H3', deliveryStreet: '40 Hoàng Văn Thụ', deliveryWard: 'Phường Bắc Giang', deliveryProvince: 'Bắc Ninh' },
  { scenario: 'KB4_P1', idx: 9, senderCode: 'H4', deliveryStreet: '18 Lê Đại Hành', deliveryWard: 'Phường Thái Bình', deliveryProvince: 'Hưng Yên' },
  { scenario: 'KB4_P1', idx: 10, senderCode: 'H5', deliveryStreet: '75 Trường Chinh', deliveryWard: 'Phường Phố Hiến', deliveryProvince: 'Hưng Yên' },
  { scenario: 'KB4_P1', idx: 11, senderCode: 'H1', deliveryStreet: '52 Trần Hưng Đạo', deliveryWard: 'Phường Nam Định', deliveryProvince: 'Ninh Bình' },
  { scenario: 'KB4_P1', idx: 12, senderCode: 'H2', deliveryStreet: '9 Lê Lợi', deliveryWard: 'Phường Phủ Lý', deliveryProvince: 'Ninh Bình' },
  { scenario: 'KB4_P1', idx: 13, senderCode: 'H3', deliveryStreet: '34 Trần Hưng Đạo', deliveryWard: 'Phường Nông Tiến', deliveryProvince: 'Tuyên Quang' },
  { scenario: 'KB4_P1', idx: 14, senderCode: 'H4', deliveryStreet: '87 Nguyễn Tất Thành', deliveryWard: 'Phường Yên Bái', deliveryProvince: 'Lào Cai' },
  { scenario: 'KB4_P1', idx: 15, senderCode: 'H5', deliveryStreet: '16 Cách Mạng Tháng 8', deliveryWard: 'Phường Gia Sàng', deliveryProvince: 'Thái Nguyên' },
  { scenario: 'KB4_P1', idx: 16, senderCode: 'H1', deliveryStreet: '26 Hùng Vương', deliveryWard: 'Phường Vĩnh Phúc', deliveryProvince: 'Phú Thọ' },
  { scenario: 'KB4_P1', idx: 17, senderCode: 'H2', deliveryStreet: '13 Đinh Tiên Hoàng', deliveryWard: 'Phường Hòa Bình', deliveryProvince: 'Phú Thọ' },
  { scenario: 'KB4_P1', idx: 18, senderCode: 'H3', deliveryStreet: '5 Pác Bó', deliveryWard: 'Phường Nùng Trí Cao', deliveryProvince: 'Cao Bằng' },
  { scenario: 'KB4_P1', idx: 19, senderCode: 'H4', deliveryStreet: '28 Lê Lợi', deliveryWard: 'Phường Đông Kinh', deliveryProvince: 'Lạng Sơn' },
  { scenario: 'KB4_P1', idx: 20, senderCode: 'H5', deliveryStreet: '41 Trần Phú', deliveryWard: 'Phường Đoàn Kết', deliveryProvince: 'Lai Châu' },
  { scenario: 'KB4_P1', idx: 21, senderCode: 'H1', deliveryStreet: '10 Trần Đăng Ninh', deliveryWard: 'Phường Mường Thanh', deliveryProvince: 'Điện Biên' },
  { scenario: 'KB4_P1', idx: 22, senderCode: 'H2', deliveryStreet: '66 Tô Hiệu', deliveryWard: 'Phường Chiềng Cơi', deliveryProvince: 'Sơn La' },

  // Kịch bản 4 Phần 2A: Nhận ở Miền Bắc (9 đơn)
  { scenario: 'KB4_P2A', idx: 1, senderCode: 'H3', deliveryStreet: '31 Tôn Đức Thắng', deliveryWard: 'Phường Văn Miếu - Quốc Tử Giám', deliveryProvince: 'Hà Nội' },
  { scenario: 'KB4_P2A', idx: 2, senderCode: 'H4', deliveryStreet: '120 Nguyễn Lương Bằng', deliveryWard: 'Phường Kim Liên', deliveryProvince: 'Hà Nội' },
  { scenario: 'KB4_P2A', idx: 3, senderCode: 'H5', deliveryStreet: '45 Lê Hồng Phong', deliveryWard: 'Phường Hải An', deliveryProvince: 'Hải Phòng' },
  { scenario: 'KB4_P2A', idx: 4, senderCode: 'H1', deliveryStreet: '19 Lê Thánh Tông', deliveryWard: 'Phường Uông Bí', deliveryProvince: 'Quảng Ninh' },
  { scenario: 'KB4_P2A', idx: 5, senderCode: 'H2', deliveryStreet: '68 Trần Nhật Duật', deliveryWard: 'Phường Hoa Lư', deliveryProvince: 'Ninh Bình' },
  { scenario: 'KB4_P2A', idx: 6, senderCode: 'H3', deliveryStreet: '14 Hoàng Hoa Thám', deliveryWard: 'Phường Phúc Yên', deliveryProvince: 'Phú Thọ' },
  { scenario: 'KB4_P2A', idx: 7, senderCode: 'H4', deliveryStreet: '83 Minh Khai', deliveryWard: 'Phường Hà Giang 1', deliveryProvince: 'Tuyên Quang' },
  { scenario: 'KB4_P2A', idx: 8, senderCode: 'H5', deliveryStreet: '7 Thống Nhất', deliveryWard: 'Phường Bắc Kạn', deliveryProvince: 'Thái Nguyên' },
  { scenario: 'KB4_P2A', idx: 9, senderCode: 'H1', deliveryStreet: '36 Lê Hồng Phong', deliveryWard: 'Phường Kinh Bắc', deliveryProvince: 'Bắc Ninh' },

  // Kịch bản 4 Phần 2B: Nhận ở Miền Trung và Tây Nguyên (15 đơn)
  { scenario: 'KB4_P2B', idx: 1, senderCode: 'H2', deliveryStreet: '54 Phan Chu Trinh', deliveryWard: 'Phường Hạc Thành', deliveryProvince: 'Thanh Hóa' },
  { scenario: 'KB4_P2B', idx: 2, senderCode: 'H3', deliveryStreet: '28 Nguyễn Sỹ Sách', deliveryWard: 'Phường Trường Vinh', deliveryProvince: 'Nghệ An' },
  { scenario: 'KB4_P2B', idx: 3, senderCode: 'H4', deliveryStreet: '91 Hà Huy Tập', deliveryWard: 'Phường Thành Sen', deliveryProvince: 'Hà Tĩnh' },
  { scenario: 'KB4_P2B', idx: 4, senderCode: 'H5', deliveryStreet: '15 Hữu Nghị', deliveryWard: 'Phường Đồng Hới', deliveryProvince: 'Quảng Trị' },
  { scenario: 'KB4_P2B', idx: 5, senderCode: 'H1', deliveryStreet: '40 Hùng Vương', deliveryWard: 'Phường Phú Xuân', deliveryProvince: 'Huế' },
  { scenario: 'KB4_P2B', idx: 6, senderCode: 'H2', deliveryStreet: '112 Nguyễn Hữu Thọ', deliveryWard: 'Phường Hải Châu', deliveryProvince: 'Đà Nẵng' },
  { scenario: 'KB4_P2B', idx: 7, senderCode: 'H3', deliveryStreet: '8 Trần Hưng Đạo', deliveryWard: 'Phường Hội An', deliveryProvince: 'Đà Nẵng' },
  { scenario: 'KB4_P2B', idx: 8, senderCode: 'H4', deliveryStreet: '73 Hai Bà Trưng', deliveryWard: 'Phường Cẩm Thành', deliveryProvince: 'Quảng Ngãi' },
  { scenario: 'KB4_P2B', idx: 9, senderCode: 'H5', deliveryStreet: '26 Biệt Thự', deliveryWard: 'Phường Nha Trang', deliveryProvince: 'Khánh Hòa' },
  { scenario: 'KB4_P2B', idx: 10, senderCode: 'H1', deliveryStreet: '47 Lê Duẩn', deliveryWard: 'Phường Pleiku', deliveryProvince: 'Gia Lai' },
  { scenario: 'KB4_P2B', idx: 11, senderCode: 'H2', deliveryStreet: '19 Nguyễn Huệ', deliveryWard: 'Phường Quy Nhơn', deliveryProvince: 'Gia Lai' },
  { scenario: 'KB4_P2B', idx: 12, senderCode: 'H3', deliveryStreet: '60 Nguyễn Tất Thành', deliveryWard: 'Phường Buôn Ma Thuột', deliveryProvince: 'Đắk Lắk' },
  { scenario: 'KB4_P2B', idx: 13, senderCode: 'H4', deliveryStreet: '22 Độc Lập', deliveryWard: 'Phường Tuy Hòa', deliveryProvince: 'Đắk Lắk' },
  { scenario: 'KB4_P2B', idx: 14, senderCode: 'H5', deliveryStreet: '35 Trần Phú', deliveryWard: 'Phường Lâm Viên - Đà Lạt', deliveryProvince: 'Lâm Đồng' },
  { scenario: 'KB4_P2B', idx: 15, senderCode: 'H1', deliveryStreet: '12 Nguyễn Tri Phương', deliveryWard: 'Phường 2 Bảo Lộc', deliveryProvince: 'Lâm Đồng' },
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

interface MidStopHop {
  fromCode: string;
  toCode: string;
  stopCodes: string[];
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
  forwardMidStops: MidStopHop[];
  returnMidStops: MidStopHop[];
  shippingFee: number;
}

describe('E2E Full Round-Trip (89 Orders / 34 Provinces): Forward Delivery -> Fail 3x -> Return to Origin', () => {
  const uniqueSuffix = Date.now().toString().slice(-6);
  const logDir = path.resolve(__dirname, '../logs');
  const logFilePath = path.join(logDir, 'new-89-orders-full-return-audit.log');
  const logLines: string[] = [];

  const log = (msg: string) => {
    const line = `[${new Date().toISOString()}] ${msg}`;
    logLines.push(line);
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
  const fleetByFacilityId = new Map<string, { driverUserId: string; driverStaffId: string; vehicleId: string }>();
  const staffByFacilityId = new Map<string, string>();
  const facilityById = new Map<string, { id: string; facilityCode: string; facilityName: string }>();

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

    const geo = (orderService as any).geocodingService;
    origGeocodeFn = geo.geocode.bind(geo);
    geo.geocode = async (addr: string) => {
      const n = stripAccents(addr);
      if (n.includes('tang nhon phu') || n.includes('dinh phong phu') || n.includes('le van viet') || n.includes('man thien') || n.includes('duong so 8') || n.includes('la xuan oai')) {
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
        await prisma.warehouseScan.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
        await prisma.trackingEvent.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
        await prisma.shipmentTransfer.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
        await prisma.shipmentPackage.deleteMany({ where: { shipmentId: { in: shipmentIds } } });
        await prisma.shipment.deleteMany({ where: { id: { in: shipmentIds } } });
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

      for (const fl of fleetByFacilityId.values()) {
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
      console.log(`89-order audit log written to: ${logFilePath}`);
    } catch (err) {
      console.error('Cleanup error:', err);
      fs.writeFileSync(logFilePath, logLines.join('\n') + '\n', 'utf8');
    }
  });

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

  async function getOrCreateTruck(facilityId: string) {
    if (fleetByFacilityId.has(facilityId)) return fleetByFacilityId.get(facilityId)!;
    const driverUserId = crypto.randomUUID();
    const driverStaffId = crypto.randomUUID();
    const vehicleId = crypto.randomUUID();
    const tag = crypto.randomBytes(3).toString('hex');
    await prisma.user.create({
      data: {
        id: driverUserId,
        username: `e2e_89_${uniqueSuffix}_${tag}`,
        passwordHash: 'noop',
        status: UserStatus.ACTIVE,
        roleId: shipperRole.id,
      },
    });
    await prisma.staff.create({
      data: {
        id: driverStaffId,
        userId: driverUserId,
        employeeCode: `DRV89-${tag}`,
        fullName: `Driver 89-${tag}`,
        phone: `09${Math.floor(10000000 + Math.random() * 89999999)}`,
        email: `e2e_89_${tag}@test.local`,
        citizenId: `079${Math.floor(100000000 + Math.random() * 899999999)}`,
        position: 'Tài xế Test 89 Đơn',
        assignedFacilityId: facilityId,
        driverLicenseNumber: `GPLX89-${tag}`,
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
        vehicleCode: `VEH89-${tag}`,
        plateNumber: `51H-${tag.toUpperCase()}`,
        vehicleTypeId: truckType.id,
        assignedFacilityId: facilityId,
        maxWeight: 5000,
        maxVolume: 50,
        isRefrigerated: false,
        operatingStatus: VehicleOperatingStatus.ACTIVE,
      },
    });
    await prisma.driverVehicleAssignment.create({
      data: { driverId: driverStaffId, vehicleId, assignedFrom: new Date(), isActive: true },
    });
    const fleet = { driverUserId, driverStaffId, vehicleId };
    fleetByFacilityId.set(facilityId, fleet);
    return fleet;
  }

  async function findGroundTruth(wardText: string, provinceText: string) {
    const cleanP = normalizeProvinceForCompare(provinceText);
    const cleanW = normalizeWardForCompare(wardText);
    const allProvinces = await prisma.province.findMany();
    const prov = allProvinces.find(
      (p) => normalizeProvinceForCompare(p.name) === cleanP || normalizeProvinceForCompare(p.fullName) === cleanP
    );
    if (!prov) return { prov: null, ward: null, ws: null };
    const wards = await prisma.ward.findMany({ where: { provinceCode: prov.code } });
    const ward =
      wards.find((w) => normalizeWardForCompare(w.name) === cleanW || normalizeWardForCompare(w.fullName) === cleanW) ||
      wards.find((w) => stripAccents(w.fullName).includes(cleanW)) ||
      null;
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

  /**
   * Batched hop-by-hop warehouse & linehaul executor used identically for BOTH
   * the Forward Delivery leg and the Reverse Return leg.
   */
  async function runHopByHopNetwork(
    orders: TrackedOrder[],
    phase: 'FORWARD' | 'RETURN',
    errors: string[]
  ) {
    const remaining = new Map<string, TrackedOrder>(orders.map((o) => [o.orderId, o]));
    let round = 0;

    while (remaining.size > 0 && round < 12) {
      round++;
      // Key: `${currentFacId}|${nextFacId}` -> { fromFacId, toFacId, toteCodes: Set<string>, orderIds: string[] }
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
          // Arrived at target ward station (destination on FORWARD, origin FAC-W-26842 on RETURN)
          const targetFacId = phase === 'FORWARD' ? item.destFacId : item.originFacId;
          if (curFacId !== targetFacId) {
            const curMeta = await getFacilityMeta(curFacId);
            const tgtMeta = await getFacilityMeta(targetFacId);
            errors.push(`[${phase}_EARLY_STOP] ${item.tag} (${item.orderCode}) stopped at ${curMeta.facilityCode} instead of ${tgtMeta.facilityCode}`);
          } else {
            // Pack into final station zone (ZONE-W-LOCAL on FORWARD, ZONE-W-RETURN on RETURN)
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

        // Pack into outbound zone tote at curFacId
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
          const pkgScans = await prisma.warehouseScan.findMany({
            where: { package: { orderId: item.orderId } },
            include: { facility: { select: { facilityCode: true } }, toteBag: { select: { toteCode: true, zoneCode: true, status: true } } },
            orderBy: { scannedAt: 'asc' },
          });
          const histRows = await prisma.orderStatusHistory.findMany({
            where: { orderId: item.orderId },
            orderBy: { createdAt: 'asc' },
          });
          log(`[CRASH_DIAG] phase=${phase} round=${round} tag=${item.tag} order=${item.orderCode} status=${dbOrd.status} curFac=${curMeta.facilityCode} err=${packErr?.message}`);
          log(`[CRASH_DIAG_SCANS] ${pkgScans.map((s) => `${s.facility?.facilityCode}:${s.toteBag?.toteCode || 'GATE_IN'}(${s.toteBag?.status || '-'},${s.scannedAt.toISOString()})`).join(' -> ')}`);
          log(`[CRASH_DIAG_HIST] ${histRows.map((h) => `${h.status}(${h.createdAt.toISOString()})`).join(' -> ')}`);
          throw packErr;
        }
        if (scan.isException) {
          errors.push(`[${phase}_PACK_EXCEPTION] ${item.tag} @${curFacId}: ${JSON.stringify((scan as any).exception)}`);
          remaining.delete(orderId);
          continue;
        }
        if (scan.toteId) touchedToteIds.add(scan.toteId);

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
        const fleet = await getOrCreateTruck(batch.fromFacId);

        const toteArr = Array.from(batch.toteCodes);
        let shipmentId: string | null = null;

        for (const tc of toteArr) {
          const curTote = await prisma.toteBag.findUnique({ where: { toteCode: tc }, select: { status: true } });
          if (curTote?.status === 'LOADED') {
            log(`  -> [AUTO_LOAD_HITCH] Tote ${tc} already auto-loaded onto an earlier passing truck to ${toMeta.facilityCode}`);
            continue;
          }
          if (curTote?.status === 'OPEN') {
            await orderService.sealToteBag(tc);
          }
          const loadRes = await shipmentService.loadToteIntoShipment(fleet.driverUserId, tc);
          shipmentId = loadRes.shipmentId;
          createdShipmentIds.add(loadRes.shipmentId);
          if (loadRes.routeId) createdRouteIds.add(loadRes.routeId);
        }

        if (!shipmentId) {
          continue;
        }

        // Dispatch & immediately arrive at next hub
        await shipmentService.updateShipmentStatus(shipmentId!, fromStaff, {
          status: ShipmentStatus.IN_TRANSIT,
          confirmUnderload: true,
        } as any);

        // If <80% mid-route consolidation automatically inserted a midstop (Method 2A PICKUP),
        // simulate stopping/continuing through any intermediate PICKUP stops so destination AT_HUB is unblocked!
        const shipRow = await prisma.shipment.findUnique({
          where: { id: shipmentId! },
          select: { routeId: true },
        });
        if (shipRow?.routeId) {
          const midPickupStops = await prisma.routeStop.findMany({
            where: {
              routeId: shipRow.routeId,
              stopType: 'PICKUP',
              sequence: { gte: 2 },
              facilityId: { notIn: [batch.fromFacId, batch.toFacId] },
              status: { not: 'DEPARTED' },
            },
            orderBy: { sequence: 'asc' },
          });
          for (const ms of midPickupStops) {
            if (!ms.facilityId) continue;
            const msStaff = await getFacilityStaffUserId(ms.facilityId);
            await shipmentService.updateShipmentStatus(shipmentId!, msStaff, {
              status: ShipmentStatus.AT_HUB,
            } as any);
            await shipmentService.updateShipmentStatus(shipmentId!, msStaff, {
              status: ShipmentStatus.IN_TRANSIT,
              confirmUnderload: true,
            } as any);
          }

          if (midPickupStops.length > 0) {
            const stopCodes: string[] = [];
            for (const ms of midPickupStops) {
              if (!ms.facilityId) continue;
              const msMeta = await getFacilityMeta(ms.facilityId);
              assert.ok(
                msMeta.facilityCode.startsWith('FAC-SC-REGION'),
                `Unexpected mid-route pickup stop ${msMeta.facilityCode} on leg ${fromMeta.facilityCode} -> ${toMeta.facilityCode}`
              );
              stopCodes.push(msMeta.facilityCode);
            }
            if (stopCodes.length > 0) {
              const hop: MidStopHop = {
                fromCode: fromMeta.facilityCode,
                toCode: toMeta.facilityCode,
                stopCodes,
              };
              for (const oid of batch.orderIds) {
                const tracked = remaining.get(oid) || orders.find((o) => o.orderId === oid);
                if (tracked) {
                  if (phase === 'FORWARD') tracked.forwardMidStops.push(hop);
                  else tracked.returnMidStops.push(hop);
                }
              }
              log(
                `  -> [${phase}_MID_CONSOLIDATION] ${fromMeta.facilityCode} -> [${stopCodes.join(' -> ')}] -> ${toMeta.facilityCode} (truck <80% load)`
              );
            }
          }
        }

        await shipmentService.updateShipmentStatus(shipmentId!, toStaff, {
          status: ShipmentStatus.AT_HUB,
        } as any);

        log(
          `  -> [${phase}] ${fromMeta.facilityCode} -> ${toMeta.facilityCode} | Orders=${batch.orderIds.length} | Totes=${toteArr.length} | OK`
        );
      }
    }

    assert.equal(remaining.size, 0, `[${phase}] Unfinished orders remaining: ${remaining.size}`);
  }

  it('creates all 89 orders across 34 provinces, routes every order to destination, fails 3x, and returns all 89 orders back to origin FAC-W-26842', async () => {
    log('================================================================================');
    log(`E2E 89-ORDER FULL ROUND-TRIP AUDIT (${SCENARIO_ROWS.length} ORDERS / 34 PROVINCES)`);
    log('================================================================================');

    const trackedOrders: TrackedOrder[] = [];
    const errors: string[] = [];
    const distinctFacilities = new Set<string>();
    const distinctProvinces = new Set<string>();

    // =========================================================================
    // PHASE 1: VERIFY & CREATE ALL 89 ORDERS WITHOUT HARDCODING wardCode
    // =========================================================================
    log('\n--- PHASE 1: CREATE ALL 89 ORDERS VIA OrderService.createOrder (NO wardCode) ---');
    for (const row of SCENARIO_ROWS) {
      const sender = SENDERS[row.senderCode];
      const tag = `${row.scenario}#${row.idx}`;
      const truth = await findGroundTruth(row.deliveryWard, row.deliveryProvince);

      if (!truth.prov || !truth.ward || !truth.ws) {
        errors.push(`[ERR_DB_SEED] ${tag} (${row.deliveryWard}, ${row.deliveryProvince}) missing in DB (prov=${truth.prov?.code}, ward=${truth.ward?.code}, ws=${truth.ws?.facilityCode})`);
        log(`[ERR_DB_SEED] ${tag} Missing ward/station`);
        continue;
      }

      const resolvedText = await resolveAddressDetails({
        addressLine1: row.deliveryStreet,
        ward: row.deliveryWard,
        province: row.deliveryProvince,
      });
      if (resolvedText.wardCode !== truth.ward.code) {
        const msg = `[ERR_RESOLVE_ADDR] ${tag} resolved wardCode=${resolvedText.wardCode} (${resolvedText.ward}, ${resolvedText.province}) instead of ${truth.ward.code} (${truth.ward.fullName}, ${truth.prov.name})`;
        errors.push(msg);
        log(msg);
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
        senderContact: { fullName: `Sender ${row.senderCode}`, phone: '0901000001' },
        receiverContact: { fullName: `Receiver ${tag}`, phone: '0902000002' },
        feePayer: FeePayer.SENDER,
        shippingPaymentTiming: ShippingPaymentTiming.ON_PICKUP,
        paymentMethod: PaymentMethod.CASH,
        packages: [
          {
            weight: 1.5,
            length: 25,
            width: 20,
            height: 15,
            storageType: 'NORMAL',
            description: `89-case ${tag}`,
          },
        ],
      });

      createdOrderIds.push(order.id);
      if (order.pickupAddressId) createdAddressIds.push(order.pickupAddressId);
      if (order.deliveryAddressId) createdAddressIds.push(order.deliveryAddressId);

      if (order.destinationFacilityId !== truth.ws.id) {
        const msg = `[ERR_DEST_FAC] ${tag} (${order.orderCode}) assigned dest=${order.destinationFacilityId} instead of ${truth.ws.facilityCode}`;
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
        forwardMidStops: [],
        returnMidStops: [],
        shippingFee: Number(fullPayment?.finalShippingFee ?? order.estimatedShippingFee ?? 0),
      });
    }

    log(`[PHASE 1 SUMMARY] Created=${trackedOrders.length}/89 | Provinces=${distinctProvinces.size}/34 | Pre-check Errors=${errors.length}`);
    assert.equal(trackedOrders.length, 89, `Expected all 89 orders to be created; errors: ${errors.join('; ')}`);
    assert.equal(distinctProvinces.size, 34, 'Must cover all 34 post-merger provinces');

    // Mark all 89 PICKED_UP at origin FAC-W-26842
    await prisma.order.updateMany({
      where: { id: { in: trackedOrders.map((o) => o.orderId) } },
      data: { status: OrderStatus.PICKED_UP },
    });

    // =========================================================================
    // PHASE 2: ROUTE ALL 89 ORDERS FORWARD TO DESTINATION WARD STATIONS
    // =========================================================================
    log('\n--- PHASE 2: FORWARD PIPELINE (ALL 89 ORDERS -> DESTINATION WARD STATIONS) ---');
    await runHopByHopNetwork(trackedOrders, 'FORWARD', errors);

    // =========================================================================
    // PHASE 3: DELIVER ATTEMPT FAILS 3X -> ACTIVATE RETURNING ON ALL 89 ORDERS
    // =========================================================================
    log('\n--- PHASE 3: MARK ALL 89 ORDERS DELIVERY_FAILED x3 -> RETURNING ---');
    for (const item of trackedOrders) {
      const destStaff = await getFacilityStaffUserId(item.destFacId);
      for (let attempt = 1; attempt <= 3; attempt++) {
        await orderService.updateStatus(
          item.orderId,
          { status: OrderStatus.OUT_FOR_DELIVERY, reason: `Giao hàng lần ${attempt} (${item.tag})` },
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
    log(`[PHASE 3 COMPLETE] All 89 orders transitioned cleanly to RETURNING.`);

    // =========================================================================
    // PHASE 4: ROUTE ALL 89 ORDERS BACK VIA REVERSE PIPELINE TO FAC-W-26842
    // =========================================================================
    log('\n--- PHASE 4: REVERSE RETURN PIPELINE (ALL 89 ORDERS -> BACK TO FAC-W-26842) ---');
    await runHopByHopNetwork(trackedOrders, 'RETURN', errors);

    // =========================================================================
    // PHASE 5: CONFIRM RETURNED AT ORIGIN FAC-W-26842 FOR ALL 89 ORDERS & RECONCILE
    // =========================================================================
    log('\n--- PHASE 5: FINALIZE RETURNED AT ORIGIN & FULL PATH RECONCILIATION ---');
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

      // Reconcile actual visited facilities from WarehouseScans!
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

      const injectMidStops = (baseCodes: string[], midHops: MidStopHop[]): string[] => {
        if (midHops.length === 0) return [...baseCodes];
        const out = [...baseCodes];
        for (const hop of midHops) {
          for (let k = 0; k < out.length - 1; k++) {
            if (out[k] === hop.fromCode && out[k + 1] === hop.toCode) {
              out.splice(k + 1, 0, ...hop.stopCodes);
              break;
            }
          }
        }
        return out;
      };

      const expectedForwardExpanded = injectMidStops(item.expectedForwardCodes, item.forwardMidStops);
      const expectedReturnExpanded = injectMidStops(item.expectedReturnCodes, item.returnMidStops);

      const expectedFull =
        expectedForwardExpanded.length === 1
          ? [...expectedForwardExpanded] // KB1: stays at FAC-W-26842
          : [...expectedForwardExpanded, ...expectedReturnExpanded.slice(1)];

      const matched = expectedFull.join(' -> ') === actualSeq.join(' -> ');
      if (!matched) {
        errors.push(`[PATH_MISMATCH] ${item.tag} (${item.orderCode})\n  Expected: ${expectedFull.join(' -> ')}\n  Actual:   ${actualSeq.join(' -> ')}`);
      } else {
        pathMatchCount++;
      }

      log(`[RECONCILE] ${item.tag} (${item.orderCode}) | Path=[${actualSeq.join(' -> ')}] | Status=RETURNED | ReturnFee=${retRes.returnShippingFee} đ | ${matched ? 'MATCH 100%' : 'MISMATCH!'}`);
    }

    log('\n================================================================================');
    log('89-ORDER FULL ROUND-TRIP SUMMARY');
    log(`Total orders tested: ${trackedOrders.length}`);
    log(`Total provinces covered: ${distinctProvinces.size}`);
    log(`Total distinct facilities traversed: ${distinctFacilities.size}`);
    log(`Full Forward+Return Path 100% Match: ${pathMatchCount}/${trackedOrders.length}`);
    log(`Errors: ${errors.length}`);
    if (errors.length > 0) {
      errors.forEach((e) => log(`  - ${e}`));
    }
    log('================================================================================');

    assert.equal(errors.length, 0, `Encountered ${errors.length} error(s):\n${errors.join('\n')}`);
    assert.equal(pathMatchCount, 89);
  });
});
