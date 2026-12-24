import React, { useEffect, useState } from 'react';
import { Download, Plus, Wallet, X } from 'lucide-react';
import { api } from '../api';
import { fmtDate, fmtMoney, Me, Row, StatusBadge } from '../phase2/shared';

export function DriverFinancePage({ me, branchId, mode }: { me: Me; branchId: string; mode: 'advances' | 'settlements' }) {
  const [items, setItems] = useState<Row[]>([]);
  const [trips, setTrips] = useState<Row[]>([]);
  const [accounts, setAccounts] = useState<Row[]>([]);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<Row>({});
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const canWriteAdv = me.permissions.includes('advances.write');
  const canApproveAdv = me.permissions.includes('advances.approve');
  const canDisburse = me.permissions.includes('advances.disburse');
  const canWriteSet = me.permissions.includes('settlements.write');
  const canApproveSet = me.permissions.includes('settlements.approve');

  const refresh = () => {
    const qp = branchId ? `?branchId=${branchId}` : '';
    const path = mode === 'advances' ? '/driver-advances' + qp : '/driver-settlements' + qp;
    api(path).then(d => { setItems(d.items || []); setError(''); }).catch(e => setError(e.message));
  };

  useEffect(refresh, [mode, branchId]);
  useEffect(() => {
    Promise.all([
      api('/trips?limit=100').catch(() => ({ items: [] })),
      api('/ledger/cash-bank').catch(() => [])
    ]).then(([t, acc]) => { setTrips(t.items || []); setAccounts(Array.isArray(acc) ? acc : []); });
  }, []);

  async function saveAdvance(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const row = await api('/driver-advances', {
        method: 'POST',
        body: JSON.stringify({ tripId: form.tripId, requestedAmount: String(form.requestedAmount), paymentMethod: form.paymentMethod || 'CASH', cashBankAccountId: form.cashBankAccountId || null, notes: form.notes || null })
      });
      setCreating(false);
      setNotice(`Driver advance ${row.advanceNumber} requested`);
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function approveAdvance(id: string) {
    try {
      await api(`/driver-advances/${id}/approve`, { method: 'PATCH', body: JSON.stringify({ approve: true }) });
      setNotice('Driver advance approved');
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function disburseAdvance(id: string) {
    try {
      await api(`/driver-advances/${id}/disburse`, {
        method: 'POST',
        headers: { 'Idempotency-Key': `ui-disb-${id}` },
        body: JSON.stringify({ cashBankAccountId: accounts[0]?.id || null })
      });
      setNotice('Advance disbursed and posted to Driver Advances Receivable');
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function createSettlement(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const row = await api('/driver-settlements', { method: 'POST', body: JSON.stringify({ tripId: form.tripId, notes: form.notes || null }) });
      setCreating(false);
      setNotice(`Driver settlement ${row.settlementNumber} prepared (Net: INR ${Number(row.netBalance).toFixed(2)})`);
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function approveSettlement(id: string) {
    try {
      await api(`/driver-settlements/${id}/approve`, { method: 'PATCH' });
      setNotice('Driver settlement approved');
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function settleBalance(st: Row) {
    const out = Number(st.outstandingBalance);
    if (out === 0) return;
    const type = out > 0 ? 'CASH_RETURNED' : 'REIMBURSEMENT_PAID';
    const amt = Math.abs(out).toFixed(2);
    if (!confirm(`Record ${type.replaceAll('_', ' ')} of INR ${amt} for ${st.settlementNumber}?`)) return;
    try {
      await api(`/driver-settlements/${st.id}/transactions`, {
        method: 'POST',
        headers: { 'Idempotency-Key': `ui-settx-${st.id}-${Date.now()}` },
        body: JSON.stringify({ transactionType: type, amount: amt, paymentMethod: 'CASH', cashBankAccountId: accounts[0]?.id || null })
      });
      setNotice(`Recorded ${type.replaceAll('_', ' ')} of INR ${amt}`);
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <>
      <div className="flex flex-wrap justify-between gap-4 items-center mb-6">
        <div>
          <div className="text-sm text-slate-500">Finance & Accounts / {mode === 'advances' ? 'Driver Advances' : 'Driver Settlements'}</div>
          <h1 className="text-3xl font-bold text-navy-950 mt-1">{mode === 'advances' ? 'Driver Advances' : 'Driver Settlements'}</h1>
          <p className="text-slate-500 mt-1">{mode === 'advances' ? 'Request, approve and disburse trip advances tracked as receivables (never double-counted as trip expense).' : 'Reconcile disbursed advances against approved driver-paid expenses and settle recoverable or reimbursable balances.'}</p>
        </div>
        {(mode === 'advances' ? canWriteAdv : canWriteSet) && (
          <button className="btn btn-primary" onClick={() => { setCreating(true); setForm({ tripId: trips[0]?.id || '', paymentMethod: 'CASH' }); }}>
            <Plus size={18} /> {mode === 'advances' ? 'Request Advance' : 'Prepare Settlement'}
          </button>
        )}
      </div>

      {notice && <div role="status" className="bg-green-50 text-green-800 rounded p-3 mb-4">{notice}</div>}
      {error && <div role="alert" className="bg-red-50 text-red-700 rounded p-3 mb-4">{error}</div>}

      <div className="card overflow-hidden">
        {items.length === 0 ? (
          <div className="p-12 text-center"><div className="mx-auto w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center mb-3"><Wallet size={22} /></div><div className="font-semibold">No {mode} recorded yet</div></div>
        ) : mode === 'advances' ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500"><tr><th className="text-left p-4">Advance #</th><th className="text-left p-4">Trip / Driver</th><th className="text-left p-4">Requested / Disbursed</th><th className="text-left p-4">Status</th><th className="text-right p-4">Actions</th></tr></thead>
              <tbody>
                {items.map(a => (
                  <tr key={a.id} className="border-t hover:bg-slate-50">
                    <td className="p-4 font-semibold">{a.advanceNumber}<div className="text-xs text-slate-400">{fmtDate(a.paymentDate || a.createdAt)}</div></td>
                    <td className="p-4">{a.trip?.tripNumber}<div className="text-xs text-slate-500">{a.driver?.name}</div></td>
                    <td className="p-4">{fmtMoney(a.requestedAmount)} / <strong>{fmtMoney(a.disbursedAmount)}</strong></td>
                    <td className="p-4"><StatusBadge status={a.status} /></td>
                    <td className="p-4 text-right space-x-2">
                      {canApproveAdv && a.status === 'REQUESTED' && <button className="text-green-700 font-semibold" onClick={() => approveAdvance(a.id)}>Approve</button>}
                      {canDisburse && a.status === 'APPROVED' && <button className="text-navy-700 font-semibold" onClick={() => disburseAdvance(a.id)}>Disburse</button>}
                      <a className="text-slate-600 text-xs inline-flex items-center gap-1" href={`/api/driver-advances/${a.id}/pdf`} target="_blank" rel="noreferrer"><Download size={13} /> Voucher</a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500"><tr><th className="text-left p-4">Settlement #</th><th className="text-left p-4">Trip / Driver</th><th className="text-left p-4">Advances vs Expenses</th><th className="text-left p-4">Outstanding</th><th className="text-left p-4">Status</th><th className="text-right p-4">Actions</th></tr></thead>
              <tbody>
                {items.map(s => (
                  <tr key={s.id} className="border-t hover:bg-slate-50">
                    <td className="p-4 font-semibold">{s.settlementNumber}</td>
                    <td className="p-4">{s.trip?.tripNumber}<div className="text-xs text-slate-500">{s.driver?.name}</div></td>
                    <td className="p-4">Adv {fmtMoney(s.totalAdvancesDisbursed)} · Exp {fmtMoney(s.totalApprovedExpenses)}</td>
                    <td className="p-4 font-semibold">{fmtMoney(s.outstandingBalance)} <span className="text-xs font-normal text-slate-500">{Number(s.outstandingBalance) > 0 ? '(Recoverable)' : Number(s.outstandingBalance) < 0 ? '(Reimbursable)' : '(Balanced)'}</span></td>
                    <td className="p-4"><StatusBadge status={s.status} /></td>
                    <td className="p-4 text-right space-x-2">
                      {canApproveSet && s.status === 'DRAFT' && <button className="text-green-700 font-semibold" onClick={() => approveSettlement(s.id)}>Approve</button>}
                      {canWriteSet && ['APPROVED', 'PARTIALLY_SETTLED'].includes(s.status) && Number(s.outstandingBalance) !== 0 && <button className="text-navy-700 font-semibold" onClick={() => settleBalance(s)}>Settle Balance</button>}
                      <a className="text-slate-600 text-xs inline-flex items-center gap-1" href={`/api/driver-settlements/${s.id}/pdf`} target="_blank" rel="noreferrer"><Download size={13} /> PDF</a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {creating && (
        <div className="fixed inset-0 bg-navy-950/50 z-30 flex justify-end" onMouseDown={e => { if (e.target === e.currentTarget) setCreating(false); }}>
          <form onSubmit={mode === 'advances' ? saveAdvance : createSettlement} className="bg-white w-full max-w-lg h-full overflow-y-auto p-6 space-y-4">
            <div className="flex justify-between items-center border-b pb-4"><h2 className="text-xl font-bold">{mode === 'advances' ? 'Request Driver Advance' : 'Prepare Driver Settlement'}</h2><button type="button" onClick={() => setCreating(false)}><X size={20} /></button></div>
            <label className="block text-sm font-medium">Trip *
              <select required className="field mt-1" value={form.tripId || ''} onChange={e => setForm({ ...form, tripId: e.target.value })}>
                <option value="">Select trip…</option>
                {trips.map(t => <option key={t.id} value={t.id}>{t.tripNumber} · {t.driver?.name || 'No driver'}</option>)}
              </select>
            </label>
            {mode === 'advances' && (
              <>
                <label className="block text-sm font-medium">Requested Amount (INR) *<input type="number" step="0.01" required className="field mt-1" value={form.requestedAmount || ''} onChange={e => setForm({ ...form, requestedAmount: e.target.value })} /></label>
                <label className="block text-sm font-medium">Payment Method<select className="field mt-1" value={form.paymentMethod || 'CASH'} onChange={e => setForm({ ...form, paymentMethod: e.target.value })}>{['CASH', 'BANK_TRANSFER', 'UPI', 'FUEL_CARD'].map(m => <option key={m} value={m}>{m.replaceAll('_', ' ')}</option>)}</select></label>
              </>
            )}
            <label className="block text-sm font-medium">Notes<input className="field mt-1" value={form.notes || ''} onChange={e => setForm({ ...form, notes: e.target.value })} /></label>
            <div className="flex gap-3 pt-2"><button className="btn btn-primary">{mode === 'advances' ? 'Submit Request' : 'Generate Settlement'}</button><button type="button" className="btn btn-secondary" onClick={() => setCreating(false)}>Cancel</button></div>
          </form>
        </div>
      )}
    </>
  );
}
