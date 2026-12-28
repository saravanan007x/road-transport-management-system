import React, { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useDriverStore } from '../../src/store/useDriverStore';
import { t } from '../../src/i18n';
import { label, rupees } from '../../src/i18n/labels';
import { driverApi } from '../../src/services/apiClient';
import { useDriverQuery } from '../../src/services/useDriverQuery';
import { useSubmission } from '../../src/services/useSubmission';
import { Card, Notices, PrimaryButton, SavedCopyNotice, StatusPill } from '../../src/components/Ui';
import { COLORS, SPACING } from '../../src/theme';

export default function DriverExpensesAndFinanceScreen() {
  const router = useRouter();
  const language = useDriverStore(s => s.language);
  const [tab, setTab] = useState<'expenses' | 'finance'>('expenses');
  const { busy, msg, err, setMsg, run } = useSubmission();

  const expQ = useDriverQuery('/driver/expenses');
  const finQ = useDriverQuery('/driver/finance');

  async function respondSettlement(id: string, action: 'ACKNOWLEDGE' | 'CLARIFICATION_REQUESTED') {
    await run(async () => {
      await driverApi(`/driver/settlements/${id}/respond`, {
        method: 'POST',
        body: JSON.stringify({ action, notes: action === 'ACKNOWLEDGE' ? 'Acknowledged in driver app' : 'Please clarify settlement calculation' })
      });
      setMsg(action === 'ACKNOWLEDGE' ? 'Settlement acknowledged' : 'Clarification request sent to finance office');
    });
    void finQ.refetch();
  }

  return (
    <View style={styles.screen}>
      <View style={styles.tabRow}>
        <Pressable style={[styles.tabBtn, tab === 'expenses' && styles.tabBtnActive]} onPress={() => setTab('expenses')}>
          <Text style={[styles.tabTxt, tab === 'expenses' && styles.tabTxtActive]}>{t(language, 'expensesTitle')}</Text>
        </Pressable>
        <Pressable style={[styles.tabBtn, tab === 'finance' && styles.tabBtnActive]} onPress={() => setTab('finance')}>
          <Text style={[styles.tabTxt, tab === 'finance' && styles.tabTxtActive]}>{t(language, 'advancesAndSettlements')}</Text>
        </Pressable>
      </View>

      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={expQ.isRefetching || finQ.isRefetching} onRefresh={() => { void expQ.refetch(); void finQ.refetch(); }} />}
      >
        <Notices msg={msg} err={err || (((tab === 'expenses' ? expQ.error : finQ.error) as Error | null)?.message ?? '')} />
        <SavedCopyNotice savedAt={tab === 'expenses' ? expQ.savedAt : finQ.savedAt} text={t(language, 'savedCopy')} />

        {tab === 'expenses' ? (
          <>
            <View style={{ flexDirection: 'row', gap: 8, marginBottom: 12 }}>
              <View style={{ flex: 1 }}><PrimaryButton label={t(language, 'addExpense')} onPress={() => router.push('/expense/new')} /></View>
              <View style={{ flex: 1 }}><PrimaryButton label={t(language, 'addFuel')} variant="secondary" onPress={() => router.push('/expense/new?fuel=1')} /></View>
            </View>
            {!expQ.data ? null : expQ.data.items.length === 0 ? (
              <Card><Text style={styles.muted}>{t(language, 'noExpenses')}</Text></Card>
            ) : (
              expQ.data.items.map((e: any) => (
                <Card key={e.id}>
                  <View style={styles.rowBetween}>
                    <Text style={styles.title}>{label(language, e.category)}</Text>
                    <StatusPill status={e.status} />
                  </View>
                  <Text style={styles.amount}>{rupees(e.totalAmount)}</Text>
                  <Text style={styles.muted}>{e.trip?.tripNumber || ''} · {new Date(e.expenseDate).toLocaleDateString('en-IN')}</Text>
                  {e.fuelStation ? <Text style={styles.muted}>Station: {e.fuelStation} · Odo: {e.odometerReading ?? '—'} km</Text> : null}
                  {e.rejectionReason ? <Text style={{ color: COLORS.danger, fontSize: 12, marginTop: 4 }}>Rejected: {e.rejectionReason}</Text> : null}
                </Card>
              ))
            )}
          </>
        ) : (
          <>
            <PrimaryButton label={t(language, 'requestAdvanceTitle')} onPress={() => router.push('/expense/advance')} />
            <Card>
              <View style={styles.finRow}><Text style={styles.muted}>{t(language, 'advancesDisbursed')}</Text><Text style={styles.finVal}>{rupees(finQ.data?.summary?.totalAdvancesDisbursed)}</Text></View>
              <View style={styles.finRow}><Text style={styles.muted}>{t(language, 'approvedDriverExpenses')}</Text><Text style={styles.finVal}>{rupees(finQ.data?.summary?.totalApprovedDriverExpenses)}</Text></View>
              <View style={styles.finRow}><Text style={styles.muted}>{t(language, 'recoverableBalance')}</Text><Text style={styles.finVal}>{rupees(finQ.data?.summary?.openRecoverableFromDriver)}</Text></View>
              <View style={styles.finRow}><Text style={styles.muted}>{t(language, 'reimbursableBalance')}</Text><Text style={styles.finVal}>{rupees(finQ.data?.summary?.openReimbursableToDriver)}</Text></View>
            </Card>

            <Text style={styles.subhead}>{t(language, 'tripAdvances')}</Text>
            {(finQ.data?.advances || []).map((a: any) => (
              <Card key={a.id}>
                <View style={styles.rowBetween}>
                  <Text style={styles.title}>{a.advanceNumber}</Text>
                  <StatusPill status={a.status} />
                </View>
                <Text style={styles.muted}>Trip {a.trip?.tripNumber} · Requested: {rupees(a.requestedAmount)} · Disbursed: {rupees(a.disbursedAmount)}</Text>
              </Card>
            ))}

            <Text style={styles.subhead}>{t(language, 'settlements')}</Text>
            {(finQ.data?.settlements || []).map((s: any) => (
              <Card key={s.id}>
                <View style={styles.rowBetween}>
                  <Text style={styles.title}>{s.settlementNumber}</Text>
                  <StatusPill status={s.status} />
                </View>
                <Text style={styles.muted}>Trip {s.trip?.tripNumber} · Net Balance: {rupees(s.netBalance)} · Settled: {rupees(s.settledAmount)}</Text>
                <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
                  <View style={{ flex: 1 }}><PrimaryButton label={t(language, 'acknowledgeSettlement')} variant="secondary" onPress={() => respondSettlement(s.id, 'ACKNOWLEDGE')} disabled={busy} /></View>
                  <View style={{ flex: 1 }}><PrimaryButton label={t(language, 'raiseClarification')} variant="secondary" onPress={() => respondSettlement(s.id, 'CLARIFICATION_REQUESTED')} disabled={busy} /></View>
                </View>
              </Card>
            ))}
          </>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.bg },
  tabRow: { flexDirection: 'row', backgroundColor: COLORS.surface, borderBottomWidth: 1, borderColor: COLORS.border },
  tabBtn: { flex: 1, paddingVertical: 14, alignItems: 'center', borderBottomWidth: 2, borderColor: 'transparent' },
  tabBtnActive: { borderColor: COLORS.navy },
  tabTxt: { fontSize: 13, fontWeight: '700', color: COLORS.textMuted },
  tabTxtActive: { color: COLORS.navy },
  content: { padding: SPACING.md },
  rowBetween: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, justifyContent: 'space-between', alignItems: 'center' },
  title: { fontSize: 15, fontWeight: '800', color: COLORS.navy },
  amount: { fontSize: 17, fontWeight: '800', color: COLORS.text, marginTop: 4 },
  muted: { fontSize: 12, color: COLORS.textMuted, marginTop: 3 },
  subhead: { fontSize: 14, fontWeight: '800', color: COLORS.navy, marginTop: 8, marginBottom: 8 },
  finRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 6, borderBottomWidth: 1, borderColor: COLORS.bg },
  finVal: { fontSize: 14, fontWeight: '800', color: COLORS.navy }
});
