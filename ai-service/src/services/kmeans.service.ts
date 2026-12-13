export interface Location {
  lat: number;
  lng: number;
}

export interface OrderItem {
  id: string;
  orderCode: string;
  status: string;
  pickupLatitude: number | null;
  pickupLongitude: number | null;
  deliveryLatitude: number | null;
  deliveryLongitude: number | null;
  estimatedDeliveryDate?: string | Date | null;
  scheduledPickupAt?: string | Date | null;
  packageWeightKg?: number;
  package?: {
    weight?: number | string;
    weightKg?: number;
    volume?: number | string;
    volumeM3?: number;
    length?: number | string;
    lengthCm?: number;
    width?: number | string;
    widthCm?: number;
    height?: number | string;
    heightCm?: number;
  };
  packages?: Array<{
    weight?: number | string;
    weightKg?: number;
    volume?: number | string;
    volumeM3?: number;
    length?: number | string;
    lengthCm?: number;
    width?: number | string;
    widthCm?: number;
    height?: number | string;
    heightCm?: number;
  }>;
}

export interface Cluster {
  id: number;
  centroid: { lat: number; lng: number };
  orders: OrderItem[];
}

export interface KMeansOptions {
  maxOrdersPerCluster?: number;
  maxPickupPacksPerCluster?: number;
  maxWeightKg?: number;
  maxVolumeM3?: number;
  restarts?: number;
}

export class KMeansService {
  private isPickupOrder(order: OrderItem): boolean {
    return (
      order.status !== 'AT_HUB' &&
      order.status !== 'OUT_FOR_DELIVERY' &&
      order.status !== 'DELIVERED'
    );
  }

  private getOrderCoords(order: OrderItem): { lat: number | null; lng: number | null } {
    const isPickup = this.isPickupOrder(order);
    const lat = isPickup ? order.pickupLatitude : order.deliveryLatitude;
    const lng = isPickup ? order.pickupLongitude : order.deliveryLongitude;
    return { lat, lng };
  }

  private getOrderDemand(order: OrderItem): { w: number; v: number } {
    const pkg = order.package;
    const pkgs = order.packages;
    let w = 0;
    let v = 0;

    if (pkg) {
      w = Number(pkg.weightKg || pkg.weight) || 0;
      const width = Number(pkg.widthCm || pkg.width || 20) / 100;
      const height = Number(pkg.heightCm || pkg.height || 20) / 100;
      const length = Number(pkg.lengthCm || pkg.length || 20) / 100;
      v = Number(pkg.volumeM3 || pkg.volume) || width * height * length;
    } else if (pkgs && pkgs.length > 0) {
      for (const p of pkgs) {
        w += Number(p.weightKg || p.weight) || 0;
        v += Number(p.volumeM3 || p.volume) || 0.004;
      }
    } else if (order.packageWeightKg) {
      w = Number(order.packageWeightKg) || 0;
    }

    return {
      w: w > 0 ? w : 1.0,
      v: v > 0 ? v : 0.008,
    };
  }

  private countEffectiveStops(clusterOrders: OrderItem[]): {
    effectiveStops: number;
    pickupPacks: number;
  } {
    const pickupLocs = new Set<string>();
    let deliveryStops = 0;
    let pickupPacks = 0;

    for (const o of clusterOrders) {
      if (this.isPickupOrder(o)) {
        pickupPacks++;
        const coords = this.getOrderCoords(o);
        if (coords.lat != null && coords.lng != null) {
          pickupLocs.add(`${coords.lat.toFixed(4)},${coords.lng.toFixed(4)}`);
        } else {
          pickupLocs.add(`unknown_${o.id}`);
        }
      } else {
        deliveryStops++;
      }
    }

    return {
      effectiveStops: pickupLocs.size + deliveryStops,
      pickupPacks,
    };
  }
  /**
   * Calculates the Haversine distance between two coordinates in kilometers.
   */
  public haversineDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const R = 6371; // Earth radius in km
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos((lat1 * Math.PI) / 180) *
        Math.cos((lat2 * Math.PI) / 180) *
        Math.sin(dLon / 2) *
        Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  }

  /**
   * Group orders into K clusters using K-Means algorithm.
   * Multi-start (restarts=5) để loại bỏ phương sai khởi tạo ngẫu nhiên,
   * gỡ bỏ cưỡng ép số đơn phẳng (Math.ceil(N/K)) và áp dụng trần tải đa chiều thực tế (25 đơn, 50kg, 0.20m3).
   */
  public clusterOrders(orders: OrderItem[], k: number, options?: KMeansOptions): Cluster[] {
    if (orders.length === 0) return [];
    if (k <= 0) return [];

    // Filter orders that have valid coordinates
    const validOrders = orders.filter((order) => {
      const coords = this.getOrderCoords(order);
      return coords.lat !== null && coords.lng !== null && coords.lat !== undefined && coords.lng !== undefined;
    });

    if (validOrders.length === 0) return [];

    // Count unique physical location coordinates
    const uniqueLocKeys = new Set<string>();
    for (const o of validOrders) {
      const coords = this.getOrderCoords(o);
      if (coords.lat != null && coords.lng != null) {
        uniqueLocKeys.add(`${coords.lat.toFixed(4)},${coords.lng.toFixed(4)}`);
      }
    }

    // 1. Calculate physical capacity demands
    let totalWeightKg = 0;
    let totalVolumeM3 = 0;

    for (const o of validOrders) {
      const demand = this.getOrderDemand(o);
      totalWeightKg += demand.w;
      totalVolumeM3 += demand.v;
    }

    // Standard Motorcycle Capacity Limits:
    const MAX_ORDERS_PER_DRIVER = options?.maxOrdersPerCluster ?? 25;
    const MAX_PICKUP_PACKS_PER_DRIVER = options?.maxPickupPacksPerCluster ?? 50;
    const MAX_WEIGHT_PER_DRIVER = options?.maxWeightKg ?? 50.0;
    const MAX_VOLUME_PER_DRIVER = options?.maxVolumeM3 ?? 0.20;

    const { effectiveStops, pickupPacks } = this.countEffectiveStops(validOrders);
    const weightK = Math.ceil(totalWeightKg / MAX_WEIGHT_PER_DRIVER);
    const volumeK = Math.ceil(totalVolumeM3 / MAX_VOLUME_PER_DRIVER);
    const stopK = Math.ceil(effectiveStops / MAX_ORDERS_PER_DRIVER);
    const pickupPackK = Math.ceil(pickupPacks / MAX_PICKUP_PACKS_PER_DRIVER);

    const capacityK = Math.max(1, weightK, volumeK, stopK, pickupPackK);

    // 2. Spatial spread
    let maxDistanceKm = 0;
    for (let i = 0; i < validOrders.length; i++) {
      const c1 = this.getOrderCoords(validOrders[i]);
      for (let j = i + 1; j < validOrders.length; j++) {
        const c2 = this.getOrderCoords(validOrders[j]);
        if (c1.lat != null && c1.lng != null && c2.lat != null && c2.lng != null) {
          const d = this.haversineDistance(c1.lat, c1.lng, c2.lat, c2.lng);
          if (d > maxDistanceKm) maxDistanceKm = d;
        }
      }
    }

    let spatialK = 1;
    if (maxDistanceKm > 3.0) {
      spatialK = Math.min(k, uniqueLocKeys.size);
    } else if (maxDistanceKm > 1.0) {
      spatialK = Math.min(
        k,
        uniqueLocKeys.size,
        Math.ceil(maxDistanceKm / 2.0),
        Math.max(1, Math.floor(validOrders.length / 3))
      );
    }

    const idealK = Math.max(capacityK, spatialK);
    const targetK = Math.max(1, Math.min(k, idealK));

    // Special case: All orders at a single shop/location needing >= 2 vehicles -> balanced LPT split
    if (uniqueLocKeys.size === 1 && targetK >= 2) {
      const singleCoord = this.getOrderCoords(validOrders[0]);
      const baseCentroid = { lat: singleCoord.lat!, lng: singleCoord.lng! };
      const balanced: Cluster[] = Array.from({ length: targetK }, (_, idx) => ({
        id: idx + 1,
        centroid: { ...baseCentroid },
        orders: [],
      }));
      const clusterLoads = Array.from({ length: targetK }, () => ({ w: 0, v: 0, count: 0 }));

      const sortedByDemand = [...validOrders].sort((a, b) => {
        const da = this.getOrderDemand(a);
        const db = this.getOrderDemand(b);
        return db.w - da.w || db.v - da.v;
      });

      for (const ord of sortedByDemand) {
        const d = this.getOrderDemand(ord);
        let bestIdx = 0;
        let lowestScore = Infinity;
        for (let idx = 0; idx < targetK; idx++) {
          const load = clusterLoads[idx];
          const score =
            load.w / MAX_WEIGHT_PER_DRIVER +
            load.v / MAX_VOLUME_PER_DRIVER +
            load.count / MAX_PICKUP_PACKS_PER_DRIVER;
          if (score < lowestScore) {
            lowestScore = score;
            bestIdx = idx;
          }
        }
        balanced[bestIdx].orders.push(ord);
        clusterLoads[bestIdx].w += d.w;
        clusterLoads[bestIdx].v += d.v;
        clusterLoads[bestIdx].count += 1;
      }

      return balanced.filter((c) => c.orders.length > 0);
    }

    // Multi-start K-Means: Chạy nhiều lần ngẫu nhiên và chọn nghiệm có Inertia nhỏ nhất
    const parsedRestarts = Math.floor(Number(process.env.KMEANS_RESTARTS));
    const restarts = options?.restarts ?? (Number.isFinite(parsedRestarts) && parsedRestarts >= 1 ? parsedRestarts : 5);

    let bestInertia = Infinity;
    let bestCentroids: { lat: number; lng: number }[] = [];
    let bestAssignments: number[] = [];

    for (let r = 0; r < restarts; r++) {
      // Khởi tạo tâm
      const centroids: { lat: number; lng: number }[] = [];
      const usedIndices = new Set<number>();

      while (centroids.length < targetK) {
        const randIdx = Math.floor(Math.random() * validOrders.length);
        if (!usedIndices.has(randIdx)) {
          usedIndices.add(randIdx);
          const c = this.getOrderCoords(validOrders[randIdx]);
          centroids.push({ lat: c.lat!, lng: c.lng! });
        }
      }

      let iterations = 0;
      const maxIterations = 60;
      let assignments = new Array(validOrders.length).fill(-1);
      let changed = true;

      while (changed && iterations < maxIterations) {
        changed = false;
        iterations++;

        for (let i = 0; i < validOrders.length; i++) {
          const coords = this.getOrderCoords(validOrders[i]);
          let minDist = Infinity;
          let closest = 0;

          for (let j = 0; j < targetK; j++) {
            const dist = this.haversineDistance(coords.lat!, coords.lng!, centroids[j].lat, centroids[j].lng);
            if (dist < minDist) {
              minDist = dist;
              closest = j;
            }
          }

          if (assignments[i] !== closest) {
            assignments[i] = closest;
            changed = true;
          }
        }

        const newCentroids = Array.from({ length: targetK }, () => ({ latSum: 0, lngSum: 0, count: 0 }));
        for (let i = 0; i < validOrders.length; i++) {
          const clusterId = assignments[i];
          const coords = this.getOrderCoords(validOrders[i]);
          newCentroids[clusterId].latSum += coords.lat!;
          newCentroids[clusterId].lngSum += coords.lng!;
          newCentroids[clusterId].count++;
        }

        for (let j = 0; j < targetK; j++) {
          if (newCentroids[j].count > 0) {
            centroids[j] = {
              lat: newCentroids[j].latSum / newCentroids[j].count,
              lng: newCentroids[j].lngSum / newCentroids[j].count,
            };
          }
        }
      }

      let currentInertia = 0;
      for (let i = 0; i < validOrders.length; i++) {
        const cId = assignments[i];
        const coords = this.getOrderCoords(validOrders[i]);
        const d = this.haversineDistance(coords.lat!, coords.lng!, centroids[cId].lat, centroids[cId].lng);
        currentInertia += d * d;
      }

      if (currentInertia < bestInertia) {
        bestInertia = currentInertia;
        bestCentroids = centroids.map((c) => ({ ...c }));
        bestAssignments = [...assignments];
      }
    }

    const clusters: Cluster[] = Array.from({ length: targetK }, (_, idx) => ({
      id: idx + 1,
      centroid: bestCentroids[idx],
      orders: [],
    }));

    for (let i = 0; i < validOrders.length; i++) {
      const cId = bestAssignments[i];
      if (cId !== -1 && cId < targetK) {
        clusters[cId].orders.push(validOrders[i]);
      }
    }

    // Đảm bảo không cụm nào bị rỗng
    for (let c = 0; c < targetK; c++) {
      if (clusters[c].orders.length === 0) {
        let largest = clusters[0];
        for (const cl of clusters) {
          if (cl.orders.length > largest.orders.length) {
            largest = cl;
          }
        }
        if (largest && largest.orders.length > 1) {
          const movedOrder = largest.orders.pop()!;
          clusters[c].orders.push(movedOrder);
        }
      }
    }

    for (let iter = 0; iter < 10; iter++) {
      let overCapacityFound = false;

      for (let c = 0; c < targetK; c++) {
        const clusterOrders = clusters[c].orders;
        let cWeight = clusterOrders.reduce((sum, o) => sum + this.getOrderDemand(o).w, 0);
        let cVolume = clusterOrders.reduce((sum, o) => sum + this.getOrderDemand(o).v, 0);

        const isClusterOverCapacity = () => {
          const counts = this.countEffectiveStops(clusterOrders);
          return (
            counts.effectiveStops > MAX_ORDERS_PER_DRIVER ||
            counts.pickupPacks > MAX_PICKUP_PACKS_PER_DRIVER ||
            cWeight > MAX_WEIGHT_PER_DRIVER ||
            cVolume > MAX_VOLUME_PER_DRIVER
          );
        };

        while (isClusterOverCapacity()) {
          overCapacityFound = true;

          let maxDist = -1;
          let furthestIdx = -1;
          for (let i = 0; i < clusterOrders.length; i++) {
            const coords = this.getOrderCoords(clusterOrders[i]);
            const dist = this.haversineDistance(coords.lat!, coords.lng!, clusters[c].centroid.lat, clusters[c].centroid.lng);
            if (dist > maxDist) {
              maxDist = dist;
              furthestIdx = i;
            }
          }

          if (furthestIdx === -1) break;

          const ordToMove = clusterOrders[furthestIdx];
          const ordDemand = this.getOrderDemand(ordToMove);
          const coords = this.getOrderCoords(ordToMove);

          let bestOther = -1;
          let minOtherDist = Infinity;

          for (let other = 0; other < targetK; other++) {
            if (other === c) continue;
            const otherOrders = clusters[other].orders;
            const otherWeight = otherOrders.reduce((sum, o) => sum + this.getOrderDemand(o).w, 0);
            const otherVolume = otherOrders.reduce((sum, o) => sum + this.getOrderDemand(o).v, 0);
            const otherCounts = this.countEffectiveStops([...otherOrders, ordToMove]);

            if (
              otherCounts.effectiveStops <= MAX_ORDERS_PER_DRIVER &&
              otherCounts.pickupPacks <= MAX_PICKUP_PACKS_PER_DRIVER &&
              otherWeight + ordDemand.w <= MAX_WEIGHT_PER_DRIVER &&
              otherVolume + ordDemand.v <= MAX_VOLUME_PER_DRIVER
            ) {
              const dist = this.haversineDistance(coords.lat!, coords.lng!, clusters[other].centroid.lat, clusters[other].centroid.lng);
              if (dist < minOtherDist) {
                minOtherDist = dist;
                bestOther = other;
              }
            }
          }

          if (bestOther !== -1) {
            const [moved] = clusterOrders.splice(furthestIdx, 1);
            clusters[bestOther].orders.push(moved);
            cWeight -= ordDemand.w;
            cVolume -= ordDemand.v;
          } else {
            break;
          }
        }
      }

      if (!overCapacityFound) break;
    }

    for (const cluster of clusters) {
      if (cluster.orders.length === 0) continue;
      let latSum = 0;
      let lngSum = 0;
      let count = 0;
      for (const o of cluster.orders) {
        const c = this.getOrderCoords(o);
        if (c.lat != null && c.lng != null) {
          latSum += c.lat;
          lngSum += c.lng;
          count++;
        }
      }
      if (count > 0) {
        cluster.centroid = { lat: latSum / count, lng: lngSum / count };
      }
    }

    return clusters;
  }
}
