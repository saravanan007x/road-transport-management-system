import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { useDriverStore } from '../../src/store/useDriverStore';
import { t } from '../../src/i18n';
import { ApiError, driverApi } from '../../src/services/apiClient';
import { countPendingQueueItems, enqueueOfflineOperation } from '../../src/offline/database';
import { getSinglePointIfPermitted } from '../../src/services/locationService';
import { Card, Field, PrimaryButton, SafetyBanner } from '../../src/components/Ui';
import { SignaturePad } from '../../src/components/SignaturePad';
import { COLORS, SPACING } from '../../src/theme';

const OUTCOMES = ['COMPLETE', 'PARTIAL', 'FAILED', 'DAMAGED', 'REFUSED', 'PENDING_POD'] as const;

export default function DeliveryConfirmationScreen() {
  const { tripId } = useLocalSearchParams<{ tripId: string }>();
  const router = useRouter();
  const { language, setSyncStatus } = useDriverStore();

  const q = useQuery({ queryKey: ['driver-trip', tripId], queryFn: () => driverApi(`/driver/trips/${tripId}`), enabled: Boolean(tripId) });
  const legs = q.data?.consignments || [];

  const [selectedLegId, setSelectedLegId] = useState('');
  const [outcome, setOutcome] = useState<typeof OUTCOMES[number]>('COMPLETE');
  const [attempted, setAttempted] = useState('');
  const [accepted, setAccepted] = useState('');
  const [damaged, setDamaged] = useState('0');
  const [shortage, setShortage] = useState('0');
  const [weightKg, setWeightKg] = useState('');
  const [recipientName, setRecipientName] = useState('');
  const [recipientPhone, setRecipientPhone] = useState('');
  const [signatureData, setSignatureData] = useState('');
  const [remarks, setRemarks] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const activeLeg = legs.find((l: any) => l.id === selectedLegId) || legs[0];

  async function submit() {
    if (!tripId || !activeLeg) return;
    if (!recipientName.trim()) { setErr('Recipient name is required.'); return; }
    setErr('');
    const pt = await getSinglePointIfPermitted().catch(() => null);
    const payload = {
      tripConsignmentId: activeLeg.id,
      outcome,
      attemptedPackages: Number(attempted || activeLeg.plannedPackages),
      acceptedPackages: Number(accepted || (['FAILED', 'REFUSED'].includes(outcome) ? 0 : activeLeg.plannedPackages)),
      damagedPackages: Number(damaged || 0),
      shortagePackages: Number(shortage || 0),
      deliveredWeightKg: String(weightKg || activeLeg.consignment?.actualWeight || '0'),
      recipientName: recipientName.trim(),
      recipientPhone: recipientPhone.trim() || undefined,
      signatureData: signatureData || undefined,
      remarks: remarks.trim() || undefined,
      deviceCapturedAt: new Date().toISOString(),
      captureLatitude: pt?.latitude ?? null,
      captureLongitude: pt?.longitude ?? null
    };
    try {
      const del = await driverApi(`/driver/trips/${tripId}/deliveries`, { method: 'POST', body: JSON.stringify(payload) });
      setMsg(`Delivery ${del.deliveryNumber} recorded. Proceed to upload signed POD.`);
      setTimeout(() => router.replace(`/trip/pod?tripId=${tripId}&deliveryId=${del.id}`), 900);
    } catch (e) {
      if (e instanceof ApiError && e.isNetworkError) {
        await enqueueOfflineOperation({ operationType: 'DELIVERY_SUBMIT', tripId, payload });
        setSyncStatus(await countPendingQueueItems());
        setMsg(t(language, 'offlineSavedNotice'));
      } else {
        setErr(e instanceof Error ? e.message : 'Delivery submission failed');
      }
    }
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <SafetyBanner text={t(language, 'safetyBanner')} />
      {msg ? <View style={styles.okBox}><Text style={styles.okText}>{msg}</Text></View> : null}
      {err ? <View style={styles.errBox}><Text style={styles.errText}>{err}</Text></View> : null}

      <Card>
        <Text style={styles.title}>{t(language, 'deliveryTitle')}</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
          {legs.map((l: any) => (
            <Pressable key={l.id} onPress={() => setSelectedLegId(l.id)} style={[styles.chip, activeLeg?.id === l.id && styles.chipActive]}>
              <Text style={[styles.chipText, activeLeg?.id === l.id && styles.chipTextActive]}>{l.consignment?.consignmentNumber}</Text>
            </Pressable>
          ))}
        </View>

        <Text style={styles.label}>{t(language, 'outcomeLabel')}</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
          {OUTCOMES.map(o => (
            <Pressable key={o} onPress={() => setOutcome(o)} style={[styles.chip, outcome === o && styles.chipActive]}>
              <Text style={[styles.chipText, outcome === o && styles.chipTextActive]}>{o.replaceAll('_', ' ')}</Text>
            </Pressable>
          ))}
        </View>

        <Field label={t(language, 'recipientNameLabel')} value={recipientName} onChangeText={setRecipientName} />
        <Field label={t(language, 'recipientPhoneLabel')} value={recipientPhone} onChangeText={setRecipientPhone} keyboardType="phone-pad" />
        <Field label={t(language, 'attemptedPkgsLabel')} value={attempted || String(activeLeg?.plannedPackages || '')} onChangeText={setAttempted} keyboardType="numeric" />
        <Field label={t(language, 'acceptedPkgsLabel')} value={accepted || String(['FAILED', 'REFUSED'].includes(outcome) ? 0 : (activeLeg?.plannedPackages || ''))} onChangeText={setAccepted} keyboardType="numeric" />
        <Field label={t(language, 'damagedPackages')} value={damaged} onChangeText={setDamaged} keyboardType="numeric" />
        <Field label={t(language, 'shortagePackages')} value={shortage} onChangeText={setShortage} keyboardType="numeric" />
        <Field label={t(language, 'deliveredWeightLabel')} value={weightKg || String(activeLeg?.consignment?.actualWeight || '')} onChangeText={setWeightKg} keyboardType="decimal-pad" />
        <Field label={t(language, 'notesLabel')} value={remarks} onChangeText={setRemarks} multiline />

        <SignaturePad label={t(language, 'signatureLabel')} clearLabel={t(language, 'clearSignature')} onChange={setSignatureData} />
        <PrimaryButton label={t(language, 'submitDelivery')} onPress={submit} />
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.bg },
  content: { padding: SPACING.md },
  title: { fontSize: 18, fontWeight: '800', color: COLORS.navy, marginBottom: 10 },
  label: { fontSize: 13, fontWeight: '600', color: COLORS.text, marginBottom: 6 },
  chip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.bg },
  chipActive: { backgroundColor: COLORS.navy, borderColor: COLORS.navy },
  chipText: { fontSize: 12, fontWeight: '700', color: COLORS.text },
  chipTextActive: { color: '#FFFFFF' },
  okBox: { backgroundColor: COLORS.successBg, padding: 10, borderRadius: 8, marginBottom: 10 },
  okText: { color: COLORS.success, fontSize: 13, fontWeight: '600' },
  errBox: { backgroundColor: COLORS.dangerBg, padding: 10, borderRadius: 8, marginBottom: 10 },
  errText: { color: COLORS.danger, fontSize: 13, fontWeight: '600' }
});
