import { describe, expect, it } from 'vitest';
import { evaluateScheduleStatus } from './maintenance';
import { createSignedDocumentToken, sanitizeFilename, validateDocumentFile, verifySignedDocumentToken } from './storage';
import { buildCsv, buildXlsxBuffer, neutralizeSpreadsheetFormula, parseCsv } from './spreadsheet';
import { computeNextRetry, renderTemplate } from './notifications';
import { calculateEnquiryConversion, calculateFleetUtilization, calculateOnTimeDelivery, REPORT_CATALOG } from './analytics';
import { redactSensitive } from './logger';

describe('Phase 5 Maintenance, DMS, Notifications, Spreadsheets & Analytics Unit Rules', () => {
  it('evaluates maintenance schedules accurately by calendar date, odometer km, and operating hours', () => {
    const now = new Date('2026-12-24T00:00:00.000Z');
    const overdueDate = evaluateScheduleStatus(
      { nextDueDate: new Date('2026-12-20T00:00:00.000Z'), warningDays: 7, warningKm: 500 },
      { odometer: 50000 },
      now
    );
    expect(overdueDate.status).toBe('OVERDUE');
    expect(overdueDate.daysRemaining).toBe(-4);

    const overdueKm = evaluateScheduleStatus(
      { nextDueDate: new Date('2027-03-01T00:00:00.000Z'), nextDueOdometer: 60000, warningDays: 7, warningKm: 500 },
      { odometer: 60450 },
      now
    );
    expect(overdueKm.status).toBe('OVERDUE');
    expect(overdueKm.kmRemaining).toBe(-450);

    const upcoming = evaluateScheduleStatus(
      { nextDueDate: new Date('2026-12-28T00:00:00.000Z'), nextDueOdometer: 50300, warningDays: 7, warningKm: 500 },
      { odometer: 50000 },
      now
    );
    expect(upcoming.status).toBe('UPCOMING');
  });

  it('validates file magic bytes, sanitizes filenames, and verifies signed document URLs', () => {
    expect(validateDocumentFile('application/pdf', Buffer.from('%PDF-1.4\n%%EOF')).ok).toBe(true);
    expect(validateDocumentFile('application/pdf', Buffer.from('not-a-pdf-script')).ok).toBe(false);
    expect(validateDocumentFile('application/x-msdownload', Buffer.from('MZ')).ok).toBe(false);
    expect(sanitizeFilename('../../etc/passwd<script>.pdf')).toBe('passwd_script_.pdf');

    const token = createSignedDocumentToken({ documentId: 'doc-1', companyId: 'comp-1', actorId: 'usr-1', expiresAtMs: Date.now() + 60000 });
    expect(verifySignedDocumentToken(token)?.documentId).toBe('doc-1');
    expect(verifySignedDocumentToken(`${token}tampered`)).toBeNull();
    const expired = createSignedDocumentToken({ documentId: 'doc-1', companyId: 'comp-1', actorId: 'usr-1', expiresAtMs: Date.now() - 1000 });
    expect(verifySignedDocumentToken(expired)).toBeNull();
  });

  it('protects CSV and native OOXML XLSX exports against formula injection and parses CSV safely', () => {
    expect(neutralizeSpreadsheetFormula('=SUM(A1:A10)')).toBe("'=SUM(A1:A10)");
    expect(neutralizeSpreadsheetFormula('+cmd|calc')).toBe("'+cmd|calc");
    expect(neutralizeSpreadsheetFormula('@HYPERLINK("http://evil")')).toBe("'@HYPERLINK(\"http://evil\")");
    expect(neutralizeSpreadsheetFormula('Normal Customer')).toBe('Normal Customer');

    const csv = buildCsv(['Name', 'Note'], [['Acme', '=1+1']]);
    expect(csv).toContain("'=1+1");
    const parsed = parseCsv('code,name\nC1,"Acme, Pvt Ltd"\nC2,Beta');
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0].name).toBe('Acme, Pvt Ltd');

    const xlsx = buildXlsxBuffer('Test Report', ['Col1', 'Formula'], [['Row1', '=cmd|evil']]);
    expect(xlsx.subarray(0, 2).toString('utf8')).toBe('PK'); // Valid ZIP / OOXML package
    expect(xlsx.length).toBeGreaterThan(200);
  });

  it('renders notification templates, computes exponential retry backoff, and redacts sensitive logs', () => {
    expect(renderTemplate('Hello {{recipient}}, {{title}}', { recipient: 'Asha', title: 'Permit Expiring' })).toBe('Hello Asha, Permit Expiring');
    const base = new Date('2026-12-24T10:00:00.000Z');
    expect(computeNextRetry(1, base).getTime() - base.getTime()).toBe(60000);
    expect(computeNextRetry(2, base).getTime() - base.getTime()).toBe(240000);
    expect(computeNextRetry(3, base).getTime() - base.getTime()).toBe(960000);

    const redacted = redactSensitive({ password: 'secret', apiKey: 'abc', nested: { webhookSecret: 'xyz', safe: 'ok' } }) as Record<string, any>;
    expect(redacted.password).toBe('[REDACTED]');
    expect(redacted.apiKey).toBe('[REDACTED]');
    expect(redacted.nested.webhookSecret).toBe('[REDACTED]');
    expect(redacted.nested.safe).toBe('ok');
  });

  it('calculates fleet utilization, strict on-time delivery, and enquiry conversion without fabricating metrics', () => {
    const emptyUtil = calculateFleetUtilization({
      periodStart: new Date('2026-12-01T00:00:00.000Z'),
      periodEnd: new Date('2026-12-11T00:00:00.000Z'),
      vehicleIds: [],
      trips: [],
      maintenanceDowntimeHours: 0
    });
    expect(emptyUtil.utilizationPct).toBeNull();

    // 2 vehicles * 10 days = 20 vehicle-days; 48h maintenance = 2 downtime days => 18 available vehicle-days; 9 utilized days => 50%
    const util = calculateFleetUtilization({
      periodStart: new Date('2026-12-01T00:00:00.000Z'),
      periodEnd: new Date('2026-12-11T00:00:00.000Z'),
      vehicleIds: ['v1', 'v2'],
      trips: [
        { vehicleId: 'v1', startAt: new Date('2026-12-01T00:00:00.000Z'), endAt: new Date('2026-12-06T00:00:00.000Z') }, // 5 days
        { vehicleId: 'v2', startAt: new Date('2026-12-02T00:00:00.000Z'), endAt: new Date('2026-12-06T00:00:00.000Z') }  // 4 days
      ],
      maintenanceDowntimeHours: 48
    });
    expect(util.availableVehicleDays).toBe(18);
    expect(util.utilizedVehicleDays).toBe(9);
    expect(util.utilizationPct).toBe(50);

    const otd = calculateOnTimeDelivery([
      { plannedDeliveryAt: new Date('2026-12-10T12:00:00Z'), actualDeliveredAt: new Date('2026-12-10T10:00:00Z') }, // on-time
      { plannedDeliveryAt: new Date('2026-12-10T12:00:00Z'), actualDeliveredAt: new Date('2026-12-10T16:00:00Z') }, // late
      { plannedDeliveryAt: null, actualDeliveredAt: new Date('2026-12-10T10:00:00Z') } // excluded
    ]);
    expect(otd.evaluatedCount).toBe(2);
    expect(otd.excludedMissingTimestampCount).toBe(1);
    expect(otd.onTimePct).toBe(50);

    const conv = calculateEnquiryConversion(['CONVERTED', 'NEW', 'CANCELLED', 'CONVERTED']);
    expect(conv.eligibleEnquiries).toBe(3);
    expect(conv.conversionRatePct).toBe(66.67);
    expect(REPORT_CATALOG).toHaveLength(32);
  });
});
