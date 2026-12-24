import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { useDriverStore } from '../../src/store/useDriverStore';
import { t } from '../../src/i18n';
import { ApiError, driverApi } from '../../src/services/apiClient';
import { countPendingQueueItems, enqueueOfflineOperation } from '../../src/offline/database';
import { Card, Field, PrimaryButton, SafetyBanner } from '../../src/components/Ui';
import { COLORS, SPACING } from '../../src/theme';

export default function LoadingConfirmationScreen() {
  const { tripId } = useLocalSearchParams<{ tripId: string }>();
  const router = useRouter();
  const { language, setSyncStatus } = useDriverStore();
  const [sealNumber, setSealNumber] = useState('');
  const [remarks, setRemarks] = useState('');
  const [counts, setCounts] = useState<Record<string, { obs: string; dmg: string; sht: string }>>({});
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const q = useQuery({ queryKey: ['driver-trip', tripId], queryFn: () => driverApi(`/driver/trips/${tripId}`), enabled: Boolean(tripId) });
  const legs = q.data?.consignments || [];

  async function submit() {
    if (!tripId || legs.length === 0) return;
    setErr('');
    const items = legs.map((l: any) => ({
      tripConsignmentId: l.id,
      observedPackages: Number(counts[l.id]?.obs ?? l.plannedPackages),
      damagedPackages: Number(counts[l.id]?.dmg ?? 0),
      shortagePackages: Number(counts[l.id]?.sht ?? 0)
    }));
    const payload = { sealNumber: sealNumber.trim() || undefined, remarks: remarks.trim() || undefined, items };
    try {
      await driverApi(`/driver/trips/${tripId}/loading-ack`, { method: 'POST', body: JSON.stringify(payload) });
      setMsg('Loading acknowledgement sent. Office dispatch verification remains required.');
      setTimeout(() => router.back(), 1000);
    } catch (e) {
      if (e instanceof ApiError && e.isNetworkError) {
        await enqueueOfflineOperation({ operationType: 'LOADING_ACK', tripId, payload });
        setSyncStatus(await countPendingQueueItems());
        setMsg(t(language, 'offlineSavedNotice'));
      } else {
        setErr(e instanceof Error ? e.message : 'Submission failed');
      }
    }
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <SafetyBanner text={t(language, 'safetyBanner')} />
      {msg ? <View style={styles.okBox}><Text style={styles.okText}>{msg}</Text></View> : null}
      {err ? <View style={styles.errBox}><Text style={styles.errText}>{err}</Text></View> : null}

      <Card>
        <Text style={styles.title}>{t(language, 'loadingTitle')}</Text>
        <Field label={t(language, 'sealNumberLabel')} value={sealNumber} onChangeText={setSealNumber} />
        {legs.map((l: any) => (
          <View key={l.id} style={styles.itemBox}>
            <Text style={styles.itemTitle}>{l.consignment?.consignmentNumber} (Planned: {l.plannedPackages} pkgs)</Text>
            <Field
              label={t(language, 'observedPackages')}
              keyboardType="numeric"
              value={counts[l.id]?.obs ?? String(l.plannedPackages)}
              onChangeText={v => setCounts(prev => ({ ...prev, [l.id]: { obs: v, dmg: prev[l.id]?.dmg ?? '0', sht: prev[l.id]?.sht ?? '0' } }))}
            />
            <Field
              label={t(language, 'damagedPackages')}
              keyboardType="numeric"
              value={counts[l.id]?.dmg ?? '0'}
              onChangeText={v => setCounts(prev => ({ ...prev, [l.id]: { obs: prev[l.id]?.obs ?? String(l.plannedPackages), dmg: v, sht: prev[l.id]?.sht ?? '0' } }))}
            />
          </View>
        ))}
        <Field label={t(language, 'notesLabel')} value={remarks} onChangeText={setRemarks} multiline />
        <PrimaryButton label={t(language, 'submitLoadingAck')} onPress={submit} />
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.bg },
  content: { padding: SPACING.md },
  title: { fontSize: 18, fontWeight: '800', color: COLORS.navy, marginBottom: 12 },
  itemBox: { paddingVertical: 8, borderTopWidth: 1, borderColor: COLORS.border },
  itemTitle: { fontSize: 14, fontWeight: '700', color: COLORS.text, marginBottom: 6 },
  okBox: { backgroundColor: COLORS.successBg, padding: 10, borderRadius: 8, marginBottom: 10 },
  okText: { color: COLORS.success, fontSize: 13, fontWeight: '600' },
  errBox: { backgroundColor: COLORS.dangerBg, padding: 10, borderRadius: 8, marginBottom: 10 },
  errText: { color: COLORS.danger, fontSize: 13, fontWeight: '600' }
});
