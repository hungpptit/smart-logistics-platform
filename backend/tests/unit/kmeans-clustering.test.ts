import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { OrderStatus } from '@prisma/client';
import { KMeansService } from '../../src/services/routing/kmeans.service';

const kmeans = new KMeansService();

function makeOrder(params: {
  id: string;
  lat: number;
  lng: number;
  status?: OrderStatus;
  weightKg?: number;
  volumeM3?: number;
  usePackagesArray?: boolean;
}) {
  const isPickup =
    (params.status ?? OrderStatus.CREATED) !== OrderStatus.AT_HUB &&
    params.status !== OrderStatus.OUT_FOR_DELIVERY &&
    params.status !== OrderStatus.DELIVERED;

  const pkgData = {
    weight: params.weightKg ?? 1.0,
    weightKg: params.weightKg ?? 1.0,
    volume: params.volumeM3 ?? 0.008,
    volumeM3: params.volumeM3 ?? 0.008,
    lengthCm: 20,
    widthCm: 20,
    heightCm: 20,
  };

  return {
    id: params.id,
    orderCode: `ORD-${params.id}`,
    status: params.status ?? OrderStatus.CREATED,
    pickupLatitude: isPickup ? params.lat : 10.8,
    pickupLongitude: isPickup ? params.lng : 106.7,
    deliveryLatitude: isPickup ? 10.8 : params.lat,
    deliveryLongitude: isPickup ? 106.7 : params.lng,
    ...(params.usePackagesArray ? { packages: [pkgData] } : { package: pkgData }),
  } as any;
}

describe('KMeansService — Clustering & Load Balancing', () => {
  it('Bad Case 1: 10 light orders along a 1.5 km street with 10 drivers stays 1 cluster (not split to 10 drivers)', () => {
    // 10 points spaced ~165m apart along a 1.5km straight street (10.8400 -> 10.8535)
    const orders = Array.from({ length: 10 }, (_, i) =>
      makeOrder({
        id: `STR-${i}`,
        lat: 10.84 + i * 0.0015,
        lng: 106.78,
        status: OrderStatus.AT_HUB,
        weightKg: 1.5,
      })
    );

    const clusters = kmeans.clusterOrders(orders, 10);
    assert.equal(clusters.length, 1, '10 light orders on a 1.5km street must stay in 1 cluster');
    assert.equal(clusters[0].orders.length, 10);
  });

  it('Bad Case 2: 4 orders in 4 far corners (~8 km apart) with 4 drivers still splits into 4 clusters', () => {
    const corners = [
      { lat: 10.72, lng: 106.62 },
      { lat: 10.72, lng: 106.72 },
      { lat: 10.80, lng: 106.62 },
      { lat: 10.80, lng: 106.72 },
    ];
    const orders = corners.map((c, i) =>
      makeOrder({ id: `CORNER-${i}`, lat: c.lat, lng: c.lng, status: OrderStatus.AT_HUB })
    );

    const clusters = kmeans.clusterOrders(orders, 4);
    assert.equal(clusters.length, 4, 'Far-apart orders must still be distributed across 4 drivers');
  });

  it('Bad Case 3: 1 shop with 30 light PICKUP orders (15 kg total) stays 1 cluster (1 driver picks up all)', () => {
    const orders = Array.from({ length: 30 }, (_, i) =>
      makeOrder({
        id: `SHOP-L-${i}`,
        lat: 10.845,
        lng: 106.785,
        status: OrderStatus.CREATED,
        weightKg: 0.5,
        volumeM3: 0.003,
      })
    );

    const clusters = kmeans.clusterOrders(orders, 5);
    assert.equal(clusters.length, 1, '30 light orders at 1 shop (1 stop, 15kg) should take 1 driver');
    assert.equal(clusters[0].orders.length, 30);
  });

  it('Bad Case 4: 1 shop with 30 heavy PICKUP orders (80 kg total via packages[]) splits evenly (~40 kg each)', () => {
    // 20 orders of 3kg + 10 orders of 2kg = 80kg > 50kg limit -> must split to 2 clusters evenly
    const orders = Array.from({ length: 30 }, (_, i) =>
      makeOrder({
        id: `SHOP-H-${i}`,
        lat: 10.845,
        lng: 106.785,
        status: OrderStatus.CREATED,
        weightKg: i < 20 ? 3.0 : 2.0,
        volumeM3: 0.004,
        usePackagesArray: true,
      })
    );

    const clusters = kmeans.clusterOrders(orders, 5);
    assert.equal(clusters.length, 2, '80kg at 1 shop exceeds 50kg limit -> 2 balanced clusters');

    const weights = clusters.map((c) =>
      c.orders.reduce((s, o: any) => s + Number(o.packages[0].weight), 0)
    );
    assert.ok(weights[0] <= 50 && weights[1] <= 50, `Each driver must be <= 50kg, got ${weights}`);
    assert.ok(
      Math.abs(weights[0] - weights[1]) <= 4,
      `Balanced LPT split expected (~40kg each), got ${weights}`
    );
  });

  it('Bad Case 5: 30 DELIVERY orders spread across an area splits cleanly within 25-order cap and recomputes centroids', () => {
    const orders = Array.from({ length: 30 }, (_, i) =>
      makeOrder({
        id: `DEL-${i}`,
        lat: 10.75 + (i % 6) * 0.012,
        lng: 106.65 + Math.floor(i / 6) * 0.012,
        status: OrderStatus.AT_HUB,
        weightKg: 1.0,
        volumeM3: 0.004,
      })
    );

    const clusters = kmeans.clusterOrders(orders, 2);
    assert.equal(clusters.length, 2);
    for (const cl of clusters) {
      assert.ok(cl.orders.length <= 25, `Cluster exceeded 25 delivery stops: ${cl.orders.length}`);
      const avgLat = cl.orders.reduce((s, o: any) => s + o.deliveryLatitude, 0) / cl.orders.length;
      const avgLng = cl.orders.reduce((s, o: any) => s + o.deliveryLongitude, 0) / cl.orders.length;
      assert.ok(Math.abs(cl.centroid.lat - avgLat) < 1e-6);
      assert.ok(Math.abs(cl.centroid.lng - avgLng) < 1e-6);
    }
  });
});
