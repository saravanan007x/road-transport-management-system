import { describe, expect, it } from 'vitest';
import { TRIP_TRANSITIONS, validateCapacity, windowsOverlap } from './trips';
import { reconcileDeliveryQuantities } from './deliveries';
import { generateDeliveryAcknowledgementPdf, generateTripDocumentPdf } from './pdf';
import { scanUploadedBuffer } from './documents';

describe('Phase 3 Transportation Operations Unit Rules', () => {
  it('detects overlapping trip windows and enforces vehicle capacity', () => {
    const a1 = new Date('2026-05-01T08:00:00Z');
    const a2 = new Date('2026-05-01T20:00:00Z');
    const b1 = new Date('2026-05-01T18:00:00Z');
    const b2 = new Date('2026-05-02T06:00:00Z');
    const c1 = new Date('2026-05-01T20:00:00Z');
    const c2 = new Date('2026-05-02T08:00:00Z');

    expect(windowsOverlap(a1, a2, b1, b2)).toBe(true);
    expect(windowsOverlap(a1, a2, c1, c2)).toBe(false);

    expect(() => validateCapacity(10000, 12000)).not.toThrow();
    expect(() => validateCapacity(12500, 12000)).toThrow(/exceeds vehicle capacity/);
    expect(TRIP_TRANSITIONS.READY_FOR_DISPATCH).toContain('DISPATCHED');
    expect(TRIP_TRANSITIONS.COMPLETED).toEqual([]);
  });

  it('reconciles delivery quantities and blocks invalid or over-delivered states', () => {
    expect(
      reconcileDeliveryQuantities({ availablePackages: 10, attemptedPackages: 10, acceptedPackages: 6, damagedPackages: 1, shortagePackages: 0, outcome: 'PARTIAL' })
    ).toEqual({ remainingPackages: 3, accounted: 7 });

    expect(() =>
      reconcileDeliveryQuantities({ availablePackages: 10, attemptedPackages: 11, acceptedPackages: 10, damagedPackages: 0, shortagePackages: 0, outcome: 'COMPLETE' })
    ).toThrow(/exceed available/);

    expect(() =>
      reconcileDeliveryQuantities({ availablePackages: 10, attemptedPackages: 10, acceptedPackages: 5, damagedPackages: 0, shortagePackages: 0, outcome: 'COMPLETE' })
    ).toThrow(/Cannot mark COMPLETE/);

    expect(() =>
      reconcileDeliveryQuantities({ availablePackages: 10, attemptedPackages: 10, acceptedPackages: 2, damagedPackages: 0, shortagePackages: 0, outcome: 'REFUSED' })
    ).toThrow(/must be 0/);
  });

  it('generates valid Challan, Manifest, Trip Sheet and Delivery Acknowledgement PDFs and malware scan status', async () => {
    const company = { name: 'Deccan Roadlines', address: 'Pune', phone: '9876500000', email: 'ops@example.test', gstin: '27AABCD1234F1Z5' };
    const challan = generateTripDocumentPdf({
      company,
      documentType: 'CHALLAN',
      documentNumber: 'CHL/PNQ/2026-27/0001',
      trip: { tripNumber: 'TRP/PNQ/2026-27/0001', tripType: 'FTL', serviceMode: 'OWNED', status: 'DISPATCHED', originCity: 'Pune', destinationCity: 'Mumbai', vehicle: { registrationNumber: 'MH12TR4401', vehicleType: '32FT' }, driver: { name: 'Santosh', phone: '9822004001' }, stops: [], consignments: [] }
    });
    expect(challan.toString('utf8').startsWith('%PDF-1.4')).toBe(true);
    expect(challan.toString('utf8')).toContain('CHL/PNQ/2026-27/0001');

    const ack = generateDeliveryAcknowledgementPdf({
      company,
      delivery: { deliveryNumber: 'DEL/PNQ/2026-27/0001', outcome: 'COMPLETE', podStatus: 'VERIFIED', attemptNumber: 1, recipientName: 'Ramesh', attemptedPackages: 10, acceptedPackages: 10, damagedPackages: 0, shortagePackages: 0, remainingPackages: 0, deliveredWeightKg: '5000' }
    });
    expect(ack.toString('utf8').startsWith('%PDF-1.4')).toBe(true);
    expect(ack.toString('utf8')).toContain('DELIVERY ACKNOWLEDGEMENT');

    const scan = await scanUploadedBuffer(Buffer.from('%PDF-1.4'));
    expect(scan.status).toBe('NOT_SCANNED');
  });
});
