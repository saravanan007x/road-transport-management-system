import { create } from 'zustand';
import { LanguageCode } from '../i18n/translations';
import { clearAuthToken } from '../services/secureStorage';
import { wipeAllOfflineDriverData } from '../offline/database';
import { retainUnsyncedAfterExpiry } from '../services/driverSession';
import { stopAuthorizedTripTracking } from '../services/locationService';
import { queryClient } from '../services/queryClient';
import { TrackingStatus } from '../services/trackingState';

export interface DriverSessionProfile {
  user: { id: string; name: string; email: string; phone?: string | null; preferredLanguage: LanguageCode };
  driver: { id: string; code: string; name: string; phone: string; status: string };
  company: { id: string; name: string; phone?: string | null } | null;
}

interface DriverStoreState {
  ready: boolean;
  authenticated: boolean;
  sessionNotice: string | null;
  language: LanguageCode;
  profile: DriverSessionProfile | null;
  tracking: TrackingStatus | null;
  pendingSyncCount: number;
  lastSyncAt: string | null;
  setReady: (ready: boolean) => void;
  setAuthenticated: (profile: DriverSessionProfile) => void;
  setLanguage: (lang: LanguageCode) => void;
  setTracking: (tracking: TrackingStatus | null) => void;
  setSyncStatus: (pendingCount: number, lastSyncAt?: string | null) => void;
  clearSession: (notice?: string | null, options?: { keepUnsynced?: boolean }) => Promise<void>;
}

export const useDriverStore = create<DriverStoreState>(set => ({
  ready: false,
  authenticated: false,
  sessionNotice: null,
  language: 'en',
  profile: null,
  tracking: null,
  pendingSyncCount: 0,
  lastSyncAt: null,
  setReady: ready => set({ ready }),
  setAuthenticated: profile => set({
    authenticated: true,
    profile,
    language: profile.user.preferredLanguage === 'ta' ? 'ta' : 'en',
    sessionNotice: null
  }),
  setLanguage: language => set({ language }),
  setTracking: tracking => set({ tracking }),
  setSyncStatus: (pendingSyncCount, lastSyncAt) => set(state => ({
    pendingSyncCount,
    lastSyncAt: lastSyncAt !== undefined ? lastSyncAt : state.lastSyncAt
  })),
  clearSession: async (notice = null, options = {}) => {
    await stopAuthorizedTripTracking('SESSION_ENDED').catch(() => {});
    await clearAuthToken().catch(() => {});
    // The next driver on this phone must not see anything from this one
    queryClient.clear();
    await (options.keepUnsynced ? retainUnsyncedAfterExpiry() : wipeAllOfflineDriverData()).catch(() => {});
    set({
      authenticated: false,
      profile: null,
      tracking: null,
      pendingSyncCount: 0,
      lastSyncAt: null,
      sessionNotice: notice
    });
  }
}));
