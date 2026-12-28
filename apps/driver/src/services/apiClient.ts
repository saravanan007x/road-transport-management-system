import { resolveMobileConfig } from './config';
import { clearAuthToken, loadAuthToken, saveAuthToken } from './secureStorage';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly isNetworkError = false
  ) {
    super(message);
  }
}

type SessionExpiredListener = () => void;
let onSessionExpired: SessionExpiredListener | null = null;
let refreshInFlight: Promise<string | null> | null = null;

export function registerSessionExpiredHandler(fn: SessionExpiredListener) {
  onSessionExpired = fn;
}

/** Returns null only when the server refuses the session; throws if the refresh could not be completed. */
async function tryRefreshToken(baseUrl: string, currentToken: string): Promise<string | null> {
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        const res = await fetch(`${baseUrl}/driver/auth/refresh`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${currentToken}`, 'Content-Type': 'application/json' }
        }).catch(() => {
          throw new ApiError(0, 'Network unavailable. Action can be queued offline.', true);
        });
        if (res.status === 401 || res.status === 403) return null;
        if (!res.ok) throw new ApiError(res.status, `Session refresh failed (${res.status})`);
        const data = await res.json().catch(() => null);
        if (data?.accessToken && data?.expiresAt) {
          await saveAuthToken(data.accessToken, data.expiresAt);
          return data.accessToken as string;
        }
        throw new ApiError(0, 'Session refresh returned an unreadable response.', true);
      } finally {
        refreshInFlight = null;
      }
    })();
  }
  return refreshInFlight;
}

export async function driverApi<T = any>(path: string, options: RequestInit = {}, authRequired = true): Promise<T> {
  const { apiBaseUrl } = resolveMobileConfig();
  let token: string | null = null;
  if (authRequired) {
    token = (await loadAuthToken()).token;
    if (!token) throw new ApiError(401, 'Please sign in again.');
  }

  const doFetch = async (bearer: string | null) => {
    const isForm = options.body instanceof FormData;
    const headers: Record<string, string> = {
      ...(isForm ? {} : { 'Content-Type': 'application/json' }),
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      ...((options.headers as Record<string, string>) || {})
    };
    try {
      return await fetch(`${apiBaseUrl}${path}`, { ...options, headers });
    } catch {
      throw new ApiError(0, 'Network unavailable. Action can be queued offline.', true);
    }
  };

  let res = await doFetch(token);
  if (res.status === 401 && authRequired && token && !path.startsWith('/driver/auth/')) {
    const rotated = await tryRefreshToken(apiBaseUrl, token);
    if (rotated) {
      res = await doFetch(rotated);
    } else {
      await clearAuthToken();
      onSessionExpired?.();
      throw new ApiError(401, 'Your session expired or was revoked. Please sign in again.');
    }
  }

  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = typeof body?.message === 'string'
      ? body.message
      : Array.isArray(body?.message)
        ? body.message.join(', ')
        : `Request failed (${res.status})`;
    throw new ApiError(res.status, msg);
  }
  return body as T;
}

export async function uploadDriverDocument(params: {
  kind: 'trip' | 'delivery' | 'expense' | 'incident' | 'driver';
  recordId: string;
  type: string;
  uri: string;
  fileName: string;
  mimeType: string;
}) {
  const fd = new FormData();
  fd.append('kind', params.kind);
  fd.append('recordId', params.recordId);
  fd.append('type', params.type);
  fd.append('file', { uri: params.uri, name: params.fileName, type: params.mimeType } as any);
  return driverApi('/driver/documents', { method: 'POST', body: fd });
}
