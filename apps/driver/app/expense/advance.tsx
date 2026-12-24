import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { useDriverStore } from '../../src/store/useDriverStore';
import { t } from '../../src/i18n';
import { ApiError, driverApi } from '../../src/services/apiClient';
import { countPendingQueueItems, enqueueOfflineOperation } from '../../src/offline/database';
import { Card, Field, PrimaryButton } from '../../src/components/Ui';
import { COLORS, SPACING } from '../../src/theme';

const METHODS = ['UPI', 'CASH', 'BANK_TRANSFER', 'FUEL_CARD'] as const;

export default function RequestAdvanceScreen() {
  const router = useRouter();
  const { language, setSyncStatus } = useDriverStore();
  const tripsQ = useQuery({ queryKey: ['driver-trips-all'], queryFn: () => driverApi<{ items: any[] }>('/driver/trips?bucket=all') });
  const trips = tripsQ.data?.items || [];

  const [tripId, setTripId] = useState('');
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<typeof METHODS[number]>('UPI');
  const [notes, setNotes] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const effectiveTripId = tripId || trips[0]?.id || '';

  async function submit() {
    if (!effectiveTripId || !amount) { setErr('Select a trip and enter requested amount.'); return; }
    setErr('');
    const payload = { tripId: effectiveTripId, requestedAmount: amount, paymentMethod: method, notes: notes.trim() || undefined };
    try {
      const row = await driverApi('/driver/advances/request', { method: 'POST', body: JSON.stringify(payload) });
      setMsg(`Advance request ${row.advanceNumber} submitted (Pending finance approval — no automatic payout).`);
      setTimeout(() => router.back(), 1000);
    } catch (e) {
      if (e instanceof ApiError && e.isNetworkError) {
        await enqueueOfflineOperation({ operationType: 'ADVANCE_REQUEST', tripId: effectiveTripId, payload });
        setSyncStatus(await countPendingQueueItems());
        setMsg(t(language, 'offlineSavedNotice'));
      } else {
        setErr(e instanceof Error ? e.message : 'Request failed');
      }
    }
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      {msg ? <View style={styles.okBox}><Text style={styles.okText}>{msg}</Text></View> : null}
      {err ? <View style={styles.errBox}><Text style={styles.errText}>{err}</Text></View> : null}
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
              <Text style={[styles.chipText, method === m && styles.chipTextActive]}>{m.replaceAll('_', ' ')}</Text>
            </Pressable>
          ))}
        </View>
        <Field label={t(language, 'notesLabel')} value={notes} onChangeText={setNotes} multiline />
        <PrimaryButton label={t(language, 'requestAdvanceButton')} onPress={submit} />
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
  chipTextActive: { color: '#FFFFFF' },
  okBox: { backgroundColor: COLORS.successBg, padding: 10, borderRadius: 8, marginBottom: 10 },
  okText: { color: COLORS.success, fontSize: 13, fontWeight: '600' },
  errBox: { backgroundColor: COLORS.dangerBg, padding: 10, borderRadius: 8, marginBottom: 10 },
  errText: { color: COLORS.danger, fontSize: 13, fontWeight: '600' }
});
