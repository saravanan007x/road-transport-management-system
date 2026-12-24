import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { useDriverStore } from '../../src/store/useDriverStore';
import { t } from '../../src/i18n';
import { ApiError, driverApi } from '../../src/services/apiClient';
import { countPendingQueueItems, enqueueOfflineOperation } from '../../src/offline/database';
import { Card, Field, PrimaryButton, SafetyBanner } from '../../src/components/Ui';
import { COLORS, SPACING } from '../../src/theme';

const CATEGORIES = ['DIESEL', 'TOLL', 'FASTAG', 'PARKING', 'LOADING_UNLOADING', 'DRIVER_ALLOWANCE', 'VEHICLE_REPAIR', 'WEIGHBRIDGE', 'PETROL', 'CNG', 'MISC'] as const;

export default function NewExpenseScreen() {
  const { tripId: paramTripId, fuel } = useLocalSearchParams<{ tripId?: string; fuel?: string }>();
  const router = useRouter();
  const { language, setSyncStatus } = useDriverStore();

  const tripsQ = useQuery({ queryKey: ['driver-trips-active'], queryFn: () => driverApi<{ items: any[] }>('/driver/trips?bucket=all') });
  const trips = tripsQ.data?.items || [];

  const [tripId, setTripId] = useState(paramTripId || '');
  const [category, setCategory] = useState<typeof CATEGORIES[number]>(fuel === '1' ? 'DIESEL' : 'TOLL');
  const [amount, setAmount] = useState('');
  const [quantity, setQuantity] = useState('');
  const [unitPrice, setUnitPrice] = useState('');
  const [odometer, setOdometer] = useState('');
  const [station, setStation] = useState('');
  const [receiptRef, setReceiptRef] = useState('');
  const [notes, setNotes] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const effectiveTripId = tripId || trips[0]?.id || '';
  const isFuel = ['DIESEL', 'PETROL', 'CNG'].includes(category);

  async function submit(isDraft: boolean) {
    if (!effectiveTripId) { setErr('Please select an assigned trip.'); return; }
    setErr('');
    const payload: Record<string, any> = {
      tripId: effectiveTripId,
      category,
      paidBy: 'DRIVER',
      isDraft,
      ...(isFuel && quantity && unitPrice ? { quantity, unitPrice } : { totalAmount: amount }),
      ...(odometer ? { odometerReading: Number(odometer) } : {}),
      ...(station ? { fuelStation: station.trim(), supplierName: station.trim() } : {}),
      ...(receiptRef ? { receiptRef: receiptRef.trim() } : {}),
      ...(notes ? { notes: notes.trim() } : {})
    };
    try {
      const row = await driverApi('/driver/expenses', { method: 'POST', body: JSON.stringify(payload) });
      setMsg(`Expense ${row.expenseNumber} ${isDraft ? 'saved as draft' : 'submitted for office approval'}.`);
      setTimeout(() => router.back(), 900);
    } catch (e) {
      if (e instanceof ApiError && e.isNetworkError) {
        await enqueueOfflineOperation({ operationType: 'EXPENSE_SUBMIT', tripId: effectiveTripId, payload });
        setSyncStatus(await countPendingQueueItems());
        setMsg(t(language, 'offlineSavedNotice'));
      } else {
        setErr(e instanceof Error ? e.message : 'Expense submission failed');
      }
    }
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <SafetyBanner text={t(language, 'safetyBanner')} />
      {msg ? <View style={styles.okBox}><Text style={styles.okText}>{msg}</Text></View> : null}
      {err ? <View style={styles.errBox}><Text style={styles.errText}>{err}</Text></View> : null}

      <Card>
        <Text style={styles.label}>Trip</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
          {trips.slice(0, 6).map((tr: any) => (
            <Pressable key={tr.id} onPress={() => setTripId(tr.id)} style={[styles.chip, effectiveTripId === tr.id && styles.chipActive]}>
              <Text style={[styles.chipText, effectiveTripId === tr.id && styles.chipTextActive]}>{tr.tripNumber}</Text>
            </Pressable>
          ))}
        </View>

        <Text style={styles.label}>{t(language, 'categoryLabel')}</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
          {CATEGORIES.map(c => (
            <Pressable key={c} onPress={() => setCategory(c)} style={[styles.chip, category === c && styles.chipActive]}>
              <Text style={[styles.chipText, category === c && styles.chipTextActive]}>{c.replaceAll('_', ' ')}</Text>
            </Pressable>
          ))}
        </View>

        {isFuel ? (
          <>
            <Field label={t(language, 'quantityLabel')} value={quantity} onChangeText={setQuantity} keyboardType="decimal-pad" />
            <Field label={t(language, 'unitPriceLabel')} value={unitPrice} onChangeText={setUnitPrice} keyboardType="decimal-pad" />
            <Field label={t(language, 'odometerLabel')} value={odometer} onChangeText={setOdometer} keyboardType="numeric" />
            <Field label={t(language, 'fuelStationLabel')} value={station} onChangeText={setStation} />
          </>
        ) : (
          <Field label={t(language, 'amountLabel')} value={amount} onChangeText={setAmount} keyboardType="decimal-pad" />
        )}

        <Field label={t(language, 'receiptRefLabel')} value={receiptRef} onChangeText={setReceiptRef} />
        <Field label={t(language, 'notesLabel')} value={notes} onChangeText={setNotes} multiline />

        <PrimaryButton label={t(language, 'submitExpense')} onPress={() => submit(false)} />
        <PrimaryButton label={t(language, 'saveDraft')} variant="secondary" onPress={() => submit(true)} />
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.bg },
  content: { padding: SPACING.md },
  label: { fontSize: 13, fontWeight: '600', color: COLORS.text, marginBottom: 6 },
  chip: { paddingHorizontal: 10, paddingVertical: 7, borderRadius: 999, borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.bg },
  chipActive: { backgroundColor: COLORS.navy, borderColor: COLORS.navy },
  chipText: { fontSize: 12, fontWeight: '700', color: COLORS.text },
  chipTextActive: { color: '#FFFFFF' },
  okBox: { backgroundColor: COLORS.successBg, padding: 10, borderRadius: 8, marginBottom: 10 },
  okText: { color: COLORS.success, fontSize: 13, fontWeight: '600' },
  errBox: { backgroundColor: COLORS.dangerBg, padding: 10, borderRadius: 8, marginBottom: 10 },
  errText: { color: COLORS.danger, fontSize: 13, fontWeight: '600' }
});
