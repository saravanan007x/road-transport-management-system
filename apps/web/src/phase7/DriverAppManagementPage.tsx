import React, { useEffect, useState } from 'react';
import { Check, RefreshCw, ShieldOff, Smartphone, UserCheck, X } from 'lucide-react';
import { api } from '../api';

type Row = Record<string, any>;

export function DriverAppManagementPage() {
  const [data, setData] = useState<Row | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [activating, setActivating] = useState<Row | null>(null);
  const [actForm, setActForm] = useState({ email: '', phone: '', initialPassword: '', preferredLanguage: 'en' });
  const [tab, setTab] = useState<'drivers' | 'sessions' | 'acks' | 'corrections'>('drivers');

  const refresh = () => {
    setLoading(true);
    api('/admin/driver-app/overview')
      .then(res => { setData(res); setError(''); })
      .catch(e => setError(e.message))
      .finally(() => setLoading(false));
  };

  useEffect(refresh, []);

  async function activateDriver(e: React.FormEvent) {
    e.preventDefault();
    if (!activating) return;
    setError('');
    try {
      const payload: Record<string, any> = { preferredLanguage: actForm.preferredLanguage };
      if (actForm.email.trim()) payload.email = actForm.email.trim();
      if (actForm.phone.trim()) payload.phone = actForm.phone.trim();
      if (actForm.initialPassword.trim()) payload.initialPassword = actForm.initialPassword.trim();
      const res = await api(`/admin/driver-app/drivers/${activating.id}/activate`, {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      setActivating(null);
      setNotice(
        res.activationToken
          ? `Mobile access activated for ${activating.name} (${res.email}). One-time activation token: ${res.activationToken}`
          : `Mobile access activated for ${activating.name} (${res.email}).`
      );
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function deactivateDriver(d: Row) {
    if (!confirm(`Deactivate mobile app access for ${d.name} and revoke all active device sessions?`)) return;
    setError('');
    try {
      await api(`/admin/driver-app/drivers/${d.id}/deactivate`, { method: 'PATCH' });
      setNotice(`Mobile access deactivated and sessions revoked for ${d.name}`);
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function revokeSession(sessionId: string) {
    if (!confirm('Revoke this mobile device session immediately?')) return;
    setError('');
    try {
      await api(`/admin/driver-app/sessions/${sessionId}/revoke`, { method: 'POST' });
      setNotice('Device session revoked');
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function reviewCorrection(id: string, status: 'APPROVED' | 'REJECTED') {
    setError('');
    try {
      await api(`/admin/driver-app/correction-requests/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status, reviewNotes: status === 'APPROVED' ? 'Approved by transport office' : 'Rejected by transport office' })
      });
      setNotice(`Correction request ${status.toLowerCase()}`);
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  const s = data?.summary || {};
  const fmt = (v?: string | null) => (v ? new Date(v).toLocaleString('en-IN') : 'Never');

  return (
    <>
      <div className="flex flex-wrap justify-between gap-4 items-center mb-6">
        <div>
          <div className="text-sm text-slate-500">Transportation Operations / Driver Mobile App</div>
          <h1 className="text-3xl font-bold text-navy-950 mt-1">Driver Mobile App Management</h1>
          <p className="text-slate-500 mt-1">Activate driver mobile accounts, audit device sessions &amp; last sync times, review trip acknowledgements, and approve profile corrections.</p>
        </div>
        <button className="btn btn-secondary" onClick={refresh}><RefreshCw size={16} /> Refresh</button>
      </div>

      {notice && <div role="status" className="bg-green-50 text-green-800 rounded p-3 mb-4 text-sm break-all">{notice}</div>}
      {error && <div role="alert" className="bg-red-50 text-red-700 rounded p-3 mb-4 text-sm">{error}</div>}

      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 mb-6">
        <div className="card p-4"><div className="text-2xl font-bold text-navy-950">{s.totalDrivers ?? 0}</div><div className="text-xs text-slate-500 mt-1">Total Drivers</div></div>
        <div className="card p-4"><div className="text-2xl font-bold text-emerald-700">{s.mobileEnabledDrivers ?? 0}</div><div className="text-xs text-slate-500 mt-1">Mobile Enabled</div></div>
        <div className="card p-4"><div className="text-2xl font-bold text-navy-700">{s.activeDeviceSessions ?? 0}</div><div className="text-xs text-slate-500 mt-1">Active Device Sessions</div></div>
        <div className="card p-4"><div className="text-2xl font-bold text-amber-700">{s.pendingCorrectionRequests ?? 0}</div><div className="text-xs text-slate-500 mt-1">Pending Corrections</div></div>
        <div className="card p-4"><div className="text-2xl font-bold text-red-700">{s.recentRejections ?? 0}</div><div className="text-xs text-slate-500 mt-1">Trip Rejections</div></div>
      </div>

      <div className="flex flex-wrap gap-2 mb-4">
        {([
          ['drivers', 'Driver Accounts'],
          ['sessions', 'Device Sessions'],
          ['acks', 'Trip Acknowledgements'],
          ['corrections', 'Profile Corrections']
        ] as const).map(([k, label]) => (
          <button key={k} className={`px-4 py-2 rounded-lg text-sm font-medium ${tab === k ? 'bg-navy-900 text-white' : 'bg-white border text-slate-700 hover:bg-slate-50'}`} onClick={() => setTab(k)}>
            {label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="card p-12 text-center text-slate-500">Loading driver mobile records…</div>
      ) : tab === 'drivers' ? (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="text-left p-4">Driver</th>
                <th className="text-left p-4">Phone / Vehicle</th>
                <th className="text-left p-4">Mobile Account</th>
                <th className="text-left p-4">Last Sync (Honest)</th>
                <th className="text-right p-4">Action</th>
              </tr>
            </thead>
            <tbody>
              {(data?.drivers || []).map((d: Row) => (
                <tr key={d.id} className="border-t hover:bg-slate-50">
                  <td className="p-4">
                    <div className="font-semibold text-navy-950">{d.name}</div>
                    <div className="text-xs text-slate-500">{d.code} · {d.branch?.name || 'All Branches'}</div>
                  </td>
                  <td className="p-4">
                    <div>{d.phone}</div>
                    <div className="text-xs text-slate-500">{d.vehicle?.registrationNumber || 'No fixed vehicle'}</div>
                  </td>
                  <td className="p-4">
                    {d.mobileUser?.active ? (
                      <span className="badge badge-on">Enabled ({d.mobileUser.preferredLanguage?.toUpperCase()})</span>
                    ) : d.mobileUser ? (
                      <span className="badge badge-off">Deactivated</span>
                    ) : (
                      <span className="text-xs text-slate-500">Not activated</span>
                    )}
                    {d.mobileUser?.email && <div className="text-xs text-slate-500 mt-1">{d.mobileUser.email}</div>}
                  </td>
                  <td className="p-4 text-xs text-slate-600">
                    <div>Last sync: {fmt(d.lastSyncAt)}</div>
                    <div>Last API seen: {fmt(d.lastSeenAt)}</div>
                    <div className="text-slate-400">{d.activeSessionsCount} active session(s)</div>
                  </td>
                  <td className="p-4 text-right whitespace-nowrap space-x-2">
                    <button
                      className="btn btn-secondary text-xs py-1.5 px-3"
                      onClick={() => {
                        setActivating(d);
                        setActForm({ email: d.mobileUser?.email || '', phone: d.phone || '', initialPassword: '', preferredLanguage: d.mobileUser?.preferredLanguage || 'en' });
                      }}
                    >
                      <UserCheck size={14} /> {d.mobileUser?.active ? 'Reset / Manage' : 'Activate'}
                    </button>
                    {d.mobileUser?.active && (
                      <button className="btn btn-secondary text-xs py-1.5 px-3 text-red-700" onClick={() => deactivateDriver(d)}>
                        <ShieldOff size={14} /> Deactivate
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {(data?.drivers || []).length === 0 && (
                <tr><td colSpan={5} className="p-10 text-center text-slate-500">No drivers registered yet. Add drivers under Foundation → Drivers first.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      ) : tab === 'sessions' ? (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500">
              <tr><th className="text-left p-4">Driver</th><th className="text-left p-4">Device</th><th className="text-left p-4">Last Seen / Sync</th><th className="text-left p-4">Status</th><th className="text-right p-4">Action</th></tr>
            </thead>
            <tbody>
              {(data?.sessions || []).map((ms: Row) => (
                <tr key={ms.id} className="border-t">
                  <td className="p-4 font-medium">{ms.driver?.name} ({ms.driver?.code})</td>
                  <td className="p-4 text-xs"><Smartphone size={14} className="inline mr-1" />{ms.deviceName || ms.deviceId} · {ms.platform} {ms.appVersion || ''}</td>
                  <td className="p-4 text-xs text-slate-600">Seen: {fmt(ms.lastSeenAt)}<br />Sync: {fmt(ms.lastSyncAt)}</td>
                  <td className="p-4">{ms.revokedAt ? <span className="badge badge-off">Revoked</span> : <span className="badge badge-on">Active</span>}</td>
                  <td className="p-4 text-right">
                    {!ms.revokedAt && <button className="text-red-700 font-semibold text-xs hover:underline" onClick={() => revokeSession(ms.id)}>Revoke Session</button>}
                  </td>
                </tr>
              ))}
              {(data?.sessions || []).length === 0 && <tr><td colSpan={5} className="p-10 text-center text-slate-500">No mobile device sessions recorded.</td></tr>}
            </tbody>
          </table>
        </div>
      ) : tab === 'acks' ? (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500">
              <tr><th className="text-left p-4">Trip</th><th className="text-left p-4">Driver</th><th className="text-left p-4">Response</th><th className="text-left p-4">Reason</th><th className="text-left p-4">Responded At</th></tr>
            </thead>
            <tbody>
              {(data?.acknowledgements || []).map((a: Row) => (
                <tr key={a.id} className="border-t">
                  <td className="p-4 font-medium">{a.trip?.tripNumber} ({a.trip?.originCity} → {a.trip?.destinationCity})</td>
                  <td className="p-4">{a.driver?.name}</td>
                  <td className="p-4"><span className={`badge ${a.status === 'REJECTED' ? 'badge-off' : 'badge-on'}`}>{a.status}</span></td>
                  <td className="p-4 text-xs text-slate-600">{a.reason || '—'}</td>
                  <td className="p-4 text-xs text-slate-500">{fmt(a.respondedAt)}</td>
                </tr>
              ))}
              {(data?.acknowledgements || []).length === 0 && <tr><td colSpan={5} className="p-10 text-center text-slate-500">No driver trip acknowledgements yet.</td></tr>}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-500">
              <tr><th className="text-left p-4">Driver</th><th className="text-left p-4">Field</th><th className="text-left p-4">Current → Requested</th><th className="text-left p-4">Status</th><th className="text-right p-4">Review</th></tr>
            </thead>
            <tbody>
              {(data?.correctionRequests || []).map((c: Row) => (
                <tr key={c.id} className="border-t">
                  <td className="p-4 font-medium">{c.driver?.name}</td>
                  <td className="p-4">{c.fieldName}</td>
                  <td className="p-4 text-xs">{c.currentValue || '—'} → <strong>{c.requestedValue}</strong>{c.reason ? <div className="text-slate-500">{c.reason}</div> : null}</td>
                  <td className="p-4"><span className={`badge ${c.status === 'APPROVED' ? 'badge-on' : 'badge-off'}`}>{c.status}</span></td>
                  <td className="p-4 text-right space-x-2">
                    {c.status === 'PENDING' && (
                      <>
                        <button className="btn btn-primary text-xs py-1 px-2.5" onClick={() => reviewCorrection(c.id, 'APPROVED')}><Check size={14} /> Approve</button>
                        <button className="btn btn-secondary text-xs py-1 px-2.5" onClick={() => reviewCorrection(c.id, 'REJECTED')}><X size={14} /> Reject</button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
              {(data?.correctionRequests || []).length === 0 && <tr><td colSpan={5} className="p-10 text-center text-slate-500">No profile correction requests.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {activating && (
        <div className="fixed inset-0 bg-navy-950/50 z-30 flex items-center justify-center p-4">
          <form onSubmit={activateDriver} className="card p-6 w-full max-w-md space-y-4">
            <div className="flex justify-between items-center">
              <h2 className="text-lg font-bold">Activate Driver Mobile Access</h2>
              <button type="button" aria-label="Close" onClick={() => setActivating(null)}><X size={18} /></button>
            </div>
            <p className="text-xs text-slate-600">Driver: <strong>{activating.name}</strong> ({activating.code}). Leave initial password blank to issue a one-time activation token.</p>
            <label className="block text-sm font-medium">Mobile Number<input className="field mt-1" value={actForm.phone} onChange={e => setActForm({ ...actForm, phone: e.target.value })} /></label>
            <label className="block text-sm font-medium">Login Email (optional)<input className="field mt-1" type="email" value={actForm.email} onChange={e => setActForm({ ...actForm, email: e.target.value })} /></label>
            <label className="block text-sm font-medium">Initial Password (optional, 12+ chars)<input className="field mt-1" type="password" value={actForm.initialPassword} onChange={e => setActForm({ ...actForm, initialPassword: e.target.value })} /></label>
            <label className="block text-sm font-medium">Preferred Language
              <select className="field mt-1" value={actForm.preferredLanguage} onChange={e => setActForm({ ...actForm, preferredLanguage: e.target.value })}>
                <option value="en">English</option>
                <option value="ta">தமிழ் (Tamil)</option>
              </select>
            </label>
            <div className="flex gap-3 pt-2">
              <button className="btn btn-primary">Activate Account</button>
              <button type="button" className="btn btn-secondary" onClick={() => setActivating(null)}>Cancel</button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
