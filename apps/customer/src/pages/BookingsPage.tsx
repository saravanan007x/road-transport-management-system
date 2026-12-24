import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Upload } from 'lucide-react';
import { customerApi } from '../api';

export function BookingsPage({ me }: { me: any }) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<'list' | 'new' | 'bulk'>('list');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [csvText, setCsvText] = useState('pickup_city,pickup_address,delivery_city,delivery_address,goods_description,package_count,actual_weight,service_category,load_type,customer_po\nChennai,Ambattur IE,Bengaluru,Peenya Phase 2,Industrial Valves,15,2200,FTL,FTL,PO-2026-01');
  const [preview, setPreview] = useState<any>(null);
  const [form, setForm] = useState({
    quotationId: '',
    customerPoNumber: '',
    serviceCategory: 'FTL',
    loadType: 'FTL',
    pickupCity: '',
    pickupAddress: '',
    deliveryCity: '',
    deliveryAddress: '',
    consignorName: me.customer.displayName,
    consigneeName: '',
    goodsDescription: '',
    packageCount: 10,
    actualWeight: 1000,
    freightPaymentMode: 'TO_BE_BILLED'
  });

  const bookingsQuery = useQuery({ queryKey: ['cp-bookings'], queryFn: () => customerApi('/customer-portal/bookings') });
  const qtnQuery = useQuery({ queryKey: ['cp-quotations-accepted'], queryFn: () => customerApi('/customer-portal/quotations') });

  async function submitBooking(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const created = await customerApi('/customer-portal/bookings', {
        method: 'POST',
        body: JSON.stringify({
          quotationId: form.quotationId || null,
          submitImmediately: true,
          customerPoNumber: form.customerPoNumber || undefined,
          serviceCategory: form.serviceCategory,
          loadType: form.loadType,
          pickupCity: form.pickupCity,
          pickupAddress: form.pickupAddress,
          deliveryCity: form.deliveryCity,
          deliveryAddress: form.deliveryAddress,
          consignments: [{
            consignorName: form.consignorName,
            consignorAddress: form.pickupAddress,
            consigneeName: form.consigneeName,
            consigneeAddress: form.deliveryAddress,
            goodsDescription: form.goodsDescription,
            packageCount: Number(form.packageCount),
            actualWeight: Number(form.actualWeight),
            freightPaymentMode: form.freightPaymentMode
          }]
        })
      });
      setNotice(`Booking request ${created.bookingNumber} submitted (status: ${created.customerRequestStatus}).`);
      setTab('list');
      qc.invalidateQueries({ queryKey: ['cp-bookings'] });
    } catch (err) { setError((err as Error).message); }
  }

  async function requestChange(bookingId: string, requestType: 'AMENDMENT' | 'CANCELLATION') {
    const reason = prompt(`Reason for ${requestType.toLowerCase()}:`);
    if (!reason) return;
    try {
      await customerApi(`/customer-portal/bookings/${bookingId}/change-requests`, {
        method: 'POST',
        body: JSON.stringify({ requestType, reason })
      });
      setNotice(`${requestType} request submitted to transport office.`);
      qc.invalidateQueries({ queryKey: ['cp-bookings'] });
    } catch (err) { setError((err as Error).message); }
  }

  async function previewCsv() {
    setError('');
    try { setPreview(await customerApi('/customer-portal/bookings/import-preview', { method: 'POST', body: JSON.stringify({ csvText }) })); }
    catch (err) { setError((err as Error).message); }
  }

  async function applyCsv() {
    setError('');
    try {
      const res = await customerApi('/customer-portal/bookings/import-apply', { method: 'POST', body: JSON.stringify({ csvText }) });
      setNotice(`Created ${res.createdCount} booking request(s) from CSV.`);
      setPreview(null);
      setTab('list');
      qc.invalidateQueries({ queryKey: ['cp-bookings'] });
    } catch (err) { setError((err as Error).message); }
  }

  const acceptedQuotes = (qtnQuery.data?.items || []).filter((q: any) => q.status === 'ACCEPTED' && !q.bookingId);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap justify-between items-center gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Bookings &amp; Shipment Requests</h1>
          <p className="text-sm text-slate-500">Submit booking requests from accepted quotations, contracts, or bulk CSV templates.</p>
        </div>
        <div className="flex gap-2">
          <button className="btn btn-secondary" onClick={() => setTab('bulk')}><Upload size={16} /> Bulk CSV Import</button>
          <button className="btn btn-primary" onClick={() => setTab('new')}><Plus size={16} /> New Booking Request</button>
        </div>
      </div>

      {notice && <div role="status" className="bg-emerald-50 text-emerald-800 p-3 rounded-lg text-sm">{notice}</div>}
      {error && <div role="alert" className="bg-red-50 text-red-700 p-3 rounded-lg text-sm">{error}</div>}

      <div className="flex gap-2">
        {([['list', 'Booking Register'], ['new', 'Create Request'], ['bulk', 'Bulk CSV Upload']] as const).map(([k, lbl]) => (
          <button key={k} onClick={() => setTab(k)} className={`px-3.5 py-2 rounded-lg text-sm font-medium ${tab === k ? 'bg-brand-700 text-white' : 'bg-white border text-slate-700'}`}>{lbl}</button>
        ))}
      </div>

      {tab === 'list' && (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500 text-left">
              <tr><th className="p-4">Booking #</th><th className="p-4">PO Ref</th><th className="p-4">Route</th><th className="p-4">Status</th><th className="p-4 text-right">Actions</th></tr>
            </thead>
            <tbody>
              {(bookingsQuery.data?.items || []).map((b: any) => (
                <tr key={b.id} className="border-t">
                  <td className="p-4 font-semibold">{b.bookingNumber}</td>
                  <td className="p-4">{b.customerPoNumber || '—'}</td>
                  <td className="p-4">{b.pickupCity} → {b.deliveryCity}</td>
                  <td className="p-4"><span className="badge bg-slate-100 text-slate-700">{b.customerRequestStatus || b.status}</span></td>
                  <td className="p-4 text-right space-x-2">
                    {b.status !== 'CANCELLED' && (
                      <>
                        <button className="text-xs font-semibold text-brand-700 hover:underline" onClick={() => requestChange(b.id, 'AMENDMENT')}>Request Amendment</button>
                        <button className="text-xs font-semibold text-red-700 hover:underline" onClick={() => requestChange(b.id, 'CANCELLATION')}>Request Cancel</button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
              {!(bookingsQuery.data?.items || []).length && <tr><td colSpan={5} className="p-8 text-center text-slate-500">No bookings yet.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'new' && (
        <form onSubmit={submitBooking} className="card p-6 space-y-4 max-w-3xl">
          <h2 className="font-bold text-lg">Submit Booking Request</h2>
          {acceptedQuotes.length > 0 && (
            <label className="block text-sm font-medium">Convert Accepted Quotation (optional)
              <select className="field mt-1" value={form.quotationId} onChange={e => {
                const q = acceptedQuotes.find((x: any) => x.id === e.target.value);
                setForm({
                  ...form,
                  quotationId: e.target.value,
                  ...(q ? { pickupCity: q.originCity, pickupAddress: q.originAddress, deliveryCity: q.destinationCity, deliveryAddress: q.destinationAddress, serviceCategory: q.serviceType, loadType: q.loadType } : {})
                });
              }}>
                <option value="">Direct contract / standard booking request</option>
                {acceptedQuotes.map((q: any) => <option key={q.id} value={q.id}>{q.quotationNumber} ({q.originCity} → {q.destinationCity} · INR {q.totalAmount})</option>)}
              </select>
            </label>
          )}
          <div className="grid sm:grid-cols-2 gap-4">
            <label className="text-sm font-medium">Customer PO Reference<input className="field mt-1" value={form.customerPoNumber} onChange={e => setForm({ ...form, customerPoNumber: e.target.value })} /></label>
            <label className="text-sm font-medium">Freight Payment Mode
              <select className="field mt-1" value={form.freightPaymentMode} onChange={e => setForm({ ...form, freightPaymentMode: e.target.value })}>
                <option value="TO_BE_BILLED">To Be Billed</option><option value="PAID">Paid</option><option value="TO_PAY">To Pay</option>
              </select>
            </label>
            <label className="text-sm font-medium">Pickup City *<input required className="field mt-1" value={form.pickupCity} onChange={e => setForm({ ...form, pickupCity: e.target.value })} /></label>
            <label className="text-sm font-medium">Delivery City *<input required className="field mt-1" value={form.deliveryCity} onChange={e => setForm({ ...form, deliveryCity: e.target.value })} /></label>
            <label className="text-sm font-medium">Pickup Address *<input required className="field mt-1" value={form.pickupAddress} onChange={e => setForm({ ...form, pickupAddress: e.target.value })} /></label>
            <label className="text-sm font-medium">Delivery Address *<input required className="field mt-1" value={form.deliveryAddress} onChange={e => setForm({ ...form, deliveryAddress: e.target.value })} /></label>
            <label className="text-sm font-medium">Consignor Name *<input required className="field mt-1" value={form.consignorName} onChange={e => setForm({ ...form, consignorName: e.target.value })} /></label>
            <label className="text-sm font-medium">Consignee Name *<input required className="field mt-1" value={form.consigneeName} onChange={e => setForm({ ...form, consigneeName: e.target.value })} /></label>
            <label className="text-sm font-medium">Goods Description *<input required className="field mt-1" value={form.goodsDescription} onChange={e => setForm({ ...form, goodsDescription: e.target.value })} /></label>
            <div className="grid grid-cols-2 gap-2">
              <label className="text-sm font-medium">Packages *<input required type="number" min={1} className="field mt-1" value={form.packageCount} onChange={e => setForm({ ...form, packageCount: Number(e.target.value) })} /></label>
              <label className="text-sm font-medium">Weight (kg) *<input required type="number" min={1} className="field mt-1" value={form.actualWeight} onChange={e => setForm({ ...form, actualWeight: Number(e.target.value) })} /></label>
            </div>
          </div>
          <div className="text-xs text-slate-500">All customer booking requests enter <strong>CUSTOMER_SUBMITTED</strong> status and require transport office confirmation before dispatch.</div>
          <button type="submit" className="btn btn-primary">Submit Booking Request</button>
        </form>
      )}

      {tab === 'bulk' && (
        <div className="card p-6 space-y-4 max-w-4xl">
          <h2 className="font-bold text-lg">Bulk Shipment Booking Upload (CSV)</h2>
          <textarea className="field font-mono text-xs" rows={6} value={csvText} onChange={e => setCsvText(e.target.value)} />
          <div className="flex gap-3">
            <button type="button" className="btn btn-secondary" onClick={previewCsv}>Validate &amp; Preview</button>
            {preview && preview.errorCount === 0 && <button type="button" className="btn btn-primary" onClick={applyCsv}>Create {preview.validCount} Booking Request(s)</button>}
          </div>
          {preview && (
            <div className="text-sm bg-slate-50 rounded-lg p-4">
              Valid rows: <strong>{preview.validCount}</strong> · Errors: <strong className={preview.errorCount ? 'text-red-700' : 'text-emerald-700'}>{preview.errorCount}</strong>
              {preview.rows.map((r: any) => (
                <div key={r.rowNumber} className="text-xs mt-1">
                  Row {r.rowNumber}: {r.valid ? `OK — ${r.data.pickupCity} → ${r.data.deliveryCity} (${r.data.goodsDescription})` : `ERROR — ${r.errors.join('; ')}`}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
