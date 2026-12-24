import React, { useEffect, useState } from 'react';
import { CheckCircle2, Download, FileCheck, Plus, Search, Upload, X } from 'lucide-react';
import { api } from '../api';
import { ActivityTimeline, fmtDate, Me, Row, StatusBadge } from '../phase2/shared';

export function DeliveryPodPage({ me, branchId, mode }: { me: Me; branchId: string; mode: 'deliveries' | 'pod' }) {
  const [items, setItems] = useState<Row[]>([]);
  const [activeTrips, setActiveTrips] = useState<Row[]>([]);
  const [tripDetail, setTripDetail] = useState<Row | null>(null);
  const [q, setQ] = useState('');
  const [filterMode, setFilterMode] = useState<'all' | 'pending_pod' | 'exceptions'>(mode === 'pod' ? 'pending_pod' : 'all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [recording, setRecording] = useState(false);
  const [chosen, setChosen] = useState<Row | null>(null);
  const [form, setForm] = useState<Row>({ outcome: 'COMPLETE', damagedPackages: 0, shortagePackages: 0 });
  const [podFile, setPodFile] = useState<File | null>(null);
  const [podType, setPodType] = useState('SIGNED_LR_POD');

  const canWrite = me.permissions.includes('deliveries.write');
  const canVerify = me.permissions.includes('pod.verify');
  const canComplete = me.permissions.includes('trips.complete');

  const refresh = () => {
    setLoading(true);
    const p = new URLSearchParams({ limit: '50' });
    if (q) p.set('q', q);
    if (branchId) p.set('branchId', branchId);
    if (filterMode === 'pending_pod') p.set('pendingPodOnly', 'true');
    if (filterMode === 'exceptions') p.set('exceptionsOnly', 'true');
    Promise.all([
      api('/deliveries?' + p),
      api('/trips?limit=100').catch(() => ({ items: [] }))
    ])
      .then(([d, t]) => {
        setItems(d.items || []);
        setActiveTrips((t.items || []).filter((x: Row) => ['DISPATCHED', 'IN_TRANSIT', 'AT_STOP', 'OUT_FOR_DELIVERY'].includes(x.status)));
        setError('');
      })
      .catch(e => setError(e.message))
      .finally(() => setLoading(false));
  };

  useEffect(refresh, [q, filterMode, branchId, mode]);

  async function selectTripForDelivery(tripId: string) {
    setForm({ ...form, tripId, tripConsignmentId: '' });
    if (!tripId) { setTripDetail(null); return; }
    try {
      const t = await api('/trips/' + tripId);
      setTripDetail(t);
      const leg = (t.consignments || []).find((l: Row) => !['DELIVERED', 'CANCELLED', 'TRANSFERRED', 'RETURNED'].includes(l.status));
      if (leg) {
        setForm(f => ({
          ...f,
          tripId,
          tripConsignmentId: leg.id,
          attemptedPackages: leg.loadedPackages ?? leg.plannedPackages,
          acceptedPackages: leg.loadedPackages ?? leg.plannedPackages,
          deliveredWeightKg: leg.loadedWeightKg ?? leg.plannedWeightKg,
          recipientName: leg.consignment?.consigneeName || ''
        }));
      }
    } catch (e) { setError((e as Error).message); }
  }

  async function submitDelivery(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const row = await api('/deliveries', {
        method: 'POST',
        headers: { 'Idempotency-Key': `ui-del-${form.tripConsignmentId}-${Date.now()}` },
        body: JSON.stringify({
          tripId: form.tripId,
          tripConsignmentId: form.tripConsignmentId,
          recipientName: form.recipientName,
          recipientPhone: form.recipientPhone || null,
          recipientAcknowledgement: form.recipientAcknowledgement || null,
          remarks: form.remarks || null,
          attemptedPackages: Number(form.attemptedPackages),
          acceptedPackages: Number(form.acceptedPackages),
          damagedPackages: Number(form.damagedPackages || 0),
          shortagePackages: Number(form.shortagePackages || 0),
          deliveredWeightKg: String(form.deliveredWeightKg || '0'),
          outcome: form.outcome
        })
      });
      setRecording(false);
      setNotice(`Delivery ${row.deliveryNumber} recorded (${row.outcome})`);
      refresh();
      setChosen(await api('/deliveries/' + row.id));
    } catch (err) { setError((err as Error).message); }
  }

  async function uploadPod(e: React.FormEvent) {
    e.preventDefault();
    if (!chosen || !podFile) return;
    const fd = new FormData();
    fd.set('kind', 'delivery');
    fd.set('recordId', chosen.id);
    fd.set('type', podType);
    fd.set('category', 'POD_SCAN');
    fd.set('file', podFile);
    try {
      await api('/documents', { method: 'POST', body: fd });
      setPodFile(null);
      setNotice('POD document uploaded and submitted for verification');
      refresh();
      setChosen(await api('/deliveries/' + chosen.id));
    } catch (err) { setError((err as Error).message); }
  }

  async function reviewPod(podStatus: 'VERIFIED' | 'REJECTED') {
    if (!chosen) return;
    let notes = '';
    if (podStatus === 'REJECTED') {
      const r = prompt('Enter reason for rejecting POD:');
      if (!r?.trim()) return;
      notes = r.trim();
    }
    try {
      await api(`/deliveries/${chosen.id}/pod-verify`, { method: 'PATCH', body: JSON.stringify({ podStatus, podReviewNotes: notes || 'Verified against signed LR' }) });
      setNotice(`POD marked ${podStatus}`);
      refresh();
      setChosen(await api('/deliveries/' + chosen.id));
    } catch (err) { setError((err as Error).message); }
  }

  async function completeTrip(tripId: string) {
    if (!confirm('Mark this trip operationally COMPLETED? (POD verification and Phase 4 financial settlement remain tracked independently.)')) return;
    try {
      await api(`/trips/${tripId}/complete`, { method: 'POST', headers: { 'Idempotency-Key': `ui-comp-${tripId}` } });
      setNotice('Trip operationally completed');
      refresh();
      if (chosen) setChosen(await api('/deliveries/' + chosen.id));
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <>
      <div className="flex flex-wrap justify-between gap-4 items-center mb-6">
        <div>
          <div className="text-sm text-slate-500">Transportation Operations / {mode === 'pod' ? 'Proof of Delivery' : 'Delivery Management'}</div>
          <h1 className="text-3xl font-bold text-navy-950 mt-1">{mode === 'pod' ? 'Proof of Delivery (POD) Verification' : 'Delivery Register'}</h1>
          <p className="text-slate-500 mt-1">Confirm complete, partial or exception deliveries, upload signed LRs/PODs, and complete trips safely.</p>
        </div>
        {canWrite && (
          <button className="btn btn-primary" onClick={() => { setRecording(true); setChosen(null); setTripDetail(null); setForm({ outcome: 'COMPLETE', damagedPackages: 0, shortagePackages: 0 }); }}>
            <Plus size={18} /> Record Delivery
          </button>
        )}
      </div>

      {notice && <div role="status" className="bg-green-50 text-green-800 rounded p-3 mb-4">{notice}</div>}
      {error && <div role="alert" className="bg-red-50 text-red-700 rounded p-3 mb-4">{error}</div>}

      <div className="flex flex-wrap gap-2 mb-4">
        <button className={`btn text-sm ${filterMode === 'all' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setFilterMode('all')}>All Deliveries</button>
        <button className={`btn text-sm ${filterMode === 'pending_pod' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setFilterMode('pending_pod')}>Pending POD Queue</button>
        <button className={`btn text-sm ${filterMode === 'exceptions' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setFilterMode('exceptions')}>Delivery Exceptions</button>
      </div>

      <div className="card overflow-hidden">
        <div className="p-4 border-b">
          <div className="relative max-w-md">
            <Search className="absolute top-3 left-3 text-slate-400" size={17} />
            <input aria-label="Search deliveries" placeholder="Search delivery #, trip #, CN #, recipient…" className="field pl-10" value={q} onChange={e => setQ(e.target.value)} />
          </div>
        </div>
        {loading ? <div className="p-12 text-center text-slate-500">Loading deliveries…</div> : items.length === 0 ? (
          <div className="p-12 text-center">
            <div className="mx-auto w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center mb-3"><FileCheck size={22} /></div>
            <div className="font-semibold">No delivery records found</div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500">
                <tr><th className="text-left p-4">Delivery #</th><th className="text-left p-4">Trip / Consignment</th><th className="text-left p-4">Recipient</th><th className="text-left p-4">Accepted / Remaining</th><th className="text-left p-4">Outcome</th><th className="text-left p-4">POD Status</th><th className="text-right p-4">Action</th></tr>
              </thead>
              <tbody>
                {items.map(r => (
                  <tr key={r.id} className="border-t hover:bg-slate-50">
                    <td className="p-4 font-semibold">{r.deliveryNumber}<div className="text-xs text-slate-400">Attempt #{r.attemptNumber}</div></td>
                    <td className="p-4">{r.trip?.tripNumber}<div className="text-xs text-slate-500">{r.consignment?.consignmentNumber}</div></td>
                    <td className="p-4">{r.recipientName}</td>
                    <td className="p-4">{r.acceptedPackages} acc · {r.damagedPackages} dmg · {r.remainingPackages} rem</td>
                    <td className="p-4"><StatusBadge status={r.outcome} /></td>
                    <td className="p-4"><StatusBadge status={r.podStatus} /></td>
                    <td className="p-4 text-right"><button className="text-navy-700 font-semibold hover:underline" onClick={async () => setChosen(await api('/deliveries/' + r.id))}>View</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {(recording || chosen) && (
        <div className="fixed inset-0 bg-navy-950/50 z-30 flex justify-end" onMouseDown={e => { if (e.target === e.currentTarget) { setRecording(false); setChosen(null); } }}>
          <div className="bg-white w-full max-w-2xl h-full overflow-y-auto shadow-xl">
            <div className="sticky top-0 bg-white border-b px-6 py-5 flex items-center justify-between">
              <h2 className="text-xl font-bold">{recording ? 'Record Consignment Delivery' : chosen?.deliveryNumber}</h2>
              <button aria-label="Close" onClick={() => { setRecording(false); setChosen(null); }}><X size={20} /></button>
            </div>
            {recording ? (
              <form onSubmit={submitDelivery} className="p-6 space-y-4">
                <div className="grid sm:grid-cols-2 gap-4">
                  <label className="text-sm font-medium sm:col-span-2">Active Trip *
                    <select required className="field mt-1" value={form.tripId || ''} onChange={e => selectTripForDelivery(e.target.value)}>
                      <option value="">Select dispatched / in-transit trip…</option>
                      {activeTrips.map(t => <option key={t.id} value={t.id}>{t.tripNumber} · {t.originCity} → {t.destinationCity}</option>)}
                    </select>
                  </label>
                  <label className="text-sm font-medium sm:col-span-2">Consignment *
                    <select required className="field mt-1" value={form.tripConsignmentId || ''} onChange={e => setForm({ ...form, tripConsignmentId: e.target.value })}>
                      <option value="">Select consignment leg…</option>
                      {(tripDetail?.consignments || []).filter((l: Row) => !['DELIVERED', 'CANCELLED', 'TRANSFERRED', 'RETURNED'].includes(l.status)).map((l: Row) => (
                        <option key={l.id} value={l.id}>{l.consignment?.consignmentNumber} · {l.consignment?.consigneeName} ({l.loadedPackages ?? l.plannedPackages} pkgs)</option>
                      ))}
                    </select>
                  </label>
                  <label className="text-sm font-medium">Delivery Outcome *
                    <select className="field mt-1" value={form.outcome} onChange={e => setForm({ ...form, outcome: e.target.value })}>
                      {['COMPLETE', 'PARTIAL', 'FAILED', 'DAMAGED', 'REFUSED', 'PENDING_POD'].map(o => <option key={o} value={o}>{o.replaceAll('_', ' ')}</option>)}
                    </select>
                  </label>
                  <label className="text-sm font-medium">Recipient Name *<input required className="field mt-1" value={form.recipientName || ''} onChange={e => setForm({ ...form, recipientName: e.target.value })} /></label>
                  <label className="text-sm font-medium">Attempted Packages *<input type="number" min={1} required className="field mt-1" value={form.attemptedPackages ?? ''} onChange={e => setForm({ ...form, attemptedPackages: e.target.value })} /></label>
                  <label className="text-sm font-medium">Accepted Packages *<input type="number" min={0} required className="field mt-1" value={form.acceptedPackages ?? ''} onChange={e => setForm({ ...form, acceptedPackages: e.target.value })} /></label>
                  <label className="text-sm font-medium">Damaged Packages<input type="number" min={0} className="field mt-1" value={form.damagedPackages ?? 0} onChange={e => setForm({ ...form, damagedPackages: e.target.value })} /></label>
                  <label className="text-sm font-medium">Shortage Packages<input type="number" min={0} className="field mt-1" value={form.shortagePackages ?? 0} onChange={e => setForm({ ...form, shortagePackages: e.target.value })} /></label>
                  <label className="text-sm font-medium">Delivered Weight (kg) *<input type="number" step="0.01" required className="field mt-1" value={form.deliveredWeightKg ?? ''} onChange={e => setForm({ ...form, deliveredWeightKg: e.target.value })} /></label>
                  <label className="text-sm font-medium">Recipient Acknowledgement<input className="field mt-1" value={form.recipientAcknowledgement || ''} onChange={e => setForm({ ...form, recipientAcknowledgement: e.target.value })} /></label>
                  <label className="text-sm font-medium sm:col-span-2">Remarks<input className="field mt-1" value={form.remarks || ''} onChange={e => setForm({ ...form, remarks: e.target.value })} /></label>
                </div>
                <div className="flex gap-3 pt-2"><button className="btn btn-primary">Save Delivery</button><button type="button" className="btn btn-secondary" onClick={() => setRecording(false)}>Cancel</button></div>
              </form>
            ) : chosen && (
              <div className="p-6 space-y-5 text-sm">
                <div className="flex flex-wrap gap-2 items-center">
                  <StatusBadge status={chosen.outcome} />
                  <StatusBadge status={chosen.podStatus} />
                  <a className="btn btn-secondary text-xs" href={`/api/deliveries/${chosen.id}/pdf`} target="_blank" rel="noreferrer"><Download size={14} /> Delivery Ack PDF</a>
                  {canComplete && chosen.trip && chosen.trip.status !== 'COMPLETED' && (
                    <button className="btn btn-primary text-xs" onClick={() => completeTrip(chosen.trip.id)}><CheckCircle2 size={14} /> Complete Trip</button>
                  )}
                </div>

                <dl className="divide-y">
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Trip / CN</dt><dd className="col-span-2">{chosen.trip?.tripNumber} · {chosen.consignment?.consignmentNumber}</dd></div>
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Recipient</dt><dd className="col-span-2">{chosen.recipientName} {chosen.recipientPhone ? `(${chosen.recipientPhone})` : ''}</dd></div>
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Quantities</dt><dd className="col-span-2">Attempted {chosen.attemptedPackages} · Accepted {chosen.acceptedPackages} · Damaged {chosen.damagedPackages} · Shortage {chosen.shortagePackages} · Remaining {chosen.remainingPackages}</dd></div>
                  <div className="py-2 grid grid-cols-3"><dt className="text-slate-500">Delivered Weight</dt><dd className="col-span-2">{chosen.deliveredWeightKg} kg · {fmtDate(chosen.deliveredAt || chosen.arrivalAt)}</dd></div>
                </dl>

                <div className="card p-4 space-y-3">
                  <div className="font-bold flex items-center gap-2"><Upload size={16} /> POD & Signed LR Documents</div>
                  {chosen.documents?.length ? chosen.documents.map((doc: Row) => (
                    <div key={doc.id} className="flex justify-between items-center py-1.5 border-b text-xs">
                      <span>{doc.type} · {doc.originalName} ({doc.scanStatus})</span>
                      <a className="text-navy-700 font-semibold" href={`/api/documents/${doc.id}`} target="_blank" rel="noreferrer">Download</a>
                    </div>
                  )) : <p className="text-xs text-slate-500">No POD uploaded yet.</p>}

                  {me.permissions.includes('documents.write') && (
                    <form onSubmit={uploadPod} className="flex flex-wrap gap-2 items-center pt-2">
                      <select className="field max-w-44 text-xs" value={podType} onChange={e => setPodType(e.target.value)}>
                        <option value="SIGNED_LR_POD">Signed LR / POD</option>
                        <option value="DELIVERY_PHOTO">Delivery Photo</option>
                      </select>
                      <input aria-label="POD file" type="file" accept=".pdf,.png,.jpg,.jpeg" required onChange={e => setPodFile(e.target.files?.[0] || null)} className="text-xs" />
                      <button className="btn btn-secondary text-xs">Upload POD</button>
                    </form>
                  )}

                  {canVerify && chosen.documents?.length > 0 && chosen.podStatus !== 'VERIFIED' && (
                    <div className="flex gap-2 pt-2 border-t">
                      <button className="btn btn-primary text-xs" onClick={() => reviewPod('VERIFIED')}>Verify & Approve POD</button>
                      <button className="btn btn-secondary text-xs text-red-700" onClick={() => reviewPod('REJECTED')}>Reject POD</button>
                    </div>
                  )}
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
