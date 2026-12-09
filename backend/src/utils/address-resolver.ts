import { prisma } from '../config/prisma';

interface AddressInput {
  addressLine1: string;
  addressLine2?: string;
  ward: string;
  province: string;
  country?: string;
  wardCode?: string;
}

export async function resolveAddressDetails(dto: AddressInput) {
  let resolvedWard = dto.ward;
  let resolvedProvince = dto.province;
  let wardCodeVal: string | null = dto.wardCode || null;

  if (dto.wardCode) {
    const wardData = await prisma.ward.findUnique({
      where: { code: dto.wardCode },
      include: { province: true },
    });
    if (wardData) {
      resolvedWard = wardData.fullName || wardData.name;
      resolvedProvince = wardData.province ? (wardData.province.fullName || wardData.province.name) : dto.province;
      wardCodeVal = wardData.code;
    }
  }

  if (!wardCodeVal && dto.ward) {
    const cleanWard = dto.ward.replace(/^(phường|xã|thị trấn|p\.|x\.)\s+/i, '').trim();
    const noUnitWard = cleanWard.replace(/\s+[a-z0-9]$/i, '').trim();

    let wardData = await prisma.ward.findFirst({
      where: {
        OR: [
          { fullName: { contains: cleanWard, mode: 'insensitive' } },
          { name: { contains: cleanWard, mode: 'insensitive' } },
        ],
      },
      include: { province: true },
    });
    if (!wardData && noUnitWard && noUnitWard !== cleanWard) {
      wardData = await prisma.ward.findFirst({
        where: {
          OR: [
            { fullName: { contains: noUnitWard, mode: 'insensitive' } },
            { name: { contains: noUnitWard, mode: 'insensitive' } },
          ],
        },
        include: { province: true },
      });
    }
    if (wardData) {
      resolvedWard = wardData.fullName || wardData.name;
      resolvedProvince = wardData.province ? (wardData.province.fullName || wardData.province.name) : dto.province;
      wardCodeVal = wardData.code;
    }
  }

  return {
    ward: resolvedWard,
    province: resolvedProvince,
    wardCode: wardCodeVal,
  };
}
