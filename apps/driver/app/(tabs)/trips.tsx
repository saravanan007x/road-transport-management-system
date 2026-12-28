import React, { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useDriverStore } from '../../src/store/useDriverStore';
import { t } from '../../src/i18n';
import { useDriverQuery } from '../../src/services/useDriverQuery';
import { Card, PrimaryButton, SavedCopyNotice, StatusPill } from '../../src/components/Ui';
import { COLORS, SPACING } from '../../src/theme';

const BUCKETS = ['all', 'active', 'upcoming', 'completed', 'cancelled'] as const;

const UPCOMING = ['DRAFT', 'PLANNED', 'VEHICLE_ALLOCATED'];

function inBucket(status: string, bucket: typeof BUCKETS[number]): boolean {
  if (bucket === 'all') return true;
  if (bucket === 'upcoming') return UPCOMING.includes(status);
  if (bucket === 'active') return ![...UPCOMING, 'COMPLETED', 'CANCELLED'].includes(status);
  return status === bucket.toUpperCase();
}

export default function MyTripsScreen() {
  const router = useRouter();
  const language = useDriverStore(s => s.language);
  const [bucket, setBucket] = useState<typeof BUCKETS[number]>('all');

  // Filtered here so that every tab also works from the copy saved on the phone
  const { data, savedAt, error, isPending, isRefetching, refetch } = useDriverQuery<{ items: any[] }>('/driver/trips?bucket=all');
  const items = (data?.items || []).filter(trip => inBucket(trip.status, bucket));

  const bucketLabels: Record<typeof BUCKETS[number], string> = {
    all: t(language, 'bucketAll'),
    active: t(language, 'bucketActive'),
    upcoming: t(language, 'bucketUpcoming'),
    completed: t(language, 'bucketCompleted'),
    cancelled: t(language, 'bucketCancelled')
  };

  return (
    <View style={styles.screen}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.filterBar} contentContainerStyle={{ gap: 8, paddingHorizontal: 14 }}>
        {BUCKETS.map(b => (
          <Pressable key={b} onPress={() => setBucket(b)} style={[styles.chip, bucket === b && styles.chipActive]}>
            <Text style={[styles.chipText, bucket === b && styles.chipTextActive]}>{bucketLabels[b]}</Text>
          </Pressable>
        ))}
      </ScrollView>

      <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={refetch} />}>
        <SavedCopyNotice savedAt={savedAt} text={t(language, 'savedCopy')} />

        {error ? (
          <Card>
            <Text style={styles.meta}>{(error as Error).message}</Text>
            <PrimaryButton label={t(language, 'retry')} variant="secondary" onPress={() => void refetch()} />
          </Card>
        ) : isPending ? (
          <Card><Text style={styles.meta}>{t(language, 'loading')}</Text></Card>
        ) : items.length === 0 ? (
          <Card>
            <Text style={styles.emptyTitle}>{t(language, 'noTripsTitle')}</Text>
            <Text style={styles.meta}>{t(language, 'noTripsSubtitle')}</Text>
          </Card>
        ) : (
          items.map((trip: any) => (
            <Pressable key={trip.id} onPress={() => router.push(`/trip/${trip.id}`)}>
              <Card>
                <View style={styles.rowBetween}>
                  <Text style={styles.tripNo}>{trip.tripNumber}</Text>
                  <StatusPill status={trip.status} />
                </View>
                <Text style={styles.route}>{trip.originCity} → {trip.destinationCity}</Text>
                <Text style={styles.meta}>
                  {trip.vehicle?.registrationNumber || '—'} · {trip.tripType} · {trip.consignmentsCount} {t(language, 'consignmentCount')} · {trip.stopsCount} {t(language, 'stopCount')}
                </Text>
                <Text style={styles.meta}>
                  {t(language, 'departure')}: {trip.plannedDepartureAt ? new Date(trip.plannedDepartureAt).toLocaleString('en-IN') : '—'}
                </Text>
              </Card>
            </Pressable>
          ))
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.bg },
  filterBar: { flexGrow: 0, backgroundColor: COLORS.surface, borderBottomWidth: 1, borderColor: COLORS.border, paddingVertical: 8 },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, backgroundColor: COLORS.bg, borderWidth: 1, borderColor: COLORS.border },
  chipActive: { backgroundColor: COLORS.navy, borderColor: COLORS.navy },
  chipText: { fontSize: 13, fontWeight: '700', color: COLORS.text },
  chipTextActive: { color: '#FFFFFF' },
  content: { padding: SPACING.md },
  rowBetween: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, justifyContent: 'space-between', alignItems: 'center' },
  tripNo: { fontSize: 16, fontWeight: '800', color: COLORS.navy },
  route: { fontSize: 15, fontWeight: '600', color: COLORS.text, marginTop: 4 },
  meta: { fontSize: 12, color: COLORS.textMuted, marginTop: 3 },
  emptyTitle: { fontSize: 16, fontWeight: '700', color: COLORS.navy }
});
