import React, { useEffect, useState } from 'react';
import { Boxes, Download, FileCheck2, Plus, Search, X } from 'lucide-react';
import { api } from '../api';
import { ActivityTimeline, fmtDate, fmtMoney, Me, Row, StatusBadge } from './shared';

const PAY_MODES = ['PAID', 'TO_PAY', 'TO_BE_BILLED'];

export function ConsignmentsPage({ me, branchId, onNavigate }: { me: Me; branchId: string; onNavigate: (s: string) => void }) {
  const [items, setItems] = useState<Row[]>([]);
  const [q, setQ] = useState('');
  const [payMode, setPayMode] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [bookings, setBookings] = useState<Row[]>([]);
  const [chosen, setChosen] = useState<Row | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<Row>({ freightPaymentMode: 'TO_BE_BILLED' });

  const canWrite = me.permissions.includes('consignments.write');
  const canLr = me.permissions.includes('lorry_receipts.write');

  const refresh = () => {
    setLoading(true);
    const p = new URLSearchParams({ limit: '50' });
    if (q) p.set('q', q);
    if (payMode) p.set('freightPaymentMode', payMode);
    if (branchId) p.set('branchId', branchId);
    api('/consignments?' + p).then(d => { setItems(d.items); setError(''); }).catch(e => setError(e.message)).finally(() => setLoading(false));
  };

  useEffect(refresh, [q, payMode, branchId]);
  useEffect(() => {
    api('/bookings?limit=100').then(d => setBookings((d.items || []).filter((b: Row) => b.status !== 'CANCELLED'))).catch(() => {});
  }, []);

  function selectBooking(bookingId: string) {
    const b = bookings.find(x => x.id === bookingId);
    setForm({
      ...form,
      bookingId,
      consignorName: b?.customer?.displayName || form.consignorName || '',
      originCity: b?.pickupCity || '',
      originAddress: b?.pickupAddress || '',
      destinationCity: b?.deliveryCity || '',
      destinationAddress: b?.deliveryAddress || '',
      packageCount: b?.totalPackages || 1,
      actualWeight: b?.actualWeight || '1000',
      chargeableWeight: b?.chargeableWeight || '1000',
      freightAmount: b?.totalFreight || '0'
    });
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const row = await api('/consignments', {
        method: 'POST',
        body: JSON.stringify({
          bookingId: form.bookingId,
          consignorName: form.consignorName,
          consignorAddress: form.consignorAddress || form.originAddress,
          consignorGstin: form.consignorGstin || null,
          consigneeName: form.consigneeName,
          consigneeAddress: form.consigneeAddress || form.destinationAddress,
          consigneeGstin: form.consigneeGstin || null,
          originCity: form.originCity,
          originAddress: form.originAddress,
          destinationCity: form.destinationCity,
          destinationAddress: form.destinationAddress,
          goodsDescription: form.goodsDescription,
          packagingType: form.packagingType || null,
          packageCount: Number(form.packageCount || 1),
          actualWeight: String(form.actualWeight || '0'),
          chargeableWeight: String(form.chargeableWeight || form.actualWeight || '0'),
          declaredValue: form.declaredValue ? String(form.declaredValue) : null,
          customerInvoiceNumber: form.customerInvoiceNumber || null,
          ewayBillNumber: form.ewayBillNumber || null,
          freightPaymentMode: form.freightPaymentMode,
          freightAmount: String(form.freightAmount || '0'),
          handlingInstructions: form.handlingInstructions || null
        })
      });
      setCreating(false);
      setNotice(`Consignment ${row.consignmentNumber} created`);
      refresh();
      setChosen(await api('/consignments/' + row.id));
    } catch (err) { setError((err as Error).message); }
  }

  async function prepareDraftLr(consignmentId: string) {
    try {
      const lr = await api('/lorry-receipts', { method: 'POST', body: JSON.stringify({ consignmentId }) });
      setNotice(`Draft ${lr.terminology} ${lr.lrNumber} prepared (Awaiting Vehicle Allocation)`);
      refresh();
      setChosen(await api('/consignments/' + consignmentId));
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <>
      <div className="flex flex-wrap justify-between gap-4 items-center mb-6">
        <div>
          <div className="text-sm text-slate-500">Bookings & Consignments / Consignments</div>
          <h1 className="text-3xl font-bold text-navy-950 mt-1">Consignment Register</h1>
          <p className="text-slate-500 mt-1">Manage multiple consignments per booking and prepare draft LR / GR / Bilty notes.</p>
        </div>
        {canWrite && (
          <button className="btn btn-primary" onClick={() => { setCreating(true); setChosen(null); setForm({ freightPaymentMode: 'TO_BE_BILLED' }); }}>
            <Plus size={18} /> New Consignment
          </button>
        )}
      </div>

      {notice && <div role="status" className="bg-green-50 text-green-800 rounded p-3 mb-4">{notice}</div>}
      {error && <div role="alert" className="bg-red-50 text-red-700 rounded p-3 mb-4">{error}</div>}

      <div className="card overflow-hidden">
        <div className="p-4 flex flex-wrap gap-3 border-b">
          <div className="relative flex-1 min-w-52">
            <Search className="absolute top-3 left-3 text-slate-400" size={17} />
            <input aria-label="Search consignments" placeholder="Search CN #, consignor, consignee, invoice, e-way bill…" className="field pl-10" value={q} onChange={e => setQ(e.target.value)} />
          </div>
          <select aria-label="Filter by freight payment mode" className="field max-w-44" value={payMode} onChange={e => setPayMode(e.target.value)}>
            <option value="">All payment modes</option>
            {PAY_MODES.map(m => <option key={m} value={m}>{m.replaceAll('_', ' ')}</option>)}
          </select>
        </div>

        {loading ? <div className="p-12 text-center text-slate-500">Loading consignments…</div> : items.length === 0 ? (
          <div className="p-12 text-center">
            <div className="mx-auto w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center mb-3"><Boxes size={22} /></div>
            <div className="font-semibold">No consignments recorded</div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500">
                <tr><th className="text-left p-4">Consignment #</th><th className="text-left p-4">Booking</th><th className="text-left p-4">Consignor → Consignee</th><th className="text-left p-4">Route</th><th className="text-left p-4">Payment</th><th className="text-left p-4">Status</th><th className="text-right p-4">Action</th></tr>
              </thead>
              <tbody>
                {items.map(row => (
                  <tr key={row.id} className="border-t hover:bg-slate-50">
                    <td className="p-4 font-semibold whitespace-nowrap">{row.consignmentNumber}</td>
                    <td className="p-4 whitespace-nowrap">{row.booking?.bookingNumber}</td>
                    <td className="p-4">{row.consignorName} → {row.consigneeName}</td>
                    <td className="p-4 whitespace-nowrap">{row.originCity} → {row.destinationCity}</td>
                    <td className="p-4 whitespace-nowrap">{row.freightPaymentMode.replaceAll('_', ' ')}</td>
                    <td className="p-4 whitespace-nowrap"><StatusBadge status={row.status} /></td>
                    <td className="p-4 text-right"><button className="text-navy-700 font-semibold hover:underline" onClick={async () => setChosen(await api('/consignments/' + row.id))}>View</button></td>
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
              <h2 className="text-xl font-bold">{creating ? 'New Consignment' : chosen?.consignmentNumber}</h2>
              <button aria-label="Close" onClick={() => { setCreating(false); setChosen(null); }}><X size={20} /></button>
            </div>
            {creating ? (
              <form onSubmit={save} className="p-6 space-y-4">
                <div className="grid sm:grid-cols-2 gap-4">
                  <label className="text-sm font-medium sm:col-span-2">Booking *
                    <select required className="field mt-1" value={form.bookingId || ''} onChange={e => selectBooking(e.target.value)}>
                      <option value="">Select booking…</option>
                      {bookings.map(b => <option key={b.id} value={b.id}>{b.bookingNumber} · {b.customer?.displayName} ({b.pickupCity} → {b.deliveryCity})</option>)}
                    </select>
                  </label>
                  <label className="text-sm font-medium">Consignor Name *<input required className="field mt-1" value={form.consignorName || ''} onChange={e => setForm({ ...form, consignorName: e.target.value })} /></label>
                  <label className="text-sm font-medium">Consignee Name *<input required className="field mt-1" value={form.consigneeName || ''} onChange={e => setForm({ ...form, consigneeName: e.target.value })} /></label>
                  <label className="text-sm font-medium">Origin City *<input required className="field mt-1" value={form.originCity || ''} onChange={e => setForm({ ...form, originCity: e.target.value })} /></label>
                  <label className="text-sm font-medium">Destination City *<input required className="field mt-1" value={form.destinationCity || ''} onChange={e => setForm({ ...form, destinationCity: e.target.value })} /></label>
                  <label className="text-sm font-medium sm:col-span-2">Origin / Consignor Address *<input required className="field mt-1" value={form.originAddress || ''} onChange={e => setForm({ ...form, originAddress: e.target.value, consignorAddress: e.target.value })} /></label>
                  <label className="text-sm font-medium sm:col-span-2">Destination / Consignee Address *<input required className="field mt-1" value={form.destinationAddress || ''} onChange={e => setForm({ ...form, destinationAddress: e.target.value, consigneeAddress: e.target.value })} /></label>
                  <label className="text-sm font-medium sm:col-span-2">Goods Description *<input required className="field mt-1" value={form.goodsDescription || ''} onChange={e => setForm({ ...form, goodsDescription: e.target.value })} /></label>
                  <label className="text-sm font-medium">Freight Payment Mode *
                    <select className="field mt-1" value={form.freightPaymentMode} onChange={e => setForm({ ...form, freightPaymentMode: e.target.value })}>
                      {PAY_MODES.map(m => <option key={m} value={m}>{m.replaceAll('_', ' ')}</option>)}
                    </select>
                  </label>
                  <label className="text-sm font-medium">Freight Amount (INR)<input type="number" step="0.01" className="field mt-1" value={form.freightAmount ?? '0'} onChange={e => setForm({ ...form, freightAmount: e.target.value })} /></label>
                  <label className="text-sm font-medium">Packages *<input type="number" min={1} required className="field mt-1" value={form.packageCount || 1} onChange={e => setForm({ ...form, packageCount: e.target.value })} /></label>
                  <label className="text-sm font-medium">Chargeable Weight (kg) *<input type="number" step="0.01" required className="field mt-1" value={form.chargeableWeight || ''} onChange={e => setForm({ ...form, chargeableWeight: e.target.value, actualWeight: e.target.value })} /></label>
                  <label className="text-sm font-medium">Customer Invoice #<input className="field mt-1" value={form.customerInvoiceNumber || ''} onChange={e => setForm({ ...form, customerInvoiceNumber: e.target.value })} /></label>
                  <label className="text-sm font-medium">E-Way Bill #<input className="field mt-1" value={form.ewayBillNumber || ''} onChange={e => setForm({ ...form, ewayBillNumber: e.target.value })} /></label>
                </div>
                <div className="flex gap-3 pt-4"><button className="btn btn-primary">Create Consignment</button><button type="button" className="btn btn-secondary" onClick={() => setCreating(false)}>Cancel</button></div>
              </form>
            ) : chosen && (
              <div className="p-6 space-y-5 text-sm">
                <div className="flex gap-2">
                  <StatusBadge status={chosen.status} />
                  {canLr && chosen.status !== 'CANCELLED' && <button className="btn btn-primary text-sm" onClick={() => prepareDraftLr(chosen.id)}>Prepare Draft LR / GR / Bilty</button>}
                </div>
                <dl className="divide-y">
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Booking</dt><dd className="col-span-2">{chosen.booking?.bookingNumber}</dd></div>
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Consignor</dt><dd className="col-span-2">{chosen.consignorName} · {chosen.consignorAddress}</dd></div>
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Consignee</dt><dd className="col-span-2">{chosen.consigneeName} · {chosen.consigneeAddress}</dd></div>
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Goods</dt><dd className="col-span-2">{chosen.goodsDescription} ({chosen.packageCount} pkgs · {chosen.chargeableWeight} kg)</dd></div>
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Invoice / E-Way Bill</dt><dd className="col-span-2">{chosen.customerInvoiceNumber || '—'} / {chosen.ewayBillNumber || '—'}</dd></div>
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Freight</dt><dd className="col-span-2 font-semibold">{fmtMoney(chosen.freightAmount)} ({chosen.freightPaymentMode.replaceAll('_', ' ')})</dd></div>
                </dl>
                {chosen.lorryReceipts?.length > 0 && (
                  <div className="border-t pt-4">
                    <div className="flex justify-between items-center mb-2"><h3 className="font-bold">Lorry Receipts</h3><button className="text-navy-700 font-semibold" onClick={() => { setChosen(null); onNavigate('lorry_receipts'); }}>Open Lorry Receipts →</button></div>
                    {chosen.lorryReceipts.map((lr: Row) => <div key={lr.id} className="py-2 border-b flex justify-between"><span>{lr.terminology} {lr.lrNumber}</span><StatusBadge status={lr.status} /></div>)}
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

export function LorryReceiptsPage({ me, branchId }: { me: Me; branchId: string }) {
  const [items, setItems] = useState<Row[]>([]);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [chosen, setChosen] = useState<Row | null>(null);
  const [copies, setCopies] = useState<string[]>(['CONSIGNOR', 'CONSIGNEE', 'TRANSPORTER', 'DRIVER']);

  const canWrite = me.permissions.includes('lorry_receipts.write');
  const canCancel = me.permissions.includes('lorry_receipts.cancel');

  const refresh = () => {
    setLoading(true);
    const p = new URLSearchParams({ limit: '50' });
    if (q) p.set('q', q);
    if (status) p.set('status', status);
    if (branchId) p.set('branchId', branchId);
    api('/lorry-receipts?' + p).then(d => { setItems(d.items); setError(''); }).catch(e => setError(e.message)).finally(() => setLoading(false));
  };

  useEffect(refresh, [q, status, branchId]);

  async function amendLr() {
    if (!chosen) return;
    const reason = prompt('Enter reason for amending this document:');
    if (!reason?.trim()) return;
    try {
      await api(`/lorry-receipts/${chosen.id}/amend`, { method: 'PATCH', body: JSON.stringify({ reason: reason.trim() }) });
      setNotice('Document amended and previous version preserved');
      refresh();
      setChosen(await api('/lorry-receipts/' + chosen.id));
    } catch (err) { setError((err as Error).message); }
  }

  async function cancelLr() {
    if (!chosen) return;
    const reason = prompt('Enter mandatory cancellation reason (cancelled numbers are never reused):');
    if (!reason?.trim()) return;
    try {
      await api(`/lorry-receipts/${chosen.id}/cancel`, { method: 'PATCH', body: JSON.stringify({ reason: reason.trim() }) });
      setNotice('Document cancelled; number will not be reused');
      refresh();
      setChosen(await api('/lorry-receipts/' + chosen.id));
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <>
      <div className="mb-6">
        <div className="text-sm text-slate-500">Bookings & Consignments / Lorry Receipts</div>
        <h1 className="text-3xl font-bold text-navy-950 mt-1">Lorry Receipts (LR / GR / Bilty)</h1>
        <p className="text-slate-500 mt-1">Draft consignment notes await Phase 3 vehicle allocation before final issuance.</p>
      </div>

      {notice && <div role="status" className="bg-green-50 text-green-800 rounded p-3 mb-4">{notice}</div>}
      {error && <div role="alert" className="bg-red-50 text-red-700 rounded p-3 mb-4">{error}</div>}

      <div className="card overflow-hidden">
        <div className="p-4 flex flex-wrap gap-3 border-b">
          <div className="relative flex-1 min-w-52">
            <Search className="absolute top-3 left-3 text-slate-400" size={17} />
            <input aria-label="Search lorry receipts" placeholder="Search LR / GR / Bilty #…" className="field pl-10" value={q} onChange={e => setQ(e.target.value)} />
          </div>
          <select aria-label="Filter by status" className="field max-w-48" value={status} onChange={e => setStatus(e.target.value)}>
            <option value="">All statuses</option>
            {['DRAFT', 'AWAITING_VEHICLE_ALLOCATION', 'ISSUED', 'AMENDED', 'CANCELLED'].map(s => <option key={s} value={s}>{s.replaceAll('_', ' ')}</option>)}
          </select>
        </div>

        {loading ? <div className="p-12 text-center text-slate-500">Loading lorry receipts…</div> : items.length === 0 ? (
          <div className="p-12 text-center">
            <div className="mx-auto w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center mb-3"><FileCheck2 size={22} /></div>
            <div className="font-semibold">No lorry receipts prepared yet</div>
            <p className="text-slate-500 text-sm mt-1">Open a consignment to prepare a draft LR / GR / Bilty.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500">
                <tr><th className="text-left p-4">Document #</th><th className="text-left p-4">Type</th><th className="text-left p-4">Consignment</th><th className="text-left p-4">Route</th><th className="text-left p-4">Payment</th><th className="text-left p-4">Status</th><th className="text-right p-4">Action</th></tr>
              </thead>
              <tbody>
                {items.map(row => (
                  <tr key={row.id} className="border-t hover:bg-slate-50">
                    <td className="p-4 font-semibold whitespace-nowrap">{row.lrNumber} <span className="text-xs text-slate-400">v{row.versionNumber}</span></td>
                    <td className="p-4">{row.terminology}</td>
                    <td className="p-4 whitespace-nowrap">{row.consignment?.consignmentNumber}</td>
                    <td className="p-4 whitespace-nowrap">{row.consignment?.originCity} → {row.consignment?.destinationCity}</td>
                    <td className="p-4 whitespace-nowrap">{row.freightPaymentMode.replaceAll('_', ' ')}</td>
                    <td className="p-4 whitespace-nowrap"><StatusBadge status={row.status} /></td>
                    <td className="p-4 text-right"><button className="text-navy-700 font-semibold hover:underline" onClick={async () => setChosen(await api('/lorry-receipts/' + row.id))}>View</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {chosen && (
        <div className="fixed inset-0 bg-navy-950/50 z-30 flex justify-end" onMouseDown={e => { if (e.target === e.currentTarget) setChosen(null); }}>
          <div className="bg-white w-full max-w-2xl h-full overflow-y-auto shadow-xl">
            <div className="sticky top-0 bg-white border-b px-6 py-5 flex items-center justify-between">
              <div><h2 className="text-xl font-bold">{chosen.terminology} {chosen.lrNumber} (v{chosen.versionNumber})</h2><StatusBadge status={chosen.status} /></div>
              <button aria-label="Close" onClick={() => setChosen(null)}><X size={20} /></button>
            </div>
            <div className="p-6 space-y-5 text-sm">
              {['DRAFT', 'AWAITING_VEHICLE_ALLOCATION'].includes(chosen.status) && (
                <div className="bg-violet-50 border border-violet-200 text-violet-900 p-3 rounded">
                  <strong>Draft / Awaiting Vehicle Allocation:</strong> Vehicle registration and driver details are assigned in Phase 3 dispatch before issuing a final LR.
                </div>
              )}

              <div className="card p-4 space-y-3">
                <div className="font-semibold">Printable Copies</div>
                <div className="flex flex-wrap gap-3">
                  {['CONSIGNOR', 'CONSIGNEE', 'TRANSPORTER', 'DRIVER'].map(c => (
                    <label key={c} className="flex items-center gap-1.5 text-xs">
                      <input type="checkbox" checked={copies.includes(c)} onChange={e => setCopies(e.target.checked ? [...copies, c] : copies.filter(x => x !== c))} /> {c}
                    </label>
                  ))}
                </div>
                <div className="flex flex-wrap gap-2">
                  <a className="btn btn-primary text-sm" href={`/api/lorry-receipts/${chosen.id}/pdf?copies=${copies.join(',') || 'CONSIGNOR'}`} target="_blank" rel="noreferrer"><Download size={15} /> Download / Print PDF</a>
                  {canWrite && chosen.status !== 'CANCELLED' && <button className="btn btn-secondary text-sm" onClick={amendLr}>Amend</button>}
                  {canCancel && chosen.status !== 'CANCELLED' && <button className="btn btn-secondary text-sm text-red-700" onClick={cancelLr}>Cancel Document</button>}
                </div>
              </div>

              <dl className="divide-y">
                <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Date</dt><dd className="col-span-2">{fmtDate(chosen.lrDate)}</dd></div>
                <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Consignor</dt><dd className="col-span-2">{chosen.documentSnapshot?.consignorName}</dd></div>
                <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Consignee</dt><dd className="col-span-2">{chosen.documentSnapshot?.consigneeName}</dd></div>
                <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Vehicle / Driver</dt><dd className="col-span-2">{chosen.vehicleNumber || 'Awaiting Allocation'} / {chosen.driverName || 'Awaiting Allocation'}</dd></div>
                <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Freight Mode</dt><dd className="col-span-2">{chosen.freightPaymentMode.replaceAll('_', ' ')} · {fmtMoney(chosen.documentSnapshot?.freightAmount)}</dd></div>
              </dl>

              {chosen.versions?.length > 0 && (
                <div className="border-t pt-4">
                  <h3 className="font-bold mb-2">Version History</h3>
                  {chosen.versions.map((v: Row) => <div key={v.id} className="py-1.5 border-b text-xs flex justify-between"><span>v{v.versionNumber} · {v.status} · {v.reason || ''}</span><span className="text-slate-500">{fmtDate(v.createdAt)}</span></div>)}
                </div>
              )}

              <div className="border-t pt-4"><h3 className="font-bold mb-2">Activity History</h3><ActivityTimeline activities={chosen.activities} /></div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
