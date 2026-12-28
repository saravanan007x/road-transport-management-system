import React, { useEffect, useState } from 'react';
import { Alert, Linking, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useDriverStore } from '../../src/store/useDriverStore';
import { countUndeliveredItems } from '../../src/offline/database';
import { runOfflineSync } from '../../src/offline/syncEngine';
import { stopAuthorizedTripTracking } from '../../src/services/locationService';
import { t } from '../../src/i18n';
import { label } from '../../src/i18n/labels';
import { driverApi } from '../../src/services/apiClient';
import { useDriverQuery } from '../../src/services/useDriverQuery';
import { useSubmission } from '../../src/services/useSubmission';
import { biometricsAvailable, getBiometricPreference, promptBiometricUnlock, setBiometricPreference } from '../../src/services/secureStorage';
import { Card, Field, Notices, PrimaryButton, SavedCopyNotice, StatusPill } from '../../src/components/Ui';
import { COLORS, SPACING } from '../../src/theme';

export default function DriverProfileScreen() {
  const router = useRouter();
  const { language, setLanguage, clearSession } = useDriverStore();
  const [bio, setBio] = useState(false);
  const [corrField, setCorrField] = useState<'phone' | 'address' | 'emergencyContact'>('emergencyContact');
  const [corrVal, setCorrVal] = useState('');
  const { busy, msg, err, setErr, setMsg, run } = useSubmission();

  const q = useDriverQuery('/driver/profile');

  useEffect(() => {
    getBiometricPreference().then(setBio).catch(() => {});
  }, []);

  async function switchLang(next: 'en' | 'ta') {
    setLanguage(next);
    await driverApi('/driver/profile/language', { method: 'PATCH', body: JSON.stringify({ preferredLanguage: next }) }).catch(() => {});
  }

  async function toggleBiometric(on: boolean) {
    // Prove that the lock can be opened before relying on it
    if (on && !(await biometricsAvailable())) return setErr(t(language, 'biometricUnavailable'));
    if (on && !(await promptBiometricUnlock())) return;
    await setBiometricPreference(on);
    setBio(on);
  }

  async function submitCorrection() {
    if (!corrVal.trim()) return;
    await run(async () => {
      await driverApi('/driver/profile/correction-requests', {
        method: 'POST',
        body: JSON.stringify({ fieldName: corrField, requestedValue: corrVal.trim(), reason: 'Requested from driver mobile app' })
      });
      setCorrVal('');
      setMsg(t(language, 'correctionSent'));
      void q.refetch();
    });
  }

  async function signOut() {
    await driverApi('/driver/auth/logout', { method: 'POST' }).catch(() => {});
    await clearSession(null);
    router.replace('/(auth)/login');
  }

  /** Signing out wipes the phone, so send what is left first and never delete unsent records silently. */
  async function logout() {
    await stopAuthorizedTripTracking('SESSION_ENDED');
    await runOfflineSync(true).catch(() => {});
    if (await countUndeliveredItems().catch(() => 0) === 0) return signOut();
    Alert.alert(t(language, 'logoutUnsentTitle'), t(language, 'logoutUnsentBody'), [
      { text: t(language, 'cancel'), style: 'cancel' },
      { text: t(language, 'logoutAnyway'), style: 'destructive', onPress: () => void signOut() }
    ]);
  }

  const d = q.data?.driver;

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Notices msg={msg} err={err} />
      <SavedCopyNotice savedAt={q.savedAt} text={t(language, 'savedCopy')} />
      <Card>
        <Text style={styles.name}>{d?.name || 'Driver'}</Text>
        <Text style={styles.meta}>{d?.code} · {q.data?.company?.name} · {d?.branch?.name || ''}</Text>
        <Text style={styles.meta}>{label(language, 'phone')}: {d?.phone} · {t(language, 'vehicle')}: {d?.vehicle?.registrationNumber || '—'}</Text>
        <Text style={styles.meta}>{t(language, 'licenceDetails')}: {d?.licenceNumber} ({t(language, 'validTill')} {d?.licenceExpiry ? new Date(d.licenceExpiry).toLocaleDateString('en-IN') : '—'})</Text>
      </Card>

      <Card>
        <Text style={styles.secTitle}>{t(language, 'languageLabel')}</Text>
        <View style={{ flexDirection: 'row', gap: 10, marginTop: 8 }}>
          <Pressable onPress={() => switchLang('en')} style={[styles.chip, language === 'en' && styles.chipActive]}>
            <Text style={[styles.chipText, language === 'en' && styles.chipTextActive]}>English</Text>
          </Pressable>
          <Pressable onPress={() => switchLang('ta')} style={[styles.chip, language === 'ta' && styles.chipActive]}>
            <Text style={[styles.chipText, language === 'ta' && styles.chipTextActive]}>தமிழ் (Tamil)</Text>
          </Pressable>
        </View>
        <View style={styles.switchRow}>
          <Text style={styles.meta}>{t(language, 'biometricUnlock')}</Text>
          <Switch value={bio} onValueChange={toggleBiometric} />
        </View>
      </Card>

      <Card>
        <Text style={styles.secTitle}>{t(language, 'complianceDocs')}</Text>
        {(q.data?.complianceDocuments || []).length === 0 ? (
          <Text style={styles.meta}>{t(language, 'noDocuments')}</Text>
        ) : (
          (q.data?.complianceDocuments || []).map((doc: any) => (
            <View key={doc.id} style={styles.docRow}>
              <Text style={styles.docType}>{doc.type}</Text>
              <StatusPill status={doc.quarantined ? 'QUARANTINED' : doc.verificationStatus} />
            </View>
          ))
        )}
      </Card>

      <Card>
        <Text style={styles.secTitle}>{t(language, 'requestCorrection')}</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
          {(['emergencyContact', 'phone', 'address'] as const).map(f => (
            <Pressable key={f} onPress={() => setCorrField(f)} style={[styles.chip, corrField === f && styles.chipActive]}>
              <Text style={[styles.chipText, corrField === f && styles.chipTextActive]}>{label(language, f)}</Text>
            </Pressable>
          ))}
        </View>
        <Field label={t(language, 'requestedValue')} value={corrVal} onChangeText={setCorrVal} />
        <PrimaryButton label={t(language, 'requestCorrection')} variant="secondary" onPress={submitCorrection} disabled={busy} />
      </Card>

      <Card>
        <Text style={styles.secTitle}>{t(language, 'emergencyContacts')}</Text>
        <Text style={styles.disclaimer}>{t(language, 'emergencyDisclaimer')}</Text>
        {(q.data?.emergencyContacts || []).map((c: any, idx: number) => (
          <PrimaryButton
            key={idx}
            label={`Call ${c.label}: ${c.phone}`}
            variant="secondary"
            onPress={() => Linking.openURL(`tel:${c.phone}`)}
          />
        ))}
      </Card>

      <PrimaryButton label={t(language, 'syncStatus')} variant="secondary" onPress={() => router.push('/sync')} />
      <PrimaryButton label={t(language, 'logoutButton')} variant="danger" onPress={() => void run(logout)} disabled={busy} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.bg },
  content: { padding: SPACING.md },
  name: { fontSize: 20, fontWeight: '800', color: COLORS.navy },
  secTitle: { fontSize: 15, fontWeight: '800', color: COLORS.navy, marginBottom: 6 },
  meta: { fontSize: 13, color: COLORS.textMuted, marginTop: 4 },
  disclaimer: { fontSize: 12, color: COLORS.warning, marginBottom: 8 },
  chip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.bg },
  chipActive: { backgroundColor: COLORS.navy, borderColor: COLORS.navy },
  chipText: { fontSize: 12, fontWeight: '700', color: COLORS.text },
  chipTextActive: { color: '#FFFFFF' },
  switchRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 14 },
  docRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 6, borderBottomWidth: 1, borderColor: COLORS.bg },
  docType: { fontSize: 13, fontWeight: '600', color: COLORS.text }
});
