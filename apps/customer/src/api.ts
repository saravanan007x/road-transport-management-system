const BASE = (import.meta as any).env?.VITE_API_BASE_URL || '/api';

export async function customerApi<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (!(init.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    credentials: 'include',
    headers: { ...headers, ...(init.headers as Record<string, string> || {}) }
  });
  if (res.status === 401 && !path.startsWith('/customer-portal/auth/') && !path.startsWith('/public/')) {
    window.dispatchEvent(new CustomEvent('webd3:customer-session-expired'));
  }
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try {
      const body = await res.json();
      msg = typeof body?.message === 'string' ? body.message : Array.isArray(body?.message) ? body.message.join(', ') : JSON.stringify(body?.message || body);
    } catch {
      // keep default message
    }
    throw new Error(msg);
  }
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) return res.json();
  return (await res.text()) as unknown as T;
}

export function portalDownloadUrl(path: string): string {
  return `${BASE}${path}`;
}

export async function clearPortalClientCaches(): Promise<void> {
  try {
    if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
      navigator.serviceWorker.controller.postMessage({ type: 'CLEAR_USER_CACHE' });
    }
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map(k => caches.delete(k)));
    }
  } catch {
    // non-fatal
  }
}
