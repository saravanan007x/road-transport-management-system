import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useDriverStore } from '../../src/store/useDriverStore';
import { t } from '../../src/i18n';
import { useDriverQuery } from '../../src/services/useDriverQuery';
import { useSubmission } from '../../src/services/useSubmission';
import { Card, Field, Notices, PrimaryButton, SafetyBanner, SavedCopyNotice } from '../../src/components/Ui';
import { COLORS, SPACING } from '../../src/theme';

export default function LoadingConfirmationScreen() {
  const { tripId } = useLocalSearchParams<{ tripId: string }>();
  const router = useRouter();
  const language = useDriverStore(s => s.language);
  const { busy, msg, err, submit: send } = useSubmission();
  const [sealNumber, setSealNumber] = useState('');
  const [remarks, setRemarks] = useState('');
  const [counts, setCounts] = useState<Record<string, { obs: string; dmg: string; sht: string }>>({});

  const q = useDriverQuery(`/driver/trips/${tripId}`, Boolean(tripId));
  const legs = q.data?.consignments || [];

  async function submit() {
    const result = await send(() => ({
      operationType: 'LOADING_ACK',
      tripId,
      path: `/driver/trips/${tripId}/loading-ack`,
      payload: {
        sealNumber: sealNumber.trim() || undefined,
        remarks: remarks.trim() || undefined,
        items: legs.map((l: any) => ({
          tripConsignmentId: l.id,
          observedPackages: Number(counts[l.id]?.obs ?? l.plannedPackages),
          damagedPackages: Number(counts[l.id]?.dmg ?? 0),
          shortagePackages: Number(counts[l.id]?.sht ?? 0)
        }))
      }
    }), () => 'Loading acknowledgement sent. Office dispatch verification remains required.');
    if (result) setTimeout(() => router.back(), 1200);
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <SafetyBanner text={t(language, 'safetyBanner')} />
      <Notices msg={msg} err={err} />
      <SavedCopyNotice savedAt={q.savedAt} text={t(language, 'savedCopy')} />

      <Card>
        <Text style={styles.title}>{t(language, 'loadingTitle')}</Text>
        <Field label={t(language, 'sealNumberLabel')} value={sealNumber} onChangeText={setSealNumber} />
        {legs.map((l: any) => (
          <View key={l.id} style={styles.itemBox}>
            <Text style={styles.itemTitle}>{l.consignment?.consignmentNumber} ({t(language, 'planned')}: {l.plannedPackages} {t(language, 'pkgs')})</Text>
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
            <Field
              label={t(language, 'shortagePackages')}
              keyboardType="numeric"
              value={counts[l.id]?.sht ?? '0'}
              onChangeText={v => setCounts(prev => ({ ...prev, [l.id]: { obs: prev[l.id]?.obs ?? String(l.plannedPackages), dmg: prev[l.id]?.dmg ?? '0', sht: v } }))}
            />
          </View>
        ))}
        <Field label={t(language, 'notesLabel')} value={remarks} onChangeText={setRemarks} multiline />
        <PrimaryButton label={t(language, 'submitLoadingAck')} onPress={submit} disabled={busy || legs.length === 0} />
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.bg },
  content: { padding: SPACING.md },
  title: { fontSize: 18, fontWeight: '800', color: COLORS.navy, marginBottom: 12 },
  itemBox: { paddingVertical: 8, borderTopWidth: 1, borderColor: COLORS.border },
  itemTitle: { fontSize: 14, fontWeight: '700', color: COLORS.text, marginBottom: 6 }
});
