import React, { useEffect, useState } from 'react';
import { Archive, Download, FileText, History, Link2, Search, ShieldAlert, Upload } from 'lucide-react';
import { api } from '../api';
import { fmtDate, Me, Row, StatusBadge } from '../phase2/shared';

export function DmsPage({ me, branchId }: { me: Me; branchId: string }) {
  const [items, setItems] = useState<Row[]>([]);
  const [total, setTotal] = useState(0);
  const [q, setQ] = useState('');
  const [verificationStatus, setVerificationStatus] = useState('');
  const [versionsDoc, setVersionsDoc] = useState<Row[] | null>(null);
  const [logs, setLogs] = useState<Row[] | null>(null);
  const [renewDoc, setRenewDoc] = useState<Row | null>(null);
  const [renewFile, setRenewFile] = useState<File | null>(null);
  const [renewExpiry, setRenewExpiry] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const refresh = () => {
    const p = new URLSearchParams({ limit: '40' });
    if (branchId) p.set('branchId', branchId);
    if (q) p.set('q', q);
    if (verificationStatus) p.set('verificationStatus', verificationStatus);
    api('/documents/search?' + p.toString())
      .then(d => { setItems(d.items); setTotal(d.total); setError(''); })
      .catch(e => setError(e.message));
  };

  useEffect(refresh, [branchId, q, verificationStatus]);

  async function verify(id: string, status: string) {
    setError('');
    try {
      await api(`/documents/${id}/verify`, { method: 'PATCH', body: JSON.stringify({ verificationStatus: status, verificationSource: 'INTERNAL' }) });
      setNotice(`Document marked ${status}`);
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function archive(id: string) {
    if (!confirm('Archive this document? Documents under active retention or linked to active trips/invoices cannot be archived.')) return;
    setError('');
    try {
      await api(`/documents/${id}/archive`, { method: 'PATCH' });
      setNotice('Document archived');
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  async function generateSigned(id: string) {
    setError('');
    try {
      const r = await api(`/documents/${id}/signed-url`, { method: 'POST' });
      setNotice(`Short-lived signed URL created (expires ${new Date(r.expiresAt).toLocaleTimeString('en-IN')}): ${r.url}`);
    } catch (err) { setError((err as Error).message); }
  }

  async function uploadRenewal(e: React.FormEvent) {
    e.preventDefault();
    if (!renewDoc || !renewFile) return;
    setError('');
    const fd = new FormData();
    fd.append('file', renewFile);
    if (renewExpiry) fd.append('expiryDate', new Date(`${renewExpiry}T00:00:00.000Z`).toISOString());
    try {
      const res = await fetch(`/api/documents/${renewDoc.id}/versions`, { method: 'POST', credentials: 'include', body: fd });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).message || 'Upload failed');
      const created = await res.json();
      setRenewDoc(null);
      setRenewFile(null);
      setRenewExpiry('');
      setNotice(`Uploaded version v${created.versionNumber} preserving prior history`);
      refresh();
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <>
      <div className="mb-6">
        <div className="text-sm text-slate-500">Platform & Tools / Document Vault</div>
        <h1 className="text-3xl font-bold text-navy-950 mt-1">Document Vault</h1>
        <p className="text-slate-500 mt-1">Centralized private document management with versioning, compliance verification, quarantine, retention guards, and download audit logs.</p>
      </div>

      {notice && <div role="status" className="bg-green-50 text-green-800 rounded p-3 mb-4 text-sm break-all">{notice}</div>}
      {error && <div role="alert" className="bg-red-50 text-red-700 rounded p-3 mb-4 text-sm">{error}</div>}

      <div className="card overflow-hidden">
        <div className="p-4 flex flex-wrap gap-3 border-b">
          <div className="relative flex-1 min-w-56">
            <Search className="absolute top-3 left-3 text-slate-400" size={17} />
            <input aria-label="Search documents" placeholder="Search document name, type, reference #, authority…" className="field pl-10" value={q} onChange={e => setQ(e.target.value)} />
          </div>
          <select aria-label="Verification status" className="field max-w-52" value={verificationStatus} onChange={e => setVerificationStatus(e.target.value)}>
            <option value="">All verification states</option>
            <option value="UNVERIFIED">Unverified</option>
            <option value="INTERNALLY_VERIFIED">Internally Verified</option>
            <option value="EXTERNALLY_VERIFIED">Externally Verified Ref</option>
            <option value="REJECTED">Rejected</option>
          </select>
        </div>

        {items.length === 0 ? (
          <div className="p-12 text-center"><FileText size={26} className="mx-auto text-slate-400 mb-2" /><div className="font-semibold">No documents match your filter</div></div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-slate-500"><tr><th className="text-left p-4">Document / Ver</th><th className="text-left p-4">Linked Entity</th><th className="text-left p-4">Expiry / FY</th><th className="text-left p-4">Scan & Verification</th><th className="text-right p-4">Actions</th></tr></thead>
              <tbody>
                {items.map(d => (
                  <tr key={d.id} className="border-t hover:bg-slate-50">
                    <td className="p-4 font-semibold">{d.type} <span className="text-xs text-slate-400">v{d.versionNumber}</span><div className="text-xs font-normal text-slate-500">{d.originalName}</div></td>
                    <td className="p-4 text-xs">{d.vehicle?.registrationNumber || d.driver?.name || d.customer?.displayName || d.transporter?.legalName || d.trip?.tripNumber || d.invoice?.invoiceNumber || d.maintenanceWorkOrder?.workOrderNumber || 'General'}</td>
                    <td className="p-4 text-xs">{fmtDate(d.expiryDate)}<div className="text-slate-400">{d.financialYear || '—'}</div></td>
                    <td className="p-4 space-x-1">
                      <StatusBadge status={d.verificationStatus} />
                      {d.quarantined && <span className="badge bg-red-100 text-red-800 inline-flex items-center gap-1"><ShieldAlert size={12} /> Quarantined</span>}
                      <div className="text-[11px] text-slate-400 mt-1">Scan: {d.scanStatus} · {d.storageProvider}</div>
                    </td>
                    <td className="p-4 text-right space-x-2 whitespace-nowrap text-xs">
                      {!d.quarantined && <a className="text-navy-700 font-semibold inline-flex items-center gap-1" href={`/api/documents/${d.id}`} target="_blank" rel="noreferrer"><Download size={13} /> Download</a>}
                      {!d.quarantined && <button className="text-slate-700 font-semibold inline-flex items-center gap-1" onClick={() => generateSigned(d.id)}><Link2 size={13} /> Signed</button>}
                      {me.permissions.includes('documents.write') && <button className="text-blue-700 font-semibold inline-flex items-center gap-1" onClick={() => setRenewDoc(d)}><Upload size={13} /> New Ver</button>}
                      <button className="text-slate-600 font-semibold inline-flex items-center gap-1" onClick={() => api(`/documents/${d.id}/versions`).then(setVersionsDoc).catch(e => setError(e.message))}><History size={13} /> History</button>
                      <button className="text-slate-600 font-semibold" onClick={() => api(`/documents/${d.id}/access-logs`).then(setLogs).catch(e => setError(e.message))}>Logs</button>
                      {me.permissions.includes('compliance.verify') && d.verificationStatus === 'UNVERIFIED' && !d.quarantined && <button className="text-emerald-700 font-semibold" onClick={() => verify(d.id, 'INTERNALLY_VERIFIED')}>Verify</button>}
                      {me.permissions.includes('documents.archive') && <button className="text-amber-700 font-semibold inline-flex items-center gap-1" onClick={() => archive(d.id)}><Archive size={13} /> Archive</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="border-t p-3 text-xs text-slate-500">{total} document(s) indexed</div>
      </div>

      {renewDoc && (
        <div className="fixed inset-0 bg-navy-950/50 z-30 flex items-center justify-center p-4">
          <form onSubmit={uploadRenewal} className="card p-6 w-full max-w-md space-y-4">
            <h2 className="text-lg font-bold">Upload Renewed Version ({renewDoc.type})</h2>
            <label className="block text-sm font-medium">New Expiry Date<input type="date" className="field mt-1" value={renewExpiry} onChange={e => setRenewExpiry(e.target.value)} /></label>
            <label className="block text-sm font-medium">Replacement File (PDF/PNG/JPEG) *<input required type="file" accept=".pdf,.png,.jpg,.jpeg" className="field mt-1" onChange={e => setRenewFile(e.target.files?.[0] || null)} /></label>
            <div className="flex gap-3"><button className="btn btn-primary">Upload Version</button><button type="button" className="btn btn-secondary" onClick={() => setRenewDoc(null)}>Cancel</button></div>
          </form>
        </div>
      )}

      {versionsDoc && (
        <div className="fixed inset-0 bg-navy-950/50 z-30 flex items-center justify-center p-4" onMouseDown={e => { if (e.target === e.currentTarget) setVersionsDoc(null); }}>
          <div className="card p-6 w-full max-w-lg max-h-[80vh] overflow-y-auto">
            <h2 className="text-lg font-bold mb-3">Document Version History</h2>
            <div className="divide-y text-sm">{versionsDoc.map(v => <div key={v.id} className="py-2 flex justify-between"><div><strong>v{v.versionNumber}</strong> · {v.originalName}<div className="text-xs text-slate-500">Expires {fmtDate(v.expiryDate)} · {v.verificationStatus}</div></div><StatusBadge status={v.isLatestVersion ? 'APPROVED' : 'CLOSED'} /></div>)}</div>
            <button className="btn btn-secondary mt-4" onClick={() => setVersionsDoc(null)}>Close</button>
          </div>
        </div>
      )}

      {logs && (
        <div className="fixed inset-0 bg-navy-950/50 z-30 flex items-center justify-center p-4" onMouseDown={e => { if (e.target === e.currentTarget) setLogs(null); }}>
          <div className="card p-6 w-full max-w-lg max-h-[80vh] overflow-y-auto">
            <h2 className="text-lg font-bold mb-3">Access & Audit Logs</h2>
            <div className="divide-y text-xs">{logs.map(l => <div key={l.id} className="py-2 flex justify-between"><span><strong>{l.action}</strong> by {l.actorName || 'System'}</span><span className="text-slate-500">{new Date(l.createdAt).toLocaleString('en-IN')}</span></div>)}</div>
            <button className="btn btn-secondary mt-4" onClick={() => setLogs(null)}>Close</button>
          </div>
        </div>
      )}
    </>
  );
}
