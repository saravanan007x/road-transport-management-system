import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useDriverStore } from '../../src/store/useDriverStore';
import { t } from '../../src/i18n';
import { driverApi } from '../../src/services/apiClient';
import { Card, Field, PrimaryButton } from '../../src/components/Ui';
import { COLORS, SPACING } from '../../src/theme';

export default function ForgotPasswordScreen() {
  const router = useRouter();
  const language = useDriverStore(s => s.language);
  const [step, setStep] = useState<'request' | 'reset'>('request');
  const [email, setEmail] = useState('');
  const [token, setToken] = useState('');
  const [password, setPassword] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  async function requestReset() {
    setErr('');
    try {
      await driverApi('/auth/forgot-password', { method: 'POST', body: JSON.stringify({ email: email.trim() }) }, false);
      setMsg('If the account is registered, reset instructions have been sent. Enter your token below.');
      setStep('reset');
    } catch (e) { setErr(e instanceof Error ? e.message : 'Request failed'); }
  }

  async function completeReset() {
    setErr('');
    try {
      await driverApi('/auth/reset-password', { method: 'POST', body: JSON.stringify({ token: token.trim(), password }) }, false);
      setMsg('Password updated. You may now sign in.');
    } catch (e) { setErr(e instanceof Error ? e.message : 'Reset failed'); }
  }

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.container}>
        <Card>
          <Text style={styles.title}>{t(language, 'forgotTitle')}</Text>
          {msg ? <View style={styles.okBox}><Text style={styles.okText}>{msg}</Text></View> : null}
          {err ? <View style={styles.errBox}><Text style={styles.errText}>{err}</Text></View> : null}
          {step === 'request' ? (
            <>
              <Field label="Registered Email" value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" />
              <PrimaryButton label={t(language, 'sendResetButton')} onPress={requestReset} />
            </>
          ) : (
            <>
              <Field label={t(language, 'resetTokenLabel')} value={token} onChangeText={setToken} autoCapitalize="none" />
              <Field label={t(language, 'newPasswordLabel')} value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" revealLabels={{ show: t(language, 'showPassword'), hide: t(language, 'hidePassword') }} />
              <PrimaryButton label={t(language, 'completeResetButton')} onPress={completeReset} />
            </>
          )}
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
  okBox: { backgroundColor: COLORS.infoBg, padding: 10, borderRadius: 8, marginBottom: 12 },
  okText: { color: COLORS.blue, fontSize: 13, fontWeight: '600' },
  errBox: { backgroundColor: COLORS.dangerBg, padding: 10, borderRadius: 8, marginBottom: 12 },
  errText: { color: COLORS.danger, fontSize: 13, fontWeight: '600' }
});
