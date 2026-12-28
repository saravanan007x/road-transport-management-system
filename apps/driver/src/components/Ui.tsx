import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';
import { label } from '../i18n/labels';
import { useDriverStore } from '../store/useDriverStore';
import { COLORS, RADIUS, SPACING, TOUCH_MIN_HEIGHT } from '../theme';

export function SafetyBanner({ text }: { text: string }) {
  return (
    <View style={styles.safetyBanner} accessibilityRole="text">
      <Text style={styles.safetyText}>{text}</Text>
    </View>
  );
}

export function Card({ children, style }: { children: React.ReactNode; style?: any }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function StatusPill({ status }: { status: string }) {
  const language = useDriverStore(state => state.language);
  const s = (status || '').toUpperCase();
  const isGood = ['COMPLETED', 'DELIVERED', 'APPROVED', 'VERIFIED', 'DISBURSED', 'SETTLED', 'ACCEPTED', 'SENT', 'SYNCED', 'CLEAN'].includes(s);
  const isWarn = ['PENDING', 'PENDING_UPLOAD', 'PENDING_VERIFICATION', 'SUBMITTED', 'REQUESTED', 'PARTIAL', 'LOADING', 'ON_HOLD', 'WAITING_TO_SYNC'].includes(s);
  const isBad = ['REJECTED', 'CANCELLED', 'FAILED', 'REFUSED', 'INFECTED', 'QUARANTINED', 'CRITICAL', 'REFUSED_BY_OFFICE'].includes(s);
  const bg = isGood ? COLORS.successBg : isBad ? COLORS.dangerBg : isWarn ? COLORS.warningBg : COLORS.infoBg;
  const fg = isGood ? COLORS.success : isBad ? COLORS.danger : isWarn ? COLORS.warning : COLORS.navy;
  return (
    <View style={[styles.pill, { backgroundColor: bg }]}>
      <Text style={[styles.pillText, { color: fg }]}>{label(language, s)}</Text>
    </View>
  );
}

/** The result of the last action, read aloud by screen readers. */
export function Notices({ msg, err }: { msg?: string; err?: string }) {
  return (
    <>
      {msg ? <View style={[styles.notice, { backgroundColor: COLORS.successBg }]} accessibilityLiveRegion="polite"><Text style={[styles.noticeText, { color: COLORS.success }]}>{msg}</Text></View> : null}
      {err ? <View style={[styles.notice, { backgroundColor: COLORS.dangerBg }]} accessibilityLiveRegion="assertive"><Text style={[styles.noticeText, { color: COLORS.danger }]}>{err}</Text></View> : null}
    </>
  );
}

/** Never show saved information as if it were current. */
export function SavedCopyNotice({ savedAt, text }: { savedAt: number | null; text: string }) {
  if (!savedAt) return null;
  return <View style={[styles.notice, { backgroundColor: COLORS.warningBg }]}><Text style={[styles.noticeText, { color: COLORS.warning }]}>{text} {new Date(savedAt).toLocaleString('en-IN')}</Text></View>;
}

export function PrimaryButton({ label, onPress, disabled, variant = 'primary' }: { label: string; onPress: () => void; disabled?: boolean; variant?: 'primary' | 'secondary' | 'danger' }) {
  const bg = variant === 'primary' ? COLORS.navy : variant === 'danger' ? COLORS.danger : COLORS.surface;
  const fg = variant === 'secondary' ? COLORS.navy : '#FFFFFF';
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: Boolean(disabled) }}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: bg, borderWidth: variant === 'secondary' ? 1 : 0, borderColor: COLORS.border, opacity: disabled ? 0.5 : pressed ? 0.85 : 1 }
      ]}
    >
      <Text style={[styles.buttonText, { color: fg }]}>{label}</Text>
    </Pressable>
  );
}

export function Field({ label, revealLabels, ...props }: { label: string; revealLabels?: { show: string; hide: string } } & TextInputProps) {
  const [revealed, setRevealed] = useState(false);
  return (
    <View style={styles.fieldWrap}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput accessibilityLabel={label} placeholderTextColor={COLORS.textLight} style={styles.input} {...props} secureTextEntry={props.secureTextEntry && !revealed} />
      {revealLabels ? (
        <Pressable onPress={() => setRevealed(v => !v)} accessibilityRole="button" hitSlop={8} style={styles.reveal}>
          <Text style={styles.revealText}>{revealed ? revealLabels.hide : revealLabels.show}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  safetyBanner: {
    backgroundColor: COLORS.warningBg,
    borderColor: '#FCD34D',
    borderWidth: 1,
    borderRadius: RADIUS.sm,
    padding: SPACING.sm,
    marginBottom: SPACING.md
  },
  safetyText: { color: COLORS.warning, fontSize: 12, fontWeight: '600', lineHeight: 17 },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: SPACING.md,
    marginBottom: SPACING.md
  },
  pill: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: RADIUS.pill, alignSelf: 'flex-start' },
  pillText: { fontSize: 11, fontWeight: '700', letterSpacing: 0.3 },
  button: {
    minHeight: TOUCH_MIN_HEIGHT,
    borderRadius: RADIUS.sm,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: SPACING.md,
    marginVertical: 4
  },
  buttonText: { fontSize: 15, fontWeight: '700', textAlign: 'center', paddingVertical: 6 },
  notice: { padding: 10, borderRadius: 8, marginBottom: 10 },
  noticeText: { fontSize: 13, fontWeight: '600' },
  fieldWrap: { marginBottom: SPACING.md },
  reveal: { alignSelf: 'flex-end', paddingVertical: 8 },
  revealText: { fontSize: 13, fontWeight: '700', color: COLORS.blue },
  fieldLabel: { fontSize: 13, fontWeight: '600', color: COLORS.text, marginBottom: 6 },
  input: {
    minHeight: TOUCH_MIN_HEIGHT,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADIUS.sm,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    color: COLORS.text,
    backgroundColor: COLORS.surface
  }
});
