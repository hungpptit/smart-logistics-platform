import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  BankAccountVerificationStatus,
  ShopSettlementStatus,
} from '@prisma/client';

export class UpsertBankAccountDto {
  @IsOptional()
  @IsUUID('4', { message: 'ID tài khoản ngân hàng không hợp lệ' })
  id?: string;

  @IsNotEmpty({ message: 'Vui lòng nhập mã ngân hàng (VD: VCB, TCB, MB)' })
  @IsString({ message: 'Mã ngân hàng phải là chuỗi ký tự' })
  bankCode!: string;

  @IsNotEmpty({ message: 'Vui lòng nhập tên ngân hàng' })
  @IsString({ message: 'Tên ngân hàng phải là chuỗi ký tự' })
  bankName!: string;

  @IsNotEmpty({ message: 'Vui lòng nhập số tài khoản ngân hàng' })
  @IsString({ message: 'Số tài khoản ngân hàng phải là chuỗi ký tự' })
  accountNumber!: string;

  @IsNotEmpty({ message: 'Vui lòng nhập tên chủ tài khoản' })
  @IsString({ message: 'Tên chủ tài khoản phải là chuỗi ký tự' })
  accountHolder!: string;

  @IsOptional()
  @IsString({ message: 'Tên chi nhánh phải là chuỗi ký tự' })
  branchName?: string;

  @IsOptional()
  @IsBoolean({ message: 'isDefault phải là kiểu boolean' })
  isDefault?: boolean;
}

export class VerifyBankAccountDto {
  @IsNotEmpty({ message: 'Trạng thái duyệt không được để trống' })
  @IsEnum(BankAccountVerificationStatus, {
    message: 'Trạng thái duyệt chỉ nhận VERIFIED hoặc REJECTED',
  })
  status!: BankAccountVerificationStatus;

  @IsOptional()
  @IsString({ message: 'Lý do từ chối phải là chuỗi ký tự' })
  rejectReason?: string;
}

export class ReadyToSettleQueryDto {
  @IsOptional()
  @IsUUID('4', { message: 'ID khách hàng phải là UUID v4' })
  customerId?: string;

  @IsOptional()
  @Type(() => Number)
  @Min(0, { message: 'Số ngày chờ khiếu nại phải >= 0' })
  @Max(30, { message: 'Số ngày chờ khiếu nại tối đa 30 ngày' })
  holdingDays?: number;
}

export class CreateShopSettlementDto {
  @IsNotEmpty({ message: 'Thiếu ID Shop / Khách hàng cần đối soát' })
  @IsUUID('4', { message: 'ID khách hàng phải là UUID v4' })
  customerId!: string;

  @IsOptional()
  @IsUUID('4', { message: 'ID tài khoản ngân hàng phải là UUID v4' })
  bankAccountId?: string;

  @IsOptional()
  @IsArray({ message: 'Danh sách đơn hàng phải là mảng' })
  @IsUUID('4', { each: true, message: 'Mỗi ID thanh toán đơn hàng phải là UUID v4' })
  orderPaymentIds?: string[];

  @IsOptional()
  @Type(() => Number)
  @IsNumber({}, { message: 'Số tiền điều chỉnh phải là số' })
  adjustmentAmount?: number;

  @IsOptional()
  @Type(() => Number)
  @Min(0, { message: 'Số ngày chờ khiếu nại phải >= 0' })
  @Max(30, { message: 'Số ngày chờ khiếu nại tối đa 30 ngày' })
  holdingDays?: number;

  @IsOptional()
  @IsString({ message: 'Ghi chú phải là chuỗi ký tự' })
  note?: string;
}

export class ConfirmSettlementPaidDto {
  @IsNotEmpty({ message: 'Bắt buộc nhập mã giao dịch / UNC chuyển khoản ngân hàng' })
  @IsString({ message: 'Mã giao dịch ngân hàng phải là chuỗi ký tự' })
  bankTransferRef!: string;

  @IsOptional()
  @IsString({ message: 'Ghi chú phải là chuỗi ký tự' })
  note?: string;
}

export class CancelSettlementDto {
  @IsNotEmpty({ message: 'Bắt buộc nhập lý do hủy đợt đối soát' })
  @IsString({ message: 'Lý do hủy phải là chuỗi ký tự' })
  reason!: string;
}

export class GetSettlementsQueryDto {
  @IsOptional()
  @IsEnum(ShopSettlementStatus, { message: 'Trạng thái đợt đối soát không hợp lệ' })
  status?: ShopSettlementStatus;

  @IsOptional()
  @IsUUID('4', { message: 'ID khách hàng phải là UUID v4' })
  customerId?: string;

  @IsOptional()
  @Type(() => Number)
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @Min(1)
  @Max(100)
  limit?: number = 20;
}
