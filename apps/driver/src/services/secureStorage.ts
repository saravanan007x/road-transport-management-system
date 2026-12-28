import * as SecureStore from 'expo-secure-store';
import * as LocalAuthentication from 'expo-local-authentication';

const KEY_TOKEN = 'webd3_driver_access_token';
const KEY_EXPIRES = 'webd3_driver_token_expires';
const KEY_BIOMETRIC = 'webd3_driver_biometric_enabled';

export async function saveAuthToken(token: string, expiresAt: string): Promise<void> {
  await SecureStore.setItemAsync(KEY_TOKEN, token, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
  await SecureStore.setItemAsync(KEY_EXPIRES, expiresAt, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
}

export async function loadAuthToken(): Promise<{ token: string | null; expiresAt: string | null }> {
  const [token, expiresAt] = await Promise.all([
    SecureStore.getItemAsync(KEY_TOKEN),
    SecureStore.getItemAsync(KEY_EXPIRES)
  ]);
  return { token, expiresAt };
}

export async function clearAuthToken(): Promise<void> {
  await Promise.all([
    SecureStore.deleteItemAsync(KEY_TOKEN).catch(() => {}),
    SecureStore.deleteItemAsync(KEY_EXPIRES).catch(() => {})
  ]);
}

export async function setBiometricPreference(enabled: boolean): Promise<void> {
  await SecureStore.setItemAsync(KEY_BIOMETRIC, enabled ? '1' : '0');
}

export async function getBiometricPreference(): Promise<boolean> {
  return (await SecureStore.getItemAsync(KEY_BIOMETRIC)) === '1';
}

export async function biometricsAvailable(): Promise<boolean> {
  return await LocalAuthentication.hasHardwareAsync() && await LocalAuthentication.isEnrolledAsync();
}

/** False also when biometrics were removed from the phone since the lock was enabled: the driver then signs in again. */
export async function promptBiometricUnlock(): Promise<boolean> {
  if (!(await biometricsAvailable())) return false;
  const res = await LocalAuthentication.authenticateAsync({
    promptMessage: 'Unlock Web D3 Driver',
    fallbackLabel: 'Use Device PIN'
  });
  return res.success;
}
