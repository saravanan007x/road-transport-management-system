import { describe, expect, it } from 'vitest';
import { computeDriverMobileStaleFlag, sanitizeDriverTripSummary } from './driver-app';

describe('Phase 7 Driver Mobile App Backend Unit Tests', () => {
  it('accurately flags stale vs fresh driver GPS observations', () => {
    const now = Date.now();
    expect(computeDriverMobileStaleFlag(new Date(now - 5 * 60_000), now)).toBe(false);
    expect(computeDriverMobileStaleFlag(new Date(now - 20 * 60_000), now)).toBe(true);
  });

  it('sanitizes trip summaries so confidential customer freight or hired-vehicle rates are never exposed to drivers', () => {
    const summary = sanitizeDriverTripSummary({
      id: 'trip-1',
      tripNumber: 'TRP/PNQ/2026-27/0001',
      tripType: 'FTL',
      serviceMode: 'HIRED',
      status: 'DISPATCHED',
      originCity: 'Pune',
      originAddress: 'Chakan',
      destinationCity: 'Chennai',
      destinationAddress: 'Sriperumbudur',
      plannedDepartureAt: new Date().toISOString(),
      plannedArrivalAt: new Date().toISOString(),
      agreedHireFreight: '29500.00',
      hiredRateCardId: 'secret-rate-card',
      financialClosureNotes: 'Internal margin 24%',
      _count: { stops: 2, consignments: 1 }
    });
    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain('29500');
    expect(serialized).not.toContain('secret-rate-card');
    expect(serialized).not.toContain('Internal margin');
    expect(summary.stopsCount).toBe(2);
    expect(summary.consignmentsCount).toBe(1);
  });
});
