import React, { useEffect } from 'react';
import { ActivityIndicator, AppState, View } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { useDriverStore } from '../src/store/useDriverStore';
import { getBiometricPreference, loadAuthToken, promptBiometricUnlock } from '../src/services/secureStorage';
import { registerSessionExpiredHandler } from '../src/services/apiClient';
import { queryClient } from '../src/services/queryClient';
import { loadWithSavedCopy } from '../src/services/useDriverQuery';
import { prepareDeviceForDriver } from '../src/services/driverSession';
import { refreshTracking, resumeDeviceWork } from '../src/services/resumeDeviceWork';
import { COLORS } from '../src/theme';

export default function RootLayout() {
  const router = useRouter();
  const { ready, authenticated, setReady, setAuthenticated, clearSession } = useDriverStore();

  useEffect(() => {
    registerSessionExpiredHandler(() => {
      void clearSession('Your session expired or was revoked by your transport office. Please sign in again.', { keepUnsynced: true });
      router.replace('/(auth)/login');
    });

    (async () => {
      try {
        const { token } = await loadAuthToken();
        if (token) {
          const bioEnabled = await getBiometricPreference();
          if (bioEnabled) {
            const ok = await promptBiometricUnlock();
            if (!ok) {
              setReady(true);
              return;
            }
          }
          // Without a connection the driver still needs the trip, so open with the copy saved on this phone
          const { data: prof } = await loadWithSavedCopy<any>('/driver/profile');
          await prepareDeviceForDriver(prof.driver.id, true);
          setAuthenticated({
            user: prof.user,
            driver: prof.driver,
            company: prof.company
          });
          void resumeDeviceWork();
        }
      } catch {
        // Token refused, or no connection and nothing saved yet
      } finally {
        setReady(true);
      }
    })();
  }, []);

  // Permissions, the location service and the assignment can all change while the app is in the background
  useEffect(() => {
    if (!authenticated) return;
    const refresh = () => { if (AppState.currentState === 'active') void refreshTracking(); };
    const timer = setInterval(refresh, 15_000);
    const sub = AppState.addEventListener('change', refresh);
    return () => { clearInterval(timer); sub.remove(); };
  }, [authenticated]);

  if (!ready) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: COLORS.navy }}>
        <ActivityIndicator size="large" color="#FFFFFF" />
      </View>
    );
  }

  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <StatusBar style={authenticated ? 'light' : 'dark'} />
        <Stack screenOptions={{ headerStyle: { backgroundColor: COLORS.navy }, headerTintColor: '#FFFFFF', headerTitleStyle: { fontWeight: '700' } }}>
          <Stack.Screen name="index" options={{ headerShown: false }} />
          <Stack.Screen name="(auth)" options={{ headerShown: false }} />
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen name="trip/[id]" options={{ title: 'Trip Details' }} />
          <Stack.Screen name="trip/loading" options={{ title: 'Loading Confirmation' }} />
          <Stack.Screen name="trip/delivery" options={{ title: 'Delivery Confirmation' }} />
          <Stack.Screen name="trip/pod" options={{ title: 'Proof of Delivery' }} />
          <Stack.Screen name="expense/new" options={{ title: 'New Trip Expense' }} />
          <Stack.Screen name="expense/advance" options={{ title: 'Request Advance' }} />
          <Stack.Screen name="incident/new" options={{ title: 'Report Incident' }} />
          <Stack.Screen name="sync" options={{ title: 'Sync Center' }} />
        </Stack>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}
