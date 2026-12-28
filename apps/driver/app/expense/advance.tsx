import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useDriverStore } from '../../src/store/useDriverStore';
import { t } from '../../src/i18n';
import { label } from '../../src/i18n/labels';
import { Card, Field, Notices, PrimaryButton, SavedCopyNotice } from '../../src/components/Ui';
import { useDriverQuery } from '../../src/services/useDriverQuery';
import { useSubmission } from '../../src/services/useSubmission';
import { COLORS, SPACING } from '../../src/theme';

const METHODS = ['UPI', 'CASH', 'BANK_TRANSFER', 'FUEL_CARD'] as const;

export default function RequestAdvanceScreen() {
  const router = useRouter();
  const language = useDriverStore(s => s.language);
  const { busy, msg, err, setErr, submit: send } = useSubmission();
  const tripsQ = useDriverQuery<{ items: any[] }>('/driver/trips?bucket=all');
  const trips = tripsQ.data?.items || [];

  const [tripId, setTripId] = useState('');
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<typeof METHODS[number]>('UPI');
  const [notes, setNotes] = useState('');

  const effectiveTripId = tripId || trips[0]?.id || '';

  async function submit() {
    if (!effectiveTripId) return setErr(t(language, 'tripRequired'));
    if (!/^\d+(\.\d{1,2})?$/.test(amount.trim()) || !(Number(amount) > 0)) return setErr(t(language, 'amountRequired'));
    const result = await send(() => ({
      operationType: 'ADVANCE_REQUEST',
      tripId: effectiveTripId,
      path: '/driver/advances/request',
      payload: { tripId: effectiveTripId, requestedAmount: amount.trim(), paymentMethod: method, notes: notes.trim() || undefined }
    }), row => `Advance request ${row.advanceNumber} submitted (Pending finance approval — no automatic payout).`);
    if (result) setTimeout(() => router.back(), 1200);
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Notices msg={msg} err={err} />
      <SavedCopyNotice savedAt={tripsQ.savedAt} text={t(language, 'savedCopy')} />
      <Card>
        <Text style={styles.title}>{t(language, 'requestAdvanceTitle')}</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
          {trips.slice(0, 6).map((tr: any) => (
            <Pressable key={tr.id} onPress={() => setTripId(tr.id)} style={[styles.chip, effectiveTripId === tr.id && styles.chipActive]}>
              <Text style={[styles.chipText, effectiveTripId === tr.id && styles.chipTextActive]}>{tr.tripNumber}</Text>
            </Pressable>
          ))}
        </View>
        <Field label={t(language, 'amountLabel')} value={amount} onChangeText={setAmount} keyboardType="decimal-pad" />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
          {METHODS.map(m => (
            <Pressable key={m} onPress={() => setMethod(m)} style={[styles.chip, method === m && styles.chipActive]}>
              <Text style={[styles.chipText, method === m && styles.chipTextActive]}>{label(language, m)}</Text>
            </Pressable>
          ))}
        </View>
        <Field label={t(language, 'notesLabel')} value={notes} onChangeText={setNotes} multiline />
        <PrimaryButton label={t(language, 'requestAdvanceButton')} onPress={submit} disabled={busy} />
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.bg },
  content: { padding: SPACING.md },
  title: { fontSize: 18, fontWeight: '800', color: COLORS.navy, marginBottom: 12 },
  chip: { paddingHorizontal: 10, paddingVertical: 7, borderRadius: 999, borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.bg },
  chipActive: { backgroundColor: COLORS.navy, borderColor: COLORS.navy },
  chipText: { fontSize: 12, fontWeight: '700', color: COLORS.text },
  chipTextActive: { color: '#FFFFFF' }
});
