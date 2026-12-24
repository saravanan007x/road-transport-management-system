import React, { useEffect, useState } from 'react';
import { Download, FileSpreadsheet, Plus, X } from 'lucide-react';
import { api } from '../api';
import { fmtDate, fmtMoney, Me, Row, StatusBadge } from '../phase2/shared';

export function VendorFinancePage({ me, branchId, mode }: { me: Me; branchId: string; mode: 'hire' | 'bills' }) {
  const [items, setItems] = useState<Row[]>([]);
  const [trips, setTrips] = useState<Row[]>([]);
  const [transporters, setTransporters] = useState<Row[]>([]);
  const [branches, setBranches] = useState<Row[]>([]);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<Row>({});
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const canWrite = me.permissions.includes(mode === 'hire' ? 'hire.write' : 'vendor_bills.write');
  const canApprove = me.permissions.includes(mode === 'hire' ? 'hire.approve' : 'vendor_bills.approve');

  const refresh = () => {
    const qp = branchId ? `?branchId=${branchId}` : '';
    api((mode === 'hire' ? '/vehicle-hire' : '/vendor-bills') + qp).then(d => { setItems(d.items || []); setError(''); }).catch(e => setError(e.message));
  };

  useEffect(refresh, [mode, branchId]);
  useEffect(() => {
    Promise.all([
      api('/trips?limit=100').catch(() => ({ items: [] })),
      api('/transporters?limit=100&active=true').catch(() => ({ items: [] })),
      api('/branches?limit=100&active=true').catch(() => ({ items: [] }))
    ]).then(([t, tr, b]) => { setTrips(t.items || []); setTransporters(tr.items || []); setBranches(b.items || []); });
  }, []);

  async function saveHire(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const row = await api('/vehicle-hire', {
        method: 'POST',
        body: JSON.stringify({
          tripId: form.tripId,
          transporterId: form.transporterId || undefined,
          baseHireAmount: String(form.baseHireAmount),
          detentionAmount: String(form.detentionAmount || '0'),
          extraCharges: String(form.extraCharges || '0'),
          deductionAmount: String(form.deductionAmount || '0'),
          deductionReason: form.deductionReason || null
        })
      });
      setCreating(false);
      setNotice(`Vehicle hire agreement ${row.agreementNumber} created`);
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function saveBill(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const row = await api('/vendor-bills', {
        method: 'POST',
        body: JSON.stringify({
          branchId: form.branchId,
          transporterId: form.transporterId,
          vendorInvoiceNumber: form.vendorInvoiceNumber,
          dueDate: new Date(form.dueDate + 'T23:59:59.000Z').toISOString(),
          taxRatePct: String(form.taxRatePct || '0'),
          tdsRatePct: String(form.tdsRatePct || '0'),
          lines: [{ tripId: form.tripId || null, description: form.description || 'Vehicle hire freight', amount: String(form.amount) }]
        })
      });
      setCreating(false);
      setNotice(`Vendor bill ${row.billNumber} recorded`);
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function approve(id: string) {
    try {
      await api(`/${mode === 'hire' ? 'vehicle-hire' : 'vendor-bills'}/${id}/approve`, { method: 'PATCH' });
      setNotice(mode === 'hire' ? 'Hire agreement approved' : 'Vendor bill approved and posted to Payables');
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <>
      <div className="flex flex-wrap justify-between gap-4 items-center mb-6">
        <div>
          <div className="text-sm text-slate-500">Finance & Accounts / {mode === 'hire' ? 'Vehicle Hire' : 'Vendor Bills'}</div>
          <h1 className="text-3xl font-bold text-navy-950 mt-1">{mode === 'hire' ? 'Vehicle Hire Agreements' : 'Transporter & Vendor Bills'}</h1>
          <p className="text-slate-500 mt-1">{mode === 'hire' ? 'Immutable trip-level hired-vehicle cost agreements with rate snapshots.' : 'Verify multi-trip transporter bills, prevent duplicate vendor invoices, and post payables.'}</p>
        </div>
        {canWrite && (
          <button className="btn btn-primary" onClick={() => { setCreating(true); setForm({ branchId: branchId || branches[0]?.id || '', dueDate: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10), taxRatePct: '0', tdsRatePct: '0' }); }}>
            <Plus size={18} /> {mode === 'hire' ? 'New Hire Agreement' : 'Record Vendor Bill'}
          </button>
        )}
      </div>

      {notice && <div role="status" className="bg-green-50 text-green-800 rounded p-3 mb-4">{notice}</div>}
      {error && <div role="alert" className="bg-red-50 text-red-700 rounded p-3 mb-4">{error}</div>}

      <div className="card overflow-hidden">
        {items.length === 0 ? (
          <div className="p-12 text-center"><div className="mx-auto w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center mb-3"><FileSpreadsheet size={22} /></div><div className="font-semibold">No records yet</div></div>
        ) : mode === 'hire' ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500"><tr><th className="text-left p-4">Agreement #</th><th className="text-left p-4">Trip / Transporter</th><th className="text-left p-4">Base / Agreed Total</th><th className="text-left p-4">Status</th><th className="text-right p-4">Action</th></tr></thead>
              <tbody>
                {items.map(h => (
                  <tr key={h.id} className="border-t hover:bg-slate-50">
                    <td className="p-4 font-semibold">{h.agreementNumber}</td>
                    <td className="p-4">{h.trip?.tripNumber}<div className="text-xs text-slate-500">{h.transporter?.legalName}</div></td>
                    <td className="p-4">{fmtMoney(h.baseHireAmount)} / <strong>{fmtMoney(h.agreedTotal)}</strong></td>
                    <td className="p-4"><StatusBadge status={h.status} /></td>
                    <td className="p-4 text-right">{canApprove && h.status === 'DRAFT' && <button className="text-green-700 font-semibold" onClick={() => approve(h.id)}>Approve</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500"><tr><th className="text-left p-4">Bill # / Vendor Inv</th><th className="text-left p-4">Transporter</th><th className="text-left p-4">Net Payable / Balance</th><th className="text-left p-4">Due Date</th><th className="text-left p-4">Status</th><th className="text-right p-4">Action</th></tr></thead>
              <tbody>
                {items.map(b => (
                  <tr key={b.id} className="border-t hover:bg-slate-50">
                    <td className="p-4 font-semibold">{b.billNumber}<div className="text-xs text-slate-500">Inv: {b.vendorInvoiceNumber}</div></td>
                    <td className="p-4">{b.transporter?.legalName}</td>
                    <td className="p-4">{fmtMoney(b.netPayable)} / <strong>{fmtMoney(b.balanceAmount)}</strong></td>
                    <td className="p-4">{fmtDate(b.dueDate)}</td>
                    <td className="p-4"><StatusBadge status={b.status} /></td>
                    <td className="p-4 text-right space-x-2">
                      {canApprove && ['DRAFT', 'PENDING_APPROVAL'].includes(b.status) && <button className="text-green-700 font-semibold" onClick={() => approve(b.id)}>Approve</button>}
                      <a className="text-slate-600 text-xs inline-flex items-center gap-1" href={`/api/vendor-bills/${b.id}/pdf`} target="_blank" rel="noreferrer"><Download size={13} /> PDF</a>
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
          <form onSubmit={mode === 'hire' ? saveHire : saveBill} className="bg-white w-full max-w-lg h-full overflow-y-auto p-6 space-y-4">
            <div className="flex justify-between items-center border-b pb-4"><h2 className="text-xl font-bold">{mode === 'hire' ? 'New Vehicle Hire Agreement' : 'Record Vendor Bill'}</h2><button type="button" onClick={() => setCreating(false)}><X size={20} /></button></div>
            {mode === 'bills' && (
              <label className="block text-sm font-medium">Branch *<select required className="field mt-1" value={form.branchId || ''} onChange={e => setForm({ ...form, branchId: e.target.value })}><option value="">Select…</option>{branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
            )}
            <label className="block text-sm font-medium">Transporter *<select required className="field mt-1" value={form.transporterId || ''} onChange={e => setForm({ ...form, transporterId: e.target.value })}><option value="">Select…</option>{transporters.map(t => <option key={t.id} value={t.id}>{t.legalName} ({t.code})</option>)}</select></label>
            <label className="block text-sm font-medium">Trip {mode === 'hire' ? '*' : '(optional)'}<select required={mode === 'hire'} className="field mt-1" value={form.tripId || ''} onChange={e => setForm({ ...form, tripId: e.target.value })}><option value="">Select trip…</option>{trips.map(t => <option key={t.id} value={t.id}>{t.tripNumber} · {t.originCity} → {t.destinationCity}</option>)}</select></label>
            {mode === 'hire' ? (
              <>
                <label className="block text-sm font-medium">Base Hire Amount (INR) *<input type="number" step="0.01" required className="field mt-1" value={form.baseHireAmount || ''} onChange={e => setForm({ ...form, baseHireAmount: e.target.value })} /></label>
                <label className="block text-sm font-medium">Detention Charges (INR)<input type="number" step="0.01" className="field mt-1" value={form.detentionAmount || '0'} onChange={e => setForm({ ...form, detentionAmount: e.target.value })} /></label>
              </>
            ) : (
              <>
                <label className="block text-sm font-medium">Vendor Invoice # *<input required className="field mt-1" value={form.vendorInvoiceNumber || ''} onChange={e => setForm({ ...form, vendorInvoiceNumber: e.target.value })} /></label>
                <label className="block text-sm font-medium">Line Amount (INR) *<input type="number" step="0.01" required className="field mt-1" value={form.amount || ''} onChange={e => setForm({ ...form, amount: e.target.value })} /></label>
                <label className="block text-sm font-medium">Due Date *<input type="date" required className="field mt-1" value={form.dueDate || ''} onChange={e => setForm({ ...form, dueDate: e.target.value })} /></label>
                <div className="grid grid-cols-2 gap-3">
                  <label className="text-sm font-medium">Tax Rate (%)<input type="number" step="0.01" className="field mt-1" value={form.taxRatePct ?? '0'} onChange={e => setForm({ ...form, taxRatePct: e.target.value })} /></label>
                  <label className="text-sm font-medium">TDS / Withholding (%)<input type="number" step="0.01" className="field mt-1" value={form.tdsRatePct ?? '0'} onChange={e => setForm({ ...form, tdsRatePct: e.target.value })} /></label>
                </div>
              </>
            )}
            <div className="flex gap-3 pt-2"><button className="btn btn-primary">Save</button><button type="button" className="btn btn-secondary" onClick={() => setCreating(false)}>Cancel</button></div>
          </form>
        </div>
      )}
    </>
  );
}
