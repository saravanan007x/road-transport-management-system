export type LocationPermission = 'NONE' | 'FOREGROUND' | 'BACKGROUND';
export type TrackingState =
  | 'PERMISSION_REQUIRED'
  | 'STOPPED'
  | 'INTERRUPTED'
  | 'WAITING_FOR_LOCATION'
  | 'OFFLINE_BUFFERING'
  | 'ACTIVE_FOREGROUND'
  | 'ACTIVE_BACKGROUND';
export type StopReason = 'DRIVER' | 'TRIP_ENDED' | 'ASSIGNMENT_ENDED' | 'PERMISSION_WITHDRAWN' | 'SESSION_ENDED';
export type TrackingIssue = 'LOCATION_OFF' | 'SERVICE_STOPPED' | 'APPROXIMATE_ONLY' | 'NO_FIX_YET' | 'NO_RECENT_FIX';

/** Everything the state is derived from. Nothing here is a remembered "tracking is on" flag. */
export interface TrackingEvidence {
  tripId: string | null;
  permission: LocationPermission;
  preciseLocation: boolean;
  servicesEnabled: boolean;
  taskRunning: boolean;
  lastFixAt: number | null;
  pendingPoints: number;
  uploadFailed: boolean;
  stopReason: StopReason | null;
}

export interface TrackingStatus extends TrackingEvidence {
  state: TrackingState;
  issue: TrackingIssue | null;
}

export function deriveTrackingStatus(e: TrackingEvidence, now: number, intervalMs: number): TrackingStatus {
  const as = (state: TrackingState, issue: TrackingIssue | null = null): TrackingStatus => ({ ...e, state, issue });
  if (e.permission === 'NONE') return as('PERMISSION_REQUIRED');
  if (!e.tripId) return as('STOPPED');
  if (!e.servicesEnabled) return as('INTERRUPTED', 'LOCATION_OFF');
  if (!e.taskRunning) return as('INTERRUPTED', 'SERVICE_STOPPED');
  // Android sends nothing while the vehicle stands still, so silence is reported as waiting, never as active
  const fresh = e.lastFixAt !== null && now - e.lastFixAt <= Math.max(3 * intervalMs, 5 * 60 * 1000);
  if (!fresh) return as('WAITING_FOR_LOCATION', !e.preciseLocation ? 'APPROXIMATE_ONLY' : e.lastFixAt === null ? 'NO_FIX_YET' : 'NO_RECENT_FIX');
  if (e.uploadFailed && e.pendingPoints > 0) return as('OFFLINE_BUFFERING');
  return as(e.permission === 'BACKGROUND' ? 'ACTIVE_BACKGROUND' : 'ACTIVE_FOREGROUND');
}
