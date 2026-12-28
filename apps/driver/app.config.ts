import type { ExpoConfig } from 'expo/config';

const appEnv = (process.env.EXPO_PUBLIC_APP_ENV || 'development').toLowerCase();
const isProd = appEnv === 'production';
const isStaging = appEnv === 'staging';

// Provisional app identity — update display name/package when official Play Store branding is confirmed
const basePackage = 'com.webd3solutions.transport.driver';
const androidPackage = isProd ? basePackage : isStaging ? `${basePackage}.staging` : `${basePackage}.dev`;
const appName = isProd ? 'Web D3 Driver' : isStaging ? 'Web D3 Driver (Staging)' : 'Web D3 Driver (Dev)';

const config: ExpoConfig = {
  name: appName,
  slug: 'webd3-transport-driver',
  scheme: 'webd3driver',
  version: '1.0.0',
  orientation: 'portrait',
  icon: './assets/icon.png',
  userInterfaceStyle: 'light',
  splash: {
    image: './assets/splash-icon.png',
    resizeMode: 'contain',
    backgroundColor: '#0B1F3A'
  },
  android: {
    package: androidPackage,
    versionCode: Number(process.env.DRIVER_VERSION_CODE || 1),
    // Trip records and the sign-in token must not be copied to a cloud backup or another phone
    allowBackup: false,
    // Added by libraries; the app neither records sound nor draws over other apps
    blockedPermissions: ['android.permission.RECORD_AUDIO', ...(isProd || isStaging ? ['android.permission.SYSTEM_ALERT_WINDOW'] : [])],
    adaptiveIcon: {
      foregroundImage: './assets/adaptive-icon.png',
      backgroundColor: '#0B1F3A'
    },
    permissions: [
      'android.permission.INTERNET',
      'android.permission.ACCESS_COARSE_LOCATION',
      'android.permission.ACCESS_FINE_LOCATION',
      'android.permission.ACCESS_BACKGROUND_LOCATION',
      'android.permission.FOREGROUND_SERVICE',
      'android.permission.FOREGROUND_SERVICE_LOCATION',
      'android.permission.CAMERA',
      'android.permission.POST_NOTIFICATIONS',
      'android.permission.USE_BIOMETRIC',
      'android.permission.USE_FINGERPRINT'
    ]
  },
  plugins: [
    './plugins/withGrantedPermissionAnswer',
    './plugins/withTrackingServiceRecovery',
    'expo-router',
    'expo-secure-store',
    'expo-sqlite',
    'expo-font',
    [
      'expo-location',
      {
        locationAlwaysAndWhenInUsePermission: 'Web D3 Driver uses your location only during active assigned trips so dispatchers can track delivery progress.',
        locationWhenInUsePermission: 'Web D3 Driver uses your location to record trip checkpoints, delivery locations, and breakdown reports.',
        isAndroidBackgroundLocationEnabled: true,
        isAndroidForegroundServiceEnabled: true
      }
    ],
    [
      'expo-camera',
      {
        cameraPermission: 'Web D3 Driver uses the camera to photograph signed Lorry Receipts (POD), loading seals, fuel bills, and breakdowns.'
      }
    ],
    [
      'expo-image-picker',
      {
        photosPermission: 'Web D3 Driver accesses photos only when you choose an existing receipt or POD image to attach.'
      }
    ],
    [
      'expo-notifications',
      {
        color: '#0B1F3A'
      }
    ],
    [
      'expo-build-properties',
      {
        android: {
          compileSdkVersion: 36,
          targetSdkVersion: 35,
          minSdkVersion: 24,
          buildToolsVersion: '36.0.0',
          // Cleartext HTTP strictly disabled in staging and production builds
          usesCleartextTraffic: !isProd && !isStaging
        }
      }
    ]
  ],
  extra: {
    appEnv,
    apiUrl: process.env.EXPO_PUBLIC_API_URL || 'http://10.0.2.2:3000/api'
  }
};

export default config;
