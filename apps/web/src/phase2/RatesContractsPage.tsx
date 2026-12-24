import React, { useEffect, useState } from 'react';
import { Calculator, FileSignature, IndianRupee, Plus, Search, X } from 'lucide-react';
import { api } from '../api';
import { ActivityTimeline, fmtDate, fmtMoney, Me, Row, StatusBadge } from './shared';

const PRICING_METHODS = ['FIXED_TRIP', 'PER_KM', 'PER_KG', 'PER_TONNE', 'PER_PACKAGE', 'VEHICLE_BASED', 'DISTANCE_SLAB', 'WEIGHT_SLAB'];

export function RateCardsPage({ me }: { me: Me }) {
  const [items, setItems] = useState<Row[]>([]);
  const [q, setQ] = useState('');
  const [side, setSide] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [customers, setCustomers] = useState<Row[]>([]);
  const [transporters, setTransporters] = useState<Row[]>([]);
  const [creating, setCreating] = useState(false);
  const [chosen, setChosen] = useState<Row | null>(null);
  const [form, setForm] = useState<Row>({ rules: [] });
  const [calcOpen, setCalcOpen] = useState(false);
  const [calcForm, setCalcForm] = useState<Row>({ distanceKm: '150', actualWeightKg: '5000', chargeableWeightKg: '5000', packageCount: 10, stopsCount: 0, taxRatePct: '0' });
  const [calcResult, setCalcResult] = useState<Row | null>(null);

  const canWrite = me.permissions.includes('rates.write');
  const canCost = me.permissions.includes('rates.cost');
  const canApprove = me.permissions.includes('contracts.approve');

  const refresh = () => {
    setLoading(true);
    const p = new URLSearchParams({ limit: '50' });
    if (q) p.set('q', q);
    if (side) p.set('side', side);
    api('/rate-cards?' + p).then(d => { setItems(d.items); setError(''); }).catch(e => setError(e.message)).finally(() => setLoading(false));
  };

  useEffect(refresh, [q, side]);
  useEffect(() => {
    Promise.all([
      api('/customers?limit=100&active=true').catch(() => ({ items: [] })),
      api('/transporters?limit=100&active=true').catch(() => ({ items: [] }))
    ]).then(([c, t]) => { setCustomers(c.items || []); setTransporters(t.items || []); });
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const payload: Row = {
        name: form.name,
        code: form.code || undefined,
        rateScope: form.rateScope,
        side: form.side,
        customerId: form.rateScope === 'CUSTOMER' ? form.customerId : null,
        transporterId: form.rateScope === 'TRANSPORTER' ? form.transporterId : null,
        originCity: form.originCity,
        destinationCity: form.destinationCity,
        vehicleCategory: form.vehicleCategory || null,
        serviceType: form.serviceType || 'ALL',
        pricingMethod: form.pricingMethod,
        baseRate: String(form.baseRate || '0'),
        minimumFreight: String(form.minimumFreight || '0'),
        minimumChargeableWeight: String(form.minimumChargeableWeight || '0'),
        additionalStopCharge: String(form.additionalStopCharge || '0'),
        loadingCharge: String(form.loadingCharge || '0'),
        unloadingCharge: String(form.unloadingCharge || '0'),
        detentionChargePerDay: String(form.detentionChargePerDay || '0'),
        fuelSurchargePct: String(form.fuelSurchargePct || '0'),
        tollCharge: String(form.tollCharge || '0'),
        handlingCharge: String(form.handlingCharge || '0'),
        discountPct: String(form.discountPct || '0'),
        effectiveFrom: new Date((form.effectiveFrom || new Date().toISOString().slice(0, 10)) + 'T00:00:00.000Z').toISOString(),
        effectiveTo: form.effectiveTo ? new Date(form.effectiveTo + 'T23:59:59.000Z').toISOString() : null,
        paymentTerms: form.paymentTerms || null,
        billingConditions: form.billingConditions || null,
        rules: (form.rules || []).map((r: Row, i: number) => ({
          ruleType: r.ruleType,
          minValue: String(r.minValue || '0'),
          maxValue: r.maxValue ? String(r.maxValue) : null,
          rate: String(r.rate || '0'),
          isFlat: Boolean(r.isFlat),
          sortOrder: i
        }))
      };
      const row = await api('/rate-cards', { method: 'POST', body: JSON.stringify(payload) });
      setCreating(false);
      setNotice(`Rate card ${row.code} created`);
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function approve(id: string) {
    try {
      await api(`/rate-cards/${id}/approve`, { method: 'PATCH', body: JSON.stringify({ approvalStatus: 'APPROVED' }) });
      setNotice('Rate card approved');
      refresh();
      if (chosen?.id === id) setChosen(await api('/rate-cards/' + id));
    } catch (err) { setError((err as Error).message); }
  }

  async function runCalc(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const res = await api('/rate-cards/calculate', {
        method: 'POST',
        body: JSON.stringify({
          rateCardId: calcForm.rateCardId,
          purchaseRateCardId: calcForm.purchaseRateCardId || null,
          distanceKm: calcForm.distanceKm,
          actualWeightKg: calcForm.actualWeightKg,
          chargeableWeightKg: calcForm.chargeableWeightKg,
          packageCount: Number(calcForm.packageCount || 0),
          stopsCount: Number(calcForm.stopsCount || 0),
          taxRatePct: calcForm.taxRatePct
        })
      });
      setCalcResult(res);
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <>
      <div className="flex flex-wrap justify-between gap-4 items-center mb-6">
        <div>
          <div className="text-sm text-slate-500">Sales & Pricing / Rate Cards</div>
          <h1 className="text-3xl font-bold text-navy-950 mt-1">Freight Rate Cards</h1>
          <p className="text-slate-500 mt-1">Customer selling rates, standard rate cards{canCost ? ' and transporter purchase rates' : ''}.</p>
        </div>
        <div className="flex gap-2">
          <button className="btn btn-secondary" onClick={() => { setCalcOpen(true); setCalcResult(null); }}><Calculator size={17} /> Freight Calculator</button>
          {canWrite && (
            <button className="btn btn-primary" onClick={() => { setCreating(true); setChosen(null); setForm({ rateScope: 'COMPANY_STANDARD', side: 'SELLING', pricingMethod: 'FIXED_TRIP', serviceType: 'ALL', effectiveFrom: new Date().toISOString().slice(0, 10), rules: [] }); }}>
              <Plus size={18} /> New Rate Card
            </button>
          )}
        </div>
      </div>

      {notice && <div role="status" className="bg-green-50 text-green-800 rounded p-3 mb-4">{notice}</div>}
      {error && <div role="alert" className="bg-red-50 text-red-700 rounded p-3 mb-4">{error}</div>}

      <div className="card overflow-hidden">
        <div className="p-4 flex flex-wrap gap-3 border-b">
          <div className="relative flex-1 min-w-52">
            <Search className="absolute top-3 left-3 text-slate-400" size={17} />
            <input aria-label="Search rate cards" placeholder="Search code, name, city…" className="field pl-10" value={q} onChange={e => setQ(e.target.value)} />
          </div>
          {canCost && (
            <select aria-label="Filter by rate side" className="field max-w-44" value={side} onChange={e => setSide(e.target.value)}>
              <option value="">All sides</option>
              <option value="SELLING">Selling (Customer)</option>
              <option value="PURCHASE">Purchase (Transporter)</option>
            </select>
          )}
        </div>
        {loading ? <div className="p-12 text-center text-slate-500">Loading rate cards…</div> : items.length === 0 ? (
          <div className="p-12 text-center">
            <div className="mx-auto w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center mb-3"><IndianRupee size={22} /></div>
            <div className="font-semibold">No rate cards configured</div>
            <p className="text-slate-500 text-sm mt-1">Create customer, standard or transporter rate cards to automate freight pricing.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  <th className="text-left p-4">Code</th>
                  <th className="text-left p-4">Name / Party</th>
                  <th className="text-left p-4">Route</th>
                  <th className="text-left p-4">Method & Base Rate</th>
                  <th className="text-left p-4">Validity</th>
                  <th className="text-left p-4">Approval</th>
                  <th className="text-right p-4">Action</th>
                </tr>
              </thead>
              <tbody>
                {items.map(r => (
                  <tr key={r.id} className="border-t hover:bg-slate-50">
                    <td className="p-4 font-semibold">{r.code}<div className="text-xs text-slate-500">{r.side}</div></td>
                    <td className="p-4">{r.name}<div className="text-xs text-slate-500">{r.customer?.displayName || r.transporter?.legalName || r.rateScope.replaceAll('_', ' ')}</div></td>
                    <td className="p-4">{r.originCity} → {r.destinationCity}</td>
                    <td className="p-4">{r.pricingMethod.replaceAll('_', ' ')} · {fmtMoney(r.baseRate)}</td>
                    <td className="p-4 whitespace-nowrap">{fmtDate(r.effectiveFrom)} – {fmtDate(r.effectiveTo)}</td>
                    <td className="p-4"><StatusBadge status={r.approvalStatus} /></td>
                    <td className="p-4 text-right space-x-3">
                      {canApprove && r.approvalStatus !== 'APPROVED' && <button className="text-green-700 font-semibold" onClick={() => approve(r.id)}>Approve</button>}
                      <button className="text-navy-700 font-semibold" onClick={async () => setChosen(await api('/rate-cards/' + r.id))}>View</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {calcOpen && (
        <div className="fixed inset-0 bg-navy-950/50 z-30 flex items-center justify-center p-4" onMouseDown={e => { if (e.target === e.currentTarget) setCalcOpen(false); }}>
          <div className="card p-6 w-full max-w-xl max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-center mb-4">
              <h2 className="text-xl font-bold">Freight Calculation Preview</h2>
              <button aria-label="Close" onClick={() => setCalcOpen(false)}><X size={20} /></button>
            </div>
            <form onSubmit={runCalc} className="grid sm:grid-cols-2 gap-3">
              <label className="text-sm font-medium sm:col-span-2">Selling Rate Card *
                <select required className="field mt-1" value={calcForm.rateCardId || ''} onChange={e => setCalcForm({ ...calcForm, rateCardId: e.target.value })}>
                  <option value="">Select rate card…</option>
                  {items.filter(x => x.side === 'SELLING').map(r => <option key={r.id} value={r.id}>{r.code} · {r.name}</option>)}
                </select>
              </label>
              {canCost && (
                <label className="text-sm font-medium sm:col-span-2">Transporter Purchase Rate Card (optional)
                  <select className="field mt-1" value={calcForm.purchaseRateCardId || ''} onChange={e => setCalcForm({ ...calcForm, purchaseRateCardId: e.target.value })}>
                    <option value="">None</option>
                    {items.filter(x => x.side === 'PURCHASE').map(r => <option key={r.id} value={r.id}>{r.code} · {r.name}</option>)}
                  </select>
                </label>
              )}
              <label className="text-sm">Distance (km)<input type="number" step="0.01" className="field mt-1" value={calcForm.distanceKm} onChange={e => setCalcForm({ ...calcForm, distanceKm: e.target.value })} /></label>
              <label className="text-sm">Chargeable Weight (kg)<input type="number" step="0.01" className="field mt-1" value={calcForm.chargeableWeightKg} onChange={e => setCalcForm({ ...calcForm, chargeableWeightKg: e.target.value, actualWeightKg: e.target.value })} /></label>
              <label className="text-sm">Packages<input type="number" className="field mt-1" value={calcForm.packageCount} onChange={e => setCalcForm({ ...calcForm, packageCount: e.target.value })} /></label>
              <label className="text-sm">Tax Rate (%)<input type="number" step="0.01" className="field mt-1" value={calcForm.taxRatePct} onChange={e => setCalcForm({ ...calcForm, taxRatePct: e.target.value })} /></label>
              <div className="sm:col-span-2"><button className="btn btn-primary w-full">Calculate Freight</button></div>
            </form>
            {calcResult && (
              <div className="mt-5 border-t pt-4 text-sm space-y-2">
                <div className="flex justify-between"><span>Base Freight</span><strong>{fmtMoney(calcResult.selling.baseFreight)}</strong></div>
                <div className="flex justify-between"><span>Additional Charges</span><span>{fmtMoney(calcResult.selling.additionalChargesTotal)}</span></div>
                <div className="flex justify-between"><span>Discount</span><span>-{fmtMoney(calcResult.selling.discountAmount)}</span></div>
                <div className="flex justify-between"><span>Tax ({calcResult.selling.taxRatePct}%)</span><span>{fmtMoney(calcResult.selling.taxAmount)}</span></div>
                <div className="flex justify-between text-base border-t pt-2"><strong>Total Selling Freight</strong><strong>{fmtMoney(calcResult.selling.totalAmount)}</strong></div>
                {calcResult.margin && (
                  <div className="bg-emerald-50 text-emerald-900 p-3 rounded mt-3">
                    <div>Est. Purchase Cost: <strong>{fmtMoney(calcResult.purchase?.taxableAmount)}</strong></div>
                    <div>Est. Gross Profit: <strong>{fmtMoney(calcResult.margin.estimatedGrossProfit)} ({calcResult.margin.estimatedMarginPct}%)</strong></div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {(creating || chosen) && (
        <div className="fixed inset-0 bg-navy-950/50 z-30 flex justify-end" onMouseDown={e => { if (e.target === e.currentTarget) { setCreating(false); setChosen(null); } }}>
          <div className="bg-white w-full max-w-2xl h-full overflow-y-auto shadow-xl">
            <div className="sticky top-0 bg-white border-b px-6 py-5 flex items-center justify-between">
              <h2 className="text-xl font-bold">{creating ? 'New Freight Rate Card' : `${chosen?.code} · ${chosen?.name}`}</h2>
              <button aria-label="Close" onClick={() => { setCreating(false); setChosen(null); }}><X size={20} /></button>
            </div>
            {creating ? (
              <form onSubmit={save} className="p-6 space-y-4">
                <div className="grid sm:grid-cols-2 gap-4">
                  <label className="text-sm font-medium">Rate Card Name *<input required className="field mt-1" value={form.name || ''} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
                  <label className="text-sm font-medium">Code (auto if blank)<input className="field mt-1" value={form.code || ''} onChange={e => setForm({ ...form, code: e.target.value })} /></label>
                  <label className="text-sm font-medium">Rate Side *
                    <select className="field mt-1" value={form.side || 'SELLING'} onChange={e => setForm({ ...form, side: e.target.value, rateScope: e.target.value === 'PURCHASE' ? 'TRANSPORTER' : form.rateScope })}>
                      <option value="SELLING">SELLING (Customer)</option>
                      {canCost && <option value="PURCHASE">PURCHASE (Transporter)</option>}
                    </select>
                  </label>
                  <label className="text-sm font-medium">Scope *
                    <select className="field mt-1" value={form.rateScope || 'COMPANY_STANDARD'} onChange={e => setForm({ ...form, rateScope: e.target.value })}>
                      <option value="COMPANY_STANDARD">Company Standard</option>
                      <option value="CUSTOMER">Customer Specific</option>
                      {canCost && <option value="TRANSPORTER">Transporter Specific</option>}
                    </select>
                  </label>
                  {form.rateScope === 'CUSTOMER' && (
                    <label className="text-sm font-medium sm:col-span-2">Customer *
                      <select required className="field mt-1" value={form.customerId || ''} onChange={e => setForm({ ...form, customerId: e.target.value })}>
                        <option value="">Select customer…</option>
                        {customers.map(c => <option key={c.id} value={c.id}>{c.displayName} ({c.code})</option>)}
                      </select>
                    </label>
                  )}
                  {form.rateScope === 'TRANSPORTER' && (
                    <label className="text-sm font-medium sm:col-span-2">Transporter *
                      <select required className="field mt-1" value={form.transporterId || ''} onChange={e => setForm({ ...form, transporterId: e.target.value })}>
                        <option value="">Select transporter…</option>
                        {transporters.map(t => <option key={t.id} value={t.id}>{t.legalName} ({t.code})</option>)}
                      </select>
                    </label>
                  )}
                  <label className="text-sm font-medium">Origin City *<input required className="field mt-1" value={form.originCity || ''} onChange={e => setForm({ ...form, originCity: e.target.value })} /></label>
                  <label className="text-sm font-medium">Destination City *<input required className="field mt-1" value={form.destinationCity || ''} onChange={e => setForm({ ...form, destinationCity: e.target.value })} /></label>
                  <label className="text-sm font-medium">Pricing Method *
                    <select className="field mt-1" value={form.pricingMethod || 'FIXED_TRIP'} onChange={e => setForm({ ...form, pricingMethod: e.target.value })}>
                      {PRICING_METHODS.map(m => <option key={m} value={m}>{m.replaceAll('_', ' ')}</option>)}
                    </select>
                  </label>
                  <label className="text-sm font-medium">Base Rate (INR) *<input type="number" step="0.01" required className="field mt-1" value={form.baseRate ?? ''} onChange={e => setForm({ ...form, baseRate: e.target.value })} /></label>
                  <label className="text-sm font-medium">Minimum Freight<input type="number" step="0.01" className="field mt-1" value={form.minimumFreight ?? '0'} onChange={e => setForm({ ...form, minimumFreight: e.target.value })} /></label>
                  <label className="text-sm font-medium">Min Chargeable Weight (kg)<input type="number" step="0.01" className="field mt-1" value={form.minimumChargeableWeight ?? '0'} onChange={e => setForm({ ...form, minimumChargeableWeight: e.target.value })} /></label>
                  <label className="text-sm font-medium">Loading Charge<input type="number" step="0.01" className="field mt-1" value={form.loadingCharge ?? '0'} onChange={e => setForm({ ...form, loadingCharge: e.target.value })} /></label>
                  <label className="text-sm font-medium">Unloading Charge<input type="number" step="0.01" className="field mt-1" value={form.unloadingCharge ?? '0'} onChange={e => setForm({ ...form, unloadingCharge: e.target.value })} /></label>
                  <label className="text-sm font-medium">Fuel Surcharge (%)<input type="number" step="0.01" className="field mt-1" value={form.fuelSurchargePct ?? '0'} onChange={e => setForm({ ...form, fuelSurchargePct: e.target.value })} /></label>
                  <label className="text-sm font-medium">Toll Charge<input type="number" step="0.01" className="field mt-1" value={form.tollCharge ?? '0'} onChange={e => setForm({ ...form, tollCharge: e.target.value })} /></label>
                  <label className="text-sm font-medium">Effective From *<input type="date" required className="field mt-1" value={form.effectiveFrom || ''} onChange={e => setForm({ ...form, effectiveFrom: e.target.value })} /></label>
                  <label className="text-sm font-medium">Effective To<input type="date" className="field mt-1" value={form.effectiveTo || ''} onChange={e => setForm({ ...form, effectiveTo: e.target.value })} /></label>
                </div>
                <div className="flex gap-3 pt-4">
                  <button className="btn btn-primary">Save Rate Card</button>
                  <button type="button" className="btn btn-secondary" onClick={() => setCreating(false)}>Cancel</button>
                </div>
              </form>
            ) : chosen && (
              <div className="p-6 space-y-4 text-sm">
                <div className="flex gap-2">
                  <StatusBadge status={chosen.approvalStatus} />
                  {canApprove && chosen.approvalStatus !== 'APPROVED' && <button className="btn btn-primary text-sm" onClick={() => approve(chosen.id)}>Approve Rate Card</button>}
                </div>
                <dl className="divide-y">
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Route</dt><dd className="col-span-2">{chosen.originCity} → {chosen.destinationCity}</dd></div>
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Pricing Method</dt><dd className="col-span-2">{chosen.pricingMethod} · Base {fmtMoney(chosen.baseRate)}</dd></div>
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Minimums</dt><dd className="col-span-2">Freight {fmtMoney(chosen.minimumFreight)} · Weight {chosen.minimumChargeableWeight} kg</dd></div>
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Charges</dt><dd className="col-span-2">Load {fmtMoney(chosen.loadingCharge)} · Unload {fmtMoney(chosen.unloadingCharge)} · Fuel {chosen.fuelSurchargePct}% · Toll {fmtMoney(chosen.tollCharge)}</dd></div>
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Validity</dt><dd className="col-span-2">{fmtDate(chosen.effectiveFrom)} – {fmtDate(chosen.effectiveTo)}</dd></div>
                </dl>
                <div className="border-t pt-4">
                  <h3 className="font-bold mb-2">Activity</h3>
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

export function ContractsPage({ me }: { me: Me }) {
  const [items, setItems] = useState<Row[]>([]);
  const [customers, setCustomers] = useState<Row[]>([]);
  const [transporters, setTransporters] = useState<Row[]>([]);
  const [rateCards, setRateCards] = useState<Row[]>([]);
  const [chosen, setChosen] = useState<Row | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<Row>({ side: 'SELLING', rateCardIds: [] });
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const canWrite = me.permissions.includes('contracts.write');
  const canCost = me.permissions.includes('rates.cost');
  const canApprove = me.permissions.includes('contracts.approve');

  const refresh = () => api('/contracts?limit=50').then(d => setItems(d.items)).catch(e => setError(e.message));
  useEffect(() => {
    refresh();
    Promise.all([
      api('/customers?limit=100&active=true').catch(() => ({ items: [] })),
      api('/transporters?limit=100&active=true').catch(() => ({ items: [] })),
      api('/rate-cards?limit=100&active=true').catch(() => ({ items: [] }))
    ]).then(([c, t, r]) => { setCustomers(c.items || []); setTransporters(t.items || []); setRateCards(r.items || []); });
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const row = await api('/contracts', {
        method: 'POST',
        body: JSON.stringify({
          title: form.title,
          side: form.side,
          customerId: form.side === 'SELLING' ? form.customerId : null,
          transporterId: form.side === 'PURCHASE' ? form.transporterId : null,
          effectiveFrom: new Date(form.effectiveFrom + 'T00:00:00.000Z').toISOString(),
          effectiveTo: new Date(form.effectiveTo + 'T23:59:59.000Z').toISOString(),
          paymentTerms: form.paymentTerms || null,
          billingConditions: form.billingConditions || null,
          rateCardIds: form.rateCardIds || []
        })
      });
      setCreating(false);
      setNotice(`Contract ${row.contractNumber} created`);
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function approve(id: string) {
    try {
      await api(`/contracts/${id}/approve`, { method: 'PATCH', body: JSON.stringify({ approvalStatus: 'APPROVED' }) });
      setNotice('Contract approved');
      refresh();
      if (chosen?.id === id) setChosen(await api('/contracts/' + id));
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <>
      <div className="flex flex-wrap justify-between gap-4 items-center mb-6">
        <div>
          <div className="text-sm text-slate-500">Sales & Pricing / Freight Contracts</div>
          <h1 className="text-3xl font-bold text-navy-950 mt-1">Freight Contracts</h1>
          <p className="text-slate-500 mt-1">Versioned customer and transporter agreements with approval tracking.</p>
        </div>
        {canWrite && <button className="btn btn-primary" onClick={() => { setCreating(true); setChosen(null); setForm({ side: 'SELLING', effectiveFrom: new Date().toISOString().slice(0, 10), effectiveTo: new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10), rateCardIds: [] }); }}><Plus size={18} /> New Contract</button>}
      </div>
      {notice && <div role="status" className="bg-green-50 text-green-800 rounded p-3 mb-4">{notice}</div>}
      {error && <div role="alert" className="bg-red-50 text-red-700 rounded p-3 mb-4">{error}</div>}
      <div className="card overflow-hidden">
        {items.length === 0 ? (
          <div className="p-12 text-center">
            <div className="mx-auto w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center mb-3"><FileSignature size={22} /></div>
            <div className="font-semibold">No freight contracts yet</div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500">
                <tr><th className="text-left p-4">Contract #</th><th className="text-left p-4">Title / Party</th><th className="text-left p-4">Version</th><th className="text-left p-4">Validity</th><th className="text-left p-4">Status</th><th className="text-right p-4">Action</th></tr>
              </thead>
              <tbody>
                {items.map(c => (
                  <tr key={c.id} className="border-t hover:bg-slate-50">
                    <td className="p-4 font-semibold">{c.contractNumber}</td>
                    <td className="p-4">{c.title}<div className="text-xs text-slate-500">{c.customer?.displayName || c.transporter?.legalName}</div></td>
                    <td className="p-4">v{c.currentVersion}</td>
                    <td className="p-4 whitespace-nowrap">{fmtDate(c.effectiveFrom)} – {fmtDate(c.effectiveTo)}</td>
                    <td className="p-4"><StatusBadge status={c.approvalStatus} /></td>
                    <td className="p-4 text-right space-x-3">
                      {canApprove && c.approvalStatus !== 'APPROVED' && <button className="text-green-700 font-semibold" onClick={() => approve(c.id)}>Approve</button>}
                      <button className="text-navy-700 font-semibold" onClick={async () => setChosen(await api('/contracts/' + c.id))}>View</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {(creating || chosen) && (
        <div className="fixed inset-0 bg-navy-950/50 z-30 flex justify-end" onMouseDown={e => { if (e.target === e.currentTarget) { setCreating(false); setChosen(null); } }}>
          <div className="bg-white w-full max-w-xl h-full overflow-y-auto shadow-xl">
            <div className="sticky top-0 bg-white border-b px-6 py-5 flex items-center justify-between">
              <h2 className="text-xl font-bold">{creating ? 'New Freight Contract' : chosen?.contractNumber}</h2>
              <button aria-label="Close" onClick={() => { setCreating(false); setChosen(null); }}><X size={20} /></button>
            </div>
            {creating ? (
              <form onSubmit={save} className="p-6 space-y-4">
                <label className="block text-sm font-medium">Contract Title *<input required className="field mt-1" value={form.title || ''} onChange={e => setForm({ ...form, title: e.target.value })} /></label>
                <label className="block text-sm font-medium">Side *
                  <select className="field mt-1" value={form.side} onChange={e => setForm({ ...form, side: e.target.value })}>
                    <option value="SELLING">SELLING (Customer)</option>
                    {canCost && <option value="PURCHASE">PURCHASE (Transporter)</option>}
                  </select>
                </label>
                {form.side === 'SELLING' ? (
                  <label className="block text-sm font-medium">Customer *
                    <select required className="field mt-1" value={form.customerId || ''} onChange={e => setForm({ ...form, customerId: e.target.value })}>
                      <option value="">Select customer…</option>
                      {customers.map(c => <option key={c.id} value={c.id}>{c.displayName}</option>)}
                    </select>
                  </label>
                ) : (
                  <label className="block text-sm font-medium">Transporter *
                    <select required className="field mt-1" value={form.transporterId || ''} onChange={e => setForm({ ...form, transporterId: e.target.value })}>
                      <option value="">Select transporter…</option>
                      {transporters.map(t => <option key={t.id} value={t.id}>{t.legalName}</option>)}
                    </select>
                  </label>
                )}
                <div className="grid grid-cols-2 gap-3">
                  <label className="text-sm font-medium">Effective From *<input type="date" required className="field mt-1" value={form.effectiveFrom || ''} onChange={e => setForm({ ...form, effectiveFrom: e.target.value })} /></label>
                  <label className="text-sm font-medium">Effective To *<input type="date" required className="field mt-1" value={form.effectiveTo || ''} onChange={e => setForm({ ...form, effectiveTo: e.target.value })} /></label>
                </div>
                <label className="block text-sm font-medium">Linked Rate Cards
                  <select multiple className="field mt-1 h-28" value={form.rateCardIds || []} onChange={e => setForm({ ...form, rateCardIds: [...e.target.selectedOptions].map(o => o.value) })}>
                    {rateCards.filter(r => r.side === form.side).map(r => <option key={r.id} value={r.id}>{r.code} · {r.name}</option>)}
                  </select>
                </label>
                <label className="block text-sm font-medium">Payment Terms<input className="field mt-1" value={form.paymentTerms || ''} onChange={e => setForm({ ...form, paymentTerms: e.target.value })} /></label>
                <div className="flex gap-3 pt-2"><button className="btn btn-primary">Create Contract</button><button type="button" className="btn btn-secondary" onClick={() => setCreating(false)}>Cancel</button></div>
              </form>
            ) : chosen && (
              <div className="p-6 space-y-5 text-sm">
                <div className="flex gap-2 items-center"><StatusBadge status={chosen.approvalStatus} />{canApprove && chosen.approvalStatus !== 'APPROVED' && <button className="btn btn-primary text-sm" onClick={() => approve(chosen.id)}>Approve</button>}</div>
                <div><strong>{chosen.title}</strong> · {fmtDate(chosen.effectiveFrom)} to {fmtDate(chosen.effectiveTo)}</div>
                <div className="border-t pt-4">
                  <h3 className="font-bold mb-2">Version History</h3>
                  {(chosen.versions || []).map((v: Row) => (
                    <div key={v.id} className="py-2 border-b">
                      <div className="font-semibold">Version {v.versionNumber} · {fmtDate(v.createdAt)}</div>
                      <div className="text-slate-600">{v.changeNotes || '—'}</div>
                    </div>
                  ))}
                </div>
                <div className="border-t pt-4"><h3 className="font-bold mb-2">Activity</h3><ActivityTimeline activities={chosen.activities} /></div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
