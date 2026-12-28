import React, { useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Link, useRouter } from 'expo-router';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useDriverStore } from '../../src/store/useDriverStore';
import { t } from '../../src/i18n';
import { driverApi } from '../../src/services/apiClient';
import { countOtherDriversUnsent, prepareDeviceForDriver } from '../../src/services/driverSession';
import { resumeDeviceWork } from '../../src/services/resumeDeviceWork';
import { saveAuthToken } from '../../src/services/secureStorage';
import { Card, Field, PrimaryButton, SafetyBanner } from '../../src/components/Ui';
import { COLORS, SPACING } from '../../src/theme';

export default function DriverLoginScreen() {
  const router = useRouter();
  const { language, setLanguage, setAuthenticated, sessionNotice } = useDriverStore();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  function confirmDeletion(count: number): Promise<boolean> {
    return new Promise(resolve => Alert.alert(t(language, 'switchDriverTitle'), t(language, 'switchDriverBody').replace('{count}', String(count)), [
      { text: t(language, 'cancel'), style: 'cancel', onPress: () => resolve(false) },
      { text: t(language, 'switchDriverConfirm'), style: 'destructive', onPress: () => resolve(true) }
    ], { cancelable: false }));
  }

  async function submit() {
    if (!identifier.trim() || !password) {
      setError(t(language, 'credentialsRequired'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await driverApi('/driver/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          identifier: identifier.trim(),
          password,
          deviceId: Device.modelId || Device.deviceName || 'android-device',
          deviceName: Device.deviceName || Device.modelName || 'Android Phone',
          platform: Platform.OS === 'ios' ? 'ios' : 'android',
          appVersion: Constants.expoConfig?.version
        })
      }, false);
      const unsent = await countOtherDriversUnsent(res.driver.id);
      if (unsent > 0 && !(await confirmDeletion(unsent))) {
        // Nothing was saved on the phone yet, so end the new session and leave the other driver's records alone
        await driverApi('/driver/auth/logout', { method: 'POST', headers: { Authorization: `Bearer ${res.accessToken}` } }, false).catch(() => {});
        return;
      }
      await prepareDeviceForDriver(res.driver.id);
      await saveAuthToken(res.accessToken, res.expiresAt);
      setAuthenticated({ user: res.user, driver: res.driver, company: res.company });
      void resumeDeviceWork();
      router.replace('/(tabs)');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={styles.safe}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={styles.container}>
          <View style={styles.brand}>
            <Text style={styles.brandTitle}>Web D3 Solutions</Text>
            <Text style={styles.brandSub}>{t(language, 'appName')}</Text>
          </View>

          <View style={styles.langRow}>
            <Text style={styles.langLabel}>{t(language, 'languageLabel')}</Text>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Pressable onPress={() => setLanguage('en')} style={[styles.langChip, language === 'en' && styles.langChipActive]}>
                <Text style={[styles.langChipText, language === 'en' && styles.langChipTextActive]}>English</Text>
              </Pressable>
              <Pressable onPress={() => setLanguage('ta')} style={[styles.langChip, language === 'ta' && styles.langChipActive]}>
                <Text style={[styles.langChipText, language === 'ta' && styles.langChipTextActive]}>தமிழ்</Text>
              </Pressable>
            </View>
          </View>

          <SafetyBanner text={t(language, 'safetyBanner')} />

          <Card>
            <Text style={styles.heading}>{t(language, 'signInTitle')}</Text>
            <Text style={styles.subtitle}>{t(language, 'signInSubtitle')}</Text>

            {sessionNotice ? <View style={styles.noticeBox}><Text style={styles.noticeText}>{sessionNotice}</Text></View> : null}
            {error ? <View style={styles.errBox}><Text style={styles.errText}>{error}</Text></View> : null}

            <Field
              label={t(language, 'identifierLabel')}
              value={identifier}
              onChangeText={setIdentifier}
              autoCapitalize="none"
              keyboardType="email-address"
              placeholder="98XXXXXXXX / driver@company.in"
            />
            <Field
              label={t(language, 'passwordLabel')}
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoCapitalize="none"
              revealLabels={{ show: t(language, 'showPassword'), hide: t(language, 'hidePassword') }}
              placeholder="••••••••••••"
            />
            <PrimaryButton label={busy ? '...' : t(language, 'signInButton')} onPress={submit} disabled={busy} />

            <View style={styles.links}>
              <Link href="/(auth)/activate" style={styles.linkText}>{t(language, 'activateAccountLink')}</Link>
              <Link href="/(auth)/forgot" style={styles.linkText}>{t(language, 'forgotPasswordLink')}</Link>
            </View>
          </Card>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.bg },
  container: { padding: SPACING.lg, justifyContent: 'center', flexGrow: 1 },
  brand: { backgroundColor: COLORS.navy, borderRadius: 14, padding: SPACING.lg, marginBottom: SPACING.md },
  brandTitle: { color: '#93C5FD', fontSize: 13, fontWeight: '700', letterSpacing: 1, textTransform: 'uppercase' },
  brandSub: { color: '#FFFFFF', fontSize: 24, fontWeight: '800', marginTop: 4 },
  langRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: SPACING.md },
  langLabel: { fontSize: 13, fontWeight: '600', color: COLORS.textMuted },
  langChip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.surface },
  langChipActive: { backgroundColor: COLORS.navy, borderColor: COLORS.navy },
  langChipText: { fontSize: 13, fontWeight: '700', color: COLORS.text },
  langChipTextActive: { color: '#FFFFFF' },
  heading: { fontSize: 20, fontWeight: '800', color: COLORS.navy },
  subtitle: { fontSize: 13, color: COLORS.textMuted, marginTop: 4, marginBottom: SPACING.md },
  noticeBox: { backgroundColor: COLORS.infoBg, padding: 10, borderRadius: 8, marginBottom: 12 },
  noticeText: { color: COLORS.blue, fontSize: 13, fontWeight: '600' },
  errBox: { backgroundColor: COLORS.dangerBg, padding: 10, borderRadius: 8, marginBottom: 12 },
  errText: { color: COLORS.danger, fontSize: 13, fontWeight: '600' },
  links: { marginTop: 14, gap: 10, alignItems: 'center' },
  linkText: { color: COLORS.blue, fontSize: 14, fontWeight: '700', paddingVertical: 4 }
});
