import { Request, Response, NextFunction } from 'express';
import { prisma } from '../config/prisma';
import { redis } from '../config/redis';
import { PUBLIC_ORDER_STATUS_MAP, getOrderStatusSubtitle, IGNORED_PUBLIC_TRACKING_EVENTS } from '../constants/status.constant';
import { buildOrderRouteChecklist } from '../services/routing/order_route_checklist.service';
import { maskPhone, coarsenCoordinate } from '../utils/mask.util';

const ROUTE_STATUS_PRIORITY: Record<string, number> = {
  IN_PROGRESS: 0,
  ASSIGNED: 1,
  PLANNED: 2,
};

export function selectPreferredRouteStop<
  T extends { status?: string | null; stopType?: string | null; route?: { id: string; status?: string | null } | null }
>(routeStops: T[] = []): T | null {
  let best: T | null = null;
  let bestRank = Number.MAX_SAFE_INTEGER;
  for (const rs of routeStops) {
    if (!rs?.route) continue;
    const status = String(rs.route.status || '').toUpperCase();
    const stopStatus = String(rs.status || '').toUpperCase();
    const stopType = String(rs.stopType || '').toUpperCase();
    const baseRank = ROUTE_STATUS_PRIORITY[status] ?? 3;
    // Hạ ưu tiên điểm dừng đã bỏ qua sự cố / thất bại để ưu tiên chuyến mới đang hoạt động
    const penalty = stopStatus === 'SKIPPED' || stopStatus === 'FAILED' ? 10 : 0;
    // Khi cùng mức ưu tiên (ví dụ cả chuyến lấy & chuyến giao đều COMPLETED), ưu tiên chuyến DELIVERY cuối chặng hơn PICKUP
    const stopTypePenalty = stopType === 'PICKUP' ? 0.5 : 0;
    const rank = baseRank + penalty + stopTypePenalty;
    if (rank < bestRank) {
      bestRank = rank;
      best = rs;
      if (rank === 0) break;
    }
  }
  return best;
}

export class TrackingController {
  /**
   * Public Order Tracking Lookup Endpoint (No Auth Required)
   * GET /api/tracking/public/:code
   */
  public trackOrder = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { code } = req.params;
      if (!code || !code.trim()) {
        res.status(400).json({ success: false, message: 'Vui lòng nhập mã vận đơn.' });
        return;
      }

      const orderCodeClean = code.trim().toUpperCase();

      // 1. Query order from Prisma DB with exact relation names
      let order = await prisma.order.findFirst({
        where: {
          OR: [
            { orderCode: orderCodeClean },
            { package: { packageCode: orderCodeClean } },
          ],
        },
        include: {
          customer: true,
          pickupAddress: true,
          deliveryAddress: true,
          originFacility: { include: { address: true } },
          destinationFacility: { include: { address: true } },
          package: {
            include: {
              currentFacility: { include: { address: true } },
              shipmentPackages: {
                include: {
                  shipment: true,
                },
              },
            },
          },
          payment: true,
          service: true,
          statusHistory: {
            orderBy: { createdAt: 'asc' },
            include: {
              changedBy: {
                select: {
                  staff: { select: { fullName: true } },
                  customer: { select: { fullName: true } },
                },
              },
            },
          },
          routeStops: {
            include: {
              route: {
                include: {
                  driverVehicleAssignment: {
                    include: {
                      driver: {
                        include: {
                          user: true,
                        },
                      },
                      vehicle: true,
                    },
                  },
                },
              },
            },
          },
        },
      });

      // Fallback: If not found by orderCode, search by shipmentCode in shipments table
      if (!order) {
        const shipment = await prisma.shipment.findUnique({
          where: { shipmentCode: orderCodeClean },
          include: {
            shipmentPackages: {
              include: {
                package: {
                  include: {
                    order: {
                      include: {
                        customer: true,
                        pickupAddress: true,
                        deliveryAddress: true,
                        originFacility: { include: { address: true } },
                        destinationFacility: { include: { address: true } },
                        package: {
                          include: {
                            currentFacility: { include: { address: true } },
                            shipmentPackages: {
                              include: {
                                shipment: true,
                              },
                            },
                          },
                        },
                        payment: true,
                        service: true,
                        statusHistory: {
                          orderBy: { createdAt: 'asc' },
                          include: {
                            changedBy: {
                              select: {
                                staff: { select: { fullName: true } },
                                customer: { select: { fullName: true } },
                              },
                            },
                          },
                        },
                        routeStops: {
                          include: {
                            route: {
                              include: {
                                driverVehicleAssignment: {
                                  include: {
                                    driver: { include: { user: true } },
                                    vehicle: true,
                                  },
                                },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        });

        if (shipment && shipment.shipmentPackages?.[0]?.package?.order) {
          order = shipment.shipmentPackages[0].package.order;
        }
      }

      if (!order) {
        res.status(404).json({
          success: false,
          message: `Không tìm thấy mã đơn/mã vận đơn ${orderCodeClean} trên hệ thống.`,
        });
        return;
      }

      const senderName = order.customer?.fullName || order.customer?.companyName || 'Người gửi';
      const senderPhone = order.customer?.phone || 'N/A';

      // 2. Extract Route ID if assigned (prefer IN_PROGRESS -> ASSIGNED -> PLANNED over COMPLETED)
      let activeRouteId: string | null = null;
      let activeRouteStatus: string | null = null;
      let driverName: string = 'Shipper';
      let driverPhone: string = '';
      let vehiclePlate: string = 'Xe máy chuyên dụng';

      const preferredStop = selectPreferredRouteStop(order.routeStops || []);
      if (preferredStop?.route) {
        activeRouteId = preferredStop.route.id;
        activeRouteStatus = String(preferredStop.route.status || '').toUpperCase();
        const dva = preferredStop.route.driverVehicleAssignment;
        const driverStaff = dva?.driver;
        if (driverStaff && driverStaff.fullName) {
          driverName = driverStaff.fullName;
          driverPhone = driverStaff.phone || '';
        } else if (driverStaff && driverStaff.user) {
          driverName = driverStaff.user.username;
          driverPhone = driverStaff.phone || '';
        }
        if (dva?.vehicle) {
          vehiclePlate = dva.vehicle.plateNumber || vehiclePlate;
        }
      }

      // 3. Try reading live GPS location from Redis only when route is actively running/assigned
      let liveGps: { latitude: number; longitude: number; recordedAt: string } | null = null;
      if (activeRouteId && (activeRouteStatus === 'IN_PROGRESS' || activeRouteStatus === 'ASSIGNED')) {
        try {
          const redisData = await redis.get(`driver:location:${activeRouteId}`);
          if (redisData) {
            const parsed = JSON.parse(redisData);
            if (parsed.latitude && parsed.longitude) {
              liveGps = {
                latitude: parsed.latitude,
                longitude: parsed.longitude,
                recordedAt: parsed.recordedAt || new Date().toISOString(),
              };
            }
          }
        } catch (e) {
          console.warn('[TrackingController] Error reading Redis GPS location:', e);
        }
      }

      // 4. Comprehensive DB Status Mapping
      const currentStatusInfo = PUBLIC_ORDER_STATUS_MAP[order.status] || { label: String(order.status), chipClass: 'default' };

      // 5. Construct Status History Timeline Events from DB Status History (Preserve distinct status and reasons)
      const rawHistory = order.statusHistory || [];
      const filteredHistory = rawHistory.filter((h: any, idx: number) => {
        if (idx === 0) return true;
        return h.status !== rawHistory[idx - 1].status || (h.reason && h.reason !== rawHistory[idx - 1].reason);
      });

      const timelineEvents = filteredHistory.map((h: any) => {
        const title = PUBLIC_ORDER_STATUS_MAP[h.status]?.label || h.status;
        const currentFacName = ['ARRIVED_ORIGIN_FACILITY', 'SORTED_AT_ORIGIN_FACILITY'].includes(h.status)
          ? (order.originFacility?.facilityName || order.destinationFacility?.facilityName)
          : (order.destinationFacility?.facilityName || order.originFacility?.facilityName);

        const subtitle = getOrderStatusSubtitle(h.status, {
          senderName,
          originFacilityName: order.originFacility?.facilityName || 'Bưu cục gửi',
          facilityName: currentFacName || 'Bưu cục phân phối',
          driverName,
          driverPhone,
          vehiclePlate,
          receiverName: order.receiverName || '',
          defaultReason: h.reason,
        });

        return {
          status: h.status,
          title,
          subtitle,
          timestamp: new Date(h.createdAt).toLocaleString('vi-VN', {
            hour: '2-digit',
            minute: '2-digit',
            day: '2-digit',
            month: '2-digit',
            year: 'numeric',
          }),
          createdAtRaw: h.createdAt.toISOString(),
          isCompleted: true,
        };
      });

      // 5b. Fetch events directly from tracking_events table for this order's package shipment
      const dbTrackingEvents = await prisma.trackingEvent.findMany({
        where: {
          OR: [
            { routeStop: { orderId: order.id } },
            {
              shipment: {
                shipmentPackages: {
                  some: {
                    package: {
                      orderId: order.id,
                    },
                  },
                },
              },
            },
            {
              shipment: {
                routeStops: {
                  some: {
                    orderId: order.id,
                  },
                },
              },
            },
          ],
        },
        orderBy: { createdAt: 'asc' },
      });

      const formattedTrackingEvents = dbTrackingEvents
        .filter((te) => !IGNORED_PUBLIC_TRACKING_EVENTS.includes(te.eventType))
        .map((te) => ({
          id: te.id,
          eventType: te.eventType,
          description: te.description,
          latitude: te.latitude,
          longitude: te.longitude,
          timestamp: new Date(te.createdAt).toLocaleString('vi-VN', {
            hour: '2-digit',
            minute: '2-digit',
            day: '2-digit',
            month: '2-digit',
            year: 'numeric',
          }),
          createdAtRaw: te.createdAt.toISOString(),
        }));

      // Coordinates setup (avoid guessing another facility when address coordinates are absent)
      const toFiniteCoord = (val: unknown): number | null => {
        if (val === null || val === undefined || val === '') return null;
        const n = Number(val);
        return Number.isFinite(n) && n !== 0 ? n : null;
      };

      const senderLat = toFiniteCoord(order.pickupLatitude) ?? toFiniteCoord(order.pickupAddress?.latitude);
      const senderLng = toFiniteCoord(order.pickupLongitude) ?? toFiniteCoord(order.pickupAddress?.longitude);
      const receiverLat = toFiniteCoord(order.deliveryLatitude) ?? toFiniteCoord(order.deliveryAddress?.latitude);
      const receiverLng = toFiniteCoord(order.deliveryLongitude) ?? toFiniteCoord(order.deliveryAddress?.longitude);

      const originFacilityLat = toFiniteCoord(order.originFacility?.address?.latitude);
      const originFacilityLng = toFiniteCoord(order.originFacility?.address?.longitude);
      const destFacilityLat = toFiniteCoord(order.destinationFacility?.address?.latitude);
      const destFacilityLng = toFiniteCoord(order.destinationFacility?.address?.longitude);

      // Determine whether order is in pickup/origin phase or destination/delivery phase
      const isAtDestinationPhase = [
        'ARRIVED_DEST_FACILITY',
        'AT_DEST_HUB',
        'OUT_FOR_DELIVERY',
        'DELIVERED',
        'COMPLETED',
        'DELIVERY_FAILED',
        'RETURNING',
        'RETURNED',
      ].includes(order.status);

      // Before destination hub arrival, keep originFacility as managing facility so pickup routes never point to destination hub.
      const currentFacilityObj = isAtDestinationPhase
        ? ((order.package as any)?.currentFacility || order.destinationFacility || order.originFacility)
        : (order.originFacility || (order.package as any)?.currentFacility || order.destinationFacility);

      const currentFacilityName = currentFacilityObj?.facilityName || (isAtDestinationPhase ? 'Bưu cục phân phối' : 'Bưu cục tiếp nhận');
      const currentFacilityLat =
        toFiniteCoord(currentFacilityObj?.address?.latitude) ??
        (isAtDestinationPhase ? destFacilityLat : originFacilityLat);
      const currentFacilityLng =
        toFiniteCoord(currentFacilityObj?.address?.longitude) ??
        (isAtDestinationPhase ? destFacilityLng : originFacilityLng);

      // Determine current driver / motorbike location
      const isPickupPhase = ['PICKING', 'PICKUP_ASSIGNED', 'READY_FOR_PICKUP'].includes(order.status);
      const currentDriverLat = liveGps?.latitude ?? (order.status === 'OUT_FOR_DELIVERY' ? destFacilityLat : isPickupPhase ? senderLat : currentFacilityLat);
      const currentDriverLng = liveGps?.longitude ?? (order.status === 'OUT_FOR_DELIVERY' ? destFacilityLng : isPickupPhase ? senderLng : currentFacilityLng);

      const shipmentCode = order.package?.shipmentPackages?.[0]?.shipment?.shipmentCode || null;

      // Dựng lộ trình preview hành trình đơn hàng (ẩn thông tin nội bộ như facilityId, proofImageUrl nội bộ)
      let routeChecklist: Array<{
        key: string;
        title: string;
        subtitle: string | null;
        state: 'completed' | 'current' | 'upcoming';
        isDone: boolean;
        timestamp: string | null;
        actor: string | null;
        facilityName: string | null;
        isBranchStep: boolean;
      }> = [];
      try {
        const rawChecklist = await buildOrderRouteChecklist(order);
        routeChecklist = rawChecklist.map((step) => ({
          key: step.key,
          title: step.title,
          subtitle: step.subtitle ?? null,
          state: step.state,
          isDone: step.isDone,
          timestamp: step.timestamp ?? null,
          actor: step.actor ?? null,
          facilityName: step.facilityName ?? null,
          isBranchStep: Boolean(step.isBranchStep),
        }));
      } catch (err) {
        console.warn('[TrackingController] Không thể dựng routeChecklist public:', err);
      }

      const trackingPayload = {
        code: order.orderCode,
        shipmentCode: shipmentCode,
        pickupType: order.pickupType,
        status: order.status,
        statusLabel: currentStatusInfo.label,
        eta: order.estimatedDeliveryDate
          ? new Date(order.estimatedDeliveryDate).toLocaleDateString('vi-VN')
          : (order.scheduledPickupAt ? new Date(order.scheduledPickupAt).toLocaleDateString('vi-VN') : 'Dự kiến trong ngày'),
        senderName: senderName,
        senderPhone: maskPhone(senderPhone),
        senderAddress: order.pickupAddressText || order.pickupAddress?.addressLine1 || '',
        receiverName: order.receiverName,
        receiverPhone: maskPhone(order.receiverPhone),
        receiverAddress: order.deliveryAddressText || order.deliveryAddress?.addressLine1 || '',
        originFacilityName: order.originFacility?.facilityName || 'Bưu cục tiếp nhận',
        originFacilityAddress: order.originFacility?.address?.addressLine1 || '',
        destinationFacilityName: order.destinationFacility?.facilityName || 'Bưu cục phân phối',
        destinationFacilityAddress: order.destinationFacility?.address?.addressLine1 || '',
        currentFacilityName: currentFacilityName,
        driverName,
        driverPhone,
        vehiclePlate,
        routeId: activeRouteId,
        liveGps,
        coordinates: {
          sender: senderLat !== null && senderLng !== null
            ? { lat: coarsenCoordinate(senderLat), lng: coarsenCoordinate(senderLng) }
            : null,
          originFacility: originFacilityLat !== null && originFacilityLng !== null
            ? {
                name: order.originFacility?.facilityName || 'Bưu cục tiếp nhận',
                code: order.originFacility?.facilityCode || null,
                address: order.originFacility?.address?.addressLine1 || '',
                lat: originFacilityLat,
                lng: originFacilityLng,
              }
            : null,
          destFacility: destFacilityLat !== null && destFacilityLng !== null
            ? {
                name: order.destinationFacility?.facilityName || 'Bưu cục phân phối',
                code: order.destinationFacility?.facilityCode || null,
                address: order.destinationFacility?.address?.addressLine1 || '',
                lat: destFacilityLat,
                lng: destFacilityLng,
              }
            : null,
          currentFacility: currentFacilityLat !== null && currentFacilityLng !== null
            ? { name: currentFacilityName, lat: currentFacilityLat, lng: currentFacilityLng }
            : null,
          receiver: receiverLat !== null && receiverLng !== null
            ? { lat: coarsenCoordinate(receiverLat), lng: coarsenCoordinate(receiverLng) }
            : null,
          currentDriver: currentDriverLat !== null && currentDriverLng !== null
            ? { lat: currentDriverLat, lng: currentDriverLng }
            : null,
        },
        timeline: timelineEvents,
        trackingEvents: formattedTrackingEvents,
        routeChecklist,
      };

      res.status(200).json({
        success: true,
        message: 'Tra cứu thông tin vận đơn thành công',
        data: trackingPayload,
      });
    } catch (error) {
      next(error);
    }
  };
}
