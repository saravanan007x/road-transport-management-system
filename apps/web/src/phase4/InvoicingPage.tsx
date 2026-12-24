import React, { useEffect, useState } from 'react';
import { Download, FileText, Plus, Search, X } from 'lucide-react';
import { api } from '../api';
import { fmtDate, fmtMoney, Me, Row, StatusBadge } from '../phase2/shared';

export function InvoicingPage({ me, branchId, mode }: { me: Me; branchId: string; mode: 'invoices' | 'notes' }) {
  const [items, setItems] = useState<Row[]>([]);
  const [branches, setBranches] = useState<Row[]>([]);
  const [customers, setCustomers] = useState<Row[]>([]);
  const [bookings, setBookings] = useState<Row[]>([]);
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<Row>({});
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const canWrite = me.permissions.includes('invoices.write');
  const canFinalize = me.permissions.includes('invoices.finalize');
  const canCancel = me.permissions.includes('invoices.cancel');

  const refresh = () => {
    const p = new URLSearchParams({ limit: '50' });
    if (q) p.set('q', q);
    if (branchId) p.set('branchId', branchId);
    api('/invoices?' + p)
      .then(d => {
        const all = d.items || [];
        setItems(mode === 'notes' ? all.filter((x: Row) => ['CREDIT_NOTE', 'DEBIT_NOTE'].includes(x.invoiceType)) : all.filter((x: Row) => ['TAX_INVOICE', 'PRO_FORMA'].includes(x.invoiceType)));
        setError('');
      })
      .catch(e => setError(e.message));
  };

  useEffect(refresh, [mode, q, branchId]);
  useEffect(() => {
    Promise.all([
      api('/branches?limit=100&active=true').catch(() => ({ items: [] })),
      api('/customers?limit=100&active=true').catch(() => ({ items: [] })),
      api('/bookings?limit=100').catch(() => ({ items: [] }))
    ]).then(([b, c, bk]) => { setBranches(b.items || []); setCustomers(c.items || []); setBookings(bk.items || []); });
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const row = await api('/invoices', {
        method: 'POST',
        headers: { 'Idempotency-Key': `ui-inv-${Date.now()}` },
        body: JSON.stringify({
          branchId: form.branchId,
          customerId: form.customerId,
          invoiceType: form.invoiceType,
          billingScope: form.billingScope || 'BOOKING',
          originalInvoiceId: form.originalInvoiceId || null,
          dueDate: new Date(form.dueDate + 'T23:59:59.000Z').toISOString(),
          taxTreatment: form.taxTreatment || 'FORWARD_CHARGE',
          taxRatePct: String(form.taxRatePct || '0'),
          sacCode: form.sacCode || null,
          placeOfSupply: form.placeOfSupply || null,
          lines: [{
            bookingId: form.bookingId || null,
            description: form.description || 'Road freight transportation charges',
            baseFreight: String(form.baseFreight),
            additionalCharges: String(form.additionalCharges || '0'),
            discountAmount: String(form.discountAmount || '0')
          }]
        })
      });
      setCreating(false);
      setNotice(`${row.invoiceType.replaceAll('_', ' ')} ${row.invoiceNumber} created in DRAFT`);
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function finalize(id: string) {
    try {
      await api(`/invoices/${id}/finalize`, { method: 'PATCH', headers: { 'Idempotency-Key': `ui-fin-${id}` } });
      setNotice('Invoice finalized and posted to Customer Receivables ledger');
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function cancel(id: string) {
    const reason = prompt('Enter mandatory cancellation reason:');
    if (!reason?.trim()) return;
    try {
      await api(`/invoices/${id}/cancel`, { method: 'PATCH', body: JSON.stringify({ reason: reason.trim() }) });
      setNotice('Invoice cancelled');
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <>
      <div className="flex flex-wrap justify-between gap-4 items-center mb-6">
        <div>
          <div className="text-sm text-slate-500">Finance & Accounts / {mode === 'notes' ? 'Credit & Debit Notes' : 'Freight Invoices'}</div>
          <h1 className="text-3xl font-bold text-navy-950 mt-1">{mode === 'notes' ? 'Credit & Debit Notes' : 'Freight Invoices'}</h1>
          <p className="text-slate-500 mt-1">Configurable tax treatments (Forward Charge / RCM / Exempt), atomic invoice numbering, and duplicate-billing protection.</p>
        </div>
        {canWrite && (
          <button className="btn btn-primary" onClick={() => { setCreating(true); setForm({ branchId: branchId || branches[0]?.id || '', invoiceType: mode === 'notes' ? 'CREDIT_NOTE' : 'TAX_INVOICE', taxTreatment: 'FORWARD_CHARGE', taxRatePct: '0', sacCode: '996511', dueDate: new Date(Date.now() + 15 * 86400000).toISOString().slice(0, 10) }); }}>
            <Plus size={18} /> {mode === 'notes' ? 'New Credit/Debit Note' : 'New Invoice'}
          </button>
        )}
      </div>

      {notice && <div role="status" className="bg-green-50 text-green-800 rounded p-3 mb-4">{notice}</div>}
      {error && <div role="alert" className="bg-red-50 text-red-700 rounded p-3 mb-4">{error}</div>}

      <div className="card overflow-hidden">
        <div className="p-4 border-b">
          <div className="relative max-w-md"><Search className="absolute top-3 left-3 text-slate-400" size={17} /><input aria-label="Search invoices" placeholder="Search invoice #, customer…" className="field pl-10" value={q} onChange={e => setQ(e.target.value)} /></div>
        </div>
        {items.length === 0 ? (
          <div className="p-12 text-center"><div className="mx-auto w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center mb-3"><FileText size={22} /></div><div className="font-semibold">No {mode === 'notes' ? 'credit/debit notes' : 'invoices'} yet</div></div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500"><tr><th className="text-left p-4">Invoice #</th><th className="text-left p-4">Customer</th><th className="text-left p-4">Tax Treatment</th><th className="text-left p-4">Total / Balance</th><th className="text-left p-4">Due Date</th><th className="text-left p-4">Status</th><th className="text-right p-4">Actions</th></tr></thead>
              <tbody>
                {items.map(inv => (
                  <tr key={inv.id} className="border-t hover:bg-slate-50">
                    <td className="p-4 font-semibold">{inv.invoiceNumber}<div className="text-xs text-slate-400">{inv.invoiceType.replaceAll('_', ' ')}</div></td>
                    <td className="p-4">{inv.customer?.displayName}</td>
                    <td className="p-4 text-xs">{inv.taxTreatment.replaceAll('_', ' ')} ({inv.taxRatePct}%)</td>
                    <td className="p-4">{fmtMoney(inv.totalAmount)} / <strong>{fmtMoney(inv.balanceAmount)}</strong></td>
                    <td className="p-4">{fmtDate(inv.dueDate)}</td>
                    <td className="p-4"><StatusBadge status={inv.status} /></td>
                    <td className="p-4 text-right space-x-2">
                      {canFinalize && inv.status === 'DRAFT' && <button className="text-green-700 font-semibold" onClick={() => finalize(inv.id)}>Finalize</button>}
                      {canCancel && inv.status !== 'CANCELLED' && Number(inv.paidAmount) === 0 && <button className="text-red-700 text-xs font-semibold" onClick={() => cancel(inv.id)}>Cancel</button>}
                      <a className="text-navy-700 text-xs font-semibold inline-flex items-center gap-1" href={`/api/invoices/${inv.id}/pdf`} target="_blank" rel="noreferrer"><Download size={13} /> PDF</a>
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
            <div className="flex justify-between items-center border-b pb-4"><h2 className="text-xl font-bold">{mode === 'notes' ? 'New Credit / Debit Note' : 'New Freight Invoice'}</h2><button type="button" onClick={() => setCreating(false)}><X size={20} /></button></div>
            <div className="grid sm:grid-cols-2 gap-3">
              <label className="text-sm font-medium">Branch *<select required className="field mt-1" value={form.branchId || ''} onChange={e => setForm({ ...form, branchId: e.target.value })}><option value="">Select…</option>{branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
              <label className="text-sm font-medium">Document Type *
                <select className="field mt-1" value={form.invoiceType} onChange={e => setForm({ ...form, invoiceType: e.target.value })}>
                  {mode === 'notes' ? <><option value="CREDIT_NOTE">Credit Note</option><option value="DEBIT_NOTE">Debit Note</option></> : <><option value="TAX_INVOICE">Tax Invoice</option><option value="PRO_FORMA">Pro Forma Invoice</option></>}
                </select>
              </label>
              <label className="text-sm font-medium sm:col-span-2">Customer *<select required className="field mt-1" value={form.customerId || ''} onChange={e => setForm({ ...form, customerId: e.target.value })}><option value="">Select customer…</option>{customers.map(c => <option key={c.id} value={c.id}>{c.displayName} ({c.code})</option>)}</select></label>
              {mode === 'invoices' && (
                <label className="text-sm font-medium sm:col-span-2">Link Booking (optional)
                  <select className="field mt-1" value={form.bookingId || ''} onChange={e => {
                    const b = bookings.find(x => x.id === e.target.value);
                    setForm({ ...form, bookingId: e.target.value, customerId: b?.customerId || form.customerId, baseFreight: b?.baseFreight || form.baseFreight, description: b ? `Freight for ${b.bookingNumber} (${b.pickupCity} -> ${b.deliveryCity})` : form.description });
                  }}>
                    <option value="">Manual / Consolidated line</option>
                    {bookings.map(b => <option key={b.id} value={b.id}>{b.bookingNumber} · {b.customer?.displayName} ({fmtMoney(b.totalFreight)})</option>)}
                  </select>
                </label>
              )}
              <label className="text-sm font-medium">Tax Treatment *
                <select className="field mt-1" value={form.taxTreatment} onChange={e => setForm({ ...form, taxTreatment: e.target.value })}>
                  <option value="FORWARD_CHARGE">Forward Charge</option>
                  <option value="REVERSE_CHARGE">Reverse Charge (RCM — 0% on invoice)</option>
                  <option value="EXEMPT">Exempt</option>
                  <option value="NIL_RATED">Nil Rated</option>
                  <option value="NON_GST">Non-GST</option>
                </select>
              </label>
              <label className="text-sm font-medium">Configured Tax Rate (%)<input type="number" step="0.01" className="field mt-1" value={form.taxRatePct ?? '0'} onChange={e => setForm({ ...form, taxRatePct: e.target.value })} /></label>
              <label className="text-sm font-medium">Base Freight (INR) *<input type="number" step="0.01" required className="field mt-1" value={form.baseFreight || ''} onChange={e => setForm({ ...form, baseFreight: e.target.value })} /></label>
              <label className="text-sm font-medium">Due Date *<input type="date" required className="field mt-1" value={form.dueDate || ''} onChange={e => setForm({ ...form, dueDate: e.target.value })} /></label>
              <label className="text-sm font-medium">SAC Code<input className="field mt-1" value={form.sacCode || ''} onChange={e => setForm({ ...form, sacCode: e.target.value })} /></label>
              <label className="text-sm font-medium">Place of Supply<input className="field mt-1" value={form.placeOfSupply || ''} onChange={e => setForm({ ...form, placeOfSupply: e.target.value })} /></label>
              <label className="text-sm font-medium sm:col-span-2">Line Description *<input required className="field mt-1" value={form.description || ''} onChange={e => setForm({ ...form, description: e.target.value })} /></label>
            </div>
            <div className="flex gap-3 pt-2"><button className="btn btn-primary">Create Draft</button><button type="button" className="btn btn-secondary" onClick={() => setCreating(false)}>Cancel</button></div>
          </form>
        </div>
      )}
    </>
  );
}
