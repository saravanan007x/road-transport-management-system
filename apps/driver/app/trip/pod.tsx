import React, { useState } from 'react';
import { Image, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import { useQuery } from '@tanstack/react-query';
import { useDriverStore } from '../../src/store/useDriverStore';
import { t } from '../../src/i18n';
import { driverApi, uploadDriverDocument } from '../../src/services/apiClient';
import { Card, PrimaryButton, SafetyBanner, StatusPill } from '../../src/components/Ui';
import { COLORS, SPACING } from '../../src/theme';

export default function PodCaptureScreen() {
  const { tripId, deliveryId } = useLocalSearchParams<{ tripId: string; deliveryId?: string }>();
  const language = useDriverStore(s => s.language);
  const [selectedDeliveryId, setSelectedDeliveryId] = useState(deliveryId || '');
  const [picked, setPicked] = useState<{ uri: string; fileName: string; mimeType: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const q = useQuery({ queryKey: ['driver-trip', tripId], queryFn: () => driverApi(`/driver/trips/${tripId}`), enabled: Boolean(tripId) });
  const deliveries = q.data?.deliveries || [];
  const targetId = selectedDeliveryId || deliveries[0]?.id || '';

  async function takePhoto() {
    setErr('');
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) { setErr('Camera permission is required to photograph POD documents.'); return; }
    const res = await ImagePicker.launchCameraAsync({ quality: 0.7, mediaTypes: ['images'] });
    if (!res.canceled && res.assets[0]) {
      const a = res.assets[0];
      setPicked({ uri: a.uri, fileName: a.fileName || `pod-${Date.now()}.jpg`, mimeType: a.mimeType || 'image/jpeg' });
    }
  }

  async function pickGallery() {
    setErr('');
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) { setErr('Gallery permission is required to choose a POD image.'); return; }
    const res = await ImagePicker.launchImageLibraryAsync({ quality: 0.7, mediaTypes: ['images'] });
    if (!res.canceled && res.assets[0]) {
      const a = res.assets[0];
      setPicked({ uri: a.uri, fileName: a.fileName || `pod-${Date.now()}.jpg`, mimeType: a.mimeType || 'image/jpeg' });
    }
  }

  async function upload() {
    if (!targetId || !picked) { setErr('Select a delivery and capture/choose a POD photo first.'); return; }
    setUploading(true);
    setErr('');
    try {
      const doc = await uploadDriverDocument({
        kind: 'delivery',
        recordId: targetId,
        type: 'SIGNED_LR_POD',
        uri: picked.uri,
        fileName: picked.fileName,
        mimeType: picked.mimeType
      });
      setPicked(null);
      setMsg(doc.quarantined
        ? `Uploaded but QUARANTINED (${doc.quarantineReason || doc.scanStatus}). Contact transport office.`
        : `POD uploaded (${doc.scanStatus}). Status: Pending Office Verification.`);
      void q.refetch();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <SafetyBanner text={t(language, 'safetyBanner')} />
      {msg ? <View style={styles.okBox}><Text style={styles.okText}>{msg}</Text></View> : null}
      {err ? <View style={styles.errBox}><Text style={styles.errText}>{err}</Text></View> : null}

      <Card>
        <Text style={styles.title}>{t(language, 'podTitle')}</Text>
        <Text style={styles.meta}>{t(language, 'podVerificationNotice')}</Text>

        {deliveries.map((d: any) => (
          <View key={d.id} style={styles.delRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.delTitle}>{d.deliveryNumber} · {d.recipientName}</Text>
              <Text style={styles.meta}>Outcome: {d.outcome} · {d.acceptedPackages} pkgs</Text>
              {d.podReviewNotes ? <Text style={{ color: COLORS.danger, fontSize: 12 }}>Office note: {d.podReviewNotes}</Text> : null}
            </View>
            <StatusPill status={d.podStatus} />
          </View>
        ))}

        {deliveries.length === 0 ? <Text style={styles.meta}>Record a delivery confirmation first before uploading POD.</Text> : null}

        <View style={{ marginTop: 12 }}>
          <PrimaryButton label={t(language, 'podTakePhoto')} onPress={takePhoto} />
          <PrimaryButton label={t(language, 'podChooseGallery')} variant="secondary" onPress={pickGallery} />
        </View>

        {picked ? (
          <View style={{ marginTop: 12 }}>
            <Image source={{ uri: picked.uri }} style={styles.preview} resizeMode="contain" />
            <PrimaryButton label={uploading ? 'Uploading…' : t(language, 'podUploadButton')} onPress={upload} disabled={uploading} />
          </View>
        ) : null}
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.bg },
  content: { padding: SPACING.md },
  title: { fontSize: 18, fontWeight: '800', color: COLORS.navy, marginBottom: 6 },
  meta: { fontSize: 12, color: COLORS.textMuted, marginTop: 2 },
  delRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, borderBottomWidth: 1, borderColor: COLORS.border, gap: 8 },
  delTitle: { fontSize: 14, fontWeight: '700', color: COLORS.text },
  preview: { width: '100%', height: 220, borderRadius: 8, backgroundColor: '#000', marginBottom: 10 },
  okBox: { backgroundColor: COLORS.successBg, padding: 10, borderRadius: 8, marginBottom: 10 },
  okText: { color: COLORS.success, fontSize: 13, fontWeight: '600' },
  errBox: { backgroundColor: COLORS.dangerBg, padding: 10, borderRadius: 8, marginBottom: 10 },
  errText: { color: COLORS.danger, fontSize: 13, fontWeight: '600' }
});
