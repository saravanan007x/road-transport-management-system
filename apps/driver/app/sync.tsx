import React, { useEffect, useState } from 'react';
import { Alert, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useDriverStore } from '../src/store/useDriverStore';
import { t } from '../src/i18n';
import { countPendingQueueItems, listQueueOperations, removeQueueItem } from '../src/offline/database';
import { runOfflineSync } from '../src/offline/syncEngine';
import { listUploads, QueuedUpload, removeUpload, removeUploadsOf } from '../src/offline/uploads';
import { QueuedOperation } from '../src/offline/syncUtils';
import { Card, PrimaryButton, StatusPill } from '../src/components/Ui';
import { COLORS, SPACING } from '../src/theme';

export default function SyncCenterScreen() {
  const { language, setSyncStatus } = useDriverStore();
  const [items, setItems] = useState<QueuedOperation[]>([]);
  const [photos, setPhotos] = useState<QueuedUpload[]>([]);
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState('');

  async function load() {
    const ops = await listQueueOperations().catch(() => []);
    setItems(ops);
    setPhotos(await listUploads().catch(() => []));
    setSyncStatus(await countPendingQueueItems().catch(() => 0));
  }

  useEffect(() => { void load(); }, []);

  async function syncNow() {
    setBusy(true);
    setSummary('');
    try {
      const res = await runOfflineSync(true);
      setSummary(`Synced: ${res.applied} applied, ${res.gpsUploaded} GPS points, ${res.photosUploaded} photos, ${res.duplicates} duplicates, ${res.conflicts} conflicts, ${res.deferred} deferred.`);
      await load();
      setSyncStatus(await countPendingQueueItems().catch(() => 0), res.syncedAt ?? undefined);
    } finally {
      setBusy(false);
    }
  }

  /** Refused records stay until the driver has read why and removes them. */
  function confirmRemove(remove: () => Promise<void>) {
    Alert.alert(t(language, 'removeRefusedTitle'), t(language, 'removeRefusedBody'), [
      { text: t(language, 'cancel'), style: 'cancel' },
      { text: t(language, 'removeRefused'), style: 'destructive', onPress: () => void remove().then(load) }
    ]);
  }

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={busy} onRefresh={load} />}
    >
      <Card>
        <Text style={styles.title}>{t(language, 'syncCenterTitle')}</Text>
        {summary ? <Text style={styles.summary}>{summary}</Text> : null}
        <PrimaryButton label={busy ? 'Syncing…' : t(language, 'syncNowButton')} onPress={syncNow} disabled={busy} />
      </Card>

      {photos.map(p => (
        <Card key={p.id}>
          <View style={styles.rowBetween}>
            <Text style={styles.opType}>{t(language, 'photoLabel')}: {p.documentType.replaceAll('_', ' ')}</Text>
            <StatusPill status={p.status} />
          </View>
          <Text style={styles.meta}>Captured: {new Date(p.createdAt).toLocaleString('en-IN')} · Retries: {p.retryCount}</Text>
          {p.lastError ? <Text style={styles.errText}>{p.lastError}</Text> : null}
          {p.status === 'CONFLICT' ? <PrimaryButton label={t(language, 'removeRefused')} variant="secondary" onPress={() => confirmRemove(() => removeUpload(p.id))} /> : null}
        </Card>
      ))}

      {items.length === 0 && photos.length === 0 ? (
        <Card><Text style={styles.meta}>{t(language, 'noPendingSync')}</Text></Card>
      ) : (
        items.map(op => (
          <Card key={op.clientOperationId}>
            <View style={styles.rowBetween}>
              <Text style={styles.opType}>{op.operationType.replaceAll('_', ' ')}</Text>
              <StatusPill status={op.status} />
            </View>
            <Text style={styles.meta}>ID: {op.clientOperationId.slice(0, 12)}… · Retries: {op.retryCount}</Text>
            <Text style={styles.meta}>Captured: {new Date(op.deviceTimestamp).toLocaleString('en-IN')}</Text>
            {op.lastError ? <Text style={styles.errText}>Error/Conflict: {op.lastError}</Text> : null}
            {op.status === 'CONFLICT' ? <PrimaryButton label={t(language, 'removeRefused')} variant="secondary" onPress={() => confirmRemove(async () => { await removeUploadsOf(op.clientOperationId); await removeQueueItem(op.clientOperationId); })} /> : null}
          </Card>
        ))
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.bg },
  content: { padding: SPACING.md },
  title: { fontSize: 18, fontWeight: '800', color: COLORS.navy, marginBottom: 8 },
  summary: { fontSize: 13, color: COLORS.success, fontWeight: '600', marginBottom: 8 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  opType: { fontSize: 14, fontWeight: '700', color: COLORS.navy },
  meta: { fontSize: 12, color: COLORS.textMuted, marginTop: 3 },
  errText: { fontSize: 12, color: COLORS.danger, marginTop: 4, fontWeight: '600' }
});
