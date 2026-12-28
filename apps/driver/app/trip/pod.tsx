import React, { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useDriverStore } from '../../src/store/useDriverStore';
import { t } from '../../src/i18n';
import { label } from '../../src/i18n/labels';
import { listUnsentOperations } from '../../src/offline/database';
import { runOfflineSync } from '../../src/offline/syncEngine';
import { listUploads, PickedPhoto, queueUpload } from '../../src/offline/uploads';
import { useDriverQuery } from '../../src/services/useDriverQuery';
import { useSubmission } from '../../src/services/useSubmission';
import { PhotoField } from '../../src/components/PhotoField';
import { Card, Notices, PrimaryButton, SafetyBanner, SavedCopyNotice, StatusPill } from '../../src/components/Ui';
import { COLORS, SPACING } from '../../src/theme';

const WAITING = 'op:';

export default function PodCaptureScreen() {
  const { tripId, target } = useLocalSearchParams<{ tripId: string; target?: string }>();
  const language = useDriverStore(s => s.language);
  const { busy, msg, err, setErr, setMsg, run } = useSubmission();
  const [selected, setSelected] = useState(target || '');
  const [photo, setPhoto] = useState<PickedPhoto | null>(null);
  const [waiting, setWaiting] = useState<Array<{ id: string; recipientName: string; outcome: string; packages: number }>>([]);

  const q = useDriverQuery(`/driver/trips/${tripId}`, Boolean(tripId));
  const deliveries: any[] = q.data?.deliveries || [];

  // Deliveries recorded offline have no server id yet, but their POD can already be photographed
  const loadWaiting = useCallback(async () => {
    const ops = await listUnsentOperations().catch(() => []);
    setWaiting(ops.filter(op => op.operationType === 'DELIVERY_SUBMIT' && op.tripId === tripId).map(op => {
      const p = JSON.parse(op.payloadJson);
      return { id: `${WAITING}${op.clientOperationId}`, recipientName: p.recipientName, outcome: p.outcome, packages: p.acceptedPackages };
    }));
  }, [tripId]);
  useFocusEffect(useCallback(() => { void loadWaiting(); }, [loadWaiting]));

  const rows = [
    ...waiting.map(w => ({ id: w.id, title: w.recipientName, detail: `${label(language, w.outcome)} · ${w.packages} ${t(language, 'pkgs')}`, status: 'WAITING_TO_SYNC', note: '' })),
    ...deliveries.map(d => ({ id: d.id, title: `${d.deliveryNumber} · ${d.recipientName}`, detail: `${label(language, d.outcome)} · ${d.acceptedPackages} ${t(language, 'pkgs')}`, status: d.podStatus, note: d.podReviewNotes || '' }))
  ];
  const selectedId = rows.some(r => r.id === selected) ? selected : rows[0]?.id || '';

  async function upload() {
    if (!selectedId || !photo) return setErr(t(language, 'podChooseFirst'));
    await run(async () => {
      const isWaiting = selectedId.startsWith(WAITING);
      const id = await queueUpload({ kind: 'delivery', documentType: 'SIGNED_LR_POD', photo, ...(isWaiting ? { parentOperationId: selectedId.slice(WAITING.length) } : { recordId: selectedId }) });
      setPhoto(null);
      await runOfflineSync(true).catch(() => {});
      const left = (await listUploads()).find(u => u.id === id);
      if (left?.status === 'CONFLICT') throw new Error(left.lastError || t(language, 'actionFailed'));
      setMsg(t(language, left ? 'offlineSavedNotice' : 'podUploaded'));
    });
    await loadWaiting();
    void q.refetch();
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <SafetyBanner text={t(language, 'safetyBanner')} />
      <Notices msg={msg} err={err} />
      <SavedCopyNotice savedAt={q.savedAt} text={t(language, 'savedCopy')} />

      <Card>
        <Text style={styles.title}>{t(language, 'podTitle')}</Text>
        <Text style={styles.meta}>{t(language, 'podVerificationNotice')}</Text>

        {rows.map(d => (
          <Pressable key={d.id} onPress={() => setSelected(d.id)} accessibilityRole="radio" accessibilityState={{ checked: d.id === selectedId }} style={[styles.delRow, d.id === selectedId && styles.delRowSelected]}>
            <View style={{ flex: 1 }}>
              <Text style={styles.delTitle}>{d.title}</Text>
              <Text style={styles.meta}>{d.detail}</Text>
              {d.note ? <Text style={{ color: COLORS.danger, fontSize: 12 }}>{t(language, 'officeNote')}: {d.note}</Text> : null}
            </View>
            <StatusPill status={d.status} />
          </Pressable>
        ))}

        {rows.length === 0 ? <Text style={styles.meta}>{t(language, 'podNoDelivery')}</Text> : (
          <View style={{ marginTop: 12 }}>
            <PhotoField photo={photo} onChange={setPhoto} />
            <PrimaryButton label={busy ? t(language, 'uploading') : t(language, 'podUploadButton')} onPress={upload} disabled={busy || !photo} />
          </View>
        )}
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.bg },
  content: { padding: SPACING.md },
  title: { fontSize: 18, fontWeight: '800', color: COLORS.navy, marginBottom: 6 },
  meta: { fontSize: 12, color: COLORS.textMuted, marginTop: 2 },
  delRow: { flexDirection: 'row', alignItems: 'center', padding: 10, borderWidth: 1, borderColor: COLORS.border, borderRadius: 8, gap: 8, marginTop: 8 },
  delRowSelected: { borderColor: COLORS.navy, backgroundColor: COLORS.infoBg },
  delTitle: { fontSize: 14, fontWeight: '700', color: COLORS.text }
});
