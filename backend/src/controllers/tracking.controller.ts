import { Request, Response, NextFunction } from 'express';
import { prisma } from '../config/prisma';
import { redis } from '../config/redis';
import { PUBLIC_ORDER_STATUS_MAP, getOrderStatusSubtitle, IGNORED_PUBLIC_TRACKING_EVENTS } from '../constants/status.constant';
import { buildOrderRouteChecklist } from '../services/routing/order_route_checklist.service';
import { maskPhone, coarsenCoordinate } from '../utils/mask.util';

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

      // 2. Extract Route ID if assigned
      let activeRouteId: string | null = null;
      let driverName: string = 'Shipper';
      let driverPhone: string = '';
      let vehiclePlate: string = 'Xe máy chuyên dụng';

      if (order.routeStops && order.routeStops.length > 0) {
        for (const rs of order.routeStops) {
          if (rs.route) {
            activeRouteId = rs.route.id;
            const dva = rs.route.driverVehicleAssignment;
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
            break;
          }
        }
      }

      // 3. Try reading live GPS location from Redis
      let liveGps: { latitude: number; longitude: number; recordedAt: string } | null = null;
      if (activeRouteId) {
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

      // Coordinates setup
      const senderLat = Number(order.pickupLatitude) || Number(order.pickupAddress?.latitude) || 10.857;
      const senderLng = Number(order.pickupLongitude) || Number(order.pickupAddress?.longitude) || 106.774;
      const receiverLat = Number(order.deliveryLatitude) || Number(order.deliveryAddress?.latitude) || 10.824;
      const receiverLng = Number(order.deliveryLongitude) || Number(order.deliveryAddress?.longitude) || 106.759;

      const originFacilityLat = Number(order.originFacility?.address?.latitude) || senderLat;
      const originFacilityLng = Number(order.originFacility?.address?.longitude) || senderLng;
      const destFacilityLat = Number(order.destinationFacility?.address?.latitude) || receiverLat;
      const destFacilityLng = Number(order.destinationFacility?.address?.longitude) || receiverLng;

      // Determine whether order is in pickup/origin phase or destination/delivery phase
      const isAtDestinationPhase = ['ARRIVED_DEST_FACILITY', 'AT_DEST_HUB', 'OUT_FOR_DELIVERY', 'DELIVERED', 'COMPLETED'].includes(order.status);

      // Determine current facility object based on package.currentFacility or phase
      const currentFacilityObj = (order.package as any)?.currentFacility || (isAtDestinationPhase
        ? (order.destinationFacility || order.originFacility)
        : (order.originFacility || order.destinationFacility));

      const currentFacilityName = currentFacilityObj?.facilityName || (isAtDestinationPhase ? 'Bưu cục phân phối' : 'Bưu cục tiếp nhận');
      const currentFacilityLat = Number(currentFacilityObj?.address?.latitude) || (isAtDestinationPhase ? destFacilityLat : originFacilityLat);
      const currentFacilityLng = Number(currentFacilityObj?.address?.longitude) || (isAtDestinationPhase ? destFacilityLng : originFacilityLng);

      // Determine current driver / motorbike location
      const isPickupPhase = ['PICKING', 'PICKUP_ASSIGNED', 'READY_FOR_PICKUP'].includes(order.status);
      const currentDriverLat = liveGps?.latitude || (order.status === 'OUT_FOR_DELIVERY' ? destFacilityLat : isPickupPhase ? senderLat : currentFacilityLat);
      const currentDriverLng = liveGps?.longitude || (order.status === 'OUT_FOR_DELIVERY' ? destFacilityLng : isPickupPhase ? senderLng : currentFacilityLng);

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
        destinationFacilityName: order.destinationFacility?.facilityName || 'Bưu cục phân phối',
        currentFacilityName: currentFacilityName,
        driverName,
        driverPhone,
        vehiclePlate,
        routeId: activeRouteId,
        liveGps,
        coordinates: {
          sender: { lat: coarsenCoordinate(senderLat), lng: coarsenCoordinate(senderLng) },
          originFacility: { lat: originFacilityLat, lng: originFacilityLng },
          destFacility: { lat: destFacilityLat, lng: destFacilityLng },
          currentFacility: { name: currentFacilityName, lat: currentFacilityLat, lng: currentFacilityLng },
          receiver: { lat: coarsenCoordinate(receiverLat), lng: coarsenCoordinate(receiverLng) },
          currentDriver: { lat: currentDriverLat, lng: currentDriverLng },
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
