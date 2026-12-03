/**
 * Pure shipping-fee calculation (no I/O) so it can be unit tested and reused
 * by the order flow, the pricing preview API and the AI chat tools.
 *
 * All amounts are whole VND: VND has no minor unit and ZaloPay requires an
 * integer `amount`, so every component is rounded before being summed.
 */
export interface ServiceTariff {
  serviceCode: string;
  basePrice: number;
  freeDistanceKm: number;
  pricePerKm: number;
  freeWeightKg: number;
  pricePerKg: number;
}

export interface FeeInput {
  distanceKm: number;
  totalWeightKg: number;
  isFragile?: boolean;
  codAmount?: number;
}

export interface FeeBreakdown {
  basePrice: number;
  distanceFee: number;
  weightFee: number;
  fragileSurcharge: number;
  shippingFee: number;
  insuranceFee: number;
  totalAmount: number;
}

/** Services billed by distance; others are flat-rate on distance. */
export const DISTANCE_BASED_SERVICES = new Set(['EXPRESS', 'COLD_CHAIN']);
export const FRAGILE_SURCHARGE_VND = 15_000;
export const COD_INSURANCE_RATE = 0.005;
export const COD_INSURANCE_CAP_VND = 50_000;

const toVnd = (value: number): number => Math.round(Number.isFinite(value) ? value : 0);

export function computeShippingFee(tariff: ServiceTariff, input: FeeInput): FeeBreakdown {
  const distanceKm = Math.max(0, input.distanceKm || 0);
  const weightKg = Math.max(0, input.totalWeightKg || 0);
  const codAmount = Math.max(0, input.codAmount || 0);

  const basePrice = toVnd(tariff.basePrice);

  const distanceFee = DISTANCE_BASED_SERVICES.has(tariff.serviceCode)
    ? toVnd(Math.max(0, distanceKm - tariff.freeDistanceKm) * tariff.pricePerKm)
    : 0;

  const weightFee = toVnd(Math.max(0, weightKg - tariff.freeWeightKg) * tariff.pricePerKg);
  const fragileSurcharge = input.isFragile ? FRAGILE_SURCHARGE_VND : 0;
  const insuranceFee = toVnd(Math.min(COD_INSURANCE_CAP_VND, codAmount * COD_INSURANCE_RATE));

  const shippingFee = basePrice + distanceFee + weightFee + fragileSurcharge;

  return {
    basePrice,
    distanceFee,
    weightFee,
    fragileSurcharge,
    shippingFee,
    insuranceFee,
    totalAmount: shippingFee + insuranceFee,
  };
}
