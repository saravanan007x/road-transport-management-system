import React from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import { t } from '../i18n';
import { useDriverStore } from '../store/useDriverStore';
import { COLORS } from '../theme';
import { PrimaryButton } from './Ui';

/** Says what is really happening with trip location sharing, why, and what the driver can do about it. */
export function TrackingStatusView() {
  const { language, tracking } = useDriverStore();
  if (!tracking) return null;
  // Phone makers such as Xiaomi stop background apps unless the driver exempts them
  const openBatterySettings = () => void Linking.sendIntent('android.settings.IGNORE_BATTERY_OPTIMIZATION_SETTINGS').catch(() => Linking.openSettings());
  const { state, issue, permission, stopReason, lastFixAt, pendingPoints } = tracking;
  const active = state === 'ACTIVE_BACKGROUND' || state === 'ACTIVE_FOREGROUND';
  const stopped = state === 'STOPPED';
  const [bg, fg] = active ? [COLORS.successBg, COLORS.success] : stopped ? [COLORS.infoBg, COLORS.navy] : [COLORS.warningBg, COLORS.warning];
  const lines = [
    issue ? t(language, `gpsIssue_${issue}`) : null,
    stopped && stopReason ? t(language, `gpsStop_${stopReason}`) : null,
    lastFixAt && !stopped ? `${t(language, 'gpsLastFix')}: ${new Date(lastFixAt).toLocaleTimeString('en-IN')}` : null,
    pendingPoints > 0 ? `${t(language, 'gpsPendingPoints')}: ${pendingPoints}` : null,
    t(language, `gpsPermission_${permission}`)
  ].filter(Boolean);
  return (
    <View style={[styles.box, { backgroundColor: bg }]} accessibilityLiveRegion="polite">
      <Text style={[styles.title, { color: fg }]}>{t(language, `gpsState_${state}`)}</Text>
      {lines.map(line => <Text key={line} style={styles.line}>{line}</Text>)}
      {permission !== 'BACKGROUND' || issue === 'APPROXIMATE_ONLY' ? (
        <PrimaryButton label={t(language, 'gpsOpenSettings')} variant="secondary" onPress={() => void Linking.openSettings()} />
      ) : null}
      {tracking.tripId ? (
        <>
          <Text style={styles.line}>{t(language, 'gpsBatteryHint')}</Text>
          <PrimaryButton label={t(language, 'gpsBatterySettings')} variant="secondary" onPress={openBatterySettings} />
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderRadius: 8, padding: 10, marginBottom: 12, marginTop: 6 },
  title: { fontSize: 14, fontWeight: '800', marginBottom: 2 },
  line: { fontSize: 12, color: COLORS.text, marginTop: 2, lineHeight: 17 }
});
