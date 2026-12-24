import React, { useEffect, useState } from 'react';
import { CheckSquare, Download, FileCheck2, Send, Truck, X } from 'lucide-react';
import { api } from '../api';
import { ActivityTimeline, fmtDate, Me, Row, StatusBadge } from '../phase2/shared';

export function LoadingDispatchPage({ me, branchId, onNavigate }: { me: Me; branchId: string; onNavigate: (s: string) => void }) {
  const [trips, setTrips] = useState<Row[]>([]);
  const [chosen, setChosen] = useState<Row | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [loadForm, setLoadForm] = useState<Row>({ loadingSupervisor: me.name, sealNumber: '', vehicleInspectionPassed: true, vehicleInspectionNotes: '', items: [] });
  const [checklist, setChecklist] = useState<Row[]>([]);
  const [dispForm, setDispForm] = useState<Row>({ dispatchOdometer: '10000', dispatchRemarks: '' });

  const canLoad = me.permissions.includes('loading.write');
  const canDispatch = me.permissions.includes('trips.dispatch');
  const canIssueLr = me.permissions.includes('lorry_receipts.issue');

  const refresh = () => {
    setLoading(true);
    const p = new URLSearchParams({ limit: '50' });
    if (branchId) p.set('branchId', branchId);
    api('/trips?' + p)
      .then(d => {
        const relevant = (d.items || []).filter((t: Row) => ['VEHICLE_ALLOCATED', 'LOADING', 'READY_FOR_DISPATCH', 'DISPATCHED'].includes(t.status));
        setTrips(relevant);
        setError('');
      })
      .catch(e => setError(e.message))
      .finally(() => setLoading(false));
  };

  useEffect(refresh, [branchId]);

  async function openTrip(id: string) {
    try {
      const t = await api('/trips/' + id);
      setChosen(t);
      setLoadForm({
        loadingSupervisor: t.loadingSupervisor || me.name,
        sealNumber: t.sealNumber || '',
        vehicleInspectionPassed: t.vehicleInspectionPassed ?? true,
        vehicleInspectionNotes: t.vehicleInspectionNotes || '',
        items: (t.consignments || []).filter((l: Row) => !['CANCELLED', 'TRANSFERRED'].includes(l.status)).map((l: Row) => ({
          tripConsignmentId: l.id,
          consignmentNumber: l.consignment?.consignmentNumber,
          plannedPackages: l.plannedPackages,
          loadedPackages: l.loadedPackages ?? l.plannedPackages,
          loadedWeightKg: l.loadedWeightKg ?? l.plannedWeightKg,
          shortagePackages: l.shortagePackages ?? 0,
          damagedPackages: l.damagedPackages ?? 0,
          customerInvoiceNumber: l.consignment?.customerInvoiceNumber || '',
          ewayBillNumber: l.consignment?.ewayBillNumber || '',
          loadingRemarks: l.loadingRemarks || ''
        }))
      });
      setChecklist(Array.isArray(t.checklist) && t.checklist.length ? t.checklist : []);
      setDispForm({ dispatchOdometer: String(t.dispatchOdometer ?? t.vehicle?.odometer ?? 10000), dispatchRemarks: t.dispatchRemarks || '' });
    } catch (e) { setError((e as Error).message); }
  }

  async function saveLoading(e: React.FormEvent) {
    e.preventDefault();
    if (!chosen) return;
    setError('');
    try {
      await api(`/trips/${chosen.id}/loading`, {
        method: 'POST',
        body: JSON.stringify({
          loadingSupervisor: loadForm.loadingSupervisor,
          sealNumber: loadForm.sealNumber || null,
          vehicleInspectionPassed: Boolean(loadForm.vehicleInspectionPassed),
          vehicleInspectionNotes: loadForm.vehicleInspectionNotes || null,
          items: loadForm.items.map((it: Row) => ({
            tripConsignmentId: it.tripConsignmentId,
            loadedPackages: Number(it.loadedPackages),
            loadedWeightKg: String(it.loadedWeightKg),
            shortagePackages: Number(it.shortagePackages || 0),
            damagedPackages: Number(it.damagedPackages || 0),
            customerInvoiceNumber: it.customerInvoiceNumber || null,
            ewayBillNumber: it.ewayBillNumber || null,
            loadingRemarks: it.loadingRemarks || null
          }))
        })
      });
      setNotice('Loading details and vehicle inspection recorded');
      refresh();
      openTrip(chosen.id);
    } catch (err) { setError((err as Error).message); }
  }

  async function saveChecklist(e: React.FormEvent) {
    e.preventDefault();
    if (!chosen) return;
    setError('');
    try {
      await api(`/trips/${chosen.id}/checklist`, { method: 'POST', body: JSON.stringify({ items: checklist }) });
      setNotice('Pre-dispatch checklist saved');
      refresh();
      openTrip(chosen.id);
    } catch (err) { setError((err as Error).message); }
  }

  async function issueLrs() {
    if (!chosen) return;
    setError('');
    try {
      const res = await api(`/trips/${chosen.id}/issue-lrs`, { method: 'POST', headers: { 'Idempotency-Key': `ui-lr-${chosen.id}-${Date.now()}` } });
      setNotice(`Issued ${res.issuedCount} final Lorry Receipt(s) with allocated vehicle & driver`);
      openTrip(chosen.id);
    } catch (err) { setError((err as Error).message); }
  }

  async function genDoc(documentType: 'CHALLAN' | 'TRIP_SHEET' | 'LOADING_MANIFEST' | 'DELIVERY_MANIFEST') {
    if (!chosen) return;
    setError('');
    try {
      const doc = await api(`/trips/${chosen.id}/documents`, { method: 'POST', body: JSON.stringify({ documentType }) });
      setNotice(`Generated ${documentType.replaceAll('_', ' ')} ${doc.documentNumber}`);
      openTrip(chosen.id);
    } catch (err) { setError((err as Error).message); }
  }

  async function dispatchTrip(e: React.FormEvent) {
    e.preventDefault();
    if (!chosen || !confirm(`Release vehicle ${chosen.vehicle?.registrationNumber} and dispatch trip ${chosen.tripNumber}?`)) return;
    setError('');
    try {
      await api(`/trips/${chosen.id}/dispatch`, {
        method: 'POST',
        headers: { 'Idempotency-Key': `ui-disp-${chosen.id}-${Date.now()}` },
        body: JSON.stringify({ dispatchOdometer: Number(dispForm.dispatchOdometer), dispatchRemarks: dispForm.dispatchRemarks || null })
      });
      setNotice(`Trip ${chosen.tripNumber} dispatched`);
      refresh();
      openTrip(chosen.id);
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <>
      <div className="mb-6">
        <div className="text-sm text-slate-500">Transportation Operations / Loading & Dispatch</div>
        <h1 className="text-3xl font-bold text-navy-950 mt-1">Loading, Challan & Dispatch</h1>
        <p className="text-slate-500 mt-1">Verify cargo loading, complete pre-dispatch checks, finalize LRs, generate challans/manifests and dispatch vehicles.</p>
      </div>

      {notice && <div role="status" className="bg-green-50 text-green-800 rounded p-3 mb-4">{notice}</div>}
      {error && <div role="alert" className="bg-red-50 text-red-700 rounded p-3 mb-4">{error}</div>}

      <div className="card overflow-hidden">
        {loading ? <div className="p-12 text-center text-slate-500">Loading dispatch queue…</div> : trips.length === 0 ? (
          <div className="p-12 text-center">
            <div className="mx-auto w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center mb-3"><Truck size={22} /></div>
            <div className="font-semibold">No trips awaiting loading or dispatch</div>
            <p className="text-slate-500 text-sm mt-1">Allocate a vehicle and driver in Trip Planning first.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500">
                <tr><th className="text-left p-4">Trip #</th><th className="text-left p-4">Vehicle / Driver</th><th className="text-left p-4">Route</th><th className="text-left p-4">Planned / Loaded</th><th className="text-left p-4">Status</th><th className="text-right p-4">Action</th></tr>
              </thead>
              <tbody>
                {trips.map(t => (
                  <tr key={t.id} className="border-t hover:bg-slate-50">
                    <td className="p-4 font-semibold">{t.tripNumber}</td>
                    <td className="p-4">{t.vehicle?.registrationNumber}<div className="text-xs text-slate-500">{t.driver?.name}</div></td>
                    <td className="p-4">{t.originCity} → {t.destinationCity}</td>
                    <td className="p-4">{t.plannedWeightKg} / {t.loadedWeightKg} kg</td>
                    <td className="p-4"><StatusBadge status={t.status} /></td>
                    <td className="p-4 text-right"><button className="text-navy-700 font-semibold hover:underline" onClick={() => openTrip(t.id)}>Manage</button></td>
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
            <div className="sticky top-0 bg-white border-b px-6 py-5 flex items-center justify-between z-10">
              <div><h2 className="text-xl font-bold">{chosen.tripNumber} · Loading & Dispatch</h2><StatusBadge status={chosen.status} /></div>
              <button aria-label="Close" onClick={() => setChosen(null)}><X size={20} /></button>
            </div>
            <div className="p-6 space-y-6 text-sm">
              {error && <div role="alert" className="bg-red-50 text-red-700 rounded p-3">{error}</div>}
              {canLoad && chosen.status !== 'DISPATCHED' && (
                <form onSubmit={saveLoading} className="card p-4 space-y-3">
                  <h3 className="font-bold text-base">1. Loading & Vehicle Inspection</h3>
                  <div className="grid sm:grid-cols-2 gap-3">
                    <label className="text-sm font-medium">Loading Supervisor *<input required className="field mt-1" value={loadForm.loadingSupervisor} onChange={e => setLoadForm({ ...loadForm, loadingSupervisor: e.target.value })} /></label>
                    <label className="text-sm font-medium">Seal Number<input className="field mt-1" value={loadForm.sealNumber} onChange={e => setLoadForm({ ...loadForm, sealNumber: e.target.value })} /></label>
                  </div>
                  <label className="flex items-center gap-2 font-medium">
                    <input type="checkbox" checked={loadForm.vehicleInspectionPassed} onChange={e => setLoadForm({ ...loadForm, vehicleInspectionPassed: e.target.checked })} />
                    Vehicle physical inspection passed
                  </label>
                  <div className="space-y-2">
                    {loadForm.items.map((it: Row, idx: number) => (
                      <div key={it.tripConsignmentId} className="border rounded p-3 space-y-2">
                        <div className="font-semibold">{it.consignmentNumber} (Planned: {it.plannedPackages} pkgs)</div>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          <label className="text-xs">Loaded Pkgs<input type="number" className="field mt-0.5" value={it.loadedPackages} onChange={e => { const items = [...loadForm.items]; items[idx] = { ...it, loadedPackages: e.target.value }; setLoadForm({ ...loadForm, items }); }} /></label>
                          <label className="text-xs">Loaded Kg<input type="number" step="0.01" className="field mt-0.5" value={it.loadedWeightKg} onChange={e => { const items = [...loadForm.items]; items[idx] = { ...it, loadedWeightKg: e.target.value }; setLoadForm({ ...loadForm, items }); }} /></label>
                          <label className="text-xs">Invoice #<input className="field mt-0.5" value={it.customerInvoiceNumber} onChange={e => { const items = [...loadForm.items]; items[idx] = { ...it, customerInvoiceNumber: e.target.value }; setLoadForm({ ...loadForm, items }); }} /></label>
                          <label className="text-xs">E-Way Bill #<input className="field mt-0.5" value={it.ewayBillNumber} onChange={e => { const items = [...loadForm.items]; items[idx] = { ...it, ewayBillNumber: e.target.value }; setLoadForm({ ...loadForm, items }); }} /></label>
                        </div>
                      </div>
                    ))}
                    <p className="text-xs text-slate-500">E-Way Bill references are stored for operational documentation only (no live NIC government portal verification).</p>
                  </div>
                  <button className="btn btn-primary text-sm">Record Loading</button>
                </form>
              )}

              {canLoad && chosen.status !== 'DISPATCHED' && checklist.length > 0 && (
                <form onSubmit={saveChecklist} className="card p-4 space-y-3">
                  <div className="flex items-center gap-2 font-bold text-base"><CheckSquare size={18} /> 2. Pre-Dispatch Checklist</div>
                  {checklist.map((item, idx) => (
                    <label key={item.code} className="flex items-center gap-2">
                      <input type="checkbox" checked={Boolean(item.checked)} onChange={e => { const next = [...checklist]; next[idx] = { ...item, checked: e.target.checked }; setChecklist(next); }} />
                      <span>{item.label} {item.mandatory ? '*' : ''}</span>
                    </label>
                  ))}
                  <button className="btn btn-secondary text-sm">Save Checklist</button>
                </form>
              )}

              <div className="card p-4 space-y-3">
                <div className="flex items-center gap-2 font-bold text-base"><FileCheck2 size={18} /> 3. Lorry Receipts, Challan & Manifests</div>
                <div className="flex flex-wrap gap-2">
                  {canIssueLr && <button className="btn btn-secondary text-sm" onClick={issueLrs}>Issue Final Lorry Receipts</button>}
                  {canLoad && <button className="btn btn-secondary text-sm" onClick={() => genDoc('CHALLAN')}>Generate Challan</button>}
                  {canLoad && <button className="btn btn-secondary text-sm" onClick={() => genDoc('TRIP_SHEET')}>Trip Sheet</button>}
                  {canLoad && <button className="btn btn-secondary text-sm" onClick={() => genDoc('LOADING_MANIFEST')}>Loading Manifest</button>}
                  {canLoad && <button className="btn btn-secondary text-sm" onClick={() => genDoc('DELIVERY_MANIFEST')}>Delivery Manifest</button>}
                </div>
                {chosen.challans?.length > 0 && (
                  <div className="divide-y pt-2">
                    {chosen.challans.map((d: Row) => (
                      <div key={d.id} className="py-2 flex justify-between">
                        <span>{d.documentType.replaceAll('_', ' ')} · <strong>{d.documentNumber}</strong> ({fmtDate(d.issuedAt)})</span>
                        <a className="text-navy-700 font-semibold flex items-center gap-1" href={`/api/trips/${chosen.id}/documents/${d.id}/pdf`} target="_blank" rel="noreferrer"><Download size={14} /> PDF</a>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {canDispatch && ['LOADING', 'READY_FOR_DISPATCH'].includes(chosen.status) && (
                <form onSubmit={dispatchTrip} className="card p-4 bg-blue-50/40 space-y-3">
                  <div className="flex items-center gap-2 font-bold text-base"><Send size={17} /> 4. Release & Dispatch Vehicle</div>
                  <div className="grid sm:grid-cols-2 gap-3">
                    <label className="text-sm font-medium">Dispatch Odometer (km) *<input type="number" required className="field mt-1" value={dispForm.dispatchOdometer} onChange={e => setDispForm({ ...dispForm, dispatchOdometer: e.target.value })} /></label>
                    <label className="text-sm font-medium">Dispatch Remarks<input className="field mt-1" value={dispForm.dispatchRemarks} onChange={e => setDispForm({ ...dispForm, dispatchRemarks: e.target.value })} /></label>
                  </div>
                  <button className="btn btn-primary">Dispatch Trip</button>
                </form>
              )}

              {chosen.status === 'DISPATCHED' && (
                <div className="bg-green-50 text-green-900 p-4 rounded flex justify-between items-center">
                  <span>Dispatched at odometer <strong>{chosen.dispatchOdometer} km</strong></span>
                  <button className="text-navy-700 font-semibold" onClick={() => { setChosen(null); onNavigate('shipment_tracking'); }}>Track Trip →</button>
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
