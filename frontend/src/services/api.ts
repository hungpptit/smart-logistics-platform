import { CONFIG } from '../config';

export interface ApiResponse<T = any> {
  success: boolean;
  message?: string;
  data: T;
  pagination?: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
  errorCode?: string;
  errors?: any[];
}

export class ApiError extends Error {
  public status: number;
  public errorCode?: string;
  public errors?: any[];
  public rawData?: any;

  constructor(status: number, message: string, errorCode?: string, errors?: any[], rawData?: any) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.errorCode = errorCode;
    this.errors = errors;
    this.rawData = rawData;
  }
}

let isRefreshing = false;
let refreshPromise: Promise<string | null> | null = null;

async function silentRefresh(): Promise<string | null> {
  if (isRefreshing && refreshPromise) {
    return refreshPromise;
  }

  isRefreshing = true;
  refreshPromise = (async () => {
    try {
      const response = await fetch(`${CONFIG.API_BASE_URL}/auth/refresh`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        credentials: 'include',
      });

      const resData = await response.json();
      if (response.ok && resData.success && resData.data?.accessToken) {
        const newToken = resData.data.accessToken as string;
        localStorage.setItem('token', newToken);
        window.dispatchEvent(new CustomEvent('auth:token_refreshed', { detail: { token: newToken } }));
        return newToken;
      }
      return null;
    } catch {
      return null;
    } finally {
      isRefreshing = false;
      refreshPromise = null;
    }
  })();

  return refreshPromise;
}

export async function request<T = any>(
  endpoint: string,
  options: RequestInit = {}
): Promise<ApiResponse<T>> {
  const token = localStorage.getItem('token');
  const headers = new Headers(options.headers || {});

  if (!headers.has('Content-Type') && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }

  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const url = `${CONFIG.API_BASE_URL}${cleanEndpoint}`;

  const fetchOptions: RequestInit = {
    credentials: 'include',
    ...options,
    headers,
  };

  try {
    let res = await fetch(url, fetchOptions);

    // 401 Interceptor: tự động refresh token qua HttpOnly cookie nếu token hết hạn
    if (res.status === 401 && !cleanEndpoint.startsWith('/auth/refresh') && !cleanEndpoint.startsWith('/auth/login')) {
      const newToken = await silentRefresh();
      if (newToken) {
        headers.set('Authorization', `Bearer ${newToken}`);
        res = await fetch(url, { ...fetchOptions, headers });
      }
    }

    let resData: any = null;
    try {
      resData = await res.json();
    } catch {
      resData = null;
    }

    if (!res.ok) {
      let validationMsg = '';
      if (Array.isArray(resData?.errors) && resData.errors.length > 0) {
        const firstErr = resData.errors[0];
        if (typeof firstErr === 'string') {
          validationMsg = firstErr;
        } else if (Array.isArray(firstErr?.constraints) && firstErr.constraints.length > 0) {
          validationMsg = firstErr.constraints[0];
        } else if (firstErr?.message) {
          validationMsg = firstErr.message;
        }
      }

      const message =
        validationMsg ||
        resData?.message ||
        `Yêu cầu thất bại (${res.status})`;

      throw new ApiError(res.status, message, resData?.errorCode, resData?.errors, resData);
    }

    return resData as ApiResponse<T>;
  } catch (err: any) {
    if (err instanceof ApiError) {
      throw err;
    }
    throw new ApiError(0, err?.message || 'Không thể kết nối đến máy chủ. Vui lòng kiểm tra mạng!');
  }
}

export const api = {
  get: <T = any>(url: string, params?: Record<string, any>, options?: RequestInit) => {
    let finalUrl = url;
    if (params) {
      const searchParams = new URLSearchParams();
      Object.entries(params).forEach(([k, v]) => {
        if (v !== undefined && v !== null && v !== '') {
          searchParams.append(k, String(v));
        }
      });
      const qs = searchParams.toString();
      if (qs) {
        finalUrl += (url.includes('?') ? '&' : '?') + qs;
      }
    }
    return request<T>(finalUrl, { ...options, method: 'GET' });
  },

  post: <T = any>(url: string, body?: any, options?: RequestInit) => {
    return request<T>(url, {
      ...options,
      method: 'POST',
      body: body instanceof FormData ? body : JSON.stringify(body),
    });
  },

  patch: <T = any>(url: string, body?: any, options?: RequestInit) => {
    return request<T>(url, {
      ...options,
      method: 'PATCH',
      body: body instanceof FormData ? body : JSON.stringify(body),
    });
  },

  delete: <T = any>(url: string, options?: RequestInit) => {
    return request<T>(url, { ...options, method: 'DELETE' });
  },
};
