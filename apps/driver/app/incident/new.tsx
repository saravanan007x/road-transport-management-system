import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useDriverStore } from '../../src/store/useDriverStore';
import { t } from '../../src/i18n';
import { label } from '../../src/i18n/labels';
import { getSinglePointIfPermitted } from '../../src/services/locationService';
import { Card, Field, Notices, PrimaryButton, SafetyBanner, SavedCopyNotice, StatusPill } from '../../src/components/Ui';
import { PhotoField } from '../../src/components/PhotoField';
import { PickedPhoto } from '../../src/offline/uploads';
import { useDriverQuery } from '../../src/services/useDriverQuery';
import { useSubmission } from '../../src/services/useSubmission';
import { COLORS, SPACING } from '../../src/theme';

const CATS = ['VEHICLE_BREAKDOWN', 'DELAY', 'ACCIDENT', 'ROUTE_DISRUPTION', 'CARGO_SHORTAGE', 'CARGO_DAMAGE', 'CONSIGNEE_REFUSAL', 'DOCUMENT_DISCREPANCY', 'OTHER'] as const;
const SEVS = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;

export default function IncidentReportScreen() {
  const { tripId: paramTripId } = useLocalSearchParams<{ tripId?: string }>();
  const language = useDriverStore(s => s.language);
  const { busy, msg, err, setErr, submit: send } = useSubmission();

  const tripsQ = useDriverQuery<{ items: any[] }>('/driver/trips?bucket=all');
  const incQ = useDriverQuery<{ items: any[] }>('/driver/incidents');
  const trips = tripsQ.data?.items || [];

  const [tripId, setTripId] = useState(paramTripId || '');
  const [category, setCategory] = useState<typeof CATS[number]>('VEHICLE_BREAKDOWN');
  const [severity, setSeverity] = useState<typeof SEVS[number]>('HIGH');
  const [location, setLocation] = useState('');
  const [description, setDescription] = useState('');
  const [photo, setPhoto] = useState<PickedPhoto | null>(null);

  useEffect(() => {
    getSinglePointIfPermitted().then(pt => {
      if (pt) setLocation(typed => typed || `GPS ${pt.latitude.toFixed(4)}, ${pt.longitude.toFixed(4)}`);
    }).catch(() => {});
  }, []);

  const effectiveTripId = tripId || trips[0]?.id || '';

  async function submit() {
    if (!effectiveTripId || !location.trim() || !description.trim()) return setErr(t(language, 'incidentRequired'));
    const result = await send(() => ({
      operationType: 'INCIDENT_REPORT',
      tripId: effectiveTripId,
      path: '/driver/incidents',
      photo: photo ? { kind: 'incident', documentType: 'INCIDENT_EVIDENCE', file: photo } : null,
      payload: { tripId: effectiveTripId, category, severity, location: location.trim(), description: description.trim(), incidentAt: new Date().toISOString() }
    }), row => `Incident ${row.incidentNumber} reported to transport office.`);
    if (result) {
      setDescription('');
      setPhoto(null);
      void incQ.refetch();
    }
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <SafetyBanner text={t(language, 'safetyBanner')} />
      <Notices msg={msg} err={err} />
      <SavedCopyNotice savedAt={tripsQ.savedAt} text={t(language, 'savedCopy')} />

      <Card>
        <Text style={styles.title}>{t(language, 'newIncident')}</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
          {trips.slice(0, 5).map((tr: any) => (
            <Pressable key={tr.id} onPress={() => setTripId(tr.id)} style={[styles.chip, effectiveTripId === tr.id && styles.chipActive]}>
              <Text style={[styles.chipText, effectiveTripId === tr.id && styles.chipTextActive]}>{tr.tripNumber}</Text>
            </Pressable>
          ))}
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
          {CATS.map(c => (
            <Pressable key={c} onPress={() => setCategory(c)} style={[styles.chip, category === c && styles.chipActive]}>
              <Text style={[styles.chipText, category === c && styles.chipTextActive]}>{label(language, c)}</Text>
            </Pressable>
          ))}
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
          {SEVS.map(s => (
            <Pressable key={s} onPress={() => setSeverity(s)} style={[styles.chip, severity === s && styles.chipActive]}>
              <Text style={[styles.chipText, severity === s && styles.chipTextActive]}>{label(language, s)}</Text>
            </Pressable>
          ))}
        </View>
        <Field label={t(language, 'locationLabel')} value={location} onChangeText={setLocation} />
        <Field label={t(language, 'descriptionLabel')} value={description} onChangeText={setDescription} multiline />
        <PhotoField photo={photo} onChange={setPhoto} />
        <PrimaryButton label={t(language, 'submitIncident')} variant="danger" onPress={submit} disabled={busy} />
      </Card>

      <Text style={styles.subhead}>{t(language, 'incidentsTitle')}</Text>
      {(incQ.data?.items || []).map((inc: any) => (
        <Card key={inc.id}>
          <View style={styles.rowBetween}>
            <Text style={styles.incTitle}>{inc.incidentNumber} · {label(language, inc.category)}</Text>
            <StatusPill status={inc.status} />
          </View>
          <Text style={styles.meta}>{inc.location} · {new Date(inc.incidentAt).toLocaleString('en-IN')}</Text>
          <Text style={styles.desc}>{inc.description}</Text>
        </Card>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.bg },
  content: { padding: SPACING.md },
  title: { fontSize: 18, fontWeight: '800', color: COLORS.navy, marginBottom: 10 },
  subhead: { fontSize: 14, fontWeight: '800', color: COLORS.navy, marginBottom: 8 },
  rowBetween: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, justifyContent: 'space-between', alignItems: 'center' },
  incTitle: { fontSize: 14, fontWeight: '700', color: COLORS.navy },
  meta: { fontSize: 12, color: COLORS.textMuted, marginTop: 3 },
  desc: { fontSize: 13, color: COLORS.text, marginTop: 4 },
  chip: { paddingHorizontal: 10, paddingVertical: 7, borderRadius: 999, borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.bg },
  chipActive: { backgroundColor: COLORS.navy, borderColor: COLORS.navy },
  chipText: { fontSize: 11, fontWeight: '700', color: COLORS.text },
  chipTextActive: { color: '#FFFFFF' }
});
