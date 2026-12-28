import React, { useState } from 'react';
import { Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { useDriverStore } from '../../src/store/useDriverStore';
import { t } from '../../src/i18n';
import { ApiError, driverApi } from '../../src/services/apiClient';
import { countPendingQueueItems, enqueueOfflineOperation } from '../../src/offline/database';
import { getSinglePointIfPermitted, startAuthorizedTripTracking, stopAuthorizedTripTracking } from '../../src/services/locationService';
import { refreshTracking } from '../../src/services/resumeDeviceWork';
import { TrackingStatusView } from '../../src/components/TrackingStatusView';
import { Card, Field, PrimaryButton, SafetyBanner, StatusPill } from '../../src/components/Ui';
import { COLORS, SPACING } from '../../src/theme';

export default function TripDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { language, tracking, setSyncStatus } = useDriverStore();
  const [rejectReason, setRejectReason] = useState('');
  const [showReject, setShowReject] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const q = useQuery({
    queryKey: ['driver-trip', id],
    queryFn: () => driverApi(`/driver/trips/${id}`),
    enabled: Boolean(id)
  });

  const trip = q.data;
  const isTrackingThis = tracking?.tripId === id;
  const needsRestart = tracking?.state === 'INTERRUPTED' && tracking.issue === 'SERVICE_STOPPED';

  async function sendAck(status: 'ACKNOWLEDGED' | 'ACCEPTED' | 'REJECTED') {
    if (!id) return;
    setError('');
    try {
      await driverApi(`/driver/trips/${id}/acknowledge`, {
        method: 'POST',
        body: JSON.stringify({ status, reason: status === 'REJECTED' ? rejectReason : undefined })
      });
      setNotice(`Assignment ${status.toLowerCase()} recorded.`);
      setShowReject(false);
      void q.refetch();
    } catch (err) {
      if (err instanceof ApiError && err.isNetworkError) {
        await enqueueOfflineOperation({ operationType: 'TRIP_ACKNOWLEDGE', tripId: id, payload: { status, reason: rejectReason || undefined } });
        setSyncStatus(await countPendingQueueItems());
        setNotice(t(language, 'offlineSavedNotice'));
      } else {
        setError(err instanceof Error ? err.message : 'Action failed');
      }
    }
  }

  async function sendEvent(eventType: string, locationLabel: string) {
    if (!id) return;
    setError('');
    const pt = await getSinglePointIfPermitted().catch(() => null);
    const payload = {
      eventType,
      location: locationLabel,
      latitude: pt?.latitude ?? null,
      longitude: pt?.longitude ?? null,
      accuracyMeters: pt?.accuracyMeters ?? null
    };
    try {
      await driverApi(`/driver/trips/${id}/events`, { method: 'POST', body: JSON.stringify(payload) });
      setNotice(`Updated: ${eventType.replaceAll('_', ' ')}`);
      void q.refetch();
    } catch (err) {
      if (err instanceof ApiError && err.isNetworkError) {
        await enqueueOfflineOperation({ operationType: 'TRIP_EVENT', tripId: id, payload });
        setSyncStatus(await countPendingQueueItems());
        setNotice(t(language, 'offlineSavedNotice'));
      } else {
        setError(err instanceof Error ? err.message : 'Event failed');
      }
    }
  }

  async function toggleGps() {
    if (!id) return;
    setError('');
    setNotice('');
    if (isTrackingThis && !needsRestart) {
      await stopAuthorizedTripTracking('DRIVER');
    } else {
      const res = await startAuthorizedTripTracking(id);
      if (res.error) setError(t(language, `gpsError_${res.error}`));
    }
    await refreshTracking();
  }

  function openMaps() {
    if (!trip) return;
    const dest = encodeURIComponent(`${trip.destinationAddress || ''}, ${trip.destinationCity || ''}`);
    void Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${dest}`);
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <SafetyBanner text={t(language, 'safetyBanner')} />
      {notice ? <View style={styles.okBox}><Text style={styles.okText}>{notice}</Text></View> : null}
      {error ? <View style={styles.errBox}><Text style={styles.errText}>{error}</Text></View> : null}

      {trip ? (
        <>
          <Card>
            <View style={styles.rowBetween}>
              <Text style={styles.tripNo}>{trip.tripNumber}</Text>
              <StatusPill status={trip.status} />
            </View>
            <Text style={styles.route}>{trip.originCity} → {trip.destinationCity}</Text>
            <Text style={styles.meta}>Pickup: {trip.originAddress}</Text>
            <Text style={styles.meta}>Delivery: {trip.destinationAddress}</Text>
            <Text style={styles.meta}>Vehicle: {trip.vehicle?.registrationNumber || 'TBD'} ({trip.vehicle?.vehicleType || ''})</Text>
            {trip.operationalInstructions ? <Text style={styles.instr}>Instructions: {trip.operationalInstructions}</Text> : null}
            <PrimaryButton label={t(language, 'navigateMaps')} variant="secondary" onPress={openMaps} />
          </Card>

          {['PLANNED', 'VEHICLE_ALLOCATED'].includes(trip.status) ? (
            <Card>
              <Text style={styles.secTitle}>Assignment Response</Text>
              <PrimaryButton label={t(language, 'acceptTrip')} onPress={() => sendAck('ACCEPTED')} />
              <PrimaryButton label={t(language, 'acknowledgeTrip')} variant="secondary" onPress={() => sendAck('ACKNOWLEDGED')} />
              {!showReject ? (
                <PrimaryButton label={t(language, 'rejectTrip')} variant="danger" onPress={() => setShowReject(true)} />
              ) : (
                <>
                  <Field label={t(language, 'rejectTrip')} placeholder={t(language, 'rejectReasonPlaceholder')} value={rejectReason} onChangeText={setRejectReason} />
                  <PrimaryButton label="Confirm Rejection" variant="danger" onPress={() => sendAck('REJECTED')} />
                </>
              )}
            </Card>
          ) : null}

          {['DISPATCHED', 'IN_TRANSIT', 'AT_STOP', 'OUT_FOR_DELIVERY', 'ON_HOLD'].includes(trip.status) || isTrackingThis ? (
            <Card>
              <Text style={styles.secTitle}>{t(language, 'gpsPermissionTitle')}</Text>
              <Text style={styles.meta}>{t(language, 'gpsPermissionBody')}</Text>
              <TrackingStatusView />
              <PrimaryButton
                label={isTrackingThis && !needsRestart ? t(language, 'stopGpsTracking') : t(language, 'startGpsTracking')}
                variant={isTrackingThis && !needsRestart ? 'danger' : 'primary'}
                onPress={toggleGps}
              />
            </Card>
          ) : null}

          <Card>
            <Text style={styles.secTitle}>Guided Trip Execution</Text>
            <Text style={styles.meta}>{t(language, 'dispatchGateNotice')}</Text>
            <PrimaryButton label={t(language, 'arrivedPickup')} variant="secondary" onPress={() => sendEvent('ARRIVED_AT_PICKUP', trip.originAddress || trip.originCity)} />
            <PrimaryButton label={t(language, 'loadingConfirm')} variant="secondary" onPress={() => router.push(`/trip/loading?tripId=${trip.id}`)} />
            <PrimaryButton label={t(language, 'startJourney')} onPress={() => sendEvent('JOURNEY_STARTED', `${trip.originCity} Departure`)} />
            <PrimaryButton label={t(language, 'arrivedDelivery')} variant="secondary" onPress={() => sendEvent('ARRIVED_AT_DELIVERY', trip.destinationAddress || trip.destinationCity)} />
            <PrimaryButton label={t(language, 'confirmDelivery')} onPress={() => router.push(`/trip/delivery?tripId=${trip.id}`)} />
            <PrimaryButton label={t(language, 'capturePod')} variant="secondary" onPress={() => router.push(`/trip/pod?tripId=${trip.id}`)} />
            <PrimaryButton label={t(language, 'requestCompletion')} variant="secondary" onPress={() => sendEvent('COMPLETION_REQUESTED', trip.destinationCity)} />
            <PrimaryButton label={t(language, 'reportIncident')} variant="danger" onPress={() => router.push(`/incident/new?tripId=${trip.id}`)} />
          </Card>

          <Card>
            <Text style={styles.secTitle}>{t(language, 'consignments')} ({trip.consignments?.length || 0})</Text>
            {(trip.consignments || []).map((leg: any) => (
              <View key={leg.id} style={styles.cnRow}>
                <Text style={styles.cnTitle}>{leg.consignment?.consignmentNumber} · {leg.consignment?.goodsDescription}</Text>
                <Text style={styles.meta}>
                  {leg.plannedPackages} pkgs · {leg.consignment?.actualWeight} kg · Consignee: {leg.consignment?.consigneeName} ({leg.consignment?.consigneePhone || '—'})
                </Text>
                {leg.consignment?.lorryReceipts?.[0] ? (
                  <Text style={styles.meta}>LR: {leg.consignment.lorryReceipts[0].lrNumber} ({leg.consignment.lorryReceipts[0].status})</Text>
                ) : null}
              </View>
            ))}
          </Card>
        </>
      ) : (
        <Card><Text style={styles.meta}>Loading trip details…</Text></Card>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.bg },
  content: { padding: SPACING.md },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  tripNo: { fontSize: 18, fontWeight: '800', color: COLORS.navy },
  route: { fontSize: 15, fontWeight: '700', color: COLORS.text, marginTop: 4 },
  secTitle: { fontSize: 15, fontWeight: '800', color: COLORS.navy, marginBottom: 6 },
  meta: { fontSize: 13, color: COLORS.textMuted, marginTop: 3 },
  instr: { fontSize: 13, color: COLORS.warning, marginTop: 6, fontWeight: '600' },
  okBox: { backgroundColor: COLORS.successBg, padding: 10, borderRadius: 8, marginBottom: 10 },
  okText: { color: COLORS.success, fontSize: 13, fontWeight: '600' },
  errBox: { backgroundColor: COLORS.dangerBg, padding: 10, borderRadius: 8, marginBottom: 10 },
  errText: { color: COLORS.danger, fontSize: 13, fontWeight: '600' },
  cnRow: { paddingVertical: 8, borderBottomWidth: 1, borderColor: COLORS.bg },
  cnTitle: { fontSize: 14, fontWeight: '700', color: COLORS.navy }
});
