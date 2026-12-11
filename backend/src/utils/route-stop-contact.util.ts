import {
  isExpressDriverHandoffStop,
  isExpressReturnToSenderStop,
} from './pickup-handover.util';

export interface RouteRequester {
  userId?: string | null;
  id?: string | null;
  roles?: string[] | null;
}

function resolveRequesterUserId(requester?: RouteRequester | null): string | null {
  const raw = requester?.userId ?? requester?.id;
  if (raw == null) return null;
  const trimmed = String(raw).trim();
  return trimmed || null;
}

export function toRouteRequester(
  user?: { id?: string | null; userId?: string | null; roles?: string[] | null } | null
): RouteRequester | undefined {
  if (!user) return undefined;
  return {
    userId: resolveRequesterUserId(user),
    roles: Array.isArray(user.roles) ? user.roles : [],
  };
}

export interface StopContactInfo {
  senderName: string | null;
  senderPhone: string | null;
  receiverName: string | null;
  receiverPhone: string | null;
  contactName: string | null;
  contactPhone: string | null;
}

const PRIVILEGED_ROUTE_ROLES = new Set(['ADMIN', 'STAFF']);
const DRIVER_ROUTE_ROLES = new Set(['SHIPPER', 'DRIVER', 'LINEHAUL_TRANSFER']);
const PLUS84_VN_PHONE_REGEX = /^\+84(\d{9})$/;
const LOCAL_VN_MOBILE_REGEX = /^0[35789]\d{8}$/;

function normalizeRoles(roles?: string[] | null): string[] {
  if (!Array.isArray(roles)) return [];
  return roles.map((r) => String(r || '').trim().toUpperCase()).filter(Boolean);
}

function trimOrNull(value?: unknown): string | null {
  if (value == null) return null;
  const trimmed = String(value).trim();
  if (!trimmed || trimmed.toUpperCase() === 'N/A') return null;
  return trimmed;
}

export function isPrivilegedRouteViewer(requester?: RouteRequester | null): boolean {
  const roles = normalizeRoles(requester?.roles);
  return roles.some((role) => PRIVILEGED_ROUTE_ROLES.has(role));
}

export function isDriverOnlyRouteViewer(requester?: RouteRequester | null): boolean {
  const roles = normalizeRoles(requester?.roles);
  if (roles.some((role) => PRIVILEGED_ROUTE_ROLES.has(role))) {
    return false;
  }
  return roles.some((role) => DRIVER_ROUTE_ROLES.has(role));
}

/**
 * Drivers without a resolved Staff profile must receive an empty route list
 * instead of falling through to an unfiltered route query.
 */
export function shouldReturnEmptyRoutesForDriver(
  requester: RouteRequester | null | undefined,
  driverProfile: { id: string } | null | undefined
): boolean {
  if (!isDriverOnlyRouteViewer(requester)) {
    return false;
  }
  return !resolveRequesterUserId(requester) || !driverProfile?.id;
}

/**
 * Authorizes access to a single route detail (GET /routes/:id):
 * - ADMIN and STAFF keep full access (matching web tracking/handover screens).
 * - Drivers may only read routes currently assigned to their own userId.
 */
export function isRouteOwnerOrPrivileged(
  route: {
    driverVehicleAssignment?: {
      driver?: { userId?: string | null } | null;
    } | null;
  },
  requester?: RouteRequester | null
): boolean {
  if (!requester) return true;
  if (isPrivilegedRouteViewer(requester)) return true;
  const requesterUserId = resolveRequesterUserId(requester);
  const assignedUserId = route?.driverVehicleAssignment?.driver?.userId?.trim();
  return Boolean(requesterUserId && assignedUserId && requesterUserId === assignedUserId);
}

/**
 * Normalizes a Vietnam phone number (`0xxxxxxxxx` or `+84xxxxxxxxx`, ignoring
 * spaces/dashes/dots/parentheses) to local 10-digit `0xxxxxxxxx`.
 * Invalid strings, placeholders (`N/A`, `0000000000`), and malformed lengths return `null`.
 */
export function normalizeVietnamPhone(raw?: string | null): string | null {
  if (raw == null) return null;
  const trimmed = String(raw).trim();
  if (!trimmed || trimmed.toUpperCase() === 'N/A') return null;

  const cleaned = trimmed.replace(/[\s\-().]/g, '');
  let candidate: string | null = null;

  const plus84Match = PLUS84_VN_PHONE_REGEX.exec(cleaned);
  if (plus84Match) {
    candidate = `0${plus84Match[1]}`;
  } else if (cleaned.startsWith('0') && cleaned.length === 10) {
    candidate = cleaned;
  }

  if (!candidate || !LOCAL_VN_MOBILE_REGEX.test(candidate)) {
    return null;
  }
  return candidate;
}

function extractOrderFromStop(stop: any): any {
  if (stop?.order) return stop.order;
  const pkgs = stop?.shipment?.shipmentPackages;
  if (Array.isArray(pkgs) && pkgs.length > 0) {
    const firstOrder = pkgs[0]?.package?.order;
    if (firstOrder) return firstOrder;
  }
  return null;
}

function resolveOrderSenderInfo(order: any): {
  senderName: string | null;
  senderPhone: string | null;
} {
  if (!order) {
    return { senderName: null, senderPhone: null };
  }
  const customerAddresses = Array.isArray(order?.pickupAddress?.customerAddresses)
    ? order.pickupAddress.customerAddresses
    : [];
  const matchingCustAddr = order.customerId
    ? customerAddresses.find((ca: any) => ca?.customerId === order.customerId)
    : customerAddresses[0];

  const senderName =
    trimOrNull(matchingCustAddr?.contactName) ??
    trimOrNull(order?.customer?.fullName) ??
    trimOrNull(order?.customer?.companyName);

  const senderPhone =
    normalizeVietnamPhone(matchingCustAddr?.contactPhone) ??
    normalizeVietnamPhone(order?.customer?.phone);

  return { senderName, senderPhone };
}

function sanitizeEnrichedOrder(order: any): any {
  if (!order || typeof order !== 'object') return order;
  const { senderName, senderPhone } = resolveOrderSenderInfo(order);
  const { pickupAddress: _rawPickupAddress, ...restOrder } = order;
  return {
    ...restOrder,
    senderName,
    senderPhone,
  };
}

export interface HandoffDriverContact {
  name?: string | null;
  phone?: string | null;
}

/**
 * Resolves contact info for a single route stop:
 * - PICKUP (or Express return-to-sender): sender / shop contact (customerAddresses -> customer fallback)
 * - DELIVERY: receiver contact
 * - Street driver handoff: Driver A's contact when provided (never falls back to customer phone)
 * - HUB / facility: null (no customer call target)
 */
export function resolveStopContactInfo(
  stop: any,
  handoffDriverContact?: HandoffDriverContact | null
): StopContactInfo {
  const order = extractOrderFromStop(stop);
  const { senderName, senderPhone } = resolveOrderSenderInfo(order);
  const receiverName = trimOrNull(order?.receiverName);
  const receiverPhone = normalizeVietnamPhone(order?.receiverPhone);

  const stopType = String(stop?.stopType || '').trim().toUpperCase();
  const isFacilityOrHub = stopType === 'HUB' || Boolean(stop?.facilityId);

  if (isFacilityOrHub) {
    return {
      senderName,
      senderPhone,
      receiverName,
      receiverPhone,
      contactName: null,
      contactPhone: null,
    };
  }

  if (isExpressDriverHandoffStop(stop)) {
    return {
      senderName,
      senderPhone,
      receiverName,
      receiverPhone,
      contactName: trimOrNull(handoffDriverContact?.name),
      contactPhone: normalizeVietnamPhone(handoffDriverContact?.phone),
    };
  }

  if (stopType === 'PICKUP' || isExpressReturnToSenderStop(stop)) {
    return {
      senderName,
      senderPhone,
      receiverName,
      receiverPhone,
      contactName: senderName,
      contactPhone: senderPhone,
    };
  }

  if (stopType === 'DELIVERY') {
    return {
      senderName,
      senderPhone,
      receiverName,
      receiverPhone,
      contactName: receiverName,
      contactPhone: receiverPhone,
    };
  }

  return {
    senderName,
    senderPhone,
    receiverName,
    receiverPhone,
    contactName: null,
    contactPhone: null,
  };
}

/**
 * Attaches `contactName` / `contactPhone` to each stop and `senderName` / `senderPhone`
 * to embedded order objects while removing raw `pickupAddress.customerAddresses`.
 */
export function enrichRouteStopsWithContact<T extends { stops?: any[] }>(
  route: T,
  handoffDriverContact?: HandoffDriverContact | null
): T {
  if (!route || !Array.isArray(route.stops)) return route;

  const enrichedStops = route.stops.map((stop) => {
    const contact = resolveStopContactInfo(stop, handoffDriverContact);
    const enrichedOrder = stop.order ? sanitizeEnrichedOrder(stop.order) : stop.order;

    let enrichedShipment = stop.shipment;
    if (stop.shipment && Array.isArray(stop.shipment.shipmentPackages)) {
      enrichedShipment = {
        ...stop.shipment,
        shipmentPackages: stop.shipment.shipmentPackages.map((sp: any) => {
          if (!sp?.package?.order) return sp;
          return {
            ...sp,
            package: {
              ...sp.package,
              order: sanitizeEnrichedOrder(sp.package.order),
            },
          };
        }),
      };
    }

    return {
      ...stop,
      contactName: contact.contactName,
      contactPhone: contact.contactPhone,
      order: enrichedOrder,
      shipment: enrichedShipment,
    };
  });

  return {
    ...route,
    stops: enrichedStops,
  };
}
