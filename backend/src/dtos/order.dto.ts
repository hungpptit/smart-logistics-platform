import { IsString, IsOptional, IsUUID, IsEnum, IsNumber, IsBoolean, ValidateNested, IsNotEmpty, IsArray, MaxLength, ValidateIf } from 'class-validator';
import { Type } from 'class-transformer';
import { FeePayer, PaymentMethod, OrderStatus, PickupType, ShippingPaymentTiming, StorageType } from '@prisma/client';

export class OrderAddressDto {
  @IsString({ message: 'Địa chỉ dòng 1 không được để trống' })
  @IsNotEmpty({ message: 'Địa chỉ dòng 1 không được để trống' })
  addressLine1!: string;

  @IsString({ message: 'Địa chỉ dòng 2 phải là một chuỗi ký tự' })
  @IsOptional()
  addressLine2?: string;

  @IsString({ message: 'Phường/Xã không được để trống' })
  @IsNotEmpty({ message: 'Phường/Xã không được để trống' })
  ward!: string;

  @IsString({ message: 'Tỉnh/Thành phố không được để trống' })
  @IsNotEmpty({ message: 'Tỉnh/Thành phố không được để trống' })
  province!: string;

  @IsString({ message: 'Quốc gia phải là một chuỗi ký tự' })
  @IsOptional()
  country?: string;

  @IsNumber({}, { message: 'Vĩ độ phải là một số thực' })
  @IsOptional()
  latitude?: number;

  @IsNumber({}, { message: 'Kinh độ phải là một số thực' })
  @IsOptional()
  longitude?: number;

  @IsString({ message: 'Mã Phường/Xã phải là một chuỗi ký tự' })
  @IsOptional()
  wardCode?: string;
}

export class OrderContactDto {
  @IsString({ message: 'Họ tên liên hệ không được để trống' })
  @IsNotEmpty({ message: 'Họ tên liên hệ không được để trống' })
  fullName!: string;

  @IsString({ message: 'Số điện thoại liên hệ không được để trống' })
  @IsNotEmpty({ message: 'Số điện thoại liên hệ không được để trống' })
  phone!: string;

  @IsString({ message: 'Email liên hệ phải là một chuỗi ký tự' })
  @IsOptional()
  email?: string;
}

export class CreateOrderPackageDto {
  @IsNumber({}, { message: 'Trọng lượng (weight) phải là một số thực' })
  weight!: number;

  @IsNumber({}, { message: 'Chiều dài (length) phải là một số thực' })
  length!: number;

  @IsNumber({}, { message: 'Chiều rộng (width) phải là một số thực' })
  width!: number;

  @IsNumber({}, { message: 'Chiều cao (height) phải là một số thực' })
  height!: number;

  @IsBoolean({ message: 'Trường hàng dễ vỡ (isFragile) phải là Boolean' })
  @IsOptional()
  isFragile?: boolean;

  @IsString({ message: 'Yêu cầu nhiệt độ phải là một chuỗi ký tự' })
  @IsOptional()
  temperatureRequirement?: string;

  @IsEnum(StorageType, { message: 'Loại bảo quản không hợp lệ (FROZEN, FRAGILE hoặc NORMAL)' })
  @IsOptional()
  storageType?: StorageType;

  @IsBoolean({ message: 'Trường giữ thẳng đứng (keepUpright) phải là Boolean' })
  @IsOptional()
  keepUpright?: boolean;

  @IsBoolean({ message: 'Trường đặt trên cùng (placeOnTop) phải là Boolean' })
  @IsOptional()
  placeOnTop?: boolean;

  @IsString({ message: 'Mô tả hàng hóa phải là một chuỗi ký tự' })
  @IsOptional()
  description?: string;

  @IsNumber({}, { message: 'Giá trị khai giá phải là một số thực' })
  @IsOptional()
  declaredValue?: number;

  @IsUUID('4', { message: 'ID loại xe yêu cầu phải là UUID hợp lệ' })
  @IsOptional()
  requiredVehicleTypeId?: string;
}

export class CreateOrderDto {
  @IsUUID('4', { message: 'ID khách hàng phải là UUID hợp lệ' })
  @IsOptional()
  customerId?: string;

  @IsString({ message: 'Mã dịch vụ không được để trống' })
  @IsNotEmpty({ message: 'Mã dịch vụ không được để trống' })
  serviceCode!: string;

  // Địa chỉ lấy hàng (có thể chọn từ Address Book hoặc tạo mới)
  @IsUUID('4', { message: 'ID địa chỉ lấy hàng phải là UUID hợp lệ' })
  @IsOptional()
  pickupAddressId?: string;

  @ValidateNested({ message: 'Thông tin địa chỉ lấy hàng không hợp lệ' })
  @Type(() => OrderAddressDto)
  @IsOptional()
  pickupAddress?: OrderAddressDto;

  // Địa chỉ giao hàng (có thể chọn từ Address Book hoặc tạo mới)
  @IsUUID('4', { message: 'ID địa chỉ giao hàng phải là UUID hợp lệ' })
  @IsOptional()
  deliveryAddressId?: string;

  @ValidateNested({ message: 'Thông tin địa chỉ giao hàng không hợp lệ' })
  @Type(() => OrderAddressDto)
  @IsOptional()
  deliveryAddress?: OrderAddressDto;

  // Thông tin liên hệ
  @ValidateNested({ message: 'Thông tin người gửi không hợp lệ' })
  @Type(() => OrderContactDto)
  @IsOptional()
  senderContact?: OrderContactDto;

  @ValidateNested({ message: 'Thông tin người nhận không hợp lệ' })
  @Type(() => OrderContactDto)
  @IsOptional()
  receiverContact?: OrderContactDto;

  // Thông tin thanh toán và phụ phí
  @IsNumber({}, { message: 'Số tiền COD phải là một số thực' })
  @IsOptional()
  codAmount?: number;

  @IsEnum(FeePayer, { message: 'Người chịu phí không hợp lệ (SENDER hoặc RECEIVER)' })
  feePayer!: FeePayer;

  @IsEnum(ShippingPaymentTiming, {
    message: 'Thời điểm thanh toán cước không hợp lệ (PREPAID, ON_PICKUP hoặc ON_DELIVERY)',
  })
  @IsOptional()
  shippingPaymentTiming?: ShippingPaymentTiming;

  @IsEnum(PaymentMethod, { message: 'Phương thức thanh toán không hợp lệ' })
  paymentMethod!: PaymentMethod;

  @IsEnum(PickupType, { message: 'Hình thức gửi hàng không hợp lệ (PICKUP hoặc DROP_OFF)' })
  @IsOptional()
  pickupType?: PickupType;

  @IsString({ message: 'Lịch hẹn lấy hàng phải là một chuỗi ký tự ISO Date' })
  @IsOptional()
  scheduledPickupAt?: string;

  // Danh sách gói hàng/kiện hàng
  @IsArray({ message: 'Danh sách gói hàng phải là một mảng' })
  @ValidateNested({ each: true, message: 'Kiện hàng không hợp lệ' })
  @Type(() => CreateOrderPackageDto)
  packages!: CreateOrderPackageDto[];
}

export class UpdateOrderStatusDto {
  @IsEnum(OrderStatus, { message: 'Trạng thái đơn hàng không hợp lệ' })
  status!: OrderStatus;

  @IsString({ message: 'Lý do thay đổi trạng thái phải là một chuỗi ký tự' })
  @IsOptional()
  reason?: string;

  @IsOptional()
  @IsString({ message: 'Lịch hẹn lấy hàng phải là chuỗi thời gian ISO hợp lệ' })
  scheduledPickupAt?: string;

  @IsOptional()
  @IsNumber({}, { message: 'Số tiền COD thực thu phải là số' })
  actualCodCollected?: number;

  @IsOptional()
  @IsString({ message: 'Ghi chú thu tiền COD phải là một chuỗi ký tự' })
  codCollectionNote?: string;

  @IsOptional()
  @IsNumber({}, { message: 'Số tiền cước thực thu phải là số' })
  actualShippingCollected?: number;

  @IsOptional()
  @IsString({ message: 'Ghi chú thu tiền cước phải là một chuỗi ký tự' })
  shippingCollectionNote?: string;

  @IsOptional()
  @IsNumber({}, { message: 'Số tiền cước hoàn Hỏa tốc thực thu phải là số' })
  actualExpressReturnCollected?: number;

  @IsOptional()
  @IsString({ message: 'Ghi chú thu tiền cước hoàn Hỏa tốc phải là một chuỗi ký tự' })
  expressReturnCollectionNote?: string;

  @IsOptional()
  @IsString({ message: 'URL chứng từ POD phải là một chuỗi ký tự' })
  fileUrl?: string;

  @IsOptional()
  @IsString({ message: 'Mã OTP xác nhận nhận hoàn phải là chuỗi ký tự' })
  returnOtp?: string;

  @IsOptional()
  @IsNumber({}, { message: 'Vĩ độ xác thực phải là số thực' })
  @Type(() => Number)
  verifiedLatitude?: number;

  @IsOptional()
  @IsNumber({}, { message: 'Kinh độ xác thực phải là số thực' })
  @Type(() => Number)
  verifiedLongitude?: number;

  @IsOptional()
  @IsString({ message: 'requestId phải là một chuỗi ký tự' })
  @MaxLength(120, { message: 'requestId không được vượt quá 120 ký tự' })
  requestId?: string;
}

export class UploadProofPhotoDto {
  @IsString({ message: 'Dữ liệu ảnh phải là chuỗi base64 hợp lệ' })
  @IsNotEmpty({ message: 'Vui lòng cung cấp ảnh chụp bằng chứng' })
  imageBase64!: string;
}

export class DeleteProofPhotoDto {
  @IsString({ message: 'publicId ảnh phải là một chuỗi ký tự' })
  @IsNotEmpty({ message: 'Vui lòng cung cấp publicId của ảnh cần xóa' })
  @MaxLength(255, { message: 'publicId không được vượt quá 255 ký tự' })
  publicId!: string;

  @IsOptional()
  @IsString({ message: 'fileUrl phải là một chuỗi ký tự' })
  @MaxLength(500, { message: 'fileUrl không được vượt quá 500 ký tự' })
  fileUrl?: string;
}

export class ManualRefundOrderDto {
  @IsString({ message: 'Kênh hoàn tiền phải là chuỗi ký tự' })
  @IsNotEmpty({ message: 'Vui lòng chọn hình thức hoàn tiền thủ công (CASH / BANK_TRANSFER / OTHER)' })
  refundChannel!: 'CASH' | 'BANK_TRANSFER' | 'OTHER';

  @IsOptional()
  @IsNumber({}, { message: 'Số tiền hoàn phải là số' })
  @Type(() => Number)
  amount?: number;

  @IsOptional()
  @IsString({ message: 'Mã tham chiếu chứng từ phải là chuỗi ký tự' })
  @MaxLength(100, { message: 'Mã tham chiếu tối đa 100 ký tự' })
  referenceCode?: string;

  @IsString({ message: 'Lý do hoàn tiền phải là chuỗi ký tự' })
  @IsNotEmpty({ message: 'Vui lòng nhập lý do hoàn tiền thủ công' })
  @MaxLength(500, { message: 'Lý do tối đa 500 ký tự' })
  reason!: string;
}

export class UpdateOrderPackageDto {
  @IsNumber({}, { message: 'Trọng lượng (weight) phải là một số thực' })
  @IsOptional()
  weight?: number;

  @IsNumber({}, { message: 'Chiều dài (length) phải là một số thực' })
  @IsOptional()
  length?: number;

  @IsNumber({}, { message: 'Chiều rộng (width) phải là một số thực' })
  @IsOptional()
  width?: number;

  @IsNumber({}, { message: 'Chiều cao (height) phải là một số thực' })
  @IsOptional()
  height?: number;

  @IsBoolean({ message: 'Trường hàng dễ vỡ (isFragile) phải là Boolean' })
  @IsOptional()
  isFragile?: boolean;

  @IsString({ message: 'Yêu cầu nhiệt độ phải là một chuỗi ký tự' })
  @IsOptional()
  temperatureRequirement?: string;

  @IsEnum(StorageType, { message: 'Loại bảo quản không hợp lệ (FROZEN, FRAGILE hoặc NORMAL)' })
  @IsOptional()
  storageType?: StorageType;

  @IsBoolean({ message: 'Trường giữ thẳng đứng (keepUpright) phải là Boolean' })
  @IsOptional()
  keepUpright?: boolean;

  @IsBoolean({ message: 'Trường đặt trên cùng (placeOnTop) phải là Boolean' })
  @IsOptional()
  placeOnTop?: boolean;

  @IsString({ message: 'Mô tả hàng hóa phải là một chuỗi ký tự' })
  @IsOptional()
  description?: string;

  @IsNumber({}, { message: 'Giá trị khai giá phải là một số thực' })
  @IsOptional()
  declaredValue?: number;

  @IsUUID('4', { message: 'Loại xe yêu cầu phải là UUID hợp lệ' })
  @IsOptional()
  requiredVehicleTypeId?: string;
}

export class UpdateOrderDto {
  @IsString({ message: 'Mã dịch vụ phải là chuỗi ký tự' })
  @IsOptional()
  serviceCode?: string;

  @IsUUID('4', { message: 'ID địa chỉ lấy hàng phải là UUID hợp lệ' })
  @IsOptional()
  pickupAddressId?: string;

  @ValidateNested({ message: 'Thông tin địa chỉ lấy hàng không hợp lệ' })
  @Type(() => OrderAddressDto)
  @IsOptional()
  pickupAddress?: OrderAddressDto;

  @IsUUID('4', { message: 'ID địa chỉ giao hàng phải là UUID hợp lệ' })
  @IsOptional()
  deliveryAddressId?: string;

  @ValidateNested({ message: 'Thông tin địa chỉ giao hàng không hợp lệ' })
  @Type(() => OrderAddressDto)
  @IsOptional()
  deliveryAddress?: OrderAddressDto;

  @ValidateNested({ message: 'Thông tin người gửi không hợp lệ' })
  @Type(() => OrderContactDto)
  @IsOptional()
  senderContact?: OrderContactDto;

  @ValidateNested({ message: 'Thông tin người nhận không hợp lệ' })
  @Type(() => OrderContactDto)
  @IsOptional()
  receiverContact?: OrderContactDto;

  @IsNumber({}, { message: 'Số tiền COD phải là một số thực' })
  @IsOptional()
  codAmount?: number;

  @IsEnum(FeePayer, { message: 'Người chịu phí không hợp lệ (SENDER hoặc RECEIVER)' })
  @IsOptional()
  feePayer?: FeePayer;

  @IsEnum(ShippingPaymentTiming, {
    message: 'Thời điểm thanh toán cước không hợp lệ (PREPAID, ON_PICKUP hoặc ON_DELIVERY)',
  })
  @IsOptional()
  shippingPaymentTiming?: ShippingPaymentTiming;

  @IsEnum(PaymentMethod, { message: 'Phương thức thanh toán không hợp lệ' })
  @IsOptional()
  paymentMethod?: PaymentMethod;

  @IsEnum(PickupType, { message: 'Hình thức gửi hàng không hợp lệ (PICKUP hoặc DROP_OFF)' })
  @IsOptional()
  pickupType?: PickupType;

  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsString({ message: 'Lịch hẹn lấy hàng phải là một chuỗi ký tự ISO Date' })
  @IsOptional()
  scheduledPickupAt?: string | null;

  @IsArray({ message: 'Danh sách gói hàng phải là một mảng' })
  @ValidateNested({ each: true, message: 'Kiện hàng không hợp lệ' })
  @Type(() => UpdateOrderPackageDto)
  @IsOptional()
  packages?: UpdateOrderPackageDto[];
}
