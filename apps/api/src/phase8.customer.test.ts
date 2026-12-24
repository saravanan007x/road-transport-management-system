import { describe, expect, it } from 'vitest';
import {
  buildCustomerTrackingDto,
  buildPublicTrackingDto,
  isCustomerVisibleDocument,
  parseBulkBookingCsv,
  sanitizeCsvCell,
  validateQuotationAcceptance
} from './customer-portal';

describe('Phase 8 Customer Portal pure helpers', () => {
  it('neutralizes spreadsheet formula injection in CSV exports', () => {
    expect(sanitizeCsvCell('=CMD|"/c calc"!A0')).toBe(`"'=CMD|""/c calc""!A0"`);
    expect(sanitizeCsvCell('+SUM(A1:A5)')).toBe(`"'+SUM(A1:A5)"`);
    expect(sanitizeCsvCell('-100')).toBe(`"'-100"`);
    expect(sanitizeCsvCell('@HYPERLINK')).toBe(`"'@HYPERLINK"`);
    expect(sanitizeCsvCell('Normal Cargo')).toBe(`"Normal Cargo"`);
  });

  it('strictly filters customer-visible documents and blocks quarantined or internal files', () => {
    expect(isCustomerVisibleDocument({ type: 'INVOICE', customerId: 'c1', quarantined: false, scanStatus: 'CLEAN' }, 'c1')).toBe(true);
    expect(isCustomerVisibleDocument({ type: 'INVOICE', customerId: 'c1', quarantined: false, scanStatus: 'CLEAN' }, 'c2')).toBe(false);
    expect(isCustomerVisibleDocument({ type: 'VENDOR_BILL', customerId: 'c1', quarantined: false, scanStatus: 'CLEAN' }, 'c1')).toBe(false);
    expect(isCustomerVisibleDocument({ type: 'LOADING_MANIFEST', customerId: 'c1', quarantined: false, scanStatus: 'CLEAN' }, 'c1')).toBe(false);
    expect(isCustomerVisibleDocument({ type: 'POD', customerId: 'c1', quarantined: true, scanStatus: 'INFECTED' }, 'c1')).toBe(false);
    expect(isCustomerVisibleDocument({ type: 'POD', customerId: 'c1', quarantined: false, scanStatus: 'PENDING_SCAN' }, 'c1')).toBe(false);
  });

  it('validates quotation version, expiry, status, and duplicate conversion', () => {
    const future = new Date(Date.now() + 86400_000);
    const past = new Date(Date.now() - 86400_000);
    expect(() => validateQuotationAcceptance({ status: 'SENT', validUntil: future, versionNumber: 2, booking: null }, 2)).not.toThrow();
    expect(() => validateQuotationAcceptance({ status: 'SENT', validUntil: past, versionNumber: 2, booking: null }, 2)).toThrow(/expired/i);
    expect(() => validateQuotationAcceptance({ status: 'SENT', validUntil: future, versionNumber: 2, booking: null }, 1)).toThrow(/version mismatch/i);
    expect(() => validateQuotationAcceptance({ status: 'SENT', validUntil: future, versionNumber: 2, booking: { id: 'b1' } }, 2)).toThrow(/already been converted/i);
  });

  it('strips other-customer PTL events and hides driver contact when policy disallows it', () => {
    const dto = buildCustomerTrackingDto({
      consignment: {
        id: 'cn-1',
        consignmentNumber: 'CN/001',
        bookingId: 'b-1',
        status: 'IN_TRANSIT',
        originCity: 'Chennai',
        originAddress: 'Plot 1',
        destinationCity: 'Bengaluru',
        destinationAddress: 'Plot 2',
        goodsDescription: 'Auto parts',
        packageCount: 10,
        actualWeight: 500,
        chargeableWeight: 500,
        updatedAt: new Date()
      },
      trip: {
        tripNumber: 'TRP/001',
        status: 'IN_TRANSIT',
        vehicle: { registrationNumber: 'TN01AB1234', vehicleType: '32FT' },
        driver: { name: 'Ravi', phone: '9876543210' }
      },
      events: [
        { id: 'e1', consignmentId: 'cn-1', status: 'IN_TRANSIT', location: 'Vellore', source: 'DRIVER_APP_GPS', latitude: 12.91, longitude: 79.13, eventTime: new Date() },
        { id: 'e2', consignmentId: 'cn-OTHER-CUSTOMER', status: 'AT_STOP', location: 'Secret Customer B Dock', source: 'MANUAL', eventTime: new Date() }
      ],
      deliveries: [],
      policy: { showDriverContact: false, showExactGps: false, allowPublicTrackingShare: true }
    });
    expect(dto.timeline).toHaveLength(1);
    expect(dto.timeline[0].location).toBe('Vellore');
    expect(dto.timeline[0].latitude).toBeNull();
    expect(dto.tripSummary?.driverPhone).toBeNull();

    const pub = buildPublicTrackingDto({
      companyName: 'Web D3 Logistics',
      consignment: { id: 'cn-1', consignmentNumber: 'CN/001', originCity: 'Chennai', destinationCity: 'Bengaluru', status: 'IN_TRANSIT', packageCount: 10, updatedAt: new Date() },
      events: [{ id: 'e1', consignmentId: 'cn-1', status: 'IN_TRANSIT', location: 'Vellore', source: 'DRIVER_APP_GPS', eventTime: new Date() }],
      deliveries: []
    });
    expect((pub as any).originAddress).toBeUndefined();
    expect((pub as any).driverPhone).toBeUndefined();
    expect(pub.consignmentNumber).toBe('CN/001');
  });

  it('parses and validates bulk shipment booking CSV rows', () => {
    const csv = [
      'pickup_city,pickup_address,delivery_city,delivery_address,goods_description,package_count,actual_weight,service_category,load_type,customer_po',
      'Chennai,Ambattur IE,Bengaluru,Peenya Phase 2,Machinery,12,1450,FTL,FTL,PO-101',
      'Chennai,,Bengaluru,Peenya,Bad Row,0,-5,FTL,FTL,PO-102'
    ].join('\n');
    const res = parseBulkBookingCsv(csv);
    expect(res.validCount).toBe(1);
    expect(res.errorCount).toBe(1);
    expect(res.rows[1].errors.length).toBeGreaterThanOrEqual(3);
  });
});
