import { describe, expect, it } from 'vitest';
import { fmtDate, fmtMoney } from './phase2/shared';

describe('Phase 2 UI formatting helpers', () => {
  it('formats INR monetary strings accurately', () => {
    expect(fmtMoney('25000.5')).toContain('25,000.50');
    expect(fmtMoney(null)).toBe('—');
  });

  it('formats ISO dates and handles empty values', () => {
    expect(fmtDate(null)).toBe('—');
    expect(fmtDate('2026-04-01T00:00:00.000Z')).toMatch(/\d/);
  });
});
