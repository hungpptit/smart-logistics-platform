import {
  IsString,
  IsNumber,
  IsOptional,
  IsEnum,
  IsArray,
  IsUUID,
  IsDateString,
  Min,
  Max,
  IsNotEmpty,
} from 'class-validator';
import { Type } from 'class-transformer';
import { RemittanceStatus } from '@prisma/client';

export class CollectCodDto {
  @IsOptional()
  @IsNumber({}, { message: 'Số tiền thực thu phải là một số hợp lệ' })
  @Min(0, { message: 'Số tiền thực thu không được nhỏ hơn 0' })
  @Type(() => Number)
  actualAmount?: number;

  @IsOptional()
  @IsString({ message: 'Ghi chú phải là chuỗi ký tự' })
  note?: string;

  @IsOptional()
  @IsNumber({}, { message: 'Vĩ độ xác thực phải là số thực' })
  @Type(() => Number)
  verifiedLatitude?: number;

  @IsOptional()
  @IsNumber({}, { message: 'Kinh độ xác thực phải là số thực' })
  @Type(() => Number)
  verifiedLongitude?: number;

  @IsOptional()
  @IsString({ message: 'Đường dẫn ảnh bằng chứng (POD) phải là chuỗi ký tự' })
  fileUrl?: string;
}

export class CreateRemittanceDto {
  @IsOptional()
  @IsArray({ message: 'Danh sách ID đơn hàng phải là một mảng' })
  @IsUUID('4', { each: true, message: 'Mỗi ID đơn hàng phải có định dạng UUID v4' })
  orderIds?: string[];

  @IsOptional()
  @IsString({ message: 'Ghi chú phiếu nộp tiền phải là chuỗi ký tự' })
  note?: string;
}

export class ConfirmRemittanceDto {
  @IsNotEmpty({ message: 'Số tiền thực nhận không được để trống' })
  @IsNumber({}, { message: 'Số tiền thực nhận phải là một số hợp lệ' })
  @Min(0, { message: 'Số tiền thực nhận không được nhỏ hơn 0' })
  @Type(() => Number)
  actualAmount!: number;

  @IsOptional()
  @IsString({ message: 'Ghi chú phải là chuỗi ký tự' })
  note?: string;
}

export class RejectRemittanceDto {
  @IsNotEmpty({ message: 'Bắt buộc phải có lý do từ chối phiếu nộp tiền' })
  @IsString({ message: 'Lý do từ chối phải là chuỗi ký tự' })
  rejectReason!: string;
}

export class GetRemittancesQueryDto {
  @IsOptional()
  @IsEnum(RemittanceStatus, { message: 'Trạng thái phiếu nộp tiền không hợp lệ' })
  status?: RemittanceStatus;

  @IsOptional()
  @IsUUID('4', { message: 'ID tài xế phải là UUID v4' })
  shipperId?: string;

  @IsOptional()
  @IsUUID('4', { message: 'ID bưu cục phải là UUID v4' })
  facilityId?: string;

  @IsOptional()
  @IsDateString({}, { message: 'Ngày bắt đầu phải đúng định dạng ISO 8601' })
  fromDate?: string;

  @IsOptional()
  @IsDateString({}, { message: 'Ngày kết thúc phải đúng định dạng ISO 8601' })
  toDate?: string;

  @IsOptional()
  @Type(() => Number)
  @Min(1, { message: 'Trang phải lớn hơn hoặc bằng 1' })
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @Min(1, { message: 'Số lượng phần tử mỗi trang phải lớn hơn 0' })
  @Max(100, { message: 'Số lượng phần tử mỗi trang tối đa là 100' })
  limit?: number = 20;
}

export class CodReportQueryDto {
  @IsOptional()
  @IsDateString({}, { message: 'Ngày bắt đầu phải đúng định dạng ISO 8601' })
  fromDate?: string;

  @IsOptional()
  @IsDateString({}, { message: 'Ngày kết thúc phải đúng định dạng ISO 8601' })
  toDate?: string;

  @IsOptional()
  @IsUUID('4', { message: 'ID bưu cục phải là UUID v4' })
  facilityId?: string;
}
