import React, { useEffect, useState } from 'react';
import { AlertTriangle, PackageCheck, Plus, Search, X } from 'lucide-react';
import { api } from '../api';
import { ActivityTimeline, fmtDate, fmtMoney, Me, Row, StatusBadge } from './shared';

const STATUSES = ['DRAFT', 'PENDING_CONFIRMATION', 'CONFIRMED', 'AWAITING_VEHICLE_ALLOCATION', 'ON_HOLD', 'CANCELLED'];

export function BookingsPage({ me, branchId, onNavigate }: { me: Me; branchId: string; onNavigate: (s: string) => void }) {
  const [items, setItems] = useState<Row[]>([]);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [branches, setBranches] = useState<Row[]>([]);
  const [customers, setCustomers] = useState<Row[]>([]);
  const [contracts, setContracts] = useState<Row[]>([]);
  const [chosen, setChosen] = useState<Row | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<Row>({});

  const canWrite = me.permissions.includes('bookings.write');
  const canConfirm = me.permissions.includes('bookings.confirm');
  const canCancel = me.permissions.includes('bookings.cancel');

  const refresh = () => {
    setLoading(true);
    const p = new URLSearchParams({ limit: '50' });
    if (q) p.set('q', q);
    if (status) p.set('status', status);
    if (branchId) p.set('branchId', branchId);
    api('/bookings?' + p).then(d => { setItems(d.items); setError(''); }).catch(e => setError(e.message)).finally(() => setLoading(false));
  };

  useEffect(refresh, [q, status, branchId]);
  useEffect(() => {
    Promise.all([
      api('/branches?limit=100&active=true').catch(() => ({ items: [] })),
      api('/customers?limit=100&active=true').catch(() => ({ items: [] })),
      api('/contracts?limit=100&active=true').catch(() => ({ items: [] }))
    ]).then(([b, c, ctr]) => { setBranches(b.items || []); setCustomers(c.items || []); setContracts(ctr.items || []); });
  }, []);

  async function openDetail(id: string) {
    try { setChosen(await api('/bookings/' + id)); setCreating(false); } catch (e) { setError((e as Error).message); }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const row = await api('/bookings', {
        method: 'POST',
        body: JSON.stringify({
          branchId: form.branchId,
          customerId: form.customerId,
          contractId: form.contractId || null,
          customerPoNumber: form.customerPoNumber || null,
          serviceCategory: form.serviceCategory || 'FTL',
          loadType: form.loadType || 'FTL',
          pickupAddress: form.pickupAddress,
          pickupCity: form.pickupCity,
          deliveryAddress: form.deliveryAddress,
          deliveryCity: form.deliveryCity,
          requestedVehicleType: form.requestedVehicleType || null,
          totalPackages: Number(form.totalPackages || 1),
          actualWeight: String(form.actualWeight || '1000'),
          chargeableWeight: String(form.chargeableWeight || form.actualWeight || '1000'),
          baseFreight: String(form.baseFreight || '0'),
          taxRatePct: String(form.taxRatePct || '0'),
          paymentTerms: form.paymentTerms || null,
          specialInstructions: form.specialInstructions || null
        })
      });
      setCreating(false);
      setNotice(`Booking ${row.bookingNumber} created`);
      refresh();
      openDetail(row.id);
    } catch (err) { setError((err as Error).message); }
  }

  async function changeStatus(next: string) {
    if (!chosen) return;
    let reason: string | undefined;
    if (['ON_HOLD', 'CANCELLED'].includes(next)) {
      const r = prompt(`Enter reason for ${next.replaceAll('_', ' ').toLowerCase()}:`);
      if (!r?.trim()) return;
      reason = r.trim();
    }
    try {
      await api(`/bookings/${chosen.id}/status`, { method: 'PATCH', body: JSON.stringify({ status: next, reason }) });
      setNotice(`Booking updated to ${next.replaceAll('_', ' ')}`);
      refresh();
      openDetail(chosen.id);
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <>
      <div className="flex flex-wrap justify-between gap-4 items-center mb-6">
        <div>
          <div className="text-sm text-slate-500">Bookings & Consignments / Bookings</div>
          <h1 className="text-3xl font-bold text-navy-950 mt-1">Bookings & Orders</h1>
          <p className="text-slate-500 mt-1">Confirm customer bookings and queue them for Phase 3 dispatch planning.</p>
        </div>
        {canWrite && (
          <button className="btn btn-primary" onClick={() => { setCreating(true); setChosen(null); setForm({ branchId: branchId || branches[0]?.id || '', serviceCategory: 'FTL', loadType: 'FTL', totalPackages: 1, actualWeight: '1000', chargeableWeight: '1000', taxRatePct: '0' }); }}>
            <Plus size={18} /> Direct Booking
          </button>
        )}
      </div>

      {notice && <div role="status" className="bg-green-50 text-green-800 rounded p-3 mb-4">{notice}</div>}
      {error && <div role="alert" className="bg-red-50 text-red-700 rounded p-3 mb-4">{error}</div>}

      <div className="card overflow-hidden">
        <div className="p-4 flex flex-wrap gap-3 border-b">
          <div className="relative flex-1 min-w-52">
            <Search className="absolute top-3 left-3 text-slate-400" size={17} />
            <input aria-label="Search bookings" placeholder="Search booking #, PO #, city…" className="field pl-10" value={q} onChange={e => setQ(e.target.value)} />
          </div>
          <select aria-label="Filter by status" className="field max-w-48" value={status} onChange={e => setStatus(e.target.value)}>
            <option value="">All statuses</option>
            {STATUSES.map(s => <option key={s} value={s}>{s.replaceAll('_', ' ')}</option>)}
          </select>
        </div>

        {loading ? <div className="p-12 text-center text-slate-500">Loading bookings…</div> : items.length === 0 ? (
          <div className="p-12 text-center">
            <div className="mx-auto w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center mb-3"><PackageCheck size={22} /></div>
            <div className="font-semibold">No bookings recorded</div>
            <p className="text-slate-500 text-sm mt-1">Convert an accepted quotation or create a direct contract booking.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500">
                <tr><th className="text-left p-4">Booking #</th><th className="text-left p-4">Customer</th><th className="text-left p-4">Route</th><th className="text-left p-4">Freight</th><th className="text-left p-4">Consignments</th><th className="text-left p-4">Status</th><th className="text-right p-4">Action</th></tr>
              </thead>
              <tbody>
                {items.map(row => (
                  <tr key={row.id} className="border-t hover:bg-slate-50">
                    <td className="p-4 font-semibold whitespace-nowrap">{row.bookingNumber}{row.quotation && <div className="text-xs text-slate-400">From {row.quotation.quotationNumber}</div>}</td>
                    <td className="p-4">{row.customer?.displayName}</td>
                    <td className="p-4 whitespace-nowrap">{row.pickupCity} → {row.deliveryCity}</td>
                    <td className="p-4 font-semibold whitespace-nowrap">{fmtMoney(row.totalFreight)}</td>
                    <td className="p-4">{row._count?.consignments || 0} CN / {row._count?.lorryReceipts || 0} LR</td>
                    <td className="p-4 whitespace-nowrap"><StatusBadge status={row.status} /></td>
                    <td className="p-4 text-right"><button className="text-navy-700 font-semibold hover:underline" onClick={() => openDetail(row.id)}>View</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {(creating || chosen) && (
        <div className="fixed inset-0 bg-navy-950/50 z-30 flex justify-end" onMouseDown={e => { if (e.target === e.currentTarget) { setCreating(false); setChosen(null); } }}>
          <div className="bg-white w-full max-w-2xl h-full overflow-y-auto shadow-xl">
            <div className="sticky top-0 bg-white border-b px-6 py-5 flex items-center justify-between">
              <div><h2 className="text-xl font-bold">{creating ? 'New Direct Booking' : chosen?.bookingNumber}</h2>{chosen && <StatusBadge status={chosen.status} />}</div>
              <button aria-label="Close" onClick={() => { setCreating(false); setChosen(null); }}><X size={20} /></button>
            </div>
            {creating ? (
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
                  <label className="text-sm font-medium">Contract (optional)
                    <select className="field mt-1" value={form.contractId || ''} onChange={e => setForm({ ...form, contractId: e.target.value })}>
                      <option value="">None</option>
                      {contracts.map(c => <option key={c.id} value={c.id}>{c.contractNumber} · {c.title}</option>)}
                    </select>
                  </label>
                  <label className="text-sm font-medium">Customer PO #<input className="field mt-1" value={form.customerPoNumber || ''} onChange={e => setForm({ ...form, customerPoNumber: e.target.value })} /></label>
                  <label className="text-sm font-medium">Pickup City *<input required className="field mt-1" value={form.pickupCity || ''} onChange={e => setForm({ ...form, pickupCity: e.target.value })} /></label>
                  <label className="text-sm font-medium">Delivery City *<input required className="field mt-1" value={form.deliveryCity || ''} onChange={e => setForm({ ...form, deliveryCity: e.target.value })} /></label>
                  <label className="text-sm font-medium sm:col-span-2">Pickup Address *<input required className="field mt-1" value={form.pickupAddress || ''} onChange={e => setForm({ ...form, pickupAddress: e.target.value })} /></label>
                  <label className="text-sm font-medium sm:col-span-2">Delivery Address *<input required className="field mt-1" value={form.deliveryAddress || ''} onChange={e => setForm({ ...form, deliveryAddress: e.target.value })} /></label>
                  <label className="text-sm font-medium">Packages *<input type="number" min={1} required className="field mt-1" value={form.totalPackages || 1} onChange={e => setForm({ ...form, totalPackages: e.target.value })} /></label>
                  <label className="text-sm font-medium">Chargeable Weight (kg) *<input type="number" step="0.01" required className="field mt-1" value={form.chargeableWeight || ''} onChange={e => setForm({ ...form, chargeableWeight: e.target.value, actualWeight: e.target.value })} /></label>
                  <label className="text-sm font-medium">Base Freight (INR) *<input type="number" step="0.01" required className="field mt-1" value={form.baseFreight ?? ''} onChange={e => setForm({ ...form, baseFreight: e.target.value })} /></label>
                  <label className="text-sm font-medium">Tax Rate (%)<input type="number" step="0.01" className="field mt-1" value={form.taxRatePct ?? '0'} onChange={e => setForm({ ...form, taxRatePct: e.target.value })} /></label>
                </div>
                <div className="flex gap-3 pt-4"><button className="btn btn-primary">Create Booking</button><button type="button" className="btn btn-secondary" onClick={() => setCreating(false)}>Cancel</button></div>
              </form>
            ) : chosen && (
              <div className="p-6 space-y-5 text-sm">
                {chosen.creditWarningNote && (
                  <div className="bg-amber-50 border border-amber-200 text-amber-900 p-3 rounded flex gap-2 items-start">
                    <AlertTriangle size={18} className="shrink-0 mt-0.5" />
                    <div><strong>Credit Limit Notice ({chosen.creditCheckStatus}):</strong> {chosen.creditWarningNote}</div>
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  {canConfirm && ['DRAFT', 'PENDING_CONFIRMATION', 'ON_HOLD'].includes(chosen.status) && <button className="btn btn-primary text-sm" onClick={() => changeStatus('CONFIRMED')}>Confirm Booking</button>}
                  {canConfirm && chosen.status === 'CONFIRMED' && <button className="btn btn-secondary text-sm" onClick={() => changeStatus('AWAITING_VEHICLE_ALLOCATION')}>Queue Awaiting Allocation</button>}
                  {canWrite && !['ON_HOLD', 'CANCELLED'].includes(chosen.status) && <button className="btn btn-secondary text-sm" onClick={() => changeStatus('ON_HOLD')}>Place On Hold</button>}
                  {canCancel && chosen.status !== 'CANCELLED' && <button className="btn btn-secondary text-sm text-red-700" onClick={() => changeStatus('CANCELLED')}>Cancel Booking</button>}
                </div>

                {chosen.readyForDispatch && (
                  <div className="bg-violet-50 text-violet-900 p-3 rounded">
                    Available in the Phase 3 dispatch planning queue (no vehicle allocated in Phase 2).
                  </div>
                )}

                <dl className="divide-y">
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Customer</dt><dd className="col-span-2 font-medium">{chosen.customer?.displayName}</dd></div>
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Route</dt><dd className="col-span-2">{chosen.pickupCity} → {chosen.deliveryCity} ({chosen.serviceCategory} / {chosen.loadType})</dd></div>
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Cargo</dt><dd className="col-span-2">{chosen.totalPackages} pkgs · {chosen.actualWeight}/{chosen.chargeableWeight} kg</dd></div>
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Total Freight</dt><dd className="col-span-2 font-bold">{fmtMoney(chosen.totalFreight)}</dd></div>
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Booking Date</dt><dd className="col-span-2">{fmtDate(chosen.bookingDate)}</dd></div>
                </dl>

                <div className="border-t pt-4">
                  <div className="flex justify-between items-center mb-2">
                    <h3 className="font-bold">Consignments ({chosen.consignments?.length || 0})</h3>
                    <button className="text-navy-700 font-semibold" onClick={() => { setChosen(null); onNavigate('consignments'); }}>Manage Consignments →</button>
                  </div>
                  {(chosen.consignments || []).map((c: Row) => (
                    <div key={c.id} className="py-2 border-b flex justify-between"><span>{c.consignmentNumber} · {c.consignorName} → {c.consigneeName}</span><StatusBadge status={c.status} /></div>
                  ))}
                </div>

                <div className="border-t pt-4"><h3 className="font-bold mb-2">Activity History</h3><ActivityTimeline activities={chosen.activities} /></div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
