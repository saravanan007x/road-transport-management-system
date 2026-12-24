import React, { useEffect, useState } from 'react';
import { Download, FileSpreadsheet, Plus, Search, Share2, X } from 'lucide-react';
import { api } from '../api';
import { ActivityTimeline, fmtDate, fmtMoney, Me, Row, StatusBadge } from './shared';

const STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SENT', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CANCELLED', 'CONVERTED'];

export function QuotationsPage({ me, branchId, onNavigate }: { me: Me; branchId: string; onNavigate: (s: string) => void }) {
  const [items, setItems] = useState<Row[]>([]);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [branches, setBranches] = useState<Row[]>([]);
  const [customers, setCustomers] = useState<Row[]>([]);
  const [rateCards, setRateCards] = useState<Row[]>([]);
  const [chosen, setChosen] = useState<Row | null>(null);
  const [creating, setCreating] = useState(false);
  const [revising, setRevising] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [form, setForm] = useState<Row>({});
  const [shareForm, setShareForm] = useState<Row>({ channel: 'EMAIL', recipient: '', notes: '' });

  const canWrite = me.permissions.includes('quotations.write');
  const canApprove = me.permissions.includes('quotations.approve');
  const canMargin = me.permissions.includes('quotations.margin');
  const canBook = me.permissions.includes('bookings.write');

  const refresh = () => {
    setLoading(true);
    const p = new URLSearchParams({ limit: '50' });
    if (q) p.set('q', q);
    if (status) p.set('status', status);
    if (branchId) p.set('branchId', branchId);
    api('/quotations?' + p).then(d => { setItems(d.items); setError(''); }).catch(e => setError(e.message)).finally(() => setLoading(false));
  };

  useEffect(refresh, [q, status, branchId]);
  useEffect(() => {
    Promise.all([
      api('/branches?limit=100&active=true').catch(() => ({ items: [] })),
      api('/customers?limit=100&active=true').catch(() => ({ items: [] })),
      api('/rate-cards?limit=100&active=true&side=SELLING').catch(() => ({ items: [] }))
    ]).then(([b, c, r]) => { setBranches(b.items || []); setCustomers(c.items || []); setRateCards(r.items || []); });
  }, []);

  async function openDetail(id: string) {
    try {
      setChosen(await api('/quotations/' + id));
      setCreating(false);
      setRevising(false);
      setSharing(false);
    } catch (e) { setError((e as Error).message); }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const payload: Row = {
        branchId: form.branchId,
        customerId: form.customerId,
        rateCardId: form.rateCardId || null,
        validUntil: new Date(form.validUntil + 'T23:59:59.000Z').toISOString(),
        originAddress: form.originAddress,
        originCity: form.originCity,
        destinationAddress: form.destinationAddress,
        destinationCity: form.destinationCity,
        serviceType: form.serviceType || 'FTL',
        loadType: form.loadType || 'FTL',
        requiredVehicleType: form.requiredVehicleType || null,
        baseFreight: form.baseFreight ? String(form.baseFreight) : null,
        discountAmount: form.discountAmount ? String(form.discountAmount) : null,
        taxRatePct: String(form.taxRatePct || '0'),
        estimatedTransporterCost: canMargin && form.estimatedTransporterCost ? String(form.estimatedTransporterCost) : null,
        estimatedDirectExpenses: canMargin && form.estimatedDirectExpenses ? String(form.estimatedDirectExpenses) : null,
        paymentTerms: form.paymentTerms || null,
        operationalConditions: form.operationalConditions || null,
        signatoryName: form.signatoryName || me.name,
        changeSummary: form.changeSummary || undefined,
        items: [{ description: form.cargoDescription || 'General Cargo', packageCount: Number(form.packageCount || 1), actualWeight: String(form.actualWeight || '1000'), chargeableWeight: String(form.chargeableWeight || form.actualWeight || '1000') }]
      };
      const row = revising && chosen
        ? await api('/quotations/' + chosen.id, { method: 'PATCH', body: JSON.stringify(payload) })
        : await api('/quotations', { method: 'POST', body: JSON.stringify(payload) });
      setCreating(false);
      setRevising(false);
      setNotice(revising ? `Quotation revised to v${row.versionNumber}` : `Quotation ${row.quotationNumber} created`);
      refresh();
      openDetail(row.id);
    } catch (err) { setError((err as Error).message); }
  }

  async function setStatusAction(next: string) {
    if (!chosen) return;
    let reason: string | undefined;
    if (['REJECTED', 'CANCELLED'].includes(next)) {
      const r = prompt(`Enter reason to mark quotation ${next.toLowerCase()}:`);
      if (!r?.trim()) return;
      reason = r.trim();
    }
    try {
      await api(`/quotations/${chosen.id}/status`, { method: 'PATCH', body: JSON.stringify({ status: next, reason }) });
      setNotice(`Quotation updated to ${next.replaceAll('_', ' ')}`);
      refresh();
      openDetail(chosen.id);
    } catch (err) { setError((err as Error).message); }
  }

  async function recordShare(e: React.FormEvent) {
    e.preventDefault();
    if (!chosen) return;
    try {
      await api(`/quotations/${chosen.id}/share`, { method: 'POST', body: JSON.stringify(shareForm) });
      setSharing(false);
      setShareForm({ channel: 'EMAIL', recipient: '', notes: '' });
      setNotice('External share recorded (manual log)');
      openDetail(chosen.id);
    } catch (err) { setError((err as Error).message); }
  }

  async function convertToBooking() {
    if (!chosen || !confirm(`Convert accepted quotation ${chosen.quotationNumber} into a Booking?`)) return;
    try {
      const b = await api(`/quotations/${chosen.id}/convert-to-booking`, { method: 'POST', body: JSON.stringify({}) });
      setNotice(`Booking ${b.bookingNumber} created from quotation`);
      refresh();
      openDetail(chosen.id);
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <>
      <div className="flex flex-wrap justify-between gap-4 items-center mb-6">
        <div>
          <div className="text-sm text-slate-500">Sales & Pricing / Quotations</div>
          <h1 className="text-3xl font-bold text-navy-950 mt-1">Quotations</h1>
          <p className="text-slate-500 mt-1">Generate, revise, approve, share and convert freight quotations into bookings.</p>
        </div>
        {canWrite && (
          <button className="btn btn-primary" onClick={() => { setCreating(true); setRevising(false); setChosen(null); setForm({ branchId: branchId || branches[0]?.id || '', serviceType: 'FTL', loadType: 'FTL', taxRatePct: '0', packageCount: 1, actualWeight: '1000', chargeableWeight: '1000', validUntil: new Date(Date.now() + 15 * 86400000).toISOString().slice(0, 10) }); }}>
            <Plus size={18} /> New Quotation
          </button>
        )}
      </div>

      {notice && <div role="status" className="bg-green-50 text-green-800 rounded p-3 mb-4">{notice}</div>}
      {error && <div role="alert" className="bg-red-50 text-red-700 rounded p-3 mb-4">{error}</div>}

      <div className="card overflow-hidden">
        <div className="p-4 flex flex-wrap gap-3 border-b">
          <div className="relative flex-1 min-w-52">
            <Search className="absolute top-3 left-3 text-slate-400" size={17} />
            <input aria-label="Search quotations" placeholder="Search quotation #, origin, destination…" className="field pl-10" value={q} onChange={e => setQ(e.target.value)} />
          </div>
          <select aria-label="Filter by status" className="field max-w-44" value={status} onChange={e => setStatus(e.target.value)}>
            <option value="">All statuses</option>
            {STATUSES.map(s => <option key={s} value={s}>{s.replaceAll('_', ' ')}</option>)}
          </select>
        </div>

        {loading ? <div className="p-12 text-center text-slate-500">Loading quotations…</div> : items.length === 0 ? (
          <div className="p-12 text-center">
            <div className="mx-auto w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center mb-3"><FileSpreadsheet size={22} /></div>
            <div className="font-semibold">No quotations yet</div>
            <p className="text-slate-500 text-sm mt-1">Create a quotation directly or convert an enquiry.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500">
                <tr><th className="text-left p-4">Quotation #</th><th className="text-left p-4">Customer</th><th className="text-left p-4">Route</th><th className="text-left p-4">Total</th><th className="text-left p-4">Valid Until</th><th className="text-left p-4">Status</th><th className="text-right p-4">Action</th></tr>
              </thead>
              <tbody>
                {items.map(row => (
                  <tr key={row.id} className="border-t hover:bg-slate-50">
                    <td className="p-4 font-semibold whitespace-nowrap">{row.quotationNumber} <span className="text-xs text-slate-400">v{row.versionNumber}</span></td>
                    <td className="p-4">{row.customer?.displayName}</td>
                    <td className="p-4 whitespace-nowrap">{row.originCity} → {row.destinationCity}</td>
                    <td className="p-4 font-semibold whitespace-nowrap">{fmtMoney(row.totalAmount, row.currency)}</td>
                    <td className="p-4 whitespace-nowrap">{fmtDate(row.validUntil)}</td>
                    <td className="p-4 whitespace-nowrap"><StatusBadge status={row.status} /></td>
                    <td className="p-4 text-right"><button className="text-navy-700 font-semibold hover:underline" onClick={() => openDetail(row.id)}>View</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {(creating || revising || chosen) && (
        <div className="fixed inset-0 bg-navy-950/50 z-30 flex justify-end" onMouseDown={e => { if (e.target === e.currentTarget) { setCreating(false); setRevising(false); setChosen(null); } }}>
          <div className="bg-white w-full max-w-2xl h-full overflow-y-auto shadow-xl">
            <div className="sticky top-0 bg-white border-b px-6 py-5 flex items-center justify-between z-10">
              <div>
                <h2 className="text-xl font-bold">{creating ? 'New Quotation' : revising ? `Revise ${chosen?.quotationNumber}` : `${chosen?.quotationNumber} (v${chosen?.versionNumber})`}</h2>
                {chosen && !creating && !revising && <StatusBadge status={chosen.status} />}
              </div>
              <button aria-label="Close" onClick={() => { setCreating(false); setRevising(false); setChosen(null); }}><X size={20} /></button>
            </div>

            {creating || revising ? (
              <form onSubmit={save} className="p-6 space-y-4">
                <div className="grid sm:grid-cols-2 gap-4">
                  <label className="text-sm font-medium">Branch *
                    <select required className="field mt-1" value={form.branchId || ''} onChange={e => setForm({ ...form, branchId: e.target.value })}>
                      <option value="">Select branch…</option>
                      {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                    </select>
                  </label>
                  <label className="text-sm font-medium">Customer *
                    <select required className="field mt-1" value={form.customerId || ''} onChange={e => setForm({ ...form, customerId: e.target.value })}>
                      <option value="">Select customer…</option>
                      {customers.map(c => <option key={c.id} value={c.id}>{c.displayName} ({c.code})</option>)}
                    </select>
                  </label>
                  <label className="text-sm font-medium">Rate Card (optional)
                    <select className="field mt-1" value={form.rateCardId || ''} onChange={e => setForm({ ...form, rateCardId: e.target.value })}>
                      <option value="">Manual rate</option>
                      {rateCards.map(r => <option key={r.id} value={r.id}>{r.code} · {r.name}</option>)}
                    </select>
                  </label>
                  <label className="text-sm font-medium">Valid Until *<input type="date" required className="field mt-1" value={form.validUntil || ''} onChange={e => setForm({ ...form, validUntil: e.target.value })} /></label>
                  <label className="text-sm font-medium">Origin City *<input required className="field mt-1" value={form.originCity || ''} onChange={e => setForm({ ...form, originCity: e.target.value })} /></label>
                  <label className="text-sm font-medium">Destination City *<input required className="field mt-1" value={form.destinationCity || ''} onChange={e => setForm({ ...form, destinationCity: e.target.value })} /></label>
                  <label className="text-sm font-medium sm:col-span-2">Origin Address *<input required className="field mt-1" value={form.originAddress || ''} onChange={e => setForm({ ...form, originAddress: e.target.value })} /></label>
                  <label className="text-sm font-medium sm:col-span-2">Destination Address *<input required className="field mt-1" value={form.destinationAddress || ''} onChange={e => setForm({ ...form, destinationAddress: e.target.value })} /></label>
                  <label className="text-sm font-medium sm:col-span-2">Cargo Description *<input required className="field mt-1" value={form.cargoDescription || ''} onChange={e => setForm({ ...form, cargoDescription: e.target.value })} /></label>
                  <label className="text-sm font-medium">Base Freight (INR)<input type="number" step="0.01" className="field mt-1" value={form.baseFreight ?? ''} onChange={e => setForm({ ...form, baseFreight: e.target.value })} /></label>
                  <label className="text-sm font-medium">Tax Rate (%)<input type="number" step="0.01" className="field mt-1" value={form.taxRatePct ?? '0'} onChange={e => setForm({ ...form, taxRatePct: e.target.value })} /></label>
                  {canMargin && (
                    <>
                      <label className="text-sm font-medium">Est. Transporter Cost (INR)<input type="number" step="0.01" className="field mt-1" value={form.estimatedTransporterCost ?? ''} onChange={e => setForm({ ...form, estimatedTransporterCost: e.target.value })} /></label>
                      <label className="text-sm font-medium">Est. Direct Expenses (INR)<input type="number" step="0.01" className="field mt-1" value={form.estimatedDirectExpenses ?? ''} onChange={e => setForm({ ...form, estimatedDirectExpenses: e.target.value })} /></label>
                    </>
                  )}
                  <label className="text-sm font-medium sm:col-span-2">Payment Terms<input className="field mt-1" value={form.paymentTerms || ''} onChange={e => setForm({ ...form, paymentTerms: e.target.value })} /></label>
                  {revising && <label className="text-sm font-medium sm:col-span-2">Revision Summary<input className="field mt-1" value={form.changeSummary || ''} onChange={e => setForm({ ...form, changeSummary: e.target.value })} /></label>}
                </div>
                <div className="flex gap-3 pt-4"><button className="btn btn-primary">{revising ? 'Save Revision' : 'Create Quotation'}</button><button type="button" className="btn btn-secondary" onClick={() => { setCreating(false); setRevising(false); }}>Cancel</button></div>
              </form>
            ) : chosen && (
              <div className="p-6 space-y-5 text-sm">
                {chosen.requiresApproval && chosen.status !== 'APPROVED' && chosen.status !== 'SENT' && chosen.status !== 'ACCEPTED' && chosen.status !== 'CONVERTED' && (
                  <div className="bg-amber-50 border border-amber-200 text-amber-900 p-3 rounded">
                    <strong>Approval Required:</strong> {chosen.approvalReason || 'Pricing approval required before sending.'}
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  {canWrite && chosen.status === 'DRAFT' && chosen.requiresApproval && <button className="btn btn-primary text-sm" onClick={() => setStatusAction('PENDING_APPROVAL')}>Submit for Approval</button>}
                  {canApprove && ['DRAFT', 'PENDING_APPROVAL'].includes(chosen.status) && <button className="btn btn-primary text-sm" onClick={() => setStatusAction('APPROVED')}>Approve Quotation</button>}
                  {canWrite && (chosen.status === 'APPROVED' || (chosen.status === 'DRAFT' && !chosen.requiresApproval)) && <button className="btn btn-primary text-sm" onClick={() => setStatusAction('SENT')}>Mark Sent</button>}
                  {canWrite && chosen.status === 'SENT' && <button className="btn btn-primary text-sm" onClick={() => setStatusAction('ACCEPTED')}>Mark Accepted</button>}
                  {canBook && chosen.status === 'ACCEPTED' && !chosen.booking && <button className="btn btn-primary text-sm" onClick={convertToBooking}>Convert to Booking</button>}
                  {canWrite && !['CONVERTED', 'CANCELLED', 'ACCEPTED'].includes(chosen.status) && (
                    <button className="btn btn-secondary text-sm" onClick={() => { setRevising(true); setForm({ ...chosen, validUntil: String(chosen.validUntil).slice(0, 10), cargoDescription: chosen.items?.[0]?.description || 'Cargo', packageCount: chosen.items?.[0]?.packageCount || 1, actualWeight: chosen.items?.[0]?.actualWeight || '1000', chargeableWeight: chosen.items?.[0]?.chargeableWeight || '1000' }); }}>Revise</button>
                  )}
                  <a className="btn btn-secondary text-sm" href={`/api/quotations/${chosen.id}/pdf`} target="_blank" rel="noreferrer"><Download size={15} /> PDF</a>
                  {canWrite && <button className="btn btn-secondary text-sm" onClick={() => setSharing(!sharing)}><Share2 size={15} /> Record Share</button>}
                </div>

                {sharing && (
                  <form onSubmit={recordShare} className="card p-4 bg-slate-50 space-y-3">
                    <div className="font-semibold">Record External Share</div>
                    <p className="text-xs text-slate-500">Records manual sharing via email/WhatsApp/PDF. Does not claim automated delivery confirmation.</p>
                    <div className="grid sm:grid-cols-2 gap-3">
                      <select className="field" value={shareForm.channel} onChange={e => setShareForm({ ...shareForm, channel: e.target.value })}>
                        {['EMAIL', 'WHATSAPP', 'PHONE', 'MANUAL_PDF', 'OTHER'].map(c => <option key={c} value={c}>{c}</option>)}
                      </select>
                      <input required placeholder="Recipient email / phone" className="field" value={shareForm.recipient} onChange={e => setShareForm({ ...shareForm, recipient: e.target.value })} />
                    </div>
                    <button className="btn btn-primary text-sm">Save Share Log</button>
                  </form>
                )}

                <div className="card p-4 space-y-1">
                  <div className="flex justify-between"><span>Base Freight</span><span>{fmtMoney(chosen.baseFreight, chosen.currency)}</span></div>
                  <div className="flex justify-between"><span>Additional Charges</span><span>{fmtMoney(chosen.additionalChargesTotal, chosen.currency)}</span></div>
                  <div className="flex justify-between"><span>Discount</span><span>-{fmtMoney(chosen.discountAmount, chosen.currency)}</span></div>
                  <div className="flex justify-between"><span>Tax ({chosen.taxRatePct}%)</span><span>{fmtMoney(chosen.taxAmount, chosen.currency)}</span></div>
                  <div className="flex justify-between font-bold text-base border-t pt-2"><span>Total Quotation</span><span>{fmtMoney(chosen.totalAmount, chosen.currency)}</span></div>
                </div>

                {canMargin && chosen.estimatedTransporterCost != null && (
                  <div className="bg-emerald-50 border border-emerald-200 rounded p-4 space-y-1">
                    <div className="font-bold text-emerald-900">Estimated Margin (Confidential)</div>
                    <div className="flex justify-between"><span>Est. Customer Revenue (Pre-tax)</span><span>{fmtMoney(chosen.taxableAmount, chosen.currency)}</span></div>
                    <div className="flex justify-between"><span>Est. Transporter Cost</span><span>{fmtMoney(chosen.estimatedTransporterCost, chosen.currency)}</span></div>
                    <div className="flex justify-between"><span>Est. Direct Expenses</span><span>{fmtMoney(chosen.estimatedDirectExpenses || 0, chosen.currency)}</span></div>
                    <div className="flex justify-between font-bold border-t border-emerald-200 pt-1"><span>Est. Gross Profit</span><span>{fmtMoney(chosen.estimatedGrossProfit, chosen.currency)} ({chosen.estimatedMarginPct}%)</span></div>
                  </div>
                )}

                {chosen.booking && (
                  <div className="bg-blue-50 p-3 rounded flex justify-between items-center">
                    <span>Converted to Booking <strong>{chosen.booking.bookingNumber}</strong></span>
                    <button className="text-navy-700 font-semibold" onClick={() => { setChosen(null); onNavigate('bookings'); }}>Open Bookings</button>
                  </div>
                )}

                {chosen.versions?.length > 0 && (
                  <div className="border-t pt-4">
                    <h3 className="font-bold mb-2">Revisions ({chosen.versions.length})</h3>
                    {chosen.versions.map((v: Row) => (
                      <div key={v.id} className="py-1.5 border-b text-xs flex justify-between"><span>v{v.versionNumber} · {v.changeSummary || 'Saved'}</span><span className="text-slate-500">{fmtDate(v.createdAt)}</span></div>
                    ))}
                  </div>
                )}

                <div className="border-t pt-4"><h3 className="font-bold mb-2">Activity History</h3><ActivityTimeline activities={chosen.activities} /></div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
