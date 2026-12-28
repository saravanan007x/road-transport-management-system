export interface MobileConfig {
  appEnv: 'development' | 'staging' | 'production';
  apiBaseUrl: string;
  gpsIntervalMs: number;
  gpsDistanceMeters: number;
}

// Expo replaces only these exact expressions when it bundles. Read through a variable they are undefined in a release
// build, which would then silently use the emulator address.
const BUILD_ENV = {
  EXPO_PUBLIC_APP_ENV: process.env.EXPO_PUBLIC_APP_ENV,
  EXPO_PUBLIC_API_URL: process.env.EXPO_PUBLIC_API_URL,
  EXPO_PUBLIC_GPS_INTERVAL_MS: process.env.EXPO_PUBLIC_GPS_INTERVAL_MS,
  EXPO_PUBLIC_GPS_DISTANCE_M: process.env.EXPO_PUBLIC_GPS_DISTANCE_M
};

export function resolveMobileConfig(env: Record<string, string | undefined> = BUILD_ENV): MobileConfig {
  const rawEnv = (env.EXPO_PUBLIC_APP_ENV || 'development').toLowerCase();
  const appEnv: MobileConfig['appEnv'] =
    rawEnv === 'production' ? 'production' : rawEnv === 'staging' ? 'staging' : 'development';
  const apiBaseUrl = (env.EXPO_PUBLIC_API_URL || 'http://10.0.2.2:3000/api').replace(/\/$/, '');

  if ((appEnv === 'production' || appEnv === 'staging') && !apiBaseUrl.startsWith('https://')) {
    throw new Error(`Security Error: ${appEnv} build requires HTTPS EXPO_PUBLIC_API_URL`);
  }

  return {
    appEnv,
    apiBaseUrl,
    gpsIntervalMs: Math.max(15000, Number(env.EXPO_PUBLIC_GPS_INTERVAL_MS || 60000)),
    gpsDistanceMeters: Math.max(50, Number(env.EXPO_PUBLIC_GPS_DISTANCE_M || 150))
  };
}
