import React, { useEffect, useState } from 'react';
import { AlertTriangle, MapPin, Navigation, Radio, X } from 'lucide-react';
import { api } from '../api';
import { fmtDate, Me, Row, StatusBadge } from '../phase2/shared';

export function TrackingControlTowerPage({ me, branchId, onNavigate }: { me: Me; branchId: string; onNavigate: (s: string) => void }) {
  const [tower, setTower] = useState<{ metrics: Record<string, number>; activeTrips: Row[]; recentEvents: Row[] }>({
    metrics: {}, activeTrips: [], recentEvents: []
  });
  const [selectedTrip, setSelectedTrip] = useState<Row | null>(null);
  const [events, setEvents] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [evForm, setEvForm] = useState<Row>({ location: '', status: 'IN_TRANSIT', source: 'MANUAL_CALL', remarks: '', isDelayed: false, delayReason: '' });
  const [integrations, setIntegrations] = useState<Row[]>([]);
  const [intForm, setIntForm] = useState<Row>({ provider: 'gps_provider', name: '' });
  const [newSecret, setNewSecret] = useState('');

  const canTrack = me.permissions.includes('tracking.write');
  const canWebhook = me.permissions.includes('tracking.webhook_manage');

  const refresh = () => {
    setLoading(true);
    const qp = branchId ? `?branchId=${branchId}` : '';
    api('/tracking/control-tower' + qp)
      .then(d => { setTower(d); setError(''); })
      .catch(e => setError(e.message))
      .finally(() => setLoading(false));
    if (canWebhook) api('/tracking/integrations').then(setIntegrations).catch(() => {});
  };

  useEffect(refresh, [branchId]);

  async function openTrip(trip: Row) {
    setSelectedTrip(trip);
    setEvForm({ location: trip.lastReportedLocation || '', status: trip.status === 'DISPATCHED' ? 'IN_TRANSIT' : trip.status, source: 'MANUAL_CALL', remarks: '', isDelayed: Boolean(trip.isDelayed), delayReason: trip.delayReason || '' });
    try {
      setEvents(await api(`/tracking/trips/${trip.id}/events`));
    } catch (e) { setError((e as Error).message); }
  }

  async function postEvent(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedTrip) return;
    setError('');
    try {
      await api(`/tracking/trips/${selectedTrip.id}/events`, {
        method: 'POST',
        body: JSON.stringify({
          location: evForm.location,
          status: evForm.status,
          source: evForm.source,
          eta: evForm.eta ? new Date(evForm.eta).toISOString() : null,
          isDelayed: Boolean(evForm.isDelayed),
          delayReason: evForm.delayReason || null,
          remarks: evForm.remarks || null
        })
      });
      setNotice(`Manual tracking update recorded for ${selectedTrip.tripNumber}`);
      refresh();
      setEvents(await api(`/tracking/trips/${selectedTrip.id}/events`));
    } catch (err) { setError((err as Error).message); }
  }

  async function saveIntegration(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const res = await api('/tracking/integrations', { method: 'POST', body: JSON.stringify(intForm) });
      setNewSecret(res.webhookSecret);
      setNotice(`Webhook integration "${res.name}" saved. Copy the secret now; it is not displayed again.`);
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  const m = tower.metrics;
  const kpis = [
    { label: 'Active Trips', value: m.activeTrips ?? 0 },
    { label: 'Delayed Trips', value: m.delayedTrips ?? 0 },
    { label: 'Awaiting Dispatch', value: m.vehiclesAwaitingDispatch ?? 0 },
    { label: 'Consignments In Transit', value: m.consignmentsInTransit ?? 0 },
    { label: 'Trips Awaiting Delivery', value: m.tripsAwaitingDelivery ?? 0 },
    { label: 'Open Exceptions', value: m.openExceptions ?? 0 }
  ];

  return (
    <>
      <div className="mb-6">
        <div className="text-sm text-slate-500">Transportation Operations / Shipment Tracking</div>
        <h1 className="text-3xl font-bold text-navy-950 mt-1">Control Tower & Shipment Tracking</h1>
        <p className="text-slate-500 mt-1">Monitor live active trips from verified database records. Manual updates are explicitly distinguished from GPS provider positions.</p>
      </div>

      {notice && <div role="status" className="bg-green-50 text-green-800 rounded p-3 mb-4">{notice}</div>}
      {error && <div role="alert" className="bg-red-50 text-red-700 rounded p-3 mb-4">{error}</div>}

      <div className="grid grid-cols-2 lg:grid-cols-6 gap-3 mb-6">
        {kpis.map(k => (
          <div key={k.label} className="card p-4">
            <div className="text-2xl font-bold text-navy-950">{k.value}</div>
            <div className="text-xs text-slate-500 mt-1">{k.label}</div>
          </div>
        ))}
      </div>

      <div className="card overflow-hidden mb-6">
        <div className="p-4 border-b font-bold flex items-center gap-2"><Navigation size={18} className="text-navy-700" /> Active Trips</div>
        {loading ? <div className="p-10 text-center text-slate-500">Loading control tower…</div> : tower.activeTrips.length === 0 ? (
          <div className="p-10 text-center text-slate-500 text-sm">No active dispatched trips at this time.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500">
                <tr><th className="text-left p-4">Trip #</th><th className="text-left p-4">Vehicle / Driver</th><th className="text-left p-4">Last Reported Location</th><th className="text-left p-4">Source</th><th className="text-left p-4">Status</th><th className="text-right p-4">Action</th></tr>
              </thead>
              <tbody>
                {tower.activeTrips.map(t => (
                  <tr key={t.id} className="border-t hover:bg-slate-50">
                    <td className="p-4 font-semibold">{t.tripNumber}<div className="text-xs text-slate-500">{t.originCity} → {t.destinationCity}</div></td>
                    <td className="p-4">{t.vehicle?.registrationNumber}<div className="text-xs text-slate-500">{t.driver?.name} · {t.driver?.phone}</div></td>
                    <td className="p-4">
                      <div>{t.lastReportedLocation || 'Not reported yet'}</div>
                      {t.driverAppLocation && (
                        <div className="text-xs text-slate-600 mt-0.5">
                          Driver GPS: {t.driverAppLocation.latitude.toFixed(4)}, {t.driverAppLocation.longitude.toFixed(4)}
                          {t.driverAppLocation.accuracyMeters != null ? ` (±${Math.round(t.driverAppLocation.accuracyMeters)}m)` : ''}
                          {' · '}{fmtDate(t.driverAppLocation.recordedAt)}
                          {t.driverAppLocation.isStale && <span className="ml-1.5 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-semibold">STALE</span>}
                          {t.driverAppLocation.isOfflineBuffered && <span className="ml-1.5 px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">Buffered</span>}
                        </div>
                      )}
                      {t.isDelayed && <div className="text-xs text-red-700 flex items-center gap-1 mt-0.5"><AlertTriangle size={12} /> Delayed: {t.delayReason || 'Behind schedule'}</div>}
                    </td>
                    <td className="p-4">
                      <span className={`badge ${t.lastLocationSource === 'GPS_WEBHOOK' ? 'bg-emerald-100 text-emerald-800' : t.lastLocationSource === 'DRIVER_APP_GPS' ? 'bg-blue-100 text-blue-800' : 'bg-slate-100 text-slate-700'}`}>
                        {t.lastLocationSource === 'GPS_WEBHOOK' ? 'VEHICLE GPS' : t.lastLocationSource === 'DRIVER_APP_GPS' ? 'DRIVER APP GPS' : (t.lastLocationSource || 'MANUAL').replaceAll('_', ' ')}
                      </span>
                    </td>
                    <td className="p-4"><StatusBadge status={t.status} /></td>
                    <td className="p-4 text-right space-x-3">
                      <button className="text-navy-700 font-semibold hover:underline" onClick={() => openTrip(t)}>Update / Timeline</button>
                      <button className="text-slate-600 text-xs hover:underline" onClick={() => onNavigate('delivery_management')}>Deliveries</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {canWebhook && (
        <div className="card p-5">
          <div className="flex items-center gap-2 font-bold mb-2"><Radio size={17} className="text-navy-700" /> GPS & Driver App Webhook Integrations</div>
          <p className="text-xs text-slate-500 mb-4">Configure authenticated webhook credentials for external GPS telematics (`POST /api/tracking/webhooks/:provider` with `X-Company-Id` and `X-Webhook-Secret`).</p>
          {newSecret && <div className="bg-amber-50 border border-amber-200 p-3 rounded text-xs mb-4 break-all"><strong>One-time Webhook Secret:</strong> <code>{newSecret}</code></div>}
          <form onSubmit={saveIntegration} className="flex flex-wrap gap-3 mb-4">
            <input required placeholder="Provider key (e.g. gps_fleetx)" className="field max-w-56" value={intForm.provider} onChange={e => setIntForm({ ...intForm, provider: e.target.value })} />
            <input required placeholder="Display name" className="field max-w-56" value={intForm.name} onChange={e => setIntForm({ ...intForm, name: e.target.value })} />
            <button className="btn btn-secondary text-sm">Generate / Rotate Secret</button>
          </form>
          {integrations.length > 0 && (
            <div className="divide-y text-sm">
              {integrations.map(i => <div key={i.id} className="py-2 flex justify-between"><span><strong>{i.name}</strong> (<code>{i.provider}</code>)</span><span className="text-xs text-slate-500">Updated {fmtDate(i.updatedAt)}</span></div>)}
            </div>
          )}
        </div>
      )}

      {selectedTrip && (
        <div className="fixed inset-0 bg-navy-950/50 z-30 flex justify-end" onMouseDown={e => { if (e.target === e.currentTarget) setSelectedTrip(null); }}>
          <div className="bg-white w-full max-w-xl h-full overflow-y-auto shadow-xl">
            <div className="sticky top-0 bg-white border-b px-6 py-5 flex items-center justify-between">
              <div><h2 className="text-xl font-bold">{selectedTrip.tripNumber} · Tracking</h2><StatusBadge status={selectedTrip.status} /></div>
              <button aria-label="Close" onClick={() => setSelectedTrip(null)}><X size={20} /></button>
            </div>
            <div className="p-6 space-y-5 text-sm">
              {selectedTrip.lastLatitude && selectedTrip.lastLongitude ? (
                <div className="bg-emerald-50 border border-emerald-200 p-3 rounded flex items-center gap-2">
                  <MapPin size={17} className="text-emerald-700" />
                  <span>GPS Verified Position: <strong>{selectedTrip.lastLatitude}, {selectedTrip.lastLongitude}</strong> ({selectedTrip.lastReportedLocation})</span>
                </div>
              ) : (
                <div className="bg-slate-50 border p-3 rounded text-xs text-slate-600">No verified GPS coordinates received for this trip. Showing manual check-call reports only.</div>
              )}

              {canTrack && (
                <form onSubmit={postEvent} className="card p-4 space-y-3">
                  <h3 className="font-bold">Record Manual Tracking Update</h3>
                  <div className="grid sm:grid-cols-2 gap-3">
                    <label className="text-xs font-medium">Reported Location *<input required className="field mt-1" value={evForm.location} onChange={e => setEvForm({ ...evForm, location: e.target.value })} /></label>
                    <label className="text-xs font-medium">Trip Status *
                      <select className="field mt-1" value={evForm.status} onChange={e => setEvForm({ ...evForm, status: e.target.value })}>
                        {['IN_TRANSIT', 'AT_STOP', 'OUT_FOR_DELIVERY', 'ON_HOLD'].map(s => <option key={s} value={s}>{s.replaceAll('_', ' ')}</option>)}
                      </select>
                    </label>
                    <label className="text-xs font-medium">Source *
                      <select className="field mt-1" value={evForm.source} onChange={e => setEvForm({ ...evForm, source: e.target.value })}>
                        <option value="MANUAL_CALL">Telephone Call</option>
                        <option value="DRIVER_UPDATE">Driver Update</option>
                        <option value="EMPLOYEE_INPUT">Employee Input</option>
                      </select>
                    </label>
                    <label className="text-xs font-medium">Reported ETA (optional)<input type="datetime-local" className="field mt-1" value={evForm.eta || ''} onChange={e => setEvForm({ ...evForm, eta: e.target.value })} /></label>
                  </div>
                  <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={evForm.isDelayed} onChange={e => setEvForm({ ...evForm, isDelayed: e.target.checked })} /> Flag trip as delayed</label>
                  {evForm.isDelayed && <input placeholder="Delay reason" className="field" value={evForm.delayReason} onChange={e => setEvForm({ ...evForm, delayReason: e.target.value })} />}
                  <input placeholder="Remarks" className="field" value={evForm.remarks} onChange={e => setEvForm({ ...evForm, remarks: e.target.value })} />
                  <button className="btn btn-primary text-sm">Record Update</button>
                </form>
              )}

              <div>
                <h3 className="font-bold mb-3">Append-Only Tracking History</h3>
                <div className="space-y-3">
                  {events.map(ev => (
                    <div key={ev.id} className="border-l-2 border-navy-700 pl-3 py-1">
                      <div className="flex justify-between"><strong>{ev.location}</strong><span className="text-xs text-slate-500">{new Date(ev.reportedAt).toLocaleString('en-IN')}</span></div>
                      <div className="text-xs text-slate-600">{ev.status} · {ev.isGpsVerified ? 'GPS Verified' : ev.source.replaceAll('_', ' ')}{ev.recordedByName ? ` · ${ev.recordedByName}` : ''}</div>
                      {ev.remarks && <div className="text-slate-700 mt-0.5">{ev.remarks}</div>}
                    </div>
                  ))}
                  {events.length === 0 && <p className="text-slate-500">No tracking events recorded yet.</p>}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
