export interface DefaultFacilityZoneSpec {
  zoneCode: string;
  zoneName: string;
  zoneType: 'RECEIVING' | 'SORTING' | 'SHIPPING' | 'STORAGE' | 'RETURN';
  capacity: number;
}

/**
 * Trả về bộ phân khu kho (FacilityZone) chuẩn theo 3 cấp kho vận.
 */
export function getDefaultZonesForFacility(
  typeCode: string,
  facilityCode: string = '',
  facilityName: string = ''
): DefaultFacilityZoneSpec[] {
  if (typeCode === 'SORTING_CENTER') {
    const isSouth =
      facilityCode.includes('SOUTH') ||
      facilityCode.includes('REGION5') ||
      facilityName.includes('Miền Nam');
    const isRegion2 =
      facilityCode.includes('REGION2') ||
      facilityName.includes('Hà Nội') ||
      facilityName.includes('Sông Hồng');

    if (isSouth) {
      return [
        { zoneCode: 'ZONE-S-UNLOADING', zoneName: 'Sàn Hạ Bãi Xe Tải Container 15 Tấn', zoneType: 'RECEIVING', capacity: 3000 },
        { zoneCode: 'ZONE-S-DISPATCH-HCM', zoneName: 'Khu Xuất Hàng TP. Hồ Chí Minh', zoneType: 'SHIPPING', capacity: 2000 },
        { zoneCode: 'ZONE-S-DISPATCH-BINHDUONG', zoneName: 'Khu Xuất Hàng Bình Dương', zoneType: 'SHIPPING', capacity: 1500 },
        { zoneCode: 'ZONE-S-DISPATCH-DONGNAI', zoneName: 'Khu Xuất Hàng Đồng Nai', zoneType: 'SHIPPING', capacity: 1500 },
        { zoneCode: 'ZONE-S-DISPATCH-TAYNINH', zoneName: 'Khu Xuất Hàng Tây Ninh', zoneType: 'SHIPPING', capacity: 1200 },
        { zoneCode: 'ZONE-S-DISPATCH-VUNGTAU', zoneName: 'Khu Xuất Hàng Bà Rịa - Vũng Tàu', zoneType: 'SHIPPING', capacity: 1200 },
        { zoneCode: 'ZONE-S-NORTH-DISPATCH', zoneName: 'Khu Xuất Hàng Đi Đồng bằng Sông Hồng (Hà Nội)', zoneType: 'SHIPPING', capacity: 2500 },
        { zoneCode: 'ZONE-S-REGION3-NORTH-CENTRAL', zoneName: 'Khu Xuất Hàng Đi Bắc Trung Bộ (Thừa Thiên Huế)', zoneType: 'SHIPPING', capacity: 1500 },
        { zoneCode: 'ZONE-S-CENTRAL-DISPATCH', zoneName: 'Khu Xuất Hàng Đi Nam Trung Bộ & Tây Nguyên (Đà Nẵng)', zoneType: 'SHIPPING', capacity: 2000 },
        { zoneCode: 'ZONE-S-REGION6-MEKONG', zoneName: 'Khu Xuất Hàng Đi Đồng bằng Sông Cửu Long (Cần Thơ)', zoneType: 'SHIPPING', capacity: 2000 },
        { zoneCode: 'ZONE-S-REGION1-NORTH-WEST', zoneName: 'Khu Xuất Hàng Đi Trung du & Miền núi phía Bắc (Thái Nguyên)', zoneType: 'SHIPPING', capacity: 1500 },
        { zoneCode: 'ZONE-S-HOLDING', zoneName: 'Khu Lưu Hàng Tạm Chờ Xe Tải Đêm', zoneType: 'STORAGE', capacity: 1500 },
      ];
    }
    if (isRegion2) {
      return [
        { zoneCode: 'ZONE-N-UNLOADING', zoneName: 'Sàn Hạ Bãi Xe Tải Container 15 Tấn', zoneType: 'RECEIVING', capacity: 3000 },
        { zoneCode: 'ZONE-N-DISPATCH-HANOI', zoneName: 'Khu Xuất Hàng TP. Hà Nội', zoneType: 'SHIPPING', capacity: 2500 },
        { zoneCode: 'ZONE-N-DISPATCH-HAIPHONG', zoneName: 'Khu Xuất Hàng Hải Phòng', zoneType: 'SHIPPING', capacity: 1500 },
        { zoneCode: 'ZONE-N-DISPATCH-QUANGNINH', zoneName: 'Khu Xuất Hàng Quảng Ninh', zoneType: 'SHIPPING', capacity: 1200 },
        { zoneCode: 'ZONE-N-DISPATCH-HAIDUONG', zoneName: 'Khu Xuất Hàng Hải Dương', zoneType: 'SHIPPING', capacity: 1200 },
        { zoneCode: 'ZONE-N-DISPATCH-BACNINH', zoneName: 'Khu Xuất Hàng Bắc Ninh & Nam Định', zoneType: 'SHIPPING', capacity: 1200 },
        { zoneCode: 'ZONE-N-SOUTH-DISPATCH', zoneName: 'Khu Xuất Hàng Đi Đông Nam Bộ (TP. Hồ Chí Minh)', zoneType: 'SHIPPING', capacity: 2500 },
        { zoneCode: 'ZONE-N-REGION4-SOUTH-CENTRAL', zoneName: 'Khu Xuất Hàng Đi Nam Trung Bộ (Đà Nẵng)', zoneType: 'SHIPPING', capacity: 1500 },
        { zoneCode: 'ZONE-N-REGION3-NORTH-CENTRAL', zoneName: 'Khu Xuất Hàng Đi Bắc Trung Bộ (Thừa Thiên Huế)', zoneType: 'SHIPPING', capacity: 1500 },
        { zoneCode: 'ZONE-N-REGION6-MEKONG', zoneName: 'Khu Xuất Hàng Đi Đồng bằng Sông Cửu Long (Cần Thơ)', zoneType: 'SHIPPING', capacity: 1500 },
        { zoneCode: 'ZONE-N-REGION1-NORTH-WEST', zoneName: 'Khu Xuất Hàng Đi Trung du & Miền núi phía Bắc (Thái Nguyên)', zoneType: 'SHIPPING', capacity: 1500 },
        { zoneCode: 'ZONE-N-HOLDING', zoneName: 'Khu Lưu Hàng Tạm Chờ Xe Tải Đêm', zoneType: 'STORAGE', capacity: 1500 },
      ];
    }
    return [
      { zoneCode: 'ZONE-S-UNLOADING', zoneName: 'Sàn Hạ Bãi Xe Tải Container 15 Tấn', zoneType: 'RECEIVING', capacity: 2000 },
      { zoneCode: 'ZONE-S-NORTH-DISPATCH', zoneName: 'Khu Xuất Hàng Tuyến Miền Bắc & Hà Nội', zoneType: 'SHIPPING', capacity: 2000 },
      { zoneCode: 'ZONE-S-CENTRAL-DISPATCH', zoneName: 'Khu Xuất Hàng Tuyến Miền Trung & Đà Nẵng', zoneType: 'SHIPPING', capacity: 2000 },
      { zoneCode: 'ZONE-S-SOUTH-DISPATCH', zoneName: 'Khu Xuất Hàng Tuyến Miền Nam & Miền Tây', zoneType: 'SHIPPING', capacity: 2000 },
      { zoneCode: 'ZONE-S-HOLDING', zoneName: 'Khu Lưu Hàng Tạm Chờ Xe Tải Đêm', zoneType: 'STORAGE', capacity: 1500 },
    ];
  }

  if (typeCode === 'PROVINCIAL_HUB') {
    return [
      { zoneCode: 'ZONE-P-INBOUND', zoneName: 'Bãi Nhập Hàng Xe Tải Bưu Cục Phường', zoneType: 'RECEIVING', capacity: 1000 },
      { zoneCode: 'ZONE-P-INTRA-PROVINCE', zoneName: 'Khu Phân Loại & Chia Tuyến Nội Tỉnh', zoneType: 'SORTING', capacity: 2000 },
      { zoneCode: 'ZONE-P-INTER-HUB', zoneName: 'Khu Xuất Hàng Đi Sorter Trung Tâm / Liên Tỉnh', zoneType: 'SHIPPING', capacity: 1500 },
      { zoneCode: 'ZONE-P-DISTRICT-HOLD', zoneName: 'Khu Xếp Hàng Phân Theo Quận / Huyện', zoneType: 'STORAGE', capacity: 1000 },
    ];
  }

  // Cấp 3: WARD_STATION / LAST_MILE_STATION / MICRO_HUB
  return [
    { zoneCode: 'ZONE-W-REC', zoneName: 'Khu Tiếp Nhận & Bàn Giao Hàng', zoneType: 'RECEIVING', capacity: 500 },
    { zoneCode: 'ZONE-W-LOCAL', zoneName: 'Khu Giao Hàng Nội Phường (Cùng Bưu Cục)', zoneType: 'SORTING', capacity: 800 },
    { zoneCode: 'ZONE-W-PROVINCE-DISPATCH', zoneName: 'Khu Xuất Hàng Đi Kho Tỉnh / TP', zoneType: 'SHIPPING', capacity: 600 },
    { zoneCode: 'ZONE-W-RETURN', zoneName: 'Khu Lưu Kho & Hàng Cho Chuyển Hoàn', zoneType: 'RETURN', capacity: 300 },
  ];
}
