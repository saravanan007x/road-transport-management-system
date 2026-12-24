import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { useDriverStore } from '../../src/store/useDriverStore';
import { t } from '../../src/i18n';
import { ApiError, driverApi } from '../../src/services/apiClient';
import { countPendingQueueItems, enqueueOfflineOperation } from '../../src/offline/database';
import { getSinglePointIfPermitted } from '../../src/services/locationService';
import { Card, Field, PrimaryButton, SafetyBanner, StatusPill } from '../../src/components/Ui';
import { COLORS, SPACING } from '../../src/theme';

const CATS = ['VEHICLE_BREAKDOWN', 'DELAY', 'ACCIDENT', 'ROUTE_DISRUPTION', 'CARGO_SHORTAGE', 'CARGO_DAMAGE', 'CONSIGNEE_REFUSAL', 'DOCUMENT_DISCREPANCY', 'OTHER'] as const;
const SEVS = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;

export default function IncidentReportScreen() {
  const { tripId: paramTripId } = useLocalSearchParams<{ tripId?: string }>();
  const { language, setSyncStatus } = useDriverStore();

  const tripsQ = useQuery({ queryKey: ['driver-trips-all'], queryFn: () => driverApi<{ items: any[] }>('/driver/trips?bucket=all') });
  const incQ = useQuery({ queryKey: ['driver-incidents'], queryFn: () => driverApi<{ items: any[] }>('/driver/incidents') });
  const trips = tripsQ.data?.items || [];

  const [tripId, setTripId] = useState(paramTripId || '');
  const [category, setCategory] = useState<typeof CATS[number]>('VEHICLE_BREAKDOWN');
  const [severity, setSeverity] = useState<typeof SEVS[number]>('HIGH');
  const [location, setLocation] = useState('');
  const [description, setDescription] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => {
    getSinglePointIfPermitted().then(pt => {
      if (pt && !location) setLocation(`GPS ${pt.latitude.toFixed(4)}, ${pt.longitude.toFixed(4)}`);
    }).catch(() => {});
  }, []);

  const effectiveTripId = tripId || trips[0]?.id || '';

  async function submit() {
    if (!effectiveTripId || !location.trim() || !description.trim()) {
      setErr('Trip, location, and incident description are required.');
      return;
    }
    setErr('');
    const payload = { tripId: effectiveTripId, category, severity, location: location.trim(), description: description.trim(), incidentAt: new Date().toISOString() };
    try {
      const row = await driverApi('/driver/incidents', { method: 'POST', body: JSON.stringify(payload) });
      setMsg(`Incident ${row.incidentNumber} reported to transport office.`);
      setDescription('');
      void incQ.refetch();
    } catch (e) {
      if (e instanceof ApiError && e.isNetworkError) {
        await enqueueOfflineOperation({ operationType: 'INCIDENT_REPORT', tripId: effectiveTripId, payload });
        setSyncStatus(await countPendingQueueItems());
        setMsg(t(language, 'offlineSavedNotice'));
      } else {
        setErr(e instanceof Error ? e.message : 'Incident submission failed');
      }
    }
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <SafetyBanner text={t(language, 'safetyBanner')} />
      {msg ? <View style={styles.okBox}><Text style={styles.okText}>{msg}</Text></View> : null}
      {err ? <View style={styles.errBox}><Text style={styles.errText}>{err}</Text></View> : null}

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
              <Text style={[styles.chipText, category === c && styles.chipTextActive]}>{c.replaceAll('_', ' ')}</Text>
            </Pressable>
          ))}
        </View>
        <View style={{ flexDirection: 'row', gap: 6, marginBottom: 10 }}>
          {SEVS.map(s => (
            <Pressable key={s} onPress={() => setSeverity(s)} style={[styles.chip, severity === s && styles.chipActive]}>
              <Text style={[styles.chipText, severity === s && styles.chipTextActive]}>{s}</Text>
            </Pressable>
          ))}
        </View>
        <Field label={t(language, 'locationLabel')} value={location} onChangeText={setLocation} />
        <Field label={t(language, 'descriptionLabel')} value={description} onChangeText={setDescription} multiline />
        <PrimaryButton label={t(language, 'submitIncident')} variant="danger" onPress={submit} />
      </Card>

      <Text style={styles.subhead}>{t(language, 'incidentsTitle')}</Text>
      {(incQ.data?.items || []).map((inc: any) => (
        <Card key={inc.id}>
          <View style={styles.rowBetween}>
            <Text style={styles.incTitle}>{inc.incidentNumber} · {inc.category.replaceAll('_', ' ')}</Text>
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
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  incTitle: { fontSize: 14, fontWeight: '700', color: COLORS.navy },
  meta: { fontSize: 12, color: COLORS.textMuted, marginTop: 3 },
  desc: { fontSize: 13, color: COLORS.text, marginTop: 4 },
  chip: { paddingHorizontal: 10, paddingVertical: 7, borderRadius: 999, borderWidth: 1, borderColor: COLORS.border, backgroundColor: COLORS.bg },
  chipActive: { backgroundColor: COLORS.navy, borderColor: COLORS.navy },
  chipText: { fontSize: 11, fontWeight: '700', color: COLORS.text },
  chipTextActive: { color: '#FFFFFF' },
  okBox: { backgroundColor: COLORS.successBg, padding: 10, borderRadius: 8, marginBottom: 10 },
  okText: { color: COLORS.success, fontSize: 13, fontWeight: '600' },
  errBox: { backgroundColor: COLORS.dangerBg, padding: 10, borderRadius: 8, marginBottom: 10 },
  errText: { color: COLORS.danger, fontSize: 13, fontWeight: '600' }
});
