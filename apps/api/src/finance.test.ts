import { describe, expect, it } from 'vitest';
import { allocatePtlCosts, validateBalancedLines } from './ledger';
import { calculateFuelEfficiency } from './expenses';
import { computeInvoiceTotals } from './invoicing';
import { generateInvoicePdf, generateVoucherPdf } from './pdf';

describe('Phase 4 Finance, Tax, PTL Allocation & Ledger Unit Rules', () => {
  it('enforces balanced double-entry journal lines', () => {
    expect(() => validateBalancedLines([{ accountCode: '1100', debit: '100' }])).toThrow(/at least two/);
    expect(() => validateBalancedLines([{ accountCode: '1100', debit: '100' }, { accountCode: '4100', credit: '99.99' }])).toThrow(/Unbalanced/);
    expect(() => validateBalancedLines([{ accountCode: '1100', debit: '100', credit: '100' }, { accountCode: '4100', credit: '100' }])).toThrow(/both debit and credit/);
    const ok = validateBalancedLines([
      { accountCode: '1200', debit: '11200.00' },
      { accountCode: '4100', credit: '10000.00' },
      { accountCode: '2400', credit: '1200.00' }
    ]);
    expect(ok.totalDebit).toBe(ok.totalCredit);
  });

  it('computes fuel efficiency only when valid odometer intervals exist', () => {
    expect(calculateFuelEfficiency([{ odometer: 10000, litres: 50 }]).kmPerLitre).toBeNull();
    const res = calculateFuelEfficiency([
      { odometer: 10000, litres: 80 },
      { odometer: 10450, litres: 100 }
    ]);
    expect(res.distanceKm).toBe(450);
    expect(res.kmPerLitre).toBe('4.50');
  });

  it('calculates invoice tax treatments accurately without hard-coded statutory rates', () => {
    const fc = computeInvoiceTotals({
      lines: [{ baseFreight: '25000', additionalCharges: '1000', discountAmount: '500' }],
      taxTreatment: 'FORWARD_CHARGE',
      taxRatePct: '12',
      advanceApplied: '5000'
    });
    // Taxable = 25500, Tax 12% = 3060, Total = 28560, Balance after 5000 advance = 23560
    expect(fc.taxableAmount).toBe('25500.00');
    expect(fc.taxAmount).toBe('3060.00');
    expect(fc.totalAmount).toBe('28560.00');
    expect(fc.balanceAmount).toBe('23560.00');

    const rcm = computeInvoiceTotals({
      lines: [{ baseFreight: '25000' }],
      taxTreatment: 'REVERSE_CHARGE',
      taxRatePct: '5'
    });
    expect(rcm.taxAmount).toBe('0.00');
    expect(rcm.totalAmount).toBe('25000.00');
  });

  it('allocates PTL costs with exact penny rounding reconciliation', () => {
    const alloc = allocatePtlCosts('100.00', 'WEIGHT', [
      { id: '1', consignmentNumber: 'CN-1', weightKg: 100, packages: 1, revenue: 1000 },
      { id: '2', consignmentNumber: 'CN-2', weightKg: 100, packages: 1, revenue: 1000 },
      { id: '3', consignmentNumber: 'CN-3', weightKg: 100, packages: 1, revenue: 1000 }
    ]);
    const sum = alloc.reduce((s, a) => s + Math.round(Number(a.allocatedCost) * 100), 0);
    expect(sum).toBe(10000); // 33.34 + 33.33 + 33.33 = 100.00 exact
  });

  it('generates valid Invoice and Voucher PDFs without fabricating IRN/QR', () => {
    const company = { name: 'Deccan Roadlines', address: 'Pune', phone: '9876500000', email: 'fin@example.test', gstin: '27AABCD1234F1Z5' };
    const invPdf = generateInvoicePdf({
      company,
      invoice: { invoiceNumber: 'INV/PNQ/2026-27/0001', invoiceType: 'TAX_INVOICE', status: 'FINALIZED', invoiceDate: new Date(), dueDate: new Date(), taxTreatment: 'FORWARD_CHARGE', taxRatePct: '12.00', subtotalAmount: '10000.00', discountAmount: '0.00', taxableAmount: '10000.00', taxAmount: '1200.00', totalAmount: '11200.00', paidAmount: '0.00', balanceAmount: '11200.00', eInvoiceStatus: 'PENDING_INTEGRATION', lines: [] }
    }).toString('utf8');
    expect(invPdf.startsWith('%PDF-1.4')).toBe(true);
    expect(invPdf).toContain('INV/PNQ/2026-27/0001');
    expect(invPdf).toContain('PENDING_INTEGRATION');
    expect(invPdf).toContain('not auto-generated');

    const vPdf = generateVoucherPdf({
      company, title: 'RECEIPT VOUCHER', voucherNumber: 'RCP/PNQ/2026-27/0001', date: new Date(), partyLabel: 'Customer', partyName: 'Bharat Auto', rows: [['Amount', 'INR 5000.00']]
    }).toString('utf8');
    expect(vPdf.startsWith('%PDF-1.4')).toBe(true);
    expect(vPdf).toContain('RECEIPT VOUCHER');
  });
});
