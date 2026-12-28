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

  /** The server has not given a final answer, so the same request may be sent again later. */
  get retryable(): boolean {
    return this.isNetworkError || this.status >= 500 || [401, 408, 429].includes(this.status);
  }
}

const REQUEST_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 120_000;

/** React Native never gives up on a silent connection by itself, which would leave the driver waiting for ever. */
async function send(url: string, options: RequestInit, timeoutMs = REQUEST_TIMEOUT_MS): Promise<{ status: number; ok: boolean; body: any }> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: abort.signal });
    const text = await res.text();
    let body: any = null;
    try { body = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, ok: res.ok, body };
  } catch {
    throw new ApiError(0, 'Network unavailable. Action can be queued offline.', true);
  } finally {
    clearTimeout(timer);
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
        const res = await send(`${baseUrl}/driver/auth/refresh`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${currentToken}`, 'Content-Type': 'application/json' }
        });
        if (res.status === 401 || res.status === 403) return null;
        if (!res.ok) throw new ApiError(res.status, `Session refresh failed (${res.status})`);
        if (res.body?.accessToken && res.body?.expiresAt) {
          await saveAuthToken(res.body.accessToken, res.body.expiresAt);
          return res.body.accessToken as string;
        }
        throw new ApiError(0, 'Session refresh returned an unreadable response.', true);
      } finally {
        refreshInFlight = null;
      }
    })();
  }
  return refreshInFlight;
}

const RENEW_BEFORE_MS = 3 * 86400_000;

/** The server cannot renew a session that has already expired, so renew it a few days early while the app is in use. */
export async function renewSessionIfExpiring(now = Date.now()): Promise<void> {
  const { token, expiresAt } = await loadAuthToken();
  const left = Date.parse(expiresAt || '') - now;
  if (token && left > 0 && left < RENEW_BEFORE_MS) await tryRefreshToken(resolveMobileConfig().apiBaseUrl, token).catch(() => null);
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
    return send(`${apiBaseUrl}${path}`, { ...options, headers }, isForm ? UPLOAD_TIMEOUT_MS : REQUEST_TIMEOUT_MS);
  };

  let res = await doFetch(token);
  if (res.status === 401 && authRequired && token && !path.startsWith('/driver/auth/')) {
    // Another request may have renewed the session while this one was on its way
    const current = (await loadAuthToken()).token;
    if (current && current !== token) res = await doFetch(token = current);
  }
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

  const { body } = res;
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
  clientUploadId: string;
}) {
  const fd = new FormData();
  fd.append('kind', params.kind);
  fd.append('recordId', params.recordId);
  fd.append('type', params.type);
  fd.append('clientUploadId', params.clientUploadId);
  fd.append('file', { uri: params.uri, name: params.fileName, type: params.mimeType } as any);
  return driverApi<{ id: string; scanStatus: string; quarantined: boolean; quarantineReason: string | null }>('/driver/documents', { method: 'POST', body: fd });
}
