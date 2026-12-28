import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useDriverStore } from '../../src/store/useDriverStore';
import { t } from '../../src/i18n';
import { label } from '../../src/i18n/labels';
import { Card, Field, Notices, PrimaryButton, SafetyBanner, SavedCopyNotice } from '../../src/components/Ui';
import { PhotoField } from '../../src/components/PhotoField';
import { PickedPhoto } from '../../src/offline/uploads';
import { useDriverQuery } from '../../src/services/useDriverQuery';
import { useSubmission } from '../../src/services/useSubmission';
import { COLORS, SPACING } from '../../src/theme';

const CATEGORIES = ['DIESEL', 'TOLL', 'FASTAG', 'PARKING', 'LOADING_UNLOADING', 'DRIVER_ALLOWANCE', 'VEHICLE_REPAIR', 'WEIGHBRIDGE', 'PETROL', 'CNG', 'MISC'] as const;

export default function NewExpenseScreen() {
  const { tripId: paramTripId, fuel } = useLocalSearchParams<{ tripId?: string; fuel?: string }>();
  const router = useRouter();
  const language = useDriverStore(s => s.language);
  const { busy, msg, err, setErr, submit: send } = useSubmission();

  const tripsQ = useDriverQuery<{ items: any[] }>('/driver/trips?bucket=all');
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
  const [photo, setPhoto] = useState<PickedPhoto | null>(null);

  const effectiveTripId = tripId || trips[0]?.id || '';
  const isFuel = ['DIESEL', 'PETROL', 'CNG'].includes(category);

  async function submit(isDraft: boolean) {
    if (!effectiveTripId) return setErr(t(language, 'tripRequired'));
    const isAmount = (v: string) => /^\d+(\.\d{1,2})?$/.test(v.trim()) && Number(v) > 0;
    if (isFuel ? !isAmount(unitPrice) || !(Number(quantity) > 0) : !isAmount(amount)) return setErr(t(language, isFuel ? 'fuelAmountRequired' : 'amountRequired'));
    if (odometer && !/^\d+$/.test(odometer.trim())) return setErr(t(language, 'odometerInvalid'));
    const result = await send(() => ({
      operationType: 'EXPENSE_SUBMIT',
      tripId: effectiveTripId,
      path: '/driver/expenses',
      photo: photo ? { kind: 'expense', documentType: 'EXPENSE_RECEIPT', file: photo } : null,
      payload: {
        tripId: effectiveTripId,
        category,
        paidBy: 'DRIVER',
        isDraft,
        // The day the money was spent, also when the claim is uploaded later
        expenseDate: new Date().toISOString(),
        ...(isFuel ? { quantity: quantity.trim(), unitPrice: unitPrice.trim() } : { totalAmount: amount.trim() }),
        ...(odometer ? { odometerReading: Number(odometer) } : {}),
        ...(station ? { fuelStation: station.trim(), supplierName: station.trim() } : {}),
        ...(receiptRef ? { receiptRef: receiptRef.trim() } : {}),
        ...(notes ? { notes: notes.trim() } : {})
      }
    }), row => `Expense ${row.expenseNumber} ${isDraft ? 'saved as draft' : 'submitted for office approval'}.`);
    if (result) setTimeout(() => router.back(), 1200);
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <SafetyBanner text={t(language, 'safetyBanner')} />
      <Notices msg={msg} err={err} />
      <SavedCopyNotice savedAt={tripsQ.savedAt} text={t(language, 'savedCopy')} />

      <Card>
        <Text style={styles.label}>{t(language, 'tripLabel')}</Text>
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
              <Text style={[styles.chipText, category === c && styles.chipTextActive]}>{label(language, c)}</Text>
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

        <Text style={styles.label}>{t(language, 'receiptPhotoLabel')}</Text>
        <PhotoField photo={photo} onChange={setPhoto} />
        <PrimaryButton label={t(language, 'submitExpense')} onPress={() => submit(false)} disabled={busy} />
        <PrimaryButton label={t(language, 'saveDraft')} variant="secondary" onPress={() => submit(true)} disabled={busy} />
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
  chipTextActive: { color: '#FFFFFF' }
});
