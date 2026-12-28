import React, { useState } from 'react';
import { Linking, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useDriverStore } from '../../src/store/useDriverStore';
import { t } from '../../src/i18n';
import { getSinglePointIfPermitted, startAuthorizedTripTracking, stopAuthorizedTripTracking } from '../../src/services/locationService';
import { useDriverQuery } from '../../src/services/useDriverQuery';
import { useSubmission } from '../../src/services/useSubmission';
import { refreshTracking } from '../../src/services/resumeDeviceWork';
import { TrackingStatusView } from '../../src/components/TrackingStatusView';
import { Card, Field, Notices, PrimaryButton, SafetyBanner, SavedCopyNotice, StatusPill } from '../../src/components/Ui';
import { COLORS, SPACING } from '../../src/theme';

const BEFORE_DISPATCH = ['PLANNED', 'VEHICLE_ALLOCATED', 'LOADING', 'READY_FOR_DISPATCH'];
const ON_THE_ROAD = ['DISPATCHED', 'IN_TRANSIT', 'AT_STOP', 'OUT_FOR_DELIVERY', 'ON_HOLD'];

export default function TripDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { language, tracking } = useDriverStore();
  const { busy, msg, err, setErr, setMsg, run, submit } = useSubmission();
  const [rejectReason, setRejectReason] = useState('');
  const [showReject, setShowReject] = useState(false);

  const q = useDriverQuery(`/driver/trips/${id}`, Boolean(id));

  const trip = q.data;
  const isTrackingThis = tracking?.tripId === id;
  const loading = BEFORE_DISPATCH.includes(trip?.status);
  const onTheRoad = ON_THE_ROAD.includes(trip?.status);
  const accepted = trip?.acknowledgements?.[0]?.status === 'ACCEPTED';
  const needsRestart = tracking?.state === 'INTERRUPTED' && tracking.issue === 'SERVICE_STOPPED';

  async function sendAck(status: 'ACKNOWLEDGED' | 'ACCEPTED' | 'REJECTED') {
    const reason = rejectReason.trim();
    if (status === 'REJECTED' && !reason) return setErr(t(language, 'rejectReasonPlaceholder'));
    const result = await submit(() => ({
      operationType: 'TRIP_ACKNOWLEDGE',
      tripId: id,
      path: `/driver/trips/${id}/acknowledge`,
      payload: { status, reason: status === 'REJECTED' ? reason : undefined }
    }), () => `Assignment ${status.toLowerCase()} recorded.`);
    if (!result) return;
    setShowReject(false);
    void q.refetch();
  }

  async function sendEvent(eventType: string, location: string) {
    const result = await submit(async () => {
      const pt = await getSinglePointIfPermitted().catch(() => null);
      return {
        operationType: 'TRIP_EVENT',
        tripId: id,
        path: `/driver/trips/${id}/events`,
        payload: { eventType, location, latitude: pt?.latitude ?? null, longitude: pt?.longitude ?? null, accuracyMeters: pt?.accuracyMeters ?? null }
      };
    }, () => `Updated: ${eventType.replaceAll('_', ' ')}`);
    if (result) void q.refetch();
  }

  async function toggleGps() {
    setMsg('');
    await run(async () => {
      if (isTrackingThis && !needsRestart) await stopAuthorizedTripTracking('DRIVER');
      else {
        const res = await startAuthorizedTripTracking(id);
        if (res.error) throw new Error(t(language, `gpsError_${res.error}`));
      }
    });
    await refreshTracking();
  }

  function openMaps() {
    if (!trip) return;
    const dest = encodeURIComponent(`${trip.destinationAddress || ''}, ${trip.destinationCity || ''}`);
    void Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${dest}`);
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} />}>
      <SafetyBanner text={t(language, 'safetyBanner')} />
      <Notices msg={msg} err={err} />
      <SavedCopyNotice savedAt={q.savedAt} text={t(language, 'savedCopy')} />

      {trip ? (
        <>
          <Card>
            <View style={styles.rowBetween}>
              <Text style={styles.tripNo}>{trip.tripNumber}</Text>
              <StatusPill status={trip.status} />
            </View>
            <Text style={styles.route}>{trip.originCity} → {trip.destinationCity}</Text>
            <Text style={styles.meta}>{t(language, 'pickup')}: {trip.originAddress}</Text>
            <Text style={styles.meta}>{t(language, 'delivery')}: {trip.destinationAddress}</Text>
            <Text style={styles.meta}>{t(language, 'vehicle')}: {trip.vehicle?.registrationNumber || 'TBD'} ({trip.vehicle?.vehicleType || ''})</Text>
            {trip.operationalInstructions ? <Text style={styles.instr}>{t(language, 'instructions')}: {trip.operationalInstructions}</Text> : null}
            <PrimaryButton label={t(language, 'navigateMaps')} variant="secondary" onPress={openMaps} />
          </Card>

          {['PLANNED', 'VEHICLE_ALLOCATED'].includes(trip.status) ? (
            <Card>
              <Text style={styles.secTitle}>{t(language, 'assignmentResponse')}</Text>
              {accepted ? <Text style={styles.accepted}>{t(language, 'assignmentAccepted')}</Text> : <>
              <PrimaryButton label={t(language, 'acceptTrip')} onPress={() => sendAck('ACCEPTED')} disabled={busy} />
              <PrimaryButton label={t(language, 'acknowledgeTrip')} variant="secondary" onPress={() => sendAck('ACKNOWLEDGED')} disabled={busy} />
              </>}
              {!showReject ? (
                <PrimaryButton label={t(language, 'rejectTrip')} variant="danger" onPress={() => setShowReject(true)} />
              ) : (
                <>
                  <Field label={t(language, 'rejectTrip')} placeholder={t(language, 'rejectReasonPlaceholder')} value={rejectReason} onChangeText={setRejectReason} />
                  <PrimaryButton label={t(language, 'confirmRejection')} variant="danger" onPress={() => sendAck('REJECTED')} disabled={busy} />
                </>
              )}
            </Card>
          ) : null}

          {onTheRoad || isTrackingThis ? (
            <Card>
              <Text style={styles.secTitle}>{t(language, 'gpsPermissionTitle')}</Text>
              <Text style={styles.meta}>{t(language, 'gpsPermissionBody')}</Text>
              <TrackingStatusView />
              <PrimaryButton
                label={isTrackingThis && !needsRestart ? t(language, 'stopGpsTracking') : t(language, 'startGpsTracking')}
                variant={isTrackingThis && !needsRestart ? 'danger' : 'primary'}
                onPress={toggleGps}
                disabled={busy}
              />
            </Card>
          ) : null}

          <Card>
            <Text style={styles.secTitle}>{t(language, 'tripSteps')}</Text>
            {loading ? <Text style={styles.meta}>{t(language, 'dispatchGateNotice')}</Text> : null}
            {loading ? <PrimaryButton label={t(language, 'arrivedPickup')} variant="secondary" onPress={() => sendEvent('ARRIVED_AT_PICKUP', trip.originAddress || trip.originCity)} disabled={busy} /> : null}
            {loading ? <PrimaryButton label={t(language, 'loadingConfirm')} variant="secondary" onPress={() => router.push(`/trip/loading?tripId=${trip.id}`)} /> : null}
            {onTheRoad ? <PrimaryButton label={t(language, 'startJourney')} onPress={() => sendEvent('JOURNEY_STARTED', `${trip.originCity} Departure`)} disabled={busy} /> : null}
            {onTheRoad ? <PrimaryButton label={t(language, 'arrivedDelivery')} variant="secondary" onPress={() => sendEvent('ARRIVED_AT_DELIVERY', trip.destinationAddress || trip.destinationCity)} disabled={busy} /> : null}
            {onTheRoad ? <PrimaryButton label={t(language, 'confirmDelivery')} onPress={() => router.push(`/trip/delivery?tripId=${trip.id}`)} /> : null}
            {!loading ? <PrimaryButton label={t(language, 'capturePod')} variant="secondary" onPress={() => router.push(`/trip/pod?tripId=${trip.id}`)} /> : null}
            {onTheRoad ? <PrimaryButton label={t(language, 'requestCompletion')} variant="secondary" onPress={() => sendEvent('COMPLETION_REQUESTED', trip.destinationCity)} disabled={busy} /> : null}
            <PrimaryButton label={t(language, 'reportIncident')} variant="danger" onPress={() => router.push(`/incident/new?tripId=${trip.id}`)} />
          </Card>

          <Card>
            <Text style={styles.secTitle}>{t(language, 'consignments')} ({trip.consignments?.length || 0})</Text>
            {(trip.consignments || []).map((leg: any) => (
              <View key={leg.id} style={styles.cnRow}>
                <Text style={styles.cnTitle}>{leg.consignment?.consignmentNumber} · {leg.consignment?.goodsDescription}</Text>
                <Text style={styles.meta}>
                  {leg.plannedPackages} {t(language, 'pkgs')} · {leg.consignment?.actualWeight} kg · {t(language, 'consignee')}: {leg.consignment?.consigneeName} ({leg.consignment?.consigneePhone || '—'})
                </Text>
                {leg.consignment?.lorryReceipts?.[0] ? (
                  <Text style={styles.meta}>LR: {leg.consignment.lorryReceipts[0].lrNumber} ({leg.consignment.lorryReceipts[0].status})</Text>
                ) : null}
              </View>
            ))}
          </Card>
        </>
      ) : (
        <Card><Text style={styles.meta}>{q.error ? (q.error as Error).message : t(language, 'loading')}</Text>
          {q.error ? <PrimaryButton label={t(language, 'retry')} variant="secondary" onPress={() => void q.refetch()} /> : null}
        </Card>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.bg },
  content: { padding: SPACING.md },
  rowBetween: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, justifyContent: 'space-between', alignItems: 'center' },
  tripNo: { fontSize: 18, fontWeight: '800', color: COLORS.navy },
  route: { fontSize: 15, fontWeight: '700', color: COLORS.text, marginTop: 4 },
  secTitle: { fontSize: 15, fontWeight: '800', color: COLORS.navy, marginBottom: 6 },
  meta: { fontSize: 13, color: COLORS.textMuted, marginTop: 3 },
  accepted: { fontSize: 14, fontWeight: '700', color: COLORS.success, marginBottom: 6 },
  instr: { fontSize: 13, color: COLORS.warning, marginTop: 6, fontWeight: '600' },
  cnRow: { paddingVertical: 8, borderBottomWidth: 1, borderColor: COLORS.bg },
  cnTitle: { fontSize: 14, fontWeight: '700', color: COLORS.navy }
});
