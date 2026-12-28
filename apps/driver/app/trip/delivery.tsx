import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useDriverStore } from '../../src/store/useDriverStore';
import { t } from '../../src/i18n';
import { label } from '../../src/i18n/labels';
import { useDriverQuery } from '../../src/services/useDriverQuery';
import { useSubmission } from '../../src/services/useSubmission';
import { getSinglePointIfPermitted } from '../../src/services/locationService';
import { Card, Field, Notices, PrimaryButton, SafetyBanner, SavedCopyNotice } from '../../src/components/Ui';
import { SignaturePad } from '../../src/components/SignaturePad';
import { COLORS, SPACING } from '../../src/theme';

const OUTCOMES = ['COMPLETE', 'PARTIAL', 'FAILED', 'DAMAGED', 'REFUSED', 'PENDING_POD'] as const;

export default function DeliveryConfirmationScreen() {
  const { tripId } = useLocalSearchParams<{ tripId: string }>();
  const router = useRouter();
  const language = useDriverStore(s => s.language);
  const { busy, msg, err, setErr, submit: send } = useSubmission();

  const q = useDriverQuery(`/driver/trips/${tripId}`, Boolean(tripId));
  const legs = q.data?.consignments || [];

  const [selectedLegId, setSelectedLegId] = useState('');
  const [outcome, setOutcome] = useState<typeof OUTCOMES[number]>('COMPLETE');
  // null means untouched: the field then follows the trip and the outcome, but an emptied field stays empty
  const [attempted, setAttempted] = useState<string | null>(null);
  const [accepted, setAccepted] = useState<string | null>(null);
  const [damaged, setDamaged] = useState('0');
  const [shortage, setShortage] = useState('0');
  const [weightKg, setWeightKg] = useState<string | null>(null);
  const [recipientName, setRecipientName] = useState('');
  const [recipientPhone, setRecipientPhone] = useState('');
  const [signatureData, setSignatureData] = useState('');
  const [remarks, setRemarks] = useState('');

  const activeLeg = legs.find((l: any) => l.id === selectedLegId) || legs[0];

  const attemptedValue = attempted ?? String(activeLeg?.loadedPackages ?? activeLeg?.plannedPackages ?? '');
  const acceptedValue = accepted ?? (['FAILED', 'REFUSED'].includes(outcome) ? '0' : attemptedValue);
  const weightValue = weightKg ?? (['FAILED', 'REFUSED'].includes(outcome) ? '0' : String(activeLeg?.consignment?.actualWeight ?? ''));

  async function submit() {
    if (!activeLeg) return;
    if (!recipientName.trim()) return setErr(t(language, 'recipientRequired'));
    if ([attemptedValue, acceptedValue, damaged, shortage].some(v => !/^\d+$/.test(v.trim())) || !/^\d+(\.\d+)?$/.test(weightValue.trim())) return setErr(t(language, 'quantitiesRequired'));
    const result = await send(async () => {
      // The time and place of the delivery itself, not of the later upload
      const now = new Date().toISOString();
      const pt = await getSinglePointIfPermitted().catch(() => null);
      return {
        operationType: 'DELIVERY_SUBMIT',
        tripId,
        path: `/driver/trips/${tripId}/deliveries`,
        payload: {
          tripConsignmentId: activeLeg.id,
          outcome,
          attemptedPackages: Number(attemptedValue),
          acceptedPackages: Number(acceptedValue),
          damagedPackages: Number(damaged),
          shortagePackages: Number(shortage),
          deliveredWeightKg: weightValue.trim(),
          recipientName: recipientName.trim(),
          recipientPhone: recipientPhone.trim() || undefined,
          signatureData: signatureData || undefined,
          remarks: remarks.trim() || undefined,
          arrivalAt: now,
          deliveredAt: now,
          deviceCapturedAt: now,
          captureLatitude: pt?.latitude ?? null,
          captureLongitude: pt?.longitude ?? null
        }
      };
    }, row => `Delivery ${row.deliveryNumber} recorded. Proceed to upload signed POD.`);
    if (result) setTimeout(() => router.replace(`/trip/pod?tripId=${tripId}&target=${result.sent ? result.row.id : `op:${result.operationId}`}`), 1200);
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <SafetyBanner text={t(language, 'safetyBanner')} />
      <Notices msg={msg} err={err} />
      <SavedCopyNotice savedAt={q.savedAt} text={t(language, 'savedCopy')} />

      <Card>
        <Text style={styles.title}>{t(language, 'deliveryTitle')}</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
          {legs.map((l: any) => (
            <Pressable key={l.id} onPress={() => { setSelectedLegId(l.id); setAttempted(null); setAccepted(null); setWeightKg(null); }} style={[styles.chip, activeLeg?.id === l.id && styles.chipActive]}>
              <Text style={[styles.chipText, activeLeg?.id === l.id && styles.chipTextActive]}>{l.consignment?.consignmentNumber}</Text>
            </Pressable>
          ))}
        </View>

        <Text style={styles.label}>{t(language, 'outcomeLabel')}</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
          {OUTCOMES.map(o => (
            <Pressable key={o} onPress={() => setOutcome(o)} style={[styles.chip, outcome === o && styles.chipActive]}>
              <Text style={[styles.chipText, outcome === o && styles.chipTextActive]}>{label(language, o)}</Text>
            </Pressable>
          ))}
        </View>

        <Field label={t(language, 'recipientNameLabel')} value={recipientName} onChangeText={setRecipientName} />
        <Field label={t(language, 'recipientPhoneLabel')} value={recipientPhone} onChangeText={setRecipientPhone} keyboardType="phone-pad" />
        <Field label={t(language, 'attemptedPkgsLabel')} value={attemptedValue} onChangeText={setAttempted} keyboardType="numeric" />
        <Field label={t(language, 'acceptedPkgsLabel')} value={acceptedValue} onChangeText={setAccepted} keyboardType="numeric" />
        <Field label={t(language, 'damagedPackages')} value={damaged} onChangeText={setDamaged} keyboardType="numeric" />
        <Field label={t(language, 'shortagePackages')} value={shortage} onChangeText={setShortage} keyboardType="numeric" />
        <Field label={t(language, 'deliveredWeightLabel')} value={weightValue} onChangeText={setWeightKg} keyboardType="decimal-pad" />
        <Field label={t(language, 'notesLabel')} value={remarks} onChangeText={setRemarks} multiline />

        <SignaturePad label={t(language, 'signatureLabel')} clearLabel={t(language, 'clearSignature')} onChange={setSignatureData} />
        <PrimaryButton label={t(language, 'submitDelivery')} onPress={submit} disabled={busy || !activeLeg} />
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
  chipTextActive: { color: '#FFFFFF' }
});
