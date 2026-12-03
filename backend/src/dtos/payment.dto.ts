import {
  IsNotEmpty,
  IsString,
  IsOptional,
  IsEnum,
  IsNumber,
  IsIn,
  Min,
  IsUUID,
} from 'class-validator';
import { TransactionType, RefundReason } from '@prisma/client';

export type ZaloPayInitiatedBy = 'CUSTOMER' | 'DRIVER_AT_PICKUP';

export class CreateZaloPayOrderDto {
  @IsNotEmpty({ message: 'orderId không được để trống (UUID hoặc mã đơn hàng orderCode)' })
  @IsString({ message: 'orderId phải là chuỗi' })
  orderId!: string;

  @IsNotEmpty({ message: 'transactionType không được để trống' })
  @IsEnum(TransactionType, {
    message: 'transactionType phải là PREPAY_SHIPPING hoặc COD_COLLECTION',
  })
  transactionType!: TransactionType;

  @IsOptional()
  @IsString({ message: 'description phải là chuỗi' })
  description?: string;

  @IsOptional()
  @IsNumber({}, { message: 'amount phải là số' })
  @Min(1000, { message: 'Số tiền thanh toán tối thiểu là 1.000 VND' })
  amount?: number;

  @IsOptional()
  @IsIn(['CUSTOMER', 'DRIVER_AT_PICKUP'], {
    message: 'initiatedBy phải là CUSTOMER hoặc DRIVER_AT_PICKUP',
  })
  initiatedBy?: ZaloPayInitiatedBy;
}

export class ZaloPayCallbackDto {
  @IsNotEmpty({ message: 'data không được để trống' })
  @IsString({ message: 'data phải là chuỗi JSON string' })
  data!: string;

  @IsNotEmpty({ message: 'mac không được để trống' })
  @IsString({ message: 'mac phải là chuỗi hex chữ ký số' })
  mac!: string;

  @IsOptional()
  @IsNumber({}, { message: 'type phải là số' })
  type?: number;
}

export class RefundZaloPayDto {
  @IsNotEmpty({ message: 'paymentTransactionId không được để trống' })
  @IsUUID('4', { message: 'paymentTransactionId phải là UUID hợp lệ' })
  paymentTransactionId!: string;

  @IsNotEmpty({ message: 'amount không được để trống' })
  @IsNumber({}, { message: 'amount phải là số' })
  @Min(1000, { message: 'Số tiền hoàn tối thiểu là 1.000 VND' })
  amount!: number;

  @IsNotEmpty({ message: 'reasonCode không được để trống' })
  @IsEnum(RefundReason, {
    message: 'reasonCode phải là một trong các giá trị: CANCELLED_ORDER, OVERPAID, DAMAGED_GOODS, RETURN_TO_SENDER, SYSTEM_ERROR, OTHER',
  })
  reasonCode!: RefundReason;

  @IsOptional()
  @IsString({ message: 'reason phải là chuỗi' })
  reason?: string;
}
