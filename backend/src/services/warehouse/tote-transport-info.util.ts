export interface ToteTransportDriver {
  id: string;
  employeeCode: string;
  fullName: string;
  phone: string;
}

export interface ToteTransportVehicle {
  id: string;
  vehicleCode: string;
  plateNumber: string;
  isRefrigerated: boolean;
  vehicleTypeName: string | null;
}

export interface ToteTransportInfo {
  shipmentId: string;
  shipmentCode: string;
  shipmentStatus: string;
  routeId: string | null;
  routeCode: string | null;
  vehicle: ToteTransportVehicle | null;
  driver: ToteTransportDriver | null;
}

export const TOTE_SHIPMENT_TRANSPORT_INCLUDE = {
  route: {
    include: {
      driverVehicleAssignment: {
        include: {
          vehicle: {
            include: { vehicleType: true },
          },
          driver: {
            select: {
              id: true,
              employeeCode: true,
              fullName: true,
              phone: true,
            },
          },
        },
      },
    },
  },
} as const;

/**
 * Formats shipment/route vehicle + assigned driver metadata for loaded totes and truck summaries.
 */
export function buildToteTransportInfo(shipment: any): ToteTransportInfo | null {
  if (!shipment) return null;
  const dva = shipment.route?.driverVehicleAssignment || null;
  const veh = dva?.vehicle || null;
  const drv = dva?.driver || null;

  return {
    shipmentId: shipment.id,
    shipmentCode: shipment.shipmentCode,
    shipmentStatus: shipment.status,
    routeId: shipment.routeId || null,
    routeCode: shipment.route?.routeCode || null,
    vehicle: veh
      ? {
          id: veh.id,
          vehicleCode: veh.vehicleCode,
          plateNumber: veh.plateNumber,
          isRefrigerated: Boolean(veh.isRefrigerated),
          vehicleTypeName: veh.vehicleType?.typeName || null,
        }
      : null,
    driver: drv
      ? {
          id: drv.id,
          employeeCode: drv.employeeCode,
          fullName: drv.fullName,
          phone: drv.phone,
        }
      : null,
  };
}
