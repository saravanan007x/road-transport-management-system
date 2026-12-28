import { useQuery } from '@tanstack/react-query';
import { getCachedResponse, saveCachedResponse } from '../offline/database';
import { ApiError, driverApi } from './apiClient';

/** Loads from the server, or the copy saved on this phone when the server cannot be reached. */
export async function loadWithSavedCopy<T>(path: string): Promise<{ data: T; savedAt: number | null }> {
  try {
    const data = await driverApi<T>(path);
    await saveCachedResponse(path, data).catch(() => {});
    return { data, savedAt: null };
  } catch (err) {
    if (!(err instanceof ApiError) || !err.retryable || err.status === 401) throw err;
    const saved = await getCachedResponse<T>(path).catch(() => null);
    if (!saved) throw err;
    return saved;
  }
}

const RECHECK_MS = 20_000;

/** `savedAt` is set when the data is a saved copy, so the screen can say how old it is. */
export function useDriverQuery<T = any>(path: string, enabled = true) {
  const { data, error, isPending, isRefetching, refetch } = useQuery({
    queryKey: ['driver', path], queryFn: () => loadWithSavedCopy<T>(path), enabled,
    refetchInterval: query => query.state.data?.savedAt ? RECHECK_MS : false // until the connection is back
  });
  return { data: data?.data, savedAt: data?.savedAt ?? null, error, isPending, isRefetching, refetch };
}
