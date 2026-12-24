import React, { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { useDriverStore } from '../../src/store/useDriverStore';
import { t } from '../../src/i18n';
import { driverApi } from '../../src/services/apiClient';
import { cacheTripsForDriver, getCachedTripsForDriver } from '../../src/offline/database';
import { Card, StatusPill } from '../../src/components/Ui';
import { COLORS, SPACING } from '../../src/theme';

const BUCKETS = ['all', 'active', 'upcoming', 'completed', 'cancelled'] as const;

export default function MyTripsScreen() {
  const router = useRouter();
  const { language, profile } = useDriverStore();
  const [bucket, setBucket] = useState<typeof BUCKETS[number]>('all');

  const { data, isRefetching, refetch } = useQuery({
    queryKey: ['driver-trips', bucket],
    queryFn: async () => {
      try {
        const res = await driverApi<{ items: any[] }>(`/driver/trips?bucket=${bucket}`);
        if (profile?.driver?.id && bucket === 'all') {
          await cacheTripsForDriver(profile.driver.id, res.items).catch(() => {});
        }
        return { items: res.items, offlineCache: false };
      } catch {
        const cached = profile?.driver?.id ? await getCachedTripsForDriver(profile.driver.id).catch(() => []) : [];
        return { items: cached, offlineCache: true };
      }
    }
  });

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
        {data?.offlineCache ? (
          <View style={styles.offlineBanner}><Text style={styles.offlineText}>Showing offline cached trips</Text></View>
        ) : null}

        {(data?.items || []).length === 0 ? (
          <Card>
            <Text style={styles.emptyTitle}>{t(language, 'noTripsTitle')}</Text>
            <Text style={styles.meta}>{t(language, 'noTripsSubtitle')}</Text>
          </Card>
        ) : (
          (data?.items || []).map((trip: any) => (
            <Pressable key={trip.id} onPress={() => router.push(`/trip/${trip.id}`)}>
              <Card>
                <View style={styles.rowBetween}>
                  <Text style={styles.tripNo}>{trip.tripNumber}</Text>
                  <StatusPill status={trip.status} />
                </View>
                <Text style={styles.route}>{trip.originCity} → {trip.destinationCity}</Text>
                <Text style={styles.meta}>
                  {trip.vehicle?.registrationNumber || 'Vehicle TBD'} · {trip.tripType} · {trip.consignmentsCount} CN · {trip.stopsCount} stop(s)
                </Text>
                <Text style={styles.meta}>
                  Departure: {trip.plannedDepartureAt ? new Date(trip.plannedDepartureAt).toLocaleString('en-IN') : '—'}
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
  filterBar: { maxHeight: 54, backgroundColor: COLORS.surface, borderBottomWidth: 1, borderColor: COLORS.border, paddingVertical: 8 },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, backgroundColor: COLORS.bg, borderWidth: 1, borderColor: COLORS.border },
  chipActive: { backgroundColor: COLORS.navy, borderColor: COLORS.navy },
  chipText: { fontSize: 13, fontWeight: '700', color: COLORS.text },
  chipTextActive: { color: '#FFFFFF' },
  content: { padding: SPACING.md },
  offlineBanner: { backgroundColor: COLORS.warningBg, padding: 8, borderRadius: 8, marginBottom: 10 },
  offlineText: { color: COLORS.warning, fontSize: 12, fontWeight: '700' },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  tripNo: { fontSize: 16, fontWeight: '800', color: COLORS.navy },
  route: { fontSize: 15, fontWeight: '600', color: COLORS.text, marginTop: 4 },
  meta: { fontSize: 12, color: COLORS.textMuted, marginTop: 3 },
  emptyTitle: { fontSize: 16, fontWeight: '700', color: COLORS.navy }
});
