import { describe, expect, it } from 'vitest';
import { calculateFreight, calculateMargin, formatMoney, rangesOverlap, toMicros } from './pricing';
import { financialYearLabel, formatSequenceNumber } from './sequences';
import { generateLorryReceiptPdf, generateQuotationPdf } from './pdf';

describe('Phase 2 Freight Pricing Engine & Decimal Arithmetic', () => {
  it('handles exact decimal rounding without floating-point drift', () => {
    expect(formatMoney(toMicros('0.1') + toMicros('0.2'))).toBe('0.30');
    expect(formatMoney(toMicros('100.005'))).toBe('100.01');
    expect(formatMoney(toMicros('100.004'))).toBe('100.00');
  });

  it('calculates FIXED_TRIP and VEHICLE_BASED rates with surcharges, discount and tax', () => {
    const res = calculateFreight(
      {
        pricingMethod: 'FIXED_TRIP',
        baseRate: '25000',
        additionalStopCharge: '1500',
        loadingCharge: '1000',
        unloadingCharge: '800',
        detentionChargePerDay: '2000',
        fuelSurchargePct: '10',
        tollCharge: '1200',
        handlingCharge: '500',
        discountPct: '5'
      },
      { stopsCount: 2, detentionDays: 1, taxRatePct: '12' }
    );
    // Base: 25000, Additional: 3000 + 1000 + 800 + 2000 + 2500 (fuel 10%) + 1200 + 500 = 11000
    // Gross: 36000, Discount 5% = 1800, Taxable = 34200, Tax 12% = 4104, Total = 38304.00
    expect(res.baseFreight).toBe('25000.00');
    expect(res.additionalChargesTotal).toBe('11000.00');
    expect(res.discountAmount).toBe('1800.00');
    expect(res.taxableAmount).toBe('34200.00');
    expect(res.taxAmount).toBe('4104.00');
    expect(res.totalAmount).toBe('38304.00');

    const veh = calculateFreight({ pricingMethod: 'VEHICLE_BASED', baseRate: '18500' }, {});
    expect(veh.totalAmount).toBe('18500.00');
  });

  it('calculates PER_KM, PER_KG, PER_TONNE and PER_PACKAGE accurately', () => {
    expect(calculateFreight({ pricingMethod: 'PER_KM', baseRate: '42.50' }, { distanceKm: '320' }).baseFreight).toBe('13600.00');
    expect(calculateFreight({ pricingMethod: 'PER_KG', baseRate: '4.75', minimumChargeableWeight: '500' }, { actualWeightKg: '300', chargeableWeightKg: '350' }).baseFreight).toBe('2375.00');
    expect(calculateFreight({ pricingMethod: 'PER_TONNE', baseRate: '2200' }, { chargeableWeightKg: '4500' }).baseFreight).toBe('9900.00');
    expect(calculateFreight({ pricingMethod: 'PER_PACKAGE', baseRate: '125.50' }, { packageCount: 40 }).baseFreight).toBe('5020.00');
  });

  it('enforces minimum freight charge and slab rules (DISTANCE_SLAB & WEIGHT_SLAB)', () => {
    const minRes = calculateFreight({ pricingMethod: 'PER_KM', baseRate: '30', minimumFreight: '5000' }, { distanceKm: '50' });
    expect(minRes.baseFreight).toBe('5000.00');
    expect(minRes.minimumApplied).toBe(true);

    const distSlab = calculateFreight(
      {
        pricingMethod: 'DISTANCE_SLAB',
        baseRate: '40',
        rules: [
          { ruleType: 'DISTANCE_SLAB', minValue: '0', maxValue: '100', rate: '4500', isFlat: true, sortOrder: 0 },
          { ruleType: 'DISTANCE_SLAB', minValue: '101', maxValue: '500', rate: '38', isFlat: false, sortOrder: 1 }
        ]
      },
      { distanceKm: '250' }
    );
    expect(distSlab.baseFreight).toBe('9500.00');

    const wtSlab = calculateFreight(
      {
        pricingMethod: 'WEIGHT_SLAB',
        baseRate: '5',
        rules: [
          { ruleType: 'WEIGHT_SLAB', minValue: '0', maxValue: '1000', rate: '6.50', isFlat: false, sortOrder: 0 },
          { ruleType: 'WEIGHT_SLAB', minValue: '1001', maxValue: null, rate: '5.25', isFlat: false, sortOrder: 1 }
        ]
      },
      { chargeableWeightKg: '2000' }
    );
    expect(wtSlab.baseFreight).toBe('10500.00');
  });

  it('calculates gross profit, margin %, overlapping date ranges, and Indian FY sequences', () => {
    const m = calculateMargin('50000', '38000', '2000');
    expect(m.estimatedGrossProfit).toBe('10000.00');
    expect(m.estimatedMarginPct).toBe('20.00');

    expect(rangesOverlap(new Date('2026-04-01'), new Date('2026-09-30'), new Date('2026-09-15'), new Date('2027-03-31'))).toBe(true);
    expect(rangesOverlap(new Date('2026-04-01'), new Date('2026-09-30'), new Date('2026-10-01'), new Date('2027-03-31'))).toBe(false);

    expect(financialYearLabel(new Date('2026-04-01T00:00:00Z'), 4)).toBe('2026-27');
    expect(financialYearLabel(new Date('2026-03-31T00:00:00Z'), 4)).toBe('2025-26');
    expect(formatSequenceNumber('LR', '2026-27', 7, 4, null, 'PNQ')).toBe('LR/PNQ/2026-27/0007');
  });

  it('generates valid PDF documents for Quotations and multi-copy Draft LRs', () => {
    const qPdf = generateQuotationPdf({
      company: { name: 'Web D3 Logistics', address: 'Pune', phone: '9876500000', email: 'ops@example.test', gstin: '27AAACW1234A1Z5' },
      quotation: { quotationNumber: 'QTN/PNQ/2026-27/0001', versionNumber: 1, status: 'SENT', issueDate: new Date(), validUntil: new Date(), originCity: 'Pune', originAddress: 'Chakan', destinationCity: 'Mumbai', destinationAddress: 'Bhiwandi', serviceType: 'FTL', loadType: 'FTL', currency: 'INR', baseFreight: '15000.00', discountAmount: '0.00', taxableAmount: '15000.00', taxRatePct: '0.00', taxAmount: '0.00', totalAmount: '15000.00', items: [] }
    });
    expect(qPdf.toString('utf8').startsWith('%PDF-1.4')).toBe(true);
    expect(qPdf.toString('utf8')).toContain('QTN/PNQ/2026-27/0001');

    const lrPdf = generateLorryReceiptPdf({
      company: { name: 'Web D3 Logistics', address: 'Pune', phone: '9876500000', email: 'ops@example.test' },
      lr: { lrNumber: 'BILTY/PNQ/2026-27/0001', terminology: 'BILTY', versionNumber: 1, status: 'AWAITING_VEHICLE_ALLOCATION', lrDate: new Date(), freightPaymentMode: 'TO_BE_BILLED', documentSnapshot: { consignorName: 'A', consigneeName: 'B', freightAmount: '15000.00' } },
      copies: ['CONSIGNOR', 'CONSIGNEE']
    });
    const txt = lrPdf.toString('utf8');
    expect(txt.startsWith('%PDF-1.4')).toBe(true);
    expect(txt).toContain('DRAFT / AWAITING VEHICLE ALLOCATION');
    expect(txt).toContain('CONSIGNOR COPY');
    expect(txt).toContain('CONSIGNEE COPY');
  });
});
