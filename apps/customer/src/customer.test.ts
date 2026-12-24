import { describe, expect, it } from 'vitest';
import { t } from './i18n/translations';
import { portalDownloadUrl } from './api';

describe('Phase 8 Customer Portal frontend utilities', () => {
  it('supports English and Tamil translations with fallback', () => {
    expect(t('en', 'dashboard')).toBe('Dashboard');
    expect(t('ta', 'dashboard')).toBe('முகப்பு');
    expect(t('ta', 'unknown_key')).toBe('unknown_key');
  });

  it('builds safe relative download URLs', () => {
    expect(portalDownloadUrl('/customer-portal/finance/invoices/123/pdf')).toBe('/api/customer-portal/finance/invoices/123/pdf');
  });
});
