import React from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { useDriverStore } from '../../src/store/useDriverStore';
import { t } from '../../src/i18n';
import { driverApi } from '../../src/services/apiClient';
import { Card, PrimaryButton, SafetyBanner, StatusPill } from '../../src/components/Ui';
import { COLORS, SPACING } from '../../src/theme';

export default function DriverHomeScreen() {
  const router = useRouter();
  const { language, trackingTripId, pendingSyncCount } = useDriverStore();
  const { data, isRefetching, refetch, error } = useQuery({
    queryKey: ['driver-dashboard'],
    queryFn: () => driverApi('/driver/dashboard')
  });

  const activeTrip = data?.activeTrip;
  const nextTrip = data?.nextScheduledTrip;

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={refetch} />}
    >
      <SafetyBanner text={t(language, 'safetyBanner')} />

      {trackingTripId ? (
        <View style={styles.gpsBanner}>
          <Text style={styles.gpsBannerText}>{t(language, 'gpsActiveBanner')}</Text>
        </View>
      ) : null}

      <Card style={{ backgroundColor: COLORS.navy, borderColor: COLORS.navy }}>
        <Text style={styles.greetLabel}>{t(language, 'goodDay')}</Text>
        <Text style={styles.driverName}>{data?.driver?.name || 'Driver'}</Text>
        <Text style={styles.vehicleInfo}>
          {t(language, 'assignedVehicle')}: {data?.driver?.vehicle ? `${data.driver.vehicle.registrationNumber} (${data.driver.vehicle.vehicleType})` : t(language, 'noVehicleAssigned')}
        </Text>
      </Card>

      {error ? (
        <Card style={{ borderColor: COLORS.danger }}>
          <Text style={{ color: COLORS.danger, fontSize: 13 }}>{(error as Error).message}</Text>
        </Card>
      ) : null}

      {activeTrip ? (
        <Card>
          <View style={styles.rowBetween}>
            <Text style={styles.sectionTitle}>{t(language, 'activeTrip')}</Text>
            <StatusPill status={activeTrip.status} />
          </View>
          <Text style={styles.tripNo}>{activeTrip.tripNumber}</Text>
          <Text style={styles.route}>{activeTrip.originCity} → {activeTrip.destinationCity}</Text>
          <Text style={styles.meta}>
            {activeTrip.vehicle?.registrationNumber || '—'} · {activeTrip.consignmentsCount} consignment(s) · {activeTrip.stopsCount} stop(s)
          </Text>
          <View style={{ marginTop: 10 }}>
            <PrimaryButton label={t(language, 'tripDetails')} onPress={() => router.push(`/trip/${activeTrip.id}`)} />
            <PrimaryButton label={t(language, 'addFuel')} variant="secondary" onPress={() => router.push(`/expense/new?tripId=${activeTrip.id}&fuel=1`)} />
            <PrimaryButton label={t(language, 'reportIncident')} variant="danger" onPress={() => router.push(`/incident/new?tripId=${activeTrip.id}`)} />
          </View>
        </Card>
      ) : nextTrip ? (
        <Card>
          <View style={styles.rowBetween}>
            <Text style={styles.sectionTitle}>{t(language, 'nextTrip')}</Text>
            <StatusPill status={nextTrip.status} />
          </View>
          <Text style={styles.tripNo}>{nextTrip.tripNumber}</Text>
          <Text style={styles.route}>{nextTrip.originCity} → {nextTrip.destinationCity}</Text>
          <PrimaryButton label={t(language, 'tripDetails')} onPress={() => router.push(`/trip/${nextTrip.id}`)} />
        </Card>
      ) : (
        <Card>
          <Text style={styles.sectionTitle}>{t(language, 'noTripsTitle')}</Text>
          <Text style={styles.meta}>{t(language, 'noTripsSubtitle')}</Text>
        </Card>
      )}

      <Card>
        <Text style={styles.sectionTitle}>{t(language, 'pendingActions')}</Text>
        <View style={styles.kpiGrid}>
          <View style={styles.kpiBox}><Text style={styles.kpiNum}>{data?.pendingActions?.unacknowledgedTrips ?? 0}</Text><Text style={styles.kpiLabel}>{t(language, 'unacknowledgedTrips')}</Text></View>
          <View style={styles.kpiBox}><Text style={styles.kpiNum}>{data?.pendingActions?.pendingPodUploads ?? 0}</Text><Text style={styles.kpiLabel}>{t(language, 'pendingPods')}</Text></View>
          <View style={styles.kpiBox}><Text style={styles.kpiNum}>{data?.pendingActions?.pendingExpenseApprovals ?? 0}</Text><Text style={styles.kpiLabel}>{t(language, 'pendingExpenses')}</Text></View>
        </View>
      </Card>

      <Card>
        <View style={styles.rowBetween}>
          <Text style={styles.sectionTitle}>{t(language, 'syncStatus')}</Text>
          <StatusPill status={pendingSyncCount > 0 ? 'PENDING' : 'APPLIED'} />
        </View>
        <Text style={styles.meta}>
          {pendingSyncCount} {t(language, 'pendingOffline')} · {t(language, 'lastSynced')}: {data?.lastSyncAt ? new Date(data.lastSyncAt).toLocaleString('en-IN') : t(language, 'neverSynced')}
        </Text>
        <PrimaryButton label={t(language, 'syncStatus')} variant="secondary" onPress={() => router.push('/sync')} />
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.bg },
  content: { padding: SPACING.md },
  gpsBanner: { backgroundColor: COLORS.successBg, borderColor: '#6EE7B7', borderWidth: 1, borderRadius: 8, padding: 10, marginBottom: 12 },
  gpsBannerText: { color: COLORS.success, fontSize: 12, fontWeight: '700' },
  greetLabel: { color: '#93C5FD', fontSize: 12, fontWeight: '700', textTransform: 'uppercase' },
  driverName: { color: '#FFFFFF', fontSize: 22, fontWeight: '800', marginTop: 2 },
  vehicleInfo: { color: '#CBD5E1', fontSize: 13, marginTop: 6 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
  sectionTitle: { fontSize: 15, fontWeight: '800', color: COLORS.navy },
  tripNo: { fontSize: 18, fontWeight: '800', color: COLORS.text, marginTop: 4 },
  route: { fontSize: 15, fontWeight: '600', color: COLORS.navyLight, marginTop: 2 },
  meta: { fontSize: 13, color: COLORS.textMuted, marginTop: 4 },
  kpiGrid: { flexDirection: 'row', gap: 8, marginTop: 10 },
  kpiBox: { flex: 1, backgroundColor: COLORS.bg, padding: 10, borderRadius: 10, alignItems: 'center' },
  kpiNum: { fontSize: 20, fontWeight: '800', color: COLORS.navy },
  kpiLabel: { fontSize: 11, color: COLORS.textMuted, textAlign: 'center', marginTop: 2 }
});
