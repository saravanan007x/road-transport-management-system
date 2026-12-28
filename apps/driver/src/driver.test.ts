import { describe, expect, it } from 'vitest';
import { t, isSupportedLanguage } from './i18n';
import { TRANSLATIONS } from './i18n/translations';
import { resolveMobileConfig } from './services/config';
import { computeBackoffMs, createClientUuid, isAcceptableGpsAccuracy, isLocationStale, orderSyncOperations } from './offline/syncUtils';

describe('Web D3 Driver Mobile App Core Unit Tests', () => {
  it('enforces HTTPS in staging and production mobile configurations while permitting local dev emulator URL', () => {
    const dev = resolveMobileConfig({ EXPO_PUBLIC_APP_ENV: 'development', EXPO_PUBLIC_API_URL: 'http://10.0.2.2:3000/api' });
    expect(dev.appEnv).toBe('development');
    expect(dev.apiBaseUrl).toBe('http://10.0.2.2:3000/api');

    expect(() => resolveMobileConfig({ EXPO_PUBLIC_APP_ENV: 'production', EXPO_PUBLIC_API_URL: 'http://insecure.example.com/api' }))
      .toThrow(/requires HTTPS/);
    expect(() => resolveMobileConfig({ EXPO_PUBLIC_APP_ENV: 'staging', EXPO_PUBLIC_API_URL: 'http://staging.example.com/api' }))
      .toThrow(/requires HTTPS/);

    const prod = resolveMobileConfig({ EXPO_PUBLIC_APP_ENV: 'production', EXPO_PUBLIC_API_URL: 'https://erp.example.com/api/' });
    expect(prod.apiBaseUrl).toBe('https://erp.example.com/api');
  });

  it('orders offline sync operations safely (parent trip ack/loading/events before deliveries, expenses, and incidents) with bounded exponential backoff', () => {
    const ordered = orderSyncOperations([
      { operationType: 'INCIDENT_REPORT', createdAt: 10 },
      { operationType: 'DELIVERY_SUBMIT', createdAt: 5 },
      { operationType: 'TRIP_ACKNOWLEDGE', createdAt: 20 },
      { operationType: 'EXPENSE_SUBMIT', createdAt: 8 },
      { operationType: 'LOADING_ACK', createdAt: 15 }
    ]);
    expect(ordered.map(x => x.operationType)).toEqual([
      'TRIP_ACKNOWLEDGE',
      'LOADING_ACK',
      'DELIVERY_SUBMIT',
      'EXPENSE_SUBMIT',
      'INCIDENT_REPORT'
    ]);

    expect(computeBackoffMs(1)).toBe(15_000);
    expect(computeBackoffMs(2)).toBe(30_000);
    expect(computeBackoffMs(6)).toBe(480_000);
    expect(computeBackoffMs(99)).toBe(480_000);

    const u1 = createClientUuid();
    const u2 = createClientUuid();
    expect(u1).not.toBe(u2);
    expect(u1).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('filters inaccurate GPS points and flags stale historical locations accurately', () => {
    expect(isAcceptableGpsAccuracy(12.5)).toBe(true);
    expect(isAcceptableGpsAccuracy(95)).toBe(true);
    expect(isAcceptableGpsAccuracy(250)).toBe(false);

    const now = Date.now();
    expect(isLocationStale(new Date(now - 5 * 60_000).toISOString(), now)).toBe(false);
    expect(isLocationStale(new Date(now - 20 * 60_000).toISOString(), now)).toBe(true);
    expect(isLocationStale('invalid-date', now)).toBe(true);
  });

  it('provides complete parity between English and Tamil centralized localization resources', () => {
    expect(isSupportedLanguage('en')).toBe(true);
    expect(isSupportedLanguage('ta')).toBe(true);
    expect(isSupportedLanguage('fr')).toBe(false);

    const enKeys = Object.keys(TRANSLATIONS.en);
    const taKeys = Object.keys(TRANSLATIONS.ta);
    expect(taKeys.sort()).toEqual(enKeys.sort());

    expect(t('ta', 'signInButton')).toBe('உள்நுழைக');
    expect(t('en', 'safetyBanner')).toContain('safely parked');
    expect(t('ta', 'safetyBanner')).toContain('பாதுகாப்பு');
  });
});

describe('labels', () => {
  it('names server codes in both languages and formats rupees', async () => {
    const { label, rupees } = await import('./i18n/labels');
    expect(label('en', 'VEHICLE_BREAKDOWN')).toBe('VEHICLE BREAKDOWN');
    expect(label('en', 'emergencyContact')).toBe('Emergency Contact');
    expect(label('ta', 'TOLL')).toBe('சுங்கம்');
    expect(label('ta', 'NEW_CODE')).toBe('NEW CODE');
    expect([rupees('150'), rupees('123456.5'), rupees(null)]).toEqual(['₹150.00', '₹1,23,456.50', '₹0.00']);
  });
});
