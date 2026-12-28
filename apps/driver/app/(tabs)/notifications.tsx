import React from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { driverApi } from '../../src/services/apiClient';
import { useDriverQuery } from '../../src/services/useDriverQuery';
import { useSubmission } from '../../src/services/useSubmission';
import { t } from '../../src/i18n';
import { useDriverStore } from '../../src/store/useDriverStore';
import { Card, Notices, PrimaryButton, SavedCopyNotice, StatusPill } from '../../src/components/Ui';
import { COLORS, SPACING } from '../../src/theme';

export default function DriverNotificationsScreen() {
  const language = useDriverStore(s => s.language);
  const { busy, err, run } = useSubmission();
  const q = useDriverQuery('/driver/notifications');

  async function markRead(id: string) {
    await run(() => driverApi(`/driver/notifications/${id}/read`, { method: 'PATCH' }));
    void q.refetch();
  }

  async function markAll() {
    await run(() => driverApi('/driver/notifications/read-all', { method: 'POST' }));
    void q.refetch();
  }

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={q.refetch} />}
    >
      <Notices err={err || ((q.error as Error | null)?.message ?? '')} />
      <SavedCopyNotice savedAt={q.savedAt} text={t(language, 'savedCopy')} />
      {(q.data?.unreadCount ?? 0) > 0 ? (
        <PrimaryButton label={`Mark All Read (${q.data.unreadCount})`} variant="secondary" onPress={markAll} disabled={busy} />
      ) : null}

      {!q.data ? null : q.data.items.length === 0 ? (
        <Card><Text style={styles.muted}>{t(language, 'noNotifications')}</Text></Card>
      ) : (
        (q.data?.items || []).map((n: any) => (
          <Pressable key={n.id} onPress={() => !n.isRead && markRead(n.id)}>
            <Card style={!n.isRead ? { borderColor: COLORS.blue, backgroundColor: COLORS.infoBg } : undefined}>
              <View style={styles.rowBetween}>
                <Text style={styles.title}>{n.title}</Text>
                <StatusPill status={n.severity || 'INFO'} />
              </View>
              <Text style={styles.body}>{n.message}</Text>
              <Text style={styles.muted}>{new Date(n.createdAt).toLocaleString('en-IN')} · {n.isRead ? 'Read' : 'Tap to mark read'}</Text>
            </Card>
          </Pressable>
        ))
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.bg },
  content: { padding: SPACING.md },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  title: { fontSize: 15, fontWeight: '800', color: COLORS.navy, flex: 1 },
  body: { fontSize: 13, color: COLORS.text, marginTop: 4 },
  muted: { fontSize: 11, color: COLORS.textMuted, marginTop: 6 }
});
