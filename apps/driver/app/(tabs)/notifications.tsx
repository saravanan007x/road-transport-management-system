import React from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { driverApi } from '../../src/services/apiClient';
import { Card, PrimaryButton, StatusPill } from '../../src/components/Ui';
import { COLORS, SPACING } from '../../src/theme';

export default function DriverNotificationsScreen() {
  const q = useQuery({ queryKey: ['driver-notifications'], queryFn: () => driverApi('/driver/notifications') });

  async function markRead(id: string) {
    await driverApi(`/driver/notifications/${id}/read`, { method: 'PATCH' });
    void q.refetch();
  }

  async function markAll() {
    await driverApi('/driver/notifications/read-all', { method: 'POST' });
    void q.refetch();
  }

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={q.refetch} />}
    >
      {(q.data?.unreadCount ?? 0) > 0 ? (
        <PrimaryButton label={`Mark All Read (${q.data.unreadCount})`} variant="secondary" onPress={markAll} />
      ) : null}

      {(q.data?.items || []).length === 0 ? (
        <Card><Text style={styles.muted}>No driver notifications right now.</Text></Card>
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
