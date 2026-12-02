import {
  ArrayNotEmpty,
  IsArray,
  IsNotEmpty,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export class SettingUpdateItemDto {
  @IsString({ message: 'settingKey phải là chuỗi ký tự' })
  @IsNotEmpty({ message: 'settingKey không được để trống' })
  @MaxLength(100, { message: 'settingKey không được vượt quá 100 ký tự' })
  settingKey!: string;

  @IsString({ message: 'settingValue phải là chuỗi ký tự' })
  settingValue!: string;
}

export class UpdateSettingsDto {
  @IsArray({ message: 'Danh sách cấu hình cập nhật phải là một mảng' })
  @ArrayNotEmpty({ message: 'Vui lòng gửi ít nhất một tham số cấu hình cần cập nhật' })
  @ValidateNested({ each: true })
  @Type(() => SettingUpdateItemDto)
  settings!: SettingUpdateItemDto[];
}
