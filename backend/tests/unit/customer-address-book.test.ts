import test from 'node:test';
import assert from 'node:assert/strict';
import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CustomerAddressType } from '@prisma/client';
import { CreateAddressDto } from '../../src/dtos/customer.dto';
import {
  prepareAddAddressData,
  prepareUpdateAddressData,
} from '../../src/utils/customer-address-book.util';

test('CreateAddressDto allows optional latitude/longitude and rejects invalid numeric types', async () => {
  const validWithoutCoords = plainToInstance(CreateAddressDto, {
    addressLine1: '120 Hoàng Quốc Việt',
    ward: 'Phường Nghĩa Đô',
    province: 'Thành phố Hà Nội',
    addressType: CustomerAddressType.HOME,
    wardCode: '00619',
  });
  const errorsValid = await validate(validWithoutCoords);
  assert.equal(errorsValid.length, 0);

  const invalidCoords = plainToInstance(CreateAddressDto, {
    addressLine1: '120 Hoàng Quốc Việt',
    ward: 'Phường Nghĩa Đô',
    province: 'Thành phố Hà Nội',
    addressType: CustomerAddressType.HOME,
    latitude: 'not-a-number' as any,
  });
  const errorsInvalid = await validate(invalidCoords);
  assert.ok(errorsInvalid.length > 0);
});

test('prepareAddAddressData geocodes missing or zero coords and preserves explicit coords from Web', async () => {
  const geocodeCalls: string[] = [];

  const mockResolve = async (dto: any) => ({
    ward: dto.ward,
    province: dto.province,
    wardCode: dto.wardCode ?? '00619',
  });
  const mockGeocode = async (addr: string) => {
    geocodeCalls.push(addr);
    return { latitude: 21.0468, longitude: 105.7924, formattedAddress: addr };
  };

  const createdMobile = await prepareAddAddressData(
    {
      addressLine1: '120 Hoàng Quốc Việt',
      ward: 'Phường Nghĩa Đô',
      province: 'Thành phố Hà Nội',
      wardCode: '00619',
      addressType: CustomerAddressType.HOME,
    },
    { resolveAddress: mockResolve, geocode: mockGeocode }
  );

  assert.equal(geocodeCalls.length, 1);
  assert.ok(geocodeCalls[0].includes('120 Hoàng Quốc Việt'));
  assert.equal(createdMobile.latitude, 21.0468);
  assert.equal(createdMobile.longitude, 105.7924);
  assert.equal(createdMobile.wardCode, '00619');

  // Explicit coordinates provided -> must NOT invoke geocode
  const createdWeb = await prepareAddAddressData(
    {
      addressLine1: '97 Man Thiện',
      ward: 'Phường Tăng Nhơn Phú',
      province: 'Thành phố Hồ Chí Minh',
      wardCode: '26857',
      latitude: 10.848,
      longitude: 106.786,
      addressType: CustomerAddressType.WAREHOUSE,
    },
    { resolveAddress: mockResolve, geocode: mockGeocode }
  );

  assert.equal(geocodeCalls.length, 1);
  assert.equal(createdWeb.latitude, 10.848);
  assert.equal(createdWeb.longitude, 106.786);
});

test('prepareUpdateAddressData preserves wardCode on partial updates and re-geocodes address mutations without coords', async () => {
  let geocodeCount = 0;
  let resolvedWithWardCode: string | undefined;

  const mockResolve = async (dto: any) => {
    resolvedWithWardCode = dto.wardCode;
    return {
      ward: dto.ward,
      province: dto.province,
      wardCode: dto.wardCode || '00000',
    };
  };
  const mockGeocode = async () => {
    geocodeCount++;
    return { latitude: 10.8481, longitude: 106.7865, formattedAddress: '97 Man Thiện' };
  };

  const existing = {
    addressLine1: '120 Hoàng Quốc Việt',
    wardCode: '00619',
    country: 'Vietnam',
    wardName: 'Phường Nghĩa Đô',
    provinceName: 'Thành phố Hà Nội',
  };

  // 1. Partial update (isDefault only) -> wardCode must stay undefined (untouched in DB) & geocode skipped
  const partialUpdate = await prepareUpdateAddressData(
    existing,
    { isDefault: true, contactName: 'Anh Minh' },
    { resolveAddress: mockResolve, geocode: mockGeocode }
  );
  assert.equal(geocodeCount, 0);
  assert.equal(partialUpdate.wardCode, undefined);
  assert.equal(partialUpdate.latitude, undefined);

  // 2. Full address mutation with wardCode -> passes wardCode through & auto-geocodes new coords
  const fullMutation = await prepareUpdateAddressData(
    existing,
    {
      addressLine1: '97 Man Thiện',
      ward: 'Phường Tăng Nhơn Phú',
      province: 'Thành phố Hồ Chí Minh',
      wardCode: '26857',
    },
    { resolveAddress: mockResolve, geocode: mockGeocode }
  );
  assert.equal(geocodeCount, 1);
  assert.equal(resolvedWithWardCode, '26857');
  assert.equal(fullMutation.wardCode, '26857');
  assert.equal(fullMutation.latitude, 10.8481);
  assert.equal(fullMutation.longitude, 106.7865);
});
