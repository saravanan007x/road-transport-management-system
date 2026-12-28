import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useDriverStore } from '../../src/store/useDriverStore';
import { t } from '../../src/i18n';
import { driverApi } from '../../src/services/apiClient';
import { Card, Field, PrimaryButton } from '../../src/components/Ui';
import { COLORS, SPACING } from '../../src/theme';

export default function ActivateDriverScreen() {
  const router = useRouter();
  const language = useDriverStore(s => s.language);
  const [token, setToken] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');

  async function submit() {
    setBusy(true);
    setError('');
    try {
      const res = await driverApi('/driver/auth/activate', {
        method: 'POST',
        body: JSON.stringify({ token: token.trim(), password })
      }, false);
      setOk(res.message || 'Account activated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Activation failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.container}>
        <Card>
          <Text style={styles.title}>{t(language, 'activateTitle')}</Text>
          {ok ? <View style={styles.okBox}><Text style={styles.okText}>{ok}</Text></View> : null}
          {error ? <View style={styles.errBox}><Text style={styles.errText}>{error}</Text></View> : null}
          <Field label={t(language, 'activationTokenLabel')} value={token} onChangeText={setToken} autoCapitalize="none" />
          <Field label={t(language, 'newPasswordLabel')} value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" revealLabels={{ show: t(language, 'showPassword'), hide: t(language, 'hidePassword') }} />
          <PrimaryButton label={busy ? '...' : t(language, 'activateButton')} onPress={submit} disabled={busy} />
          <PrimaryButton label={t(language, 'signInButton')} variant="secondary" onPress={() => router.replace('/(auth)/login')} />
        </Card>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.bg },
  container: { padding: SPACING.lg, justifyContent: 'center', flexGrow: 1 },
  title: { fontSize: 20, fontWeight: '800', color: COLORS.navy, marginBottom: 14 },
  okBox: { backgroundColor: COLORS.successBg, padding: 10, borderRadius: 8, marginBottom: 12 },
  okText: { color: COLORS.success, fontSize: 13, fontWeight: '600' },
  errBox: { backgroundColor: COLORS.dangerBg, padding: 10, borderRadius: 8, marginBottom: 12 },
  errText: { color: COLORS.danger, fontSize: 13, fontWeight: '600' }
});
