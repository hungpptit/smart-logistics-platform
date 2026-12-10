export interface RouteRequester {
  userId?: string | null;
  roles?: string[] | null;
}

const PRIVILEGED_ROUTE_ROLES = new Set(['ADMIN', 'STAFF']);
const DRIVER_ROUTE_ROLES = new Set(['SHIPPER', 'DRIVER', 'LINEHAUL_TRANSFER']);

function normalizeRoles(roles?: string[] | null): string[] {
  if (!Array.isArray(roles)) return [];
  return roles.map((r) => String(r || '').trim().toUpperCase()).filter(Boolean);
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
  return !requester?.userId || !driverProfile?.id;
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
  const requesterUserId = requester.userId?.trim();
  const assignedUserId = route?.driverVehicleAssignment?.driver?.userId?.trim();
  return Boolean(requesterUserId && assignedUserId && requesterUserId === assignedUserId);
}
