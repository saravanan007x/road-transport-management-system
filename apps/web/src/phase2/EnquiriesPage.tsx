import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, ClipboardCheck, Plus, Search, X } from 'lucide-react';
import { api } from '../api';
import { ActivityTimeline, fmtDate, Me, Row, StatusBadge } from './shared';

const SOURCES = ['TELEPHONE', 'EMAIL', 'WHATSAPP', 'DIRECT_VISIT', 'EXISTING_CUSTOMER', 'OTHER'];
const STATUSES = ['NEW', 'UNDER_REVIEW', 'QUOTATION_PENDING', 'QUOTED', 'CONVERTED', 'REJECTED', 'CANCELLED'];
const SERVICE_TYPES = ['FTL', 'PTL', 'EXPRESS', 'PARCEL', 'CONTRACT'];

export function EnquiriesPage({ me, branchId, onNavigate }: { me: Me; branchId: string; onNavigate: (s: string) => void }) {
  const [items, setItems] = useState<Row[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [source, setSource] = useState('');
  const [followUpOnly, setFollowUpOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [branches, setBranches] = useState<Row[]>([]);
  const [customers, setCustomers] = useState<Row[]>([]);
  const [rateCards, setRateCards] = useState<Row[]>([]);
  const [vehicleTypes, setVehicleTypes] = useState<Row[]>([]);

  const [chosen, setChosen] = useState<Row | null>(null);
  const [creating, setCreating] = useState(false);
  const [converting, setConverting] = useState(false);
  const [form, setForm] = useState<Row>({ items: [] });
  const [convForm, setConvForm] = useState<Row>({});

  const canWrite = me.permissions.includes('enquiries.write');

  const refresh = () => {
    setLoading(true);
    const p = new URLSearchParams({ page: String(page), limit: '20' });
    if (q) p.set('q', q);
    if (status) p.set('status', status);
    if (source) p.set('source', source);
    if (branchId) p.set('branchId', branchId);
    if (followUpOnly) p.set('followUpOnly', 'true');
    api('/enquiries?' + p)
      .then(d => { setItems(d.items); setTotal(d.total); setError(''); })
      .catch(e => setError(e.message))
      .finally(() => setLoading(false));
  };

  useEffect(refresh, [page, q, status, source, branchId, followUpOnly]);

  useEffect(() => {
    Promise.all([
      api('/branches?limit=100&active=true').catch(() => ({ items: [] })),
      api('/customers?limit=100&active=true').catch(() => ({ items: [] })),
      api('/rate-cards?limit=100&active=true&side=SELLING').catch(() => ({ items: [] })),
      api('/masters?type=vehicle_type&limit=100&active=true').catch(() => ({ items: [] }))
    ]).then(([b, c, r, v]) => {
      setBranches(b.items || []);
      setCustomers(c.items || []);
      setRateCards(r.items || []);
      setVehicleTypes(v.items || []);
    });
  }, []);

  async function openDetail(id: string) {
    try {
      setChosen(await api('/enquiries/' + id));
      setCreating(false);
      setConverting(false);
    } catch (e) { setError((e as Error).message); }
  }

  function openNew() {
    setChosen(null);
    setCreating(true);
    setConverting(false);
    setForm({
      branchId: branchId || branches[0]?.id || '',
      source: 'TELEPHONE',
      serviceType: 'FTL',
      loadType: 'FTL',
      totalPackages: 1,
      actualWeight: '1000',
      chargeableWeight: '1000',
      items: [{ description: '', packageCount: 1, actualWeight: '1000', chargeableWeight: '1000' }]
    });
  }

  function onCustomerChange(custId: string) {
    const c = customers.find(x => x.id === custId);
    setForm({
      ...form,
      customerId: custId || null,
      customerName: c ? c.displayName : form.customerName || '',
      contactPhone: c?.phone || form.contactPhone || '',
      contactEmail: c?.email || form.contactEmail || ''
    });
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const payload: Row = {
        ...form,
        customerId: form.customerId || null,
        contactEmail: form.contactEmail || null,
        totalPackages: Number(form.totalPackages || 1),
        actualWeight: String(form.actualWeight || '0'),
        chargeableWeight: String(form.chargeableWeight || form.actualWeight || '0'),
        expectedPickupDate: form.expectedPickupDate ? new Date(form.expectedPickupDate + 'T00:00:00.000Z').toISOString() : null,
        expectedDeliveryDate: form.expectedDeliveryDate ? new Date(form.expectedDeliveryDate + 'T00:00:00.000Z').toISOString() : null,
        followUpDate: form.followUpDate ? new Date(form.followUpDate + 'T00:00:00.000Z').toISOString() : null,
        items: (form.items || []).filter((it: Row) => it.description?.trim()).map((it: Row) => ({
          description: it.description.trim(),
          goodsCategory: it.goodsCategory || null,
          packagingType: it.packagingType || null,
          packageCount: Number(it.packageCount || 1),
          actualWeight: String(it.actualWeight || '0'),
          chargeableWeight: String(it.chargeableWeight || it.actualWeight || '0'),
          dimensions: it.dimensions || null
        }))
      };
      const row = await api('/enquiries', { method: 'POST', body: JSON.stringify(payload) });
      setCreating(false);
      setNotice(`Enquiry ${row.enquiryNumber} created`);
      refresh();
      openDetail(row.id);
    } catch (err) { setError((err as Error).message); }
  }

  async function changeStatus(next: string) {
    if (!chosen) return;
    let reason: string | undefined;
    if (['REJECTED', 'CANCELLED'].includes(next)) {
      const r = prompt(`Enter reason for marking enquiry ${next.toLowerCase()}:`);
      if (!r?.trim()) return;
      reason = r.trim();
    }
    try {
      await api(`/enquiries/${chosen.id}/status`, { method: 'PATCH', body: JSON.stringify({ status: next, reason }) });
      setNotice(`Enquiry status updated to ${next.replaceAll('_', ' ')}`);
      refresh();
      openDetail(chosen.id);
    } catch (err) { setError((err as Error).message); }
  }

  async function convertToQuotation(e: React.FormEvent) {
    e.preventDefault();
    if (!chosen) return;
    try {
      const payload: Row = {
        customerId: convForm.customerId || chosen.customerId || undefined,
        rateCardId: convForm.rateCardId || null,
        baseFreight: convForm.baseFreight ? String(convForm.baseFreight) : null,
        taxRatePct: convForm.taxRatePct ? String(convForm.taxRatePct) : '0',
        validUntil: convForm.validUntil ? new Date(convForm.validUntil + 'T23:59:59.000Z').toISOString() : undefined,
        paymentTerms: convForm.paymentTerms || undefined
      };
      const qtn = await api(`/enquiries/${chosen.id}/convert-to-quotation`, { method: 'POST', body: JSON.stringify(payload) });
      setConverting(false);
      setNotice(`Quotation ${qtn.quotationNumber} created from enquiry`);
      refresh();
      openDetail(chosen.id);
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <>
      <div className="flex flex-wrap justify-between gap-4 items-center mb-6">
        <div>
          <div className="text-sm text-slate-500">Sales & Pricing / Enquiries</div>
          <h1 className="text-3xl font-bold text-navy-950 mt-1">Enquiries</h1>
          <p className="text-slate-500 mt-1">Capture transport requests from calls, WhatsApp, email and walk-ins.</p>
        </div>
        {canWrite && <button className="btn btn-primary" onClick={openNew}><Plus size={18} /> New Enquiry</button>}
      </div>

      {notice && <div role="status" className="bg-green-50 text-green-800 rounded p-3 mb-4">{notice}</div>}
      {error && <div role="alert" className="bg-red-50 text-red-700 rounded p-3 mb-4">{error}</div>}

      <div className="card overflow-hidden">
        <div className="p-4 flex flex-wrap gap-3 border-b items-center">
          <div className="relative flex-1 min-w-52">
            <Search className="absolute top-3 left-3 text-slate-400" size={17} />
            <input aria-label="Search enquiries" placeholder="Search enquiry #, customer, city, cargo…" className="field pl-10" value={q} onChange={e => { setPage(1); setQ(e.target.value); }} />
          </div>
          <select aria-label="Filter by status" className="field max-w-44" value={status} onChange={e => { setPage(1); setStatus(e.target.value); }}>
            <option value="">All statuses</option>
            {STATUSES.map(s => <option key={s} value={s}>{s.replaceAll('_', ' ')}</option>)}
          </select>
          <select aria-label="Filter by source" className="field max-w-44" value={source} onChange={e => { setPage(1); setSource(e.target.value); }}>
            <option value="">All sources</option>
            {SOURCES.map(s => <option key={s} value={s}>{s.replaceAll('_', ' ')}</option>)}
          </select>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={followUpOnly} onChange={e => { setPage(1); setFollowUpOnly(e.target.checked); }} /> Follow-ups only
          </label>
        </div>

        {loading ? <div className="p-12 text-center text-slate-500">Loading enquiries…</div> : items.length === 0 ? (
          <div className="p-12 text-center">
            <div className="mx-auto w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center mb-3"><ClipboardCheck size={22} /></div>
            <div className="font-semibold">No enquiries found</div>
            <p className="text-slate-500 text-sm mt-1">Record a new transport enquiry to begin the sales workflow.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  <th className="text-left p-4 font-semibold">Enquiry #</th>
                  <th className="text-left p-4 font-semibold">Customer</th>
                  <th className="text-left p-4 font-semibold">Route</th>
                  <th className="text-left p-4 font-semibold">Service</th>
                  <th className="text-left p-4 font-semibold">Weight (kg)</th>
                  <th className="text-left p-4 font-semibold">Follow-up</th>
                  <th className="text-left p-4 font-semibold">Status</th>
                  <th className="text-right p-4">Action</th>
                </tr>
              </thead>
              <tbody>
                {items.map(row => (
                  <tr key={row.id} className="border-t hover:bg-slate-50">
                    <td className="p-4 font-semibold whitespace-nowrap">{row.enquiryNumber}</td>
                    <td className="p-4">{row.customerName}<div className="text-xs text-slate-500">{row.contactPerson} · {row.source.replaceAll('_', ' ')}</div></td>
                    <td className="p-4 whitespace-nowrap">{row.pickupCity} → {row.deliveryCity}</td>
                    <td className="p-4 whitespace-nowrap">{row.serviceType} / {row.loadType}</td>
                    <td className="p-4 whitespace-nowrap">{row.chargeableWeight}</td>
                    <td className="p-4 whitespace-nowrap">{fmtDate(row.followUpDate)}</td>
                    <td className="p-4 whitespace-nowrap"><StatusBadge status={row.status} /></td>
                    <td className="p-4 text-right"><button className="text-navy-700 font-semibold hover:underline" onClick={() => openDetail(row.id)}>View</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="border-t p-4 flex justify-between items-center text-sm text-slate-500">
          <span>{total} enquiries · Page {page}</span>
          <div className="flex gap-2">
            <button aria-label="Previous page" className="btn btn-secondary p-2" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft size={18} /></button>
            <button aria-label="Next page" className="btn btn-secondary p-2" disabled={page * 20 >= total} onClick={() => setPage(page + 1)}><ChevronRight size={18} /></button>
          </div>
        </div>
      </div>

      {(creating || chosen) && (
        <div className="fixed inset-0 bg-navy-950/50 z-30 flex justify-end" onMouseDown={e => { if (e.target === e.currentTarget) { setCreating(false); setChosen(null); } }}>
          <div className="bg-white w-full max-w-2xl h-full overflow-y-auto shadow-xl">
            <div className="sticky top-0 bg-white border-b px-6 py-5 flex items-center justify-between z-10">
              <div>
                <h2 className="text-xl font-bold">{creating ? 'New Transport Enquiry' : chosen?.enquiryNumber}</h2>
                {chosen && <StatusBadge status={chosen.status} />}
              </div>
              <button aria-label="Close" onClick={() => { setCreating(false); setChosen(null); }}><X size={20} /></button>
            </div>

            {creating ? (
              <form onSubmit={save} className="p-6 space-y-4">
                <div className="grid sm:grid-cols-2 gap-4">
                  <label className="text-sm font-medium">Originating branch *
                    <select required className="field mt-1" value={form.branchId || ''} onChange={e => setForm({ ...form, branchId: e.target.value })}>
                      <option value="">Select branch…</option>
                      {branches.map(b => <option key={b.id} value={b.id}>{b.name} ({b.code})</option>)}
                    </select>
                  </label>
                  <label className="text-sm font-medium">Enquiry source *
                    <select required className="field mt-1" value={form.source || 'TELEPHONE'} onChange={e => setForm({ ...form, source: e.target.value })}>
                      {SOURCES.map(s => <option key={s} value={s}>{s.replaceAll('_', ' ')}</option>)}
                    </select>
                  </label>
                  <label className="text-sm font-medium">Registered customer (optional)
                    <select className="field mt-1" value={form.customerId || ''} onChange={e => onCustomerChange(e.target.value)}>
                      <option value="">Prospect / New customer</option>
                      {customers.map(c => <option key={c.id} value={c.id}>{c.displayName} ({c.code})</option>)}
                    </select>
                  </label>
                  <label className="text-sm font-medium">Customer name *
                    <input required className="field mt-1" value={form.customerName || ''} onChange={e => setForm({ ...form, customerName: e.target.value })} />
                  </label>
                  <label className="text-sm font-medium">Contact person *
                    <input required className="field mt-1" value={form.contactPerson || ''} onChange={e => setForm({ ...form, contactPerson: e.target.value })} />
                  </label>
                  <label className="text-sm font-medium">Contact phone
                    <input className="field mt-1" value={form.contactPhone || ''} onChange={e => setForm({ ...form, contactPhone: e.target.value })} />
                  </label>
                  <label className="text-sm font-medium">Pickup city *
                    <input required className="field mt-1" value={form.pickupCity || ''} onChange={e => setForm({ ...form, pickupCity: e.target.value })} />
                  </label>
                  <label className="text-sm font-medium">Delivery city *
                    <input required className="field mt-1" value={form.deliveryCity || ''} onChange={e => setForm({ ...form, deliveryCity: e.target.value })} />
                  </label>
                  <label className="text-sm font-medium sm:col-span-2">Pickup address *
                    <input required className="field mt-1" value={form.pickupAddress || ''} onChange={e => setForm({ ...form, pickupAddress: e.target.value })} />
                  </label>
                  <label className="text-sm font-medium sm:col-span-2">Delivery address *
                    <input required className="field mt-1" value={form.deliveryAddress || ''} onChange={e => setForm({ ...form, deliveryAddress: e.target.value })} />
                  </label>
                  <label className="text-sm font-medium">Service type *
                    <select required className="field mt-1" value={form.serviceType || 'FTL'} onChange={e => setForm({ ...form, serviceType: e.target.value })}>
                      {SERVICE_TYPES.map(s => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </label>
                  <label className="text-sm font-medium">FTL / PTL *
                    <select required className="field mt-1" value={form.loadType || 'FTL'} onChange={e => setForm({ ...form, loadType: e.target.value })}>
                      <option value="FTL">FTL</option>
                      <option value="PTL">PTL</option>
                    </select>
                  </label>
                  <label className="text-sm font-medium">Required vehicle type
                    <input list="vehicle-types-list" className="field mt-1" value={form.requiredVehicleType || ''} onChange={e => setForm({ ...form, requiredVehicleType: e.target.value })} />
                    <datalist id="vehicle-types-list">{vehicleTypes.map(v => <option key={v.id} value={v.name} />)}</datalist>
                  </label>
                  <label className="text-sm font-medium">Expected pickup date
                    <input type="date" className="field mt-1" value={form.expectedPickupDate || ''} onChange={e => setForm({ ...form, expectedPickupDate: e.target.value })} />
                  </label>
                  <label className="text-sm font-medium">Expected delivery date
                    <input type="date" className="field mt-1" value={form.expectedDeliveryDate || ''} onChange={e => setForm({ ...form, expectedDeliveryDate: e.target.value })} />
                  </label>
                  <label className="text-sm font-medium">Follow-up reminder date
                    <input type="date" className="field mt-1" value={form.followUpDate || ''} onChange={e => setForm({ ...form, followUpDate: e.target.value })} />
                  </label>
                  <label className="text-sm font-medium sm:col-span-2">Cargo description *
                    <input required className="field mt-1" value={form.cargoDescription || ''} onChange={e => setForm({ ...form, cargoDescription: e.target.value })} />
                  </label>
                  <label className="text-sm font-medium">Packages *
                    <input type="number" min={1} required className="field mt-1" value={form.totalPackages || 1} onChange={e => setForm({ ...form, totalPackages: e.target.value })} />
                  </label>
                  <label className="text-sm font-medium">Actual weight (kg) *
                    <input type="number" step="0.01" required className="field mt-1" value={form.actualWeight || ''} onChange={e => setForm({ ...form, actualWeight: e.target.value })} />
                  </label>
                  <label className="text-sm font-medium">Chargeable weight (kg) *
                    <input type="number" step="0.01" required className="field mt-1" value={form.chargeableWeight || ''} onChange={e => setForm({ ...form, chargeableWeight: e.target.value })} />
                  </label>
                  <label className="text-sm font-medium">Special handling
                    <input className="field mt-1" value={form.specialHandling || ''} onChange={e => setForm({ ...form, specialHandling: e.target.value })} />
                  </label>
                </div>

                <div className="border-t pt-4">
                  <div className="flex justify-between items-center mb-2">
                    <h3 className="font-bold text-sm">Cargo Line Items</h3>
                    <button type="button" className="text-navy-700 font-semibold text-sm" onClick={() => setForm({ ...form, items: [...(form.items || []), { description: '', packageCount: 1, actualWeight: '0', chargeableWeight: '0' }] })}>+ Add cargo item</button>
                  </div>
                  {(form.items || []).map((it: Row, idx: number) => (
                    <div key={idx} className="grid sm:grid-cols-4 gap-2 border rounded p-3 mb-2">
                      <input placeholder="Item description" className="field sm:col-span-2" value={it.description || ''} onChange={e => { const items = [...form.items]; items[idx] = { ...items[idx], description: e.target.value }; setForm({ ...form, items }); }} />
                      <input type="number" placeholder="Pkgs" className="field" value={it.packageCount || 1} onChange={e => { const items = [...form.items]; items[idx] = { ...items[idx], packageCount: e.target.value }; setForm({ ...form, items }); }} />
                      <input type="number" step="0.01" placeholder="Chg kg" className="field" value={it.chargeableWeight || ''} onChange={e => { const items = [...form.items]; items[idx] = { ...items[idx], chargeableWeight: e.target.value, actualWeight: e.target.value }; setForm({ ...form, items }); }} />
                    </div>
                  ))}
                </div>

                <div className="flex gap-3 pt-4">
                  <button className="btn btn-primary">Save Enquiry</button>
                  <button type="button" className="btn btn-secondary" onClick={() => setCreating(false)}>Cancel</button>
                </div>
              </form>
            ) : chosen && (
              <div className="p-6 space-y-6">
                <div className="flex flex-wrap gap-2">
                  {canWrite && chosen.status === 'NEW' && <button className="btn btn-secondary text-sm" onClick={() => changeStatus('UNDER_REVIEW')}>Mark Under Review</button>}
                  {canWrite && ['NEW', 'UNDER_REVIEW'].includes(chosen.status) && <button className="btn btn-secondary text-sm" onClick={() => changeStatus('QUOTATION_PENDING')}>Quotation Pending</button>}
                  {canWrite && me.permissions.includes('quotations.write') && !['REJECTED', 'CANCELLED', 'CONVERTED'].includes(chosen.status) && (
                    <button className="btn btn-primary text-sm" onClick={() => { setConverting(true); setConvForm({ customerId: chosen.customerId || '', taxRatePct: '0', validUntil: new Date(Date.now() + 15 * 86400000).toISOString().slice(0, 10) }); }}>
                      Convert to Quotation
                    </button>
                  )}
                  {canWrite && !['CONVERTED', 'REJECTED', 'CANCELLED'].includes(chosen.status) && (
                    <>
                      <button className="btn btn-secondary text-sm text-red-700" onClick={() => changeStatus('REJECTED')}>Reject</button>
                      <button className="btn btn-secondary text-sm text-red-700" onClick={() => changeStatus('CANCELLED')}>Cancel</button>
                    </>
                  )}
                </div>

                {converting && (
                  <form onSubmit={convertToQuotation} className="card p-4 bg-blue-50/40 space-y-3">
                    <h3 className="font-bold">Convert Enquiry to Quotation</h3>
                    <div className="grid sm:grid-cols-2 gap-3">
                      <label className="text-sm font-medium">Customer *
                        <select required className="field mt-1" value={convForm.customerId || ''} onChange={e => setConvForm({ ...convForm, customerId: e.target.value })}>
                          <option value="">Select registered customer…</option>
                          {customers.map(c => <option key={c.id} value={c.id}>{c.displayName} ({c.code})</option>)}
                        </select>
                      </label>
                      <label className="text-sm font-medium">Selling Rate Card (optional)
                        <select className="field mt-1" value={convForm.rateCardId || ''} onChange={e => setConvForm({ ...convForm, rateCardId: e.target.value })}>
                          <option value="">Manual base freight</option>
                          {rateCards.map(r => <option key={r.id} value={r.id}>{r.code} · {r.name} ({r.pricingMethod})</option>)}
                        </select>
                      </label>
                      <label className="text-sm font-medium">Base Freight Override / Manual (INR)
                        <input type="number" step="0.01" className="field mt-1" value={convForm.baseFreight || ''} onChange={e => setConvForm({ ...convForm, baseFreight: e.target.value })} />
                      </label>
                      <label className="text-sm font-medium">Tax Rate (%)
                        <input type="number" step="0.01" className="field mt-1" value={convForm.taxRatePct ?? '0'} onChange={e => setConvForm({ ...convForm, taxRatePct: e.target.value })} />
                      </label>
                      <label className="text-sm font-medium">Valid Until *
                        <input type="date" required className="field mt-1" value={convForm.validUntil || ''} onChange={e => setConvForm({ ...convForm, validUntil: e.target.value })} />
                      </label>
                    </div>
                    <div className="flex gap-2">
                      <button className="btn btn-primary text-sm">Create Quotation</button>
                      <button type="button" className="btn btn-secondary text-sm" onClick={() => setConverting(false)}>Cancel</button>
                    </div>
                  </form>
                )}

                <dl className="divide-y text-sm">
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Customer</dt><dd className="col-span-2 font-medium">{chosen.customerName} ({chosen.contactPerson})</dd></div>
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Branch / Source</dt><dd className="col-span-2">{chosen.branch?.name} · {chosen.source.replaceAll('_', ' ')}</dd></div>
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Pickup</dt><dd className="col-span-2">{chosen.pickupAddress}, {chosen.pickupCity}</dd></div>
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Delivery</dt><dd className="col-span-2">{chosen.deliveryAddress}, {chosen.deliveryCity}</dd></div>
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Service / Vehicle</dt><dd className="col-span-2">{chosen.serviceType} ({chosen.loadType}) · {chosen.requiredVehicleType || 'Any'}</dd></div>
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Cargo</dt><dd className="col-span-2">{chosen.cargoDescription} · {chosen.totalPackages} pkgs · {chosen.actualWeight}/{chosen.chargeableWeight} kg</dd></div>
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Follow-up</dt><dd className="col-span-2">{fmtDate(chosen.followUpDate)} {chosen.followUpNotes || ''}</dd></div>
                </dl>

                {chosen.quotations?.length > 0 && (
                  <div className="border-t pt-4">
                    <h3 className="font-bold mb-2">Linked Quotations</h3>
                    {chosen.quotations.map((qt: Row) => (
                      <div key={qt.id} className="flex justify-between items-center py-2 text-sm border-b">
                        <span>{qt.quotationNumber} · <StatusBadge status={qt.status} /></span>
                        <button className="text-navy-700 font-semibold" onClick={() => { setChosen(null); onNavigate('quotations'); }}>Open Quotations</button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="border-t pt-4">
                  <h3 className="font-bold mb-3">Activity History</h3>
                  <ActivityTimeline activities={chosen.activities} />
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
