import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useAuth } from '../../../context/AuthContext';
import { CONFIG } from '../../../config';
import { io, Socket } from 'socket.io-client';
import {
  Navigation, Earth, Truck, MapPin, Search, RefreshCw,
  Play, Square, Clock, Loader2, AlertCircle, Bot, Building2, QrCode, X,
  ChevronDown, ChevronUp, Radio, Flag, Package, Video, ShieldAlert, Compass
} from 'lucide-react';
import { Map, MapControls, MapMarker, MarkerContent, MarkerLabel, MapRoute, MarkerPopup } from '../../../components/ui/map';
import MapLibreGL from 'maplibre-gl';
import { RouteOptimizationModal } from './RouteOptimizationModal';
import { CameraMapOverlay, type TrafficCameraItem } from './tracking/CameraMapOverlay';
import { AdminCameraPlacementTool } from './tracking/AdminCameraPlacementTool';
import {
  buildRoutePathPlan,
  distanceMeters,
  groupRouteStopsByLocation,
} from './routeMapUtils';

interface Facility {
  id: string;
  facilityCode: string;
  facilityName: string;
}

interface RouteStop {
  id: string;
  stopType: 'PICKUP' | 'DELIVERY';
  sequence: number;
  addressSnapshot: string;
  latitude: number;
  longitude: number;
  status: 'PENDING' | 'ARRIVED' | 'DEPARTED' | 'COMPLETED' | 'FAILED' | 'SKIPPED';
}

interface RouteData {
  id: string;
  routeCode: string;
  status: 'PLANNED' | 'ASSIGNED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';
  plannedDistanceKm: number;
  plannedDurationMin: number;
  totalStops: number;
  startFacility: {
    id?: string;
    facilityCode: string;
    facilityName: string;
    address?: {
      latitude?: number;
      longitude?: number;
      addressLine1?: string;
    };
    facilityAddresses?: Array<{
      isPrimary?: boolean;
      address?: {
        latitude?: number;
        longitude?: number;
        addressLine1?: string;
      };
    }>;
  };
  endFacility?: {
    id?: string;
    facilityCode: string;
    facilityName: string;
    address?: {
      latitude?: number;
      longitude?: number;
      addressLine1?: string;
    };
  } | null;
  driver?: {
    id: string;
    employeeCode?: string;
    fullName?: string;
    phone?: string;
    user?: {
      fullName?: string;
      username?: string;
    };
  };
  vehicle?: {
    vehicleCode?: string;
    licensePlate?: string;
  };
  driverVehicleAssignment?: {
    driver?: {
      id: string;
      employeeCode?: string;
      fullName?: string;
      phone?: string;
      user?: {
        fullName?: string;
        phone?: string;
      };
    };
    vehicle?: {
      vehicleCode?: string;
      licensePlate?: string;
    };
  };
  stops?: RouteStop[];
  currentGpsLocation?: {
    latitude: number;
    longitude: number;
    speedMps?: number | null;
    headingDegrees?: number | null;
    accuracyMeters?: number | null;
    isSimulated?: boolean;
    recordedAt?: string;
  } | null;
  adjustmentLogs?: Array<{
    id: string;
    adjustmentType: string;
    reason: string;
    adjustedAt: string;
  }>;
}

interface DriverViolationItem {
  id: string;
  routeId: string;
  routeCode?: string;
  driverId?: string | null;
  driverName?: string | null;
  cameraId?: string | null;
  cameraCode?: string | null;
  cameraName?: string | null;
  violationType: string;
  severity: string;
  recordedSpeedKmh?: number | null;
  speedLimitKmh?: number | null;
  latitude: number;
  longitude: number;
  addressText?: string | null;
  description?: string | null;
  isSimulated?: boolean;
  occurredAt: string;
}

function formatViolationTypeLabel(type: string): string {
  switch (String(type || '').toUpperCase()) {
    case 'SPEED_CAMERA':
      return 'Vượt tốc độ (Camera)';
    case 'RED_LIGHT':
      return 'Vượt đèn đỏ';
    case 'FORBIDDEN_ROAD':
      return 'Đi vào đường cấm';
    case 'OFF_ROUTE':
      return 'Lệch lộ trình';
    case 'OVERSPEED':
      return 'Vượt giới hạn tốc độ';
    default:
      return type || 'Vi phạm giao thông';
  }
}

export const LiveTrackingTab: React.FC = () => {
  const { token, user } = useAuth();

  // State
  const [routes, setRoutes] = useState<RouteData[]>([]);
  const [facilities, setFacilities] = useState<Facility[]>([]);
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
  const selectedRouteIdRef = useRef<string | null>(null);

  useEffect(() => {
    selectedRouteIdRef.current = selectedRouteId;
  }, [selectedRouteId]);

  const [selectedRoute, setSelectedRoute] = useState<RouteData | null>(null);
  const [isOptimizationModalOpen, setIsOptimizationModalOpen] = useState(false);
  const [routeGeometry, setRouteGeometry] = useState<[number, number][]>([]);
  const [returnGeometry, setReturnGeometry] = useState<[number, number][]>([]);
  const [qrModalRoute, setQrModalRoute] = useState<RouteData | null>(null);

  const [driverRouteAnchor, setDriverRouteAnchor] = useState<{
    routeId: string;
    coords: [number, number];
  } | null>(null);
  const lastFitRouteIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!selectedRouteId || !selectedRoute?.currentGpsLocation) {
      if (driverRouteAnchor && driverRouteAnchor.routeId !== selectedRouteId) {
        setDriverRouteAnchor(null);
      }
      return;
    }
    const gpsLat = Number(selectedRoute.currentGpsLocation.latitude);
    const gpsLng = Number(selectedRoute.currentGpsLocation.longitude);
    if (!Number.isFinite(gpsLat) || !Number.isFinite(gpsLng)) return;

    setDriverRouteAnchor((prev) => {
      if (
        prev &&
        prev.routeId === selectedRouteId &&
        distanceMeters(prev.coords[1], prev.coords[0], gpsLat, gpsLng) < 150
      ) {
        return prev;
      }
      return { routeId: selectedRouteId, coords: [gpsLng, gpsLat] };
    });
  }, [
    selectedRouteId,
    selectedRoute?.currentGpsLocation?.latitude,
    selectedRoute?.currentGpsLocation?.longitude,
  ]);

  const groupedStops = useMemo(
    () =>
      groupRouteStopsByLocation(selectedRoute?.stops || [], {
        highlightActive:
          selectedRoute?.status === 'IN_PROGRESS' ||
          selectedRoute?.status === 'ASSIGNED' ||
          selectedRoute?.status === 'PLANNED',
      }),
    [selectedRoute?.stops, selectedRoute?.status]
  );

  const routePathPlan = useMemo(
    () =>
      selectedRouteId
        ? buildRoutePathPlan(
            {
              status: selectedRoute?.status,
              startFacility: selectedRoute?.startFacility,
              endFacility: selectedRoute?.endFacility,
              stops: selectedRoute?.stops,
              driverStartAnchorCoords:
                driverRouteAnchor?.routeId === selectedRouteId
                  ? driverRouteAnchor.coords
                  : null,
            },
            groupedStops
          )
        : null,
    [
      selectedRouteId,
      selectedRoute?.status,
      selectedRoute?.startFacility,
      selectedRoute?.endFacility,
      selectedRoute?.stops,
      driverRouteAnchor,
      groupedStops,
    ]
  );

  // Filters
  const [facilityFilter, setFacilityFilter] = useState<string>(user?.staffProfile?.assignedFacilityId || '');
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [searchTerm, setSearchTerm] = useState<string>('');

  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const isAdmin = user?.roles.includes('ADMIN');
  const isStaffOnly = user?.roles.includes('STAFF') && !user?.roles.includes('ADMIN');
  const userAssignedFacilityId = user?.staffProfile?.assignedFacilityId;
  const isAdminOrStaff = user?.roles.includes('ADMIN') || user?.roles.includes('STAFF');
  const canOperateOnCurrentFacility = isAdmin || (isStaffOnly && facilityFilter === userAssignedFacilityId);

  const handleRunAiOptimization = async () => {
    if (isStaffOnly && facilityFilter && facilityFilter !== userAssignedFacilityId) {
      alert('❌ Quyền hạn không đủ! Bạn chỉ được phép thực hiện gom cụm đơn hàng tại Bưu cục mình quản lý.');
      return;
    }

    setIsOptimizationModalOpen(true);
  };


  // Socket.io & Map
  const socketRef = useRef<Socket | null>(null);
  const mapRef = useRef<MapLibreGL.Map | null>(null);
  const [mapInstance, setMapInstance] = useState<MapLibreGL.Map | null>(null);

  // Camera phạt nguội & Vi phạm giao thông
  const [cameras, setCameras] = useState<TrafficCameraItem[]>([]);
  const [showCameras, setShowCameras] = useState<boolean>(true);
  const [routeViolations, setRouteViolations] = useState<DriverViolationItem[]>([]);
  const [violationCountsByRoute, setViolationCountsByRoute] = useState<Record<string, number>>({});
  const [liveViolationToast, setLiveViolationToast] = useState<DriverViolationItem | null>(null);
  const violationToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Simulation State
  const [isSimulating, setIsSimulating] = useState<boolean>(false);
  const [simulationIndex, setSimulationIndex] = useState<number>(0);
  const [isSimCardCollapsed, setIsSimCardCollapsed] = useState<boolean>(false);
  const simIntervalRef = useRef<any>(null);

  // Parse Socket Host
  const getSocketUrl = () => {
    const apiBase = CONFIG.API_BASE_URL;
    return apiBase.replace('/api/v1', '');
  };

  // Fetch facilities list for filtering
  const fetchFacilities = async () => {
    if (!token) return;
    try {
      const response = await fetch(`${CONFIG.API_BASE_URL}/facilities?limit=100`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      const data = await response.json();
      if (response.ok && data.success) {
        setFacilities(data.data || []);
      }
    } catch (err) {
      console.error('Error fetching facilities:', err);
    }
  };

  // Fetch routes
  const fetchRoutes = async (selectedIdToKeep?: string) => {
    if (!token) return;
    setRoutes(prev => {
      if (prev.length === 0) setLoading(true);
      return prev;
    });
    setError(null);
    try {
      const queryParams = new URLSearchParams();
      if (facilityFilter) queryParams.append('facilityId', facilityFilter);
      if (statusFilter) queryParams.append('status', statusFilter);

      const response = await fetch(`${CONFIG.API_BASE_URL}/routes?${queryParams.toString()}`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      const data = await response.json();
      if (response.ok && data.success) {
        const fetchedRoutes: RouteData[] = data.data || [];
        setRoutes(prevRoutes => {
          return fetchedRoutes.map(newRoute => {
            const existing = prevRoutes.find(r => r.id === newRoute.id);
            const isTerminal = newRoute.status === 'COMPLETED' || newRoute.status === 'CANCELLED';
            return {
              ...newRoute,
              currentGpsLocation: isTerminal
                ? null
                : (newRoute.currentGpsLocation || existing?.currentGpsLocation || null),
            };
          });
        });

        // Keep selectedRoute synchronized if it transitioned to COMPLETED/CANCELLED or received fresh GPS
        const activeTargetId = selectedIdToKeep || selectedRouteIdRef.current;
        if (activeTargetId) {
          const freshMatch = fetchedRoutes.find((r) => r.id === activeTargetId);
          if (freshMatch) {
            const isFreshTerminal =
              freshMatch.status === 'COMPLETED' || freshMatch.status === 'CANCELLED';
            setSelectedRoute((prevSelected) => {
              if (!prevSelected || prevSelected.id !== activeTargetId) return prevSelected;
              return {
                ...prevSelected,
                status: freshMatch.status,
                currentGpsLocation: isFreshTerminal
                  ? null
                  : (freshMatch.currentGpsLocation || prevSelected.currentGpsLocation || null),
              };
            });
          }
        }

        // Maintain the active route selection and prefer active/assigned routes over completed ones
        if (fetchedRoutes.length > 0) {
          const activeStillExists = activeTargetId && fetchedRoutes.some((r: any) => r.id === activeTargetId);
          if (activeStillExists) {
            if (!selectedRouteIdRef.current) {
              handleSelectRoute(activeTargetId);
            }
          } else {
            const preferredInitial =
              fetchedRoutes.find((r) => r.status === 'IN_PROGRESS') ||
              fetchedRoutes.find((r) => r.status === 'ASSIGNED') ||
              fetchedRoutes.find((r) => r.status === 'PLANNED') ||
              fetchedRoutes[0];
            handleSelectRoute(preferredInitial.id);
          }
        }
      } else {
        setError(data.message || 'Không thể tải danh sách lộ trình.');
      }
    } catch (err) {
      console.error(err);
      setError('Lỗi kết nối máy chủ khi lấy dữ liệu lộ trình.');
    } finally {
      setLoading(false);
    }
  };

  // Fetch details of a single route (includes stops & real-time Redis coordinates)
  const handleSelectRoute = async (routeId: string) => {
    if (!token) return;
    setSelectedRouteId(routeId);
    selectedRouteIdRef.current = routeId;
    try {
      const response = await fetch(`${CONFIG.API_BASE_URL}/routes/${routeId}`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      const data = await response.json();
      if (response.ok && data.success) {
        setSelectedRoute(data.data);
      }
    } catch (err) {
      console.error('Error fetching route detail:', err);
    }
  };

  // Initial load
  useEffect(() => {
    fetchFacilities();
    fetchRoutes();
  }, []);

  // Fetch traffic cameras for map overlay
  const fetchCameras = async () => {
    if (!token) return;
    try {
      const query = isAdmin ? '?includeInactive=true' : '';
      const res = await fetch(`${CONFIG.API_BASE_URL}/cameras${query}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json();
      if (res.ok && json.success) {
        setCameras(json.data || []);
      }
    } catch (err) {
      console.error('Error fetching traffic cameras:', err);
    }
  };

  // Fetch recorded violations summary counts per route
  const fetchViolationCounts = async () => {
    if (!token) return;
    try {
      const res = await fetch(`${CONFIG.API_BASE_URL}/cameras/violations?limit=150`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json();
      if (res.ok && json.success && Array.isArray(json.data)) {
        const counts: Record<string, number> = {};
        for (const item of json.data as DriverViolationItem[]) {
          if (item.routeId) {
            counts[item.routeId] = (counts[item.routeId] || 0) + 1;
          }
        }
        setViolationCountsByRoute(counts);
      }
    } catch (err) {
      console.error('Error fetching violation counts:', err);
    }
  };

  useEffect(() => {
    if (token) {
      fetchCameras();
      fetchViolationCounts();
    }
  }, [token, isAdmin]);

  // Fetch recorded violations for selected route
  const fetchRouteViolations = async (routeId: string) => {
    if (!token || !routeId) {
      setRouteViolations([]);
      return;
    }
    try {
      const res = await fetch(
        `${CONFIG.API_BASE_URL}/cameras/violations?routeId=${encodeURIComponent(routeId)}&limit=30`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const json = await res.json();
      if (res.ok && json.success) {
        const rows: DriverViolationItem[] = json.data || [];
        setRouteViolations(rows);
        setViolationCountsByRoute((prev) => ({
          ...prev,
          [routeId]: rows.length,
        }));
      }
    } catch (err) {
      console.error('Error fetching route violations:', err);
    }
  };

  useEffect(() => {
    if (selectedRouteId) {
      fetchRouteViolations(selectedRouteId);
    } else {
      setRouteViolations([]);
    }
  }, [selectedRouteId, token]);

  const handleToggleCameraActive = async (cam: TrafficCameraItem) => {
    if (!token || !isAdmin) return;
    try {
      const res = await fetch(`${CONFIG.API_BASE_URL}/cameras/${cam.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ isActive: !cam.isActive }),
      });
      const json = await res.json();
      if (res.ok && json.success && json.data) {
        setCameras((prev) => prev.map((c) => (c.id === cam.id ? json.data : c)));
      }
    } catch (err) {
      console.error('Error toggling camera active status:', err);
    }
  };

  const handleDeleteCamera = async (cam: TrafficCameraItem) => {
    if (!token || !isAdmin) return;
    if (!window.confirm(`Xóa camera "${cam.name}" (${cam.code}) khỏi bản đồ?`)) return;
    try {
      const res = await fetch(`${CONFIG.API_BASE_URL}/cameras/${cam.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        setCameras((prev) => prev.filter((c) => c.id !== cam.id));
      }
    } catch (err) {
      console.error('Error deleting camera:', err);
    }
  };

  // Sync refetch on filter change
  useEffect(() => {
    fetchRoutes();
  }, [facilityFilter, statusFilter]);

  // Establish Socket.io connection & join channels
  useEffect(() => {
    const socketUrl = getSocketUrl();
    console.log(`[Socket] Connecting to server at: ${socketUrl}`);
    const socket = io(socketUrl, {
      transports: ['websocket'],
      auth: { token }
    });

    socketRef.current = socket;

    socket.on('connect', () => {
      console.log('[Socket] Connected to real-time tracking gateway. ID:', socket.id);
      socket.emit('join:admin');
    });

    // Listen for live location updates from drivers
    socket.on('driver:location_changed', (data: {
      routeId: string;
      latitude: number;
      longitude: number;
      speedMps?: number | null;
      headingDegrees?: number | null;
      accuracyMeters?: number | null;
      isSimulated?: boolean;
      recordedAt?: string;
    }) => {
      console.log('[Socket] Live GPS update received:', data);

      // 1. Update the coordinate in the general route list (ignore late GPS packets for terminal routes)
      setRoutes(prevRoutes =>
        prevRoutes.map(route => {
          if (route.id === data.routeId) {
            if (route.status === 'COMPLETED' || route.status === 'CANCELLED') {
              return { ...route, currentGpsLocation: null };
            }
            return {
              ...route,
              currentGpsLocation: {
                latitude: data.latitude,
                longitude: data.longitude,
                speedMps: data.speedMps,
                headingDegrees: data.headingDegrees,
                accuracyMeters: data.accuracyMeters,
                isSimulated: data.isSimulated,
                recordedAt: data.recordedAt
              }
            };
          }
          return route;
        })
      );

      // 2. If it's the currently selected active route, update its detail coordinates
      setSelectedRoute(prevSelected => {
        if (
          prevSelected &&
          prevSelected.id === data.routeId &&
          prevSelected.status !== 'COMPLETED' &&
          prevSelected.status !== 'CANCELLED'
        ) {
          return {
            ...prevSelected,
            currentGpsLocation: {
              latitude: data.latitude,
              longitude: data.longitude,
              speedMps: data.speedMps,
              headingDegrees: data.headingDegrees,
              accuracyMeters: data.accuracyMeters,
              isSimulated: data.isSimulated,
              recordedAt: data.recordedAt
            }
          };
        }
        return prevSelected;
      });
    });

    // Listen for live camera updates & traffic violations
    socket.on('cameras:updated', () => {
      fetchCameras();
    });

    socket.on('driver:violation_recorded', (violation: DriverViolationItem) => {
      setLiveViolationToast(violation);
      if (violationToastTimerRef.current) {
        clearTimeout(violationToastTimerRef.current);
      }
      violationToastTimerRef.current = setTimeout(() => {
        setLiveViolationToast(null);
      }, 8000);

      if (violation.routeId) {
        setViolationCountsByRoute((prev) => ({
          ...prev,
          [violation.routeId]: (prev[violation.routeId] || 0) + 1,
        }));
      }

      if (selectedRouteIdRef.current === violation.routeId) {
        setRouteViolations((prev) => [
          violation,
          ...prev.filter((item) => item.id !== violation.id),
        ]);
      }
    });

    // 3. Listen for duty status changes and route events
    socket.on('routes_updated', () => {
      console.log('[Socket] routes_updated received, refetching routes...');
      fetchRoutes();
    });

    socket.on('driver:duty_status_changed', (data: any) => {
      console.log('[Socket] driver:duty_status_changed received:', data);
      fetchRoutes();
    });

    socket.on('route:assigned', () => {
      fetchRoutes();
    });

    socket.on('route:reset', () => {
      fetchRoutes();
    });

    socket.on('disconnect', () => {
      console.log('[Socket] Disconnected from gateway');
    });

    return () => {
      if (socket) {
        socket.emit('leave:admin');
        socket.disconnect();
      }
    };
  }, [token]);

  // Periodic background sync every 6 seconds as a failsafe
  useEffect(() => {
    const interval = setInterval(() => {
      fetchRoutes();
    }, 6000);
    return () => clearInterval(interval);
  }, [token, facilityFilter, statusFilter]);

  // Clean up simulation & violation timer on unmount
  useEffect(() => {
    return () => {
      if (simIntervalRef.current) {
        clearInterval(simIntervalRef.current);
      }
      if (violationToastTimerRef.current) {
        clearTimeout(violationToastTimerRef.current);
      }
    };
  }, []);

  // Fetch OSRM Route Geometry (starting from startFacility -> grouped stops -> optional return leg) and autofit bounds
  useEffect(() => {
    const map = mapRef.current;
    if (!selectedRouteId || !routePathPlan) {
      setRouteGeometry([]);
      setReturnGeometry([]);
      return;
    }

    let cancelled = false;

    const fitCoords = (cList: [number, number][]) => {
      if (!map || cList.length === 0) return;
      const lons = cList.map((c) => c[0]);
      const lats = cList.map((c) => c[1]);
      const minLon = Math.min(...lons);
      const maxLon = Math.max(...lons);
      const minLat = Math.min(...lats);
      const maxLat = Math.max(...lats);
      if (minLon === maxLon && minLat === maxLat) {
        map.flyTo({ center: [minLon, minLat], zoom: 14, duration: 800 });
        return;
      }
      map.fitBounds([minLon, minLat, maxLon, maxLat], {
        padding: { top: 90, bottom: 90, left: 90, right: 90 },
        duration: 900,
      });
    };

    const fetchOsrmLeg = async (
      waypoints: [number, number][]
    ): Promise<[number, number][]> => {
      if (waypoints.length < 2) return waypoints;
      try {
        const coordsString = waypoints.map((c) => `${c[0]},${c[1]}`).join(';');
        const url = `https://router.project-osrm.org/route/v1/driving/${coordsString}?overview=full&geometries=geojson`;
        const res = await fetch(url);
        const data = await res.json();
        if (data.code === 'Ok' && data.routes && data.routes.length > 0) {
          return data.routes[0].geometry.coordinates as [number, number][];
        }
      } catch (err) {
        console.error('Failed to fetch OSRM route:', err);
      }
      return waypoints;
    };

    const loadRouteGeometry = async () => {
      const [outboundCoords, returnCoords] = await Promise.all([
        fetchOsrmLeg(routePathPlan.outboundWaypoints),
        fetchOsrmLeg(routePathPlan.returnWaypoints),
      ]);
      if (cancelled) return;

      setRouteGeometry(outboundCoords);
      setReturnGeometry(returnCoords);

      const allBoundsCoords: [number, number][] = [
        ...(routePathPlan.depotCoords ? [routePathPlan.depotCoords] : []),
        ...(routePathPlan.endDepotCoords ? [routePathPlan.endDepotCoords] : []),
        ...outboundCoords,
        ...returnCoords,
      ];
      if (lastFitRouteIdRef.current !== selectedRouteId) {
        lastFitRouteIdRef.current = selectedRouteId;
        fitCoords(allBoundsCoords);
      }
    };

    loadRouteGeometry();

    return () => {
      cancelled = true;
    };
  }, [selectedRouteId, routePathPlan]);

  // Simulation implementation
  const handleToggleSimulation = () => {
    if (isSimulating) {
      // Stop Simulation
      if (simIntervalRef.current) {
        clearInterval(simIntervalRef.current);
        simIntervalRef.current = null;
      }
      setIsSimulating(false);
      setSimulationIndex(0);
      return;
    }

    if (!selectedRoute || !selectedRoute.stops || selectedRoute.stops.length === 0) {
      alert('Không có thông tin điểm dừng để mô phỏng.');
      return;
    }

    // Start Simulation
    setIsSimulating(true);
    setSimulationIndex(0);

    // Generate route coordinate steps
    const steps: { lat: number; lng: number }[] = [];

    if (routeGeometry && routeGeometry.length > 0) {
      // Use OSRM road coordinates
      // Downsample to keep the simulation speed reasonable (max 45 steps)
      const maxSteps = 45;
      if (routeGeometry.length > maxSteps) {
        const factor = Math.ceil(routeGeometry.length / maxSteps);
        for (let i = 0; i < routeGeometry.length; i += factor) {
          steps.push({
            lng: routeGeometry[i][0],
            lat: routeGeometry[i][1]
          });
        }
        // Ensure last coordinate is included
        const lastCoord = routeGeometry[routeGeometry.length - 1];
        if (steps[steps.length - 1].lng !== lastCoord[0] || steps[steps.length - 1].lat !== lastCoord[1]) {
          steps.push({
            lng: lastCoord[0],
            lat: lastCoord[1]
          });
        }
      } else {
        routeGeometry.forEach(coord => {
          steps.push({
            lng: coord[0],
            lat: coord[1]
          });
        });
      }
    } else {
      // Straight-line fallback
      const stopsList = selectedRoute.stops;
      let currentLat = 10.762622;
      let currentLng = 106.660172;

      stopsList.forEach((stop) => {
        const nextLat = stop.latitude;
        const nextLng = stop.longitude;

        for (let i = 0; i < 5; i++) {
          const ratio = i / 5;
          steps.push({
            lat: currentLat + (nextLat - currentLat) * ratio,
            lng: currentLng + (nextLng - currentLng) * ratio
          });
        }
        steps.push({
          lat: nextLat,
          lng: nextLng
        });
        currentLat = nextLat;
        currentLng = nextLng;
      });
    }

    let currentStepIndex = 0;

    simIntervalRef.current = setInterval(() => {
      if (currentStepIndex >= steps.length) {
        // Loop back or stop
        clearInterval(simIntervalRef.current!);
        simIntervalRef.current = null;
        setIsSimulating(false);
        setSimulationIndex(0);
        return;
      }

      const point = steps[currentStepIndex];
      setSimulationIndex(currentStepIndex);

      // Emit simulated GPS location through Socket
      if (socketRef.current && socketRef.current.connected) {
        const mockData = {
          routeId: selectedRoute.id,
          latitude: point.lat,
          longitude: point.lng,
          speedMps: 8.5 + Math.random() * 4,
          headingDegrees: Math.floor(Math.random() * 360),
          accuracyMeters: 4.5,
          isSimulated: true
        };
        console.log('[Simulate] Emitting location update:', mockData);
        socketRef.current.emit('driver:update_location', mockData);
      }

      currentStepIndex++;
    }, 3000); // Emits update every 3 seconds to keep it active
  };

  // Helper to extract driver name safely from direct property or nested driverVehicleAssignment
  const getDriverName = (driverObj?: any, directDriver?: any) => {
    const target = directDriver || driverObj;
    if (!target) return '';
    return target.fullName || target.user?.fullName || target.employeeCode || '';
  };

  // Filters routes locally based on search query
  const filteredRoutes = routes.filter(route => {
    const term = searchTerm.toLowerCase().trim();
    if (!term) return true;

    const driverName = getDriverName(route.driverVehicleAssignment?.driver, route.driver);
    const vehiclePlate = route.driverVehicleAssignment?.vehicle?.licensePlate || route.vehicle?.licensePlate || '';

    return (
      route.routeCode.toLowerCase().includes(term) ||
      driverName.toLowerCase().includes(term) ||
      vehiclePlate.toLowerCase().includes(term) ||
      route.startFacility.facilityName.toLowerCase().includes(term)
    );
  });

  return (
    <div className="flex flex-col lg:flex-row h-[calc(100vh-140px)] gap-4 font-montserrat">

      {/* 1. LEFT SIDEBAR: Routes list and Filters */}
      <div className="w-full lg:w-96 bg-white rounded-lg border border-[#e2e8f0] shadow-soft flex flex-col h-full overflow-hidden shrink-0">

        {/* Header and Search */}
        <div className="p-4 border-b border-[#e2e8f0] bg-gray-50/50 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-gray-800 flex items-center gap-2">
              <Earth size={16} className="text-[#bc0100] animate-pulse" />
              <span>Định vị thời gian thực</span>
            </h3>
            <div className="flex items-center gap-1.5">
              {isStaffOnly && facilityFilter !== userAssignedFacilityId && (
                <span className="text-[9px] text-amber-700 bg-amber-50 px-2 py-0.5 rounded border border-amber-200 font-bold" title="Nhân viên chỉ có quyền xem thông tin kho khác. Thao tác gom cụm bị khóa.">
                  🔒 Chỉ xem
                </span>
              )}

              {isAdminOrStaff && canOperateOnCurrentFacility && (
                <>
                  <button
                    onClick={handleRunAiOptimization}
                    className="bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white px-2.5 py-1 rounded text-[10px] font-bold uppercase tracking-wider transition-colors flex items-center gap-1 cursor-pointer shadow-sm"
                    title="Kích hoạt thuật toán AI K-Means & VRP gom cụm phân đơn cho tài xế"
                  >
                    <Bot size={12} />
                    <span>AI Gom Cụm</span>
                  </button>
                </>
              )}
              <button
                onClick={() => fetchRoutes(selectedRouteId || undefined)}
                className="p-1 hover:bg-gray-200 rounded text-gray-500 transition-colors"
                title="Làm mới"
              >
                <RefreshCw size={14} />
              </button>
            </div>
          </div>

          {error && (
            <div className="p-3 bg-red-50 border border-red-200 text-red-600 text-[10px] font-bold rounded flex items-center gap-2">
              <AlertCircle size={14} />
              <span>{error}</span>
            </div>
          )}

          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
            <input
              type="text"
              placeholder="Tìm mã lộ trình, tài xế..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-8 pr-4 py-2 border border-[#e2e8f0] rounded text-xs focus:border-[#bc0100] outline-none transition-colors"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            {isStaffOnly ? (
              <div
                className="px-2 py-1.5 border border-[#e2e8f0] bg-slate-50 rounded text-[10px] font-bold text-gray-700 flex items-center gap-1.5 truncate shadow-xs"
                title="Phạm vi giám sát cố định: Bưu cục được phân công quản lý"
              >
                <Building2 size={13} className="text-[#bc0100] shrink-0" />
                <span className="truncate">
                  {facilities.find(f => f.id === userAssignedFacilityId)?.facilityName || 'Bưu cục phân công'}
                </span>
              </div>
            ) : (
              <select
                value={facilityFilter}
                onChange={(e) => setFacilityFilter(e.target.value)}
                className="px-2 py-1.5 border border-[#e2e8f0] rounded text-[10px] font-bold outline-none bg-white text-gray-600 focus:border-[#bc0100]"
              >
                <option value="">Tất cả bưu cục ({facilities.length})</option>
                {facilities.map(fac => (
                  <option key={fac.id} value={fac.id}>{fac.facilityName}</option>
                ))}
              </select>
            )}

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-2 py-1.5 border border-[#e2e8f0] rounded text-[10px] font-bold outline-none bg-white text-gray-600"
            >
              <option value="">Tất cả trạng thái</option>
              <option value="PLANNED">Đã lên kế hoạch</option>
              <option value="ASSIGNED">Đã phân bổ</option>
              <option value="IN_PROGRESS">Đang di chuyển</option>
              <option value="COMPLETED">Đã hoàn thành</option>
            </select>
          </div>
        </div>

        {/* Routes list */}
        <div className="flex-1 overflow-y-auto divide-y divide-[#e2e8f0]">
          {loading && routes.length === 0 ? (
            <div className="p-8 text-center flex flex-col items-center gap-2 text-gray-400">
              <Loader2 className="animate-spin text-[#bc0100]" size={24} />
              <span className="text-[10px] uppercase font-bold tracking-wider">Đang tải lộ trình...</span>
            </div>
          ) : filteredRoutes.length === 0 ? (
            <div className="p-8 text-center text-gray-400">
              <span className="text-xs">Không tìm thấy lộ trình phù hợp</span>
            </div>
          ) : (
            filteredRoutes.map((route) => {
              const isSelected = selectedRouteId === route.id;
              const isTrackableRoute = route.status === 'IN_PROGRESS' || route.status === 'ASSIGNED';
              const isOnline = isTrackableRoute && !!route.currentGpsLocation;

              return (
                <div
                  key={route.id}
                  onClick={() => handleSelectRoute(route.id)}
                  className={`p-4 cursor-pointer transition-all border-l-4 ${isSelected
                    ? 'bg-[#bc0100]/5 border-[#bc0100]'
                    : 'border-transparent hover:bg-gray-50/50'
                    }`}
                >
                  <div className="flex justify-between items-start">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-gray-800 text-xs">{route.routeCode}</span>
                        {isOnline && (
                          <span className="relative flex h-2 w-2">
                            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-400 opacity-75"></span>
                            <span className="relative inline-flex rounded-full h-2 w-2 bg-green-500"></span>
                          </span>
                        )}
                        {Array.isArray(route.adjustmentLogs) &&
                          route.adjustmentLogs.some((l) => l.adjustmentType === 'INCIDENT_STOP') && (
                            <span
                              className="inline-flex items-center px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300 text-[8px] font-extrabold uppercase"
                              title={
                                route.adjustmentLogs.find((l) => l.adjustmentType === 'INCIDENT_STOP')
                                  ?.reason || 'Tài xế báo dừng sự cố giữa tuyến'
                              }
                            >
                              Sự cố
                            </span>
                          )}
                        {(violationCountsByRoute[route.id] || 0) > 0 && (
                          <span
                            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-red-100 text-red-700 border border-red-200 text-[8px] font-extrabold uppercase"
                            title="Số vi phạm giao thông ghi nhận trên lộ trình"
                          >
                            <ShieldAlert size={9} />
                            {violationCountsByRoute[route.id]}
                          </span>
                        )}
                      </div>
                      <p className="text-[10px] text-gray-500 font-medium mt-0.5">
                        Tài xế: <span className="font-semibold text-gray-700">{getDriverName(route.driverVehicleAssignment?.driver, route.driver) || 'Chưa gán'}</span>
                      </p>
                    </div>

                    <span className={`inline-flex items-center px-2 py-0.5 rounded text-[8px] font-extrabold uppercase ${route.status === 'IN_PROGRESS'
                      ? 'bg-blue-50 text-blue-700 border border-blue-200'
                      : route.status === 'COMPLETED'
                        ? 'bg-green-50 text-green-700 border border-green-200'
                        : 'bg-gray-100 text-gray-600'
                      }`}>
                      {route.status === 'IN_PROGRESS' ? 'Đang giao' : route.status === 'COMPLETED' ? 'Đã xong' : 'Chưa chạy'}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-1 mt-3 text-[10px] text-gray-400 font-mono">
                    <span className="flex items-center gap-1">
                      <Truck size={10} /> {route.driverVehicleAssignment?.vehicle?.licensePlate || route.vehicle?.licensePlate || 'Xe máy Bưu cục'}
                    </span>
                    <span className="flex items-center gap-1 justify-end">
                      <Clock size={10} /> {route.plannedDurationMin} phút
                    </span>
                    <span className="flex items-center gap-1">
                      <MapPin size={10} /> {route.totalStops} điểm dừng
                    </span>
                    <span className="flex items-center gap-1 justify-end">
                      <Navigation size={10} /> {Number(route.plannedDistanceKm).toFixed(1)} km
                    </span>
                  </div>

                  {Array.isArray(route.stops) && route.stops.length > 0 && route.stops.every((s) => s.stopType === 'PICKUP') ? (
                    <p className="mt-1.5 text-[9px] text-slate-500">
                      Lấy hàng: Tài xế → điểm #1, #2... → Kho đích quản lý đơn
                    </p>
                  ) : (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setQrModalRoute(route);
                      }}
                      className="mt-3 w-full py-1.5 px-3 bg-[#161D25] hover:bg-black text-white text-[10px] font-bold rounded flex items-center justify-center gap-1.5 transition-all shadow-xs cursor-pointer active:scale-98"
                    >
                      <QrCode size={12} className="text-[#bc0100]" />
                      <span>Xem mã QR Sọt & Scan ({route.routeCode})</span>
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* 2. RIGHT SIDE: Real-time map & Route Details */}
      <div className="flex-1 bg-white rounded-lg border border-[#e2e8f0] shadow-soft overflow-hidden flex flex-col relative h-full">

        {/* Map Container */}
        <div className="flex-1 relative">
          {(() => {
            const firstStopCoord =
              groupedStops.length > 0
                ? ([groupedStops[0].longitude, groupedStops[0].latitude] as [number, number])
                : null;
            const centerCoords: [number, number] =
              routePathPlan?.depotCoords ||
              firstStopCoord ||
              (selectedRoute?.currentGpsLocation
                ? [
                    Number(selectedRoute.currentGpsLocation.longitude),
                    Number(selectedRoute.currentGpsLocation.latitude),
                  ]
                : [106.7625, 10.8495]);

            const showDistinctEndDepot = Boolean(
              routePathPlan?.endDepotCoords &&
                (!routePathPlan.depotCoords ||
                  distanceMeters(
                    routePathPlan.depotCoords[1],
                    routePathPlan.depotCoords[0],
                    routePathPlan.endDepotCoords[1],
                    routePathPlan.endDepotCoords[0]
                  ) > 25)
            );

            return (
              <Map
                ref={(instance) => {
                  mapRef.current = instance;
                  setMapInstance((prev) => (prev === instance ? prev : instance));
                }}
                center={centerCoords}
                zoom={12}
                className="w-full h-full"
              >
                {/* Draw Outbound Route Polyline (Lấy: Tài xế -> #1 -> ... | Giao: Kho -> #1 -> ...) */}
                {routeGeometry.length >= 2 && (
                  <MapRoute
                    id="outbound-route"
                    coordinates={routeGeometry}
                    color="#bc0100"
                    width={4.5}
                    opacity={0.9}
                  />
                )}

                {/* Draw Return/Destination Leg (Chiều về Kho đích hoặc Hoàn kho) */}
                {returnGeometry.length >= 2 && (
                  <MapRoute
                    id="return-route"
                    coordinates={returnGeometry}
                    color="#0284c7"
                    width={3.5}
                    opacity={0.85}
                    dashArray={[3, 3]}
                  />
                )}

                {/* Managing Facility Marker (Kho đích với tuyến Lấy hàng | Kho xuất phát với tuyến Giao hàng) */}
                {routePathPlan?.depotCoords && (
                  <MapMarker
                    longitude={routePathPlan.depotCoords[0]}
                    latitude={routePathPlan.depotCoords[1]}
                  >
                    <MarkerContent>
                      <div className="relative group flex items-center justify-center cursor-pointer z-20">
                        <span className="animate-ping absolute inline-flex h-9 w-9 rounded-full bg-indigo-500 opacity-60"></span>
                        <div className="relative flex items-center gap-1.5 bg-indigo-950 text-amber-300 border-2 border-amber-400 px-2.5 py-1 rounded-full shadow-xl font-extrabold text-[10px] uppercase tracking-wider">
                          <Building2 size={14} className="text-amber-400 shrink-0" />
                          <span>
                            {routePathPlan.isPurePickup ? 'KHO ĐÍCH: ' : 'KHO: '}
                            {routePathPlan.depotCode || routePathPlan.depotName}
                          </span>
                        </div>
                      </div>
                    </MarkerContent>
                    <MarkerPopup closeButton={false}>
                      <div className="p-2 text-[11px] max-w-[230px]">
                        <div className="font-extrabold text-indigo-700 flex items-center gap-1 mb-1">
                          <Building2 size={14} />
                          <span>{routePathPlan.depotName}</span>
                        </div>
                        <p className="text-[10px] font-bold text-slate-600">
                          {routePathPlan.isPurePickup
                            ? 'Bưu cục quản lý đơn hàng (Kho đích bàn giao)'
                            : 'Bưu cục xuất phát giao hàng'}
                        </p>
                        {routePathPlan.depotCode && (
                          <p className="text-slate-600 text-[10px] mt-0.5">
                            Mã bưu cục: <span className="font-bold text-slate-800">{routePathPlan.depotCode}</span>
                          </p>
                        )}
                        {routePathPlan.depotAddressLine && (
                          <p className="text-slate-500 text-[9px] mt-1 italic border-t border-slate-100 pt-1">
                            📍 {routePathPlan.depotAddressLine}
                          </p>
                        )}
                      </div>
                    </MarkerPopup>
                  </MapMarker>
                )}

                {/* Distinct Destination Facility Marker (khi tuyến trung chuyển có Kho đích khác Kho xuất phát) */}
                {showDistinctEndDepot && routePathPlan?.endDepotCoords && (
                  <MapMarker
                    longitude={routePathPlan.endDepotCoords[0]}
                    latitude={routePathPlan.endDepotCoords[1]}
                  >
                    <MarkerContent>
                      <div className="flex items-center gap-1 bg-sky-900 text-white border-2 border-white px-2.5 py-1 rounded-full shadow-xl font-extrabold text-[10px] uppercase tracking-wider cursor-pointer z-20">
                        <Building2 size={13} className="text-sky-300 shrink-0" />
                        <span>ĐÍCH: {routePathPlan.endDepotCode || routePathPlan.endDepotName}</span>
                      </div>
                    </MarkerContent>
                    <MarkerPopup closeButton={false}>
                      <div className="p-2 text-[11px] max-w-[220px]">
                        <div className="font-extrabold text-sky-700 flex items-center gap-1 mb-1">
                          <Building2 size={14} />
                          <span>{routePathPlan.endDepotName}</span>
                        </div>
                        {routePathPlan.endDepotAddressLine && (
                          <p className="text-slate-500 text-[9px] italic">
                            📍 {routePathPlan.endDepotAddressLine}
                          </p>
                        )}
                      </div>
                    </MarkerPopup>
                  </MapMarker>
                )}

                {/* Grouped Route Stop Flags (Xanh dương = đang thực hiện | Slate = tiếp theo | Vàng = dở | Xanh lá = xong) */}
                {groupedStops.map((group) => {
                  const hasMultipleOrders = group.stops.length > 1;
                  const nearManagingDepot = Boolean(
                    routePathPlan?.depotCoords &&
                      distanceMeters(
                        routePathPlan.depotCoords[1],
                        routePathPlan.depotCoords[0],
                        group.latitude,
                        group.longitude
                      ) < 80
                  );
                  const pinBg =
                    group.clusterStatus === 'COMPLETED'
                      ? 'bg-emerald-700 border-emerald-100'
                      : group.isActive
                        ? 'bg-[#1D4ED8] border-white ring-2 ring-blue-400/50'
                        : group.clusterStatus === 'PARTIAL'
                          ? 'bg-amber-600 border-amber-100'
                          : 'bg-slate-600 border-white';
                  const stemBg =
                    group.clusterStatus === 'COMPLETED'
                      ? 'bg-emerald-700'
                      : group.isActive
                        ? 'bg-[#1D4ED8]'
                        : group.clusterStatus === 'PARTIAL'
                          ? 'bg-amber-700'
                          : 'bg-slate-600';

                  return (
                    <MapMarker key={group.key} longitude={group.longitude} latitude={group.latitude}>
                      <MarkerContent>
                        <div className={`flex flex-col items-center cursor-pointer group ${group.isActive ? 'z-30' : 'z-10'}`}>
                          <div
                            className={`flex items-center gap-1 rounded-full border-2 px-2 py-0.5 text-[10px] font-extrabold text-white shadow-lg transition-transform group-hover:scale-110 ${pinBg}`}
                          >
                            <Flag size={10} className="shrink-0 fill-current" />
                            <span>
                              {group.isActive ? `Đang tới #${group.pointIndex}` : `Điểm ${group.pointIndex}`}
                            </span>
                            {hasMultipleOrders && (
                              <span className="ml-0.5 rounded-full bg-slate-900/90 px-1.5 py-px text-[9px] font-black text-amber-300">
                                {group.stops.length} đơn
                              </span>
                            )}
                          </div>
                          <div className={`h-2 w-0.5 ${stemBg}`} />
                        </div>
                        {!nearManagingDepot && (
                          <MarkerLabel
                            position="bottom"
                            className="bg-white/95 text-slate-700 border border-slate-200 px-1.5 py-0.5 rounded shadow-xs text-[9px] font-bold max-w-[140px] truncate z-0"
                          >
                            {group.shortAddress}
                          </MarkerLabel>
                        )}
                      </MarkerContent>
                      <MarkerPopup closeButton={false}>
                        <div className="p-1.5 text-[10px] w-[240px] max-w-[260px] space-y-1.5 font-sans">
                          <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-1">
                            <span className="font-extrabold text-slate-800 flex items-center gap-1">
                              <Flag size={12} className="text-[#bc0100]" />
                              <span>Điểm dừng #{group.pointIndex}</span>
                            </span>
                            <span className={`px-1.5 py-0.5 rounded font-bold text-[9px] ${
                              hasMultipleOrders
                                ? 'bg-red-50 text-[#bc0100] border border-red-200'
                                : 'bg-slate-100 text-slate-700'
                            }`}>
                              {group.stops.length} đơn ({group.completedCount}/{group.stops.length} xong)
                            </span>
                          </div>

                          <p className="text-slate-600 text-[10px] leading-snug">
                            📍 {group.address}
                          </p>

                          <div className="max-h-40 overflow-y-auto space-y-1 pt-0.5">
                            {group.stops.map((item) => (
                              <div
                                key={item.stopId}
                                className={`flex items-center justify-between gap-1.5 rounded border px-1.5 py-1 ${
                                  item.isCompleted
                                    ? 'bg-emerald-50/70 border-emerald-200'
                                    : 'bg-slate-50 border-slate-200'
                                }`}
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1 font-bold text-slate-800">
                                    <Package size={10} className="text-[#bc0100] shrink-0" />
                                    <span className="truncate font-mono">{item.orderCode}</span>
                                    <span className="text-[9px] font-semibold text-slate-500 shrink-0">
                                      ({item.stopTypeLabel})
                                    </span>
                                  </div>
                                  {item.customerName && (
                                    <p className="text-[9px] text-slate-500 truncate pl-3.5">
                                      {item.customerName}
                                    </p>
                                  )}
                                </div>
                                <span
                                  className={`px-1 py-0.5 rounded text-[8px] font-bold shrink-0 ${
                                    item.isCompleted
                                      ? 'bg-emerald-600 text-white'
                                      : 'bg-amber-100 text-amber-800'
                                  }`}
                                >
                                  {item.isCompleted ? 'Xong' : `Đơn #${item.sequence}`}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      </MarkerPopup>
                    </MapMarker>
                  );
                })}

                {/* Live Driver Markers (Chỉ hiển thị xe của chuyến đang chạy IN_PROGRESS hoặc tuyến ASSIGNED đang chọn mô phỏng) */}
                {routes
                  .filter(
                    (r) =>
                      r.currentGpsLocation &&
                      (r.status === 'IN_PROGRESS' ||
                        (r.status === 'ASSIGNED' && r.id === selectedRouteId))
                  )
                  .map((r) => {
                    const heading = r.currentGpsLocation?.headingDegrees;
                    const hasHeading = typeof heading === 'number' && Number.isFinite(heading);
                    return (
                  <MapMarker
                    key={`driver-${r.id}`}
                    longitude={r.currentGpsLocation!.longitude}
                    latitude={r.currentGpsLocation!.latitude}
                  >
                    <MarkerContent>
                      <div className="relative flex h-10 w-10 items-center justify-center rounded-full border-2 border-green-500 bg-slate-900 shadow-lg cursor-pointer">
                        {hasHeading && (
                          <div
                            className="absolute inset-0 pointer-events-none"
                            style={{ transform: `rotate(${heading}deg)` }}
                          >
                            <span className="absolute -top-2 left-1/2 -translate-x-1/2 w-0 h-0 border-l-[5px] border-r-[5px] border-b-[7px] border-l-transparent border-r-transparent border-b-green-400" />
                          </div>
                        )}
                        <Truck className="h-5 w-5 text-white" />
                        <span className="absolute -inset-1 animate-ping rounded-full border-2 border-green-400/40 opacity-75"></span>
                        {r.currentGpsLocation?.isSimulated && (
                          <span className="absolute -bottom-2 bg-amber-400 text-slate-950 text-[7px] font-black px-1 rounded shadow-xs">
                            SIM
                          </span>
                        )}
                      </div>
                    </MarkerContent>
                    <MarkerPopup closeButton={false}>
                      <div className="p-2 text-xs font-sans max-w-[215px]">
                        <div className="flex items-center justify-between gap-2">
                          <h4 className="font-bold text-slate-800">{getDriverName(r.driverVehicleAssignment?.driver, r.driver) || 'Tài xế'}</h4>
                          {r.currentGpsLocation?.isSimulated && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[9px] font-bold">
                              Mô phỏng
                            </span>
                          )}
                        </div>
                        <p className="text-[10px] text-slate-400 font-mono mt-0.5">{r.routeCode}</p>
                        <div className="mt-2 space-y-1 text-slate-600">
                          <p>Vận tốc: <span className="font-bold text-slate-800">
                            {r.currentGpsLocation!.speedMps
                              ? `${Math.round(r.currentGpsLocation!.speedMps * 3.6)} km/h`
                              : 'Đang dừng'}
                          </span></p>
                          {hasHeading && (
                            <p className="flex items-center gap-1">
                              <Compass size={11} className="text-slate-400" />
                              <span>Hướng di chuyển: <strong className="text-slate-800">{Math.round(heading!)}°</strong></span>
                            </p>
                          )}
                          <p>Tọa độ: <span className="font-mono">{r.currentGpsLocation!.latitude.toFixed(5)}, {r.currentGpsLocation!.longitude.toFixed(5)}</span></p>
                          <p className="text-[9px] text-gray-400 italic">Cập nhật: {r.currentGpsLocation!.recordedAt ? new Date(r.currentGpsLocation!.recordedAt).toLocaleTimeString('vi-VN') : 'Vừa xong'}</p>
                        </div>
                      </div>
                    </MarkerPopup>
                  </MapMarker>
                    );
                  })}

                {/* Camera phạt nguội trên ngã tư / trục đường chính */}
                <CameraMapOverlay
                  cameras={cameras}
                  visible={showCameras}
                  isAdmin={Boolean(isAdmin)}
                  onToggleActive={handleToggleCameraActive}
                  onDeleteCamera={handleDeleteCamera}
                />

                {/* Marker các điểm vi phạm giao thông ghi nhận trên tuyến */}
                {routeViolations.map((v) => (
                  <MapMarker key={`viol-${v.id}`} longitude={v.longitude} latitude={v.latitude}>
                    <MarkerContent>
                      <div
                        className="relative flex h-6 w-6 items-center justify-center rounded-full border-2 border-white bg-red-600 text-white shadow-md cursor-pointer"
                        title={`${formatViolationTypeLabel(v.violationType)} (${v.recordedSpeedKmh ?? '--'} km/h)`}
                      >
                        <ShieldAlert className="h-3.5 w-3.5" />
                      </div>
                    </MarkerContent>
                    <MarkerPopup closeButton={false}>
                      <div className="p-2 text-[11px] max-w-[235px] space-y-1 font-sans">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-extrabold text-red-700">
                            {formatViolationTypeLabel(v.violationType)}
                          </span>
                          {v.isSimulated && (
                            <span className="px-1 py-0.5 rounded bg-amber-100 text-amber-800 text-[9px] font-bold">
                              Mô phỏng
                            </span>
                          )}
                        </div>
                        {v.cameraName && (
                          <p className="text-[10px] font-semibold text-slate-700">📷 {v.cameraName}</p>
                        )}
                        {v.recordedSpeedKmh != null && (
                          <p className="text-[10px] text-slate-600">
                            Tốc độ ghi nhận:{' '}
                            <span className="font-bold text-red-700">{v.recordedSpeedKmh}</span>
                            {v.speedLimitKmh != null ? ` / ${v.speedLimitKmh} km/h` : ' km/h'}
                          </p>
                        )}
                        {v.addressText && <p className="text-[10px] text-slate-500">📍 {v.addressText}</p>}
                        {v.description && <p className="text-[10px] text-slate-600 italic">{v.description}</p>}
                        <p className="text-[9px] text-slate-400">
                          {new Date(v.occurredAt).toLocaleTimeString('vi-VN')}
                        </p>
                      </div>
                    </MarkerPopup>
                  </MapMarker>
                ))}

                {/* Công cụ TẠM ADMIN đặt & snap camera Goong trên Map */}
                {isAdmin && (
                  <AdminCameraPlacementTool
                    mapInstance={mapInstance}
                    token={token}
                    isAdmin={Boolean(isAdmin)}
                    onCameraCreated={(created) =>
                      setCameras((prev) => [created, ...prev.filter((c) => c.id !== created.id)])
                    }
                  />
                )}

                <MapControls showZoom showCompass showFullscreen className="bottom-4 right-4" />
              </Map>
            );
          })()}

          {/* Live Toast cảnh báo vi phạm mới nhất từ App Tài xế */}
          {liveViolationToast && (
            <div className="absolute top-4 left-1/2 -translate-x-1/2 z-30 w-[90%] max-w-md bg-red-950/95 text-white border border-red-400 rounded-xl shadow-2xl px-3.5 py-2.5 flex items-start gap-2.5 backdrop-blur-md">
              <ShieldAlert size={18} className="text-red-400 shrink-0 mt-0.5 animate-pulse" />
              <div
                className="flex-1 min-w-0 cursor-pointer"
                onClick={() => {
                  if (liveViolationToast.routeId && liveViolationToast.routeId !== selectedRouteId) {
                    handleSelectRoute(liveViolationToast.routeId);
                  }
                  mapRef.current?.flyTo({
                    center: [liveViolationToast.longitude, liveViolationToast.latitude],
                    zoom: 16,
                    duration: 600,
                  });
                }}
              >
                <div className="flex items-center gap-2 text-[11px] font-extrabold text-red-200">
                  <span>CẢNH BÁO VI PHẠM • {liveViolationToast.routeCode || 'CHUYẾN GIAO'}</span>
                  {liveViolationToast.isSimulated && (
                    <span className="px-1.5 py-0.2 rounded bg-amber-400 text-slate-950 text-[9px] font-black">
                      DEMO
                    </span>
                  )}
                </div>
                <p className="text-xs font-bold text-white mt-0.5 truncate">
                  {formatViolationTypeLabel(liveViolationToast.violationType)}
                  {liveViolationToast.recordedSpeedKmh != null
                    ? ` (${liveViolationToast.recordedSpeedKmh} km/h)`
                    : ''}
                </p>
                <p className="text-[10px] text-red-200/80 truncate">
                  {liveViolationToast.driverName ? `${liveViolationToast.driverName} • ` : ''}
                  {liveViolationToast.cameraName || liveViolationToast.addressText || 'Nhấn để xem trên bản đồ'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setLiveViolationToast(null)}
                className="p-1 text-red-300 hover:text-white cursor-pointer"
              >
                <X size={14} />
              </button>
            </div>
          )}

          {/* Thanh công cụ Layer bản đồ góc dưới trái */}
          <div className="absolute bottom-4 left-4 z-10 flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowCameras((prev) => !prev)}
              className={`px-3 py-1.5 rounded-lg text-[11px] font-bold shadow-md border flex items-center gap-1.5 cursor-pointer transition-colors ${
                showCameras
                  ? 'bg-orange-600 text-white border-orange-500'
                  : 'bg-white/95 text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
              title="Bật/tắt lớp Camera phạt nguội trên bản đồ"
            >
              <Video size={13} />
              <span>Camera phạt nguội ({cameras.filter((c) => c.isActive).length})</span>
            </button>
            {routeViolations.length > 0 && (
              <div className="px-2.5 py-1.5 rounded-lg bg-red-600 text-white text-[11px] font-bold shadow-md flex items-center gap-1.5">
                <ShieldAlert size={13} />
                <span>{routeViolations.length} vi phạm tuyến</span>
              </div>
            )}
          </div>

          {/* Quick Simulation Controller overlay */}
          {selectedRoute && selectedRoute.status !== 'COMPLETED' && (
            <div
              className={`absolute top-4 left-4 bg-white/95 backdrop-blur-md rounded-lg border border-[#e2e8f0] shadow-md z-10 transition-all duration-200 ${isSimCardCollapsed ? 'p-2' : 'p-4 max-w-xs space-y-3'
                }`}
            >
              {isSimCardCollapsed ? (
                /* Giao diện thu gọn: 1 thanh capsule nhỏ gọn ở góc bản đồ */
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setIsSimCardCollapsed(false)}
                    className="flex items-center gap-1.5 px-2 py-1 bg-slate-50 hover:bg-slate-100 rounded text-gray-700 text-xs font-bold transition-colors cursor-pointer border border-gray-200/60"
                    title="Mở rộng trình mô phỏng GPS"
                  >
                    <Radio size={13} className={isSimulating ? "text-green-600 animate-pulse" : "text-gray-400"} />
                    <span className="text-[11px] font-bold">{selectedRoute.routeCode}</span>
                    <ChevronDown size={14} className="text-gray-400 ml-0.5" />
                  </button>

                  {/* Nút hành động nhanh ngay trên thanh thu gọn */}
                  <button
                    onClick={handleToggleSimulation}
                    className={`p-1.5 rounded transition-colors cursor-pointer ${isSimulating
                        ? 'bg-slate-900 hover:bg-slate-800 text-white'
                        : 'bg-[#bc0100] hover:bg-[#a00100] text-white'
                      }`}
                    title={isSimulating ? "Dừng mô phỏng" : "Bắt đầu mô phỏng"}
                  >
                    {isSimulating ? <Square size={12} fill="white" /> : <Play size={12} fill="white" />}
                  </button>
                </div>
              ) : (
                /* Giao diện mở rộng đầy đủ */
                <>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <span className="text-[9px] font-bold text-gray-400 uppercase tracking-widest">Trình mô phỏng GPS</span>
                      <h4 className="text-xs font-bold text-gray-800">{selectedRoute.routeCode}</h4>
                    </div>
                    <button
                      onClick={() => setIsSimCardCollapsed(true)}
                      className="p-1 hover:bg-gray-100 rounded text-gray-400 hover:text-gray-600 transition-colors cursor-pointer"
                      title="Thu gọn vào góc"
                    >
                      <ChevronUp size={16} />
                    </button>
                  </div>

                  <p className="text-[10px] text-gray-500">
                    Mô phỏng tín hiệu phát tọa độ GPS từ điện thoại di động tài xế lên hệ thống Socket.io & Redis.
                  </p>

                  {!isSimulating &&
                    selectedRoute.currentGpsLocation?.recordedAt &&
                    Date.now() - new Date(selectedRoute.currentGpsLocation.recordedAt).getTime() < 8000 && (
                      <div className="p-2 rounded bg-amber-50 border border-amber-200 text-amber-800 text-[10px] font-semibold">
                        App Tài xế đang phát GPS trực tiếp — không cần bật mô phỏng Web song song.
                      </div>
                    )}

                  <button
                    onClick={handleToggleSimulation}
                    className={`w-full py-2 px-4 rounded text-xs font-bold uppercase tracking-wider transition-colors flex items-center justify-center gap-2 cursor-pointer ${isSimulating
                      ? 'bg-slate-900 hover:bg-slate-800 text-white'
                      : 'bg-[#bc0100] hover:bg-[#a00100] text-white shadow-sm'
                      }`}
                  >
                    {isSimulating ? (
                      <>
                        <Square size={12} fill="white" />
                        <span>Dừng mô phỏng</span>
                      </>
                    ) : (
                      <>
                        <Play size={12} fill="white" />
                        <span>Bắt đầu mô phỏng</span>
                      </>
                    )}
                  </button>

                  {isSimulating && (
                    <div className="flex flex-col gap-1">
                      <div className="flex items-center gap-2 text-[10px] text-green-600 font-semibold animate-pulse">
                        <span className="h-1.5 w-1.5 rounded-full bg-green-500"></span>
                        <span>Đang truyền tín hiệu định vị...</span>
                      </div>
                      <span className="text-[9px] text-gray-400">Bước mô phỏng: {simulationIndex}</span>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        {/* Selected Route Info Footer Panel */}
        {selectedRoute && (
          <div className="bg-slate-50 border-t border-[#e2e8f0] p-4 shrink-0 flex flex-col md:flex-row justify-between items-start md:items-center gap-4 text-xs">
            <div className="flex items-center gap-4 flex-wrap">
              <div>
                <span className="text-[9px] font-bold text-gray-400 uppercase">Tài xế giao vận</span>
                <p className="font-bold text-gray-800">{getDriverName(selectedRoute.driverVehicleAssignment?.driver, selectedRoute.driver) || 'Chưa gán'}</p>
              </div>
              <div className="border-l border-gray-200 pl-4">
                <span className="text-[9px] font-bold text-gray-400 uppercase">Phương tiện gán</span>
                <p className="font-semibold text-gray-700">{selectedRoute.driverVehicleAssignment?.vehicle?.licensePlate || selectedRoute.vehicle?.licensePlate || 'Xe máy Bưu cục'}</p>
              </div>
              <div className="border-l border-gray-200 pl-4">
                <span className="text-[9px] font-bold text-gray-400 uppercase">
                  {routePathPlan?.isDirectExpress
                    ? 'Hành trình Hỏa tốc'
                    : routePathPlan?.isPurePickup
                      ? 'Bưu cục đích (Quản lý đơn)'
                      : 'Điểm xuất phát (Kho)'}
                </span>
                <p className="font-semibold text-gray-700">
                  {routePathPlan?.isDirectExpress
                    ? `Giao thẳng Point-to-Point (${routePathPlan?.depotName || selectedRoute.startFacility.facilityName})`
                    : routePathPlan?.depotName || selectedRoute.startFacility.facilityName}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3 flex-wrap justify-end">
              {routeViolations.length > 0 && (
                <div className="flex items-center gap-1.5 max-w-[360px] overflow-x-auto">
                  {routeViolations.slice(0, 4).map((v) => (
                    <button
                      key={`footer-viol-${v.id}`}
                      type="button"
                      onClick={() => {
                        mapRef.current?.flyTo({
                          center: [v.longitude, v.latitude],
                          zoom: 16,
                          duration: 600,
                        });
                      }}
                      className="px-2 py-1 rounded-lg bg-red-50 border border-red-200 text-red-700 hover:bg-red-100 transition-colors cursor-pointer text-left shrink-0"
                      title="Nhấn để phóng tới vị trí vi phạm"
                    >
                      <span className="text-[9px] font-extrabold uppercase flex items-center gap-1">
                        <ShieldAlert size={10} />
                        {formatViolationTypeLabel(v.violationType)}
                      </span>
                      <span className="text-[9px] text-red-600/90 truncate max-w-[140px] block">
                        {v.recordedSpeedKmh != null
                          ? `${v.recordedSpeedKmh} km/h • `
                          : ''}
                        {new Date(v.occurredAt).toLocaleTimeString('vi-VN')}
                      </span>
                    </button>
                  ))}
                </div>
              )}
              <div className="text-right">
                <span className="text-[9px] font-bold text-gray-400 uppercase">Trạng thái định vị</span>
                <p
                  className={`font-bold uppercase ${
                    selectedRoute.status === 'COMPLETED'
                      ? 'text-emerald-700'
                      : selectedRoute.status === 'CANCELLED'
                        ? 'text-slate-400'
                        : selectedRoute.currentGpsLocation
                          ? 'text-green-600'
                          : 'text-gray-400'
                  }`}
                >
                  {selectedRoute.status === 'COMPLETED'
                    ? 'Đã hoàn thành'
                    : selectedRoute.status === 'CANCELLED'
                      ? 'Đã hủy'
                      : selectedRoute.currentGpsLocation
                        ? 'Tín hiệu tốt'
                        : 'Ngoại tuyến'}
                </p>
              </div>
              {(selectedRoute.status === 'IN_PROGRESS' || selectedRoute.status === 'ASSIGNED') &&
                selectedRoute.currentGpsLocation?.speedMps !== undefined && (
                <div className="bg-white border border-[#e2e8f0] rounded-full h-10 w-10 flex flex-col items-center justify-center shadow-sm">
                  <span className="text-[8px] text-gray-400 font-extrabold -mb-0.5">KM/H</span>
                  <span className="font-bold text-gray-800 text-xs">
                    {Math.round((selectedRoute.currentGpsLocation.speedMps || 0) * 3.6)}
                  </span>
                </div>
              )}
            </div>
          </div>
        )}

      </div>

      <RouteOptimizationModal
        isOpen={isOptimizationModalOpen}
        onClose={() => {
          setIsOptimizationModalOpen(false);
          fetchRoutes();
        }}
        onSuccess={() => {
          fetchRoutes();
        }}
        token={token}
        facilityId={isAdmin ? (facilityFilter || undefined) : (userAssignedFacilityId || facilityFilter || undefined)}
        assignedFacility={user?.staffProfile?.assignedFacility || null}
        facilities={facilities}
        isAdmin={isAdmin}
      />

      {/* TOTE QR CODE SCAN MODAL */}
      {qrModalRoute && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-white rounded-xl shadow-2xl border border-gray-200 w-full max-w-md overflow-hidden flex flex-col max-h-[90vh]">
            <div className="px-5 py-4 border-b border-gray-100 bg-[#fafafa] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <QrCode size={20} className="text-[#bc0100]" />
                <div>
                  <h3 className="text-xs font-extrabold uppercase tracking-wider text-gray-800">
                    Mã QR Sọt Hàng (Tote Scan Code)
                  </h3>
                  <p className="text-[10px] font-mono text-gray-500">{qrModalRoute.routeCode}</p>
                </div>
              </div>
              <button
                onClick={() => setQrModalRoute(null)}
                className="p-1 hover:bg-gray-200 rounded-full transition-colors text-gray-400 hover:text-gray-600 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-4 text-center">
              {/* QR Code Container */}
              <div className="bg-gray-50 border border-gray-200 rounded-xl p-5 flex flex-col items-center justify-center">
                <img
                  src={`https://api.qrserver.com/v1/create-qr-code/?size=240x240&data=${encodeURIComponent(qrModalRoute.routeCode || qrModalRoute.id)}`}
                  alt="Mã QR Sọt"
                  className="w-48 h-48 rounded shadow-md border-2 border-white bg-white p-2"
                />
                <span className="mt-3 text-sm font-mono font-bold text-[#161D25] tracking-widest bg-gray-200/70 px-3 py-1 rounded">
                  {qrModalRoute.routeCode || qrModalRoute.id}
                </span>
                <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 px-3 py-2 rounded-lg mt-3 text-left leading-relaxed">
                  📱 <strong>Hướng dẫn Test cho Shipper:</strong><br />
                  Tài xế mở App <strong>Velocity Driver</strong> ➔ Nhấn <strong>Camera Quét QR</strong> ➔ Quét mã QR này trực tiếp từ màn hình máy tính để nhận sọt & chuyển đơn sang <strong>Đang đi giao (`OUT_FOR_DELIVERY`)</strong>.
                </p>
              </div>

              {/* Route Summary */}
              <div className="text-left text-xs space-y-2 bg-gray-50 p-3.5 rounded-lg border border-gray-200/70">
                <div className="flex justify-between border-b border-gray-200/50 pb-1.5">
                  <span className="text-gray-500 font-medium">Bưu cục phát:</span>
                  <span className="font-bold text-gray-800">{qrModalRoute.startFacility?.facilityName || 'Bưu cục'}</span>
                </div>
                <div className="flex justify-between border-b border-gray-200/50 pb-1.5">
                  <span className="text-gray-500 font-medium">Tài xế phụ trách:</span>
                  <span className="font-bold text-[#bc0100]">
                    {getDriverName(qrModalRoute.driverVehicleAssignment?.driver, qrModalRoute.driver) || 'Chưa gán'}
                  </span>
                </div>
                <div className="flex justify-between border-b border-gray-200/50 pb-1.5">
                  <span className="text-gray-500 font-medium">Phương tiện:</span>
                  <span className="font-mono font-semibold text-gray-700">
                    {qrModalRoute.driverVehicleAssignment?.vehicle?.licensePlate || qrModalRoute.vehicle?.licensePlate || 'Xe máy Bưu cục'}
                  </span>
                </div>
                <div className="flex justify-between pt-0.5">
                  <span className="text-gray-500 font-medium">Tổng số đơn/điểm dừng:</span>
                  <span className="font-bold text-gray-900">{qrModalRoute.totalStops} đơn</span>
                </div>
              </div>
            </div>

            <div className="px-5 py-3 border-t border-gray-100 bg-gray-50 flex justify-end">
              <button
                onClick={() => setQrModalRoute(null)}
                className="px-4 py-2 bg-[#161D25] hover:bg-black text-white text-xs font-bold rounded transition-colors cursor-pointer"
              >
                Đóng
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default LiveTrackingTab;
