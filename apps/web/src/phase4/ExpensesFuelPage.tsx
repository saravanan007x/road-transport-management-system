import React, { useEffect, useState } from 'react';
import { Fuel, Plus, Receipt, Search, X } from 'lucide-react';
import { api } from '../api';
import { fmtDate, fmtMoney, Me, Row, StatusBadge } from '../phase2/shared';

const CATEGORIES = ['DIESEL', 'PETROL', 'CNG', 'TOLL', 'FASTAG', 'LOADING_UNLOADING', 'PARKING', 'DRIVER_ALLOWANCE', 'PERMIT', 'VEHICLE_REPAIR', 'ROUTE_EXPENSE', 'WEIGHBRIDGE', 'MISCELLANEOUS'];
const PAID_BY = ['DRIVER', 'COMPANY_CASH', 'COMPANY_BANK', 'FUEL_CARD', 'VENDOR'];

export function ExpensesFuelPage({ me, branchId, mode }: { me: Me; branchId: string; mode: 'expenses' | 'fuel' }) {
  const [items, setItems] = useState<Row[]>([]);
  const [fuelReport, setFuelReport] = useState<Row[]>([]);
  const [trips, setTrips] = useState<Row[]>([]);
  const [accounts, setAccounts] = useState<Row[]>([]);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<Row>({});
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const canWrite = me.permissions.includes('expenses.write');
  const canApprove = me.permissions.includes('expenses.approve');
  const canReverse = me.permissions.includes('expenses.reverse');

  const refresh = () => {
    const p = new URLSearchParams({ limit: '50' });
    if (mode === 'fuel') p.set('isFuel', 'true');
    if (q) p.set('q', q);
    if (status) p.set('status', status);
    if (branchId) p.set('branchId', branchId);
    api('/expenses?' + p).then(d => { setItems(d.items || []); setError(''); }).catch(e => setError(e.message));
    if (mode === 'fuel') api('/expenses/fuel-report').then(setFuelReport).catch(() => {});
  };

  useEffect(refresh, [mode, q, status, branchId]);
  useEffect(() => {
    Promise.all([
      api('/trips?limit=100').catch(() => ({ items: [] })),
      api('/ledger/cash-bank').catch(() => [])
    ]).then(([t, acc]) => { setTrips(t.items || []); setAccounts(Array.isArray(acc) ? acc : []); });
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const payload: Row = {
        tripId: form.tripId,
        category: form.category,
        isFuel: mode === 'fuel' || ['DIESEL', 'PETROL', 'CNG'].includes(form.category),
        isEstimate: Boolean(form.isEstimate),
        paidBy: form.paidBy,
        cashBankAccountId: form.cashBankAccountId || null,
        paymentMethod: form.paymentMethod || 'CASH',
        quantity: form.quantity ? String(form.quantity) : null,
        unitPrice: form.unitPrice ? String(form.unitPrice) : null,
        taxAmount: String(form.taxAmount || '0'),
        totalAmount: form.totalAmount ? String(form.totalAmount) : undefined,
        supplierName: form.supplierName || null,
        fuelStation: form.fuelStation || null,
        odometerReading: form.odometerReading ? Number(form.odometerReading) : null,
        receiptRef: form.receiptRef || null,
        notes: form.notes || null
      };
      const row = await api('/expenses', { method: 'POST', headers: { 'Idempotency-Key': `ui-exp-${Date.now()}` }, body: JSON.stringify(payload) });
      setCreating(false);
      setNotice(`Expense ${row.expenseNumber} recorded`);
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function approve(id: string) {
    setError('');
    try {
      await api(`/expenses/${id}/approve`, { method: 'PATCH', headers: { 'Idempotency-Key': `ui-exp-app-${id}` } });
      setNotice('Expense approved and posted to double-entry ledger');
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function reverse(id: string) {
    const reason = prompt('Enter mandatory reversal reason:');
    if (!reason?.trim()) return;
    try {
      await api(`/expenses/${id}/reverse`, { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) });
      setNotice('Expense reversed with offsetting journal entry');
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <>
      <div className="flex flex-wrap justify-between gap-4 items-center mb-6">
        <div>
          <div className="text-sm text-slate-500">Finance & Accounts / {mode === 'fuel' ? 'Fuel Management' : 'Trip Expenses'}</div>
          <h1 className="text-3xl font-bold text-navy-950 mt-1">{mode === 'fuel' ? 'Fuel Transactions & Efficiency' : 'Trip Expenses'}</h1>
          <p className="text-slate-500 mt-1">Record estimated and actual trip expenses, approve to post balanced ledger entries, and reconcile driver-paid costs without double counting.</p>
        </div>
        {canWrite && (
          <button className="btn btn-primary" onClick={() => { setCreating(true); setForm({ tripId: trips[0]?.id || '', category: mode === 'fuel' ? 'DIESEL' : 'TOLL', paidBy: 'DRIVER', paymentMethod: 'CASH', isEstimate: false, taxAmount: '0' }); }}>
            <Plus size={18} /> {mode === 'fuel' ? 'Record Fuel Fill' : 'Record Expense'}
          </button>
        )}
      </div>

      {notice && <div role="status" className="bg-green-50 text-green-800 rounded p-3 mb-4">{notice}</div>}
      {error && <div role="alert" className="bg-red-50 text-red-700 rounded p-3 mb-4">{error}</div>}

      {mode === 'fuel' && fuelReport.length > 0 && (
        <div className="card p-5 mb-5">
          <h2 className="font-bold text-base mb-3 flex items-center gap-2"><Fuel size={17} className="text-navy-700" /> Vehicle Fuel Efficiency Summary (Actual Approved Fills)</h2>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3 text-sm">
            {fuelReport.map((f, i) => (
              <div key={i} className="border rounded p-3">
                <div className="font-bold">{f.vehicle?.registrationNumber}</div>
                <div className="text-xs text-slate-600 mt-1">Total Cost: {fmtMoney(f.totalFuelCost)} · {f.totalLitres} L</div>
                <div className="text-xs mt-1">{f.kmPerLitre ? <strong className="text-emerald-700">{f.kmPerLitre} km/L ({f.distanceKm} km)</strong> : <span className="text-slate-500">{f.note}</span>}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="card overflow-hidden">
        <div className="p-4 flex flex-wrap gap-3 border-b">
          <div className="relative flex-1 min-w-52">
            <Search className="absolute top-3 left-3 text-slate-400" size={17} />
            <input aria-label="Search expenses" placeholder="Search expense #, station, supplier, receipt…" className="field pl-10" value={q} onChange={e => setQ(e.target.value)} />
          </div>
          <select aria-label="Filter by status" className="field max-w-48" value={status} onChange={e => setStatus(e.target.value)}>
            <option value="">All statuses</option>
            {['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'REVERSED'].map(s => <option key={s} value={s}>{s.replaceAll('_', ' ')}</option>)}
          </select>
        </div>
        {items.length === 0 ? (
          <div className="p-12 text-center"><div className="mx-auto w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center mb-3"><Receipt size={22} /></div><div className="font-semibold">No expense records yet</div></div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500">
                <tr><th className="text-left p-4">Expense #</th><th className="text-left p-4">Trip / Vehicle</th><th className="text-left p-4">Category</th><th className="text-left p-4">Paid By</th><th className="text-left p-4">Amount</th><th className="text-left p-4">Status</th><th className="text-right p-4">Action</th></tr>
              </thead>
              <tbody>
                {items.map(r => (
                  <tr key={r.id} className="border-t hover:bg-slate-50">
                    <td className="p-4 font-semibold">{r.expenseNumber}<div className="text-xs text-slate-400">{fmtDate(r.expenseDate)} {r.isEstimate ? '· ESTIMATE' : ''}</div></td>
                    <td className="p-4">{r.trip?.tripNumber}<div className="text-xs text-slate-500">{r.vehicle?.registrationNumber || '—'} {r.odometerReading ? `· ${r.odometerReading} km` : ''}</div></td>
                    <td className="p-4">{r.category.replaceAll('_', ' ')}{r.quantity ? <div className="text-xs text-slate-500">{r.quantity} {r.unit} @ {r.unitPrice}</div> : null}</td>
                    <td className="p-4">{r.paidBy.replaceAll('_', ' ')}</td>
                    <td className="p-4 font-semibold">{fmtMoney(r.totalAmount)}</td>
                    <td className="p-4"><StatusBadge status={r.status} /></td>
                    <td className="p-4 text-right space-x-2">
                      {canApprove && !r.isEstimate && ['DRAFT', 'PENDING_APPROVAL'].includes(r.status) && <button className="text-green-700 font-semibold" onClick={() => approve(r.id)}>Approve</button>}
                      {canReverse && r.status === 'APPROVED' && <button className="text-red-700 font-semibold text-xs" onClick={() => reverse(r.id)}>Reverse</button>}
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
          <form onSubmit={save} className="bg-white w-full max-w-xl h-full overflow-y-auto p-6 space-y-4">
            <div className="flex justify-between items-center border-b pb-4"><h2 className="text-xl font-bold">{mode === 'fuel' ? 'Record Fuel Transaction' : 'Record Trip Expense'}</h2><button type="button" onClick={() => setCreating(false)}><X size={20} /></button></div>
            <div className="grid sm:grid-cols-2 gap-3">
              <label className="text-sm font-medium sm:col-span-2">Trip *
                <select required className="field mt-1" value={form.tripId || ''} onChange={e => setForm({ ...form, tripId: e.target.value })}>
                  <option value="">Select trip…</option>
                  {trips.map(t => <option key={t.id} value={t.id}>{t.tripNumber} · {t.originCity} → {t.destinationCity}</option>)}
                </select>
              </label>
              <label className="text-sm font-medium">Category *
                <select className="field mt-1" value={form.category} onChange={e => setForm({ ...form, category: e.target.value })}>
                  {(mode === 'fuel' ? ['DIESEL', 'PETROL', 'CNG'] : CATEGORIES).map(c => <option key={c} value={c}>{c.replaceAll('_', ' ')}</option>)}
                </select>
              </label>
              <label className="text-sm font-medium">Paid By *
                <select className="field mt-1" value={form.paidBy} onChange={e => setForm({ ...form, paidBy: e.target.value })}>
                  {PAID_BY.map(p => <option key={p} value={p}>{p.replaceAll('_', ' ')}</option>)}
                </select>
              </label>
              {['COMPANY_CASH', 'COMPANY_BANK', 'FUEL_CARD'].includes(form.paidBy) && (
                <label className="text-sm font-medium sm:col-span-2">Cash / Bank / Fuel Card Account
                  <select className="field mt-1" value={form.cashBankAccountId || ''} onChange={e => setForm({ ...form, cashBankAccountId: e.target.value })}>
                    <option value="">Default ledger account</option>
                    {accounts.map(a => <option key={a.id} value={a.id}>{a.code} · {a.name} ({a.accountType})</option>)}
                  </select>
                </label>
              )}
              {(mode === 'fuel' || ['DIESEL', 'PETROL', 'CNG'].includes(form.category)) ? (
                <>
                  <label className="text-sm font-medium">Quantity (Litres/Kg) *<input type="number" step="0.01" required className="field mt-1" value={form.quantity || ''} onChange={e => setForm({ ...form, quantity: e.target.value })} /></label>
                  <label className="text-sm font-medium">Unit Price (INR) *<input type="number" step="0.01" required className="field mt-1" value={form.unitPrice || ''} onChange={e => setForm({ ...form, unitPrice: e.target.value })} /></label>
                  <label className="text-sm font-medium">Odometer (km)<input type="number" className="field mt-1" value={form.odometerReading || ''} onChange={e => setForm({ ...form, odometerReading: e.target.value })} /></label>
                  <label className="text-sm font-medium">Fuel Station<input className="field mt-1" value={form.fuelStation || ''} onChange={e => setForm({ ...form, fuelStation: e.target.value })} /></label>
                </>
              ) : (
                <label className="text-sm font-medium">Total Amount (INR) *<input type="number" step="0.01" required className="field mt-1" value={form.totalAmount || ''} onChange={e => setForm({ ...form, totalAmount: e.target.value })} /></label>
              )}
              <label className="text-sm font-medium">Receipt Reference<input className="field mt-1" value={form.receiptRef || ''} onChange={e => setForm({ ...form, receiptRef: e.target.value })} /></label>
              <label className="text-sm font-medium">Tax Included (INR)<input type="number" step="0.01" className="field mt-1" value={form.taxAmount ?? '0'} onChange={e => setForm({ ...form, taxAmount: e.target.value })} /></label>
            </div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={Boolean(form.isEstimate)} onChange={e => setForm({ ...form, isEstimate: e.target.checked })} /> Pre-departure Estimate (not posted to ledger)</label>
            <div className="flex gap-3 pt-2"><button className="btn btn-primary">Save Expense</button><button type="button" className="btn btn-secondary" onClick={() => setCreating(false)}>Cancel</button></div>
          </form>
        </div>
      )}
    </>
  );
}
