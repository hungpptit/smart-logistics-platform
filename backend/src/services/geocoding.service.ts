import { fetchGoongJson } from '../utils/goong-key-pool.util';

export class GeocodingService {
  /**
   * Chuyển đổi địa chỉ văn bản thành tọa độ GPS [latitude, longitude]
   */
  public async geocode(address: string): Promise<{ latitude: number; longitude: number; formattedAddress: string }> {
    const goongRes = await fetchGoongJson(
      (apiKey) => `https://rsapi.goong.io/Geocode?address=${encodeURIComponent(address)}&api_key=${apiKey}`,
      { timeoutMs: 4000 }
    );
    if (goongRes.ok && goongRes.data?.results?.length > 0) {
      const location = goongRes.data.results[0].geometry.location;
      return {
        latitude: location.lat,
        longitude: location.lng,
        formattedAddress: goongRes.data.results[0].formatted_address || address,
      };
    }

    try {
      // Gọi thử API Nominatim (OpenStreetMap) - miễn phí và không cần API key
      const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(address)}&format=json&limit=1`;

      const response = await fetch(url, {
        headers: {
          'User-Agent': 'SmartLogisticsPlatform/1.0'
        }
      });

      if (response.ok) {
        const data = (await response.json()) as any;
        if (data && Array.isArray(data) && data.length > 0) {
          const result = data[0];
          return {
            latitude: parseFloat(result.lat),
            longitude: parseFloat(result.lon),
            formattedAddress: result.display_name
          };
        }
      }
    } catch (error: any) {
      console.warn('⚠️ Geocoding API lỗi hoặc timeout, sử dụng tọa độ giả lập:', error.message);
    }

    // Cơ chế Fallback: Sinh tọa độ ngẫu nhiên gần Hà Nội hoặc TP.HCM dựa trên từ khóa trong địa chỉ
    const addrLower = address.toLowerCase();
    const isHCMC = addrLower.includes('hồ chí minh') || addrLower.includes('hcm') || addrLower.includes('sài gòn') || addrLower.includes('hơi') || addrLower.includes('bình dương');

    // Tọa độ gốc
    const baseLat = isHCMC ? 10.8231 : 21.0285;
    const baseLng = isHCMC ? 106.6297 : 105.8542;

    // Offset nhỏ tránh trùng lặp tọa độ tuyệt đối
    const randomOffsetLat = (Math.random() - 0.5) * 0.05;
    const randomOffsetLng = (Math.random() - 0.5) * 0.05;

    return {
      latitude: parseFloat((baseLat + randomOffsetLat).toFixed(6)),
      longitude: parseFloat((baseLng + randomOffsetLng).toFixed(6)),
      formattedAddress: address
    };
  }

  /**
   * Tính khoảng cách địa lý giữa 2 tọa độ GPS (Haversine Formula) theo đơn vị Km
   */
  public calculateDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const R = 6371; // Bán kính Trái Đất (km)
    const dLat = this.deg2rad(lat2 - lat1);
    const dLon = this.deg2rad(lon2 - lon1);

    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(this.deg2rad(lat1)) * Math.cos(this.deg2rad(lat2)) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);

    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    const d = R * c; // Khoảng cách (km)
    return parseFloat(d.toFixed(2));
  }

  public async autocomplete(input: string): Promise<any[]> {
    const goongRes = await fetchGoongJson(
      (apiKey) => `https://rsapi.goong.io/Place/Autocomplete?api_key=${apiKey}&input=${encodeURIComponent(input)}`,
      { timeoutMs: 4000 }
    );
    if (goongRes.ok && Array.isArray(goongRes.data?.predictions) && goongRes.data.predictions.length > 0) {
      return goongRes.data.predictions;
    }

    // Fallback miễn phí qua OpenStreetMap Nominatim khi Goong hết quota (429) hoặc lỗi
    try {
      const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(input)}&format=json&limit=5&countrycodes=vn&addressdetails=1`;
      const response = await fetch(url, {
        headers: { 'User-Agent': 'SmartLogisticsPlatform/1.0' },
        signal: AbortSignal.timeout(4000),
      });
      if (response.ok) {
        const rows = (await response.json()) as any[];
        return (rows || []).map((row) => {
          const parts = String(row.display_name || '').split(',').map((s) => s.trim()).filter(Boolean);
          const mainText = parts[0] || input;
          const secondaryText = parts.slice(1).join(', ');
          return {
            description: row.display_name,
            structured_formatting: {
              main_text: mainText,
              secondary_text: secondaryText,
            },
            geometry: {
              location: {
                lat: parseFloat(row.lat),
                lng: parseFloat(row.lon),
              },
            },
          };
        });
      }
    } catch (error: any) {
      console.warn('⚠️ Nominatim Autocomplete fallback lỗi:', error.message);
    }
    return [];
  }

  public async getPlaceDetail(placeId: string): Promise<any> {
    const goongRes = await fetchGoongJson(
      (apiKey) => `https://rsapi.goong.io/Place/Detail?place_id=${placeId}&api_key=${apiKey}`,
      { timeoutMs: 4000 }
    );
    if (goongRes.ok) {
      return goongRes.data?.result || null;
    }
    return null;
  }

  private deg2rad(deg: number): number {
    return deg * (Math.PI / 180);
  }
}
