import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Calculator, Check, Download, MessageSquare, Plus, X } from 'lucide-react';
import { customerApi, portalDownloadUrl } from '../api';

export function QuotationsPage() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<'quotations' | 'enquiries' | 'new'>('quotations');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [estimate, setEstimate] = useState<any>(null);
  const [form, setForm] = useState({
    pickupCity: '',
    pickupAddress: '',
    deliveryCity: '',
    deliveryAddress: '',
    serviceType: 'FTL',
    loadType: 'FTL',
    requiredVehicleType: '32FT',
    description: '',
    packageCount: 10,
    actualWeight: 1000,
    customerNotes: ''
  });

  const qtnQuery = useQuery({ queryKey: ['cp-quotations'], queryFn: () => customerApi('/customer-portal/quotations') });
  const enqQuery = useQuery({ queryKey: ['cp-enquiries'], queryFn: () => customerApi('/customer-portal/enquiries') });

  async function runEstimate() {
    setError('');
    try {
      const res = await customerApi('/customer-portal/enquiries/estimate', {
        method: 'POST',
        body: JSON.stringify({
          originCity: form.pickupCity,
          destinationCity: form.deliveryCity,
          loadType: form.loadType,
          requiredVehicleType: form.requiredVehicleType || undefined,
          actualWeight: Number(form.actualWeight),
          packageCount: Number(form.packageCount)
        })
      });
      setEstimate(res);
    } catch (e) { setError((e as Error).message); }
  }

  async function submitEnquiry(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const created = await customerApi('/customer-portal/enquiries', {
        method: 'POST',
        body: JSON.stringify({
          pickupCity: form.pickupCity,
          pickupAddress: form.pickupAddress,
          deliveryCity: form.deliveryCity,
          deliveryAddress: form.deliveryAddress,
          serviceType: form.serviceType,
          loadType: form.loadType,
          requiredVehicleType: form.requiredVehicleType || undefined,
          customerNotes: form.customerNotes || undefined,
          items: [{ description: form.description, packageCount: Number(form.packageCount), actualWeight: Number(form.actualWeight) }]
        })
      });
      setNotice(`Enquiry ${created.enquiryNumber} submitted to transport office.`);
      setTab('enquiries');
      qc.invalidateQueries({ queryKey: ['cp-enquiries'] });
    } catch (err) { setError((err as Error).message); }
  }

  async function respond(q: any, action: 'ACCEPT' | 'REJECT' | 'CLARIFICATION' | 'REVISION_REQUEST') {
    const note = action === 'ACCEPT' ? 'Accepted via Customer Portal' : prompt(`Add note for ${action}:`) || '';
    setError('');
    try {
      await customerApi(`/customer-portal/quotations/${q.id}/respond`, {
        method: 'POST',
        body: JSON.stringify({ action, versionNumber: q.versionNumber, note })
      });
      setNotice(`Quotation ${q.quotationNumber}: ${action} recorded.`);
      qc.invalidateQueries({ queryKey: ['cp-quotations'] });
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap justify-between items-center gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Enquiries &amp; Quotations</h1>
          <p className="text-sm text-slate-500">Request freight quotes, check indicative selling tariffs, and approve formal quotations.</p>
        </div>
        <button className="btn btn-primary" onClick={() => setTab('new')}><Plus size={16} /> New Freight Enquiry</button>
      </div>

      {notice && <div role="status" className="bg-emerald-50 text-emerald-800 p-3 rounded-lg text-sm">{notice}</div>}
      {error && <div role="alert" className="bg-red-50 text-red-700 p-3 rounded-lg text-sm">{error}</div>}

      <div className="flex gap-2">
        {([['quotations', 'Approved Quotations'], ['enquiries', 'My Enquiries'], ['new', 'Request Quotation']] as const).map(([k, lbl]) => (
          <button key={k} onClick={() => setTab(k)} className={`px-3.5 py-2 rounded-lg text-sm font-medium ${tab === k ? 'bg-brand-700 text-white' : 'bg-white border text-slate-700'}`}>{lbl}</button>
        ))}
      </div>

      {tab === 'quotations' && (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500 text-left">
              <tr><th className="p-4">Quotation #</th><th className="p-4">Route</th><th className="p-4">Total (INR)</th><th className="p-4">Valid Until</th><th className="p-4">Status</th><th className="p-4 text-right">Actions</th></tr>
            </thead>
            <tbody>
              {(qtnQuery.data?.items || []).map((q: any) => (
                <tr key={q.id} className="border-t">
                  <td className="p-4 font-semibold">{q.quotationNumber} <span className="text-xs text-slate-400">v{q.versionNumber}</span></td>
                  <td className="p-4">{q.originCity} → {q.destinationCity}<div className="text-xs text-slate-500">{q.serviceType} · {q.loadType}</div></td>
                  <td className="p-4 font-semibold">{q.totalAmount}</td>
                  <td className="p-4">{new Date(q.validUntil).toLocaleDateString('en-IN')}</td>
                  <td className="p-4"><span className="badge bg-slate-100 text-slate-700">{q.status}</span></td>
                  <td className="p-4 text-right space-x-1.5 whitespace-nowrap">
                    <a className="btn btn-secondary text-xs py-1 px-2" href={portalDownloadUrl(`/customer-portal/quotations/${q.id}/pdf`)} target="_blank" rel="noreferrer"><Download size={13} /> PDF</a>
                    {['APPROVED', 'SENT'].includes(q.status) && (
                      <>
                        <button className="btn btn-primary text-xs py-1 px-2" onClick={() => respond(q, 'ACCEPT')}><Check size={13} /> Accept</button>
                        <button className="btn btn-secondary text-xs py-1 px-2" onClick={() => respond(q, 'CLARIFICATION')}><MessageSquare size={13} /> Clarify</button>
                        <button className="btn btn-secondary text-xs py-1 px-2 text-red-700" onClick={() => respond(q, 'REJECT')}><X size={13} /> Reject</button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
              {!(qtnQuery.data?.items || []).length && <tr><td colSpan={6} className="p-8 text-center text-slate-500">No quotations available yet.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'enquiries' && (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500 text-left">
              <tr><th className="p-4">Enquiry #</th><th className="p-4">Route</th><th className="p-4">Cargo</th><th className="p-4">Status</th></tr>
            </thead>
            <tbody>
              {(enqQuery.data?.items || []).map((e: any) => (
                <tr key={e.id} className="border-t">
                  <td className="p-4 font-semibold">{e.enquiryNumber}</td>
                  <td className="p-4">{e.pickupCity} → {e.deliveryCity}</td>
                  <td className="p-4">{e.cargoDescription} ({e.totalPackages} pkgs, {e.actualWeight} kg)</td>
                  <td className="p-4"><span className="badge bg-slate-100 text-slate-700">{e.status}</span></td>
                </tr>
              ))}
              {!(enqQuery.data?.items || []).length && <tr><td colSpan={4} className="p-8 text-center text-slate-500">No enquiries submitted yet.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'new' && (
        <form onSubmit={submitEnquiry} className="card p-6 space-y-4 max-w-3xl">
          <h2 className="font-bold text-lg text-slate-900">Submit Transportation Enquiry</h2>
          <div className="grid sm:grid-cols-2 gap-4">
            <label className="text-sm font-medium">Pickup City *<input required className="field mt-1" value={form.pickupCity} onChange={e => setForm({ ...form, pickupCity: e.target.value })} /></label>
            <label className="text-sm font-medium">Delivery City *<input required className="field mt-1" value={form.deliveryCity} onChange={e => setForm({ ...form, deliveryCity: e.target.value })} /></label>
            <label className="text-sm font-medium">Pickup Address *<input required className="field mt-1" value={form.pickupAddress} onChange={e => setForm({ ...form, pickupAddress: e.target.value })} /></label>
            <label className="text-sm font-medium">Delivery Address *<input required className="field mt-1" value={form.deliveryAddress} onChange={e => setForm({ ...form, deliveryAddress: e.target.value })} /></label>
            <label className="text-sm font-medium">Service Type
              <select className="field mt-1" value={form.serviceType} onChange={e => setForm({ ...form, serviceType: e.target.value })}>
                {['FTL', 'PTL', 'EXPRESS', 'PARCEL', 'CONTRACT'].map(s => <option key={s}>{s}</option>)}
              </select>
            </label>
            <label className="text-sm font-medium">Load Type
              <select className="field mt-1" value={form.loadType} onChange={e => setForm({ ...form, loadType: e.target.value })}>
                <option value="FTL">FTL</option><option value="PTL">PTL</option>
              </select>
            </label>
            <label className="text-sm font-medium">Cargo Description *<input required className="field mt-1" value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} /></label>
            <label className="text-sm font-medium">Preferred Vehicle Type<input className="field mt-1" value={form.requiredVehicleType} onChange={e => setForm({ ...form, requiredVehicleType: e.target.value })} /></label>
            <label className="text-sm font-medium">Package Count *<input required type="number" min={1} className="field mt-1" value={form.packageCount} onChange={e => setForm({ ...form, packageCount: Number(e.target.value) })} /></label>
            <label className="text-sm font-medium">Actual Weight (kg) *<input required type="number" min={1} className="field mt-1" value={form.actualWeight} onChange={e => setForm({ ...form, actualWeight: Number(e.target.value) })} /></label>
          </div>
          <label className="block text-sm font-medium">Special Instructions / Notes<textarea className="field mt-1" rows={2} value={form.customerNotes} onChange={e => setForm({ ...form, customerNotes: e.target.value })} /></label>

          {estimate && (
            <div className="bg-brand-50 border border-brand-200 rounded-lg p-4 text-sm">
              <div className="font-semibold text-brand-900">Indicative Freight Estimate (Not a Commercial Quotation)</div>
              {estimate.available ? (
                <div className="mt-1 text-brand-800">Base: INR {estimate.baseFreight} · Addl: INR {estimate.additionalChargesTotal} · Estimated Taxable: <strong>INR {estimate.estimatedTaxableAmount}</strong></div>
              ) : (
                <div className="mt-1 text-slate-600">{estimate.reason}</div>
              )}
            </div>
          )}

          <div className="flex flex-wrap gap-3 pt-2">
            <button type="button" className="btn btn-secondary" onClick={runEstimate} disabled={!form.pickupCity || !form.deliveryCity}><Calculator size={16} /> Check Indicative Estimate</button>
            <button type="submit" className="btn btn-primary">Submit Enquiry</button>
          </div>
        </form>
      )}
    </div>
  );
}
