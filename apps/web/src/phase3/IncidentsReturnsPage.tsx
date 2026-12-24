import React, { useEffect, useState } from 'react';
import { AlertOctagon, Plus, RotateCcw, X } from 'lucide-react';
import { api } from '../api';
import { ActivityTimeline, fmtDate, Me, Row, StatusBadge } from '../phase2/shared';

const CATEGORIES = ['VEHICLE_BREAKDOWN', 'ACCIDENT', 'DELAY', 'ROUTE_DISRUPTION', 'CARGO_SHORTAGE', 'CARGO_DAMAGE', 'DRIVER_UNAVAILABLE', 'CONSIGNEE_REFUSAL', 'FAILED_DELIVERY', 'DOCUMENT_DISCREPANCY', 'OTHER'];

export function IncidentsReturnsPage({ me, branchId }: { me: Me; branchId: string }) {
  const [tab, setTab] = useState<'incidents' | 'returns'>('incidents');
  const [incidents, setIncidents] = useState<Row[]>([]);
  const [returns, setReturns] = useState<Row[]>([]);
  const [branches, setBranches] = useState<Row[]>([]);
  const [trips, setTrips] = useState<Row[]>([]);
  const [consignments, setConsignments] = useState<Row[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [creatingInc, setCreatingInc] = useState(false);
  const [creatingRet, setCreatingRet] = useState(false);
  const [chosenInc, setChosenInc] = useState<Row | null>(null);
  const [chosenRet, setChosenRet] = useState<Row | null>(null);
  const [incForm, setIncForm] = useState<Row>({ category: 'VEHICLE_BREAKDOWN', severity: 'HIGH' });
  const [retForm, setRetForm] = useState<Row>({ returnType: 'RETURN_TO_ORIGIN' });

  const canIncWrite = me.permissions.includes('incidents.write');
  const canIncResolve = me.permissions.includes('incidents.resolve');
  const canRetWrite = me.permissions.includes('returns.write');
  const canRetApprove = me.permissions.includes('returns.approve');

  const refresh = () => {
    const qp = branchId ? `?branchId=${branchId}&limit=50` : '?limit=50';
    Promise.all([
      me.permissions.includes('incidents.read') ? api('/incidents' + qp) : Promise.resolve({ items: [] }),
      me.permissions.includes('returns.read') ? api('/returns' + qp) : Promise.resolve({ items: [] })
    ]).then(([i, r]) => { setIncidents(i.items || []); setReturns(r.items || []); setError(''); }).catch(e => setError(e.message));
  };

  useEffect(refresh, [branchId]);
  useEffect(() => {
    Promise.all([
      api('/branches?limit=100&active=true').catch(() => ({ items: [] })),
      api('/trips?limit=100').catch(() => ({ items: [] })),
      api('/consignments?limit=100').catch(() => ({ items: [] }))
    ]).then(([b, t, c]) => { setBranches(b.items || []); setTrips(t.items || []); setConsignments(c.items || []); });
  }, []);

  async function saveIncident(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const row = await api('/incidents', {
        method: 'POST',
        body: JSON.stringify({
          branchId: incForm.branchId,
          category: incForm.category,
          severity: incForm.severity,
          tripId: incForm.tripId || null,
          consignmentId: incForm.consignmentId || null,
          location: incForm.location,
          description: incForm.description
        })
      });
      setCreatingInc(false);
      setNotice(`Incident ${row.incidentNumber} logged`);
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function resolveIncident(id: string) {
    const resolutionActions = prompt('Document resolution actions taken:');
    if (!resolutionActions?.trim()) return;
    try {
      await api('/incidents/' + id, { method: 'PATCH', body: JSON.stringify({ status: 'RESOLVED', resolutionActions: resolutionActions.trim() }) });
      setNotice('Incident resolved');
      refresh();
      setChosenInc(await api('/incidents/' + id));
    } catch (err) { setError((err as Error).message); }
  }

  async function saveReturn(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const row = await api('/returns', {
        method: 'POST',
        body: JSON.stringify({
          returnType: retForm.returnType,
          originalConsignmentId: retForm.originalConsignmentId,
          returnPackages: Number(retForm.returnPackages),
          returnWeightKg: String(retForm.returnWeightKg),
          destinationCity: retForm.destinationCity,
          destinationAddress: retForm.destinationAddress,
          consigneeName: retForm.consigneeName,
          reason: retForm.reason
        })
      });
      setCreatingRet(false);
      setNotice(`Return movement ${row.returnNumber} requested`);
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function updateReturn(id: string, status: string) {
    try {
      await api(`/returns/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status }) });
      setNotice(`Return status updated to ${status.replaceAll('_', ' ')}`);
      refresh();
      setChosenRet(await api('/returns/' + id));
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <>
      <div className="flex flex-wrap justify-between gap-4 items-center mb-6">
        <div>
          <div className="text-sm text-slate-500">Transportation Operations / Incidents & Returns</div>
          <h1 className="text-3xl font-bold text-navy-950 mt-1">Incidents, Exceptions & Return Movements</h1>
          <p className="text-slate-500 mt-1">Manage breakdowns, cargo damage, refusals and approved return movements without losing original LR or trip history.</p>
        </div>
        <div className="flex gap-2">
          {canIncWrite && <button className="btn btn-primary" onClick={() => { setCreatingInc(true); setIncForm({ branchId: branchId || branches[0]?.id || '', category: 'VEHICLE_BREAKDOWN', severity: 'HIGH' }); }}><Plus size={17} /> Log Incident</button>}
          {canRetWrite && <button className="btn btn-secondary" onClick={() => { setCreatingRet(true); setRetForm({ returnType: 'RETURN_TO_ORIGIN' }); }}><RotateCcw size={16} /> Initiate Return</button>}
        </div>
      </div>

      {notice && <div role="status" className="bg-green-50 text-green-800 rounded p-3 mb-4">{notice}</div>}
      {error && <div role="alert" className="bg-red-50 text-red-700 rounded p-3 mb-4">{error}</div>}

      <div className="flex gap-2 mb-4">
        <button className={`btn text-sm ${tab === 'incidents' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setTab('incidents')}>Operational Incidents ({incidents.length})</button>
        <button className={`btn text-sm ${tab === 'returns' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setTab('returns')}>Return Movements ({returns.length})</button>
      </div>

      {tab === 'incidents' ? (
        <div className="card overflow-hidden">
          {incidents.length === 0 ? (
            <div className="p-12 text-center"><div className="mx-auto w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center mb-3"><AlertOctagon size={22} /></div><div className="font-semibold">No operational incidents recorded</div></div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-500"><tr><th className="text-left p-4">Incident #</th><th className="text-left p-4">Category / Severity</th><th className="text-left p-4">Trip / CN</th><th className="text-left p-4">Location</th><th className="text-left p-4">Status</th><th className="text-right p-4">Action</th></tr></thead>
                <tbody>
                  {incidents.map(i => (
                    <tr key={i.id} className="border-t hover:bg-slate-50">
                      <td className="p-4 font-semibold">{i.incidentNumber}<div className="text-xs text-slate-400">{fmtDate(i.incidentAt)}</div></td>
                      <td className="p-4">{i.category.replaceAll('_', ' ')} · <strong>{i.severity}</strong></td>
                      <td className="p-4">{i.trip?.tripNumber || '—'} {i.consignment ? `· ${i.consignment.consignmentNumber}` : ''}</td>
                      <td className="p-4">{i.location}</td>
                      <td className="p-4"><StatusBadge status={i.status} /></td>
                      <td className="p-4 text-right"><button className="text-navy-700 font-semibold" onClick={async () => setChosenInc(await api('/incidents/' + i.id))}>View</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <div className="card overflow-hidden">
          {returns.length === 0 ? (
            <div className="p-12 text-center text-slate-500">No return movements recorded.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-500"><tr><th className="text-left p-4">Return #</th><th className="text-left p-4">Type</th><th className="text-left p-4">Original CN</th><th className="text-left p-4">Destination</th><th className="text-left p-4">Qty</th><th className="text-left p-4">Status</th><th className="text-right p-4">Action</th></tr></thead>
                <tbody>
                  {returns.map(r => (
                    <tr key={r.id} className="border-t hover:bg-slate-50">
                      <td className="p-4 font-semibold">{r.returnNumber}</td>
                      <td className="p-4">{r.returnType.replaceAll('_', ' ')}</td>
                      <td className="p-4">{r.originalConsignment?.consignmentNumber}</td>
                      <td className="p-4">{r.destinationCity} ({r.consigneeName})</td>
                      <td className="p-4">{r.returnPackages} pkgs · {r.returnWeightKg} kg</td>
                      <td className="p-4"><StatusBadge status={r.status} /></td>
                      <td className="p-4 text-right"><button className="text-navy-700 font-semibold" onClick={async () => setChosenRet(await api('/returns/' + r.id))}>View</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {creatingInc && (
        <div className="fixed inset-0 bg-navy-950/50 z-30 flex justify-end" onMouseDown={e => { if (e.target === e.currentTarget) setCreatingInc(false); }}>
          <form onSubmit={saveIncident} className="bg-white w-full max-w-xl h-full overflow-y-auto p-6 space-y-4">
            <div className="flex justify-between items-center border-b pb-4"><h2 className="text-xl font-bold">Log Operational Incident</h2><button type="button" onClick={() => setCreatingInc(false)}><X size={20} /></button></div>
            <label className="block text-sm font-medium">Branch *<select required className="field mt-1" value={incForm.branchId || ''} onChange={e => setIncForm({ ...incForm, branchId: e.target.value })}><option value="">Select…</option>{branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
            <label className="block text-sm font-medium">Category *<select className="field mt-1" value={incForm.category} onChange={e => setIncForm({ ...incForm, category: e.target.value })}>{CATEGORIES.map(c => <option key={c} value={c}>{c.replaceAll('_', ' ')}</option>)}</select></label>
            <label className="block text-sm font-medium">Severity *<select className="field mt-1" value={incForm.severity} onChange={e => setIncForm({ ...incForm, severity: e.target.value })}>{['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].map(s => <option key={s} value={s}>{s}</option>)}</select></label>
            <label className="block text-sm font-medium">Linked Trip (optional)<select className="field mt-1" value={incForm.tripId || ''} onChange={e => setIncForm({ ...incForm, tripId: e.target.value })}><option value="">None</option>{trips.map(t => <option key={t.id} value={t.id}>{t.tripNumber}</option>)}</select></label>
            <label className="block text-sm font-medium">Location *<input required className="field mt-1" value={incForm.location || ''} onChange={e => setIncForm({ ...incForm, location: e.target.value })} /></label>
            <label className="block text-sm font-medium">Description *<textarea required rows={3} className="field mt-1" value={incForm.description || ''} onChange={e => setIncForm({ ...incForm, description: e.target.value })} /></label>
            <div className="flex gap-3"><button className="btn btn-primary">Save Incident</button><button type="button" className="btn btn-secondary" onClick={() => setCreatingInc(false)}>Cancel</button></div>
          </form>
        </div>
      )}

      {creatingRet && (
        <div className="fixed inset-0 bg-navy-950/50 z-30 flex justify-end" onMouseDown={e => { if (e.target === e.currentTarget) setCreatingRet(false); }}>
          <form onSubmit={saveReturn} className="bg-white w-full max-w-xl h-full overflow-y-auto p-6 space-y-4">
            <div className="flex justify-between items-center border-b pb-4"><h2 className="text-xl font-bold">Initiate Cargo Return Movement</h2><button type="button" onClick={() => setCreatingRet(false)}><X size={20} /></button></div>
            <label className="block text-sm font-medium">Return Type *<select className="field mt-1" value={retForm.returnType} onChange={e => setRetForm({ ...retForm, returnType: e.target.value })}><option value="RETURN_TO_ORIGIN">Return to Origin</option><option value="RETURN_TO_ALTERNATIVE">Return to Alternative Location</option></select></label>
            <label className="block text-sm font-medium">Original Consignment *
              <select required className="field mt-1" value={retForm.originalConsignmentId || ''} onChange={e => {
                const c = consignments.find(x => x.id === e.target.value);
                setRetForm({ ...retForm, originalConsignmentId: e.target.value, returnPackages: c?.packageCount || 1, returnWeightKg: c?.chargeableWeight || '0', destinationCity: c?.originCity || '', destinationAddress: c?.originAddress || '', consigneeName: c?.consignorName || '' });
              }}>
                <option value="">Select consignment…</option>
                {consignments.map(c => <option key={c.id} value={c.id}>{c.consignmentNumber} · {c.consignorName} → {c.consigneeName}</option>)}
              </select>
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="text-sm font-medium">Return Packages *<input type="number" min={1} required className="field mt-1" value={retForm.returnPackages ?? ''} onChange={e => setRetForm({ ...retForm, returnPackages: e.target.value })} /></label>
              <label className="text-sm font-medium">Return Weight (kg) *<input type="number" step="0.01" required className="field mt-1" value={retForm.returnWeightKg ?? ''} onChange={e => setRetForm({ ...retForm, returnWeightKg: e.target.value })} /></label>
            </div>
            <label className="block text-sm font-medium">Return Destination City *<input required className="field mt-1" value={retForm.destinationCity || ''} onChange={e => setRetForm({ ...retForm, destinationCity: e.target.value })} /></label>
            <label className="block text-sm font-medium">Return Destination Address *<input required className="field mt-1" value={retForm.destinationAddress || ''} onChange={e => setRetForm({ ...retForm, destinationAddress: e.target.value })} /></label>
            <label className="block text-sm font-medium">Return Recipient / Consignee *<input required className="field mt-1" value={retForm.consigneeName || ''} onChange={e => setRetForm({ ...retForm, consigneeName: e.target.value })} /></label>
            <label className="block text-sm font-medium">Return Reason *<textarea required rows={2} className="field mt-1" value={retForm.reason || ''} onChange={e => setRetForm({ ...retForm, reason: e.target.value })} /></label>
            <div className="flex gap-3"><button className="btn btn-primary">Submit Return Request</button><button type="button" className="btn btn-secondary" onClick={() => setCreatingRet(false)}>Cancel</button></div>
          </form>
        </div>
      )}

      {chosenInc && (
        <div className="fixed inset-0 bg-navy-950/50 z-30 flex justify-end" onMouseDown={e => { if (e.target === e.currentTarget) setChosenInc(null); }}>
          <div className="bg-white w-full max-w-xl h-full overflow-y-auto p-6 space-y-4 text-sm">
            <div className="flex justify-between items-center border-b pb-4"><div><h2 className="text-xl font-bold">{chosenInc.incidentNumber}</h2><StatusBadge status={chosenInc.status} /></div><button onClick={() => setChosenInc(null)}><X size={20} /></button></div>
            {canIncResolve && !['RESOLVED', 'CLOSED'].includes(chosenInc.status) && <button className="btn btn-primary text-sm" onClick={() => resolveIncident(chosenInc.id)}>Mark Resolved</button>}
            <div><strong>Category:</strong> {chosenInc.category.replaceAll('_', ' ')} ({chosenInc.severity})</div>
            <div><strong>Location:</strong> {chosenInc.location}</div>
            <div><strong>Description:</strong> {chosenInc.description}</div>
            {chosenInc.resolutionActions && <div><strong>Resolution:</strong> {chosenInc.resolutionActions}</div>}
            <div className="border-t pt-4"><h3 className="font-bold mb-2">Activity</h3><ActivityTimeline activities={chosenInc.activities} /></div>
          </div>
        </div>
      )}

      {chosenRet && (
        <div className="fixed inset-0 bg-navy-950/50 z-30 flex justify-end" onMouseDown={e => { if (e.target === e.currentTarget) setChosenRet(null); }}>
          <div className="bg-white w-full max-w-xl h-full overflow-y-auto p-6 space-y-4 text-sm">
            <div className="flex justify-between items-center border-b pb-4"><div><h2 className="text-xl font-bold">{chosenRet.returnNumber}</h2><StatusBadge status={chosenRet.status} /></div><button onClick={() => setChosenRet(null)}><X size={20} /></button></div>
            <div className="flex flex-wrap gap-2">
              {canRetApprove && chosenRet.status === 'REQUESTED' && <button className="btn btn-primary text-sm" onClick={() => updateReturn(chosenRet.id, 'APPROVED')}>Approve Return</button>}
              {canRetWrite && chosenRet.status === 'APPROVED' && <button className="btn btn-secondary text-sm" onClick={() => updateReturn(chosenRet.id, 'IN_RETURN_TRANSIT')}>Mark In Return Transit</button>}
              {canRetWrite && ['APPROVED', 'IN_RETURN_TRANSIT'].includes(chosenRet.status) && <button className="btn btn-primary text-sm" onClick={() => updateReturn(chosenRet.id, 'RETURNED_DELIVERED')}>Mark Returned & Delivered</button>}
            </div>
            <div><strong>Original Consignment:</strong> {chosenRet.originalConsignment?.consignmentNumber} (LR preserved)</div>
            <div><strong>Destination:</strong> {chosenRet.consigneeName} · {chosenRet.destinationAddress}, {chosenRet.destinationCity}</div>
            <div><strong>Quantity:</strong> {chosenRet.returnPackages} pkgs · {chosenRet.returnWeightKg} kg</div>
            <div><strong>Reason:</strong> {chosenRet.reason}</div>
            <div className="border-t pt-4"><h3 className="font-bold mb-2">Activity</h3><ActivityTimeline activities={chosenRet.activities} /></div>
          </div>
        </div>
      )}
    </>
  );
}
